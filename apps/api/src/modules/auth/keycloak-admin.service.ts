import { Inject, Injectable, Logger } from '@nestjs/common';
import { ENV, type Env } from '../../config/env.js';

/** Срок ссылки установки пароля — 72 часа (AUTH-01). */
export const PASSWORD_LINK_LIFESPAN_S = 72 * 60 * 60;

export class KeycloakRequestError extends Error {
  constructor(
    readonly status: number,
    operation: string,
    /**
     * Поля пользователя, которые отклонил профиль Keycloak (`400`: `field` в ErrorRepresentation или в её `errors`).
     * Только имена полей — значения и `params` ответа не хранятся: в них имя и почта человека.
     */
    readonly fields: readonly string[] = [],
  ) {
    super(`Keycloak ${operation}: ${status}`);
  }
}

/** Имена отклонённых полей из ответа `400` Admin API (ErrorRepresentation: одна ошибка или список `errors`). */
async function rejectedFields(response: Response): Promise<string[]> {
  if (response.status !== 400) return [];
  const body: unknown = await response.json().catch(() => null);
  const field = (v: unknown) =>
    v !== null && typeof v === 'object' && 'field' in v && typeof v.field === 'string' ? [v.field] : [];
  const nested =
    body !== null && typeof body === 'object' && 'errors' in body && Array.isArray(body.errors) ? body.errors : [];
  return [...field(body), ...nested.flatMap(field)];
}

export interface KeycloakEvent {
  id?: string;
  time: number;
  userId?: string;
  type: string;
  error?: string;
  details?: Record<string, string>;
}

/**
 * Минимальный клиент Keycloak Admin REST API (сервисный клиент imbc-admin-api,
 * роли realm-management: manage-users, view-users). Keycloak остаётся стандартным,
 * без Java-расширений (ADR-20): регистрация и приглашения идут через этот клиент.
 */
@Injectable()
export class KeycloakAdminService {
  private readonly logger = new Logger(KeycloakAdminService.name);
  private token?: { value: string; expiresAt: number };

  constructor(@Inject(ENV) private readonly env: Env) {}

  /** База Keycloak внутри сети: origin из OIDC_INTERNAL_URL + путь из публичного issuer до /realms/. */
  private get base(): string {
    const issuer = new URL(this.env.OIDC_ISSUER);
    const path = issuer.pathname.split('/realms/')[0] ?? '';
    const origin = this.env.OIDC_INTERNAL_URL ? new URL(this.env.OIDC_INTERNAL_URL).origin : issuer.origin;
    return `${origin}${path}`;
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 10_000) return this.token.value;
    const response = await fetch(`${this.base}/realms/${this.env.KEYCLOAK_REALM}/protocol/openid-connect/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: this.env.KEYCLOAK_ADMIN_CLIENT_ID,
        client_secret: this.env.KEYCLOAK_ADMIN_CLIENT_SECRET,
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) throw new Error(`Keycloak token: ${response.status}`);
    const json = (await response.json()) as { access_token: string; expires_in: number };
    this.token = { value: json.access_token, expiresAt: Date.now() + json.expires_in * 1000 };
    return json.access_token;
  }

  private async call(path: string, init: RequestInit = {}): Promise<Response> {
    const token = await this.accessToken();
    const response = await fetch(`${this.base}/admin/realms/${this.env.KEYCLOAK_REALM}${path}`, {
      ...init,
      signal: init.signal ?? AbortSignal.timeout(10000),
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        ...init.headers,
      },
    });
    // An invalidated token can outlive a realm change. Let the next operation obtain a new one;
    // never replay a write or discard a different token issued to a concurrent request.
    if (response.status === 401 && this.token?.value === token) this.token = undefined;
    return response;
  }

  /** An uncertain create ACK can be reconciled only with our stable run token; never adopt an email match. */
  async findMigratedProvisioning(email: string, provisioningKey: string): Promise<string | null> {
    const response = await this.call(`/users?username=${encodeURIComponent(email.toLowerCase())}&exact=true`);
    if (!response.ok) throw new KeycloakRequestError(response.status, 'migration reconciliation');
    const users = await response.json() as Array<{ id?: string; username?: string; email?: string; attributes?: Record<string,string[]> }>;
    if (users.length === 0) return null;
    if (users.length !== 1 || users[0]?.username !== email.toLowerCase() || users[0]?.email !== email.toLowerCase()
      || users[0]?.attributes?.imbcMigrationProvisioning?.length !== 1
      || users[0]?.attributes?.imbcMigrationProvisioning?.[0] !== provisioningKey || !users[0]?.id) return null;
    return users[0].id;
  }

  /** Создаёт пользователя и возвращает его id (sub). Пароль задаётся только по ссылке из письма. */
  async createUser(input: { email: string; firstName?: string; locale: string; provisioningKey?: string }): Promise<string> {
    const response = await this.call('/users', {
      method: 'POST',
      body: JSON.stringify({
        username: input.email.toLowerCase(),
        email: input.email.toLowerCase(),
        firstName: input.firstName,
        enabled: true,
        emailVerified: false,
        requiredActions: ['VERIFY_EMAIL', 'UPDATE_PASSWORD'],
        attributes: { locale: [input.locale], ...(input.provisioningKey ? { imbcMigrationProvisioning: [input.provisioningKey], imbcMigratedInvitation: ['true'] } : {}) },
      }),
    });
    if (!response.ok) throw new KeycloakRequestError(response.status, 'create user', await rejectedFields(response));
    const location = response.headers.get('location');
    const id = location?.split('/').pop();
    if (!id) throw new Error('Keycloak не вернул id пользователя');
    return id;
  }

  /**
   * Письмо NOT-01 со ссылкой установки пароля (AUTH-01). Один поток для регистрации и приглашения; ссылка
   * сброса неактивному аккаунту (AUTH-07, NOT-26) — только `UPDATE_PASSWORD`: адрес уже подтверждён.
   * Язык письма — атрибут `locale` пользователя Keycloak.
   */
  async sendPasswordEmail(
    userId: string,
    actions: ReadonlyArray<'VERIFY_EMAIL' | 'UPDATE_PASSWORD'> = ['VERIFY_EMAIL', 'UPDATE_PASSWORD'],
  ): Promise<void> {
    const params = new URLSearchParams({
      lifespan: String(PASSWORD_LINK_LIFESPAN_S),
      client_id: this.env.OIDC_CLIENT_ID,
      redirect_uri: new URL('/api/auth/login', this.env.PUBLIC_URL).toString(),
    });
    const response = await this.call(`/users/${userId}/execute-actions-email?${params}`, {
      method: 'PUT',
      body: JSON.stringify(actions),
    });
    if (!response.ok) throw new Error(`Keycloak execute-actions-email: ${response.status}`);
  }

  /** Adopt the approved invitation copy for an existing initial account, preserving other IdP attributes. */
  async prepareMigratedInvitation(userId: string, email: string, locale: string): Promise<void> {
    const path = `/users/${encodeURIComponent(userId)}`;
    const response = await this.call(path);
    if (!response.ok) throw new KeycloakRequestError(response.status, 'migration invitation user');
    const user = await response.json() as {
      id?: string; email?: string; username?: string; enabled?: boolean;
      firstName?: string; lastName?: string; attributes?: Record<string, string[]>;
    };
    if (user.id !== userId || user.enabled !== true || user.email !== email || user.username !== email)
      throw new Error('Keycloak migration invitation: current principal does not match');
    const attributes = user.attributes ?? {};
    if (Array.isArray(attributes) || typeof attributes !== 'object'
      || Object.values(attributes).some(value => !Array.isArray(value) || value.some(item => typeof item !== 'string')))
      throw new Error('Keycloak migration invitation: invalid attributes');
    if (attributes.imbcMigratedInvitation?.length === 1 && attributes.imbcMigratedInvitation[0] === 'true'
      && attributes.locale?.length === 1 && attributes.locale[0] === locale) return;
    const update = await this.call(path, {
      method: 'PUT',
      body: JSON.stringify({
        // With an attributes map Keycloak also projects the built-in profile fields. Keep their current values.
        username: user.username, email: user.email, firstName: user.firstName, lastName: user.lastName,
        attributes: { ...attributes, locale: [locale], imbcMigratedInvitation: ['true'] },
      }),
    });
    if (!update.ok) throw new KeycloakRequestError(update.status, 'prepare migration invitation');
  }

  /**
   * Когда задан текущий пароль (AUTH-07): наибольший `createdDate` среди учётных данных типа `password`
   * (`GET /users/{id}/credentials`; смена пароля обновляет его). Пароля нет — null.
   */
  async passwordUpdatedAt(subject: string): Promise<Date | null> {
    const response = await this.call(`/users/${subject}/credentials`);
    if (!response.ok) throw new KeycloakRequestError(response.status, 'credentials');
    const credentials = (await response.json()) as Array<{ type?: unknown; createdDate?: unknown }>;
    const times = credentials
      .filter((c) => c.type === 'password' && typeof c.createdDate === 'number' && Number.isFinite(c.createdDate))
      .map((c) => c.createdDate as number);
    return times.length ? new Date(Math.max(...times)) : null;
  }

  /**
   * MAN-02 needs credential presence, not its date: a password with an absent/malformed createdDate
   * is still a password. Unknown credential representations fail closed rather than proving absence.
   */
  async hasPasswordCredential(subject: string): Promise<boolean> {
    const response = await this.call(`/users/${encodeURIComponent(subject)}/credentials`);
    if (!response.ok) throw new KeycloakRequestError(response.status, 'credentials');
    const credentials: unknown = await response.json();
    if (!Array.isArray(credentials)) throw new Error('Keycloak credentials: invalid response');
    if (credentials.some((c) => c !== null && typeof c === 'object' && c.type === 'password')) return true;
    if (
      credentials.some(
        (c) => c === null || typeof c !== 'object' || Array.isArray(c) || typeof c.type !== 'string' || !c.type.trim(),
      )
    )
      throw new Error('Keycloak credentials: invalid response');
    return false;
  }

  /** Strict IdP evidence for an initial invitation; caller also locks/checks the persisted account. */
  async awaitingInitialPasswordSetup(subject: string, loginEmail: string): Promise<boolean> {
    if (await this.hasPasswordCredential(subject)) return false;
    const response = await this.call(`/users/${encodeURIComponent(subject)}`);
    if (!response.ok) throw new KeycloakRequestError(response.status, 'invitation user');
    const user: unknown = await response.json();
    if (
      user === null ||
      typeof user !== 'object' ||
      Array.isArray(user) ||
      !('id' in user) ||
      typeof user.id !== 'string' ||
      !('enabled' in user) ||
      typeof user.enabled !== 'boolean' ||
      !('email' in user) ||
      typeof user.email !== 'string' ||
      !('username' in user) ||
      typeof user.username !== 'string' ||
      !('requiredActions' in user) ||
      !Array.isArray(user.requiredActions) ||
      user.requiredActions.some((action) => typeof action !== 'string')
    )
      throw new Error('Keycloak invitation user: invalid response');
    return (
      user.id === subject &&
      user.enabled &&
      user.email.toLowerCase() === loginEmail.toLowerCase() &&
      user.username.toLowerCase() === loginEmail.toLowerCase() &&
      user.requiredActions.includes('UPDATE_PASSWORD')
    );
  }

  /**
   * Частичное обновление пользователя (`PUT /users/{id}`): включён ли он, почта-логин и её подтверждение,
   * обязательные действия. Поля вне `patch` Keycloak не меняет; при `registrationEmailAsUsername` username
   * следует за почтой. Почта и субъект в текст ошибки не попадают.
   */
  async updateUser(
    subject: string,
    patch: { email?: string; emailVerified?: boolean; enabled?: boolean; requiredActions?: string[] },
  ): Promise<void> {
    const response = await this.call(`/users/${subject}`, { method: 'PUT', body: JSON.stringify(patch) });
    if (!response.ok) throw new KeycloakRequestError(response.status, 'update user', await rejectedFields(response));
  }

  /** Завершить сеансы пользователя в IdP (AUTH-06); пользователя уже нет — завершать нечего. */
  async logoutUser(subject: string): Promise<void> {
    const response = await this.call(`/users/${subject}/logout`, { method: 'POST' });
    if (!response.ok && response.status !== 404) throw new KeycloakRequestError(response.status, 'logout user');
  }

  async deleteUser(userId: string): Promise<void> {
    const response = await this.call(`/users/${userId}`, { method: 'DELETE' });
    if (!response.ok && response.status !== 404) throw new KeycloakRequestError(response.status, 'delete user');
  }

  async securityEvents(since: Date): Promise<KeycloakEvent[]> {
    const events: KeycloakEvent[] = [];
    const types = ['UPDATE_PASSWORD', 'RESET_PASSWORD', 'UPDATE_CREDENTIAL', 'USER_DISABLED_BY_TEMPORARY_LOCKOUT'];
    for (let first = 0; ; first += 500) {
      const params = new URLSearchParams({
        dateFrom: since.toISOString().slice(0, 10),
        first: String(first),
        max: '500',
      });
      for (const type of types) params.append('type', type);
      const response = await this.call(`/events?${params}`);
      if (!response.ok) throw new KeycloakRequestError(response.status, 'events');
      const page = (await response.json()) as KeycloakEvent[];
      events.push(...page.filter((event) => event.time >= since.getTime()));
      if (page.length < 500) return events;
    }
  }

  /** События входа за сутки (AUTH-04): нужна роль realm-management view-events. */
  async lockoutEvents(since: Date): Promise<Array<{ time: number; userId?: string; type: string }>> {
    const params = new URLSearchParams({
      type: 'USER_DISABLED_BY_TEMPORARY_LOCKOUT',
      dateFrom: since.toISOString().slice(0, 10),
      max: '500',
    });
    const response = await this.call(`/events?${params}`);
    if (!response.ok) throw new Error(`Keycloak events: ${response.status}`);
    return (await response.json()) as Array<{ time: number; userId?: string; type: string }>;
  }
}
