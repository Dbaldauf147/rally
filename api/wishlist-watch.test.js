// api/wishlist-watch.js against an in-memory Firestore: following, the status
// read, and the daily sweep that emails what changed and moves `seen` on.
import { describe, it, expect, vi, beforeEach } from 'vitest';

const store = new Map(); // 'collection/id' -> data
const sent = [];
let sendResult = { ok: true };

function docRef(col, id) {
  const key = `${col}/${id}`;
  return {
    id,
    get: async () => ({ id, exists: store.has(key), data: () => store.get(key) }),
    set: async (d) => { store.set(key, { ...d }); },
    update: async (d) => { store.set(key, { ...store.get(key), ...d }); },
    delete: async () => { store.delete(key); },
  };
}
function query(col, filters = []) {
  return {
    where: (f, _op, v) => query(col, [...filters, [f, v]]),
    get: async () => {
      const docs = [...store.entries()]
        .filter(([k]) => k.startsWith(`${col}/`))
        .map(([k, d]) => ({ id: k.slice(col.length + 1), data: () => d }))
        .filter((d) => filters.every(([f, v]) => d.data()[f] === v));
      return { docs };
    },
  };
}
const db = {
  collection: (col) => ({ doc: (id) => docRef(col, id), ...query(col) }),
  batch: () => {
    const ops = [];
    return { update: (ref, d) => ops.push(() => ref.update(d)), commit: async () => { for (const op of ops) await op(); } };
  },
};

vi.mock('firebase-admin/app', () => ({ initializeApp: vi.fn(), cert: vi.fn(), getApps: () => [{}] }));
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => db, FieldValue: { serverTimestamp: () => 'now' } }));
vi.mock('../lib/mailer.js', () => ({
  mailConfigured: () => true,
  sendOne: async (m) => { sent.push(m); return sendResult; },
}));

const { default: handler } = await import('./wishlist-watch.js');

function callHtml(q) {
  return new Promise((resolve) => {
    const res = {
      code: 200,
      setHeader() {},
      status(c) { this.code = c; return this; },
      send(html) { resolve({ status: this.code, html }); return this; },
      json(d) { resolve({ status: this.code, body: d }); return this; },
    };
    handler({ method: 'GET', query: q, headers: {} }, res);
  });
}

function call({ method = 'GET', query: q = {}, body, headers = {} }) {
  return new Promise((resolve) => {
    const res = {
      code: 200,
      status(c) { this.code = c; return this; },
      json(d) { resolve({ status: this.code, body: d }); return this; },
    };
    handler({ method, query: q, body, headers }, res);
  });
}

const event = () => ({
  title: 'Family Christmas',
  secretSanta: { enabled: true },
  members: {
    amy: { name: 'Amy Smith', email: 'amy@example.com' },
    ben: { name: 'Ben Jones', email: 'ben@example.com' },
    cat: { name: 'Cat Lee' },
  },
  wishlists: { ben: { items: [{ id: 'b1', text: 'Socks' }] } },
});

beforeEach(() => {
  store.clear();
  sent.length = 0;
  sendResult = { ok: true };
  store.set('events/ev1', event());
  globalThis.process.env.CRON_SECRET = 'shh';
});

const cron = () => call({ headers: { authorization: 'Bearer shh' } });

const follow = (me, target) => call({ method: 'POST', body: { eventId: 'ev1', me, target, on: true } });
const watchDocs = () => [...store.entries()].filter(([k]) => k.startsWith('wishlistWatches/')).map(([, d]) => d);

describe('following', () => {
  it('follows, hands back a token, and stops only with that token', async () => {
    const r = await follow('amy', 'ben');
    expect(r.body.watching).toBe(true);
    expect(r.body.token).toMatch(/^[A-Za-z0-9_-]{20,}$/);
    // The follows stay off the event doc every guest can read.
    expect(store.get('events/ev1')).toEqual(event());

    // A guest's name is no use for stopping someone's follow.
    await call({ method: 'POST', body: { eventId: 'ev1', me: 'amy', target: 'ben', on: false } });
    expect(watchDocs()).toHaveLength(1);
    await call({ method: 'POST', body: { token: 'x'.repeat(24), on: false } });
    expect(watchDocs()).toHaveLength(1);

    await call({ method: 'POST', body: { token: r.body.token, on: false } });
    expect(watchDocs()).toHaveLength(0);
  });

  it('answers the same whether or not the follow already existed', async () => {
    const a = await follow('amy', 'ben');
    const b = await follow('amy', 'ben');
    expect(b).toEqual(a);
    expect(watchDocs()).toHaveLength(1);
  });

  it('has no way to read who follows whom', async () => {
    await follow('amy', 'ben');
    for (const q of [{ eventId: 'ev1', me: 'amy' }, { eventId: 'ev1', me: 'ben' }, { eventId: 'ev1', target: 'ben' }, { eventId: 'ev1' }]) {
      const r = await call({ query: q });
      expect(r.status).toBe(401);
      expect(JSON.stringify(r.body)).not.toMatch(/amy|ben/);
    }
  });

  it('stops from the email link, showing the same page either way', async () => {
    const { body } = await follow('amy', 'ben');
    const page = await callHtml({ unsubscribe: body.token });
    expect(page.status).toBe(200);
    expect(watchDocs()).toHaveLength(0);
    expect(await callHtml({ unsubscribe: 'nonsense' })).toEqual(page);
  });

  it('refuses a guest with no email, and an unknown event', async () => {
    const r = await follow('cat', 'ben');
    expect(r.status).toBe(400);
    expect(r.body.error).toMatch(/email/);
    expect((await call({ method: 'POST', body: { eventId: 'nope', me: 'amy', target: 'ben', on: true } })).status).toBe(404);
  });

  it('keeps the sweep behind the cron secret', async () => {
    expect((await call({ headers: { authorization: 'Bearer wrong' } })).status).toBe(401);
  });
});

describe('the daily sweep', () => {
  it('emails only what changed since following, once', async () => {
    await follow('amy', 'ben');
    expect((await cron()).body).toMatchObject({ sent: 0 });

    const ev = event();
    ev.wishlists.ben.items = [{ id: 'b2', text: 'A scarf' }];
    store.set('events/ev1', ev);
    expect((await cron()).body).toMatchObject({ sent: 1, failed: [] });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('amy@example.com');
    expect(sent[0].html).toContain('A scarf');
    expect(sent[0].html).toContain('Socks'); // taken off
    // Its stop link carries the follow's token, and nothing names other followers.
    expect(sent[0].html).toContain(`/api/wishlist-watch?unsubscribe=${watchDocs()[0].token}`);

    expect((await cron()).body).toMatchObject({ sent: 0 });
    expect(sent).toHaveLength(1);
  });

  it('keeps the changes for tomorrow when the email fails', async () => {
    await call({ method: 'POST', body: { eventId: 'ev1', me: 'amy', target: 'ben', on: true } });
    const ev = event();
    ev.wishlists.ben.items.push({ id: 'b2', text: 'A scarf' });
    store.set('events/ev1', ev);
    sendResult = { ok: false, error: 'boom' };
    expect((await cron()).body.failed).toHaveLength(1);
    sendResult = { ok: true };
    expect((await cron()).body.sent).toBe(1);
    expect(sent[1].html).toContain('A scarf');
  });

  it('drops follows on an event that is gone', async () => {
    await call({ method: 'POST', body: { eventId: 'ev1', me: 'amy', target: 'ben', on: true } });
    store.delete('events/ev1');
    expect((await cron()).body).toMatchObject({ dropped: 1 });
    expect([...store.keys()].some((k) => k.startsWith('wishlistWatches/'))).toBe(false);
  });
});

describe('emailing as soon as a gift is added', () => {
  const notify = (target = 'ben') => call({ method: 'POST', body: { eventId: 'ev1', target, notify: true } });
  const addToBen = (...items) => {
    const ev = event();
    ev.wishlists.ben.items.push(...items);
    store.set('events/ev1', ev);
  };

  it('emails followers right away, once, and the daily sweep has nothing left', async () => {
    await follow('amy', 'ben');
    addToBen({ id: 'b2', text: 'A scarf' });
    expect((await notify()).body).toEqual({ ok: true });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('amy@example.com');
    expect(sent[0].html).toContain('A scarf');
    expect(sent[0].html).toContain('just changed');

    expect((await notify()).body).toEqual({ ok: true });
    expect((await cron()).body).toMatchObject({ sent: 0 });
    expect(sent).toHaveLength(1);
  });

  it('answers the same with no followers, and sends nothing', async () => {
    addToBen({ id: 'b2', text: 'A scarf' });
    expect((await notify()).body).toEqual({ ok: true });
    expect((await notify('nobody')).body).toEqual({ ok: true });
    expect(sent).toHaveLength(0);
  });

  it('leaves removals alone for the daily email', async () => {
    await follow('amy', 'ben');
    const ev = event();
    ev.wishlists.ben.items = [];
    store.set('events/ev1', ev);
    await notify();
    expect(sent).toHaveLength(0);
    expect((await cron()).body).toMatchObject({ sent: 1 });
  });

  it('holds a second add inside the cooldown for the next email', async () => {
    await follow('amy', 'ben');
    addToBen({ id: 'b2', text: 'A scarf' });
    await notify();
    addToBen({ id: 'b2', text: 'A scarf' }, { id: 'b3', text: 'Gloves' });
    await notify();
    expect(sent).toHaveLength(1);
    expect((await cron()).body).toMatchObject({ sent: 1 });
    expect(sent[1].html).toContain('Gloves');
  });

  it('keeps the change for the sweep when the email fails', async () => {
    await follow('amy', 'ben');
    addToBen({ id: 'b2', text: 'A scarf' });
    sendResult = { ok: false, error: 'boom' };
    expect((await notify()).body).toEqual({ ok: true });
    sendResult = { ok: true };
    expect((await cron()).body).toMatchObject({ sent: 1 });
    expect(sent[1].html).toContain('A scarf');
  });
});
