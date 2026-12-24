"use client";

import Image from "next/image";
import { Columns2, Rows3 } from "lucide-react";
import { useEffect, useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useForm, useWatch, type Resolver } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";

import { env } from "@/env";
import { useToast } from "@/components/providers/toast-provider";
import { useAuth } from "@/components/providers/auth-provider";
import type { MediaAssetSummary } from "@/lib/library/data";
import type { LinkInBioProfile, QuickActionLayout } from "@/lib/link-in-bio/types";
import { updateLinkInBioProfileSettings } from "@/app/(app)/settings/actions";
import { LINK_IN_BIO_MEDIA_TAG } from "@/lib/library/system-tags";
import {
  LinkInBioProfileFormValues,
  linkInBioProfileFormSchema,
} from "@/features/settings/schema";
import { Button } from "@/components/ui/button";
import { Segmented } from "@/components/ui/segmented";
import { MediaFrameImage, resolveMediaPlacement } from "@/components/media/media-frame";
import { MediaUploadPanel } from "@/features/library/media-upload-panel";
import { PRIMARY_ACTIONS, TAP_KIND_LABELS, type PrimaryAction } from "@/lib/link-in-bio/actions";
import { contrastRatio } from "@/lib/link-in-bio/colours";
import { suggestSlug } from "@/lib/link-in-bio/validation";

import { TemplatePicker } from "./template-picker";

const DEFAULT_PRIMARY = "#005131";
const DEFAULT_SECONDARY = "#a57626";
const DEFAULT_QUICK_ACTION_LAYOUT: QuickActionLayout = "double";
const QUICK_ACTION_LAYOUT_OPTIONS = [
  { value: "single", label: "Single", icon: Rows3 },
  { value: "double", label: "Two columns", icon: Columns2 },
];

interface LinkInBioProfileFormProps {
  profile: LinkInBioProfile | null;
  mediaAssets: MediaAssetSummary[];
}

/* Shared style objects for design tokens */
const inputStyle: React.CSSProperties = {
  backgroundColor: "var(--c-card)",
  border: "1px solid var(--c-line)",
  borderRadius: "var(--r-xl)",
  color: "var(--c-ink)",
  boxShadow: "var(--sh-xs)",
};

const colorInputStyle: React.CSSProperties = {
  backgroundColor: "var(--c-card)",
  border: "1px solid var(--c-line)",
  borderRadius: "var(--r-xl)",
};

function getProfileFormDefaultValues(
  profile: LinkInBioProfile | null,
  brandName: string | null | undefined,
): LinkInBioProfileFormValues {
  const profileTheme = profile?.theme;
  const quickActionLayout = profileTheme?.quickActionLayout === "single" ? "single" : DEFAULT_QUICK_ACTION_LAYOUT;

  return {
    slug: profile?.slug ?? suggestSlug(brandName),
    displayName: profile?.displayName ?? undefined,
    bio: profile?.bio ?? undefined,
    logoUrl: profile?.logoUrl ?? undefined,
    heroMediaId: profile?.heroMediaId ?? undefined,
    template: profile?.template ?? "classic",
    // The public page has two letterings, plain and serif.
    fontFamily: profile?.fontFamily === "playfair" || profile?.fontFamily === "dm-serif" ? "playfair" : "inter",
    theme: {
      primaryColor: profileTheme?.primaryColor ?? DEFAULT_PRIMARY,
      secondaryColor: profileTheme?.secondaryColor ?? DEFAULT_SECONDARY,
      quickActionLayout,
      primaryAction: PRIMARY_ACTIONS.find((action): action is PrimaryAction => action === profileTheme?.primaryAction) ?? "book",
    },
    phoneNumber: profile?.phoneNumber ?? undefined,
    whatsappNumber: profile?.whatsappNumber ?? undefined,
    bookingUrl: profile?.bookingUrl ?? undefined,
    menuUrl: profile?.menuUrl ?? undefined,
    parkingUrl: profile?.parkingUrl ?? undefined,
    directionsUrl: profile?.directionsUrl ?? undefined,
    facebookUrl: profile?.facebookUrl ?? undefined,
    instagramUrl: profile?.instagramUrl ?? undefined,
    websiteUrl: profile?.websiteUrl ?? undefined,
  };
}

/**
 * Origin shown in the slug help text. Derived from the deployed site URL rather
 * than hardcoded, so it follows the app if the domain changes. NEXT_PUBLIC_* is
 * inlined at build time, so this resolves correctly in a client component.
 */
const PUBLIC_URL_ORIGIN = env.client.NEXT_PUBLIC_SITE_URL.replace(/\/+$/, "");

export function LinkInBioProfileForm({ profile, mediaAssets }: LinkInBioProfileFormProps) {
  const router = useRouter();
  const toast = useToast();
  const user = useAuth();
  const [isPending, startTransition] = useTransition();
  const [uploadedAssets, setUploadedAssets] = useState<MediaAssetSummary[]>([]);
  const brandName = user?.businessName;
  const defaultValues = useMemo(() => getProfileFormDefaultValues(profile, brandName), [profile, brandName]);

  const form = useForm<LinkInBioProfileFormValues>({
    resolver: zodResolver(linkInBioProfileFormSchema) as Resolver<LinkInBioProfileFormValues>,
    defaultValues,
  });
  const { reset } = form;

  useEffect(() => {
    // The page is read again after publishing or saving a tile: what is being typed here stays.
    reset(defaultValues, { keepDirtyValues: true });
  }, [defaultValues, reset]);

  const imageAssets = useMemo(
    () => [...uploadedAssets, ...mediaAssets]
      .filter((asset) => asset.mediaType === "image")
      .filter((asset, index, assets) => assets.findIndex((item) => item.id === asset.id) === index),
    [mediaAssets, uploadedAssets],
  );
  const selectedLogoRef = useWatch({ control: form.control, name: "logoUrl" });
  const selectedHeroId = useWatch({ control: form.control, name: "heroMediaId" });
  const selectedTemplate = useWatch({ control: form.control, name: "template" }) ?? "classic";
  const selectedQuickActionLayout = useWatch({ control: form.control, name: "theme.quickActionLayout" }) ?? DEFAULT_QUICK_ACTION_LAYOUT;
  const selectedLogo = useMemo(
    () => imageAssets.find((asset) => asset.storagePath === selectedLogoRef),
    [imageAssets, selectedLogoRef],
  );
  const [primaryColour, secondaryColour] = useWatch({ control: form.control, name: ["theme.primaryColor", "theme.secondaryColor"] });
  const coloursTooClose = contrastRatio(primaryColour ?? DEFAULT_PRIMARY, secondaryColour ?? DEFAULT_SECONDARY) < 3;
  const logoPreviewUrl = selectedLogo?.previewUrl
    ?? (typeof selectedLogoRef === "string" && /^https?:\/\//i.test(selectedLogoRef) ? selectedLogoRef : undefined);
  const selectedHero = useMemo(
    () => imageAssets.find((asset) => asset.id === selectedHeroId),
    [imageAssets, selectedHeroId],
  );

  const onSubmit = form.handleSubmit((values) => {
    startTransition(async () => {
      try {
        const result = await updateLinkInBioProfileSettings(values);
        if (result.error !== undefined) {
          toast.error("Could not save link-in-bio profile", { description: result.error });
          return;
        }
        reset(values);
        router.refresh();
        toast.success("Link-in-bio profile saved");
      } catch {
        // A thrown server action reaches the browser as technical text: never show it.
        toast.error("Could not save link-in-bio profile", {
          description: "Please try again.",
        });
      }
    });
  }, () => {
    toast.error("Link-in-bio profile not saved", {
      description: "Check the highlighted fields and try again.",
    });
  });

  const handleLogoUpload = (asset: MediaAssetSummary) => {
    if (asset.mediaType !== "image") return;
    setUploadedAssets((current) => [asset, ...current.filter((item) => item.id !== asset.id)]);
    form.setValue("logoUrl", asset.storagePath, { shouldDirty: true, shouldTouch: true, shouldValidate: true });
  };

  const handleHeroUpload = (asset: MediaAssetSummary) => {
    if (asset.mediaType !== "image") return;
    setUploadedAssets((current) => [asset, ...current.filter((item) => item.id !== asset.id)]);
    form.setValue("heroMediaId", asset.id, { shouldDirty: true, shouldTouch: true, shouldValidate: true });
  };

  const clearLogo = () => {
    form.setValue("logoUrl", "", { shouldDirty: true, shouldTouch: true, shouldValidate: true });
  };

  const clearHero = () => {
    form.setValue("heroMediaId", "", { shouldDirty: true, shouldTouch: true, shouldValidate: true });
  };

  return (
    <form onSubmit={onSubmit} className="space-y-6">
      <div className="grid gap-6 lg:grid-cols-2">
        <div className="space-y-2">
          <label htmlFor="link-page-slug" className="text-sm font-semibold" style={{ color: "var(--c-ink)" }}>Web address ending</label>
          <p className="text-xs" style={{ color: "var(--c-ink-3)" }}>Used in the public URL: {PUBLIC_URL_ORIGIN}/l/ followed by this.</p>
          <input
              id="link-page-slug"
            className="min-h-11 w-full px-3 py-2 text-base focus:outline-none"
            style={inputStyle}
            placeholder="your-venue"
            {...form.register("slug")}
          />
          {form.formState.errors.slug ? (
            <p className="text-xs" style={{ color: "var(--c-claret)" }}>{form.formState.errors.slug.message}</p>
          ) : null}
        </div>
        <div className="space-y-2">
          <label htmlFor="link-page-display-name" className="text-sm font-semibold" style={{ color: "var(--c-ink)" }}>Display name</label>
          <input
              id="link-page-display-name"
            className="min-h-11 w-full px-3 py-2 text-base focus:outline-none"
            style={inputStyle}
            placeholder="Your venue name"
            {...form.register("displayName")}
          />
        </div>
        <div className="lg:col-span-2 space-y-2">
          <label htmlFor="link-page-bio" className="text-sm font-semibold" style={{ color: "var(--c-ink)" }}>Bio</label>
          <textarea
              id="link-page-bio"
            rows={3}
            className="min-h-11 w-full px-3 py-2 text-base focus:outline-none"
            style={inputStyle}
            placeholder="Historic riverside pub serving the best Sunday roasts in Cambridge."
            {...form.register("bio")}
          />
          {form.formState.errors.bio ? (
            <p className="text-xs" style={{ color: "var(--c-claret)" }}>{form.formState.errors.bio.message}</p>
          ) : null}
        </div>
      </div>

      <div className="grid gap-6 lg:grid-cols-[1.6fr_2.4fr]">
        <div className="space-y-6">
          <div className="space-y-3">
            <input type="hidden" {...form.register("logoUrl")} />
            <div className="flex items-center justify-between gap-3">
              <div>
                <label className="text-sm font-semibold" style={{ color: "var(--c-ink)" }}>Logo</label>
                <p className="text-xs" style={{ color: "var(--c-ink-3)" }}>
                  Upload a logo for this page. It will not appear in the regular Library.
                </p>
              </div>
              {logoPreviewUrl ? (
                <Button type="button" size="sm" variant="outline" className="min-h-11" onClick={clearLogo}>
                  Remove
                </Button>
              ) : null}
            </div>
            {logoPreviewUrl ? (
              <div
                className="flex min-h-28 items-center justify-center p-4"
                style={{
                  backgroundColor: "var(--c-paper)",
                  border: "1px solid var(--c-line)",
                  borderRadius: "var(--r-xl)",
                }}
              >
                <Image
                  src={logoPreviewUrl}
                  alt={selectedLogo?.fileName ?? "Logo preview"}
                  width={240}
                  height={120}
                  className="max-h-24 w-auto max-w-full object-contain"
                  sizes="240px"
                  unoptimized
                />
              </div>
            ) : (
              <p className="text-xs" style={{ color: "var(--c-ink-3)" }}>Upload a logo to use in place of the venue name.</p>
            )}
            <div className="[&_button]:min-h-11">
              <MediaUploadPanel
                accountId={user?.accountId ?? ""}
                onUploadComplete={handleLogoUpload}
                showLibraryTab={false}
                showUrlTab={false}
                uploadTags={[LINK_IN_BIO_MEDIA_TAG]}
              />
            </div>
            {form.formState.errors.logoUrl ? (
              <p className="text-xs" style={{ color: "var(--c-claret)" }}>{form.formState.errors.logoUrl.message}</p>
            ) : null}
          </div>
          <div className="space-y-3">
            <input type="hidden" {...form.register("heroMediaId")} />
            <div className="flex items-center justify-between gap-3">
              <div>
                <label className="text-sm font-semibold" style={{ color: "var(--c-ink)" }}>Hero image</label>
                <p className="text-xs" style={{ color: "var(--c-ink-3)" }}>
                  Upload a hero image for the top of the page. It will not appear in the regular Library.
                </p>
              </div>
              {selectedHero ? (
                <Button type="button" size="sm" variant="outline" className="min-h-11" onClick={clearHero}>
                  Remove
                </Button>
              ) : null}
            </div>
            {selectedHero ? (
              <div
                className="overflow-hidden p-3"
                style={{
                  backgroundColor: "var(--c-paper)",
                  border: "1px solid var(--c-line)",
                  borderRadius: "var(--r-xl)",
                }}
              >
                {selectedHero.previewUrl ? (
                  <MediaFrameImage
                    src={selectedHero.previewUrl}
                    alt={selectedHero.fileName ?? "Hero image preview"}
                    placement={resolveMediaPlacement({ placement: selectedHero.previewShape })}
                    size="preview"
                    className="border-[var(--c-line)] bg-[var(--c-card)]"
                    sizes="(min-width: 1024px) 360px, 100vw"
                    unoptimized
                  />
                ) : (
                  <div
                    className="flex h-40 items-center justify-center text-sm"
                    style={{
                      backgroundColor: "var(--c-paper-2)",
                      borderRadius: "var(--r-lg)",
                      color: "var(--c-ink-3)",
                    }}
                  >
                    Preview unavailable
                  </div>
                )}
              </div>
            ) : (
              <p className="text-xs" style={{ color: "var(--c-ink-3)" }}>Upload an image to feature at the top of your link-in-bio page.</p>
            )}
            <div className="[&_button]:min-h-11">
              <MediaUploadPanel
                accountId={user?.accountId ?? ""}
                onUploadComplete={handleHeroUpload}
                showLibraryTab={false}
                showUrlTab={false}
                uploadTags={[LINK_IN_BIO_MEDIA_TAG]}
              />
            </div>
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-2">
            <label htmlFor="link-page-primary-colour" className="text-sm font-semibold" style={{ color: "var(--c-ink)" }}>Primary colour</label>
            <input
              id="link-page-primary-colour"
              type="color"
              className="h-12 w-full cursor-pointer"
              style={colorInputStyle}
              {...form.register("theme.primaryColor")}
            />
            <p className="text-xs" style={{ color: "var(--c-ink-3)" }}>Main background (defaults to #005131).</p>
            {form.formState.errors.theme?.primaryColor ? (
              <p className="text-xs" style={{ color: "var(--c-claret)" }}>{form.formState.errors.theme.primaryColor.message}</p>
            ) : null}
          </div>
          <div className="space-y-2">
            <label htmlFor="link-page-secondary-colour" className="text-sm font-semibold" style={{ color: "var(--c-ink)" }}>Secondary colour</label>
            <input
              id="link-page-secondary-colour"
              type="color"
              className="h-12 w-full cursor-pointer"
              style={colorInputStyle}
              {...form.register("theme.secondaryColor")}
            />
            <p className="text-xs" style={{ color: "var(--c-ink-3)" }}>CTA accent (defaults to #a57626).</p>
            {form.formState.errors.theme?.secondaryColor ? (
              <p className="text-xs" style={{ color: "var(--c-claret)" }}>{form.formState.errors.theme.secondaryColor.message}</p>
            ) : null}
          </div>
          {coloursTooClose ? (
            <p className="text-xs sm:col-span-2" role="status" style={{ color: "var(--c-claret)" }}>
              These two colours are close, so the buttons may not stand out. The text colour is chosen for you and stays readable.
            </p>
          ) : null}
          <div className="space-y-2 sm:col-span-2">
            <label htmlFor="link-page-main-button" className="text-sm font-semibold" style={{ color: "var(--c-ink)" }}>Main button</label>
            <select
              id="link-page-main-button"
              className="min-h-11 w-full px-3 py-2 text-base focus:outline-none"
              style={inputStyle}
              {...form.register("theme.primaryAction")}
            >
              {PRIMARY_ACTIONS.map((action) => (
                <option key={action} value={action}>{TAP_KIND_LABELS[action]}</option>
              ))}
            </select>
          </div>
          <div className="space-y-2 sm:col-span-2">
            <label className="text-sm font-semibold" style={{ color: "var(--c-ink)" }}>Quick action layout</label>
            <div>
              <Segmented
                options={QUICK_ACTION_LAYOUT_OPTIONS}
                value={selectedQuickActionLayout}
                onChange={(value) => {
                  form.setValue("theme.quickActionLayout", value as QuickActionLayout, {
                    shouldDirty: true,
                    shouldTouch: true,
                    shouldValidate: true,
                  });
                }}
                size="md"
                className="[&_button]:min-h-11"
              />
            </div>
          </div>
          <div className="space-y-2">
            <label htmlFor="link-page-phone-call-us" className="text-sm font-semibold" style={{ color: "var(--c-ink)" }}>Phone (Call us)</label>
            <input
              id="link-page-phone-call-us"
              className="min-h-11 w-full px-3 py-2 text-base focus:outline-none"
              style={inputStyle}
              placeholder="01223 123456"
              {...form.register("phoneNumber")}
            />
            {form.formState.errors.phoneNumber ? (
              <p className="text-xs" style={{ color: "var(--c-claret)" }}>{form.formState.errors.phoneNumber.message}</p>
            ) : null}
          </div>
          <div className="space-y-2">
            <label htmlFor="link-page-whatsapp" className="text-sm font-semibold" style={{ color: "var(--c-ink)" }}>WhatsApp</label>
            <input
              id="link-page-whatsapp"
              className="min-h-11 w-full px-3 py-2 text-base focus:outline-none"
              style={inputStyle}
              placeholder="+44 7712 345678"
              {...form.register("whatsappNumber")}
            />
            {form.formState.errors.whatsappNumber ? (
              <p className="text-xs" style={{ color: "var(--c-claret)" }}>{form.formState.errors.whatsappNumber.message}</p>
            ) : null}
          </div>
          <div className="space-y-2">
            <label htmlFor="link-page-book-a-table-url" className="text-sm font-semibold" style={{ color: "var(--c-ink)" }}>Book a table URL</label>
            <input
              id="link-page-book-a-table-url"
              className="min-h-11 w-full px-3 py-2 text-base focus:outline-none"
              style={inputStyle}
              placeholder="https://"
              {...form.register("bookingUrl")}
            />
            {form.formState.errors.bookingUrl ? (
              <p className="text-xs" style={{ color: "var(--c-claret)" }}>{form.formState.errors.bookingUrl.message}</p>
            ) : null}
          </div>
          <div className="space-y-2">
            <label htmlFor="link-page-menu-url" className="text-sm font-semibold" style={{ color: "var(--c-ink)" }}>Menu URL</label>
            <input
              id="link-page-menu-url"
              className="min-h-11 w-full px-3 py-2 text-base focus:outline-none"
              style={inputStyle}
              placeholder="https://"
              {...form.register("menuUrl")}
            />
            {form.formState.errors.menuUrl ? (
              <p className="text-xs" style={{ color: "var(--c-claret)" }}>{form.formState.errors.menuUrl.message}</p>
            ) : null}
          </div>
          <div className="space-y-2">
            <label htmlFor="link-page-book-parking-url" className="text-sm font-semibold" style={{ color: "var(--c-ink)" }}>Book parking URL</label>
            <input
              id="link-page-book-parking-url"
              className="min-h-11 w-full px-3 py-2 text-base focus:outline-none"
              style={inputStyle}
              placeholder="https://"
              {...form.register("parkingUrl")}
            />
            {form.formState.errors.parkingUrl ? (
              <p className="text-xs" style={{ color: "var(--c-claret)" }}>{form.formState.errors.parkingUrl.message}</p>
            ) : null}
          </div>
          <div className="space-y-2">
            <label htmlFor="link-page-find-us-url" className="text-sm font-semibold" style={{ color: "var(--c-ink)" }}>Find us URL</label>
            <p className="text-xs" style={{ color: "var(--c-ink-3)" }}>Paste a Google Maps directions link so guests can navigate straight to you.</p>
            <input
              id="link-page-find-us-url"
              className="min-h-11 w-full px-3 py-2 text-base focus:outline-none"
              style={inputStyle}
              placeholder="https://maps.google.com/?q=Your+Venue"
              {...form.register("directionsUrl")}
            />
            {form.formState.errors.directionsUrl ? (
              <p className="text-xs" style={{ color: "var(--c-claret)" }}>{form.formState.errors.directionsUrl.message}</p>
            ) : null}
          </div>
          <div className="space-y-2">
            <label htmlFor="link-page-facebook-url" className="text-sm font-semibold" style={{ color: "var(--c-ink)" }}>Facebook URL</label>
            <input
              id="link-page-facebook-url"
              className="min-h-11 w-full px-3 py-2 text-base focus:outline-none"
              style={inputStyle}
              placeholder="https://facebook.com/"
              {...form.register("facebookUrl")}
            />
            {form.formState.errors.facebookUrl ? (
              <p className="text-xs" style={{ color: "var(--c-claret)" }}>{form.formState.errors.facebookUrl.message}</p>
            ) : null}
          </div>
          <div className="space-y-2">
            <label htmlFor="link-page-instagram-url" className="text-sm font-semibold" style={{ color: "var(--c-ink)" }}>Instagram URL</label>
            <input
              id="link-page-instagram-url"
              className="min-h-11 w-full px-3 py-2 text-base focus:outline-none"
              style={inputStyle}
              placeholder="https://instagram.com/"
              {...form.register("instagramUrl")}
            />
            {form.formState.errors.instagramUrl ? (
              <p className="text-xs" style={{ color: "var(--c-claret)" }}>{form.formState.errors.instagramUrl.message}</p>
            ) : null}
          </div>
          <div className="space-y-2">
            <label htmlFor="link-page-website-url" className="text-sm font-semibold" style={{ color: "var(--c-ink)" }}>Website URL</label>
            <input
              id="link-page-website-url"
              className="min-h-11 w-full px-3 py-2 text-base focus:outline-none"
              style={inputStyle}
              placeholder="https://www.yourvenue.co.uk"
              {...form.register("websiteUrl")}
            />
            {form.formState.errors.websiteUrl ? (
              <p className="text-xs" style={{ color: "var(--c-claret)" }}>{form.formState.errors.websiteUrl.message}</p>
            ) : null}
          </div>
        </div>
      </div>

      <div className="space-y-4">
        <div className="space-y-2">
          <p className="text-sm font-semibold" style={{ color: "var(--c-ink)" }}>Page layout</p>
          <TemplatePicker
            selected={selectedTemplate}
            onSelect={(template) => form.setValue("template", template, { shouldDirty: true, shouldTouch: true })}
          />
        </div>
        <div className="space-y-2">
          <label htmlFor="link-page-lettering" className="text-sm font-semibold" style={{ color: "var(--c-ink)" }}>Lettering</label>
          <select
            id="link-page-lettering"
            className="min-h-11 w-full px-3 py-2 text-base focus:outline-none"
            style={inputStyle}
            {...form.register("fontFamily")}
          >
            <option value="inter">Plain</option>
            <option value="playfair">Serif</option>
          </select>
        </div>
      </div>

      <div className="flex justify-end pt-4" style={{ borderTop: "1px solid var(--c-line)" }}>
        <Button type="submit" disabled={isPending} size="sm" className="min-h-11">
          {isPending ? "Saving…" : "Save profile"}
        </Button>
      </div>
    </form>
  );
}
