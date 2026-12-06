import {
  identityLoginEmailSchema,
  inviteAccountSchema,
  isIdentityLoginAllowed,
  isPersonNameAllowed,
  registrationRequestSchema,
} from '@imbc/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Env } from '../src/config/env.js';
import { identityCreateProblem } from '../src/modules/auth/identity-provisioning.service.js';
import { KeycloakAdminService, KeycloakRequestError } from '../src/modules/auth/keycloak-admin.service.js';

const env = {
  OIDC_ISSUER: 'https://identity.local/realms/imbc',
  KEYCLOAK_REALM: 'imbc',
  KEYCLOAK_ADMIN_CLIENT_ID: 'synthetic-test',
  KEYCLOAK_ADMIN_CLIENT_SECRET: 'synthetic-not-a-secret',
} as Env;

/** Ответ Keycloak на POST /users; токен — всегда. */
function keycloakAnswering(response: () => Response) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string) => {
      if (new URL(input).pathname.endsWith('/token'))
        return Response.json({ access_token: 'synthetic-token', expires_in: 60 });
      if (new URL(input).pathname.endsWith('/users')) return response();
      throw new Error('Unexpected test request');
    }),
  );
  return new KeycloakAdminService(env);
}
afterEach(() => vi.unstubAllGlobals());

const create = (service: KeycloakAdminService) =>
  service.createUser({ email: 'new@invite.local', firstName: 'Имя (отдел)', locale: 'kk' }).catch((e: unknown) => e);

describe('ADM-01, MAN-01, AUTH-01: отказ Keycloak при создании пользователя — ошибка поля, а не «служба недоступна»', () => {
  it('400 профиля по firstName (одна ошибка) — full_name_invalid у поля fullName; значения в ошибку не попадают', async () => {
    const error = await create(
      keycloakAnswering(() =>
        Response.json(
          {
            field: 'firstName',
            errorMessage: 'error-person-name-invalid-character',
            params: ['firstName', 'Имя (отдел)'],
          },
          { status: 400 },
        ),
      ),
    );
    expect(error).toBeInstanceOf(KeycloakRequestError);
    expect((error as KeycloakRequestError).fields).toEqual(['firstName']);
    expect(JSON.stringify(error)).not.toContain('отдел');
    const problem = identityCreateProblem(error);
    expect(problem.getStatus()).toBe(400);
    expect(problem.code).toBe('full_name_invalid');
    expect(problem.extra).toEqual({ field: 'fullName' });
    expect(problem.detail).toContain('( )');
  });

  it('400 со списком errors (несколько полей) — по имени поля; username или email — email_invalid', async () => {
    const error = await create(
      keycloakAnswering(() =>
        Response.json(
          {
            errorMessage: 'error-username-invalid-character',
            errors: [{ field: 'username', errorMessage: 'error-username-invalid-character', params: [] }],
          },
          { status: 400 },
        ),
      ),
    );
    expect((error as KeycloakRequestError).fields).toEqual(['username']);
    expect(identityCreateProblem(error)).toMatchObject({ code: 'email_invalid', extra: { field: 'email' } });
    expect(identityCreateProblem(new KeycloakRequestError(400, 'create user', ['lastName', 'email'])).code).toBe(
      'full_name_invalid',
    );
  });

  it('409 — email_exists; неизвестный 400 — ошибка данных; только сбой службы — 503', async () => {
    expect(identityCreateProblem(new KeycloakRequestError(409, 'create user')).code).toBe('email_exists');
    const unreadable = await create(keycloakAnswering(() => new Response('<html>', { status: 400 })));
    expect((unreadable as KeycloakRequestError).fields).toEqual([]);
    for (const error of [
      unreadable,
      new KeycloakRequestError(400, 'create user', ['imbcMigrationProvisioning']),
    ]) {
      const problem = identityCreateProblem(error);
      expect([problem.getStatus(), problem.code]).toEqual([400, 'identity_validation_failed']);
    }
    for (const error of [
      new KeycloakRequestError(500, 'create user'),
      new TypeError('fetch failed'),
    ]) {
      const problem = identityCreateProblem(error);
      expect([problem.getStatus(), problem.code]).toEqual([503, 'identity_unavailable']);
    }
  });
});

describe('ADM-01, AUTH-01: символы, которые запрещает Keycloak 26.8, проверяются до него', () => {
  it.each([
    'Имя (отдел)',
    'Иван <admin>',
    'A&B',
    'Ғалым "Бекұлы"',
    'x$y',
    '100%',
    'Да!',
    '#1',
    'Кто?',
    '§ 2',
    'a;b',
    'a*b',
    'a~b',
    'a/b',
    'a\\b',
    'a|b',
    'a^b',
    'a=b',
    '[a]',
    '{a}',
    'a\u0007b',
    'a\nb',
    'a b',
  ])('имя %j отклоняется', (name) => {
    expect(isPersonNameAllowed(name)).toBe(false);
    const parsed = inviteAccountSchema.safeParse({
      email: 'new@invite.local',
      fullName: name,
      organizationId: '00000000-0000-4000-8000-000000000000',
      role: 'operator',
    });
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues.map((i) => [i.path[0], i.message])).toContainEqual([
      'fullName',
      'prohibited_characters',
    ]);
  });

  it.each([
    "Ғалым О'Нил-Бекұлы",
    'Анна-Мария Сергеевна',
    'J. R. R. Tolkien',
    'Әсел, отдел закупа',
    'Ivan Ivanov Jr.',
    'Айгерім @ IMBC',
  ])('имя %j принимается', (name) => {
    expect(isPersonNameAllowed(name)).toBe(true);
    expect(
      inviteAccountSchema.safeParse({
        email: 'new@invite.local',
        fullName: name,
        organizationId: '00000000-0000-4000-8000-000000000000',
        role: 'operator',
      }).success,
    ).toBe(true);
  });

  it('почта-логин с апострофом отклоняется в приглашении и регистрации; обычная — принимается', () => {
    expect(isIdentityLoginAllowed("o'brien@invite.local")).toBe(false);
    expect(identityLoginEmailSchema.safeParse("O'Brien@invite.local").error?.issues[0]?.message).toBe(
      'prohibited_characters',
    );
    expect(identityLoginEmailSchema.parse(' New.User+tag@Invite.local ')).toBe('new.user+tag@invite.local');
    const registration = {
      bin: '261100000042',
      phone: '+7 (700) 123-45-67',
      heardAboutUs: 'IMBC',
      acceptPlatformTerms: true,
      acceptPersonalData: true,
      ndaVersion: 1,
    };
    expect(registrationRequestSchema.safeParse({ ...registration, email: "o'brien@invite.local" }).success).toBe(false);
    expect(registrationRequestSchema.safeParse({ ...registration, email: 'obrien@invite.local' }).success).toBe(true);
  });
});
