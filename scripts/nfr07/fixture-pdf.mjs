import { open } from 'node:fs/promises';
import { UPLOAD_BYTES } from './contract.mjs';

/** A real, inert single-page PDF. Padding is whitespace before the xref, not compressed content. */
export async function writeFixturePdf(path) {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 72 72] /Resources <<>> /Contents 4 0 R >>',
    '<< /Length 0 >>\nstream\n\nendstream',
  ];
  let preamble = '%PDF-1.7\n';
  const offsets = [];
  for (const [i, obj] of objects.entries()) {
    offsets.push(preamble.length);
    preamble += `${i + 1} 0 obj\n${obj}\nendobj\n`;
  }
  const eof = offset => 'xref\n0 5\n0000000000 65535 f \n' +
    offsets.map(n => String(n).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer\n<< /Size 5 /Root 1 0 R >>\nstartxref\n' + String(offset).padStart(8, '0') + '\n%%EOF\n';
  const xref = UPLOAD_BYTES - eof(0).length;
  const file = await open(path, 'wx', 0o600);
  try {
    const append = data => file.writeFile(data);
    await append(preamble);
    const whitespace = ' '.repeat(65536);
    for (let remaining = xref - preamble.length; remaining > 0; remaining -= whitespace.length)
      await append(whitespace.slice(0, remaining));
    await append(eof(xref));
    if ((await file.stat()).size !== UPLOAD_BYTES) throw new Error('Synthetic PDF size mismatch.');
  } finally {
    await file.close();
  }
}
