/**
 * Расхождение «Итого» Adata с суммой «Налоги» + «ФОТ» (A-14, SYS-07): Adata округляет каждую сумму до тенге
 * отдельно, поэтому её итог бывает на 1 ₸ другим. Суммы провайдера не меняются; разница считается точно
 * (десятичные строки → BigInt), `null` — если какой-то суммы нет. Возвращает модуль разницы строкой.
 */
export function taxRoundingGap(tax: string | null, payroll: string | null, total: string | null): string | null {
  const parts = [tax, payroll, total];
  if (parts.some((v) => v === null || !/^[+-]?\d+(?:\.\d+)?$/.test(v))) return null;
  const scale = Math.max(...parts.map((v) => (v!.split(".")[1] ?? "").length));
  const big = (v: string) => {
    const [whole, fraction = ""] = v.replace(/^\+/, "").split(".");
    const negative = whole!.startsWith("-");
    const digits = BigInt(whole!.replace("-", "") + fraction.padEnd(scale, "0"));
    return negative ? -digits : digits;
  };
  let gap = big(tax!) + big(payroll!) - big(total!);
  if (gap < 0n) gap = -gap;
  if (gap === 0n) return null;
  const text = gap.toString().padStart(scale + 1, "0");
  return scale ? `${text.slice(0, -scale)}.${text.slice(-scale)}` : text;
}
