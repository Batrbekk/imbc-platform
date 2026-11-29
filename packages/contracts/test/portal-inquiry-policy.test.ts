import { describe, expect, it } from 'vitest';
import { can } from '../src/policy.js';
import { ROLES } from '../src/enums.js';
import { PRE_REQUESTS_POLICY_RULES, PRE_PORTAL_INQUIRY_POLICY_RULES } from '../src/policy-rules.js';

describe('OPR-20 / GEN-08: inquiry parties in the accepted 28.11 role matrix',()=>{
 it.each(ROLES)('enforces the same read/write audience and its data class for %s',role=>{
  const own=role==='operator'||role==='manufacturer'; const scope=own?'own':role==='expert'?'all':null;
  const cls=role==='operator'?'d_operator':role==='manufacturer'?'b_manufacturer':'c_imbc';
  for(const action of ['inquiry.read','inquiry.write'] as const) {
   expect(can(role,action)).toBe(scope);
   expect(can(role,action,cls)).toBe(scope);
   if(own){expect(can(role,action,'c_imbc')).toBeNull(); expect(can(role,action,role==='operator'?'b_manufacturer':'d_operator')).toBeNull();}
  }
 });
 it('does not enable new permissions before the additive mailbox migration',()=>{
  for(const snapshot of [PRE_REQUESTS_POLICY_RULES,PRE_PORTAL_INQUIRY_POLICY_RULES]) expect(snapshot.some(rule=>rule.action.startsWith('inquiry.'))).toBe(false);
 });
});
