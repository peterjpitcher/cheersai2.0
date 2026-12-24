/** A year, in seconds: every upload has its own address, so the file at it never changes. */
const CACHE_SECONDS = "31536000";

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
    const response = await fetch(url, { method: "PUT", body: form });
    if (!response.ok) throw new Error(`Upload failed with status ${response.status}`);
    return;
  }

  await new Promise<void>((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open("PUT", url);
    request.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) onProgress(event.loaded / event.total);
    };
    request.onload = () =>
      request.status >= 200 && request.status < 300
        ? resolve()
        : reject(new Error(`Upload failed with status ${request.status}`));
    request.onerror = () => reject(new Error("Upload failed"));
    request.send(form);
  });
}
