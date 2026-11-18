import { describe, it, expect } from "vitest";
import {
  operatorVisitCreateSchema,
  operatorVisitDecisionSchema,
  operatorVisitReadSchema,
  operatorVisitReviewReadSchema,
} from "../src/operator-visits.js";
const id = "2a30ed0d-a6f7-4dd7-a748-7a673ad0c105",
  at = "2026-11-17T00:00:00.000001Z";
const row = {
  id,
  profileId: id,
  operatorOrganizationId: id,
  visitedOn: "2024-02-29",
  file: null,
  recordedBy: id,
  recordedByName: null,
  recordedAt: at,
};
describe("OPR21/IMBC04 distinct projections", () => {
  it("operator cannot receive expert decisions, including null historical decider fields", () => {
    expect(operatorVisitReadSchema.parse(row)).toEqual(row);
    for (const extra of [
      { decision: "waiting" },
      { decidedBy: null },
      { decidedAt: null },
      { decidedByName: null },
    ])
      expect(
        operatorVisitReadSchema.safeParse({ ...row, ...extra }).success,
      ).toBe(false);
  });
  it("create never lets callers supply owner, author, time, decision or version pins", () => {
    expect(
      operatorVisitCreateSchema.parse({
        visitedOn: "2024-02-29",
        fileId: null,
      }),
    ).toEqual({ visitedOn: "2024-02-29", fileId: null });
    for (const extra of [
      { operatorOrganizationId: id },
      { recordedBy: id },
      { recordedAt: at },
      { decision: "validated" },
      { fileVersionId: id },
      { fileVersionNumber: 1 },
    ])
      expect(
        operatorVisitCreateSchema.safeParse({
          visitedOn: "2024-02-29",
          fileId: null,
          ...extra,
        }).success,
      ).toBe(false);
    expect(
      operatorVisitCreateSchema.safeParse({
        visitedOn: "2023-02-29",
        fileId: null,
      }).success,
    ).toBe(false);
  });
  it("expert CAS cursor and result provenance are coherent and UTC6", () => {
    expect(
      operatorVisitDecisionSchema.safeParse({
        decision: "validated",
        expectedDecision: "waiting",
        expectedDecidedAt: at,
      }).success,
    ).toBe(false);
    expect(
      operatorVisitDecisionSchema.safeParse({
        decision: "rejected",
        expectedDecision: "validated",
        expectedDecidedAt: null,
      }).success,
    ).toBe(false);
    expect(
      operatorVisitDecisionSchema.safeParse({
        decision: "rejected",
        expectedDecision: "validated",
        expectedDecidedAt: at,
      }).success,
    ).toBe(true);
    const staff = {
      ...row,
      operatorOrganizationName: "Test",
      decision: "waiting",
      decidedBy: null,
      decidedByName: null,
      decidedAt: null,
    };
    expect(operatorVisitReviewReadSchema.safeParse(staff).success).toBe(true);
    expect(
      operatorVisitReviewReadSchema.safeParse({
        ...staff,
        decision: "validated",
      }).success,
    ).toBe(false);
  });
});
