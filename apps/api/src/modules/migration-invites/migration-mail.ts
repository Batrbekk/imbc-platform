import { mailCard } from '../../mail/design.js';
import type { Locale } from '@imbc/contracts';
import type { RenderedMail } from '../../mail/templates.js';
import en from '../../mail/migration-messages/en.json' with { type: 'json' };
import ru from '../../mail/migration-messages/ru.json' with { type: 'json' };
import kk from '../../mail/migration-messages/kk.json' with { type: 'json' };

const messages: Record<Locale, typeof en> = { en, ru, kk };
export function renderMigrationNotice(locale: Locale, companyName: string, publicUrl: string): RenderedMail {
  const m = messages[locale],
    link = new URL('/api/auth/login', publicUrl).href;
  return mailCard(locale, {
    title: m.subject,
    intro: companyName,
    notes: [m.notice, m.review],
    footer: m.footer,
    link,
  });
}
