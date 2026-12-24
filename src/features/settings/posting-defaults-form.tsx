"use client";

import { useEffect, useMemo, useTransition } from "react";
import { Controller, useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";

import { useToast } from "@/components/providers/toast-provider";
import type { PostingDefaults } from "@/lib/settings/data";
import { DEFAULT_TIMEZONE } from "@/lib/constants";
import {
  PostingDefaultsFormValues,
  postingDefaultsFormSchema,
} from "@/features/settings/schema";
import { updatePostingDefaults } from "@/app/(app)/settings/actions";
import { Button } from "@/components/ui/button";

interface PostingDefaultsFormProps {
  data: PostingDefaults;
}

const TIMEZONE_OPTIONS = [DEFAULT_TIMEZONE];

/* Shared style objects for design tokens */
const fieldsetStyle: React.CSSProperties = {
  backgroundColor: "var(--c-card)",
  border: "1px solid var(--c-line)",
  borderRadius: "var(--r-2xl)",
  boxShadow: "var(--sh-sm)",
};

const inputStyle: React.CSSProperties = {
  backgroundColor: "var(--c-paper)",
  border: "1px solid var(--c-line)",
  borderRadius: "var(--r-xl)",
  color: "var(--c-ink-2)",
};

const checkboxCardStyle: React.CSSProperties = {
  backgroundColor: "var(--c-paper)",
  border: "1px solid var(--c-line)",
  borderRadius: "var(--r-xl)",
};

function getPostingDefaultsFormDefaultValues(data: PostingDefaults): PostingDefaultsFormValues {
  return {
    timezone: data.timezone,
    facebookLocationId: data.facebookLocationId,
    instagramLocationId: data.instagramLocationId,
    defaultPostingTime: data.defaultPostingTime,
    venueLocation: data.venueLocation ?? "",
    defaultEventVenue: data.defaultEventVenue ?? "",
    venueLatitude: data.venueLatitude?.toString() ?? "",
    venueLongitude: data.venueLongitude?.toString() ?? "",
    notifications: { ...data.notifications },
    bannerDefaults: { ...data.bannerDefaults },
  };
}

export function PostingDefaultsForm({ data }: PostingDefaultsFormProps) {
  const toast = useToast();
  const [isPending, startTransition] = useTransition();
  const defaultValues = useMemo(() => getPostingDefaultsFormDefaultValues(data), [data]);

  const form = useForm<PostingDefaultsFormValues>({
    resolver: zodResolver(postingDefaultsFormSchema),
    defaultValues,
  });
  const { reset } = form;

  useEffect(() => {
    reset(defaultValues);
  }, [defaultValues, reset]);

  const onSubmit = form.handleSubmit((values) => {
    startTransition(async () => {
      try {
        const result = await updatePostingDefaults(values);
        if (result.error !== undefined) {
          toast.error("Could not save posting defaults", { description: result.error });
          return;
        }
        reset(values);
        toast.success("Posting defaults saved");
      } catch {
        // A thrown server action reaches the browser as technical text: never show it.
        toast.error("Could not save posting defaults", {
          description: "Please try again.",
        });
      }
    });
  }, () => {
    toast.error("Posting defaults not saved", {
      description: "Check the highlighted fields and try again.",
    });
  });

  return (
    <form className="space-y-8" onSubmit={onSubmit} id="posting-defaults">
      <fieldset className="p-6" style={fieldsetStyle}>
        <legend className="text-lg font-semibold" style={{ color: "var(--c-ink)" }}>
          Scheduling & timezone
        </legend>
        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <label htmlFor="defaults-timezone" className="text-sm font-medium" style={{ color: "var(--c-ink-2)" }}>Timezone</label>
            <input type="hidden" {...form.register("timezone")} />
            <select
              id="defaults-timezone"
              className="mt-2 w-full p-3 text-sm focus:outline-none disabled:cursor-not-allowed disabled:opacity-70"
              style={inputStyle}
              value={defaultValues.timezone}
              onChange={() => undefined}
              disabled
            >
              {TIMEZONE_OPTIONS.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
            </select>
            <p className="mt-1 text-xs" style={{ color: "var(--c-ink-3)" }}>
              Fixed to London time (Europe/London) for consistent scheduling.
            </p>
          </div>
          <div>
            <label htmlFor="defaults-venue-location" className="text-sm font-medium" style={{ color: "var(--c-ink-2)" }}>Venue location</label>
            <input
              id="defaults-venue-location"
              type="text"
              placeholder="123 High Street, Leatherhead"
              className="mt-2 w-full p-3 text-sm focus:outline-none"
              style={inputStyle}
              {...form.register("venueLocation")}
            />
            <p className="mt-1 text-xs" style={{ color: "var(--c-ink-3)" }}>
              Used in generated copy. Enter the venue name, address, or town.
            </p>
            {form.formState.errors.venueLocation?.message ? (
              <p className="mt-1 text-xs" style={{ color: "var(--c-claret)" }}>
                {form.formState.errors.venueLocation.message}
              </p>
            ) : null}
          </div>
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <label htmlFor="default-event-venue" className="text-sm font-medium" style={{ color: "var(--c-ink-2)" }}>
              Default event venue
            </label>
            <input
              id="default-event-venue"
              type="text"
              maxLength={200}
              placeholder="Venue name, town"
              className="mt-2 w-full p-3 text-sm focus:outline-none"
              style={inputStyle}
              {...form.register("defaultEventVenue")}
            />
            <p className="mt-1 text-xs" style={{ color: "var(--c-ink-3)" }}>
              Filled in as the venue on new event posts. Leave blank to type it each time.
            </p>
            {form.formState.errors.defaultEventVenue?.message ? (
              <p className="mt-1 text-xs" style={{ color: "var(--c-claret)" }}>
                {form.formState.errors.defaultEventVenue.message}
              </p>
            ) : null}
          </div>
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <label htmlFor="defaults-meta-ads-latitude" className="text-sm font-medium" style={{ color: "var(--c-ink-2)" }}>Meta Ads latitude</label>
            <input
              id="defaults-meta-ads-latitude"
              type="text"
              inputMode="decimal"
              placeholder="51.4625"
              className="mt-2 w-full p-3 text-sm focus:outline-none"
              style={inputStyle}
              {...form.register("venueLatitude")}
            />
            <p className="mt-1 text-xs" style={{ color: "var(--c-ink-3)" }}>
              Used with longitude as the exact centre point for paid ads radius targeting.
            </p>
            {form.formState.errors.venueLatitude?.message ? (
              <p className="mt-1 text-xs" style={{ color: "var(--c-claret)" }}>
                {form.formState.errors.venueLatitude.message}
              </p>
            ) : null}
          </div>
          <div>
            <label htmlFor="defaults-meta-ads-longitude" className="text-sm font-medium" style={{ color: "var(--c-ink-2)" }}>Meta Ads longitude</label>
            <input
              id="defaults-meta-ads-longitude"
              type="text"
              inputMode="decimal"
              placeholder="-0.5021"
              className="mt-2 w-full p-3 text-sm focus:outline-none"
              style={inputStyle}
              {...form.register("venueLongitude")}
            />
            <p className="mt-1 text-xs" style={{ color: "var(--c-ink-3)" }}>
              Coordinates avoid Meta city lookup failures for full addresses and postcodes.
            </p>
            {form.formState.errors.venueLongitude?.message ? (
              <p className="mt-1 text-xs" style={{ color: "var(--c-claret)" }}>
                {form.formState.errors.venueLongitude.message}
              </p>
            ) : null}
          </div>
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <label htmlFor="defaults-facebook-page-id" className="text-sm font-medium" style={{ color: "var(--c-ink-2)" }}>Facebook Page ID</label>
            <input
              id="defaults-facebook-page-id"
              type="text"
              placeholder="1234567890"
              className="mt-2 w-full p-3 text-sm focus:outline-none"
              style={inputStyle}
              {...form.register("facebookLocationId")}
            />
          </div>
        </div>
        <div className="grid gap-4 md:grid-cols-2">
          <div>
            <label htmlFor="defaults-instagram-business-id" className="text-sm font-medium" style={{ color: "var(--c-ink-2)" }}>Instagram Business ID</label>
            <input
              id="defaults-instagram-business-id"
              type="text"
              placeholder="1784..."
              className="mt-2 w-full p-3 text-sm focus:outline-none"
              style={inputStyle}
              {...form.register("instagramLocationId")}
            />
          </div>
        </div>
      </fieldset>

      <fieldset className="p-6" style={fieldsetStyle}>
        <legend className="text-lg font-semibold" style={{ color: "var(--c-ink)" }}>
          Notifications
        </legend>
        <div className="space-y-3">
          <Controller
            control={form.control}
            name="notifications.emailFailures"
            render={({ field }) => (
              <label className="flex items-start gap-3 p-4" style={checkboxCardStyle}>
                <input
                  type="checkbox"
                  className="mt-1 h-4 w-4"
                  checked={field.value}
                  onChange={(event) => field.onChange(event.target.checked)}
                />
                <span>
                  <span className="block text-sm font-medium" style={{ color: "var(--c-ink-2)" }}>
                    Publishing failures
                  </span>
                  <span className="text-xs" style={{ color: "var(--c-ink-3)" }}>
                    Email me if a post fails after retries.
                  </span>
                </span>
              </label>
            )}
          />
          <Controller
            control={form.control}
            name="notifications.emailTokenExpiring"
            render={({ field }) => (
              <label className="flex items-start gap-3 p-4" style={checkboxCardStyle}>
                <input
                  type="checkbox"
                  className="mt-1 h-4 w-4"
                  checked={field.value}
                  onChange={(event) => field.onChange(event.target.checked)}
                />
                <span>
                  <span className="block text-sm font-medium" style={{ color: "var(--c-ink-2)" }}>
                    Token expiry warnings
                  </span>
                  <span className="text-xs" style={{ color: "var(--c-ink-3)" }}>
                    Give me a heads-up five days before access expires.
                  </span>
                </span>
              </label>
            )}
          />
        </div>
      </fieldset>
      <fieldset className="p-6" style={fieldsetStyle}>
        <legend className="text-lg font-semibold" style={{ color: "var(--c-ink)" }}>
          Banner defaults
        </legend>
        <p className="mb-4 text-sm" style={{ color: "var(--c-ink-3)" }}>
          The banner is the strip over an event post&apos;s picture that says when it is.
          Text typed on a single post still shows.
        </p>
        <div className="grid gap-4">
          <Controller
            control={form.control}
            name="bannerDefaults.bannersEnabled"
            render={({ field }) => (
              <label className="flex items-start gap-3 p-4" style={checkboxCardStyle}>
                <input
                  type="checkbox"
                  className="mt-1 h-4 w-4"
                  checked={field.value}
                  onChange={(event) => field.onChange(event.target.checked)}
                />
                <span>
                  <span className="block text-sm font-medium" style={{ color: "var(--c-ink-2)" }}>
                    Banners on by default
                  </span>
                  <span className="text-xs" style={{ color: "var(--c-ink-3)" }}>
                    Event posts scheduled from now get the date banner.
                  </span>
                </span>
              </label>
            )}
          />
        </div>
      </fieldset>
      <div className="flex justify-end">
        <Button type="submit" disabled={isPending} size="sm">
          {isPending ? "Saving…" : "Save posting defaults"}
        </Button>
      </div>
    </form>
  );
}
