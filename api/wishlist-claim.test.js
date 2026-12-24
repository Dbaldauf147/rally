// api/wishlist-claim.js against an in-memory Firestore.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = new Map(); // 'collection/id' -> data
const db = {
  collection: (col) => ({
    doc: (id) => {
      const key = `${col}/${id}`;
      return {
        get: async () => ({ id, exists: store.has(key), data: () => store.get(key) }),
        create: async (d) => {
          if (store.has(key)) throw Object.assign(new Error('exists'), { code: 6 });
          store.set(key, d);
        },
        delete: async () => { store.delete(key); },
      };
    },
    where: (f, _op, v) => ({
      get: async () => ({
        docs: [...store.entries()]
          .filter(([k, d]) => k.startsWith(`${col}/`) && d[f] === v)
          .map(([k, d]) => ({ id: k.slice(col.length + 1), data: () => d })),
      }),
    }),
  }),
};
vi.mock('firebase-admin/app', () => ({ initializeApp: vi.fn(), cert: vi.fn(), getApps: () => [{}] }));
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => db, FieldValue: { serverTimestamp: () => 'now' } }));

const { default: handler } = await import('./wishlist-claim.js');

async function call(method, data) {
  const out = {};
  const res = {
    setHeader() {},
    status(c) { out.status = c; return this; },
    json(d) { out.body = d; return this; },
  };
  await handler({ method, query: method === 'GET' ? data : {}, body: method === 'POST' ? data : undefined, headers: {} }, res);
  return out;
}

const T1 = 'a'.repeat(32);
const T2 = 'b'.repeat(32);
const claim = (me, target, wishId, token) => call('POST', { eventId: 'ev1', me, target, wishId, token, on: true });
const see = (me) => call('GET', { eventId: 'ev1', me });
const claimDocs = () => [...store.entries()].filter(([k]) => k.startsWith('wishlistClaims/')).map(([, d]) => d);
const event = () => ({
  secretSanta: { enabled: true },
  members: { amy: { name: 'Amy' }, ben: { name: 'Ben' }, cat: { name: 'Cat' } },
  wishlists: { ben: { items: [{ id: 'b1', text: 'Socks' }, { id: 'b2', text: 'Hat' }] } },
});

beforeEach(() => {
  store.clear();
  store.set('events/ev1', event());
});

describe('claiming a gift', () => {
  it('shows other guests it is claimed, never the list’s owner', async () => {
    expect((await claim('amy', 'ben', 'b1', T1)).body).toEqual({ claimed: true });
    expect((await see('cat')).body).toEqual({ claimed: { ben: ['b1'] } });
    expect((await see('amy')).body).toEqual({ claimed: { ben: ['b1'] } });
    expect((await see('ben')).body).toEqual({ claimed: {} });
    // Nor on the event doc, which the owner can read.
    expect(store.get('events/ev1')).toEqual(event());
  });

  it('records nothing about who claimed it', async () => {
    await claim('amy', 'ben', 'b1', T1);
    expect(claimDocs()).toEqual([{ eventId: 'ev1', target: 'ben', wishId: 'b1', token: T1, createdAt: 'now' }]);
    expect(JSON.stringify((await see('cat')).body)).not.toMatch(/amy|aaaa/);
  });

  it('lets one person have it, and the same browser ask twice', async () => {
    await claim('amy', 'ben', 'b1', T1);
    expect((await claim('cat', 'ben', 'b1', T2)).status).toBe(409);
    expect((await claim('amy', 'ben', 'b1', T1)).status).toBe(200);
    expect(claimDocs()).toHaveLength(1);
  });

  it('is undone only with its token', async () => {
    await claim('amy', 'ben', 'b1', T1);
    await call('POST', { token: T2, on: false });
    await call('POST', { eventId: 'ev1', me: 'amy', target: 'ben', wishId: 'b1', on: false });
    expect(claimDocs()).toHaveLength(1);
    await call('POST', { token: T1, on: false });
    expect((await see('cat')).body).toEqual({ claimed: {} });
  });

  it('refuses your own list, a gift that is gone, and strangers', async () => {
    expect((await claim('ben', 'ben', 'b1', T1)).status).toBe(400);
    expect((await claim('amy', 'ben', 'zz', T1)).status).toBe(404);
    expect((await claim('zed', 'ben', 'b1', T1)).status).toBe(400);
    expect((await claim('amy', 'ben', 'b1', 'short')).status).toBe(400);
    expect((await see('')).status).toBe(400);
    expect((await call('GET', { eventId: 'nope', me: 'amy' })).status).toBe(404);
    expect(claimDocs()).toHaveLength(0);
  });
});
