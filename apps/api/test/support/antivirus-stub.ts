import type { Readable } from 'node:stream';
/** Explicit historical scanner fixture; current runtime has no antivirus dependency. */
interface Antivirus { scan(body: Readable): Promise<ScanVerdict> }
type ScanVerdict = { clean: true } | { clean: false; signature: string };

/**
 * Антивирус для тестов (без clamd): читает поток до конца, как clamd, и возвращает `verdict` или бросает его,
 * если это Error (clamd недоступен, неожиданный ответ). `calls` — число проверок, `scanned` — байты последней.
 */
export class StubAntivirus implements Antivirus {
  verdict: ScanVerdict | Error = { clean: true };
  calls = 0;
  scanned: Buffer | null = null;

  async scan(body: Readable): Promise<ScanVerdict> {
    this.calls++;
    const chunks: Buffer[] = [];
    for await (const chunk of body) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
    this.scanned = Buffer.concat(chunks);
    if (this.verdict instanceof Error) throw this.verdict;
    return this.verdict;
  }
}
