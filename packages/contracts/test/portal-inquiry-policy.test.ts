import { describe, expect, it } from 'vitest';
import { can } from '../src/policy.js';
import { ROLES } from '../src/enums.js';
import { PRE_REQUESTS_POLICY_RULES, PRE_PORTAL_INQUIRY_POLICY_RULES, PRE_ADMIN_PORTAL_POLICY_RULES, DIRECTOR_INQUIRY_READ_RULE, RELEASE_POLICY_RULES, WAVE2_RETIRED_STAFF_RULES } from '../src/policy-rules.js';

describe('OPR-20 / GEN-08: inquiry parties in the accepted 28.11 role matrix',()=>{
 it.each(ROLES)('enforces the same read/write audience and its data class for %s',role=>{
  const own=role==='operator'||role==='manufacturer'; const scope=own?'own':role==='expert'?'all':null;
  const cls=role==='operator'?'d_operator':role==='manufacturer'?'b_manufacturer':'c_imbc';
  for(const action of ['inquiry.read','inquiry.write'] as const) {
   // P1-02 (owner's decision 05.12.2026, instead of IMBC-18 read-only of 01.12.2026): the director has no inquiries.
   const expected=scope;
   expect(can(role,action)).toBe(expected);
   expect(can(role,action,cls)).toBe(expected);
   if(own){expect(can(role,action,'c_imbc')).toBeNull(); expect(can(role,action,role==='operator'?'b_manufacturer':'d_operator')).toBeNull();}
  }
 });
 it('P1-02: the director has neither inquiries nor the earlier requests register; history keeps the retired rows',()=>{
  for(const action of ['inquiry.read','inquiry.write','imbc_request.read','operator_request.read','operator_notes.read'] as const) expect(can('director',action)).toBeNull();
  expect(can('expert','operator_notes.read')).toBeNull();
  expect(RELEASE_POLICY_RULES).not.toContain(DIRECTOR_INQUIRY_READ_RULE);
  // NFR-06: the stage snapshots before this release still carry the rows the release withdrew.
  for(const rule of WAVE2_RETIRED_STAFF_RULES) expect(PRE_ADMIN_PORTAL_POLICY_RULES).toContain(rule);
  expect(can('director','inquiry.read','d_operator')).toBeNull();
  expect(can('director','inquiry.read','b_manufacturer')).toBeNull();
  expect(can('director','inquiry.write','c_imbc')).toBeNull();
  // NFR-06: snapshots of stages before migration 0110 never carry the director's row.
  expect(PRE_ADMIN_PORTAL_POLICY_RULES).not.toContain(DIRECTOR_INQUIRY_READ_RULE);
  expect(PRE_ADMIN_PORTAL_POLICY_RULES.some(rule=>rule.role==='director'&&rule.action.startsWith('inquiry.'))).toBe(false);
 });
 it('does not enable new permissions before the additive mailbox migration',()=>{
  for(const snapshot of [PRE_REQUESTS_POLICY_RULES,PRE_PORTAL_INQUIRY_POLICY_RULES]) expect(snapshot.some(rule=>rule.action.startsWith('inquiry.'))).toBe(false);
 });
});
