import { describe, expect, it } from 'vitest';
import { ROLES } from '../src/enums.js';
import { POLICY_ACTIONS, policyDefaultClass } from '../src/policy-actions.js';
import { POLICY_MATRIX } from '../src/policy.js';
import {
  compilePolicyMatrix,
  DIRECTOR_LPS_EDIT_RULE,
  PRE_ADMIN_PORTAL_POLICY_RULES,
  policyRuleKey,
  policyScopeFor,
  RELEASE_POLICY_RULES,
  validatePolicyRules,
} from '../src/policy-rules.js';

describe('GEN-10 release policy dataset / LPS-01–09', () => {
  const compiled = compilePolicyMatrix(RELEASE_POLICY_RULES);
  it('exports UI permission hints generated from the exact release rows', () => {
    expect(POLICY_MATRIX).toEqual(compiled);
  });
  it.each(RELEASE_POLICY_RULES.map((rule) => [policyRuleKey(rule), rule] as const))(
    'evaluates release row %s in its exact data class',
    (_key, rule) => {
      if (rule.dataClass === policyDefaultClass(rule.role,rule.action)) {
        expect(policyScopeFor(RELEASE_POLICY_RULES, rule.role, rule.action, rule.dataClass)).toBe(compiled[rule.role][rule.action]);
      } else {
        // Secondary owner classes do not turn primary Class C into a staff permission.
        expect(['imbc_request.read','operator_request.read']).toContain(rule.action);
        expect(['operator','manufacturer']).toContain(rule.role);
        expect(['d_operator','b_manufacturer']).toContain(rule.dataClass);
        expect(policyScopeFor(RELEASE_POLICY_RULES,rule.role,rule.action,rule.dataClass)).toBe('own');
        expect(compiled[rule.role][rule.action]).toBeUndefined();
      }
    },
  );
  // P1-01 (owner decision 05.12.2026): the director reads LPS projects but no longer edits them; SME and the administrator
  // keep full CRUD. Replaces «full LPS CRUD to all three IMBC staff»; earlier stages keep the director's row.
  it('grants LPS CRUD to the SME and the administrator, read only to the director, preserving operator read intent', () => {
    for (const role of ROLES) {
      expect(compiled[role]['lps.read']).toBe(['expert', 'administrator', 'operator', 'director'].includes(role) ? 'all' : undefined);
      expect(compiled[role]['lps.dashboard']).toBe(
        ['expert', 'administrator', 'operator', 'director'].includes(role) ? 'all' : undefined,
      );
      expect(compiled[role]['lps.edit']).toBe(['expert', 'administrator'].includes(role) ? 'all' : undefined);
    }
    expect(compilePolicyMatrix(PRE_ADMIN_PORTAL_POLICY_RULES).director['lps.edit']).toBe('all');
    expect(RELEASE_POLICY_RULES).not.toContain(DIRECTOR_LPS_EDIT_RULE);
    expect(policyScopeFor(RELEASE_POLICY_RULES, 'administrator', 'lps.edit', 'e_administration')).toBeNull();
    expect(policyScopeFor(RELEASE_POLICY_RULES, 'operator', 'lps.read', 'a_register')).toBeNull();
  });
  it('keeps forecast NDA and operator ownership conditions distinct; the administrator reads the full journal (AUD-03, delta v1.4)', () => {
    expect(compiled.manufacturer['forecast.read']).toBe('after_nda');
    expect(compiled.operator['operator_notes.write']).toBe('own');
    expect(compiled.administrator['audit.read']).toBe('all');
    expect(compiled.observer['catalog.export']).toBeUndefined();
  });
  it('rejects duplicate/unknown/ambiguous persisted policy rows instead of broadening access', () => {
    const rule = RELEASE_POLICY_RULES[0]!;
    expect(() => validatePolicyRules([rule, rule])).toThrow('duplicate_policy_rule');
    expect(() => validatePolicyRules([{ ...rule, condition: 'anything' }])).toThrow();
    expect(() => validatePolicyRules([{ ...rule, action: 'system.admin' }])).toThrow();
    expect(() => validatePolicyRules([rule, { ...rule, condition: 'none' }])).toThrow('ambiguous_policy_scope');
  });
  it('explicit deny wins and no role receives every action', () => {
    const read = RELEASE_POLICY_RULES.find((rule) => rule.role === 'expert' && rule.action === 'profile.read')!;
    expect(
      compilePolicyMatrix([read, { ...read, condition: 'owner', effect: 'deny' }]).expert['profile.read'],
    ).toBeUndefined();
    for (const role of ROLES) expect(Object.keys(compiled[role]).length).toBeLessThan(POLICY_ACTIONS.length);
  });
});
