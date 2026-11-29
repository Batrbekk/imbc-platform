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
export const helpWrite = helpFields.superRefine((v, c) => {
  if (
    v.state === 'published' &&
    (!v.roles.length || Object.values(v.title).some((x) => !x) || Object.values(v.content).some((x) => !x))
  )
    c.addIssue({ code: 'custom', message: 'Publishing requires an audience and all three translations' });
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
