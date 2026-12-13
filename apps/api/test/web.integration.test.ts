import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';

describe('serving the web app (WEB_ROOT)', () => {
  let root: string;
  let app: Awaited<ReturnType<typeof buildApp>>['app'];

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'gavel-web-'));
    await writeFile(join(root, 'index.html'), '<gv-root></gv-root>');
    await writeFile(join(root, 'main-ABCD1234.js'), '1');
    ({ app } = await buildApp({ webRoot: root }));
  });

  afterAll(async () => {
    await app.close();
    await rm(root, { recursive: true });
  });

  const html = { accept: 'text/html,*/*' };

  it.each(['/', '/items/bauhaus-lamp'])('serves index.html for %s, revalidated', async (url) => {
    const res = await app.inject({ url, headers: html });
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.headers['cache-control']).toContain('max-age=0');
    expect(res.body).toContain('gv-root');
  });

  it('caches hashed assets forever', async () => {
    const res = await app.inject({ url: '/main-ABCD1234.js' });
    expect(res.headers['cache-control']).toContain('immutable');
  });

  it('keeps 404 for missing assets and leaves RPC and health routes alone', async () => {
    expect((await app.inject({ url: '/gone-ABCD1234.js' })).statusCode).toBe(404);
    expect((await app.inject({ url: '/healthz' })).json()).toEqual({ ok: true });
    const rpc = await app.inject({
      method: 'POST',
      url: '/auction.v1.AuctionService/ListItems',
      headers: { 'content-type': 'application/json' },
      payload: '{}',
    });
    expect(rpc.json().items).toHaveLength(6);
  });
});
