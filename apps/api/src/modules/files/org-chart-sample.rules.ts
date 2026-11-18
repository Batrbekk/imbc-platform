import { type Role } from '@imbc/contracts';
import { eq } from 'drizzle-orm';
import { orgChartSample } from '../../database/schema/index.js';
import { policyForTransaction, type PolicyEngine } from '../../common/policy.js';
import type { FileReadRule } from './file-access.js';

/*
 * Правила образца оргструктуры без зависимостей API-сервиса: их подключают `FILE_READ_RULES` (чтение файла) и
 * доменная регистрация образца, а маршруты образца берут отсюда `orgChartSampleAccess`.
 */

/** Доступ к образцам: `any` — любой образец, `current` — только текущий, `null` — никакой. */
export type OrgChartSampleAccess = 'any' | 'current' | null;

/**
 * Кто читает образцы (ADM-11, MAN-19, расхождение 2 плана этапа 2): роли с `reference.read` (администратор,
 * директор) — любой образец; роль, у которой `profile.edit` равен `own` (производитель), — только текущий; SME,
 * оператор и наблюдатель — никакой. Одна функция для правила чтения файла и маршрутов текущего образца.
 */
export function orgChartSampleAccess(role: Role, policy: Pick<PolicyEngine, 'can'>): OrgChartSampleAccess {
  if (policy.can(role, 'reference.read')) return 'any';
  if (policy.can(role, 'profile.edit') === 'own') return 'current';
  return null;
}

/**
 * Право на файл образца (GEN-09): `any` — да; `current` — только если строка `org_chart_sample` этого файла
 * текущая. Прежний образец производителю закрыт; фактические байты версии
 * проверяет затем `FilesService` (DATA-06).
 */
export const orgChartSampleReadRule: FileReadRule = async ({ tx, auth, file }) => {
  const access = orgChartSampleAccess(auth.user.role, await policyForTransaction(tx));
  if (access === 'any') return { allowed: true, versions: 'latest' };
  if (access !== 'current') return { allowed: false };
  const [sample] = await tx
    .select({ isCurrent: orgChartSample.isCurrent })
    .from(orgChartSample)
    .where(eq(orgChartSample.fileObjectId, file.id));
  return sample?.isCurrent === true ? { allowed: true, versions: 'latest' } : { allowed: false };
};

