/**
 * Uploads the Pinterest pin size. It is an extra, so a failure is reported as
 * false and never loses or blocks the other sizes.
 */
export async function uploadPinVariant(
  target: { uploadUrl: string; contentType: string },
  blob: Blob,
): Promise<boolean> {
  try {
    const response = await fetch(target.uploadUrl, {
      method: "PUT",
      headers: { "Content-Type": target.contentType },
      body: blob,
    });
    if (!response.ok) console.error("[library] pin size upload failed", response.status);
    return response.ok;
  } catch (error) {
    console.error("[library] pin size upload failed", error);
    return false;
  }
}
