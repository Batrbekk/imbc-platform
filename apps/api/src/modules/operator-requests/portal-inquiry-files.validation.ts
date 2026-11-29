import { createHash } from 'node:crypto';
import { MAX_FILE_BYTES, type AllowedMediaType } from '@imbc/contracts';
import { fileTypeFromBuffer } from 'file-type';
import { ProblemException } from '../../common/problem.js';
import { PRESENTATION_MEDIA_TYPE, supportedFormat } from '../files/file-format.js';
import { acceptUpload, cleanFileName, uploadInterceptor } from '../files/upload.js';

export type InquiryFileType = AllowedMediaType | typeof PRESENTATION_MEDIA_TYPE;
export interface AcceptedInquiryFile {
  name: string;
  mimeType: InquiryFileType;
  bytes: Buffer;
  sha256: string;
}

/** Requests also allow presentation packages. Their main part and package manifest must both agree. */
export async function acceptInquiryFile(file?: Express.Multer.File): Promise<AcceptedInquiryFile> {
  const name = cleanFileName(file?.originalname ?? '');
  if (
    file &&
    Buffer.isBuffer(file.buffer) &&
    /\.pptx$/i.test(name) &&
    file.buffer.length > 0 &&
    file.buffer.length <= MAX_FILE_BYTES
  ) {
    const actual = await fileTypeFromBuffer(file.buffer).catch(() => undefined);
    if (actual?.mime !== PRESENTATION_MEDIA_TYPE || !supportedFormat(file.buffer, PRESENTATION_MEDIA_TYPE))
      throw new ProblemException(415, 'file_structure_unsupported', 'Структура презентации не поддерживается');
    return {
      name,
      mimeType: PRESENTATION_MEDIA_TYPE,
      bytes: file.buffer,
      sha256: createHash('sha256').update(file.buffer).digest('hex'),
    };
  }
  // The generic platform uploader continues to reject PPTX for other domains.
  try {
    const upload = await acceptUpload(file);
    return { name: upload.originalName, mimeType: upload.mediaType, bytes: upload.bytes, sha256: upload.checksum };
  } catch (error) {
    if (error instanceof ProblemException && error.code === 'file_type_not_allowed')
      throw new ProblemException(
        415,
        error.code,
        'Тип файла не допускается',
        'Допустимы PDF, JPG, PNG, DOCX, XLSX, PPTX',
      );
    throw error;
  }
}

export const inquiryUploadInterceptor = () => uploadInterceptor({ fields: 0 });
