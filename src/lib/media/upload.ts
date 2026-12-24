/**
 * Client-side check of a media file (size and type) before it is uploaded.
 * Uploads themselves go through the signed-URL actions in the library.
 */

const MAX_FILE_SIZE = 10 * 1024 * 1024; // 10MB
const ALLOWED_TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const;

export interface UploadValidationError {
  code: 'FILE_TOO_LARGE' | 'INVALID_TYPE';
  message: string;
}

/**
 * Validate a file before upload.
 * Returns null if valid, or an error object if invalid.
 */
export function validateMediaFile(file: File): UploadValidationError | null {
  if (file.size > MAX_FILE_SIZE) {
    const sizeMb = (file.size / (1024 * 1024)).toFixed(1);
    return {
      code: 'FILE_TOO_LARGE',
      message: `File is ${sizeMb} MB. Maximum allowed size is 10 MB.`,
    };
  }

  if (!ALLOWED_TYPES.includes(file.type as (typeof ALLOWED_TYPES)[number])) {
    return {
      code: 'INVALID_TYPE',
      message: `File type "${file.type}" is not supported. Allowed: JPEG, PNG, WebP, GIF.`,
    };
  }

  return null;
}
