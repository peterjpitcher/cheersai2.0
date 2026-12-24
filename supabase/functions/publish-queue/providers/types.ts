export type ProviderPlatform = "facebook" | "instagram" | "gbp";
export type ProviderPlacement = "feed" | "story";

export interface ProviderMedia {
  id: string;
  url: string;
  mediaType: "image" | "video";
  mimeType?: string | null;
}

export interface ProviderPublishPayload {
  body: string;
  media: ProviderMedia[];
  scheduledFor?: string | null;
  campaignName?: string | null;
  promptContext?: Record<string, unknown> | null;
  previewData?: Record<string, unknown> | null;
  placement: ProviderPlacement;
  /**
   * The Facebook Page an Instagram feed post is tagged with as its location (B5,
   * tasks/SPEC-instagram-location-tag.md). The provider ignores it for stories.
   */
  locationPageId?: string | null;
}

export interface ProviderAuthContext {
  connectionId: string;
  accessToken: string;
  refreshToken?: string | null;
  expiresAt?: string | null;
}

export interface ProviderPublishRequest {
  payload: ProviderPublishPayload;
  auth: ProviderAuthContext;
  accountId: string;
  contentId: string;
  attempt: number;
  connectionMetadata: Record<string, unknown> | null;
  placement: ProviderPlacement;
  /**
   * Awaited immediately before the one call that makes a post visible, with
   * the ids that call uses. If it throws, the call must not be made.
   */
  beforePublish?: (reference: { creationId?: string; photoId?: string }) => Promise<void>;
}

export interface ProviderPublishResult {
  platform: ProviderPlatform;
  externalId: string;
  payloadPreview: string;
  publishedAt: string;
  rawResponse?: unknown;
}
