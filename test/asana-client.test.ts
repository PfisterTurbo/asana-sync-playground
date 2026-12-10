import { describe, expect, it, vi } from 'vitest';
import { AsanaClient, AsanaError } from '../src/asana';

const TOKEN = '2/1234567890/secret-token-value';

function fakeFetch(responses: Array<{ status: number; body?: unknown; headers?: Record<string, string> } | 'network'>) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fn = vi.fn(async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const r = responses.shift()!;
    if (r === 'network') throw new TypeError('fetch failed');
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status, headers: r.headers });
  });
  return { fn: fn as unknown as typeof fetch, calls };
}

describe('Asana client', () => {
  it('sends the token only in the Authorization header', async () => {
    const f = fakeFetch([{ status: 200, body: { data: { gid: '1', name: 'x', completed: false } } }]);
    const c = new AsanaClient({ token: TOKEN, fetch: f.fn });
    await c.getTask('1');
    expect((f.calls[0].init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`);
    expect(f.calls[0].url).not.toContain(TOKEN);
    expect(JSON.stringify(c)).not.toContain(TOKEN);
  });

  it('on 429 waits for Retry-After, then retries', async () => {
    const f = fakeFetch([
      { status: 429, body: { errors: [{ message: 'rate limited' }] }, headers: { 'Retry-After': '7' } },
      { status: 200, body: { data: { gid: '1' } } },
    ]);
    const sleep = vi.fn(async () => {});
    const onRetry = vi.fn();
    const c = new AsanaClient({ token: TOKEN, fetch: f.fn, sleep, onRetry });
    await c.getTask('1');
    expect(sleep).toHaveBeenCalledWith(7000);
    expect(onRetry).toHaveBeenCalledWith(expect.objectContaining({ status: 429, waitMs: 7000, attempt: 1 }));
    expect(f.calls).toHaveLength(2);
  });

  it('on 5xx and network errors backs off 1s, 2s, 4s…', async () => {
    const f = fakeFetch([{ status: 503 }, 'network', { status: 500 }, { status: 200, body: { data: { gid: '1' } } }]);
    const sleep = vi.fn(async (_ms: number) => {});
    await new AsanaClient({ token: TOKEN, fetch: f.fn, sleep }).getTask('1');
    expect(sleep.mock.calls.map((c) => c[0])).toEqual([1000, 2000, 4000]);
  });

  it('gives up after the last attempt with a readable error that has no token in it', async () => {
    const f = fakeFetch(Array.from({ length: 3 }, () => ({ status: 429, body: { errors: [{ message: 'slow down' }] } })));
    const c = new AsanaClient({ token: TOKEN, fetch: f.fn, sleep: async () => {}, maxAttempts: 3 });
    const err = await c.getTask('1').catch((e) => e);
    expect(err).toBeInstanceOf(AsanaError);
    expect(err.status).toBe(429);
    expect(err.message).toContain('slow down');
    expect(err.message).not.toContain(TOKEN);
    expect(f.calls).toHaveLength(3);
  });

  it('does not retry 4xx errors like 402 (plan) or 404', async () => {
    const f = fakeFetch([{ status: 402, body: { errors: [{ message: 'Custom fields are a premium feature' }] } }]);
    const err = await new AsanaClient({ token: TOKEN, fetch: f.fn, sleep: async () => {} })
      .createCustomField({ workspaceGid: '1', name: 'x', type: 'text' })
      .catch((e) => e);
    expect(err.status).toBe(402);
    expect(f.calls).toHaveLength(1);
  });

  it('follows pagination', async () => {
    const f = fakeFetch([
      { status: 200, body: { data: [{ gid: 'a' }], next_page: { offset: 'o1' } } },
      { status: 200, body: { data: [{ gid: 'b' }], next_page: null } },
    ]);
    const tasks = await new AsanaClient({ token: TOKEN, fetch: f.fn }).listSectionTasks('9');
    expect(tasks.map((t) => t.gid)).toEqual(['a', 'b']);
    expect(f.calls[1].url).toContain('offset=o1');
  });

  it('wraps request bodies in {data: …}', async () => {
    const f = fakeFetch([{ status: 200, body: { data: {} } }]);
    await new AsanaClient({ token: TOKEN, fetch: f.fn }).addTaskToSection('S', 'T');
    expect(f.calls[0].url).toContain('/sections/S/addTask');
    expect(JSON.parse(f.calls[0].init.body as string)).toEqual({ data: { task: 'T' } });
  });
});
