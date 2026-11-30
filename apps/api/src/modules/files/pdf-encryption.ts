// PDF encryption is declared in the trailer (or the dictionary of an xref stream).
// Follow incremental trailers without reading page bodies or inflating any stream.
export function isEncryptedPdf(bytes: Buffer): boolean {
  const text = bytes.toString('latin1');
  const eof = text.lastIndexOf('%%EOF');
  if (eof === -1) return false;
  const tail = text.slice(Math.max(0, eof - 4096), eof);
  const start = /startxref[\x00\t\n\f\r ]+(\d+)[\x00\t\n\f\r ]+$/.exec(tail);
  let offset = Number(start?.[1]);
  while (Number.isSafeInteger(offset) && offset >= 0 && offset < text.length) {
    const header = /xref(?=[\x00\t\n\f\r ])|\d+\s+\d+\s+obj(?=[\x00\t\n\f\r <])/y;
    header.lastIndex = offset;
    const match = header.exec(text);
    if (!match) break;
    let position = header.lastIndex;
    if (match[0] === 'xref') {
      const trailer = /^[\t ]*trailer(?=[\x00\t\n\f\r <])/gm;
      trailer.lastIndex = position;
      if (!trailer.exec(text)) break;
      position = trailer.lastIndex;
    }
    const info = trailerEntries(text, position);
    if (info.encrypted) return true;
    if (info.previous >= offset) break;
    offset = info.previous;
  }
  return false;
}

function trailerEntries(text: string, position: number) {
  const tokens = /[\x00\t\n\f\r ]+|%[^\r\n]*|<<|>>|<[^>]*>|[()[\]{}]|\/[^\x00\t\n\f\r ()<>\[\]{}/%]*|[^\x00\t\n\f\r ()<>\[\]{}/%]+/y;
  tokens.lastIndex = position;
  let previous = -1, encrypted = false, depth = 0, started = false, wanted: string | undefined;
  for (let match = tokens.exec(text); match; match = tokens.exec(text)) {
    const token = match[0];
    if (/^[\x00\t\n\f\r %]/.test(token)) continue;
    if (!started) {
      if (token !== '<<') break;
      started = true;
    }
    if (depth === 1 && wanted) {
      if (wanted === 'Encrypt' && (token === '<<' || /^\d+$/.test(token))) encrypted = true;
      if (wanted === 'Prev' && /^\d+$/.test(token)) previous = Number(token);
      wanted = undefined;
    }
    if (token === '<<' || token === '[') depth++;
    else if (token === '>>' || token === ']') {
      if (--depth === 0) return { encrypted, previous };
    } else if (token === '(') {
      let nesting = 1;
      while (tokens.lastIndex < text.length && nesting) {
        const c = text[tokens.lastIndex++];
        if (c === '\\') tokens.lastIndex++;
        else if (c === '(') nesting++;
        else if (c === ')') nesting--;
      }
    } else if (depth === 1 && token.startsWith('/')) {
      const name = token.slice(1).replace(/#([\da-f]{2})/gi, (_, hex: string) =>
        String.fromCharCode(parseInt(hex, 16)));
      if (name === 'Encrypt' || name === 'Prev') wanted = name;
    }
  }
  return { encrypted: false, previous: -1 };
}
