import { createHash } from 'node:crypto';
import { ALLOWED_FILE_TYPES, type AllowedMediaType, fileExtensionMatches, MAX_FILE_BYTES } from '@imbc/contracts';
import {
  type CallHandler,
  type ExecutionContext,
  HttpException,
  Inject,
  Injectable,
  Logger,
  mixin,
  type NestInterceptor,
  type Type,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import type { Request, Response } from 'express';
import { defer, finalize, mergeMap, type Observable } from 'rxjs';
import { uploadSettings } from '../admin/runtime-settings.js';
import { ProblemException } from '../../common/problem.js';
import { detectMediaType } from './file-type.js';
import { UPLOAD_SLOTS, UploadSlots } from './upload-slots.js';
import { supportedFormat } from './file-format.js';
import { pdfRequiresOpenPassword } from './pdf-encryption.js';

/** Длина имени файла в символах (кодовых точках), как её хранит `file_version.original_name`. */
export const MAX_FILE_NAME_LENGTH = 255;
/** Расширение длиннее — не расширение: при укорачивании имени не сохраняется. */
const MAX_KEPT_EXTENSION = 16;

const fileMissing = () => new ProblemException(400, 'file_missing', 'Файл не передан', 'Ожидается поле file');
const fileEmpty = () => new ProblemException(400, 'file_empty', 'Файл пустой');
const fileTooLarge = () => new ProblemException(413, 'file_too_large', 'Файл больше 25 МБ');
const typeNotAllowed = () =>
  new ProblemException(415, 'file_type_not_allowed', 'Тип файла не допускается', 'Допустимы PDF, JPG, PNG, DOCX, XLSX');
const fileEncrypted = () =>
  new ProblemException(415, 'file_encrypted', 'Документ защищён паролем', 'Снимите защиту с PDF и загрузите его снова');
const structureUnsupported = () =>
  new ProblemException(
    415,
    'file_structure_unsupported',
    'Структура файла не поддерживается',
    'Сохраните документ заново в Word или Excel и загрузите снова',
  );
const typeMismatch = () =>
  new ProblemException(415, 'file_type_mismatch', 'Расширение имени не соответствует содержимому файла');
const malformedUpload = () =>
  new ProblemException(400, 'validation', 'Запрос с файлом не разобран', 'Ожидается один файл в поле file');
const uploadBusy = () =>
  new ProblemException(
    503,
    'upload_busy',
    'Сейчас загружается слишком много файлов',
    'Повторите через несколько секунд',
  );
const uploadParallelLimit = () =>
  new ProblemException(429, 'upload_parallel_limit', 'Дождитесь завершения других загрузок и повторите');

const logger = new Logger('FileUpload');

/** Код MulterError по цепочке `cause` (FileInterceptor оборачивает её в HttpException). */
function isFileSizeLimit(error: unknown): boolean {
  let link = error;
  for (let depth = 0; link && typeof link === 'object' && depth < 4; depth++) {
    if ((link as { code?: unknown }).code === 'LIMIT_FILE_SIZE') return true;
    link = (link as { cause?: unknown }).cause;
  }
  return false;
}

/** Код и класс ошибки без текста: в тексте и полях MulterError — имя файла клиента. */
const errorShape = (error: unknown) => ({
  code: typeof (error as { code?: unknown } | null)?.code === 'string' ? (error as { code: string }).code : undefined,
  name: error instanceof Error ? error.name : typeof error,
});

/**
 * Ошибка разбора multipart → ответ. Ошибки клиента FileInterceptor уже перевёл в HttpException 4xx (коды
 * MulterError `LIMIT_*`, `MISSING_FIELD_NAME`, `INVALID_FIELD_NAME`, ошибки разметки busboy, неподдерживаемый
 * тип тела): предел размера — 413 `file_too_large`, прочие — 400 `validation`. Клиент оборвал запрос — тоже
 * 400 (ответ ему уже не нужен, сбоем сервера это не считается). Всё остальное — строка журнала `{ code, name }`
 * без имени файла и текста и ошибка без данных, которую общий фильтр отдаёт как 500 `internal`.
 */
export function uploadFailure(error: unknown, clientAborted = false): Error {
  if (error instanceof ProblemException) return error;
  if (error instanceof HttpException && error.getStatus() < 500)
    return error.getStatus() === 413 || isFileSizeLimit(error) ? fileTooLarge() : malformedUpload();
  if (clientAborted) return malformedUpload();
  logger.error(errorShape(error), 'File upload: multipart parsing failed');
  return new Error('File upload failed');
}

/**
 * Перехватчик загрузки одного файла в поле `file` (DATA-06): байты — в памяти (до 25 МБ, `MAX_FILE_BYTES`),
 * не больше одного файла и четырёх полей. Ошибки multer — `uploadFailure`: problem+json без имени файла
 * (MulterError несёт его в `filename`, исходная ошибка не уходит ни в ответ, ни в журнал). Имя части заголовка
 * читается как UTF-8: иначе busboy читает его как latin1 и портит кириллицу.
 * Общее место на процесс и аккаунт занимается до multer (NFR-09). Отмена во время чтения тела освобождает
 * его; после чтения место держится до завершения обработчика, который может ещё удерживать файл в памяти,
 * даже если клиент уже отключился. Лишний запрос получает 503/429 с Retry-After, его тело не читается.
 */
export function uploadInterceptor(options: {
  fields?: number;
  fieldSize?: number;
  processingSlots?: UploadSlots;
} = {}): Type<NestInterceptor> {
  const Multer = FileInterceptor('file', {
    storage: memoryStorage(),
    limits: {
      fileSize: MAX_FILE_BYTES, files: 1, fields: options.fields ?? 4,
      ...(options.fieldSize !== undefined ? { fieldSize: options.fieldSize } : {}),
    },
    defParamCharset: 'utf8',
  });

  @Injectable()
  class UploadInterceptor implements NestInterceptor {
    private readonly multer = new Multer();

    constructor(@Inject(UPLOAD_SLOTS) private readonly slots: UploadSlots) {}

    async intercept(context: ExecutionContext, next: CallHandler): Promise<Observable<unknown>> {
      const http = context.switchToHttp();
      const req = http.getRequest<Request>();
      const res = http.getResponse<Response>();
      const accountId = req.auth?.user.id;
      // SessionGuard уже проверил сеанс; при ошибочном подключении к публичному маршруту тело тоже не читается.
      if (!accountId) throw new ProblemException(401, 'unauthenticated', 'Требуется вход');
      // Клиент мог уйти, пока SessionGuard ждал БД: событие close уже прошло, место занимать нельзя.
      if (req.readableAborted || res.destroyed) throw malformedUpload();
      const slot = this.slots.tryAcquire(accountId);
      if (typeof slot === 'string') {
        res.setHeader('Retry-After', '5');
        throw slot === 'account_limit' ? uploadParallelLimit() : uploadBusy();
      }
      const processingSlot = options.processingSlots?.tryAcquire(accountId);
      if (typeof processingSlot === 'string') {
        slot.release();
        res.setHeader('Retry-After', '5');
        throw processingSlot === 'account_limit' ? uploadParallelLimit() : uploadBusy();
      }
      let parsing = true;
      const release = () => {
        req.off('aborted', onDisconnect);
        req.off('error', onDisconnect);
        res.off('close', onDisconnect);
        processingSlot?.release();
        slot.release();
      };
      const onDisconnect = () => {
        if (parsing) release();
      };
      res.once('close', onDisconnect);
      req.once('aborted', onDisconnect);
      req.once('error', onDisconnect);
      try {
        // Ошибки самого маршрута идут через Observable и сюда не попадают.
        const handled = await this.multer.intercept(context, {handle:()=>defer(async()=>{
          const part=req.file;
          if (!part || !Buffer.isBuffer(part.buffer)) return;
          const policy=await uploadSettings(req.auth!);
          if(part.buffer.length>policy.maxFileMb*1024*1024) throw new ProblemException(413,'file_too_large','Размер файла превышает разрешённый предел');
          if(policy.formats.length===5)return;
          const actual=await detectMediaType(part.buffer);
          if(actual && !policy.formats.some(f=>f.toLowerCase()===ALLOWED_FILE_TYPES[actual]))
            throw new ProblemException(415,'file_type_not_allowed','Тип файла отключён в настройках портала');
          // The domain still checks content, extension and structure, including the special presentation rule for private inquiries.
        }).pipe(mergeMap(()=>next.handle()))});
        parsing = false;
        return handled.pipe(finalize(release));
      } catch (error) {
        release();
        throw uploadFailure(error, Boolean(req.readableAborted));
      }
    }
  }
  return mixin(UploadInterceptor);
}

/** Принятый файл: имя и объявленный тип — для записи версии (DATA-05), тип по содержимому — для ответа и проверки. */
export interface AcceptedUpload {
  originalName: string;
  declaredMediaType: string;
  mediaType: AllowedMediaType;
  bytes: Buffer;
  /** sha256, hex. */
  checksum: string;
}

/** Управляющие символы, разделители строк и символы направления текста (подмена расширения при показе имени). */
const UNSAFE_NAME_CHARS = /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069]/gu;

/**
 * Имя файла для записи: базовое (после последнего `/` или `\`), в NFC, без управляющих символов, без пробелов
 * по краям, не длиннее 255 символов — длинное укорачивается, расширение сохраняется.
 */
export function cleanFileName(name: string): string {
  const base = name.slice(Math.max(name.lastIndexOf('/'), name.lastIndexOf('\\')) + 1);
  const clean = base.normalize('NFC').replace(UNSAFE_NAME_CHARS, '').trim();
  const chars = Array.from(clean);
  if (chars.length <= MAX_FILE_NAME_LENGTH) return clean;
  const dot = clean.lastIndexOf('.');
  const extension = dot > 0 ? Array.from(clean.slice(dot)) : [];
  const kept = extension.length <= MAX_KEPT_EXTENSION ? extension : [];
  return (
    chars
      .slice(0, MAX_FILE_NAME_LENGTH - kept.length)
      .join('')
      .trimEnd() + kept.join('')
  );
}

export type InspectRefusal = 'file_type_not_allowed' | 'file_type_mismatch' | 'file_structure_unsupported' | 'file_encrypted';
export type InspectResult = { ok: true; mediaType: AllowedMediaType } |
  { ok: false; code: InspectRefusal; reason: null };

/** DATA-06: actual allowed content/outer format, name correlation, no malware or embedded-content scan. */
export async function inspectFile(bytes: Buffer, originalName: string): Promise<InspectResult> {
  const mediaType = await detectMediaType(bytes);
  if (!mediaType) return { ok: false, code: 'file_type_not_allowed', reason: null };
  if (!fileExtensionMatches(originalName, mediaType)) return { ok: false, code: 'file_type_mismatch', reason: null };
  if (!supportedFormat(bytes, mediaType)) return { ok: false, code: 'file_structure_unsupported', reason: null };
  if (mediaType === 'application/pdf' && pdfRequiresOpenPassword(bytes)) return { ok: false, code: 'file_encrypted', reason: null };
  return { ok: true, mediaType };
}

const REFUSALS: Record<InspectRefusal, () => ProblemException> = {
  file_type_not_allowed: typeNotAllowed, file_type_mismatch: typeMismatch, file_structure_unsupported: structureUnsupported,
  file_encrypted: fileEncrypted,
};

/** Объявленный клиентом тип — только для записи (DATA-05): без управляющих символов, до 255 символов. */
const cleanDeclaredType = (value: string | undefined) =>
  (value ?? '').replace(UNSAFE_NAME_CHARS, '').trim().slice(0, 255) || 'application/octet-stream';

/** DATA-06: bounded multipart/size/actual-format validation before private storage and domain registration. */
export async function acceptUpload(file: Express.Multer.File | undefined): Promise<AcceptedUpload> {
  if (!file || !Buffer.isBuffer(file.buffer)) throw fileMissing();
  const bytes = file.buffer;
  if (bytes.length === 0) throw fileEmpty();
  // Предел держит multer; проверка повторена на случай другого пути к acceptUpload.
  if (bytes.length > MAX_FILE_BYTES) throw fileTooLarge();
  const originalName = cleanFileName(file.originalname ?? '');
  const inspected = await inspectFile(bytes, originalName);
  if (!inspected.ok) {
    // Причина — для разбора ложных отказов законным документам; имени файла в журнале нет.
    throw REFUSALS[inspected.code]();
  }
  return {
    originalName,
    declaredMediaType: cleanDeclaredType(file.mimetype),
    mediaType: inspected.mediaType,
    bytes,
    checksum: createHash('sha256').update(bytes).digest('hex'),
  };
}
