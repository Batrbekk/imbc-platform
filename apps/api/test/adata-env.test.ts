import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { loadEnv } from '../src/config/env.js';
import { AdataDispatcher, quarterStart } from '../src/modules/adata/adata-dispatcher.js';

const source: NodeJS.ProcessEnv = {
  NODE_ENV: 'production',
  PUBLIC_URL: 'https://imbc.example',
  DATABASE_URL: 'postgresql://unused',
  S3_ENDPOINT: 'http://storage:9000',
  S3_ACCESS_KEY: 'unused',
  S3_SECRET_KEY: 'unused',
  OIDC_ISSUER: 'https://imbc.example/kc/realms/imbc',
  OIDC_CLIENT_SECRET: 'unused',
  KEYCLOAK_ADMIN_CLIENT_SECRET: 'unused',
  SESSION_SECRET: 'test-only-session-secret-with-32-characters',
};

describe('Конфигурация коннектора Adata (EXT-02, NFR-10)', () => {
  it('automatic dispatch is off by default and needs an explicit true', () => {
    expect(loadEnv(source).ADATA_AUTOMATIC_DISPATCH_ENABLED).toBe(false);
    expect(loadEnv({ ...source, ADATA_AUTOMATIC_DISPATCH_ENABLED: 'true' }).ADATA_AUTOMATIC_DISPATCH_ENABLED).toBe(true);
    expect(() => loadEnv({ ...source, ADATA_AUTOMATIC_DISPATCH_ENABLED: 'yes' })).toThrow(/ADATA_AUTOMATIC_DISPATCH_ENABLED/);
  });
  it('the quarterly sweep of all companies is off by default and needs an explicit true (owner decision 30.11.2026)', async () => {
    expect(loadEnv(source).ADATA_QUARTERLY_SYNC_ENABLED).toBe(false);
    expect(loadEnv({ ...source, ADATA_QUARTERLY_SYNC_ENABLED: 'true' }).ADATA_QUARTERLY_SYNC_ENABLED).toBe(true);
    expect(() => loadEnv({ ...source, ADATA_QUARTERLY_SYNC_ENABLED: '1' })).toThrow(/ADATA_QUARTERLY_SYNC_ENABLED/);
    const connect = vi.fn();
    const enabled = { ...source, PROCESS_ROLE: 'worker', ADATA_API_TOKEN: 'synthetic-fixture', ADATA_MONTHLY_LIMIT: '1',
      ADATA_QUARTERLY_SYNC_ENABLED: 'true' };
    for (const inputs of [{ ...enabled, ADATA_QUARTERLY_SYNC_ENABLED: 'false' }, { ...enabled, PROCESS_ROLE: 'api' },
      { ...enabled, ADATA_API_TOKEN: '' }, { ...enabled, ADATA_MONTHLY_LIMIT: '0' }])
      await expect(new AdataDispatcher({ connect } as never, {} as never, loadEnv(inputs), {} as never).run()).resolves.toBe(0);
    expect(connect).not.toHaveBeenCalled();
  });
  it('quarter boundaries follow Asia/Almaty calendar quarters', () => {
    expect(quarterStart(new Date('2026-12-31T18:59:59Z'))).toBe('2026-10-01');
    expect(quarterStart(new Date('2026-12-31T19:00:00Z'))).toBe('2027-01-01');
    expect(quarterStart(new Date('2026-11-30T10:00:00Z'), 1)).toBe('2027-01-01');
    expect(quarterStart(new Date('2027-05-10T10:00:00Z'), 1)).toBe('2027-07-01');
  });
  it('keeps dispatch inert without the worker role, explicit flag, token, or positive allowance', async () => {
    const connect = vi.fn();
    const send = vi.fn();
    const record = vi.fn();
    const worker = { ...source, PROCESS_ROLE: 'worker', ADATA_API_TOKEN: 'synthetic-fixture', ADATA_MONTHLY_LIMIT: '1' };
    const enabled = { ...worker, ADATA_AUTOMATIC_DISPATCH_ENABLED: 'true' };
    for (const inputs of [
      worker,
      { ...enabled, PROCESS_ROLE: 'api' },
      { ...enabled, ADATA_API_TOKEN: '' },
      { ...enabled, ADATA_MONTHLY_LIMIT: '0' },
    ]) {
      const service = new AdataDispatcher({ connect } as never, { send } as never, loadEnv(inputs), { record } as never);
      await expect(service.run()).resolves.toBe(0);
    }
    expect(connect).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });
  it('пустой токен — коннектор выключен, лимит по умолчанию 3000', () => {
    for (const token of [undefined, '']) {
      const env = loadEnv({ ...source, ADATA_API_TOKEN: token });
      expect(env.ADATA_API_TOKEN).toBeUndefined();
      expect(env.ADATA_MONTHLY_LIMIT).toBe(3000);
    }
    const token = randomBytes(16).toString('hex');
    const env = loadEnv({ ...source, ADATA_API_TOKEN: ` ${token} `, ADATA_MONTHLY_LIMIT: '0' });
    expect(env.ADATA_API_TOKEN === token).toBe(true);
    expect(env.ADATA_MONTHLY_LIMIT).toBe(0);
  });

  it('токен из одних пробелов — коннектор выключен, worker стартует (EXT-02)', () => {
    for (const token of [' ', '   ', '\t', ' \n\t ']) {
      const env = loadEnv({ ...source, ADATA_API_TOKEN: token });
      expect(env.ADATA_API_TOKEN).toBeUndefined();
    }
  });

  it('лимит: пустая строка — по умолчанию 3000; больше 3000 — ошибка конфигурации (IMBC-07)', () => {
    expect(loadEnv({ ...source, ADATA_MONTHLY_LIMIT: '' }).ADATA_MONTHLY_LIMIT).toBe(3000);
    expect(loadEnv({ ...source, ADATA_MONTHLY_LIMIT: '3000' }).ADATA_MONTHLY_LIMIT).toBe(3000);
    expect(loadEnv({ ...source, ADATA_MONTHLY_LIMIT: '25' }).ADATA_MONTHLY_LIMIT).toBe(25);
    for (const limit of ['3001', '30000'])
      expect(() => loadEnv({ ...source, ADATA_MONTHLY_LIMIT: limit })).toThrow(/ADATA_MONTHLY_LIMIT/);
  });

  it('отрицательный лимит — ошибка конфигурации, в тексте ошибки нет значения токена', () => {
    const token = randomBytes(16).toString('hex');
    for (const input of [
      { ADATA_API_TOKEN: token, ADATA_MONTHLY_LIMIT: '-1' },
      { ADATA_API_TOKEN: token, ADATA_MONTHLY_LIMIT: '2.5' },
      { ADATA_API_TOKEN: `${token}${'x'.repeat(512)}`, ADATA_MONTHLY_LIMIT: '-1' },
    ]) {
      let message = '';
      try {
        loadEnv({ ...source, ...input });
      } catch (error) {
        message = `${String(error)}\n${(error as Error).stack}`;
      }
      expect(message).toContain('Некорректная конфигурация окружения');
      expect(message).toContain('ADATA_MONTHLY_LIMIT');
      expect(message.includes(token), 'текст ошибки содержит токен').toBe(false);
    }
  });
});
