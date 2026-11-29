import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import { sql } from "drizzle-orm";
import type pg from "pg";
import type { PgBoss } from "pg-boss";
import { z } from "zod";
import {
  imbcRequestCreateSchema,
  imbcRequestAnswerSchema,
  operatorRequestCreateSchema,
  operatorRequestReplySchema,
  requestIdempotencySchema,
  requestListQuerySchema,
  requestReconciliationSchema,
  requestReconciliationQuerySchema,
  imbcRequestOwnSchema,
  imbcRequestStaffSchema,
  operatorRequestOwnSchema,
  operatorRequestStaffSchema,
  operatorRequestManufacturerSchema,
  imbcRequestOwnListSchema,
  imbcRequestStaffListSchema,
  operatorRequestOwnListSchema,
  operatorRequestStaffListSchema,
  operatorRequestManufacturerListSchema,
  requestCapabilitiesSchema,
  type RequestCapabilities,
  type Action,
} from "@imbc/contracts";
import { isUuid } from "../../common/actor-transaction.js";
import { AuditService } from "../../common/audit.service.js";
import { ProblemException, parseOrThrow } from "../../common/problem.js";
import { parseResponse } from "../../common/response.js";
import { PG_POOL, type Database } from "../../database/database.module.js";
import { QUEUE } from "../../infra/infra.module.js";
import type { AuthUser } from "../auth/auth.types.js";
import { profileCandidateRevisions } from "../profiles/profile-candidate.js";
import {
  requestAction,
  requestProfile,
  requestCanAction,
  missing,
  denied,
  conflict,
  type RequestMode,
} from "./request-scope.js";
import {
  table,
  owner,
  lockedRequest,
  normalizeRequest,
  clockRequest,
  requestView,
  requestViews,
  type RequestKind,
  type RequestNative,
} from "./request-store.js";
import { commitRequest, type RequestHook } from "./request-operation.js";
const schema = (k: RequestKind, m: RequestMode): z.ZodType =>
  k === "imbc_request"
    ? m === "staff"
      ? imbcRequestStaffSchema
      : imbcRequestOwnSchema
    : m === "staff"
      ? operatorRequestStaffSchema
      : m === "manufacturer"
        ? operatorRequestManufacturerSchema
        : operatorRequestOwnSchema;
const listSchema = (k: RequestKind, m: RequestMode): z.ZodType =>
  k === "imbc_request"
    ? m === "staff"
      ? imbcRequestStaffListSchema.extend({capabilities:requestCapabilitiesSchema})
      : imbcRequestOwnListSchema.extend({capabilities:requestCapabilitiesSchema})
    : m === "staff"
      ? operatorRequestStaffListSchema.extend({capabilities:requestCapabilitiesSchema})
      : m === "manufacturer"
        ? operatorRequestManufacturerListSchema.extend({capabilities:requestCapabilitiesSchema})
        : operatorRequestOwnListSchema.extend({capabilities:requestCapabilitiesSchema});
@Injectable()
export class OperatorRequestsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: pg.Pool,
    private readonly audit: AuditService,
    @Inject(QUEUE) private readonly boss: PgBoss,
  ) {}
  protected async mutationHook(
    _phase: Parameters<RequestHook>[0],
    _tx: Database,
  ): Promise<void> {}
  private run<T>(
    a: AuthUser,
    k: RequestKind,
    m: RequestMode,
    action: Action,
    ip: string | null,
    work: Parameters<typeof requestAction<T>>[7],
  ) {
    return requestAction(
      this.pool,
      this.audit,
      a,
      m,
      action,
      "/v1/" + m + "/" + k,
      ip,
      work,
    );
  }
  list(
    a: AuthUser,
    k: RequestKind,
    m: RequestMode,
    q: unknown,
    ip: string | null = null,
  ) {
    return this.run(a, k, m, (k + ".read") as Action, ip, async (tx) => {
      const page = parseOrThrow(requestListQuerySchema, q),
        scope = sql`${owner(k, m, a)} ${page.status ? sql`and r.status=${page.status}` : sql``}`;
      if(page.capabilityProfileId&&m!=="operator")throw new ProblemException(400,"validation","Недопустимый контекст страницы");
      const data = (
        await tx.execute<{ total: number; natives: RequestNative[] }>(
          sql`with scoped as(select *from ${table(k)} r where ${scope}),page as(select *from scoped order by created_at desc,id desc limit ${page.limit} offset ${page.offset})select(select count(*)::int from scoped)total,coalesce((select jsonb_agg(request_native_row(to_jsonb(r),${k})order by created_at desc,id desc)from page r),'[]'::jsonb)natives`,
        )
      ).rows[0]!;
      // Page is bounded100; metadata stays inside the same actor/policy transaction. Never fetch all records.
      const items = await requestViews(tx, k, data.natives, m);
      return parseResponse(
        listSchema(k, m),
        { items, total: data.total, offset: page.offset, limit: page.limit, capabilities:await this.capabilities(tx,a,k,m,null,page.capabilityProfileId??null) },
        "обращения",
      );
    });
  }
  private async capabilities(tx:Database,a:AuthUser,k:RequestKind,m:RequestMode,n:RequestNative|null,profileId:string|null):Promise<RequestCapabilities>{
    const caps={canSend:false,canReply:false,canAnswer:false,canReplay:false};
    if(m==='operator'){
      caps.canReplay=await requestCanAction(tx,a,m,(k+'.send') as Action);
      if(caps.canReplay){
        if(profileId){try{await requestProfile(tx,a,profileId,true);caps.canSend=true;}catch(e){if(!(e instanceof ProblemException)||![403,404].includes(e.getStatus()))throw e;}}
        else caps.canSend=k==='imbc_request';
      }
    }else if(n&&m==='manufacturer'&&k==='operator_request'){
      caps.canReplay=await requestCanAction(tx,a,m,'operator_request.reply');caps.canReply=caps.canReplay&&n.status==='open';
    }else if(n&&m==='staff'&&k==='imbc_request'&&a.role==='expert'){
      caps.canReplay=await requestCanAction(tx,a,m,'imbc_request.answer');caps.canAnswer=caps.canReplay&&n.status==='open';
    }
    return caps;
  }
  read(a:AuthUser,k:RequestKind,m:RequestMode,id:string,ip:string|null=null){return this.readCurrent(a,k,m,id,ip).then(v=>v.record);}
  readCurrent(
    a: AuthUser,
    k: RequestKind,
    m: RequestMode,
    id: string,
    ip: string | null = null,
  ) {
    return this.run(a, k, m, (k + ".read") as Action, ip, async (tx) => {
      if (!isUuid(id)) throw missing();
      const n = await lockedRequest(tx, k, m, a, id);
      if (!n) throw missing();
      return parseResponse(
        z.strictObject({record:schema(k,m),capabilities:requestCapabilitiesSchema}),
        {record:await requestView(tx,k,n,m),capabilities:await this.capabilities(tx,a,k,m,n,null)},
        "обращение",
      );
    });
  }
  create(
    a: AuthUser,
    k: RequestKind,
    body: unknown,
    key: unknown,
    profileId: string | null = null,
    ip: string | null = null,
  ) {
    return this.run(
      a,
      k,
      "operator",
      (k + ".send") as Action,
      ip,
      async (tx, q) => {
        const input =
            k === "imbc_request"
              ? parseOrThrow(imbcRequestCreateSchema, body)
              : parseOrThrow(operatorRequestCreateSchema, body),
          pid =
            k === "imbc_request"
              ? (input as z.infer<typeof imbcRequestCreateSchema>).profileId
              : profileId;
        if (
          (k === "operator_request" && !pid) ||
          (pid !== null && !isUuid(pid))
        )
          throw missing();
        const action = k + ".sent",
          uuid = parseOrThrow(requestIdempotencySchema, key).toLowerCase(),
          fp = await this.fingerprint(tx, action, pid, null, input),
          old = await this.replay(tx, a, uuid, fp, action, pid, null);
        if (old)
          return parseResponse(
            schema(k, "operator"),
            old,
            "подтверждение обращения",
          );
        const profile = pid ? await requestProfile(tx, a, pid, true) : null,
          at = await clockRequest(tx, null),
          id = randomUUID();
        const n = await normalizeRequest(tx, k, {
          id,
          legacy_source_id: null,
          legacy_source_hash: null,
          profile_id: profile?.profileId ?? null,
          manufacturer_organization_id: profile?.org ?? null,
          ...(k === "imbc_request"
            ? {
                sender_user_id: a.id,
                operator_organization_id: a.organizationId,
                subject: (input as z.infer<typeof imbcRequestCreateSchema>)
                  .subject,
                message: (input as z.infer<typeof imbcRequestCreateSchema>)
                  .message,
              }
            : {
                section_kind: (
                  input as z.infer<typeof operatorRequestCreateSchema>
                ).sectionKind,
                free_text: (
                  input as z.infer<typeof operatorRequestCreateSchema>
                ).freeText,
              }),
          status: "open",
          reply: null,
          replied_by: null,
          replied_at: null,
          created_at: at,
          updated_at: at,
        });
        const party = { senderId: a.id, operatorOrg: a.organizationId },
          staffView = await requestView(tx, k, n, "staff", party),
          receipt = await requestView(tx, k, n, "operator", party);
        let contactsId: string | null = null,
          contacts: unknown[] = [];
        if (k === "operator_request") {
          contactsId =
            (
              await profileCandidateRevisions(tx, {
                profileId: profile!.profileId,
                organizationId: profile!.org,
              })
            ).find((s) => s.kind === "contacts")?.revisionId ?? null;
          if (!contactsId) throw missing();
          const languageAccountId =
            (
              await tx.execute<{ id: string }>(
                sql`select id from user_accounts where organization_id=${profile!.org} and role='manufacturer'order by id limit 1`,
              )
            ).rows[0]?.id ?? null;
          contacts = (
            await tx.execute<{ id: string; email: string | null }>(
              sql`select id,email from contact where section_revision_id=${contactsId} and organization_id=${profile!.org} order by position_in_list,id for share`,
            )
          ).rows.map((c) => ({
            contactId: c.id,
            email: c.email?.trim() || null,
            languageAccountId,
          }));
        }
        await commitRequest(tx, q, this.boss, {
          kind: k,
          actorId: a.id,
          actorOrg: a.organizationId,
          ...party,
          before: null,
          after: n,
          beforeView: null,
          staffView,
          receipt,
          body: input,
          key: uuid,
          fingerprint: fp,
          action,
          contactsId,
          contacts,
          ip,
          hook: (phase, t) => this.mutationHook(phase, t),
        });
        return parseResponse(schema(k, "operator"), receipt, "обращение");
      },
    );
  }
  answer(
    a: AuthUser,
    k: RequestKind,
    id: string,
    body: unknown,
    key: unknown,
    ip: string | null = null,
  ) {
    const mode = k === "imbc_request" ? "staff" : "manufacturer";
    return this.run(
      a,
      k,
      mode,
      k === "imbc_request" ? "imbc_request.answer" : "operator_request.reply",
      ip,
      (tx, q) => this.answerInTransaction(tx,q,a,k,id,body,key,ip),
    );
  }
  /** Shared first R2 reply: mirror, audit, and pg-boss outbox commit on the same connection. */
  async answerInTransaction(
    tx: Database, q: import("../../database/transaction.js").QueueDb, a: AuthUser, k: RequestKind,
    id: string, body: unknown, key: unknown, ip: string | null = null,
  ) {
    const mode = k === "imbc_request" ? "staff" : "manufacturer";
    if (!(await requestCanAction(tx,a,mode,k === "imbc_request" ? "imbc_request.answer" : "operator_request.reply"))) throw denied();
    if (!isUuid(id)) throw missing();
    const input =
        k === "imbc_request"
          ? parseOrThrow(imbcRequestAnswerSchema, body)
          : parseOrThrow(operatorRequestReplySchema, body),
      uuid = parseOrThrow(requestIdempotencySchema, key).toLowerCase();
    const before = await lockedRequest(tx, k, mode, a, id);
    if (!before) throw missing();
    const action =
        k === "operator_request"
          ? "operator_request.replied"
          : input.reply === null
            ? "imbc_request.closed"
            : "imbc_request.answered",
      fp = await this.fingerprint(tx, action, before.profile_id, id, input),
      old = await this.replay(
        tx,
        a,
        uuid,
        fp,
        action,
        before.profile_id,
        id,
      );
    if (old)
      return parseResponse(schema(k, mode), old, "подтверждение ответа");
    if (
      before.status !== "open" ||
      before.updated_at !== input.expectedUpdatedAt
    )
      throw conflict();
    const at = await clockRequest(tx, before),
      after = await normalizeRequest(tx, k, {
        ...before,
        status: "closed",
        reply: input.reply,
        replied_by: input.reply === null ? null : a.id,
        replied_at: input.reply === null ? null : at,
        updated_at: at,
      });
    // Server-only provenance for sealing and requester-only mail. Never part of manufacturer receipt/read projection.
    const party =
      k === "imbc_request"
        ? {
            senderId: before.sender_user_id!,
            operatorOrg: before.operator_organization_id!,
          }
        : (
            await tx.execute<{ senderId: string; operatorOrg: string }>(
              sql`select sender_user_id as "senderId",operator_organization_id as "operatorOrg"from operator_request_party where operator_request_id=${id}`,
            )
          ).rows[0]!;
    const beforeView = await requestView(tx, k, before, "staff"),
      staffView = await requestView(tx, k, after, "staff"),
      receipt = await requestView(tx, k, after, mode);
    await commitRequest(tx, q, this.boss, {
      kind: k,
      actorId: a.id,
      actorOrg: a.organizationId,
      ...party,
      before,
      after,
      beforeView,
      staffView,
      receipt,
      body: input,
      key: uuid,
      fingerprint: fp,
      action,
      contactsId: null,
      contacts: [],
      ip,
      hook: (phase, t) => this.mutationHook(phase, t),
    });
    return parseResponse(schema(k, mode), receipt, "ответ");
  }
  reconciliation(a: AuthUser, q: unknown, ip: string | null = null) {
    return this.run(
      a,
      "imbc_request",
      "staff",
      "imbc_request.read",
      ip,
      async (tx) => {
        const p = parseOrThrow(requestReconciliationQuerySchema, q);
        const result = (
          await tx.execute(
            sql`with s as(select c.source_table as "sourceTable",c.source_id as "sourceId",c.original_hash as "sourceHash",c.source_revision as "sourceRevision",m.issue_codes as "issueCodes",m.imbc_request_id as "imbcRequestId",m.operator_request_id as "operatorRequestId",c.original_record as "original"from request_legacy_capture c join request_legacy_mapping m using(source_table,source_id)where cardinality(m.issue_codes)>0),page as(select *from s order by "sourceTable","sourceId"limit ${p.limit} offset ${p.offset})select(select count(*)::int from s)total,coalesce((select jsonb_agg(page)from page),'[]'::jsonb)items,${p.offset}::int as "offset",${p.limit}::int as "limit"`,
          )
        ).rows[0];
        return parseResponse(
          requestReconciliationSchema,
          result,
          "разбор исходных обращений",
        );
      },
    );
  }
  private async fingerprint(
    tx: Database,
    action: string,
    profileId: string | null,
    id: string | null,
    input: unknown,
  ) {
    return (
      await tx.execute<{ hash: string }>(
        sql`select request_record_hash(jsonb_build_object('action',${action}::text,'profileId',${profileId}::uuid,'requestId',${id}::uuid,'input',${JSON.stringify(input)}::jsonb))hash`,
      )
    ).rows[0]!.hash;
  }
  private async replay(
    tx: Database,
    a: AuthUser,
    key: string,
    fp: string,
    action: string,
    pid: string | null,
    id: string | null,
  ) {
    const op = (
      await tx.execute<{
        actorOrg: string;
        fp: string;
        action: string;
        pid: string | null;
        id: string;
        receipt: unknown;
        valid: boolean;
      }>(
        sql`select op.actor_organization_id as "actorOrg",op.request_fingerprint fp,op.action,op.profile_id pid,coalesce(op.imbc_request_id,op.operator_request_id)id,op.response_receipt receipt,op.response_hash=request_record_hash(op.response_receipt)and op.after_hash=request_record_hash(op.after_record)and a.diff->'after'=op.after_record and a.diff->'requestBody'=op.request_body and a.diff->>'operationId'=op.id::text and a.user_id=op.actor_id and a.organization_id=op.actor_organization_id and a.action=op.action and a.outcome='ok' valid from request_operation op join audit_entries a on a.id=op.audit_entry_id where op.actor_id=${a.id} and op.idempotency_key=${key}`,
      )
    ).rows[0];
    if (!op) return null;
    if (
      op.actorOrg !== a.organizationId ||
      op.fp !== fp ||
      op.action !== action ||
      op.pid !== pid ||
      (id !== null && op.id !== id)
    )
      throw conflict();
    if (!op.valid) throw Error("Request receipt lacks exact immutable audit");
    return op.receipt;
  }
}
