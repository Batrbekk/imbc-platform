import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import ts from 'typescript';

/** Read the actual route sources, independently of the published problem-code catalogs. */
export function thrownRouteProblemCodes(sources: readonly string[], relativeTo: string): Set<string> {
  const codes = new Set<string>();
  for (const source of sources) {
    const url = new URL(source, relativeTo);
    const file = ts.createSourceFile(source, readFileSync(url, 'utf8'), ts.ScriptTarget.Latest);
    const guard = url.pathname.endsWith('/src/modules/auth/guards.ts');
    const declared = new Set<string>();
    const dispatched = new Set<string>();
    let throwsGateReason = false;

    function visit(node: ts.Node, inRejectGate = false) {
      if (ts.isMethodDeclaration(node)) {
        inRejectGate = guard && ts.isIdentifier(node.name) && node.name.text === 'rejectGate';
      }
      if (ts.isNewExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'ProblemException') {
        const code = node.arguments?.[1];
        if (code && ts.isStringLiteral(code)) codes.add(code.text);
        else {
          assert(inRejectGate && code && ts.isIdentifier(code) && code.text === 'reason',
            `Unresolved ProblemException code in ${source}`);
          throwsGateReason = true;
        }
      }
      if (guard && ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === 'SESSION_GATE_PROBLEMS') {
        const init = node.initializer;
        const table = init && ts.isAsExpression(init) ? init.expression : init;
        assert(table && ts.isObjectLiteralExpression(table), 'Expected a literal session gate table');
        for (const field of table.properties) {
          assert(ts.isPropertyAssignment(field) && (ts.isIdentifier(field.name) || ts.isStringLiteral(field.name)),
            'Expected a literal session gate code');
          declared.add(field.name.text);
        }
      }
      if (guard && ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)
          && node.expression.expression.kind === ts.SyntaxKind.ThisKeyword && node.expression.name.text === 'rejectGate') {
        const reason = node.arguments[2];
        assert(reason && ts.isStringLiteral(reason), 'Expected a literal rejectGate reason');
        dispatched.add(reason.text);
      }
      ts.forEachChild(node, child => visit(child, inRejectGate));
    }

    visit(file);
    if (guard) {
      assert(throwsGateReason && declared.size > 0, 'SessionGuard must throw the mapped gate reason');
      assert.deepEqual(dispatched, declared, 'SessionGuard dispatch and its problem table disagree');
      for (const reason of dispatched) codes.add(reason);
    }
  }
  return codes;
}
