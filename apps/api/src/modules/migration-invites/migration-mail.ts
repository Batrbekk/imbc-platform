import type { Locale } from '@imbc/contracts';
import type { RenderedMail } from '../../mail/templates.js';
import en from '../../mail/migration-messages/en.json' with { type: 'json' };
import ru from '../../mail/migration-messages/ru.json' with { type: 'json' };
import kk from '../../mail/migration-messages/kk.json' with { type: 'json' };

const messages: Record<Locale, typeof en> = { en, ru, kk };
const escape = (s: string) => s.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]!));
export function renderMigrationNotice(locale: Locale, companyName: string, publicUrl: string): RenderedMail {
  const m = messages[locale], link = new URL('/api/auth/login', publicUrl).href;
  const lines = [companyName, m.notice, m.review, link, m.footer];
  return {subject: m.subject, text: lines.join('\n\n'), html: lines.map(l=>`<p>${escape(l)}</p>`).join('')};
}
