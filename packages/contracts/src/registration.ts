import { z } from 'zod';
import { LOCALES } from './enums.js';
import { normalizeProfilePhone } from './profile-fields.js';

/** Почта-логин: без пробелов по краям, в нижнем регистре, не длиннее 254 символов (GEN-01). */
export const loginEmailSchema = z
  .string()
  .trim()
  .pipe(z.email().max(254))
  .transform((v) => v.toLowerCase());

/**
 * Символы, которые служба учётных записей (Keycloak 26.8, realm `imbc`, валидатор
 * `person-name-prohibited-characters` у `firstName` и `lastName`) не принимает в имени человека. Шаблон Keycloak:
 * `^[^<>&"\v$%!#?§;*~/\\|^=\[\]{}()\p{Cntrl}]+$` (Java: `\v` — вертикальные пробелы, `\p{Cntrl}` — U+0000–U+001F
 * и U+007F). Проверка до Keycloak даёт понятную ошибку поля вместо «служба недоступна» (ADM-01, AUTH-01).
 */
export const PERSON_NAME_PROHIBITED_CHARACTERS = '< > & " $ % ! # ? § ; * ~ / \\ | ^ = [ ] { } ( )';
const PERSON_NAME_PROHIBITED = /[<>&"$%!#?§;*~/\\|^=[\]{}()\u0000-\u001F\u007F\u0085\u2028\u2029]/u;
export const isPersonNameAllowed = (value: string): boolean => !PERSON_NAME_PROHIBITED.test(value);

/**
 * Имя пользователя Keycloak — почта-логин (`registrationEmailAsUsername`); валидатор
 * `username-prohibited-characters`: `^[^<>&"'\s\v\h$%!#?§,;:*~/\\|^=\[\]{}()`\p{Cntrl}]+$`. Схема почты
 * пропускает из них только апостроф, но проверяется весь набор (AUTH-01).
 */
const IDENTITY_LOGIN_PROHIBITED =
  /[<>&"'\s$%!#?§,;:*~/\\|^=[\]{}()`\u0000-\u001F\u007F\u0085\u00A0\u1680\u180E\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]/u;
export const isIdentityLoginAllowed = (value: string): boolean => !IDENTITY_LOGIN_PROHIBITED.test(value);

/** Сообщение zod, по которому форма отличает «недопустимые символы» от неверной длины или вида. */
export const PROHIBITED_CHARACTERS_ISSUE = 'prohibited_characters';

/** Почта-логин нового пользователя службы учётных записей: приглашение, регистрация, смена почты (AUTH-01). */
export const identityLoginEmailSchema = loginEmailSchema.refine(isIdentityLoginAllowed, {
  message: PROHIBITED_CHARACTERS_ISSUE,
});

/** Имя приглашённого (ADM-01): 2–200 символов без символов, запрещённых службой учётных записей. */
export const personNameSchema = z
  .string()
  .trim()
  .min(2)
  .max(200)
  .refine(isPersonNameAllowed, { message: PROHIBITED_CHARACTERS_ISSUE });

/**
 * Телефон заявки (MAN-01, решение владельца 06.12.2026): номер Казахстана, `+7` и ровно 10 цифр. Запись та же, что у
 * телефона компании в профиле (MAN-11, MAN-15): `normalizeProfilePhone` убирает пробелы, скобки и дефисы маски
 * `+7 (___) ___-__-__` и даёт E.164 (`+77001234567`); номер другой страны или другой длины — null.
 */
export function normalizeRegistrationPhone(value: string): string | null {
  const phone = normalizeProfilePhone(value);
  return phone !== null && /^\+7\d{10}$/.test(phone) ? phone : null;
}

/** Сообщение zod о неверном телефоне заявки — тот же код, что у телефона профиля. */
export const REGISTRATION_PHONE_ISSUE = 'phone_format';

export const registrationPhoneSchema = z
  .string()
  .trim()
  .max(100)
  .transform((value, ctx) => {
    const phone = normalizeRegistrationPhone(value);
    if (phone === null) {
      ctx.addIssue({ code: 'custom', message: REGISTRATION_PHONE_ISSUE });
      return z.NEVER;
    }
    return phone;
  });

/**
 * Саморегистрация производителя (MAN-01, решение владельца 06.12.2026): БИН, телефон, почта компании, ответ
 * «Как вы узнали о нас», два согласия (условия платформы, политика персональных данных) и принятие текущей версии
 * NDA (FC-02). Пароля в форме нет (AUTH-01); лишний ключ — отказ.
 *
 * Названия в форме больше нет: его приносят источники при создании профиля — e-Ondiris, затем Adata (MAN-06,
 * MAN-07, MAN-09). Совместимость со старой сборкой формы (NFR-06): `companyName` принимается, но не требуется
 * (сервер берёт его временным названием организации); `phone` старая сборка не шлёт, поэтому на сервере он
 * необязателен, а новая форма требует его сама.
 */
export const registrationRequestSchema = z
  .object({
    companyName: z.string().trim().min(2).max(300).optional(),
    bin: z.string().trim(),
    phone: registrationPhoneSchema.optional(),
    email: identityLoginEmailSchema,
    heardAboutUs: z.string().trim().min(1).max(500),
    acceptPlatformTerms: z.literal(true),
    acceptPersonalData: z.literal(true),
    ndaVersion: z.number().int().positive(),
    locale: z.enum(LOCALES).default('kk'),
  })
  .strict();
export type RegistrationRequest = z.input<typeof registrationRequestSchema>;

/** Начало временного текста (заглушки) соглашения: по нему форма показывает отметку «Заглушка» (FC-02). */
export const LEGAL_PLACEHOLDER_MARKER = /^(PLACEHOLDER|ВРЕМЕННЫЙ ТЕКСТ|УАҚЫТША МӘТІН) — /;

const PLACEHOLDER_LANGUAGE = { PLACEHOLDER: 'en', 'ВРЕМЕННЫЙ ТЕКСТ': 'ru', 'УАҚЫТША МӘТІН': 'kk' } as const;

/**
 * P1-№5, B-01 (дизайнер, 06.12.2026): the temporary NDA of the test stand is one text with a Kazakh, a Russian and an
 * English paragraph, stored the same for every language. Such a text is shown in the reader's language only: the part
 * that starts with that language's placeholder marker, up to the next marker. Any other text (a real legal text, or a
 * placeholder in one language) is returned unchanged, so a legal record is never cut.
 */
export function legalTextForLocale(body: string, locale: 'kk' | 'ru' | 'en'): string {
  const parts: { language: 'kk' | 'ru' | 'en'; text: string[] }[] = [];
  for (const paragraph of body.trim().split(/\n[ \t]*\n/)) {
    const marker = LEGAL_PLACEHOLDER_MARKER.exec(paragraph.trimStart())?.[1] as keyof typeof PLACEHOLDER_LANGUAGE | undefined;
    if (marker) parts.push({ language: PLACEHOLDER_LANGUAGE[marker], text: [paragraph] });
    else if (parts.length) parts.at(-1)!.text.push(paragraph);
    else return body;
  }
  if (new Set(parts.map((part) => part.language)).size < 2) return body;
  const own = parts.filter((part) => part.language === locale);
  return own.length ? own.map((part) => part.text.join('\n\n')).join('\n\n') : body;
}

/** Текст текущей версии NDA для формы регистрации (MAN-01, FC-02). */
export const registrationTermsSchema = z
  .object({ nda: z.object({ version: z.number().int().positive(), body: z.string().min(1) }).strict() })
  .strict();
export type RegistrationTerms = z.infer<typeof registrationTermsSchema>;

/**
 * Чтение того же ответа формой: без `.strict()`, чтобы новое необязательное поле API не ломало регистрацию
 * в браузере со старой сборкой (NFR-06), а ответ неверной формы стал ошибкой загрузки, а не «undefined нұсқа».
 */
export const registrationTermsReadSchema = z.object({
  nda: z.object({ version: z.number().int().positive(), body: z.string().min(1) }),
});
