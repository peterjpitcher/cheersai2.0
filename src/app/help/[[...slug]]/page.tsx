import { Plus } from "lucide-react";
import Link from "next/link";
import type { Metadata } from "next";
import { permanentRedirect } from "next/navigation";
import { Suspense, type ReactNode } from "react";

import { FirstPostHelpLink, HELP_LINK } from "@/app/help/first-post-link";
import { PublicPage } from "@/features/marketing/public-page";
import { TRASH_RETENTION_DAYS } from "@/lib/content/trash-retention";
import { CONTACT } from "@/lib/legal/company";
import { STATS_DAYS } from "@/lib/link-in-bio/stats";
import { UPLOAD_HINT } from "@/lib/media/upload";

interface LegacyHelpPageProps {
  params: Promise<{ slug?: string[] }>;
}

// Rendered per request: the first-post link follows the sign-up switch, which
// must never be baked in at build time. Only that link waits on the switch
// read (its own Suspense boundary); the rest of the page does not.
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Help | Cheers",
  description:
    "Short answers on connecting accounts, posting, drafts, failed posts, your link in bio page and tournaments.",
  alternates: {
    canonical: "/help",
  },
};

export default async function LegacyHelpPage({ params }: LegacyHelpPageProps): Promise<React.JSX.Element> {
  const { slug = [] } = await params;

  if (slug.length > 0) {
    permanentRedirect("/help");
  }

  return (
    <PublicPage
      eyebrow="Cheers by Orange Jelly"
      title="Help Centre"
      intro={<p className="text-lg leading-relaxed">Short answers about using Cheers. Tap a topic to open it.</p>}
    >
      <div className="max-w-[760px]">
        {/* Drawn like the homepage's questions */}
        <div className="divide-y divide-line border-y border-line">
          <HelpSection title="Getting started">
            <p>
              Sign in, then connect your accounts on the Connections page. Only an owner of the venue can connect
              them. Choose Create to write your first post. Times are UK time.
            </p>
            <div className="mt-4 flex flex-wrap gap-x-6 gap-y-2">
              {/* Listed only while the self-serve sign-up switch is open (src/lib/help/first-post.ts). */}
              <Suspense fallback={null}>
                <FirstPostHelpLink />
              </Suspense>
              <Link href="/login" className={HELP_LINK}>
                Go to login
              </Link>
            </div>
          </HelpSection>

          <HelpSection title="Facebook and Instagram">
            <p>
              Every venue can post to its Facebook Page and Instagram account. Connect either or both. Instagram needs
              a photo with every post.
            </p>
            <p>Upload photos as {UPLOAD_HINT}. Video is not posted at present.</p>
          </HelpSection>

          <HelpSection title="LinkedIn and Pinterest">
            <p>
              These are only switched on for some venues. If yours has them, they appear on the Connections page and
              you can choose them when you create a post. LinkedIn posts go to your company page. Pinterest needs a
              board and a photo. If you do not see them, email us.
            </p>
          </HelpSection>

          <HelpSection title="Google Business Profile">
            <p>
              Google is only switched on for some venues. If yours has it, connect it on the Connections page and
              choose your business location.
            </p>
            <p>
              After that, each new Facebook post in the feed also gets a Google version, with its wording written for
              Google. You do not create it separately. It has its own place in the planner, where you can check it.
            </p>
          </HelpSection>

          <HelpSection title="Drafts and Trash">
            <p>
              Choose Save as Draft while creating a post to finish it later. Open the Planner, then Drafts. Nothing in
              Drafts is posted until you schedule it.
            </p>
            <p>
              A deleted post goes to Trash (in the Planner), where you can restore it for {TRASH_RETENTION_DAYS} days
              before it is removed for good. A post that has already gone out stays on the platform: deleting it only
              hides it in Cheers.
            </p>
          </HelpSection>

          <HelpSection title="When a post fails">
            <p>
              Cheers tells the venue&apos;s owners in the app and by email (unless failure emails are switched off in
              Settings). The Planner shows a banner: choose View failed posts and open the post to see why.
            </p>
            <p>
              Put right what it says, for example by adding a photo, or choose Reconnect if the connection has lapsed.
              Then choose Try again now or Retry on the post.
            </p>
            <p>
              If Cheers says it could not confirm a post went out, check the platform first. If the post is already
              there, sending it again would post it twice.
            </p>
          </HelpSection>

          <HelpSection title="Link in bio">
            <p>
              One page with your booking button, links and what is coming up, to put in your Instagram profile. Edit it
              in Settings, under Link in bio: save your details, then choose Publish. Copy the address and paste it
              into your profile. Unpublish takes the page down.
            </p>
            <p>The same section shows page views and taps for the last {STATS_DAYS} days.</p>
          </HelpSection>

          <HelpSection title="Tournaments">
            <p>
              Tournaments are only switched on for some venues. If yours has them, create a football or rugby union
              tournament, add or import the fixtures, and mark the ones you are showing. Posts go to Facebook and
              Instagram.
            </p>
            <p>
              Before Generate All works, set the tournament to active in its settings, add the square and story
              pictures and the post template, and connect the accounts it posts to. Only fixtures with both teams
              known are included.
            </p>
          </HelpSection>

          <HelpSection title="Account and support">
            <p>
              Email us about account access, connections, billing or anything else.
            </p>
            <div className="mt-4">
              <a href={`mailto:${CONTACT.email}`} className={HELP_LINK}>
                Email support
              </a>
            </div>
          </HelpSection>
        </div>
      </div>
    </PublicPage>
  );
}

/** One question, opened and closed like the homepage's questions (front-door-page.tsx). */
function HelpSection({ title, children }: { title: string; children: ReactNode }): React.JSX.Element {
  return (
    <details className="group">
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 py-5 text-left text-base font-semibold text-ink [&::-webkit-details-marker]:hidden">
        <span>{title}</span>
        <Plus
          aria-hidden="true"
          className="h-5 w-5 shrink-0 text-orange-hi transition-transform duration-200 group-open:rotate-45"
          strokeWidth={2}
        />
      </summary>
      <div className="space-y-3 pb-6 pr-9 text-[15px] leading-relaxed text-ink-2">{children}</div>
    </details>
  );
}
