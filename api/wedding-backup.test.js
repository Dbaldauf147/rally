/* global process */
// Restore points for the guest list, against an in-memory Firestore.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { planPrune, shouldSnapshot, fingerprint, HOUR, DAY } from '../lib/weddingBackups.js';

const docs = new Map();
let nextId = 0;
const docRef = (path) => ({
  id: path.split('/').pop(),
  get: async () => ({ exists: docs.has(path), data: () => docs.get(path) }),
  set: async (data, opts) => {
    if (opts?.mergeFields) {
      const cur = { ...(docs.get(path) || {}) };
      for (const f of opts.mergeFields) cur[f] = data[f];
      docs.set(path, cur);
    } else docs.set(path, { ...data });
  },
  delete: async () => { docs.delete(path); },
  collection: (name) => db.collection(`${path}/${name}`),
});
const db = {
  doc: docRef,
  collection: (name) => {
    const depth = name.split('/').length + 1;
    const get = async () => ({
      docs: [...docs.entries()].filter(([k]) => k.startsWith(`${name}/`) && k.split('/').length === depth)
        .map(([k, v]) => ({ id: k.split('/').pop(), data: () => v })),
    });
    return { get, select: () => ({ get }), doc: (id) => docRef(`${name}/${id || `auto${++nextId}`}`) };
  },
};

vi.mock('firebase-admin/app', () => ({ initializeApp: vi.fn(), cert: vi.fn(), getApps: () => [{}] }));
let tokenClaims = {};
vi.mock('firebase-admin/auth', () => ({
  getAuth: () => ({ verifyIdToken: async (t) => { if (t !== 'good') throw new Error('bad'); return { uid: 'u1', ...tokenClaims }; } }),
}));
const sent = [];
let mailOn = false;
let mailResult = { ok: true };
vi.mock('../lib/mailer.js', () => ({
  mailConfigured: () => mailOn,
  sendOne: async (m) => { sent.push(m); return mailResult; },
}));
vi.mock('firebase-admin/firestore', () => ({ getFirestore: () => db }));

const { default: handler, takeSnapshot } = await import('./wedding-backup.js');

const call = async (body, { token = 'good', method = 'POST', auth } = {}) => {
  const res = { status(c) { res.code = c; return res; }, json(b) { res.body = b; return res; } };
  await handler({ method, headers: { authorization: auth ?? `Bearer ${token}` }, body }, res);
  return res;
};
const guests = (n, tag = 'g') => Array.from({ length: n }, (_, i) => ({ id: `${tag}${i}`, firstName: `${tag}${i}` }));
const backups = () => [...docs.entries()].filter(([k]) => k.startsWith('weddingBackups/u1/snapshots/') && k.split('/').length === 4).map(([k, v]) => ({ id: k.split('/').pop(), ...v }));

beforeEach(() => { docs.clear(); nextId = 0; sent.length = 0; mailOn = false; mailResult = { ok: true }; tokenClaims = {}; vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-26T15:00:00Z')); });
afterEach(() => { vi.useRealTimers(); delete process.env.CRON_SECRET; });

describe('restore point rules', () => {
  it('skips an empty list, a copy of the newest one, and a second one within the hour of opening', () => {
    const main = guests(3);
    const now = Date.now();
    expect(shouldSnapshot({ main: [], v2: [], reason: 'daily' })).toBe(false);
    expect(shouldSnapshot({ main, reason: 'daily' })).toBe(true);
    expect(shouldSnapshot({ main, reason: 'daily', latest: { at: now - DAY, fingerprint: fingerprint(main, []) }, now })).toBe(false);
    const stale = { at: now - 10 * 60 * 1000, fingerprint: 'other' };
    expect(shouldSnapshot({ main, reason: 'open', latest: stale, now })).toBe(false);
    expect(shouldSnapshot({ main, reason: 'before-restore', latest: stale, now })).toBe(true);
    expect(shouldSnapshot({ main, reason: 'open', latest: { ...stale, at: now - 2 * HOUR }, now })).toBe(true);
  });

  it('keeps two days whole, then one a day, then one a month', () => {
    const now = Date.parse('2026-11-26T15:00:00Z');
    const at = (iso) => Date.parse(iso);
    const list = [
      { id: 'today1', at: at('2026-11-26T09:00:00Z') },
      { id: 'today2', at: at('2026-11-26T10:00:00Z') },
      { id: 'lastweek-late', at: at('2026-11-18T20:00:00Z') },
      { id: 'lastweek-early', at: at('2026-11-18T08:00:00Z') },
      { id: 'june-late', at: at('2026-06-20T08:00:00Z') },
      { id: 'june-early', at: at('2026-06-02T08:00:00Z') },
      { id: 'may', at: at('2026-05-30T08:00:00Z') },
    ];
    expect(planPrune(list, now).sort()).toEqual(['june-early', 'lastweek-early']);
  });
});

describe('/api/wedding-backup', () => {
  it('needs a signed-in user', async () => {
    expect((await call({ action: 'list' }, { token: 'nope' })).code).toBe(401);
  });

  it('takes a restore point when the list is opened, and not another of the same list', async () => {
    docs.set('users/u1', { weddingContacts: guests(4), weddingContactsV2: guests(2, 'v'), weddingGroups: ['A'] });
    const first = await call({ action: 'snapshot' });
    expect(first.body).toMatchObject({ saved: true, backup: { mainCount: 4, v2Count: 2, reason: 'open' } });
    expect((await call({ action: 'snapshot' })).body.saved).toBe(false);
    expect(backups()).toHaveLength(1);
    expect(backups()[0].main).toEqual(guests(4));

    const listed = await call({ action: 'list' });
    expect(listed.body.backups).toEqual([{ id: first.body.backup.id, at: Date.now(), reason: 'open', mainCount: 4, v2Count: 2, parts: ['weddingGroups'], venueCount: 0 }]);
  });

  it('keeps the rest of the wedding too, and puts it back — undoably — without touching the guests', async () => {
    const wedding = {
      weddingContacts: guests(3), weddingContactsV2: [], weddingGuestStore: 'array',
      weddingVenues: [{ id: 'v1', name: 'Harbor Hall' }], weddingChecklist: { done: { a: true } },
      weddingBudgetPlan: { contributors: [{ id: 'c1', amount: 500 }] }, weddingGroups: ['Family'],
      weddingGmail: { email: 'me@x.com' }, reachOuts: [{ id: 'r' }],
    };
    docs.set('users/u1', wedding);
    const { backup } = (await call({ action: 'snapshot' })).body;
    expect(backup.parts).toEqual(['weddingBudgetPlan', 'weddingChecklist', 'weddingGroups', 'weddingVenues']);
    expect(backup.venueCount).toBe(1);
    const stored = backups()[0];
    expect(stored.rest.weddingGmail).toBeUndefined(); // personal, not the wedding's
    expect(stored.rest.reachOuts).toBeUndefined();
    expect(stored.rest.weddingContacts).toBeUndefined(); // the guests travel as main/v2

    // A change to venues alone is a new restore point.
    vi.setSystemTime(new Date('2026-11-26T17:00:00Z'));
    docs.set('users/u1', { ...docs.get('users/u1'), weddingVenues: [], weddingChecklist: { done: {} }, weddingCalendar: { events: [{ id: 'e' }] } });
    expect((await call({ action: 'snapshot' })).body.saved).toBe(true);

    vi.setSystemTime(new Date('2026-11-26T17:05:00Z'));
    const res = await call({ action: 'restoreRest', id: backup.id });
    expect(res.body.restored.sort()).toEqual(['weddingBudgetPlan', 'weddingChecklist', 'weddingGroups', 'weddingVenues']);
    const now = docs.get('users/u1');
    expect(now.weddingVenues).toEqual([{ id: 'v1', name: 'Harbor Hall' }]);
    expect(now.weddingChecklist).toEqual({ done: { a: true } });
    expect(now.weddingContacts).toEqual(guests(3));
    expect(now.weddingCalendar).toEqual({ events: [{ id: 'e' }] }); // added since: left alone
    expect(now.reachOuts).toEqual([{ id: 'r' }]);
    // What it replaced is still a restore point (here the 17:00 one already
    // held it, so no second copy), so the restore can be undone.
    expect(backups().some((x) => JSON.stringify(x.rest?.weddingVenues) === '[]' && x.rest?.weddingCalendar)).toBe(true);
  });

  it('downloads the wedding now, or any restore point, as one file', async () => {
    docs.set('users/u1', { weddingContacts: guests(2), weddingVenues: [{ id: 'v1' }], weddingGmail: { email: 'x' } });
    const now = await call({ action: 'download' });
    expect(now.body.filename).toBe('wedding-backup-2026-11-26.json');
    const file = JSON.parse(now.body.json);
    expect(file).toMatchObject({ kind: 'rally-wedding-backup', version: 1, reason: 'download' });
    expect(file.wedding).toEqual({ weddingContacts: guests(2), weddingContactsV2: [], weddingVenues: [{ id: 'v1' }] });
    const { backup } = (await call({ action: 'snapshot' })).body;
    const old = JSON.parse((await call({ action: 'download', id: backup.id })).body.json);
    expect(old.wedding.weddingVenues).toEqual([{ id: 'v1' }]);
    expect((await call({ action: 'download', id: 'gone' })).code).toBe(404);
  });

  it('a wedding too big for one document keeps its rest alongside, and still restores', async () => {
    const big = Array.from({ length: 3000 }, (_, i) => ({ id: `v${i}`, notes: 'x'.repeat(300) }));
    docs.set('users/u1', { weddingContacts: guests(2), weddingVenues: big });
    const { backup } = (await call({ action: 'snapshot' })).body;
    const head = backups()[0];
    expect(head.restIn).toBe('part');
    expect(head.rest).toBeUndefined();
    expect(docs.get(`weddingBackups/u1/snapshots/${backup.id}/parts/rest`).rest.weddingVenues).toHaveLength(3000);
    docs.set('users/u1', { ...docs.get('users/u1'), weddingVenues: [] });
    vi.setSystemTime(new Date('2026-11-26T16:00:00Z'));
    await call({ action: 'restoreRest', id: backup.id });
    expect(docs.get('users/u1').weddingVenues).toHaveLength(3000);
  });

  it('an old restore point with only guests says so instead of restoring nothing', async () => {
    docs.set('weddingBackups/u1/snapshots/old', { at: 1, main: guests(2), v2: [], mainCount: 2 });
    docs.set('users/u1', { weddingContacts: guests(2) });
    const res = await call({ action: 'restoreRest', id: 'old' });
    expect(res.code).toBe(400);
    expect(res.body.error).toMatch(/only has the guest list/);
  });

  it('restores a wiped list, keeps what it replaced, and leaves the rest of the document alone', async () => {
    docs.set('users/u1', { weddingContacts: guests(40), weddingContactsV2: guests(3, 'v'), weddingGroups: ['A'] });
    const { backup } = (await call({ action: 'snapshot' })).body;
    vi.setSystemTime(new Date('2026-11-26T15:20:00Z'));
    // The loss: the list replaced by a single guest.
    docs.set('users/u1', { ...docs.get('users/u1'), weddingContacts: guests(1, 'x') });

    const res = await call({ action: 'restore', id: backup.id, list: 'main' });
    expect(res.body).toEqual({ restored: 40, replaced: 1 });
    expect(docs.get('users/u1')).toEqual({ weddingContacts: guests(40), weddingContactsV2: guests(3, 'v'), weddingGroups: ['A'] });
    // The one-guest list is itself a restore point now, so the restore can be undone.
    const undo = backups().find((b) => b.reason === 'before-restore');
    expect(undo.main).toEqual(guests(1, 'x'));
  });

  it('restores the second version on its own', async () => {
    docs.set('users/u1', { weddingContacts: guests(5), weddingContactsV2: guests(3, 'v') });
    const { backup } = (await call({ action: 'snapshot' })).body;
    docs.set('users/u1', { weddingContacts: guests(6), weddingContactsV2: [] });
    await call({ action: 'restore', id: backup.id, list: 'v2' });
    expect(docs.get('users/u1')).toEqual({ weddingContacts: guests(6), weddingContactsV2: guests(3, 'v') });
  });

  it('refuses a restore that names no list, a missing restore point, or one with no guests', async () => {
    docs.set('users/u1', { weddingContacts: guests(5) });
    const { backup } = (await call({ action: 'snapshot' })).body;
    expect((await call({ action: 'restore', id: backup.id, list: 'nope' })).code).toBe(400);
    expect((await call({ action: 'restore', id: 'missing', list: 'main' })).code).toBe(404);
    expect((await call({ action: 'restore', id: backup.id, list: 'v2' })).code).toBe(400);
    expect(docs.get('users/u1').weddingContacts).toEqual(guests(5));
  });

  it('the daily run copies each account whose list changed, and nobody with no list', async () => {
    docs.set('users/u1', { weddingContacts: guests(4) });
    docs.set('users/u2', { name: 'No wedding' });
    const res = await call(undefined, { method: 'GET', auth: '' });
    expect(res.body.saved).toEqual([{ uid: 'u1', guests: 4 }]);
    expect(backups()[0].reason).toBe('daily');
    vi.setSystemTime(new Date('2026-11-27T15:00:00Z'));
    expect((await call(undefined, { method: 'GET', auth: '' })).body.saved).toEqual([]);
  });

  it('the daily run wants the cron secret when one is set', async () => {
    process.env.CRON_SECRET = 'shh';
    expect((await call(undefined, { method: 'GET', auth: 'Bearer wrong' })).code).toBe(401);
    expect((await call(undefined, { method: 'GET', auth: 'Bearer shh' })).code).toBe(200);
  });

  it('for an account on one document per guest: copies the documents, and a restore rewrites them', async () => {
    const put = (list) => list.forEach((g) => docs.set(`users/u1/weddingGuests/${g.id}`, g));
    // The array copy has gone wrong; the documents are the list.
    docs.set('users/u1', { weddingGuestStore: 'docs', weddingContacts: guests(2), weddingGroups: ['A'] });
    put(guests(40));
    const { backup } = (await call({ action: 'snapshot' })).body;
    expect(backup.mainCount).toBe(40);

    vi.setSystemTime(new Date('2026-11-26T15:20:00Z'));
    for (let i = 5; i < 40; i += 1) docs.delete(`users/u1/weddingGuests/g${i}`);
    put(guests(1, 'stray'));
    const res = await call({ action: 'restore', id: backup.id, list: 'main' });
    expect(res.body).toEqual({ restored: 40, replaced: 6 });
    const stored = [...docs.keys()].filter((k) => k.startsWith('users/u1/weddingGuests/'));
    expect(stored).toHaveLength(40);
    expect(docs.has('users/u1/weddingGuests/stray0')).toBe(false);
    expect(docs.get('users/u1/weddingGuests/g39')).toEqual({ id: 'g39', firstName: 'g39' });
    expect(docs.get('users/u1')).toEqual({ weddingGuestStore: 'docs', weddingContacts: guests(40), weddingGroups: ['A'] });
  });

  it('thins out old restore points as new ones are taken', async () => {
    const old = Date.parse('2026-11-10T08:00:00Z');
    docs.set('weddingBackups/u1/snapshots/a', { at: old, fingerprint: 'a', mainCount: 1 });
    docs.set('weddingBackups/u1/snapshots/b', { at: old + HOUR, fingerprint: 'b', mainCount: 2 });
    await takeSnapshot(db, 'u1', { weddingContacts: guests(3) }, 'daily');
    expect(backups().map((b) => b.id).sort()).toEqual(['auto1', 'b']);
  });
});

describe('emailed copies', () => {
  const wedding = () => ({ email: 'dan@example.com', weddingContacts: guests(3), weddingVenues: [{ id: 'v1', name: 'Harbor Hall' }], weddingGmail: { email: 'x' } });
  const daily = () => call(undefined, { method: 'GET', auth: '' });

  it('"Email me a copy" goes to the signed-in person’s own verified address, with the whole wedding attached', async () => {
    mailOn = true;
    docs.set('users/u1', wedding());
    tokenClaims = { email: 'Dan@Example.com', email_verified: true };
    const res = await call({ action: 'email' });
    expect(res.body).toEqual({ sent: true, to: 'dan@example.com' });
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('dan@example.com');
    expect(sent[0].subject).toBe('Rally wedding backup · 2026-11-26 · 3 guests, 1 venue');
    const file = JSON.parse(sent[0].attachments[0].content);
    expect(sent[0].attachments[0].filename).toBe('wedding-backup-2026-11-26.json');
    expect(file.wedding.weddingContacts).toEqual(guests(3));
    expect(file.wedding.weddingVenues).toEqual([{ id: 'v1', name: 'Harbor Hall' }]);
    expect(file.wedding.weddingGmail).toBeUndefined();
    expect(sent[0].html).toContain('Guest list: 3 guests');
  });

  it('an unverified sign-in address still gets its own copy — never one from the request', async () => {
    mailOn = true;
    docs.set('users/u1', wedding());
    tokenClaims = { email: 'dan@example.com', email_verified: false };
    const res = await call({ action: 'email', to: 'someone-else@example.com' });
    expect(res.body).toEqual({ sent: true, to: 'dan@example.com' });
    expect(sent.map((m) => m.to)).toEqual(['dan@example.com']);
  });

  it('says when there’s no address, email isn’t set up, or the send fails', async () => {
    docs.set('users/u1', wedding());
    tokenClaims = {};
    mailOn = true;
    expect((await call({ action: 'email' })).code).toBe(400);
    tokenClaims = { email: 'dan@example.com', email_verified: true };
    mailOn = false;
    expect((await call({ action: 'email' })).code).toBe(503);
    mailOn = true;
    mailResult = { ok: false, error: 'refused' };
    expect((await call({ action: 'email' })).code).toBe(502);
  });

  it('the daily run emails the owner the first time, then at most weekly and only when something changed', async () => {
    mailOn = true;
    docs.set('users/u1', wedding());
    await daily();
    expect(sent).toHaveLength(1);
    expect(sent[0].to).toBe('dan@example.com');
    expect(docs.get('weddingBackups/u1').emailedTo).toBe('dan@example.com');

    vi.setSystemTime(new Date('2026-11-28T15:00:00Z')); // two days on, changed: not yet
    docs.set('users/u1', { ...wedding(), weddingVenues: [] });
    await daily();
    expect(sent).toHaveLength(1);

    vi.setSystemTime(new Date('2026-12-04T15:00:00Z')); // a week on, changed: yes
    await daily();
    expect(sent).toHaveLength(2);

    vi.setSystemTime(new Date('2026-12-12T15:00:00Z')); // another week, unchanged: no
    await daily();
    expect(sent).toHaveLength(2);
  });

  it('a failed send is tried again the next day', async () => {
    mailOn = true;
    mailResult = { ok: false, error: 'boom' };
    docs.set('users/u1', wedding());
    await daily();
    expect(docs.get('weddingBackups/u1')).toBeUndefined();
    mailResult = { ok: true };
    vi.setSystemTime(new Date('2026-11-27T15:00:00Z'));
    await daily();
    expect(sent).toHaveLength(2);
    expect(docs.get('weddingBackups/u1').emailedAt).toBeTruthy();
  });

  it('nobody without a wedding gets one', async () => {
    mailOn = true;
    docs.set('users/u1', { email: 'someone@example.com', reachOuts: [] });
    await daily();
    expect(sent).toHaveLength(0);
  });
});
