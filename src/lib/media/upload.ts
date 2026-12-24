/**
 * The one upload rule: images only, up to 5 MB. The screens show it, the browser
 * checks it before uploading and the server checks it again. The storage bucket
 * holds the same limit (migration media_bucket_limits), so change both together.
 * Uploads themselves go through the signed-URL actions in the library.
 */

export const MAX_UPLOAD_BYTES = 5 * 1024 * 1024;
export const MAX_UPLOAD_LABEL = '5 MB';

const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const;

/** For a file input's `accept`. */
export const UPLOAD_ACCEPT = ALLOWED_TYPES.join(',');
export const UPLOAD_HINT = `JPEG, PNG, WebP or GIF, up to ${MAX_UPLOAD_LABEL} each`;

export interface UploadValidationError {
  code: 'FILE_TOO_LARGE' | 'INVALID_TYPE';
  message: string;
}

/**
 * Validate a file before upload.
 * Returns null if valid, or an error object if invalid.
 */
export function validateMediaFile(file: { size: number; type: string }): UploadValidationError | null {
  if (file.size > MAX_UPLOAD_BYTES) {
    const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
    return {
      code: 'FILE_TOO_LARGE',
      message: `File is ${sizeMb} MB. The limit is ${MAX_UPLOAD_LABEL}.`,
    };
  }

  if (!ALLOWED_TYPES.includes(file.type as (typeof ALLOWED_TYPES)[number])) {
    return {
      code: 'INVALID_TYPE',
      message: /hei[cf]/.test(file.type)
        ? 'iPhone HEIC pictures cannot be uploaded. Save it as a JPEG first.'
        : `Only images can be uploaded: ${UPLOAD_HINT}.`,
    };
  }

  return null;
}
