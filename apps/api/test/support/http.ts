import 'reflect-metadata';
import { request } from 'node:http';
import { ROLES, type Role } from '@imbc/contracts';
import { Module, type Provider, type Type } from '@nestjs/common';
import { APP_FILTER, APP_GUARD, NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { type Mock, vi } from 'vitest';
import { AuditService } from '../../src/common/audit.service.js';
import { configureHttp } from '../../src/common/http.js';
import { ProblemDetailsFilter } from '../../src/common/problem.js';
import { ENV } from '../../src/config/env.js';
import type { AuthContext, AuthUser } from '../../src/modules/auth/auth.types.js';
import { SessionGuard } from '../../src/modules/auth/guards.js';
import { SessionService } from '../../src/modules/auth/session.service.js';
import { UPLOAD_SLOTS, UploadSlots } from '../../src/modules/files/upload-slots.js';
import { ORGANIZATION_TYPE } from './organization-type.js';
import { POLICY } from '../../src/common/policy.js';
import { TEST_POLICY } from './policy.js';

const COOKIE = 'imbc-session';
const ORIGIN = 'https://imbc.example.kz';

export interface HttpStand {
  /** Адрес сервера, например http://127.0.0.1:54321; маршруты — под /api. */
  base: string;
  /** Заглушка AuditService.record: отказы SessionGuard пишутся сюда. */
  audit: { record: Mock };
  /** GET с cookie `imbc-session=<role>`; без роли — без сеанса. */
  get(path: string, role?: Role): Promise<Response>;
  /**
   * Изменяющий запрос со своего origin (`origin: https://imbc.example.kz`) и телом JSON; cookie — как у `get`.
   * Запрос с чужим Origin тест делает сам через `fetch(\`${base}${path}\`, …)`.
   */
  send(method: 'POST' | 'PUT' | 'DELETE', path: string, role?: Role, body?: unknown): Promise<Response>;
  /**
   * Загрузка multipart/form-data: POST со своим Origin, cookie — как у `get`. Заголовок `content-type`
   * не задаётся — границу частей ставит `fetch` по `form`.
   */
  upload(path: string, role: Role | undefined, form: FormData): Promise<Response>;
  close(): Promise<void>;
}

/**
 * Стенд прав на границе HTTP: настоящий SessionGuard (APP_GUARD), ProblemDetailsFilter и configureHttp.
 * Сеанс — заглушка SessionService.resolve: cookie `imbc-session=<role>` даёт AuthContext этой роли
 * с пройденными шлюзами входа, другое значение — нет сеанса (GEN-08, GEN-10).
 */
export async function startHttp(options: {
  controllers: Type[];
  providers?: Provider[];
  /** Организация пользователя сеанса; по умолчанию одна на все роли. */
  organizationId?: string;
  /** Разные аккаунты для сценария параллельных загрузок; остальные роли используют прежний общий UUID. */
  accountIds?: Partial<Record<Role, string>>;
  /** Optional actual persisted accounts for services which revalidate full role/org/type scope. */
  actors?: Partial<Record<Role, AuthUser>>;
  /** Same route with an alternate persisted account after a browser session changes. */
  actorsBySession?: Readonly<Record<string, AuthUser>>;
  /** Optional actual SessionService for tests that hold current authorization through an HTTP response. */
  sessions?: Pick<SessionService, 'resolve'> & Partial<Pick<SessionService, 'withCurrentSession'>>;
}): Promise<HttpStand> {
  const audit = { record: vi.fn().mockResolvedValue(undefined) };
  const organizationId = options.organizationId ?? '00000000-0000-4000-8000-0000000000aa';
  // Идентификаторы — валидные UUID: их можно передать в столбцы uuid (аудит, записи по пользователю).
  const resolve = vi.fn(async (token: string | undefined): Promise<AuthContext | null> => {
    const alternate = token && options.actorsBySession && Object.hasOwn(options.actorsBySession, token)
      ? options.actorsBySession[token]
      : undefined;
    if (alternate) {
      return {
        sessionId: '00000000-0000-4000-8000-0000000000b1',
        mfaPassed: true,
        responsibilityAccepted: true,
        user: alternate,
      };
    }
    if (!token || !(ROLES as readonly string[]).includes(token)) return null;
    const role = token as Role;
    return {
      sessionId: '00000000-0000-4000-8000-0000000000a1',
      mfaPassed: true,
      responsibilityAccepted: true,
      user: options.actors?.[role] ?? {
        id: options.accountIds?.[role] ?? '00000000-0000-4000-8000-0000000000a2',
        email: `${role}@test.local`,
        fullName: null,
        role,
        organizationId,
        organizationType: ORGANIZATION_TYPE[role],
        locale: 'kk',
      },
    };
  });

  class HttpStandModule {}
  Module({
    controllers: options.controllers,
    providers: [
      { provide: UPLOAD_SLOTS, useValue: new UploadSlots({ process: 4, account: 2 }) },
      { provide: POLICY, useValue: TEST_POLICY },
      ...(options.providers ?? []),
      { provide: SessionService, useValue: options.sessions ?? { resolve } },
      { provide: AuditService, useValue: audit },
      { provide: ENV, useValue: { SESSION_COOKIE_NAME: COOKIE, PUBLIC_URL: ORIGIN } },
      { provide: APP_GUARD, useClass: SessionGuard },
      { provide: APP_FILTER, useClass: ProblemDetailsFilter },
    ],
  })(HttpStandModule);

  const app = await NestFactory.create<NestExpressApplication>(HttpStandModule, { logger: false });
  configureHttp(app);
  await app.listen(0, '127.0.0.1');
  const base = await app.getUrl();

  return {
    base,
    audit,
    get: (path, role) => fetch(`${base}${path}`, role ? { headers: { cookie: `${COOKIE}=${role}` } } : undefined),
    send: (method, path, role, body) =>
      fetch(`${base}${path}`, {
        method,
        headers: {
          origin: ORIGIN,
          'content-type': 'application/json',
          ...(role ? { cookie: `${COOKIE}=${role}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    upload: (path, role, form) =>
      fetch(`${base}${path}`, {
        method: 'POST',
        headers: { origin: ORIGIN, ...(role ? { cookie: `${COOKIE}=${role}` } : {}) },
        body: form,
      }),
    close: () => app.close(),
  };
}

/**
 * Сколько строк заголовка `name` пришло в ответе. `fetch` склеивает повторы через запятую (`nosniff, nosniff`),
 * поэтому счёт — по сырым строкам ответа (`rawHeaders`); тело читается и отбрасывается.
 */
export function headerLines(
  url: string,
  name: string,
  init: { method?: 'GET' | 'HEAD'; cookie?: string } = {},
): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      { method: init.method ?? 'GET', headers: init.cookie ? { cookie: init.cookie } : {} },
      (res) => {
        const count = res.rawHeaders.filter((value, i) => i % 2 === 0 && value.toLowerCase() === name).length;
        res.resume();
        res.on('end', () => resolve(count));
        res.on('error', reject);
      },
    );
    req.on('error', reject);
    req.end();
  });
}
