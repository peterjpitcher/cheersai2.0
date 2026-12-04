import {
  BadgeCheck,
  Beer,
  Building2,
  CalendarDays,
  Check,
  Coffee,
  Hotel,
  Images,
  Link2,
  LockKeyhole,
  Martini,
  MessageCircle,
  PartyPopper,
  PenLine,
  Plus,
  Repeat,
  ScrollText,
  Send,
  Tag,
  Users,
  UtensilsCrossed,
  type LucideIcon,
} from 'lucide-react';
import Image from 'next/image';
import Link from 'next/link';

import {
  AUDIENCE_SECTION,
  audiences,
  CLOSING,
  FAQ_SECTION,
  FEATURES_SECTION,
  GUIDES_TEASER,
  HERO,
  heroTrialNote,
  homeFaq,
  homeFeatures,
  HOSPITALITY_SECTION,
  hospitalityPoints,
  HOW_IT_WORKS,
  otherVenueNote,
  PRICING_SECTION,
  TRUST_SECTION,
  trustPoints,
  whatsappUrl,
  whatYouNeed,
  type FaqItem,
  type FeatureIcon,
  type HospitalityIcon,
  type NamedVenueType,
  type TrustIcon,
} from '@/content/homepage';
import type { Guide } from '@/content/guides/types';
import { PlannerIllustration } from '@/features/front-door/planner-illustration';
import { priceCards, trialLines, type PriceCard } from '@/features/front-door/pricing';
import {
  EventRunUpIllustration,
  LinkInBioIllustration,
  VenueVoiceIllustration,
  WeeklyRegularsIllustration,
} from '@/features/front-door/venue-illustrations';
import { GuideCard } from '@/features/guides/guide-card';
import { LOGIN_PATH, PrimaryCta, SECONDARY_ON_DARK, SECONDARY_ON_LIGHT } from '@/features/marketing/cta';
import { JsonLd } from '@/features/marketing/json-ld';
import { RichTextView } from '@/features/marketing/rich-text';
import { SiteFooter } from '@/features/marketing/site-footer';
import { SiteHeader } from '@/features/marketing/site-header';
import { guidePath, type GuideGroup } from '@/lib/guides/guides';
import { CONTACT } from '@/lib/legal/company';
import { homeJsonLd } from '@/lib/marketing/structured-data';
import type { FrontDoorCta } from '@/lib/signup/front-door';

/**
 * The public homepage at `/` (SPEC-homepage-and-guides, building on
 * SPEC-self-serve-signup §4.1).
 *
 * The words live in src/content/homepage.ts and every price in PLANS. It
 * never mentions paid ads, tournaments or the management-app import: new
 * venues do not get them. No cookies and no client script.
 *
 * From the hero down it says who Cheers is for: the hero, then what only a
 * venue needs (events, weekly regulars, the venue's voice, the link in bio),
 * then the kinds of venue, before how it works and the rest.
 *
 * `cta` follows the sign-up switch: "trial" offers "Start your free trial";
 * anything else offers "Talk to us" with the email and WhatsApp contacts.
 * `guidesHref`, `featuredGuides` and `moreGuides` are empty unless the guides
 * are public. `moreGuides` is every guide not shown as a card, by topic, so
 * the homepage links every guide.
 */

export interface FrontDoorPageProps {
  cta: FrontDoorCta;
  guidesHref: string | null;
  featuredGuides: readonly Guide[];
  moreGuides: readonly GuideGroup[];
}

const FEATURE_ICONS: Record<FeatureIcon, LucideIcon> = {
  platforms: Send,
  planner: CalendarDays,
  publishing: BadgeCheck,
  offers: Tag,
  library: Images,
  team: Users,
};

const HOSPITALITY_ICONS: Record<HospitalityIcon, LucideIcon> = {
  events: PartyPopper,
  weekly: Repeat,
  voice: PenLine,
  link: Link2,
};

const HOSPITALITY_PICTURES: Record<HospitalityIcon, () => React.JSX.Element> = {
  events: EventRunUpIllustration,
  weekly: WeeklyRegularsIllustration,
  voice: VenueVoiceIllustration,
  link: LinkInBioIllustration,
};

const VENUE_ICONS: Record<NamedVenueType, LucideIcon> = {
  pub: Beer,
  bar: Martini,
  restaurant: UtensilsCrossed,
  cafe: Coffee,
  hotel: Hotel,
};

const TRUST_ICONS: Record<TrustIcon, LucideIcon> = {
  company: Building2,
  people: MessageCircle,
  security: LockKeyhole,
  terms: ScrollText,
};

const CONTAINER = 'mx-auto w-full max-w-[1160px] px-4 sm:px-6';
const EYEBROW = 'font-mono text-xs font-medium uppercase tracking-[0.14em]';

export function FrontDoorPage({ cta, guidesHref, featuredGuides, moreGuides }: FrontDoorPageProps): React.JSX.Element {
  const faq = homeFaq();

  return (
    <div className="min-h-svh bg-paper text-ink">
      <SiteHeader cta={cta} guidesHref={guidesHref} />
      <main id="main">
        <JsonLd data={homeJsonLd(faq)} />
        <Hero cta={cta} />
        <Hospitality />
        <Audiences />
        <HowItWorks />
        <Features />
        <Pricing cta={cta} />
        {guidesHref && featuredGuides.length ? (
          <GuidesTeaser guidesHref={guidesHref} guides={featuredGuides} more={moreGuides} />
        ) : null}
        <Questions faq={faq} />
        <Trust />
        <Closing cta={cta} />
      </main>
      <SiteFooter guidesHref={guidesHref} />
    </div>
  );
}

function SectionHeading({
  id,
  eyebrow,
  title,
  intro,
}: {
  id: string;
  eyebrow: string;
  title: string;
  intro?: string;
}): React.JSX.Element {
  return (
    <div className="max-w-[640px]">
      <p className={`${EYEBROW} text-orange-hi`}>{eyebrow}</p>
      <h2 id={id} className="mt-3 text-balance text-3xl font-semibold leading-tight text-ink sm:text-4xl">
        {title}
      </h2>
      {intro ? <p className="mt-4 text-lg leading-relaxed text-ink-2">{intro}</p> : null}
    </div>
  );
}

function Hero({ cta }: { cta: FrontDoorCta }): React.JSX.Element {
  return (
    <section aria-labelledby="hero-title" className="relative isolate overflow-hidden bg-ink">
      <div aria-hidden="true" className="site-grid pointer-events-none absolute inset-0 -z-10" />
      <div aria-hidden="true" className="site-glow pointer-events-none absolute inset-0 -z-10" />
      {/* grid-cols-1 is minmax(0, 1fr): without it the one column sizes to the planner card's widest line and overflows at 320px. */}
      <div
        className={`${CONTAINER} grid grid-cols-1 items-center gap-12 pb-16 pt-8 sm:pb-20 sm:pt-12 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] lg:gap-16 lg:pb-28 lg:pt-16`}
      >
        <div className="motion-safe:animate-slide-up">
          <p className={`${EYEBROW} text-orange`}>{HERO.eyebrow}</p>
          <h1
            id="hero-title"
            className="mt-5 text-balance text-4xl font-semibold leading-[1.06] text-white sm:text-5xl lg:text-[3.6rem]"
          >
            {HERO.title} <span className="block text-orange">{HERO.titleAccent}</span>
          </h1>
          <p className="mt-6 max-w-[560px] text-lg leading-relaxed text-[var(--c-line-2)]">{HERO.intro}</p>
          <div className="mt-8 flex flex-wrap items-center gap-3">
            <PrimaryCta cta={cta} />
            <a href="#how-it-works" className={SECONDARY_ON_DARK}>
              {HERO.secondaryCta}
            </a>
          </div>
          {/* --c-line-2, not --c-ink-4: the small print must pass 4.5:1 over the orange glow too. */}
          {cta === 'trial' ? (
            <p className="mt-4 text-sm text-[var(--c-line-2)]">{heroTrialNote()}</p>
          ) : (
            <p className="mt-4 text-sm text-[var(--c-line-2)]">
              Email{' '}
              <a href={`mailto:${CONTACT.email}`} className="text-white underline underline-offset-4">
                {CONTACT.email}
              </a>{' '}
              or message us on WhatsApp at{' '}
              <a href={whatsappUrl()} className="text-white underline underline-offset-4" rel="noopener noreferrer">
                {CONTACT.whatsappDisplay}
              </a>
              .
            </p>
          )}
          <ul className="mt-8 flex flex-wrap gap-x-6 gap-y-2 text-sm text-[var(--c-line-2)]">
            {HERO.points.map((point) => (
              <li key={point} className="flex items-center gap-2">
                <Check aria-hidden="true" className="h-4 w-4 text-orange" strokeWidth={2.5} />
                {point}
              </li>
            ))}
          </ul>
        </div>
        <PlannerIllustration />
      </div>
    </section>
  );
}

/**
 * What only a venue needs, each with a drawn example. Words first, so the
 * headings in a row line up; the picture fills the rest of the card.
 */
function Hospitality(): React.JSX.Element {
  return (
    <section aria-labelledby="hospitality-title" className="bg-paper py-16 sm:py-24">
      <div className={CONTAINER}>
        <SectionHeading
          id="hospitality-title"
          eyebrow={HOSPITALITY_SECTION.eyebrow}
          title={HOSPITALITY_SECTION.heading}
          intro={HOSPITALITY_SECTION.intro}
        />
        <ul className="mt-12 grid grid-cols-1 gap-4 md:grid-cols-2 lg:gap-6">
          {hospitalityPoints().map((point) => {
            const Icon = HOSPITALITY_ICONS[point.icon];
            const Picture = HOSPITALITY_PICTURES[point.icon];
            return (
              <li
                key={point.icon}
                data-hospitality-point={point.icon}
                className="flex flex-col overflow-hidden rounded-[var(--r-2xl)] border border-line bg-card"
              >
                <div className="p-6 sm:p-8">
                  <div className="flex items-center gap-3">
                    <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-[var(--r-lg)] bg-orange-soft text-orange-hi">
                      <Icon aria-hidden="true" className="h-5 w-5" strokeWidth={2} />
                    </span>
                    <h3 className="text-lg font-semibold leading-snug text-ink">{point.title}</h3>
                  </div>
                  <p className="mt-3 text-[15px] leading-relaxed text-ink-2">{point.body}</p>
                </div>
                <div className="flex flex-1 items-center justify-center border-t border-orange-soft bg-orange-tint px-4 py-8 sm:px-8">
                  <Picture />
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

function HowItWorks(): React.JSX.Element {
  return (
    <section id="how-it-works" aria-labelledby="how-it-works-title" className="scroll-mt-4 bg-paper py-16 sm:py-24">
      <div className={CONTAINER}>
        <SectionHeading
          id="how-it-works-title"
          eyebrow={HOW_IT_WORKS.eyebrow}
          title={HOW_IT_WORKS.heading}
          intro={HOW_IT_WORKS.intro}
        />
        <ol className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {HOW_IT_WORKS.steps.map((step, index) => (
            <li key={step.title} className="rounded-[var(--r-xl)] border border-line bg-card p-6">
              <span
                aria-hidden="true"
                className="inline-flex h-9 w-9 items-center justify-center rounded-[var(--r-pill)] bg-orange-soft font-mono text-sm font-semibold text-orange-hi"
              >
                {String(index + 1).padStart(2, '0')}
              </span>
              <h3 className="mt-4 text-lg font-semibold leading-snug text-ink">{step.title}</h3>
              <p className="mt-2 text-[15px] leading-relaxed text-ink-2">{step.body}</p>
            </li>
          ))}
        </ol>
      </div>
    </section>
  );
}

function Features(): React.JSX.Element {
  return (
    <section aria-labelledby="features-title" className="bg-card py-16 sm:py-24">
      <div className={`${CONTAINER} grid gap-12 lg:grid-cols-12`}>
        <div className="lg:col-span-4">
          <div className="lg:sticky lg:top-8">
            <SectionHeading
              id="features-title"
              eyebrow={FEATURES_SECTION.eyebrow}
              title={FEATURES_SECTION.heading}
              intro={FEATURES_SECTION.intro}
            />
          </div>
        </div>
        <ul className="grid gap-x-10 gap-y-10 sm:grid-cols-2 lg:col-span-8">
          {homeFeatures().map((feature) => {
            const Icon = FEATURE_ICONS[feature.icon];
            return (
              <li key={feature.title} className="flex gap-4">
                <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-[var(--r-lg)] bg-orange-soft text-orange-hi">
                  <Icon aria-hidden="true" className="h-5 w-5" strokeWidth={2} />
                </span>
                <div className="min-w-0">
                  <h3 className="text-base font-semibold leading-snug text-ink">{feature.title}</h3>
                  <p className="mt-1.5 text-[15px] leading-relaxed text-ink-2">{feature.body}</p>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

function Audiences(): React.JSX.Element {
  return (
    <section aria-labelledby="audience-title" className="border-y border-orange-soft bg-orange-tint py-16 sm:py-20">
      <div className={CONTAINER}>
        <SectionHeading
          id="audience-title"
          eyebrow={AUDIENCE_SECTION.eyebrow}
          title={AUDIENCE_SECTION.heading}
          intro={AUDIENCE_SECTION.intro}
        />
        {/* Five cards: 2 + 2 + a full-width last card below md, 3 + 2 from md, one row from lg, so none sits alone beside a gap. */}
        <ul className="mt-10 grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5">
          {audiences().map((audience) => {
            const Icon = VENUE_ICONS[audience.type];
            return (
              <li
                key={audience.type}
                className="rounded-[var(--r-xl)] border border-orange-soft bg-card p-5 sm:last:col-span-2 md:last:col-span-1"
              >
                <div className="flex items-center gap-2.5">
                  <Icon aria-hidden="true" className="h-5 w-5 text-orange-hi" strokeWidth={1.75} />
                  {/* The eyebrow style sits on a span: globals.css sets every heading's font and tracking outside any layer, which beats utility classes. */}
                  <h3>
                    <span className={`block ${EYEBROW} text-orange-hi`}>{audience.heading}</span>
                  </h3>
                </div>
                <p className="mt-3 text-[15px] leading-relaxed text-ink-2">{audience.examples}</p>
              </li>
            );
          })}
        </ul>
        <p className="mt-6 text-sm text-ink-2">{otherVenueNote()}</p>
      </div>
    </section>
  );
}

/**
 * From md to lg the two priced plans sit side by side and Group, the odd one
 * out, takes a centred card of the same width below them; from lg all three
 * share a row.
 */
const PRICE_CARD = 'flex flex-col rounded-[var(--r-2xl)] border border-line-2 bg-card p-6 sm:p-7';
const GROUP_CARD = `${PRICE_CARD} md:col-span-2 md:w-full md:max-w-[calc((100%-1rem)/2)] md:justify-self-center lg:col-span-1 lg:max-w-none`;

function PriceCardView({ card, cta }: { card: PriceCard; cta: FrontDoorCta }): React.JSX.Element {
  const priced = card.monthlyAmount !== null && card.monthly !== null && card.annual !== null;
  return (
    <article aria-labelledby={`plan-${card.id}`} className={priced ? PRICE_CARD : GROUP_CARD}>
      <h3 id={`plan-${card.id}`} className="text-xl font-semibold text-ink">
        {card.name}
      </h3>
      {priced ? (
        <div className="mt-4 space-y-2">
          <p className="text-ink">
            <span className="text-4xl font-semibold tracking-[-0.02em]">{card.monthlyAmount}</span>{' '}
            <span className="text-sm text-ink-2">a month ex VAT</span>
          </p>
          <p className="text-sm text-ink-2">or {card.annual} ex VAT</p>
          {card.yearlySaving ? (
            <p className="inline-flex rounded-[var(--r-pill)] bg-orange-soft px-2.5 py-1 text-xs font-semibold text-orange-hi">
              Save {card.yearlySaving}% when you pay yearly
            </p>
          ) : null}
        </div>
      ) : (
        <div className="mt-4 space-y-2">
          <p className="text-4xl font-semibold tracking-[-0.02em] text-ink">Contact us</p>
          <p className="text-sm text-ink-2">For groups running several venues.</p>
        </div>
      )}
      <ul className="mt-6 space-y-2.5 text-[15px] text-ink-2">
        {card.includes.map((line) => (
          <li key={line} className="flex gap-2.5">
            <Check aria-hidden="true" className="mt-0.5 h-4 w-4 shrink-0 text-orange-hi" strokeWidth={2.5} />
            {line}
          </li>
        ))}
      </ul>
      <div className="mt-auto pt-7">
        {priced ? (
          <PrimaryCta cta={cta} size="block" />
        ) : (
          <div className="space-y-3">
            <a href={`mailto:${CONTACT.email}`} className={`${SECONDARY_ON_LIGHT} w-full`}>
              Email us
            </a>
            <p className="text-sm text-ink-2">
              Or message us on WhatsApp at{' '}
              <a
                href={whatsappUrl()}
                className="font-medium text-orange-hi underline underline-offset-[3px]"
                rel="noopener noreferrer"
              >
                {CONTACT.whatsappDisplay}
              </a>
              .
            </p>
          </div>
        )}
      </div>
    </article>
  );
}

function Pricing({ cta }: { cta: FrontDoorCta }): React.JSX.Element {
  return (
    <section id="pricing" aria-labelledby="pricing-title" className="scroll-mt-4 bg-paper py-16 sm:py-24">
      <div className={CONTAINER}>
        <SectionHeading id="pricing-title" eyebrow={PRICING_SECTION.eyebrow} title={PRICING_SECTION.heading} />
        <p className="mt-4 max-w-[640px] text-lg leading-relaxed text-ink-2">
          {PRICING_SECTION.intro} {PRICING_SECTION.vat}
        </p>
        <div className="mt-10 grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {priceCards().map((card) => (
            <PriceCardView key={card.id} card={card} cta={cta} />
          ))}
        </div>
        <div className="mt-4 space-y-1 text-sm text-ink-2">
          <p>{PRICING_SECTION.placements}</p>
          <p>{PRICING_SECTION.aiGenerations}</p>
        </div>

        <div className="mt-10 grid gap-4 md:grid-cols-2">
          <div className="rounded-[var(--r-xl)] border border-orange-soft bg-orange-tint p-6">
            <h3 className="text-lg font-semibold text-ink">Free trial</h3>
            <div className="mt-3 space-y-2 text-[15px] leading-relaxed text-ink-2">
              {trialLines().map((line) => (
                <p key={line}>{line}</p>
              ))}
            </div>
          </div>
          <div className="rounded-[var(--r-xl)] border border-line bg-card p-6">
            <h3 className="text-lg font-semibold text-ink">What you need</h3>
            <ul className="mt-3 space-y-2 text-[15px] leading-relaxed text-ink-2">
              {whatYouNeed().map((line) => (
                <li key={line} className="flex gap-2.5">
                  <Check aria-hidden="true" className="mt-1 h-4 w-4 shrink-0 text-orange-hi" strokeWidth={2.5} />
                  {line}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </div>
    </section>
  );
}

interface GuidesTeaserProps {
  guidesHref: string;
  guides: readonly Guide[];
  more: readonly GuideGroup[];
}

function GuidesTeaser({ guidesHref, guides, more }: GuidesTeaserProps): React.JSX.Element {
  return (
    <section aria-labelledby="guides-title" className="bg-card py-16 sm:py-24">
      <div className={CONTAINER}>
        <div className="flex flex-wrap items-end justify-between gap-6">
          <SectionHeading
            id="guides-title"
            eyebrow={GUIDES_TEASER.eyebrow}
            title={GUIDES_TEASER.heading}
            intro={GUIDES_TEASER.intro}
          />
          <Link href={guidesHref} className={SECONDARY_ON_LIGHT}>
            {GUIDES_TEASER.link}
          </Link>
        </div>
        <ul className="mt-10 grid gap-4 md:grid-cols-3">
          {guides.map((guide) => (
            <li key={guide.slug} className="flex">
              <GuideCard guide={guide} headingLevel="h3" />
            </li>
          ))}
        </ul>
        {more.length ? (
          <div className="mt-12">
            <h3 id="more-guides-title" className="text-xl font-semibold text-ink">
              {GUIDES_TEASER.moreHeading}
            </h3>
            <div className="mt-6 grid gap-8 sm:grid-cols-2 lg:grid-cols-3">
              {more.map((group) => (
                <div key={group.category.id}>
                  <h4 className={`${EYEBROW} text-orange-hi`}>{group.category.label}</h4>
                  <ul className="mt-3 space-y-2">
                    {group.guides.map((guide) => (
                      <li key={guide.slug}>
                        <Link
                          href={guidePath(guide.slug)}
                          className="inline-flex min-h-11 items-center text-[15px] text-ink underline-offset-4 hover:underline sm:min-h-0"
                        >
                          {guide.title}
                        </Link>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        ) : null}
      </div>
    </section>
  );
}

function Questions({ faq }: { faq: readonly FaqItem[] }): React.JSX.Element {
  return (
    <section
      id="questions"
      aria-labelledby="questions-title"
      className="scroll-mt-4 border-t border-line bg-card py-16 sm:py-24"
    >
      <div className={`${CONTAINER} grid gap-10 lg:grid-cols-12`}>
        <div className="lg:col-span-4">
          <SectionHeading id="questions-title" eyebrow={FAQ_SECTION.eyebrow} title={FAQ_SECTION.heading} />
          <p className="mt-4 text-[15px] leading-relaxed text-ink-2">
            Something else? Email{' '}
            <a href={`mailto:${CONTACT.email}`} className="font-medium text-orange-hi underline underline-offset-[3px]">
              {CONTACT.email}
            </a>{' '}
            or message us on WhatsApp at{' '}
            <a
              href={whatsappUrl()}
              className="font-medium text-orange-hi underline underline-offset-[3px]"
              rel="noopener noreferrer"
            >
              {CONTACT.whatsappDisplay}
            </a>
            .
          </p>
        </div>
        <div className="divide-y divide-line border-y border-line lg:col-span-8">
          {faq.map((item) => (
            <details key={item.question} className="group" data-faq>
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-5 text-left text-base font-semibold text-ink [&::-webkit-details-marker]:hidden">
                <span data-faq-question>{item.question}</span>
                <Plus
                  aria-hidden="true"
                  className="h-5 w-5 shrink-0 text-orange-hi transition-transform duration-200 group-open:rotate-45"
                  strokeWidth={2}
                />
              </summary>
              <p data-faq-answer className="pb-6 pr-9 text-[15px] leading-relaxed text-ink-2">
                <RichTextView value={item.answer} />
              </p>
            </details>
          ))}
        </div>
      </div>
    </section>
  );
}

function Trust(): React.JSX.Element {
  return (
    <section aria-labelledby="trust-title" className="bg-paper py-16 sm:py-24">
      <div className={CONTAINER}>
        <SectionHeading id="trust-title" eyebrow={TRUST_SECTION.eyebrow} title={TRUST_SECTION.heading} />
        <ul className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          {trustPoints().map((point) => {
            const Icon = TRUST_ICONS[point.icon];
            return (
              <li key={point.title} className="rounded-[var(--r-xl)] border border-line bg-card p-6">
                <Icon aria-hidden="true" className="h-6 w-6 text-orange-hi" strokeWidth={1.75} />
                <h3 className="mt-4 text-base font-semibold text-ink">{point.title}</h3>
                <p className="mt-2 break-words text-[15px] leading-relaxed text-ink-2">
                  <RichTextView value={point.body} />
                </p>
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

function Closing({ cta }: { cta: FrontDoorCta }): React.JSX.Element {
  const trial = cta === 'trial';
  return (
    <section aria-labelledby="closing-title" className="relative isolate overflow-hidden bg-ink py-16 sm:py-24">
      <div aria-hidden="true" className="site-glow pointer-events-none absolute inset-0 -z-10" />
      <div className="mx-auto max-w-[760px] px-4 text-center sm:px-6">
        {/* The brand mark, two glasses raised: decorative, as the heading below says it all. */}
        <Image
          src="/brand/cheers-icon.png"
          alt=""
          width={1167}
          height={972}
          sizes="(min-width: 640px) 120px, 96px"
          className="mx-auto h-20 w-auto sm:h-[100px]"
        />
        <h2 id="closing-title" className="mt-6 text-3xl font-semibold text-white sm:text-4xl">
          {trial ? CLOSING.trialHeading : CLOSING.talkHeading}
        </h2>
        <p className="mt-4 text-lg leading-relaxed text-[var(--c-line-2)]">
          {trial ? CLOSING.trialText : CLOSING.talkText}
        </p>
        <div className="mt-8 flex flex-wrap justify-center gap-3">
          <PrimaryCta cta={cta} />
          {trial ? (
            <Link href={LOGIN_PATH} className={SECONDARY_ON_DARK}>
              Sign in
            </Link>
          ) : (
            <a href={whatsappUrl()} className={SECONDARY_ON_DARK} rel="noopener noreferrer">
              WhatsApp {CONTACT.whatsappDisplay}
            </a>
          )}
        </div>
      </div>
    </section>
  );
}
