import {describe,it,expect} from 'vitest';
import {profileFreshnessConfirmSchema,LOCALES} from '@imbc/contracts';
import {calendarQuarter,almatyDate} from '../src/modules/freshness/calendar.js';
import {renderNotification} from '../src/mail/templates.js';
import {defaultNotificationRenderer} from '../src/notifications/dispatcher.js';
describe('NOT31/DATA08 calendar and lifecycle contracts',()=>{
 it.each([['2024-01-31',1,'2024-04-30'],['2024-01-31',2,'2024-07-31'],['2023-11-30',1,'2024-02-29'],['2024-11-30',1,'2025-02-28'],['2024-02-29',4,'2025-02-28'],['2024-08-31',2,'2025-02-28']])('profile anchor %s quarter%s =>%s',(a,n,want)=>expect(calendarQuarter(a as string,n as number)).toBe(want));
 it('Almaty midnight uses the current IANA timezone rather than UTC or an old hardcoded +6',()=>{
  expect(almatyDate(new Date('2026-11-16T18:59:59Z'))).toBe('2026-11-16');
  expect(almatyDate(new Date('2026-11-16T19:00:00Z'))).toBe('2026-11-17');
 });
 it.each(['2023-02-29','2024-02-30','2024-13-01','2024-00-05','x'])('rejects invalid calendar date %s',x=>expect(()=>calendarQuarter(x)).toThrow());
 it('strict CAS body rejects overflow/extra fields/invalid kinds',()=>{
  const good={expectedAccountId:'00000000-0000-4000-8000-000000000002',expectedOrganizationId:'00000000-0000-4000-8000-000000000003',expectedProfileId:'00000000-0000-4000-8000-000000000004',operationKey:'00000000-0000-4000-8000-000000000001',generation:'1',version:1,sectionKind:null};
  expect(profileFreshnessConfirmSchema.safeParse(good).success).toBe(true);
  for(const x of [{...good,other:true},{...good,generation:'9223372036854775808'},{...good,generation:'x'},{...good,generation:'1.2'},{...good,generation:''},{...good,version:2147483648},{...good,sectionKind:'nda'}]) expect(profileFreshnessConfirmSchema.safeParse(x).success).toBe(false);
 });
 it.each(LOCALES)('all Stage7 messages in%s preserve visibility and escape certificate content',locale=>{
  for(const code of ['NOT-12','NOT-15','NOT-16'] as const) expect(renderNotification(code,locale,{link:'https://imbc.local/app/profile'}).text.length).toBeGreaterThan(60);
  const msg=renderNotification('NOT-06',locale,{link:'https://imbc.local/app/profile',certificates:'<script>bad</script>\nISO — 2026-11-17'});
  expect(msg.html).not.toContain('<script>');expect(msg.html).toContain('&lt;script&gt;');
 });
 it.each(['NOT-06','NOT-12','NOT-15','NOT-16'] as const)('generic notification delivery cannot bypass durable%s dispatch',rule=>expect(()=>defaultNotificationRenderer(rule,'en',{link:'https://imbc.local'})).toThrow('requires durable lifecycle dispatch'));
});


describe('NOT31 actual NOT12 mail states the seven-day outdated consequence', () => {
  it.each([
    ['en', /outdated|out.of.date/i],
    ['ru', /устаревш/iu],
    ['kk', /ескір/iu],
  ] as const)('%s includes the consequence in both text and HTML', (locale, status) => {
    const rendered = renderNotification('NOT-12', locale, {link: 'https://review.local/app/profile'});
    expect(rendered.text).toMatch(status);
    expect(rendered.html).toMatch(status);
  });
});
