/** NOT31 / DATA08: profile-local calendar arithmetic, never ninety days or a clamped previous quarter. */
export const FRESHNESS_TIMEZONE = 'Asia/Almaty';
const calendar = new Intl.DateTimeFormat('en-CA', { timeZone: FRESHNESS_TIMEZONE, year:'numeric', month:'2-digit', day:'2-digit' });
export function almatyDate(at: Date): string {
  if (!Number.isFinite(at.getTime())) throw new Error('Invalid platform clock');
  const parts=calendar.formatToParts(at);
  return ['year','month','day'].map(k=>parts.find(p=>p.type===k)!.value).join('-');
}
export function calendarQuarter(anchor: string, number=1): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(anchor) || !Number.isSafeInteger(number) || number<1 || number>10000) throw new Error('Invalid quarter');
  const [year,month,day]=anchor.split('-').map(Number) as [number,number,number];
  const original=new Date(0); original.setUTCFullYear(year,month-1,day); original.setUTCHours(0,0,0,0);
  if (original.toISOString().slice(0,10)!==anchor) throw new Error('Invalid calendar date');
  const target=new Date(0); target.setUTCFullYear(year,month-1+3*number,1); target.setUTCHours(0,0,0,0);
  const last=new Date(Date.UTC(target.getUTCFullYear(),target.getUTCMonth()+1,0)).getUTCDate();
  target.setUTCDate(Math.min(day,last));
  if(target.getUTCFullYear()>9999) throw new Error('Quarter outside supported calendar');
  return target.toISOString().slice(0,10);
}
