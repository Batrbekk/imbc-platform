import { describe, expect, it } from 'vitest';
import { can } from '../src/policy.js';
import { ROLES } from '../src/enums.js';
import { PRE_REQUESTS_POLICY_RULES, PRE_PORTAL_INQUIRY_POLICY_RULES, PRE_ADMIN_PORTAL_POLICY_RULES, DIRECTOR_INQUIRY_READ_RULE } from '../src/policy-rules.js';

describe('OPR-20 / GEN-08: inquiry parties in the accepted 28.11 role matrix',()=>{
 it.each(ROLES)('enforces the same read/write audience and its data class for %s',role=>{
  const own=role==='operator'||role==='manufacturer'; const scope=own?'own':role==='expert'?'all':null;
  const cls=role==='operator'?'d_operator':role==='manufacturer'?'b_manufacturer':'c_imbc';
  for(const action of ['inquiry.read','inquiry.write'] as const) {
   // IMBC-18 / NOT-32: the IMBC General Director reads every inquiry as the SME does and never writes.
   const expected=role==='director'&&action==='inquiry.read'?'all':scope;
   expect(can(role,action)).toBe(expected);
   expect(can(role,action,cls)).toBe(expected);
   if(own){expect(can(role,action,'c_imbc')).toBeNull(); expect(can(role,action,role==='operator'?'b_manufacturer':'d_operator')).toBeNull();}
  }
 });
 it('IMBC-18: the director reads only the SME class and has no inquiry write row',()=>{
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
