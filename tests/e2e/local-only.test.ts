import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { describe, expect, it } from 'vitest';

import { assertLocalUrl } from '../../e2e/support/local-only';

describe('the browser journeys refuse anything that is not this machine', () => {
  it.each(['http://localhost:4010', 'http://127.0.0.1:57321', 'http://[::1]:3000'])('accepts %s', (url) => {
    expect(assertLocalUrl('BASE_URL', url)).toBe(url);
  });

  it.each([
    'https://nbkjciurhvkfpcpatbnt.supabase.co',
    'https://cheers.orangejelly.co.uk',
    'http://localhost.example.com',
    'http://127.0.0.1.example.com',
    'http://localhost@example.com',
    'http://example.com/localhost',
  ])('refuses %s', (url) => {
    expect(() => assertLocalUrl('BASE_URL', url)).toThrow('Refusing to run');
  });

  it('refuses a missing or unreadable address rather than carrying on', () => {
    expect(() => assertLocalUrl('BASE_URL', undefined)).toThrow('is not set');
    expect(() => assertLocalUrl('BASE_URL', 'localhost:4010')).toThrow('is not a web address');
  });
});

describe('the network guard loaded into the app server', () => {
  const guard = pathToFileURL(resolve('e2e/support/block-outside-network.mjs')).href;
  const script = `
    import http from 'node:http';
    const outcome = async (url) => {
      try { return 'reached ' + (await fetch(url)).status; }
      catch (error) { return String(error.cause?.message ?? error.message); }
    };
    const server = http.createServer((_, res) => res.end('ok'));
    server.listen(0, '127.0.0.1', async () => {
      const local = await outcome('http://127.0.0.1:' + server.address().port);
      const outside = await outcome('https://ai-service.invalid/v1/models');
      console.log(JSON.stringify({ local, outside }));
      process.exit(0);
    });
  `;

  it('lets local requests through and fails the rest', () => {
    const out = execFileSync(process.execPath, ['--import', guard, '--input-type=module', '-e', script], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    expect(JSON.parse(out)).toEqual({ local: 'reached 200', outside: 'Blocked connection to ai-service.invalid' });
  });
});
