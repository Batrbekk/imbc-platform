import { readFileSync } from 'node:fs';
import type { Locale } from '@imbc/contracts';
import en from './messages/en.json' with { type: 'json' };
import kk from './messages/kk.json' with { type: 'json' };
import ru from './messages/ru.json' with { type: 'json' };

export const copy = { en, ru, kk };
const asset = (name: string) =>
  readFileSync(new URL('../../assets/mail-v2/' + name + '.html', import.meta.url), 'utf8');
const frame = asset('layout'),
  action = asset('action'),
  otp = asset('otp');
const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const multiline = (s: string) => esc(s).replace(/\r?\n/g, '<br>');
const insert = (template: string, slots: Record<string, string>) =>
  template.replace(/\{\{([A-Z_]+)\}\}/g, (_, k: string) => {
    if (!(k in slots)) throw new Error('Unknown mail layout field: ' + k);
    return slots[k]!;
  });
export type Card = {
  title: string;
  intro?: string;
  badge?: string;
  tone?: 'green' | 'amber' | 'blue';
  otp?: string;
  rows?: [string, string][];
  notes?: string[];
  link?: string;
  cta?: string;
  footer?: string;
};
export function mailCard(language: Locale, card: Card) {
  const m = copy[language],
    labels = m.design;
  const { title, intro = '', badge = '', tone = 'blue', rows = [], notes = [], link, cta } = card;
  if (link) {
    const u = new URL(link);
    if (!['https:', 'http:'].includes(u.protocol) || u.username || u.password)
      throw new Error('Invalid mail action URL');
  }
  const href = link ? esc(link) : '';
  const colors = {
    green: ['#ECFDF5', '#A7F3D0', '#065F46'],
    amber: ['#FEF3C7', '#FDE68A', '#92400E'],
    blue: ['#EFF6FF', '#BFDBFE', '#1D4ED8'],
  }[tone];
  const visible = rows.filter(([, v]) => v !== '');
  const body = [
    card.otp ? insert(otp, { CODE: esc(card.otp), LABEL: esc(labels.otpLabel) }) : '',
    visible.length
      ? '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F9FAFB;border:1px solid #E5E7EB;border-radius:8px">' +
        visible
          .map(([k, v], i) => {
            const rule = i + 1 < visible.length ? 'border-bottom:1px solid #E5E7EB;' : '';
            return (
              '<tr>' +
              (k ? '<td valign="top" style="padding:12px;color:#6B7280;' + rule + '">' + esc(k) + '</td>' : '') +
              '<td style="padding:12px;color:#111827;overflow-wrap:anywhere;' +
              rule +
              '">' +
              multiline(v) +
              '</td></tr>'
            );
          })
          .join('') +
        '</table>'
      : '',
    ...notes.filter(Boolean).map((n) => '<p style="margin:14px 0 0;color:#374151">' + multiline(n) + '</p>'),
  ].join('');
  const html = insert(frame, {
    LANG: language,
    EMAIL_TITLE: esc(title),
    HEADING: esc(title),
    PREHEADER_TEXT: esc(intro || title),
    BRAND_LABEL: esc(labels.brand),
    LOGO_PNG_URL: 'https://platform.imbc.kz/favicon.png',
    OPTIONAL_BADGE: badge
      ? '<span style="display:inline-block;border:1px solid ' +
        colors[1] +
        ';border-radius:20px;padding:3px 10px;margin-bottom:12px;background:' +
        colors[0] +
        ';color:' +
        colors[2] +
        ';font-size:12px">' +
        esc(badge) +
        '</span>'
      : '',
    INTRO_PARAGRAPH: multiline(intro),
    BODY_BLOCKS: body,
    ACTION: href
      ? insert(action, {
          CTA_URL: href,
          CTA_LABEL: esc(cta || labels.portal),
          FALLBACK_LINK_PREFIX: esc(labels.fallback),
        })
      : '',
    OPTIONAL_FOOTER_EXTRA: card.footer ? '<p>' + multiline(card.footer) + '</p>' : '',
    FOOTER_AUTO_TEXT: esc(m.footer),
    FOOTER_SUPPORT_PREFIX: esc(labels.support),
    YEAR: String(new Date().getUTCFullYear()),
  });
  const text = [
    title,
    intro,
    card.otp,
    ...visible.map(([k, v]) => (k ? k + ': ' + v : v)),
    ...notes,
    link,
    card.footer,
    m.footer,
  ]
    .filter(Boolean)
    .join('\n\n');
  return { subject: title, text, html };
}

export function digestMail(language: Locale, period: string, items: { title: string; body: string }[], link: string) {
  const l = copy[language].design;
  return mailCard(language, {
    title: l.digest + ' (' + period + ')',
    intro: l.digestIntro + ': ' + period,
    rows: items.map((i) => [
      '',
      [i.title, i.body.length > 240 ? i.body.slice(0, 237).trimEnd() + '…' : i.body].filter(Boolean).join('\n'),
    ]),
    link,
    footer: l.settings,
  });
}
