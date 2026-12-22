import { describe, expect, it } from 'vitest';

import { applyChannelRules, lintContent } from '@/lib/ai/content-rules';
import { buildLinkedInSystemPrompt, tidyLinkedInCopy } from '@/lib/ai/linkedin-copy';
import { toBrandProfile } from '@/lib/ai/write-copy';
import { composePublishBody } from '@/lib/publishing/compose-body';
import { publishFailureText } from '@/lib/publishing/failure-messages';

const agency = toBrandProfile({ business_type: 'web design agency' });
const pub = toBrandProfile({ business_type: 'pub' });

describe('LinkedIn copy', () => {
  it('keeps pub wording for hospitality brands only', () => {
    expect(buildLinkedInSystemPrompt(agency)).toContain('no pub or hospitality wording');
    expect(buildLinkedInSystemPrompt(pub)).toContain('hospitality business');
    expect(buildLinkedInSystemPrompt(pub)).not.toContain('no pub or hospitality wording');
  });

  it('keeps at most five hashtags, out of the body, and no em dash', () => {
    const { copy, warnings } = tidyLinkedInCopy(
      { body: 'We launched \u2014 today. #Launch', hashtags: ['#a', '#b', '#c', '#d', '#e'] },
      agency,
    );
    expect(copy.body).not.toContain('\u2014');
    expect(copy.body).not.toContain('#');
    expect(copy.hashtags).toHaveLength(5);
    expect(warnings).toEqual([]);
    expect(tidyLinkedInCopy({ body: 'a'.repeat(3001), hashtags: null }, agency).warnings).toHaveLength(1);
  });

  it('keeps a link in the wording and adds the call-to-action link once', () => {
    const ctaLinks = { facebook: 'https://x.example/new' };
    expect(composePublishBody('linkedin', { body: 'Read it: https://x.example/post' }, {})).toBe(
      'Read it: https://x.example/post',
    );
    expect(composePublishBody('linkedin', { body: 'We launched.', hashtags: ['#Web'] }, { ctaLinks })).toBe(
      'We launched.\n\nFind out more: https://x.example/new\n\n#Web',
    );
    expect(composePublishBody('linkedin', { body: 'See https://x.example/new' }, { ctaLinks })).toBe(
      'See https://x.example/new',
    );
  });

  it('passes the lint with a link, and fails over the limit', () => {
    const lint = (body: string) => lintContent({ body, platform: 'linkedin', placement: 'feed', businessType: 'agency' });
    expect(lint('Read more at https://x.example/post').pass).toBe(true);
    expect(lint('a '.repeat(1600)).issues.map((issue) => issue.code)).toContain('char_limit');
    expect(applyChannelRules({ body: 'Read https://x.example/post', platform: 'linkedin', placement: 'feed' }).body).toContain(
      'https://x.example/post',
    );
  });

  it('shows LinkedIn failures in the words already recorded, not as a retired platform', () => {
    expect(publishFailureText({ error: 'LinkedIn refused this.', platform: 'linkedin' })).toBe('LinkedIn refused this.');
  });

  it('writes copy that passes the check at approval, with the owner switches honoured', () => {
    const raw = { body: 'We launched \u{1F389}\u{1F680}\u{2728}\u{1F44F}\u{1F4BB} today.', hashtags: ['#Web'] };
    const ctaLinks = { facebook: 'https://x.example/new' };

    for (const options of [{}, { includeHashtags: false, includeEmojis: false }]) {
      const { copy } = tidyLinkedInCopy(raw, agency, options);
      const body = composePublishBody('linkedin', { body: copy.body, hashtags: copy.hashtags ?? undefined }, { ctaLinks });
      const lint = lintContent({
        body,
        platform: 'linkedin',
        placement: 'feed',
        businessType: 'agency',
        advanced: options,
      });
      expect(lint.issues).toEqual([]);
    }
  });
});
