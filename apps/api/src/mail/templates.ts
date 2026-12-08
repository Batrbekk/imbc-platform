import { copy, mailCard, type Card } from './design.js';
import { DEFAULT_LOCALE, LOCALES, SECTION_KINDS, type Locale, type SectionKind } from '@imbc/contracts';
import { z } from 'zod';
import en from './messages/en.json' with { type: 'json' };
import kk from './messages/kk.json' with { type: 'json' };
import ru from './messages/ru.json' with { type: 'json' };
import { PermanentNotificationError } from '../notifications/errors.js';

/**
 * Письма платформы (раздел 8.2): тексты — в языковых файлах `messages/<язык>.json`, английский — исходный
 * (LANG-02); язык письма выбирает отправитель по получателю (NOT-19). Письма, которые отправляет сам Keycloak
 * (установка и сброс пароля NOT-01), — в теме писем Keycloak.
 */
export const MAIL_TEMPLATE_CODES = [
  'NOT-02',
  'NOT-03',
  'NOT-04',
  'NOT-05',
  'NOT-06',
  'NOT-07',
  'NOT-08',
  'NOT-09',
  'NOT-10',
  'NOT-11',
  'NOT-12',
  'NOT-13',
  'NOT-14',
  'NOT-15',
  'NOT-16',
  'NOT-17',
] as const;
export type MailTemplateCode = (typeof MAIL_TEMPLATE_CODES)[number];

export interface RenderedMail {
  subject: string;
  text: string;
  html: string;
}

interface MailMessages {
  footer: string;
  templates: Record<MailTemplateCode, { subject: string; lines: string[] }>;
  review: {
    verified: string;
    returned: string;
    changes: string;
    accepted: string;
    acceptedRetained: string;
    rejected: string;
    sections: Record<SectionKind, string>;
  };
}

// Тип проверяет, что в каждом языковом файле есть шаблон каждого письма.
const MESSAGES: Record<Locale, MailMessages> = { en, kk, ru };

export function isMailTemplateCode(code: string): code is MailTemplateCode {
  return (MAIL_TEMPLATE_CODES as readonly string[]).includes(code);
}

export function toLocale(value: string | null | undefined): Locale {
  return (LOCALES as readonly string[]).includes(value ?? '') ? (value as Locale) : DEFAULT_LOCALE;
}

/**
 * Подстановки `{name}`; недостающая — постоянный отказ с именем подстановки (значений в тексте ошибки нет):
 * повтор задания письма не соберёт.
 */
function fill(code: MailTemplateCode, template: string, params: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/g, (_match, name: string) => {
    const value = params[name];
    if (value === undefined) throw new PermanentNotificationError(`mail ${code}: нет подстановки {${name}}`);
    return value;
  });
}

/** Письмо на языке получателя: тема, текст и HTML с экранированными значениями. */
export function renderNotification(
  code: MailTemplateCode,
  language: Locale,
  params: Record<string, string>,
): RenderedMail {
  const messages = MESSAGES[language];
  const template = messages.templates[code];
  const review = code === 'NOT-05' ? reviewResultParams(messages, params) : null;
  const resolved = review ? { ...params, result: review.result, details: review.details } : params;
  const l = copy[language].design;
  const subject = fill(code, template.subject, resolved);
  const lines = template.lines.map((line) => fill(code, line, resolved));
  const linkIndex = template.lines.findIndex((line) => line.includes('{link}'));
  const paragraphs = lines.filter((line, i) => i !== linkIndex && !!line);
  const link = params.link;
  const cta = linkIndex < 0 ? undefined : template.lines[linkIndex]!.replace(/[:：]?\s*\{link\}.*$/, '').trim();
  const card: Card = {
    title: subject,
    intro: paragraphs[0],
    notes: paragraphs.slice(1),
    link,
    cta: cta?.includes('{') ? l.portal : cta,
    badge: l.reminders,
  };
  if (code === 'NOT-02') {
    return {
      ...mailCard(language, { title: l.otp, intro: l.otpIntro, otp: params.code, notes: lines.slice(1) }),
      subject,
    };
  }
  if (code === 'NOT-05') {
    const changes = params.mode === 'verified_changes',
      back = params.status === 'returned';
    card.title = changes ? l.changes : back ? l.returned : l.published;
    card.badge = changes ? l.review : back ? l.corrections : l.approved;
    card.tone = back ? 'amber' : 'green';
    card.rows = params.company ? [[l.company, params.company]] : [];
    // Separate decision entries without splitting a reviewer's multiline comment.
    for (const entry of review!.entries) card.rows.push(['', entry]);
    if (!changes && !back && review!.published.length) card.rows.push([l.sections, review!.published.join(', ')]);
    card.notes = [];
  } else if (['NOT-07', 'NOT-08', 'NOT-13', 'NOT-14'].includes(code)) {
    const reply = code === 'NOT-08' || code === 'NOT-14';
    card.badge = reply ? l.reply : l.inquiry;
    if (params.displayId) card.title = card.badge + ' ' + params.displayId + ' — IMBC';
    card.intro = undefined;
    card.notes = [(reply ? params.reply : params.message) ?? ''];
    card.rows = [
      [l.subject, params.subject ?? ''],
      [l.sender, params.masked === 'true' ? l.hidden : (params.identity ?? '')],
      [l.company, params.name ?? ''],
      [l.section, params.section ?? ''],
      [l.attaches, params.attachments ?? ''],
    ];
  } else if (code === 'NOT-09') {
    card.badge = l.export;
    card.tone = 'green';
    if (params.name) card.title = subject + ' — ' + params.name + (params.date ? ' (' + params.date + ')' : '');
    card.rows = [
      [l.subscription, params.name ?? ''],
      [l.format, params.format ?? ''],
      [l.rows, params.count ?? ''],
      [l.date, params.date ?? ''],
    ];
  } else if (['NOT-03', 'NOT-06', 'NOT-12', 'NOT-15', 'NOT-16', 'NOT-17'].includes(code)) {
    card.tone = 'amber';
    if (code === 'NOT-06') {
      card.rows = (params.certificates ?? '').split('\n').map((v) => ['', v]);
      card.notes = [];
    }
  }
  return mailCard(language, card);
}

type Vars = {
  'NOT-09': { link: string };
  'NOT-17': { date: string; link: string };
  'NOT-02': { code: string; minutes: number };
  'NOT-03': { minutes: number; link: string };
  'NOT-04': { name: string; link: string };
  'NOT-05': { mode: string; status: string; sections: string; link: string };
  'NOT-10': { name: string; link: string };
  'NOT-11': { link: string };
  'NOT-06': { certificates: string; link: string };
  'NOT-12': { link: string };
  'NOT-15': { link: string };
  'NOT-16': { link: string };
  'NOT-07': { identity: string; subject: string; message: string; link: string };
  'NOT-08': { reply: string; link: string };
  'NOT-13': { identity: string; name: string; section: string; message: string; link: string };
  'NOT-14': { name: string; reply: string; link: string };
};

const resultSectionSchema = z.strictObject({
  kind: z.enum(SECTION_KINDS),
  outcome: z.enum(['verified', 'rejected']),
  comment: z.string().nullable(),
  reviewRequired: z.boolean(),
  notificationRelevant: z.boolean(),
  publication: z.enum(['published', 'retained', 'rejected', 'unchanged']),
});
const resultSchema = z
  .strictObject({
    mode: z.enum(['initial', 'resubmit', 'verified_changes']),
    status: z.enum(['verified', 'returned']),
    sections: z.array(resultSectionSchema).length(SECTION_KINDS.length),
  })
  .superRefine((result, ctx) => {
    if (
      new Set(result.sections.map((section) => section.kind)).size !== SECTION_KINDS.length ||
      result.status !==
        (result.mode === 'verified_changes' || result.sections.every((section) => section.outcome === 'verified')
          ? 'verified'
          : 'returned') ||
      result.sections.some(
        (section) =>
          section.notificationRelevant !==
            (result.mode === 'verified_changes'
              ? section.publication !== 'unchanged'
              : section.outcome === 'rejected') ||
          (section.outcome === 'rejected'
            ? !section.comment?.trim() || !['rejected', 'unchanged'].includes(section.publication)
            : !['published', 'retained', 'unchanged'].includes(section.publication)),
      )
    )
      ctx.addIssue({ code: 'custom', message: 'review_result_mismatch' });
  });

/** Only the database-aware renderer supplies these immutable decision values; queued params hold IDs. */
function reviewResultParams(
  messages: MailMessages,
  params: Record<string, string>,
): { result: string; details: string; entries: string[]; published: string[] } {
  let sections: unknown;
  try {
    sections = JSON.parse(params.sections ?? 'null');
  } catch {
    throw new PermanentNotificationError('mail NOT-05: invalid review result');
  }
  const parsed = resultSchema.safeParse({ mode: params.mode, status: params.status, sections });
  if (!parsed.success) throw new PermanentNotificationError('mail NOT-05: invalid review result');
  const result = parsed.data;
  const details = SECTION_KINDS.flatMap((kind) => {
    const section = result.sections.find((section) => section.kind === kind)!;
    if (!section.notificationRelevant) return [];
    const line =
      section.outcome === 'rejected'
        ? messages.review.rejected
        : section.publication === 'retained'
          ? messages.review.acceptedRetained
          : messages.review.accepted;
    return [fill('NOT-05', line, { section: messages.review.sections[kind], comment: section.comment ?? '' })];
  });
  return {
    result: result.mode === 'verified_changes' ? messages.review.changes : messages.review[result.status],
    details: details.join('\n'),
    entries: details,
    published: result.sections
      .filter((s) => s.publication === 'published')
      .map((s) => messages.review.sections[s.kind]),
  };
}

/** Обёртка с языком учётной записи строкой: неизвестный язык — казахский (NOT-19). */
export function renderMail<C extends MailTemplateCode>(code: C, locale: string, vars: Vars[C]): RenderedMail {
  const params = Object.fromEntries(Object.entries(vars).map(([name, value]) => [name, String(value)]));
  return renderNotification(code, toLocale(locale), params);
}

export function notificationSectionName(locale: Locale, kind: string | null): string {
  return kind && SECTION_KINDS.includes(kind as SectionKind)
    ? MESSAGES[locale].review.sections[kind as SectionKind]
    : '';
}
