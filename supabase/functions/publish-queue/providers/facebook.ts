// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-nocheck
import type { ProviderPublishRequest, ProviderPublishResult } from "./types.ts";
import { MEDIA_FETCH_TIMEOUT_MS, META_CALL_TIMEOUT_MS, PUBLISH_CALL_TIMEOUT_MS, timedFetch } from "../limits.ts";
import { MetaGraphApiError } from "./meta-error.ts";

const GRAPH_VERSION = Deno.env.get("META_GRAPH_VERSION") ?? "v24.0";
const GRAPH_BASE = `https://graph.facebook.com/${GRAPH_VERSION}`;

async function parseFacebookResponse(response: Response) {
  const clone = response.clone();
  try {
    return await response.json();
  } catch {
    try {
      const text = await clone.text();
      return text.length ? text : null;
    } catch {
      return null;
    }
  }
}

export async function publishToFacebook({
  payload,
  auth,
  connectionMetadata,
  placement,
  beforePublish,
}: ProviderPublishRequest): Promise<ProviderPublishResult> {
  if (!auth.accessToken) {
    throw new Error("Missing Facebook access token");
  }

  const pageId = typeof connectionMetadata?.pageId === "string" ? connectionMetadata.pageId : "";
  if (!pageId) {
    throw new Error("Facebook pageId metadata missing");
  }

  if (placement === "story") {
    if (!payload.media.length) {
      throw new Error("Facebook stories require an image attachment");
    }

    const media = payload.media[0];
    if (media.mediaType !== "image") {
      throw new Error("Facebook stories currently support images only");
    }

    // Fetch the story image bytes so we can upload via multipart/form-data
    const mediaResponse = await timedFetch(media.url, { method: "GET" }, MEDIA_FETCH_TIMEOUT_MS);
    if (!mediaResponse.ok) {
      throw new Error(
        `[facebook_story_fetch] status=${mediaResponse.status} message=Unable to fetch media from storage`,
      );
    }

    const contentType = mediaResponse.headers.get("content-type") ?? "image/jpeg";
    const arrayBuffer = await mediaResponse.arrayBuffer();
    const fileName = extractFileName(media.url);
    const file = new File([new Uint8Array(arrayBuffer)], fileName, { type: contentType });

    // Step 1: upload the photo as unpublished content.
    // The access token goes in the request body, never the query string, so it
    // cannot reach function logs or Graph error text via the request URL.
    const uploadUrl = `${GRAPH_BASE}/${pageId}/photos`;
    const uploadForm = new FormData();
    uploadForm.set("published", "false");
    uploadForm.set("source", file);
    uploadForm.set("access_token", auth.accessToken);

    const uploadResponse = await timedFetch(uploadUrl, {
      method: "POST",
      body: uploadForm,
    }, META_CALL_TIMEOUT_MS);
    const uploadTraceId = uploadResponse.headers.get("x-fb-trace-id") ?? null;
    const uploadText = await uploadResponse.text();
    console.info("[facebook] story upload payload", {
      status: uploadResponse.status,
      traceId: uploadTraceId,
      body: uploadText.slice(0, 500),
    });
    const uploadJson = await safeJsonResponse(uploadText);
    if (!uploadResponse.ok) {
      throw new MetaGraphApiError(
        uploadResponse.status,
        uploadJson ?? uploadText,
        "facebook_story_upload",
        `Facebook story upload failed trace=${uploadTraceId ?? "n/a"}`,
      );
    }

    const photoId =
      uploadJson && typeof uploadJson === "object"
        ? (uploadJson as Record<string, unknown>).id
        : undefined;
    if (typeof photoId !== "string" || !photoId.length) {
      throw new Error("Facebook story upload response missing photo id");
    }

    // Step 2: publish the story referencing the uploaded photo.
    // Token in the body for the same reason as the upload step above.
    const publishUrl = `${GRAPH_BASE}/${pageId}/photo_stories`;
    const publishForm = new FormData();
    publishForm.set("photo_id", photoId);
    publishForm.set("access_token", auth.accessToken);

    await beforePublish?.({ photoId });
    const response = await timedFetch(publishUrl, {
      method: "POST",
      body: publishForm,
    }, PUBLISH_CALL_TIMEOUT_MS);
    const traceId = response.headers.get("x-fb-trace-id") ?? null;
    const responseText = await response.text();
    console.info("[facebook] story publish payload", {
      status: response.status,
      traceId,
      body: responseText.slice(0, 500),
    });
    const rawResponse = await safeJsonResponse(responseText);
    if (!response.ok) {
      throw new MetaGraphApiError(
        response.status,
        rawResponse ?? responseText,
        "facebook_story_publish",
        `Facebook story publish failed trace=${traceId ?? "n/a"}`,
      );
    }

    const storyId = resolveStoryExternalId(rawResponse, photoId);
    if (!storyId) {
      throw new Error("Facebook story response missing id");
    }

    return {
      platform: "facebook",
      externalId: storyId,
      payloadPreview: "Facebook story image",
      publishedAt: new Date().toISOString(),
      rawResponse,
    };
  }

  const message = payload.body.trim();
  const hasMedia = payload.media.length > 0;
  let rawResponse: unknown;
  let externalId = "";

  if (hasMedia && payload.media[0]?.mediaType === "image") {
    const media = payload.media[0];
    const publishUrl = `${GRAPH_BASE}/${pageId}/photos`;
    const params = new URLSearchParams({
      url: media.url,
      caption: message,
      published: "true",
      access_token: auth.accessToken,
    });

    await beforePublish?.({});
    const response = await timedFetch(publishUrl, {
      method: "POST",
      body: params,
    }, PUBLISH_CALL_TIMEOUT_MS);

    rawResponse = await parseFacebookResponse(response);
    if (!response.ok) {
      throw new MetaGraphApiError(response.status, rawResponse, "facebook_photo_publish");
    }

    const postId = (rawResponse as Record<string, unknown>).post_id ?? (rawResponse as Record<string, unknown>).id;
    if (typeof postId !== "string" || !postId.length) {
      throw new Error("Facebook response missing post identifier");
    }
    externalId = postId;
  } else {
    const feedUrl = `${GRAPH_BASE}/${pageId}/feed`;
    const params = new URLSearchParams({
      message,
      access_token: auth.accessToken,
    });

    await beforePublish?.({});
    const response = await timedFetch(feedUrl, {
      method: "POST",
      body: params,
    }, PUBLISH_CALL_TIMEOUT_MS);

    rawResponse = await parseFacebookResponse(response);
    if (!response.ok) {
      throw new MetaGraphApiError(response.status, rawResponse, "facebook_feed_publish");
    }

    const postId = (rawResponse as Record<string, unknown>).id;
    if (typeof postId !== "string" || !postId.length) {
      throw new Error("Facebook response missing post identifier");
    }
    externalId = postId;
  }

  return {
    platform: "facebook",
    externalId,
    payloadPreview: message.slice(0, 140),
    publishedAt: new Date().toISOString(),
    rawResponse,
  };
}

async function safeJsonResponse(payload: string) {
  try {
    return JSON.parse(payload);
  } catch {
    return null;
  }
}

function extractFileName(url: string) {
  try {
    const parsed = new URL(url);
    const segments = parsed.pathname.split("/").filter(Boolean);
    const last = segments.at(-1) ?? "story.jpg";
    if (last.includes(".")) {
      return last;
    }
    return `${last}.jpg`;
  } catch {
    return "story.jpg";
  }
}

function resolveStoryExternalId(payload: unknown, fallbackPhotoId: string) {
  if (!payload || typeof payload !== "object") {
    return null;
  }

  const record = payload as Record<string, unknown>;
  const candidates = [record.id, record.post_id, record.story_id];
  for (const value of candidates) {
    if (typeof value === "string" && value.length) {
      return value;
    }
  }

  if (record.success === true && fallbackPhotoId) {
    return fallbackPhotoId;
  }

  return null;
}
