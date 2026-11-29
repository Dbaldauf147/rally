/* global process */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const docs = new Map();
const snapOf = (id) => ({ id, exists: docs.has(id), ref: { update: vi.fn() }, data: () => docs.get(id) });
const db = {
  collection: () => ({
    doc: (id) => ({ get: async () => snapOf(id) }),
    where: (f, op, v) => ({ get: async () => ({ docs: [...docs.keys()].filter((id) => docs.get(id)[f] === v).map(snapOf) }) }),
  }),
};
const push = vi.fn(async (snap) => ({ status: snap.id === 'bad' ? 'error' : 'sent' }));

vi.mock('firebase-admin/app', () => ({ initializeApp: vi.fn(), cert: vi.fn(), getApps: () => [{ name: '[DEFAULT]' }], getApp: () => ({}) }));
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => db, FieldValue: { serverTimestamp: () => 'TS' } }));
vi.mock('../lib/kismetPush.js', () => ({ pushToKismet: (...a) => push(...a) }));
const { default: handler } = await import('./kismet-push.js');

const call = async ({ method = 'POST', body, auth } = {}) => {
  const res = { setHeader: vi.fn(), status(c) { res.code = c; return res; }, json(b) { res.body = b; return res; } };
  await handler({ method, body, headers: auth ? { authorization: auth } : {} }, res);
  return res;
};

beforeEach(() => {
  docs.clear(); push.mockClear();
  process.env.RALLY_KISMET_SECRET = 's'; process.env.CRON_SECRET = 'cron';
  docs.set('k1', { source: 'kismet' }); docs.set('bad', { source: 'kismet' }); docs.set('mine', { title: 'Dinner' });
});
afterEach(() => { delete process.env.RALLY_KISMET_SECRET; delete process.env.CRON_SECRET; });

describe('/api/kismet-push', () => {
  it('POST pushes the one event it names', async () => {
    const res = await call({ body: { id: 'k1' } });
    expect(res.body).toEqual({ status: 'sent' });
    expect(push).toHaveBeenCalledTimes(1);
  });
  it('POST needs an id that exists', async () => {
    expect((await call({ body: {} })).code).toBe(400);
    expect((await call({ body: { id: 'nope' } })).code).toBe(404);
  });
  it('GET is the cron sweep: needs CRON_SECRET, and covers only Kismet events', async () => {
    expect((await call({ method: 'GET' })).code).toBe(401);
    expect((await call({ method: 'GET', auth: 'Bearer wrong' })).code).toBe(401);
    const res = await call({ method: 'GET', auth: 'Bearer cron' });
    expect(res.body).toMatchObject({ ok: false, events: 2, sent: 1, failed: 1 });
  });
  it('answers 503 until the shared secret is set', async () => {
    delete process.env.RALLY_KISMET_SECRET;
    expect((await call({ body: { id: 'k1' } })).code).toBe(503);
  });
});
