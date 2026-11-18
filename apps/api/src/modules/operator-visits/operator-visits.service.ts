import { createHash, randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { sql } from "drizzle-orm";
import type pg from "pg";
import { z } from "zod";
import {
  operatorVisitCreateSchema,
  operatorVisitDecisionSchema,
  operatorVisitReadSchema,
  operatorVisitReviewReadSchema,
  operatorVisitQuerySchema,
  operatorVisitsReadSchema,
  operatorVisitReviewsReadSchema,
  operatorVisitHistoryQuerySchema,
  operatorVisitHistorySchema,
  type OperatorVisitRead,
  type OperatorVisitReviewRead,
} from "@imbc/contracts";
import { isUuid } from "../../common/actor-transaction.js";
import { AuditService } from "../../common/audit.service.js";
import { parseOrThrow, ProblemException } from "../../common/problem.js";
import { parseResponse } from "../../common/response.js";
import { PG_POOL, type Database } from "../../database/database.module.js";
import type { AuthUser } from "../auth/auth.types.js";
import {
  runVisitAction,
  VisitMissing,
  type VisitMode,
  type VisitScope,
} from "./visit-scope.js";
import {
  lockedVisit,
  normalizeVisit,
  visitClock,
  visitView,
  visitReceiptCapabilities,
  type VisitNative,
} from "./visit-store.js";
import { replaceVisit, type VisitHook } from "./visit-operation.js";
const route = "/v1/profiles/:profileId/operator-visits",
  staffRoute = "/v1/profiles/:profileId/operator-visit-reviews";
const conflict = () =>
  new ProblemException(
    409,
    "conflict",
    "Запись изменилась или ключ запроса уже использован. Обновите данные.",
  );
const hash = (action: string, p: string, id: string | null, input: unknown) =>
  createHash("sha256")
    .update(
      JSON.stringify({
        action,
        profileId: p.toLowerCase(),
        visitId: id?.toLowerCase() ?? null,
        input,
      }),
    )
    .digest("hex");
@Injectable()
export class OperatorVisitsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    private readonly audit: AuditService,
  ) {}
  protected async mutationHook(
    _phase: Parameters<VisitHook>[0],
    _tx: Database,
  ): Promise<void> {}
  private run<T>(
    a: AuthUser,
    p: string,
    mode: VisitMode,
    suffix: string,
    ip: string | null,
    work: (tx: Database, s: VisitScope) => Promise<T>,
  ) {
    return runVisitAction(
      this.pool,
      this.audit,
      a,
      p,
      mode,
      (mode === "operator" ? route : staffRoute) + suffix,
      ip,
      (tx, _q, s) => work(tx, s),
    );
  }
  list(
    a: AuthUser,
    p: string,
    query: unknown,
    staff: boolean,
    ip: string | null = null,
  ) {
    return this.run(
      a,
      p,
      staff ? "staff_read" : "operator",
      "",
      ip,
      async (tx, s) => {
        const page = parseOrThrow(operatorVisitQuerySchema, query),
          result = (
            await tx.execute<{
              items: unknown[];
              total: number;
            }>(sql`with scoped as(select * from operator_visit_mark n
   where n.profile_id=${s.profileId} and n.manufacturer_organization_id=${s.manufacturerOrganizationId} ${s.operatorOrganizationId === null ? sql`` : sql`and n.operator_organization_id=${s.operatorOrganizationId}`}),
   page as(select * from scoped order by recorded_at desc,id desc limit ${page.limit} offset ${page.offset})
   select(select count(*)::int from scoped) as total,coalesce((select jsonb_agg(operator_visit_view(to_jsonb(n),${staff}) order by recorded_at desc,id desc) from page n),'[]'::jsonb) as items`)
          ).rows[0]!;
        const value = {
          profileId: s.profileId,
          organizationName: s.organizationName,
          ...result,
          ...page,
        };
        return staff
          ? parseResponse(
              operatorVisitReviewsReadSchema,
              { ...value, canDecide: s.canDecide },
              "визиты операторов",
            )
          : parseResponse(operatorVisitsReadSchema, value, "визиты оператора");
      },
    );
  }
  read(
    a: AuthUser,
    p: string,
    id: string,
    staff: boolean,
    ip: string | null = null,
  ) {
    return this.run(
      a,
      p,
      staff ? "staff_read" : "operator",
      "/:visitId",
      ip,
      async (tx, s) => {
        if (!isUuid(id)) throw new VisitMissing();
        const row = await lockedVisit(tx, s, id);
        if (!row) throw new VisitMissing();
        return staff ? visitView(tx, row, true) : visitView(tx, row, false);
      },
    );
  }
  create(
    a: AuthUser,
    p: string,
    body: unknown,
    idempotency: unknown,
    ip: string | null = null,
  ) {
    return this.run(a, p, "operator", "", ip, async (tx, s) => {
      const input = parseOrThrow(operatorVisitCreateSchema, body),
        key = parseOrThrow(z.uuid(), idempotency).toLowerCase(),
        fingerprint = hash("create", s.profileId, null, input);
      const replay = await this.replay(
        tx,
        s,
        a.id,
        key,
        fingerprint,
        "operator_visit.created",
        null,
      );
      if (replay)
        return parseResponse(
          operatorVisitReadSchema,
          replay,
          "подтверждение визита",
        );
      let version: { id: string; number: number } | null = null;
      if (input.fileId) {
        const current = (
          await tx.execute<{
            id: string;
            number: number;
            available: boolean;
            uploadedBy: string;
          }>(sql`select v.id,v.version_number as number,v.storage_verified_at is not null as available,v.uploaded_by as "uploadedBy" from file_object f join file_version v on v.file_object_id=f.id
   where f.id=${input.fileId} and f.organization_id=${s.operatorOrganizationId} and f.purpose='operator_visit_file' and f.data_class='d_operator' and f.purge_requested_at is null
   order by v.version_number desc limit 1 for share of f,v`)
        ).rows[0];
        version =
          current?.available && current.uploadedBy === a.id ? current : null;
        if (!version)
          throw new ProblemException(
            400,
            "validation_failed",
            "Файл визита недоступен.",
          );
      }
      const after = await normalizeVisit(tx, {
        id: randomUUID(),
        profile_id: s.profileId,
        manufacturer_organization_id: s.manufacturerOrganizationId,
        operator_organization_id: s.operatorOrganizationId!,
        visited_on: input.visitedOn,
        file_object_id: input.fileId,
        file_version_id: version?.id ?? null,
        file_version_number: version?.number ?? null,
        recorded_by: a.id,
        recorded_at: await visitClock(tx, null),
        decision: "waiting",
        decided_by: null,
        decided_at: null,
      });
      const afterView = await visitView(tx, after, true),
        receipt = await visitView(tx, after, false);
      await replaceVisit(tx, {
        actorId: a.id,
        ip,
        before: null,
        after,
        beforeView: null,
        afterView,
        receipt,
        key,
        fingerprint,
        hook: (phase, t) => this.mutationHook(phase, t),
      });
      return receipt;
    });
  }
  decide(
    a: AuthUser,
    p: string,
    id: string,
    body: unknown,
    idempotency: unknown,
    ip: string | null = null,
  ) {
    return this.run(
      a,
      p,
      "staff_edit",
      "/:visitId/decision",
      ip,
      async (tx, s) => {
        if (!isUuid(id)) throw new VisitMissing();
        const input = parseOrThrow(operatorVisitDecisionSchema, body),
          key = parseOrThrow(z.uuid(), idempotency).toLowerCase(),
          fingerprint = hash("decide", s.profileId, id, input);
        const replay = await this.replay(
          tx,
          s,
          a.id,
          key,
          fingerprint,
          "operator_visit.decided",
          id,
        );
        if (replay)
          return parseResponse(
            operatorVisitReviewReadSchema,
            replay,
            "подтверждение решения",
          );
        const before = await lockedVisit(tx, s, id);
        if (!before) throw new VisitMissing();
        if (
          before.decision !== input.expectedDecision ||
          !(
            await tx.execute<{ matches: boolean }>(
              sql`select ${before.decided_at}::timestamptz is not distinct from ${input.expectedDecidedAt}::timestamptz as matches`,
            )
          ).rows[0]!.matches
        )
          throw conflict();
        const after = await normalizeVisit(tx, {
            ...before,
            decision: input.decision,
            decided_by: a.id,
            decided_at: await visitClock(tx, before),
          }),
          beforeView = await visitView(tx, before, true),
          afterView = await visitView(tx, after, true);
        await replaceVisit(tx, {
          actorId: a.id,
          ip,
          before,
          after,
          beforeView,
          afterView,
          receipt: afterView,
          key,
          fingerprint,
          hook: (phase, t) => this.mutationHook(phase, t),
        });
        return afterView;
      },
    );
  }
  history(
    a: AuthUser,
    p: string,
    id: string,
    query: unknown,
    ip: string | null = null,
  ) {
    return this.run(
      a,
      p,
      "staff_read",
      "/:visitId/history",
      ip,
      async (tx, s) => {
        if (!isUuid(id) || !(await lockedVisit(tx, s, id)))
          throw new VisitMissing();
        const page = parseOrThrow(operatorVisitHistoryQuerySchema, query);
        const scope = sql`op.visit_id=${id} and op.profile_id=${s.profileId} and op.manufacturer_organization_id=${s.manufacturerOrganizationId}`;
        if (
          page.beforeId &&
          !(
            await tx.execute(
              sql`select op.audit_entry_id from operator_visit_operation op where ${scope} and op.audit_entry_id=${page.beforeId}`,
            )
          ).rows.length
        )
          throw new VisitMissing();
        const rows = (
          await tx.execute<{
            id: string;
            at: string;
            action: string;
            actorName: string | null;
            before: unknown;
            after: unknown;
          }>(sql`select a.id,to_char(a.at at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') as at,a.action,u.full_name as "actorName",
   a.diff->'beforeView' as before,a.diff->'afterView' as after from operator_visit_operation op join audit_entries a on a.id=op.audit_entry_id left join user_accounts u on u.id=op.actor_id
   where ${scope} and a.user_id=op.actor_id and a.organization_id=op.operator_organization_id and a.action=op.action and a.object_type='operator_visit' and a.object_id=op.visit_id::text and a.outcome='ok'
   ${page.beforeId ? sql`and(a.at,a.id)<(select at,id from audit_entries where id=${page.beforeId})` : sql``} order by a.at desc,a.id desc limit ${page.limit + 1}`)
        ).rows;
        const items = await Promise.all(
          rows
            .slice(0, page.limit)
            .map(async (row) => ({
              ...row,
              before:
                row.before === null
                  ? null
                  : await visitReceiptCapabilities(
                      tx,
                      parseResponse(
                        operatorVisitReviewReadSchema,
                        row.before,
                        "история визита",
                      ),
                    ),
              after: await visitReceiptCapabilities(
                tx,
                parseResponse(
                  operatorVisitReviewReadSchema,
                  row.after,
                  "история визита",
                ),
              ),
            })),
        );
        return parseResponse(
          operatorVisitHistorySchema,
          {
            items,
            nextCursor: rows.length > page.limit ? items.at(-1)!.id : null,
          },
          "история визита",
        );
      },
    );
  }
  private async replay(
    tx: Database,
    s: VisitScope,
    actorId: string,
    key: string,
    fingerprint: string,
    action: string,
    id: string | null,
  ): Promise<OperatorVisitRead | OperatorVisitReviewRead | null> {
    const op = (
      await tx.execute<{
        visitId: string;
        profileId: string;
        manufacturerOrganizationId: string;
        operatorOrganizationId: string;
        action: string;
        fingerprint: string;
        receipt: unknown;
        valid: boolean;
      }>(sql`select op.visit_id as "visitId",op.profile_id as "profileId",op.manufacturer_organization_id as "manufacturerOrganizationId",op.operator_organization_id as "operatorOrganizationId",
   op.action,op.request_fingerprint as fingerprint,op.response_receipt as receipt,op.response_hash=operator_visit_row_hash(op.response_receipt) and op.after_hash=operator_visit_row_hash(op.after_record)
   and a.diff->'after'=op.after_record and a.diff->>'operationId'=op.id::text and a.diff->>'requestFingerprint'=op.request_fingerprint and a.user_id=op.actor_id
   and a.organization_id=op.operator_organization_id and a.action=op.action and a.object_type='operator_visit' and a.object_id=op.visit_id::text and a.outcome='ok' as valid
   from operator_visit_operation op join audit_entries a on a.id=op.audit_entry_id where op.actor_id=${actorId} and op.idempotency_key=${key}`)
    ).rows[0];
    if (!op) return null;
    if (
      op.profileId !== s.profileId ||
      op.manufacturerOrganizationId !== s.manufacturerOrganizationId ||
      (s.operatorOrganizationId !== null &&
        op.operatorOrganizationId !== s.operatorOrganizationId) ||
      op.action !== action ||
      op.fingerprint !== fingerprint ||
      (id !== null && op.visitId.toLowerCase() !== id.toLowerCase())
    )
      throw conflict();
    if (!op.valid)
      throw new Error("Visit replay lacks immutable correlated audit");
    const receipt =
      action === "operator_visit.created"
        ? parseResponse(
            operatorVisitReadSchema,
            op.receipt,
            "подтверждение визита",
          )
        : parseResponse(
            operatorVisitReviewReadSchema,
            op.receipt,
            "подтверждение решения",
          );
    if (
      receipt.id !== op.visitId ||
      receipt.profileId !== s.profileId ||
      receipt.operatorOrganizationId !== op.operatorOrganizationId
    )
      throw new Error("Visit receipt scope mismatch");
    return visitReceiptCapabilities(tx, receipt);
  }
}
