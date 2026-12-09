// Inventory only rendered JSX control declarations, not examples in comments or hidden controls in HTML strings.
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
const folder = 'apps/web/src',
  all = [];
function scan(dir) {
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) scan(p);
    else if (p.endsWith('.tsx')) {
      const source = ts.createSourceFile(
        p,
        fs.readFileSync(p, 'utf8'),
        ts.ScriptTarget.Latest,
        true,
        ts.ScriptKind.TSX,
      );
      const visit = (n) => {
        if (ts.isJsxSelfClosingElement(n) || ts.isJsxOpeningElement(n)) {
          const tag = n.tagName.getText(source),
            attr = (name) =>
              n.attributes.properties.find((a) => a.name?.getText(source) === name)?.initializer?.getText(source) ?? '';
          if (
            /^(?:input|Input|select|SelectTrigger|textarea|Textarea|SearchCombobox|SearchInput|Filter|Choice|DatePicker|NumberInput|ProfileChoice|FilterControl|FacetPanel)$/.test(
              tag,
            )
          ) {
            const type = attr('type').replaceAll('"', ''),
              classes = attr('className'),
              line = source.getLineAndCharacterOfPosition(n.getStart()).line + 1;
            all.push({ file: p.slice(folder.length + 1), line, tag, type, classes });
          }
        }
        ts.forEachChild(n, visit);
      };
      visit(source);
    }
  }
}
scan(folder);
process.stdout.write(JSON.stringify(all, null, 2) + '\n');
