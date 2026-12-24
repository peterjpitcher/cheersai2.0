import { DateTime } from "luxon";
import {
  ArrowUpRight,
  CalendarCheck2,
  CalendarDays,
  Car,
  Facebook,
  Globe2,
  ImageIcon,
  Instagram,
  MapPin,
  Menu,
  MessageCircle,
  Phone,
  Tag,
  Utensils,
  type LucideIcon,
} from "lucide-react";
import type { CSSProperties, ReactNode } from "react";

import { pageActions, socialLinks, type PageLink, type TapKind } from "@/lib/link-in-bio/actions";
import { pageColours } from "@/lib/link-in-bio/colours";
import { opensInPlace, withCampaignTags } from "@/lib/link-in-bio/links";
import { TEMPLATES, type TemplateConfig } from "@/lib/link-in-bio/templates";
import type {
  PublicCampaignCard,
  PublicLinkInBioPageData,
  PublicLinkInBioTile,
  PublicWebsiteEvent,
} from "@/lib/link-in-bio/types";
import { cn } from "@/lib/utils";
import { formatFriendlyTimeFromZoned, parseIsoInLondon } from "@/lib/utils/date";

/** Events shown before "See all events". */
const EVENTS_SHOWN = 3;
/** An event counts as on now for this long after it starts. */
const ON_NOW_HOURS = 4;

const ROW = "flex min-h-20 items-center gap-3 rounded-2xl border border-[var(--lp-border)] bg-[var(--lp-surface)] p-2 text-left";
const FOCUS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--lp-text)]";

const ACTION_ICONS: Record<string, LucideIcon> = {
  book: CalendarCheck2,
  call: Phone,
  menu: Utensils,
  directions: MapPin,
  whatsapp: MessageCircle,
  parking: Car,
  facebook: Facebook,
  instagram: Instagram,
  website: Globe2,
};

/** Every link off the page goes through here, so each tap can be counted. */
function TapLink({
  href,
  kind,
  id,
  className,
  style,
  children,
}: {
  href: string;
  kind: TapKind;
  id?: string;
  className: string;
  style?: CSSProperties;
  children: ReactNode;
}) {
  const inPlace = opensInPlace(href);
  return (
    <a
      href={href}
      target={inPlace ? undefined : "_blank"}
      rel="noopener"
      data-tap={kind}
      data-tap-id={id}
      className={cn(FOCUS, className)}
      style={style}
    >
      {children}
    </a>
  );
}

/** A small picture, or an icon where there is none. */
function Thumb({ src, icon: Icon, className = "size-16" }: { src: string | null | undefined; icon: LucideIcon; className?: string }) {
  return (
    <span className={cn("flex shrink-0 items-center justify-center overflow-hidden rounded-xl bg-black/15 text-[var(--lp-accent)]", className)}>
      {src ? (
        // Already resized by our picture route, so next/image would add nothing.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={src} alt="" width={200} height={200} loading="lazy" decoding="async" className="size-full object-cover" />
      ) : (
        <Icon className="size-6" aria-hidden="true" />
      )}
    </span>
  );
}

/** Midnight means the time is not known, so only the date is shown. */
function formatTime(value: DateTime) {
  if (value.hour === 0 && value.minute === 0) return null;
  return formatFriendlyTimeFromZoned(value);
}

// Dates are read on the London clock: this page renders on the server, which
// runs in UTC, so a bare DateTime.fromISO showed summer events an hour early.
function formatWhen(value: string | null | undefined): string | null {
  const start = parseIsoInLondon(value);
  if (!start) return null;
  const time = formatTime(start);
  const now = DateTime.now().setZone(start.zone);
  if (time && start <= now && now < start.plus({ hours: ON_NOW_HOURS })) return "On now";
  if (start.hasSame(now, "day")) {
    if (!time) return "Today";
    return `${start.hour >= 17 ? "Tonight" : "Today"} at ${time}`;
  }
  const day = start.hasSame(now.plus({ days: 1 }), "day") ? "Tomorrow" : start.toFormat("ccc d LLL");
  return time ? `${day} at ${time}` : day;
}

function formatCampaignTiming(campaign: PublicCampaignCard) {
  const start = parseIsoInLondon(campaign.displayStartsAt) ?? parseIsoInLondon(campaign.scheduledFor);
  const end = parseIsoInLondon(campaign.displayEndsAt) ?? parseIsoInLondon(campaign.endAt);

  if (campaign.campaignType === "promotion" && end) {
    return `Ends ${end.toFormat("ccc d LLL")}`;
  }

  if (campaign.campaignType === "weekly" && start) {
    const time = formatTime(start);
    return time ? `${start.toFormat("cccc")} at ${time}` : start.toFormat("cccc");
  }

  // Anything else has only the time it was posted, which is not when it happens.
  return campaign.campaignType === "event" ? formatWhen(campaign.displayStartsAt ?? campaign.scheduledFor) : null;
}

function formatStatusLabel(status: string | null) {
  if (!status || status === "scheduled") return null;
  return status
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

interface EventRow {
  event: PublicWebsiteEvent;
  every: string | null;
}

function isBookable(event: PublicWebsiteEvent): boolean {
  return !event.soldOut && event.status !== "sold_out" && event.status !== "postponed";
}

/**
 * The same event at the same time exactly a week apart becomes one row, showing
 * the first date that can be booked. Anything less regular keeps its own rows.
 * Events arrive in date order.
 */
function foldWeekly(events: PublicWebsiteEvent[]): EventRow[] {
  const series: Array<{ key: string; last: DateTime | null; dates: PublicWebsiteEvent[] }> = [];
  for (const event of events) {
    const start = parseIsoInLondon(event.startsAt);
    const key = start ? `${event.name.trim().toLowerCase()}|${start.toFormat("HH:mm")}` : event.id;
    // Whole London days, so a clock change does not make a week look short.
    const weekly = start && series.find((run) =>
      run.key === key && run.last && start.startOf("day").diff(run.last.startOf("day"), "days").days === 7);
    if (weekly) {
      weekly.last = start;
      weekly.dates.push(event);
    } else {
      series.push({ key, last: start, dates: [event] });
    }
  }

  return series.map(({ last, dates }) => ({
    event: dates.find(isBookable) ?? dates[0]!,
    every: dates.length > 1 && last ? `Every ${last.toFormat("cccc")}` : null,
  }));
}

function RowText({ when, title, detail }: { when: string | null; title: string; detail?: string | null }) {
  return (
    <span className="min-w-0 flex-1 space-y-0.5 break-words">
      {when ? (
        <span className="flex items-center gap-1.5 text-xs font-medium">
          <CalendarDays className="size-3.5 shrink-0" aria-hidden="true" />
          {when}
        </span>
      ) : null}
      <span className="block text-base font-semibold leading-tight">{title}</span>
      {detail ? <span className="block text-xs">{detail}</span> : null}
    </span>
  );
}

function RowAction({ label }: { label: string }) {
  return <span className="max-w-20 shrink-0 text-right text-sm font-semibold text-[var(--lp-accent)]">{label}</span>;
}

function EventLink({ row }: { row: EventRow }) {
  const { event, every } = row;
  const detail = [every, formatStatusLabel(event.status)].filter(Boolean).join(" · ");
  return (
    <li>
      <TapLink href={withCampaignTags(event.ctaUrl)} kind="event" id={event.id} className={ROW}>
        <Thumb src={event.imageUrl} icon={CalendarDays} />
        <RowText when={formatWhen(event.startsAt)} title={event.name} detail={detail} />
        <RowAction label={event.ctaLabel} />
      </TapLink>
    </li>
  );
}

const SEE_ALL = "flex min-h-12 w-full items-center justify-center gap-1.5 rounded-2xl border border-[var(--lp-border)] px-3 py-2 text-sm font-semibold";

export function EventsSection({
  events,
  websiteUrl,
  failed = false,
}: {
  events: PublicWebsiteEvent[];
  websiteUrl: string | null;
  failed?: boolean;
}) {
  if (!events.length) {
    // Where a venue lists its events is not known, so this goes to its website.
    if (!failed || !websiteUrl) return null;
    return (
      <section>
        <TapLink href={withCampaignTags(websiteUrl)} kind="events_all" className={SEE_ALL}>
          See what&apos;s on
          <ArrowUpRight className="size-4" aria-hidden="true" />
        </TapLink>
      </section>
    );
  }

  const rows = foldWeekly(events);
  const rest = rows.slice(EVENTS_SHOWN);
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">What&apos;s on</h2>
      <ul className="space-y-2">
        {rows.slice(0, EVENTS_SHOWN).map((row) => <EventLink key={row.event.id} row={row} />)}
      </ul>
      {rest.length ? (
        <details>
          <summary className={cn(SEE_ALL, FOCUS, "cursor-pointer")}>See all events</summary>
          <ul className="mt-2 space-y-2">
            {rest.map((row) => <EventLink key={row.event.id} row={row} />)}
          </ul>
        </details>
      ) : null}
    </section>
  );
}

const CAMPAIGN_ICONS: Record<string, LucideIcon> = {
  promotion: Tag,
  weekly: CalendarCheck2,
  instant: ImageIcon,
};

export function CampaignsSection({ campaigns }: { campaigns: PublicCampaignCard[] }) {
  if (!campaigns.length) return null;
  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">Offers and updates</h2>
      <ul className="space-y-2">
        {campaigns.map((campaign) => {
          // One label: the owner's banner wording, or the date label.
          const banner = campaign.bannerConfig ? campaign.bannerConfig.textOverride?.trim() || campaign.bannerLabel : null;
          const body = (
            <>
              <Thumb
                src={campaign.media?.mediaType === "image" ? campaign.media.url : null}
                icon={CAMPAIGN_ICONS[campaign.campaignType] ?? CalendarDays}
              />
              <RowText when={formatCampaignTiming(campaign)} title={campaign.name} detail={banner} />
              <RowAction label={campaign.ctaLabel ?? "Learn more"} />
            </>
          );
          return (
            <li key={campaign.id}>
              {campaign.linkUrl ? (
                <TapLink href={withCampaignTags(campaign.linkUrl)} kind="campaign" id={campaign.id} className={ROW}>{body}</TapLink>
              ) : (
                <div className={ROW}>{body}</div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function readString(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length ? trimmed : null;
}

function resolveTileHref(tile: PublicLinkInBioTile) {
  if (tile.ctaUrl.trim()) return tile.ctaUrl.trim();

  if (tile.tileType === "embed_map") {
    const query = readString(tile.embedData?.query) ?? tile.title;
    const placeId = readString(tile.embedData?.placeId);
    const params = new URLSearchParams({ api: "1", query });
    if (placeId) params.set("query_place_id", placeId);
    return `https://www.google.com/maps/search/?${params.toString()}`;
  }

  if (tile.tileType === "embed_menu") return readString(tile.embedData?.pdfUrl);
  if (tile.tileType === "embed_social") return readString(tile.embedData?.postUrl);
  return null;
}

function tileIcon(tile: PublicLinkInBioTile): LucideIcon {
  if (tile.tileType === "embed_map") return MapPin;
  if (tile.tileType === "embed_menu") return Menu;
  if (tile.tileType === "embed_events") return CalendarDays;
  if (tile.tileType === "embed_social") return tile.embedData?.platform === "facebook" ? Facebook : Instagram;
  if (tile.tileType === "media") return ImageIcon;
  return ArrowUpRight;
}

function QuickLinks({ tiles, template }: { tiles: PublicLinkInBioTile[]; template: TemplateConfig }) {
  // A tile with nowhere to go is left off rather than looking tappable.
  const linked = tiles.flatMap((tile) => {
    const href = resolveTileHref(tile);
    return href ? [{ tile, href: withCampaignTags(href) }] : [];
  });
  if (!linked.length) return null;

  const stacked = template.tileColumns === 2;
  const list = template.tileStyle === "list";

  return (
    <section className="space-y-3">
      <h2 className="text-lg font-semibold">Quick links</h2>
      <ul aria-label="Quick links" className={cn("grid gap-2", stacked ? "grid-cols-2" : "grid-cols-1")}>
        {linked.map(({ tile, href }) => (
          <li key={tile.id} className="flex">
            <TapLink
              href={href}
              kind="tile"
              id={tile.id}
              className={cn(ROW, "w-full", stacked && "flex-col items-stretch text-center", list && "min-h-12 px-4")}
            >
              {list ? null : (
                <Thumb
                  src={tile.media?.url}
                  icon={tileIcon(tile)}
                  className={stacked ? cn("w-full", template.tileStyle === "grid" ? "aspect-square" : "aspect-[4/3]") : "size-16"}
                />
              )}
              <span className="min-w-0 flex-1 space-y-0.5 break-words">
                <span className="block text-base font-semibold leading-tight">{tile.title}</span>
                {tile.subtitle && !list ? <span className="block text-sm">{tile.subtitle}</span> : null}
                <span className="block text-sm font-semibold text-[var(--lp-accent)]">{tile.ctaLabel}</span>
              </span>
            </TapLink>
          </li>
        ))}
      </ul>
    </section>
  );
}

const BUTTON_STYLE: CSSProperties = { backgroundColor: "var(--lp-button)", color: "var(--lp-button-text)" };

function ActionButtons({ actions, oneColumn }: { actions: PageLink[]; oneColumn: boolean }) {
  const [primary, ...others] = actions;
  if (!primary) return null;
  const PrimaryIcon = ACTION_ICONS[primary.id]!;

  return (
    <nav aria-label="Main actions" className="space-y-2">
      <TapLink
        href={primary.href}
        kind={primary.kind}
        className="flex min-h-14 w-full items-center justify-center gap-2 rounded-2xl border border-[var(--lp-text)] px-4 py-3 text-lg font-bold"
        style={BUTTON_STYLE}
      >
        <PrimaryIcon className="size-5 shrink-0" aria-hidden="true" />
        {primary.label}
      </TapLink>
      {others.length ? (
        <div className={cn("grid gap-2", oneColumn ? "grid-cols-1" : "grid-cols-3")}>
          {others.map((action) => {
            const Icon = ACTION_ICONS[action.id]!;
            return (
              <TapLink
                key={action.id}
                href={action.href}
                kind={action.kind}
                className={cn(
                  "flex min-h-14 items-center justify-center gap-1.5 rounded-2xl border border-[var(--lp-border)] bg-[var(--lp-surface)] px-2 py-2 text-center text-xs font-semibold leading-tight",
                  oneColumn ? "flex-row" : "flex-col",
                )}
              >
                <Icon className="size-4 shrink-0" aria-hidden="true" />
                <span className="break-words">{action.label}</span>
              </TapLink>
            );
          })}
        </div>
      ) : null}
    </nav>
  );
}

function fontStack(fontFamily: PublicLinkInBioPageData["profile"]["fontFamily"]) {
  // The phone's own fonts: nothing to download before the page can be read.
  return fontFamily === "playfair" || fontFamily === "dm-serif"
    ? "Georgia, 'Times New Roman', serif"
    : "system-ui, -apple-system, 'Segoe UI', Roboto, sans-serif";
}

/**
 * The page a visitor sees. `live` is the part that may arrive later (offers and
 * events); without it they are drawn from `data`.
 */
export function LinkInBioPublicPage({ data, live }: { data: PublicLinkInBioPageData; live?: ReactNode }) {
  const { profile } = data;
  const template = TEMPLATES[profile.template] ?? TEMPLATES.classic;
  const name = profile.displayName ?? profile.slug;
  const colours = pageColours(profile.theme?.primaryColor, profile.theme?.secondaryColor);
  const social = socialLinks(profile);
  const hero = template.heroStyle === "none" ? null : data.heroMedia;
  const logo = data.logoMedia;

  return (
    <div
      className="min-h-screen px-4 pb-8 pt-4"
      style={{
        "--lp-background": colours.background,
        "--lp-text": colours.text,
        "--lp-surface": colours.surface,
        "--lp-border": colours.border,
        "--lp-button": colours.button,
        "--lp-button-text": colours.buttonText,
        "--lp-accent": colours.accent,
        backgroundColor: "var(--lp-background)",
        color: "var(--lp-text)",
        fontFamily: fontStack(profile.fontFamily),
        letterSpacing: 0,
      } as CSSProperties}
    >
      <main data-template={template.id} className="mx-auto flex w-full max-w-xl flex-col gap-6">
        <header className="flex flex-col items-center gap-3 text-center">
          {hero ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img
              src={hero.url}
              alt={`${name}: venue picture`}
              width={720}
              height={template.heroStyle === "square" || hero.shape === "story" ? 720 : 405}
              fetchPriority="high"
              className={cn(
                "w-full rounded-2xl bg-black/15 object-contain",
                template.heroStyle === "square" ? "aspect-square max-h-80" : "aspect-video",
              )}
            />
          ) : null}
          {logo ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={logo.url} alt={`${name} logo`} width={320} height={160} fetchPriority="high" className="h-24 w-44 object-contain" />
          ) : null}
          <h1 className={logo ? "sr-only" : "text-2xl font-bold"}>{name}</h1>
          {template.showBio && profile.bio ? <p className="max-w-md text-sm">{profile.bio}</p> : null}
        </header>

        <ActionButtons actions={pageActions(profile)} oneColumn={profile.theme?.quickActionLayout === "single"} />
        <QuickLinks tiles={data.tiles} template={template} />

        {live ?? (
          <>
            <CampaignsSection campaigns={data.campaigns} />
            <EventsSection events={data.websiteEvents ?? []} websiteUrl={profile.websiteUrl} />
          </>
        )}

        {social.length ? (
          <nav aria-label="Find us online" className="flex flex-wrap justify-center gap-2">
            {social.map((link) => {
              const Icon = ACTION_ICONS[link.id]!;
              return (
                <TapLink
                  key={link.id}
                  href={link.href}
                  kind={link.kind}
                  id={link.kind === "social" ? link.id : undefined}
                  className="inline-flex min-h-11 items-center gap-2 rounded-2xl border border-[var(--lp-border)] bg-[var(--lp-surface)] px-4 text-sm font-semibold"
                >
                  <Icon className="size-4" aria-hidden="true" />
                  {link.label}
                </TapLink>
              );
            })}
          </nav>
        ) : null}
      </main>
      <footer className="mt-8 text-center text-xs">
        <a
          href="https://orangejelly.co.uk"
          target="_blank"
          rel="noopener"
          className={cn(FOCUS, "inline-flex min-h-11 items-center px-3")}
        >
          Powered by orangejelly.co.uk
        </a>
      </footer>
    </div>
  );
}
