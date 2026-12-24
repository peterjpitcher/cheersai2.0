/** A year, in seconds: every upload has its own address, so the file at it never changes. */
const CACHE_SECONDS = "31536000";

/** How long a send may go without moving before it is given up. A slow one that is still moving carries on. */
export const STALL_MS = 60_000;
/** The longest a small size may take, where progress cannot be seen. */
export const SIZE_LIMIT_MS = 120_000;

/**
 * Sends a file to a signed upload link. `fetch` cannot report how much has been
 * sent, so this uses a plain request when the screen wants to show progress.
 */
export async function putFile(
  url: string,
  body: Blob,
  contentType: string,
  onProgress?: (fraction: number) => void,
): Promise<void> {
  // The same form the Supabase client sends to a signed link, so no extra
  // request header is needed.
  const form = new FormData();
  form.append("cacheControl", CACHE_SECONDS);
  form.append("", body.type ? body : new Blob([body], { type: contentType }));

  if (!onProgress) {
    const response = await fetch(url, { method: "PUT", body: form, signal: AbortSignal.timeout(SIZE_LIMIT_MS) });
    if (!response.ok) throw new Error(`Upload failed with status ${response.status}`);
    return;
  }

  await new Promise<void>((resolve, reject) => {
    const request = new XMLHttpRequest();
    let stall: ReturnType<typeof setTimeout> | undefined;
    const fail = (message: string) => {
      clearTimeout(stall);
      reject(new Error(message));
    };
    const moving = () => {
      clearTimeout(stall);
      stall = setTimeout(() => {
        fail("Upload stopped moving");
        request.abort();
      }, STALL_MS);
    };
    request.open("PUT", url);
    request.upload.onprogress = (event) => {
      moving();
      if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
    };
    request.onload = () => {
      if (request.status < 200 || request.status >= 300) return fail(`Upload failed with status ${request.status}`);
      clearTimeout(stall);
      resolve();
    };
    request.onerror = () => fail("Upload failed");
    request.ontimeout = () => fail("Upload timed out");
    request.onabort = () => fail("Upload was stopped");
    moving();
    request.send(form);
  });
}
