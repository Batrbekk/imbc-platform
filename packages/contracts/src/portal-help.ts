import { z } from 'zod';
import { ROLES } from './enums.js';
export const helpTopics = [
  'catalogue',
  'profile',
  'analytics',
  'inquiries',
  'access',
  'tasks',
  'development',
  'documents',
] as const;
export const helpStates = ['draft', 'published', 'hidden'] as const;
const translation = (n: number) =>
  z.strictObject({ ru: z.string().trim().max(n), kk: z.string().trim().max(n), en: z.string().trim().max(n) });
const roleList = z
  .array(z.enum(ROLES))
  .max(ROLES.length)
  .refine((v) => new Set(v).size === v.length);
export const helpFields = z.strictObject({
  category: z.enum(helpTopics),
  state: z.enum(helpStates),
  roles: roleList,
  title: translation(240),
  content: translation(12000),
});
const helpLanguages = ['ru', 'kk', 'en'] as const;
/**
 * A-33 (SYS-06): an article is never saved empty. Every state needs an audience and at least one language with both a
 * title and a text; publishing needs all three translations. Issues carry the field path, so the form marks the field.
 */
export const helpWrite = helpFields.superRefine((v, c) => {
  if (!v.roles.length) c.addIssue({ code: 'custom', path: ['roles'], message: 'help_audience_required' });
  if (v.state === 'published') {
    for (const l of helpLanguages) {
      if (!v.title[l]) c.addIssue({ code: 'custom', path: ['title', l], message: 'help_translation_required' });
      if (!v.content[l]) c.addIssue({ code: 'custom', path: ['content', l], message: 'help_translation_required' });
    }
  } else if (!helpLanguages.some((l) => v.title[l] && v.content[l]))
    c.addIssue({ code: 'custom', path: ['title'], message: 'help_text_required' });
});
export const helpItem = helpFields.extend({
  id: z.uuid(),
  version: z.int().positive(),
  updatedAt: z.iso.datetime({ offset: true }),
});
export const helpPublicItem = z.strictObject({
  id: z.uuid(),
  category: z.enum(helpTopics),
  title: z.string().min(1),
  content: z.string().min(1),
});
export const helpFeed = z.strictObject({ items: z.array(helpPublicItem), supportEmail: z.email().nullable() });
export const helpEditorList = z.strictObject({
  items: z.array(helpItem),
  supportEmail: z.email().nullable(),
  contactVersion: z.int().nonnegative(),
});
export const helpSave = z.strictObject({ expectedVersion: z.int().nonnegative(), article: helpWrite });
export type HelpArticle = z.infer<typeof helpItem>;
export type HelpFields = z.infer<typeof helpFields>;
export type HelpFeed = z.infer<typeof helpFeed>;
