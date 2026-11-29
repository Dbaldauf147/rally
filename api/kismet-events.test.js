// Kismet's boat events, against an in-memory Firestore.
/* global process */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const docs = new Map();
let nextId = 0;
const refFor = (id) => ({
  id,
  update: async (patch) => { docs.set(id, { ...docs.get(id), ...patch }); },
  delete: async () => { docs.delete(id); },
});
const at = (obj, path) => path.split('.').reduce((o, k) => o?.[k], obj);
// where() chains, on dotted paths, like Firestore's equality filters.
const queryOf = (filters) => {
  const run = async () => {
    const hits = [...docs.entries()].filter(([, d]) => filters.every(([f, v]) => at(d, f) === v))
      .map(([id, d]) => ({ id, ref: refFor(id), data: () => d }));
    return { empty: hits.length === 0, docs: hits };
  };
  return { where: (f, _op, v) => queryOf([...filters, [f, v]]), limit: () => ({ get: run }), get: run };
};
const events = {
  where: (f, op, v) => queryOf([[f, v]]),
  add: async (data) => { const id = `e${++nextId}`; docs.set(id, data); return { id }; },
};
const db = { collection: (name) => { if (name !== 'events') throw new Error(name); return events; } };

vi.mock('firebase-admin/app', () => ({ initializeApp: vi.fn(), cert: vi.fn(), getApps: () => [{ name: '[DEFAULT]' }], getApp: () => ({}) }));
vi.mock('firebase-admin/auth', () => ({
  getAuth: () => ({ getUserByEmail: async (e) => { if (e !== 'owner@x.test') throw new Error('no'); return { uid: 'u-owner', displayName: 'Owner' }; } }),
}));
vi.mock('firebase-admin/firestore', () => ({
  getFirestore: () => db,
  Timestamp: { fromDate: (d) => ({ iso: d.toISOString(), toDate: () => d }) },
  FieldValue: { serverTimestamp: () => 'SERVER_TS' },
}));

const { default: handler } = await import('./kismet-events.js');

const call = async (body, { secret = 's3cret', method = 'POST', query = {} } = {}) => {
  const res = { setHeader: vi.fn(), status(c) { res.code = c; return res; }, json(b) { res.body = b; return res; } };
  await handler({ method, headers: { 'x-kismet-secret': secret }, body, query }, res);
  return res;
};
const launch = { externalId: 'kismet:b:ev1:2027', title: 'Spring launch', date: '2027-04-24', endDate: '2027-04-25',
  place: 'Norwalk', notes: 'fenders', board: 'b', eventId: 'ev1', year: 2027, revision: 100 };

beforeEach(() => {
  docs.clear(); nextId = 0;
  process.env.RALLY_KISMET_SECRET = 's3cret';
  process.env.RALLY_OWNER_EMAIL = 'owner@x.test';
});
afterEach(() => { delete process.env.RALLY_KISMET_SECRET; delete process.env.RALLY_OWNER_EMAIL; });

describe('POST /api/kismet-events', () => {
  it('refuses a wrong secret, and says when none is configured', async () => {
    expect((await call(launch, { secret: 'nope' })).code).toBe(401);
    delete process.env.RALLY_KISMET_SECRET;
    expect((await call(launch)).code).toBe(503);
  });

  it('answers 405 to anything but POST', async () => {
    expect((await call(launch, { method: 'GET' })).code).toBe(405);
  });

  it('refuses a malformed event with a 400', async () => {
    const res = await call({ ...launch, date: 'soon' });
    expect(res.code).toBe(400);
    expect(docs.size).toBe(0);
  });

  it('creates an event shaped like one made in the app, owned by the owner', async () => {
    const res = await call(launch);
    expect(res.code).toBe(200);
    expect(res.body).toMatchObject({ id: 'e1', status: 'created', url: 'https://rally-seven-theta.vercel.app/event/e1' });
    const d = docs.get('e1');
    expect(d).toMatchObject({
      title: 'Spring launch', location: 'Norwalk', description: 'fenders', allDay: true, dateTBD: false,
      date: { iso: '2027-04-24T04:00:00.000Z' }, endDate: { iso: '2027-04-25T04:00:00.000Z' },
      createdBy: 'u-owner', memberUids: ['u-owner'], visibility: 'private', source: 'kismet', stage: 'finalized',
      externalId: 'kismet:b:ev1:2027', kismet: { board: 'b', eventId: 'ev1', year: 2027, revision: 100 },
    });
    expect(d.members['u-owner']).toEqual({ role: 'owner', rsvp: 'yes', name: 'Owner' });
    // The fingerprint of what Kismet wrote, as a later read of the stored doc hashes it — so an
    // untouched event never reads as edited here.
    const { kismetFieldsHash } = await import('../lib/kismetEvent.js');
    expect(d.kismet.syncedHash).toBe(kismetFieldsHash({ ...d, date: new Date(d.date.iso), endDate: new Date(d.endDate.iso) }));
    expect(d.shareToken).toMatch(/^[0-9a-f]{12}$/);
  });

  it('keys an owner with no account by email, the way Rally keys any such member', async () => {
    process.env.RALLY_OWNER_EMAIL = 'new.person@x.test';
    await call(launch);
    expect(docs.get('e1').memberUids).toEqual(['new_person_x_test']);
  });

  it('is idempotent: the daily resend leaves the event, and Rally-side edits, alone', async () => {
    await call(launch);
    docs.set('e1', { ...docs.get('e1'), title: 'Renamed in Rally', cancelled: true });
    const res = await call(launch);
    expect(res.body.status).toBe('unchanged');
    expect(docs.size).toBe(1);
    expect(docs.get('e1').title).toBe('Renamed in Rally');
  });

  it('takes a newer Kismet edit, without touching members or a cancellation', async () => {
    await call(launch);
    docs.set('e1', { ...docs.get('e1'), cancelled: true, members: { 'u-owner': { rsvp: 'yes' }, g: { rsvp: 'no' } } });
    const res = await call({ ...launch, title: 'Launch (moved)', date: '2027-05-01', endDate: '', time: '10:00', revision: 200 });
    expect(res.body.status).toBe('updated');
    const d = docs.get('e1');
    expect(d).toMatchObject({ title: 'Launch (moved)', allDay: false, date: { iso: '2027-05-01T14:00:00.000Z' }, endDate: null, cancelled: true });
    expect(Object.keys(d.members)).toEqual(['u-owner', 'g']);
  });

  it('repairs an event made before stage was set, and nothing else, on the daily resend', async () => {
    await call(launch);
    const { stage: _drop, ...noStage } = docs.get('e1');
    docs.set('e1', { ...noStage, title: 'Renamed in Rally' });
    const res = await call(launch);
    expect(res.body.status).toBe('updated');
    expect(docs.get('e1')).toMatchObject({ stage: 'finalized', title: 'Renamed in Rally' });
    expect((await call(launch)).body.status).toBe('unchanged');
  });

  it('keeps each year its own event once the earlier year is over', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2027-01-10T15:00:00Z'));
    await call(launch);
    vi.setSystemTime(new Date('2027-05-01T15:00:00Z'));   // 2027's launch is over; the cron sends 2028
    const res = await call({ ...launch, externalId: 'kismet:b:ev1:2028', date: '2028-04-22', endDate: '2028-04-23', year: 2028 });
    vi.useRealTimers();
    expect(res.body.status).toBe('created');
    expect(docs.size).toBe(2);
  });

  describe('an edit in Kismet that moves the event across a year', () => {
    beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2026-11-29T15:00:00Z')); });
    afterEach(() => { vi.useRealTimers(); });
    const ev = { externalId: 'kismet:b:ev1:2026', title: 'Regatta', date: '2026-12-27', board: 'b', eventId: 'ev1', year: 2026, revision: 100 };

    it('moves the upcoming copy instead of making a second one, keeping its RSVPs', async () => {
      await call(ev);
      docs.set('e1', { ...docs.get('e1'), members: { 'u-owner': { rsvp: 'yes' }, guest: { rsvp: 'yes' } } });
      // Moved to Nov 1, already past this year, so Kismet's next occurrence is 2027's.
      const res = await call({ ...ev, externalId: 'kismet:b:ev1:2027', date: '2027-11-01', year: 2027, revision: 200 });
      expect(res.body).toMatchObject({ id: 'e1', status: 'moved', removedDuplicates: 0 });
      expect(docs.size).toBe(1);
      expect(docs.get('e1')).toMatchObject({ externalId: 'kismet:b:ev1:2027', date: { iso: '2027-11-01T04:00:00.000Z' }, kismet: { year: 2027 } });
      expect(Object.keys(docs.get('e1').members)).toEqual(['u-owner', 'guest']);
      // ...and back again.
      const back = await call({ ...ev, date: '2026-12-30', revision: 300 });
      expect(back.body).toMatchObject({ id: 'e1', status: 'moved' });
      expect(docs.size).toBe(1);
      expect(docs.get('e1').externalId).toBe('kismet:b:ev1:2026');
    });

    it('cleans up a duplicate the old behaviour left behind, on the next send', async () => {
      docs.set('stale', { source: 'kismet', externalId: 'kismet:b:ev1:2026', kismet: { board: 'b', eventId: 'ev1', year: 2026, revision: 100 },
        date: { toDate: () => new Date('2026-12-27T05:00:00Z') }, title: 'Regatta', stage: 'finalized' });
      docs.set('current', { source: 'kismet', externalId: 'kismet:b:ev1:2027', kismet: { board: 'b', eventId: 'ev1', year: 2027, revision: 200 },
        date: { toDate: () => new Date('2027-11-01T04:00:00Z') }, title: 'Regatta', stage: 'finalized' });
      const res = await call({ ...ev, externalId: 'kismet:b:ev1:2027', date: '2027-11-01', year: 2027, revision: 200 });
      expect(res.body).toMatchObject({ id: 'current', status: 'unchanged', removedDuplicates: 1 });
      expect([...docs.keys()]).toEqual(['current']);
    });

    it('never moves or removes a past year, another event, or another board', async () => {
      const past = { source: 'kismet', externalId: 'kismet:b:ev1:2025', kismet: { board: 'b', eventId: 'ev1', year: 2025, revision: 1 },
        date: { toDate: () => new Date('2025-12-27T05:00:00Z') }, title: 'Regatta 2025' };
      docs.set('past', past);
      docs.set('otherEvent', { ...past, externalId: 'kismet:b:ev2:2026', kismet: { board: 'b', eventId: 'ev2' }, date: { toDate: () => new Date('2026-12-28T05:00:00Z') } });
      docs.set('otherBoard', { ...past, externalId: 'kismet:c:ev1:2026', kismet: { board: 'c', eventId: 'ev1' }, date: { toDate: () => new Date('2026-12-28T05:00:00Z') } });
      const res = await call(ev);
      expect(res.body.status).toBe('created');
      expect(docs.get('past').title).toBe('Regatta 2025');
      expect([...docs.keys()].sort()).toEqual(['e1', 'otherBoard', 'otherEvent', 'past']);
    });
  });

  describe('DELETE — the event was deleted in Kismet', () => {
    const del = (query, opts = {}) => call(undefined, { method: 'DELETE', query, ...opts });
    const ts = (iso) => ({ toDate: () => new Date(iso) });
    beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(new Date('2027-06-13T15:00:00Z')); });
    afterEach(() => { vi.useRealTimers(); });
    const seed = (id, over) => docs.set(id, { source: 'kismet', kismet: { board: 'b', eventId: 'ev1' }, ...over });

    it('removes the copies that are still to come, and keeps past years', async () => {
      seed('past', { date: ts('2026-06-12T04:00:00Z'), endDate: ts('2026-06-13T04:00:00Z') });
      seed('now', { date: ts('2027-06-12T04:00:00Z'), endDate: ts('2027-06-13T04:00:00Z') }); // last day is today
      seed('next', { date: ts('2028-06-10T04:00:00Z'), endDate: null });
      const res = await del({ board: 'b', eventId: 'ev1' });
      expect(res.code).toBe(200);
      expect(res.body).toEqual({ deleted: ['now', 'next'], kept: 1 });
      expect([...docs.keys()]).toEqual(['past']);
    });

    it("never touches another board's or another event's copies, or an event Rally made itself", async () => {
      seed('mine', { date: ts('2027-12-01T05:00:00Z') });
      seed('otherEvent', { kismet: { board: 'b', eventId: 'ev2' }, date: ts('2027-12-01T05:00:00Z') });
      seed('otherBoard', { kismet: { board: 'c', eventId: 'ev1' }, date: ts('2027-12-01T05:00:00Z') });
      seed('handMade', { source: undefined, date: ts('2027-12-01T05:00:00Z') });
      const res = await del({ board: 'b', eventId: 'ev1' });
      expect(res.body.deleted).toEqual(['mine']);
      expect([...docs.keys()].sort()).toEqual(['handMade', 'otherBoard', 'otherEvent']);
    });

    it('answers 200 when there is nothing left, so a retry settles', async () => {
      expect((await del({ board: 'b', eventId: 'gone' })).body).toEqual({ deleted: [], kept: 0 });
    });

    it('needs the secret and both ids', async () => {
      expect((await del({ board: 'b', eventId: 'ev1' }, { secret: 'nope' })).code).toBe(401);
      expect((await del({ board: 'b' })).code).toBe(400);
      expect((await del({ board: '../../x', eventId: '' })).code).toBe(400);
    });
  });
});
