import { activityAuditViewer, RELEASE_POLICY_RULES } from '@imbc/contracts';
import { Logger } from '@nestjs/common';
import type pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import type { AuditService } from '../src/common/audit.service.js';
import { ActivityAuditService } from '../src/modules/audit/activity-audit.service.js';
import type { AuthUser } from '../src/modules/auth/auth.types.js';

const actor: AuthUser = {
  id: '00000000-0000-4000-8000-000000000001',
  organizationId: '00000000-0000-4000-8000-000000000002',
  organizationType: 'imbc',
  role: 'expert',
  email: 'audit-denial@fixture.local',
  fullName: null,
  locale: 'en',
};
const otherViewer = activityAuditViewer({ ...actor, id: '00000000-0000-4000-8000-000000000003' });
const variants = {
  revoked: { title: 'Нет прав на это действие', passedActorLock: false },
  roleChanged: { title: 'Нет доступа к журналу.', passedActorLock: true },
  viewerChanged: { title: 'Изменился активный сеанс.', passedActorLock: true },
} as const;
type Variant = keyof typeof variants;

function stand(variant: Variant, sinkFails: boolean) {
  const role = variant === 'roleChanged' ? 'director' : actor.role;
  const rules = RELEASE_POLICY_RULES.map(rule => variant === 'revoked' &&
    rule.role === actor.role && rule.action === 'lps.read' && rule.dataClass === 'g_lps'
    ? { ...rule, effect: 'deny' as const }
    : rule);
  const queries: string[] = [];
  const auditAfter: (string | undefined)[] = [];
  const client = {
    async query(sql: string | { text: string }) {
      const command = (typeof sql === 'string' ? sql : sql.text).toLowerCase();
      queries.push(command);
      if (command === 'begin' || command === 'rollback' || command.startsWith('set local ')) return { rows: [] };
      if (command.includes('for no key update')) return { rows: [[actor.id, role, 'active', null]] };
      if (command.includes('from policy_rule')) return { rows: rules };
      if (command.includes('for share of o')) {
        return { rows: [{ role, organizationId: actor.organizationId, type: actor.organizationType }] };
      }
      throw new Error('A denied request attempted to read the journal');
    },
    release() {},
  };
  const event = vi.fn(async () => {
    auditAfter.push(queries.at(-1));
    if (sinkFails) throw new Error(`private sink details: ${actor.email}`);
  });
  const service = new ActivityAuditService(
    { connect: async () => client } as unknown as pg.Pool,
    { record: event } as unknown as AuditService,
  );
  return { service, event, queries, auditAfter };
}

describe('audit authority denials', () => {
  const cases = (Object.keys(variants) as Variant[]).flatMap(variant =>
    [false, true].map(sinkFails => [variant, sinkFails] as const));
  it.each(cases)('preserves one 403 denial for %s (sink failure: %s)', async (variant, sinkFails) => {
    const { service, event, queries, auditAfter } = stand(variant, sinkFails);
    const log = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      const denied = await service.list(actor, {
        offset: 0, limit: 1,
        viewer: variant === 'viewerChanged' ? otherViewer : activityAuditViewer(actor),
      }, true).catch(error => error);
      expect(denied.getStatus()).toBe(403);
      expect(denied.getResponse()).toMatchObject({ code: 'forbidden', title: variants[variant].title });
      expect(queries.some(query => query.includes('for share of o'))).toBe(variants[variant].passedActorLock);
      expect(queries.filter(query => query === 'begin' || query === 'rollback')).toEqual(['begin', 'rollback']);
      expect(auditAfter).toEqual(['rollback']);
      expect(event).toHaveBeenCalledExactlyOnceWith({
        userId: actor.id, organizationId: actor.organizationId, action: 'lps.read',
        objectType: 'route', objectId: '/api/v1/lps/audit', outcome: 'denied', ip: null,
      });
      if (sinkFails) expect(log).toHaveBeenCalledExactlyOnceWith('Audit sink unavailable', 'Denied action audit failed');
      else expect(log).not.toHaveBeenCalled();
    } finally {
      log.mockRestore();
    }
  });
});
