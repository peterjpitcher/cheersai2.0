"use client";

import { useEffect, useMemo, useTransition } from "react";
import { useForm, Controller } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";

import { useToast } from "@/components/providers/toast-provider";
import type { BrandProfile } from "@/lib/settings/data";
import {
  BrandProfileFormValues,
  brandProfileFormSchema,
} from "@/features/settings/schema";
import { updateBrandProfile } from "@/app/(app)/settings/actions";
import { Button } from "@/components/ui/button";

interface BrandVoiceFormProps {
  data: BrandProfile;
}

const RANGE_STOPS = [0, 0.25, 0.5, 0.75, 1];

/* Shared input style using design tokens */
const textareaStyle: React.CSSProperties = {
  backgroundColor: "var(--c-paper)",
  border: "1px solid var(--c-line)",
  borderRadius: "var(--r-xl)",
  color: "var(--c-ink-2)",
};

const fieldsetStyle: React.CSSProperties = {
  backgroundColor: "var(--c-card)",
  border: "1px solid var(--c-line)",
  borderRadius: "var(--r-2xl)",
  boxShadow: "var(--sh-sm)",
};

function getBrandProfileDefaultValues(data: BrandProfile): BrandProfileFormValues {
  return {
    toneFormal: data.toneFormal,
    tonePlayful: data.tonePlayful,
    keyPhrases: [...data.keyPhrases],
    bannedTopics: [...data.bannedTopics],
    bannedPhrases: [...data.bannedPhrases],
    defaultHashtags: [...data.defaultHashtags],
    defaultEmojis: [...data.defaultEmojis],
    instagramSignature: data.instagramSignature,
    facebookSignature: data.facebookSignature,
    businessType: data.businessType ?? "",
    businessDescription: data.businessDescription ?? "",
  };
}

export function BrandVoiceForm({ data }: BrandVoiceFormProps) {
  const toast = useToast();
  const [isPending, startTransition] = useTransition();
  const defaultValues = useMemo(() => getBrandProfileDefaultValues(data), [data]);

  const form = useForm<BrandProfileFormValues>({
    resolver: zodResolver(brandProfileFormSchema),
    defaultValues,
  });
  const { reset } = form;

  useEffect(() => {
    reset(defaultValues);
  }, [defaultValues, reset]);

  const onSubmit = form.handleSubmit((values) => {
    startTransition(async () => {
      try {
        const result = await updateBrandProfile(values);
        if (result.error !== undefined) {
          toast.error("Could not save brand voice", { description: result.error });
          return;
        }
        reset(values);
        toast.success("Brand voice saved");
      } catch {
        // A thrown server action reaches the browser as technical text: never show it.
        toast.error("Could not save brand voice", {
          description: "Please try again.",
        });
      }
    });
  }, () => {
    toast.error("Brand voice not saved", {
      description: "Check the highlighted fields and try again.",
    });
  });

  return (
    <form className="space-y-8" onSubmit={onSubmit} id="brand-voice">
      <fieldset className="grid gap-4 p-6" style={fieldsetStyle}>
        <legend className="text-lg font-semibold" style={{ color: "var(--c-ink)" }}>Your business</legend>
        <div>
          <label htmlFor="business-type" className="text-sm font-medium" style={{ color: "var(--c-ink-2)" }}>
            Business type
          </label>
          <p className="text-xs" style={{ color: "var(--c-ink-3)" }}>
            Leave blank if this brand is a pub. Otherwise say what the business is, for example
            &ldquo;caf&eacute;&rdquo; or &ldquo;websites and applications company&rdquo;. The AI writes posts for this type of business.
          </p>
          <input
            id="business-type"
            type="text"
            maxLength={60}
            className="mt-2 w-full p-3 text-sm focus:outline-none"
            style={{
              ...textareaStyle,
              outlineColor: "var(--c-orange)",
            }}
            {...form.register("businessType")}
          />
          {form.formState.errors.businessType?.message ? (
            <p className="mt-1 text-xs" style={{ color: "var(--c-claret)" }}>
              {form.formState.errors.businessType.message}
            </p>
          ) : null}
        </div>
        <div>
          <label htmlFor="business-description" className="text-sm font-medium" style={{ color: "var(--c-ink-2)" }}>
            About the business
          </label>
          <p className="text-xs" style={{ color: "var(--c-ink-3)" }}>
            One or two factual sentences the AI can use as background. Up to 400 characters.
          </p>
          <textarea
            id="business-description"
            maxLength={400}
            className="mt-2 min-h-[80px] w-full p-3 text-sm focus:outline-none"
            style={{
              ...textareaStyle,
              outlineColor: "var(--c-orange)",
            }}
            {...form.register("businessDescription")}
          />
          {form.formState.errors.businessDescription?.message ? (
            <p className="mt-1 text-xs" style={{ color: "var(--c-claret)" }}>
              {form.formState.errors.businessDescription.message}
            </p>
          ) : null}
        </div>
      </fieldset>

      <fieldset className="grid gap-6 p-6" style={fieldsetStyle}>
        <legend className="text-lg font-semibold" style={{ color: "var(--c-ink)" }}>Tone sliders</legend>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label htmlFor="voice-formal-casual" className="block text-sm font-medium" style={{ color: "var(--c-ink-2)" }}>
              Formal ↔ Casual
            </label>
            <div className="mt-3 flex items-center gap-3">
              <span className="text-xs" style={{ color: "var(--c-ink-3)" }}>Formal</span>
              <input
              id="voice-formal-casual"
                type="range"
                min={0}
                max={1}
                step={0.1}
                className="h-1 w-full cursor-pointer appearance-none rounded-full"
                style={{ backgroundColor: "var(--c-paper-2)" }}
                {...form.register("toneFormal", {
                  valueAsNumber: true,
                })}
              />
              <span className="text-xs" style={{ color: "var(--c-ink-3)" }}>Casual</span>
            </div>
            <div className="mt-2 flex justify-between text-[11px]" style={{ color: "var(--c-ink-4)" }}>
              {RANGE_STOPS.map((stop) => (
                <span key={stop}>{stop}</span>
              ))}
            </div>
          </div>
          <div>
            <label htmlFor="voice-serious-playful" className="block text-sm font-medium" style={{ color: "var(--c-ink-2)" }}>
              Serious ↔ Playful
            </label>
            <div className="mt-3 flex items-center gap-3">
              <span className="text-xs" style={{ color: "var(--c-ink-3)" }}>Serious</span>
              <input
              id="voice-serious-playful"
                type="range"
                min={0}
                max={1}
                step={0.1}
                className="h-1 w-full cursor-pointer appearance-none rounded-full"
                style={{ backgroundColor: "var(--c-paper-2)" }}
                {...form.register("tonePlayful", {
                  valueAsNumber: true,
                })}
              />
              <span className="text-xs" style={{ color: "var(--c-ink-3)" }}>Playful</span>
            </div>
            <div className="mt-2 flex justify-between text-[11px]" style={{ color: "var(--c-ink-4)" }}>
              {RANGE_STOPS.map((stop) => (
                <span key={stop}>{stop}</span>
              ))}
            </div>
          </div>
        </div>
      </fieldset>

      <fieldset className="grid gap-6 p-6" style={fieldsetStyle}>
        <legend className="text-lg font-semibold" style={{ color: "var(--c-ink)" }}>Language controls</legend>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label htmlFor="voice-key-phrases" className="text-sm font-medium" style={{ color: "var(--c-ink-2)" }}>Key phrases</label>
            <p className="text-xs" style={{ color: "var(--c-ink-3)" }}>
              Comma separated – we&apos;ll weave these into AI prompts.
            </p>
            <Controller
              control={form.control}
              name="keyPhrases"
              render={({ field }) => (
                <textarea
              id="voice-key-phrases"
                  className="mt-2 min-h-[80px] w-full p-3 text-sm focus:outline-none"
                  style={{
                    ...textareaStyle,
                    outlineColor: "var(--c-orange)",
                  }}
                  value={field.value.join(", ")}
                  onChange={(event) =>
                    field.onChange(
                      event.target.value
                        .split(",")
                        .map((item) => item.trim())
                        .filter(Boolean),
                    )
                  }
                />
              )}
            />
            {form.formState.errors.keyPhrases?.message ? (
              <p className="mt-1 text-xs" style={{ color: "var(--c-claret)" }}>
                {form.formState.errors.keyPhrases.message}
              </p>
            ) : null}
          </div>
          <div>
            <label htmlFor="voice-topics-to-avoid" className="text-sm font-medium" style={{ color: "var(--c-ink-2)" }}>Topics to avoid</label>
            <p className="text-xs" style={{ color: "var(--c-ink-3)" }}>Comma separated list.</p>
            <Controller
              control={form.control}
              name="bannedTopics"
              render={({ field }) => (
                <textarea
              id="voice-topics-to-avoid"
                  className="mt-2 min-h-[80px] w-full p-3 text-sm focus:outline-none"
                  style={{
                    ...textareaStyle,
                    outlineColor: "var(--c-orange)",
                  }}
                  value={field.value.join(", ")}
                  onChange={(event) =>
                    field.onChange(
                      event.target.value
                        .split(",")
                        .map((item) => item.trim())
                        .filter(Boolean),
                    )
                  }
                />
              )}
            />
            {form.formState.errors.bannedTopics?.message ? (
              <p className="mt-1 text-xs" style={{ color: "var(--c-claret)" }}>
                {form.formState.errors.bannedTopics.message}
              </p>
            ) : null}
          </div>
        </div>
        <div>
          <label htmlFor="voice-banned-phrases" className="text-sm font-medium" style={{ color: "var(--c-ink-2)" }}>Banned phrases</label>
          <p className="text-xs" style={{ color: "var(--c-ink-3)" }}>
            Comma separated. These are removed from AI output on top of our built-in list (e.g. &ldquo;unforgettable experience&rdquo;, &ldquo;epic night&rdquo;).
          </p>
          <Controller
            control={form.control}
            name="bannedPhrases"
            render={({ field }) => (
              <textarea
              id="voice-banned-phrases"
                className="mt-2 min-h-[80px] w-full p-3 text-sm focus:outline-none"
                style={{
                  ...textareaStyle,
                  outlineColor: "var(--c-orange)",
                }}
                placeholder="e.g. top-notch, mouth-watering, second to none"
                value={field.value.join(", ")}
                onChange={(event) =>
                  field.onChange(
                    event.target.value
                      .split(",")
                      .map((item) => item.trim())
                      .filter(Boolean),
                  )
                }
              />
            )}
          />
          {form.formState.errors.bannedPhrases?.message ? (
            <p className="mt-1 text-xs" style={{ color: "var(--c-claret)" }}>
              {form.formState.errors.bannedPhrases.message}
            </p>
          ) : null}
        </div>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label htmlFor="voice-default-hashtags" className="text-sm font-medium" style={{ color: "var(--c-ink-2)" }}>Default hashtags</label>
            <Controller
              control={form.control}
              name="defaultHashtags"
              render={({ field }) => (
                <textarea
              id="voice-default-hashtags"
                  className="mt-2 min-h-[80px] w-full p-3 text-sm focus:outline-none"
                  style={{
                    ...textareaStyle,
                    outlineColor: "var(--c-orange)",
                  }}
                  value={field.value.join("\n")}
                  onChange={(event) =>
                    field.onChange(
                      event.target.value
                        .split(/\r?\n/)
                        .map((item) => item.trim())
                        .filter(Boolean),
                    )
                  }
                />
              )}
            />
            {form.formState.errors.defaultHashtags?.message ? (
              <p className="mt-1 text-xs" style={{ color: "var(--c-claret)" }}>
                {form.formState.errors.defaultHashtags.message}
              </p>
            ) : null}
          </div>
          <div>
            <label htmlFor="voice-default-emojis" className="text-sm font-medium" style={{ color: "var(--c-ink-2)" }}>Default emojis</label>
            <Controller
              control={form.control}
              name="defaultEmojis"
              render={({ field }) => (
                <textarea
              id="voice-default-emojis"
                  className="mt-2 min-h-[80px] w-full p-3 text-sm focus:outline-none"
                  style={{
                    ...textareaStyle,
                    outlineColor: "var(--c-orange)",
                  }}
                  value={field.value.join(" ")}
                  onChange={(event) =>
                    field.onChange(
                      event.target.value
                        .split(/\s+/)
                        .map((item) => item.trim())
                        .filter(Boolean),
                    )
                  }
                />
              )}
            />
            {form.formState.errors.defaultEmojis?.message ? (
              <p className="mt-1 text-xs" style={{ color: "var(--c-claret)" }}>
                {form.formState.errors.defaultEmojis.message}
              </p>
            ) : null}
          </div>
        </div>
      </fieldset>

      <fieldset className="grid gap-4 p-6" style={fieldsetStyle}>
        <legend className="text-lg font-semibold" style={{ color: "var(--c-ink)" }}>
          Platform signatures
        </legend>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label htmlFor="voice-instagram-signature" className="text-sm font-medium" style={{ color: "var(--c-ink-2)" }}>
              Instagram signature
            </label>
            <textarea
              id="voice-instagram-signature"
              className="mt-2 min-h-[80px] w-full p-3 text-sm focus:outline-none"
              style={{
                ...textareaStyle,
                outlineColor: "var(--c-orange)",
              }}
              {...form.register("instagramSignature")}
            />
          </div>
          <div>
            <label htmlFor="voice-facebook-signature" className="text-sm font-medium" style={{ color: "var(--c-ink-2)" }}>
              Facebook signature
            </label>
            <textarea
              id="voice-facebook-signature"
              className="mt-2 min-h-[80px] w-full p-3 text-sm focus:outline-none"
              style={{
                ...textareaStyle,
                outlineColor: "var(--c-orange)",
              }}
              {...form.register("facebookSignature")}
            />
          </div>
        </div>
      </fieldset>
      <div className="flex justify-end">
        <Button type="submit" disabled={isPending} size="sm">
          {isPending ? "Saving…" : "Save brand voice"}
        </Button>
      </div>
    </form>
  );
}
