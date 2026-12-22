import { describe, expect, it, vi } from 'vitest';

import { ReconnectNeededError } from '@/lib/platform-send/errors';
import { escapeLittleText, toCommentary } from '@/lib/platform-send/linkedin/littleText';
import { createLinkedInSender, linkInPost } from '@/lib/platform-send/linkedin/sender';
import type { SendInput } from '@/lib/platform-send/senders';
import { runPlatformSendCron } from '@/lib/platform-send/run';

import { createWorld } from './world';

const ORG = 'urn:li:organization:123';
const UPLOAD = 'https://www.linkedin.com/dms-uploads/abc';

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

/** A fake LinkedIn. `posts` answers the create call, one entry per attempt. */
function linkedIn({
  posts = [new Response(null, { status: 201, headers: { 'x-restli-id': 'urn:li:share:9' } })],
  imageType = 'image/jpeg',
  uploadUrl = UPLOAD,
  initialiseStatus = 200,
}: { posts?: Array<Response | Error>; imageType?: string; uploadUrl?: string; initialiseStatus?: number } = {}) {
  const calls: Call[] = [];
  let images = 0;
  const fetchImpl = vi.fn(async (url: string | URL | Request, init: RequestInit = {}) => {
    const target = String(url);
    const body = typeof init.body === 'string' ? (JSON.parse(init.body) as unknown) : init.body;
    calls.push({ url: target, method: init.method ?? 'GET', headers: (init.headers ?? {}) as Record<string, string>, body });
    if (target.startsWith('https://media.example/')) return new Response('bytes', { headers: { 'content-type': imageType } });
    if (target.includes('initializeUpload')) {
      if (initialiseStatus !== 200) return new Response('{}', { status: initialiseStatus });
      images += 1;
      return Response.json({ value: { uploadUrl, image: `urn:li:image:${images}` } });
    }
    if (target === uploadUrl) return new Response(null, { status: 201 });
    const next = posts.shift();
    if (!next) throw new Error('unexpected create call');
    if (next instanceof Error) throw next;
    return next;
  });
  const created = () => calls.filter((call) => call.url.endsWith('/rest/posts'));
  return { fetchImpl: fetchImpl as unknown as typeof fetch, calls, created };
}

function input(overrides: Partial<SendInput> = {}): SendInput {
  return {
    accountId: 'account-1',
    connectionId: 'connection-1',
    platformAccountId: ORG,
    accessToken: 'secret-token',
    body: 'We built a new website.',
    mediaUrls: [],
    options: {},
    signal: new AbortController().signal,
    ...overrides,
  };
}

const postBody = (server: ReturnType<typeof linkedIn>) => server.created()[0]?.body as Record<string, unknown>;

describe('LinkedIn little text', () => {
  it.each([...'|{}@[]()<>#\\*_~'])('escapes %s', (character) => {
    expect(escapeLittleText(`a${character}b`)).toBe(`a\\${character}b`);
  });

  it('keeps hashtags as hashtags and escapes a lone # or a web address fragment', () => {
    expect(toCommentary('Hello (all) #Web_Design #1 https://x.example/#top')).toBe(
      'Hello \\(all\\) {hashtag|\\#|Web\\_Design} \\#1 https://x.example/\\#top',
    );
  });
});

describe('the LinkedIn sender', () => {
  it('posts text to the company page with the versioned headers', async () => {
    const server = linkedIn();

    const result = await createLinkedInSender(server.fetchImpl).send(input());

    expect(result).toEqual({
      status: 'sent',
      postId: 'urn:li:share:9',
      postUrl: 'https://www.linkedin.com/feed/update/urn:li:share:9',
    });
    expect(server.created()[0]?.headers).toMatchObject({
      Authorization: 'Bearer secret-token',
      'Linkedin-Version': '202611',
      'X-Restli-Protocol-Version': '2.0.0',
    });
    expect(postBody(server)).toEqual({
      author: ORG,
      commentary: 'We built a new website.',
      visibility: 'PUBLIC',
      distribution: { feedDistribution: 'MAIN_FEED', targetEntities: [], thirdPartyDistributionChannels: [] },
      lifecycleState: 'PUBLISHED',
      isReshareDisabledByAuthor: false,
    });
  });

  it('uploads one image and posts its URN', async () => {
    const server = linkedIn();

    await createLinkedInSender(server.fetchImpl).send(input({ mediaUrls: ['https://media.example/1'] }));

    expect(server.calls.find((call) => call.url === UPLOAD)).toMatchObject({ method: 'PUT' });
    expect(server.calls.find((call) => call.url.includes('initializeUpload'))?.body).toEqual({
      initializeUploadRequest: { owner: ORG },
    });
    expect(postBody(server).content).toEqual({ media: { id: 'urn:li:image:1' } });
  });

  it('posts several images as one multi-image post, ignoring any link', async () => {
    const server = linkedIn();

    await createLinkedInSender(server.fetchImpl).send(
      input({ body: 'See https://x.example', mediaUrls: ['https://media.example/1', 'https://media.example/2'] }),
    );

    expect(postBody(server).content).toEqual({ multiImage: { images: [{ id: 'urn:li:image:1' }, { id: 'urn:li:image:2' }] } });
  });

  it('posts a link with our own title and description when there is no image', async () => {
    const server = linkedIn();
    const body = 'We built a new website.\n\nFind out more: https://x.example/new.';

    await createLinkedInSender(server.fetchImpl).send(input({ body, options: { brief: { title: 'New website' } } }));

    expect(postBody(server).content).toEqual({
      article: { source: 'https://x.example/new', title: 'New website', description: 'We built a new website.' },
    });
    expect(linkInPost('No link here', { ctaUrl: 'https://x.example' })).toBeNull();
  });

  it.each([
    [403, {}, 'failed', 'not_permitted'],
    [400, {}, 'failed', 'refused'],
    [422, { message: 'Content is a duplicate of urn:li:share:1' }, 'failed', 'duplicate'],
    [426, {}, 'failed', 'api_version'],
    [409, {}, 'uncertain', undefined],
    [429, {}, 'retry', undefined],
    [503, {}, 'uncertain', undefined],
    [500, {}, 'uncertain', undefined],
    [502, {}, 'uncertain', undefined],
    [200, {}, 'uncertain', undefined],
  ])('maps a %s from the create call to %s', async (status, body, expected, code) => {
    const server = linkedIn({ posts: [new Response(JSON.stringify(body), { status })] });

    const result = await createLinkedInSender(server.fetchImpl).send(input());

    expect(result.status).toBe(expected);
    if (result.status === 'failed') expect(result.code).toBe(code);
    expect(server.created()).toHaveLength(1);
  });

  it('cannot tell when the answer is lost, or a 201 names no post', async () => {
    for (const posts of [[new Error('socket hang up')], [new Response(null, { status: 201 })]]) {
      const server = linkedIn({ posts });
      expect((await createLinkedInSender(server.fetchImpl).send(input())).status).toBe('uncertain');
      expect(server.created()).toHaveLength(1);
    }
  });

  it('refreshes once after a 401 and repeats the call with the new token', async () => {
    const server = linkedIn({
      posts: [
        new Response('{}', { status: 401 }),
        new Response(null, { status: 201, headers: { 'x-restli-id': 'urn:li:share:9' } }),
      ],
    });
    const refreshAccessToken = vi.fn(async () => 'new-token');

    const result = await createLinkedInSender(server.fetchImpl).send(input({ refreshAccessToken }));

    expect(result.status).toBe('sent');
    expect(refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(server.created()[1]?.headers.Authorization).toBe('Bearer new-token');
  });

  it('asks for a reconnect when the new token is refused too, or cannot be had', async () => {
    const twice = linkedIn({ posts: [new Response('{}', { status: 401 }), new Response('{}', { status: 401 })] });
    expect((await createLinkedInSender(twice.fetchImpl).send(input({ refreshAccessToken: async () => 'new' }))).status).toBe(
      'reconnect',
    );

    const none = linkedIn({ posts: [new Response('{}', { status: 401 })] });
    const refreshAccessToken = async (): Promise<string> => {
      throw new ReconnectNeededError();
    };
    expect((await createLinkedInSender(none.fetchImpl).send(input({ refreshAccessToken }))).status).toBe('reconnect');
  });

  it('creates nothing when an image step fails', async () => {
    const cases = [
      [linkedIn({ initialiseStatus: 500 }), 'retry'],
      [linkedIn({ initialiseStatus: 503 }), 'retry'],
      [linkedIn({ initialiseStatus: 403 }), 'failed'],
      [linkedIn({ imageType: 'image/webp' }), 'failed'],
      [linkedIn({ uploadUrl: 'https://evil.example/upload' }), 'retry'],
    ] as const;
    for (const [server, expected] of cases) {
      const result = await createLinkedInSender(server.fetchImpl).send(input({ mediaUrls: ['https://media.example/1'] }));
      expect(result.status).toBe(expected);
      expect(server.created()).toHaveLength(0);
      // The token never goes anywhere but LinkedIn.
      expect(server.calls.filter((call) => call.url.startsWith('https://evil.example'))).toHaveLength(0);
    }
  });

  it('refuses too long a post, or a connection with no page, without calling LinkedIn', async () => {
    const server = linkedIn();
    const sender = createLinkedInSender(server.fetchImpl);

    expect((await sender.send(input({ body: 'a'.repeat(3001) }))).status).toBe('failed');
    expect((await sender.send(input({ platformAccountId: null }))).status).toBe('reconnect');
    expect(server.calls).toHaveLength(0);
  });

  it('refuses a post with no words, even with an image, without calling LinkedIn', async () => {
    const server = linkedIn();

    const result = await createLinkedInSender(server.fetchImpl).send(input({ body: ' \n ', mediaUrls: ['https://media.example/1'] }));

    expect(result).toMatchObject({ status: 'failed', code: 'no_content' });
    expect(server.calls).toHaveLength(0);
  });

  it('leaves a timed out create call unconfirmed', async () => {
    const server = linkedIn({ posts: [new DOMException('The operation timed out.', 'TimeoutError') as Error] });

    expect((await createLinkedInSender(server.fetchImpl).send(input())).status).toBe('uncertain');
    expect(server.created()).toHaveLength(1);
  });

  it('never sends an unconfirmed post a second time', async () => {
    const world = createWorld();
    world.db.tables.social_connections[0].platform_account_id = ORG;
    const server = linkedIn({ posts: [new Error('socket hang up')] });
    const sender = createLinkedInSender(server.fetchImpl);
    world.deps.getSender = (platform) => (platform === 'linkedin' ? sender : undefined);
    const post = world.addPost();

    await runPlatformSendCron(world.deps);
    world.advance(60 * 60 * 1000);
    await runPlatformSendCron(world.deps);

    expect(world.job(post)).toMatchObject({ state: 'uncertain' });
    expect(server.created()).toHaveLength(1);
  });
});
