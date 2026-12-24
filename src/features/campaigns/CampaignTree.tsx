'use client';

import { useState } from 'react';
import { ChevronDown, ChevronRight } from 'lucide-react';
import { DateTime } from 'luxon';

import { DEFAULT_TIMEZONE } from '@/lib/constants';

import type {
  AiCampaignPayload,
  CtaType,
  FoodDecisionStage,
  FoodServiceKey,
} from '@/types/campaigns';
import type { MediaAssetSummary } from '@/lib/library/data';
import { AdPreview } from './AdPreview';

interface CampaignTreeProps {
  payload: AiCampaignPayload;
  onChange: (updated: AiCampaignPayload) => void;
  mediaLibrary: MediaAssetSummary[];
}

/**
 * Food-booking ad sets carry service metadata + an intra-day start alongside the standard
 * payload fields (persisted snake_case). The base payload type does not declare them, so we
 * read them defensively per ad set; non-food ad sets simply omit them and render unchanged.
 */
interface FoodAdSetMeta {
  service_key?: FoodServiceKey | null;
  decision_stage?: FoodDecisionStage | null;
  ads_start_time?: string | null;
  ads_stop_time?: string | null;
}

const FOOD_SERVICE_LABELS: Record<FoodServiceKey, string> = {
  weekday_dinner: 'Weekday dinner',
  saturday_food: 'Saturday food',
  sunday_roast: 'Sunday roast',
};

const FOOD_DECISION_STAGE_LABELS: Record<FoodDecisionStage, string> = {
  planning: 'Planning',
  lunch_decision: 'Lunch decision',
  afternoon_commit: 'Afternoon commit',
  tomorrow: 'Tomorrow',
  morning_commit: 'Morning commit',
  last_tables: 'Last tables',
  last_minute: 'Last minute',
};

function readFoodMeta(adSet: AiCampaignPayload['ad_sets'][number]): FoodAdSetMeta {
  return adSet as AiCampaignPayload['ad_sets'][number] & FoodAdSetMeta;
}

type SelectedNode =
  | { type: 'campaign' }
  | { type: 'adset'; adsetIndex: number }
  | { type: 'ad'; adsetIndex: number; adIndex: number };

// Phase dates are read on the London calendar with an explicit locale, so the server and the
// browser print the same day and month. A bare Date with getDate() used the runtime's zone,
// which shifts a day west of UTC and makes the server HTML disagree with the browser.
function toPhaseDate(value: string): DateTime {
  return DateTime.fromISO(value, { zone: DEFAULT_TIMEZONE }).setLocale('en-GB');
}

function formatPhaseRange(start: string, end: string | null): string {
  const startDate = toPhaseDate(start);
  const startDay = startDate.day;
  const startMonth = startDate.toFormat('LLL');
  if (!end) return `${startDay} ${startMonth}+`;
  const endDate = toPhaseDate(end);
  const endDay = endDate.day;
  const endMonth = endDate.toFormat('LLL');
  if (startMonth === endMonth) return `${startDay}–${endDay} ${startMonth}`;
  return `${startDay} ${startMonth}–${endDay} ${endMonth}`;
}

export function CampaignTree({ payload, onChange, mediaLibrary }: CampaignTreeProps) {
  const [selected, setSelected] = useState<SelectedNode>({ type: 'campaign' });
  const [expandedAdsets, setExpandedAdsets] = useState<Set<number>>(
    new Set(payload.ad_sets.map((_, i) => i)),
  );
  const [pickerOpen, setPickerOpen] = useState(false);
  const [adsetPickerOpen, setAdsetPickerOpen] = useState(false);
  const [briefOpen, setBriefOpen] = useState<Record<string, boolean>>({});

  function toggleAdset(index: number) {
    setExpandedAdsets((prev) => {
      const next = new Set(prev);
      if (next.has(index)) {
        next.delete(index);
      } else {
        next.add(index);
      }
      return next;
    });
  }

  // Helper: returns the effective image for a given ad — variation override first, then adset-level
  function getEffectiveImage(adsetIdx: number, adIdx: number): string | undefined {
    const adset = payload.ad_sets[adsetIdx];
    const ad = adset?.ads[adIdx];
    if (!adset || !ad) return undefined;
    return ad.image_url ?? adset.adset_image_url ?? undefined;
  }

  // ----- Centre panel content -----
  function renderCentrePanel() {
    if (selected.type === 'campaign') {
      return (
        <div className="space-y-4">
          <div>
            <label className="block text-xs font-semibold mb-1" style={{ color: 'var(--c-ink-3)' }} htmlFor="campaign-name">
              Campaign name
            </label>
            <input
              id="campaign-name"
              type="text"
              value={payload.campaign_name}
              onChange={(e) => onChange({ ...payload, campaign_name: e.target.value })}
              className="min-h-11 w-full px-3 py-2 text-base transition-all lg:text-sm"
              style={{
                borderRadius: 'var(--r-md)',
                border: '1px solid var(--c-line)',
                backgroundColor: 'transparent',
                color: 'var(--c-ink)',
                outline: 'none',
              }}
              onFocus={(e) => { e.currentTarget.style.boxShadow = '0 0 0 2px var(--c-orange)'; }}
              onBlur={(e) => { e.currentTarget.style.boxShadow = 'none'; }}
            />
          </div>
          <div>
            <p className="text-xs font-semibold mb-1" style={{ color: 'var(--c-ink-3)' }}>Objective</p>
            <p className="text-sm" style={{ color: 'var(--c-ink)' }}>{payload.objective}</p>
          </div>
          <div>
            <p className="text-xs font-semibold mb-1" style={{ color: 'var(--c-ink-3)' }}>Special ad category</p>
            <p className="text-sm" style={{ color: 'var(--c-ink)' }}>{payload.special_ad_category}</p>
          </div>
        </div>
      );
    }

    if (selected.type === 'adset') {
      const adset = payload.ad_sets[selected.adsetIndex];
      if (!adset) return null;
      return (
        <div className="space-y-4">
          <div>
            <label
              className="block text-xs font-semibold mb-1"
              style={{ color: 'var(--c-ink-3)' }}
              htmlFor="adset-name"
            >
              Ad set name
            </label>
            <input
              id="adset-name"
              type="text"
              value={adset.name}
              onChange={(e) => {
                const adSets = payload.ad_sets.map((as, i) =>
                  i === selected.adsetIndex ? { ...as, name: e.target.value } : as,
                );
                onChange({ ...payload, ad_sets: adSets });
              }}
              className="min-h-11 w-full px-3 py-2 text-base transition-all lg:text-sm"
              style={{
                borderRadius: 'var(--r-md)',
                border: '1px solid var(--c-line)',
                backgroundColor: 'transparent',
                color: 'var(--c-ink)',
                outline: 'none',
              }}
              onFocus={(e) => { e.currentTarget.style.boxShadow = '0 0 0 2px var(--c-orange)'; }}
              onBlur={(e) => { e.currentTarget.style.boxShadow = 'none'; }}
            />
          </div>
          <div>
            <p className="text-xs font-semibold mb-1" style={{ color: 'var(--c-ink-3)' }}>Audience description</p>
            <p className="text-sm" style={{ color: 'var(--c-ink)' }}>{adset.audience_description}</p>
          </div>
          <div>
            <p className="text-xs font-semibold mb-1" style={{ color: 'var(--c-ink-3)' }}>Optimisation goal</p>
            <p className="text-sm" style={{ color: 'var(--c-ink)' }}>{adset.optimisation_goal}</p>
          </div>
          <div>
            <p className="text-xs font-semibold mb-1" style={{ color: 'var(--c-ink-3)' }}>Bid strategy</p>
            <p className="text-sm" style={{ color: 'var(--c-ink)' }}>{adset.bid_strategy}</p>
          </div>
          {(() => {
            const food = readFoodMeta(adset);
            if (!food.service_key) return null;
            return (
              <>
                <div>
                  <p className="text-xs font-semibold mb-1" style={{ color: 'var(--c-ink-3)' }}>Service</p>
                  <p className="text-sm" style={{ color: 'var(--c-ink)' }}>
                    {FOOD_SERVICE_LABELS[food.service_key]}
                  </p>
                </div>
                {food.decision_stage && (
                  <div>
                    <p className="text-xs font-semibold mb-1" style={{ color: 'var(--c-ink-3)' }}>Decision stage</p>
                    <p className="text-sm" style={{ color: 'var(--c-ink)' }}>
                      {FOOD_DECISION_STAGE_LABELS[food.decision_stage]}
                    </p>
                  </div>
                )}
                {food.ads_start_time && food.ads_stop_time && (
                  <div>
                    <p className="text-xs font-semibold mb-1" style={{ color: 'var(--c-ink-3)' }}>Ad window (local)</p>
                    <p className="text-sm" style={{ color: 'var(--c-ink)' }}>
                      {food.ads_start_time}–{food.ads_stop_time}
                    </p>
                  </div>
                )}
              </>
            );
          })()}
          {adset.phase_start && (
            <div>
              <p className="text-xs font-semibold mb-1" style={{ color: 'var(--c-ink-3)' }}>Phase window</p>
              <p className="text-sm" style={{ color: 'var(--c-ink)' }}>
                {adset.phase_start}
                {adset.phase_end ? ` → ${adset.phase_end}` : ' (open-ended)'}
              </p>
            </div>
          )}
          {adset.phase_label && (
            <div>
              <p className="text-xs font-semibold mb-1" style={{ color: 'var(--c-ink-3)' }}>Phase theme</p>
              <p className="text-sm" style={{ color: 'var(--c-ink)' }}>{adset.phase_label}</p>
            </div>
          )}

          {/* Ad set shared image */}
          <div>
            <p className="text-xs font-semibold mb-1" style={{ color: 'var(--c-ink-3)' }}>
              Ad Set Image{' '}
              <span className="font-normal italic">— applies to all variations</span>
            </p>

            {adset.adset_image_url && (
              <div className="mb-2 relative w-20 h-20 rounded overflow-hidden" style={{ border: '1px solid var(--c-line)' }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={adset.adset_image_url}
                  alt="Ad set image"
                  className="w-full h-full object-contain"
                />
              </div>
            )}

            <button
              type="button"
              onClick={() => setAdsetPickerOpen((v) => !v)}
              className="inline-flex min-h-11 items-center justify-center px-4 py-2 text-sm font-medium transition-colors"
              style={{
                borderRadius: 'var(--r-md)',
                border: '1px solid var(--c-line)',
                backgroundColor: 'var(--c-card)',
                color: 'var(--c-ink)',
              }}
            >
              {adset.adset_image_url ? 'Change ad set image' : 'Set image for all variations'}
            </button>

            {adsetPickerOpen && (
              <div className="mt-2 p-3 space-y-2" style={{ borderRadius: 'var(--r-md)', border: '1px solid var(--c-line)', backgroundColor: 'var(--c-card)' }}>
                <p className="text-xs font-medium" style={{ color: 'var(--c-ink-3)' }}>
                  Select an image — applies to all variations in this ad set:
                </p>
                {mediaLibrary.length === 0 ? (
                  <p className="text-xs" style={{ color: 'var(--c-ink-3)' }}>No images in your library yet.</p>
                ) : (
                  <div className="grid grid-cols-3 gap-2">
                    {(() => {
                      const adsetIdx = selected.adsetIndex;
                      return mediaLibrary
                        .filter((asset) => asset.mediaType === 'image' && asset.aspectClass === 'square')
                        .map((asset) => (
                          <button
                            key={asset.id}
                            type="button"
                            onClick={() => {
                              const adSets = payload.ad_sets.map((as, i) => {
                                if (i !== adsetIdx) return as;
                                return {
                                  ...as,
                                  adset_media_asset_id: asset.id,
                                  adset_image_url: asset.previewUrl ?? undefined,
                                  ads: as.ads.map((ad) => ({
                                    ...ad,
                                    image_url: undefined,
                                    media_asset_id: undefined,
                                  })),
                                };
                              });
                              onChange({ ...payload, ad_sets: adSets });
                              setAdsetPickerOpen(false);
                            }}
                            className="relative aspect-square w-full rounded overflow-hidden transition-colors"
                            style={{
                              border: adset.adset_media_asset_id === asset.id
                                ? '2px solid var(--c-orange)'
                                : '2px solid transparent',
                            }}
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img
                              src={asset.previewUrl ?? ''}
                              alt={asset.fileName}
                              className="w-full h-full object-contain"
                            />
                          </button>
                        ));
                    })()}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      );
    }

    if (selected.type === 'ad') {
      const adset = payload.ad_sets[selected.adsetIndex];
      const ad = adset?.ads[selected.adIndex];
      if (!adset || !ad) return null;

      function updateAd(updates: Partial<typeof ad>) {
        const adSets = payload.ad_sets.map((as, ai) => {
          if (ai !== (selected as { adsetIndex: number }).adsetIndex) return as;
          const ads = as.ads.map((a, di) =>
            di === (selected as { adIndex: number }).adIndex ? { ...a, ...updates } : a,
          );
          return { ...as, ads };
        });
        onChange({ ...payload, ad_sets: adSets });
      }

      return (
        <div className="space-y-4">
          <div>
            <label className="block text-xs font-semibold mb-1" style={{ color: 'var(--c-ink-3)' }} htmlFor="ad-headline">
              Headline{' '}
              <span className="font-normal" style={{ color: ad.headline.length > 40 ? 'var(--c-claret)' : 'var(--c-ink-3)' }}>
                ({ad.headline.length}/40)
              </span>
            </label>
            <input
              id="ad-headline"
              type="text"
              maxLength={40}
              value={ad.headline}
              onChange={(e) => updateAd({ headline: e.target.value })}
              className="min-h-11 w-full px-3 py-2 text-base transition-all lg:text-sm"
              style={{
                borderRadius: 'var(--r-md)',
                border: '1px solid var(--c-line)',
                backgroundColor: 'transparent',
                color: 'var(--c-ink)',
                outline: 'none',
              }}
              onFocus={(e) => { e.currentTarget.style.boxShadow = '0 0 0 2px var(--c-orange)'; }}
              onBlur={(e) => { e.currentTarget.style.boxShadow = 'none'; }}
            />
          </div>
          <div>
            <label className="block text-xs font-semibold mb-1" style={{ color: 'var(--c-ink-3)' }} htmlFor="ad-primary-text">
              Primary text{' '}
              <span className="font-normal" style={{
                color: ad.primary_text.length > 350
                  ? 'var(--c-claret)'
                  : ad.primary_text.length > 300
                    ? 'var(--c-orange)'
                    : 'var(--c-ink-3)',
              }}>
                ({ad.primary_text.length}/350)
              </span>
            </label>
            <textarea
              id="ad-primary-text"
              maxLength={350}
              value={ad.primary_text}
              onChange={(e) => updateAd({ primary_text: e.target.value })}
              rows={6}
              className="min-h-11 w-full px-3 py-2 text-base transition-all resize-none lg:text-sm"
              style={{
                borderRadius: 'var(--r-md)',
                border: '1px solid var(--c-line)',
                backgroundColor: 'transparent',
                color: 'var(--c-ink)',
                outline: 'none',
              }}
              onFocus={(e) => { e.currentTarget.style.boxShadow = '0 0 0 2px var(--c-orange)'; }}
              onBlur={(e) => { e.currentTarget.style.boxShadow = 'none'; }}
            />
          </div>
          <div>
            <label className="block text-xs font-semibold mb-1" style={{ color: 'var(--c-ink-3)' }} htmlFor="ad-description">
              Description{' '}
              <span className="font-normal" style={{ color: ad.description.length > 25 ? 'var(--c-claret)' : 'var(--c-ink-3)' }}>
                ({ad.description.length}/25)
              </span>
            </label>
            <input
              id="ad-description"
              type="text"
              maxLength={25}
              value={ad.description}
              onChange={(e) => updateAd({ description: e.target.value })}
              className="min-h-11 w-full px-3 py-2 text-base transition-all lg:text-sm"
              style={{
                borderRadius: 'var(--r-md)',
                border: '1px solid var(--c-line)',
                backgroundColor: 'transparent',
                color: 'var(--c-ink)',
                outline: 'none',
              }}
              onFocus={(e) => { e.currentTarget.style.boxShadow = '0 0 0 2px var(--c-orange)'; }}
              onBlur={(e) => { e.currentTarget.style.boxShadow = 'none'; }}
            />
          </div>
          <div>
            <button
              type="button"
              onClick={() => {
                const key = `${(selected as { adsetIndex: number }).adsetIndex}-${(selected as { adIndex: number }).adIndex}`;
                setBriefOpen((prev) => ({ ...prev, [key]: !prev[key] }));
              }}
              className="flex min-h-11 items-center gap-1 text-xs font-semibold transition-colors lg:min-h-0"
              style={{ color: 'var(--c-ink-3)' }}
            >
              <ChevronRight
                className={`h-3 w-3 transition-transform ${
                  briefOpen[`${(selected as { adsetIndex: number }).adsetIndex}-${(selected as { adIndex: number }).adIndex}`]
                    ? 'rotate-90'
                    : ''
                }`}
              />
              <span className="italic">AI creative intent</span>
            </button>
            {briefOpen[`${(selected as { adsetIndex: number }).adsetIndex}-${(selected as { adIndex: number }).adIndex}`] && (
              <div
                className="mt-1.5 space-y-1 px-3 py-2 text-xs"
                style={{
                  color: 'var(--c-ink-3)',
                  backgroundColor: 'var(--c-paper)',
                  borderRadius: 'var(--r-md)',
                }}
              >
                <p className="italic">{ad.creative_brief}</p>
                <p>
                  Format: <span className="font-medium">{ad.creative_format ?? 'not set'}</span>
                  {ad.utm_content_key ? (
                    <>
                      {' '}· UTM: <span className="font-mono">{ad.utm_content_key}</span>
                    </>
                  ) : null}
                </p>
              </div>
            )}
          </div>

          {/* Show effective image if one is set */}
          {getEffectiveImage(selected.adsetIndex, selected.adIndex) && (
            <div className="flex items-start gap-2">
              <div className="relative w-16 h-16 rounded overflow-hidden flex-shrink-0" style={{ border: '1px solid var(--c-line)' }}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={getEffectiveImage(selected.adsetIndex, selected.adIndex)}
                  alt="Selected creative"
                  className="w-full h-full object-contain"
                />
              </div>
              {!ad.image_url && (
                <span className="text-[10px] italic pt-1" style={{ color: 'var(--c-ink-3)' }}>
                  Inherited from ad set
                </span>
              )}
            </div>
          )}

          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => setPickerOpen((v) => !v)}
              className="inline-flex min-h-11 items-center justify-center px-4 py-2 text-sm font-medium transition-colors"
              style={{
                borderRadius: 'var(--r-md)',
                border: '1px solid var(--c-line)',
                backgroundColor: 'var(--c-card)',
                color: 'var(--c-ink)',
              }}
            >
              {ad.image_url ? 'Change creative' : 'Pick creative from library'}
            </button>

            {/* Apply to all — only show if this variation has its own image */}
            {ad.image_url && (() => {
              const adsetIdx = selected.adsetIndex;
              return (
                <button
                  type="button"
                  onClick={() => {
                    const adSets = payload.ad_sets.map((as, ai) => {
                      if (ai !== adsetIdx) return as;
                      return {
                        ...as,
                        adset_media_asset_id: ad.media_asset_id ?? undefined,
                        adset_image_url: ad.image_url ?? undefined,
                        ads: as.ads.map((a) => ({
                          ...a,
                          image_url: undefined,
                          media_asset_id: undefined,
                        })),
                      };
                    });
                    onChange({ ...payload, ad_sets: adSets });
                  }}
                  className="inline-flex items-center justify-center px-3 py-2 text-xs font-medium transition-colors"
                  style={{
                    borderRadius: 'var(--r-md)',
                    border: '1px solid var(--c-line)',
                    backgroundColor: 'var(--c-card)',
                    color: 'var(--c-ink-3)',
                  }}
                >
                  Apply to all in this ad set
                </button>
              );
            })()}
          </div>

          {pickerOpen && (
            <div className="p-3 space-y-2" style={{ borderRadius: 'var(--r-md)', border: '1px solid var(--c-line)', backgroundColor: 'var(--c-card)' }}>
              <p className="text-xs font-medium" style={{ color: 'var(--c-ink-3)' }}>Select an image from your library:</p>
              {mediaLibrary.length === 0 ? (
                <p className="text-xs" style={{ color: 'var(--c-ink-3)' }}>No images in your library yet.</p>
              ) : (
                <div className="grid grid-cols-3 gap-2">
                  {mediaLibrary
                    .filter((asset) => asset.mediaType === 'image' && asset.aspectClass === 'square')
                    .map((asset) => (
                      <button
                        key={asset.id}
                        type="button"
                        onClick={() => {
                          updateAd({ image_url: asset.previewUrl, media_asset_id: asset.id });
                          setPickerOpen(false);
                        }}
                        className="relative aspect-square w-full rounded overflow-hidden transition-colors"
                        style={{
                          border: ad.media_asset_id === asset.id
                            ? '2px solid var(--c-orange)'
                            : '2px solid transparent',
                        }}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img
                          src={asset.previewUrl ?? ''}
                          alt={asset.fileName}
                          className="w-full h-full object-contain"
                        />
                      </button>
                    ))}
                </div>
              )}
            </div>
          )}
        </div>
      );
    }

    return null;
  }

  // ----- Right panel (preview) -----
  function renderPreviewPanel() {
    if (selected.type !== 'ad') {
      return (
        <div className="flex h-full items-center justify-center p-6">
          <p className="text-sm text-center" style={{ color: 'var(--c-ink-3)' }}>Select an ad to preview</p>
        </div>
      );
    }

    const adset = payload.ad_sets[selected.adsetIndex];
    const ad = adset?.ads[selected.adIndex];
    if (!ad) return null;

    return (
      <div className="flex flex-col items-center gap-4 p-4">
        <p className="eyebrow">Preview</p>
        <AdPreview
          headline={ad.headline}
          primaryText={ad.primary_text}
          cta={ad.cta as CtaType}
          imageUrl={getEffectiveImage(selected.adsetIndex, selected.adIndex)}
        />
      </div>
    );
  }

  return (
    <div
      className="flex min-h-0 flex-col gap-0 lg:h-full lg:flex-row lg:overflow-hidden"
      style={{
        borderRadius: 'var(--r-xl)',
        border: '1px solid var(--c-line)',
      }}
    >
      {/* Left tree (200px) */}
      <div
        className="max-h-64 w-full flex-shrink-0 overflow-y-auto border-b lg:max-h-none lg:w-[200px] lg:border-b-0 lg:border-r"
        style={{ borderColor: 'var(--c-line)', backgroundColor: 'var(--c-paper)' }}
      >
        <div className="p-2 space-y-0.5">
          {/* Campaign node */}
          <button
            type="button"
            onClick={() => setSelected({ type: 'campaign' })}
            className="min-h-11 w-full px-2 py-1.5 text-left text-xs font-semibold transition-colors lg:min-h-0"
            style={{
              borderRadius: 'var(--r-md)',
              backgroundColor: selected.type === 'campaign' ? 'var(--c-orange)' : 'transparent',
              color: selected.type === 'campaign' ? 'white' : 'var(--c-ink)',
            }}
          >
            <span className="truncate block">{payload.campaign_name}</span>
          </button>

          {/* Ad set nodes */}
          {payload.ad_sets.map((adset, ai) => (
            <div key={ai}>
              <button
                type="button"
                onClick={() => {
                  setSelected({ type: 'adset', adsetIndex: ai });
                  toggleAdset(ai);
                }}
                className="min-h-11 w-full px-2 py-1.5 text-left text-xs flex items-center gap-1 transition-colors lg:min-h-0"
                style={{
                  borderRadius: 'var(--r-md)',
                  backgroundColor: selected.type === 'adset' && selected.adsetIndex === ai ? 'var(--c-orange)' : 'transparent',
                  color: selected.type === 'adset' && selected.adsetIndex === ai ? 'white' : 'var(--c-ink)',
                }}
              >
                {expandedAdsets.has(ai) ? (
                  <ChevronDown className="h-3 w-3 flex-shrink-0" />
                ) : (
                  <ChevronRight className="h-3 w-3 flex-shrink-0" />
                )}
                <span className="truncate leading-tight">
                  <span className="block">{adset.phase_label ?? adset.name}</span>
                  {adset.phase_start && (
                    <span className="block font-normal opacity-80 text-[11px]">
                      {formatPhaseRange(adset.phase_start, adset.phase_end)}
                    </span>
                  )}
                </span>
              </button>

              {/* Ad nodes */}
              {expandedAdsets.has(ai) &&
                adset.ads.map((ad, di) => (
                  <button
                    key={di}
                    type="button"
                    onClick={() => setSelected({ type: 'ad', adsetIndex: ai, adIndex: di })}
                    className="min-h-11 w-full pl-6 pr-2 py-1.5 text-left text-xs transition-colors lg:min-h-0"
                    style={{
                      borderRadius: 'var(--r-md)',
                      backgroundColor: selected.type === 'ad' && selected.adsetIndex === ai && selected.adIndex === di ? 'var(--c-orange)' : 'transparent',
                      color: selected.type === 'ad' && selected.adsetIndex === ai && selected.adIndex === di ? 'white' : 'var(--c-ink-3)',
                    }}
                  >
                    <span className="truncate block">{ad.name || `Variation ${di + 1}`}</span>
                    {ad.angle && (
                      <span className="truncate block text-[10px] opacity-70 italic leading-tight">
                        {ad.angle}
                      </span>
                    )}
                    {ad.media_asset_id && (
                      <span className="inline-block text-[9px] rounded px-1 leading-tight opacity-60">
                        custom image
                      </span>
                    )}
                  </button>
                ))}
            </div>
          ))}
        </div>
      </div>

      {/* Centre editor */}
      <div className="min-w-0 p-4 lg:flex-1 lg:overflow-y-auto">{renderCentrePanel()}</div>

      {/* Right preview */}
      <div
        className="w-full flex-shrink-0 border-t lg:w-[280px] lg:overflow-y-auto lg:border-l lg:border-t-0"
        style={{ borderColor: 'var(--c-line)', backgroundColor: 'var(--c-paper)' }}
      >
        {renderPreviewPanel()}
      </div>
    </div>
  );
}
