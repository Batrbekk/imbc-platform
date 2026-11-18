import {destinationFor,roleHome} from '../src/auth.js';
import {ROLES} from '../src/enums.js';
import { describe, it, expect } from "vitest";
import {
  imbcRequestCreateSchema,
  imbcRequestAnswerSchema,
  operatorRequestCreateSchema,
  operatorRequestReplySchema,
  operatorRequestManufacturerSchema,
  requestListQuerySchema,
  operatorRequestManufacturerGetSchema,
  requestReconciliationQuerySchema,
} from "../src/operator-requests.js";
import { can } from "../src/policy.js";
import { RELEASE_POLICY_RULES } from "../src/policy-rules.js";
const id = "8a6eea22-5eb2-4e60-8e30-27757d3e4aca",
  at = "2026-11-17T00:00:00.123456Z";
const anon = {
  id,
  profileId: id,
  organizationName: "Fixture manufacturer",
  status: "open",
  sectionKind: "products",
  freeText: null,
  reply: null,
  repliedAt: null,
  createdAt: at,
  updatedAt: at,
};
describe("requests: typed scope and anonymous manufacturer boundary", () => {
  it("accepts subject/message and optional manufacturer without inventing a party", () =>
    expect(
      imbcRequestCreateSchema.parse({
        subject: " Question ",
        message: "Please help",
        profileId: null,
      }),
    ).toEqual({
      subject: "Question",
      message: "Please help",
      profileId: null,
    }));
  it.each([
    { sectionKind: "products", freeText: null },
    { sectionKind: null, freeText: "Data" },
    { sectionKind: "products", freeText: "Data" },
  ])("accepts specified section or text or both %s", (v) =>
    expect(operatorRequestCreateSchema.parse(v)).toEqual(v),
  );
  it.each([
    { sectionKind: null, freeText: null },
    { sectionKind: "products", freeText: " " },
    { sectionKind: "products", freeText: null, senderUserId: id },
    { sectionKind: "products", freeText: null, operatorOrganizationId: id },
  ])("rejects empty ask or injected source fields %s", (v) =>
    expect(operatorRequestCreateSchema.safeParse(v).success).toBe(false),
  );
  it.each([
    "operatorOrganizationId",
    "operatorOrganizationName",
    "senderUserId",
    "senderName",
    "operatorEmail",
    "auditEntryId",
    "operationId",
    "source",
  ])("strict manufacturer read rejects identity/technical field %s", (k) =>
    expect(
      operatorRequestManufacturerSchema.safeParse({ ...anon, [k]: id }).success,
    ).toBe(false),
  );
  it("only closed manufacturer requests may have exactly the reply and timestamp", () => {
    expect(operatorRequestManufacturerSchema.parse(anon)).toEqual(anon);
    expect(
      operatorRequestManufacturerSchema.safeParse({ ...anon, status: "closed" })
        .success,
    ).toBe(false);
    expect(
      operatorRequestManufacturerSchema.parse({
        ...anon,
        status: "closed",
        reply: "Response",
        repliedAt: at,
      }).reply,
    ).toBe("Response");
    expect(
      operatorRequestManufacturerSchema.safeParse({
        ...anon,
        reply: "Response",
        repliedAt: at,
      }).success,
    ).toBe(false);
  });
  it("SME may close an IMBC request without a reply, manufacturer reply is never empty", () => {
    expect(
      imbcRequestAnswerSchema.parse({ reply: null, expectedUpdatedAt: at })
        .reply,
    ).toBeNull();
    expect(
      operatorRequestReplySchema.safeParse({
        reply: " ",
        expectedUpdatedAt: at,
      }).success,
    ).toBe(false);
  });
  it.each([
    "2026-02-30T00:00:00.123456Z",
    "2026-11-17T00:00:00Z",
    "2026-11-17T00:00:00.123456+06:00",
  ])("requires exact valid UTC6 CAS %s", (v) =>
    expect(
      operatorRequestReplySchema.safeParse({
        reply: "Answer",
        expectedUpdatedAt: v,
      }).success,
    ).toBe(false),
  );
  it("counts Unicode codepoints and rejects malformed text before durable intent hash", () => {
    expect(
      imbcRequestCreateSchema.parse({
        subject: "😀".repeat(256),
        message: "Text",
        profileId: null,
      }).subject,
    ).toHaveLength(512);
    expect(
      imbcRequestCreateSchema.safeParse({
        subject: "😀".repeat(257),
        message: "Text",
        profileId: null,
      }).success,
    ).toBe(false);
    expect(
      imbcRequestCreateSchema.safeParse({
        subject: "Text",
        message: "bad\u0000",
        profileId: null,
      }).success,
    ).toBe(false);
  });
  it("strict bounded pages do not accept owner overrides", () => {
    expect(requestListQuerySchema.parse({})).toEqual({ offset: 0, limit: 25 });
    expect(requestListQuerySchema.safeParse({ limit: "101" }).success).toBe(
      false,
    );
    expect(requestListQuerySchema.safeParse({ senderUserId: id }).success).toBe(
      false,
    );
  });
  it("adds only three explicit read-class grants without changing primary staff class", () => {
    expect(
      RELEASE_POLICY_RULES.filter(
        (x) =>
          (x.role === "operator" || x.role === "manufacturer") &&
          ["imbc_request.read", "operator_request.read"].includes(x.action),
      ),
    ).toHaveLength(3);
    expect(can("operator", "imbc_request.read", "d_operator")).toBe("own");
    expect(can("operator", "operator_request.read", "d_operator")).toBe("own");
    expect(can("manufacturer", "operator_request.read", "b_manufacturer")).toBe(
      "own",
    );
    expect(can("operator", "operator_request.read")).toBeNull();
    expect(can("expert", "operator_request.read", "c_imbc")).toBe("all");
    expect(
      can("director", "operator_request.reply", "b_manufacturer"),
    ).toBeNull();
    expect(can("manufacturer", "imbc_request.read", "d_operator")).toBeNull();
  });
});

describe('request links use the same class-qualified read policies',()=>{
  it.each(ROLES)('scopes saved destinations for %s',role=>{
    for(const path of ['/operator/requests?status=open','/operator/requests/manufacturer?profile='+id])expect(destinationFor(role,path)).toBe(role==='operator'?path:roleHome(role));
    const path='/manufacturer/requests';expect(destinationFor(role,path)).toBe(role==='manufacturer'?path:roleHome(role));
  });
});


describe('current capabilities are GET-only, never immutable receipt facts',()=>{
 const capabilities={canSend:false,canReply:true,canAnswer:false,canReplay:true};
 it('requires typed GET capabilities and preserves the unchanged receipt decoder',()=>{
  expect(operatorRequestManufacturerGetSchema.parse({record:anon,capabilities}).record).toEqual(anon);
  expect(operatorRequestManufacturerGetSchema.safeParse({record:anon}).success).toBe(false);
  expect(operatorRequestManufacturerSchema.safeParse({...anon,capabilities}).success).toBe(false);
  expect(operatorRequestManufacturerGetSchema.safeParse({record:{...anon,senderName:'Forbidden'},capabilities}).success).toBe(false);
 });
 it('accepts an exact optional create context only on request lists, not reconciliation or POST',()=>{
  expect(requestListQuerySchema.parse({capabilityProfileId:id}).capabilityProfileId).toBe(id);
  expect(requestListQuerySchema.safeParse({capabilityProfileId:'unknown'}).success).toBe(false);
  expect(requestReconciliationQuerySchema.safeParse({capabilityProfileId:id}).success).toBe(false);
  expect(operatorRequestCreateSchema.safeParse({sectionKind:'products',freeText:null,capabilityProfileId:id}).success).toBe(false);
 });
});
