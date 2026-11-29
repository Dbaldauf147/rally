// Kismet's boat events, against an in-memory Firestore.
/* global process */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const docs = new Map();
let nextId = 0;
const refFor = (id) => ({
  id,
  update: async (patch) => { docs.set(id, { ...docs.get(id), ...patch }); },
});
const events = {
  where: (field, op, value) => ({
    limit: () => ({
      get: async () => {
        const hits = [...docs.entries()].filter(([, d]) => d[field] === value)
          .map(([id, d]) => ({ id, ref: refFor(id), data: () => d }));
        return { empty: hits.length === 0, docs: hits };
      },
    }),
  }),
  add: async (data) => { const id = `e${++nextId}`; docs.set(id, data); return { id }; },
};
const db = { collection: (name) => { if (name !== 'events') throw new Error(name); return events; } };

vi.mock('firebase-admin/app', () => ({ initializeApp: vi.fn(), cert: vi.fn(), getApps: () => [{ name: '[DEFAULT]' }], getApp: () => ({}) }));
vi.mock('firebase-admin/auth', () => ({
  getAuth: () => ({ getUserByEmail: async (e) => { if (e !== 'owner@x.test') throw new Error('no'); return { uid: 'u-owner', displayName: 'Owner' }; } }),
}));
vi.mock('firebase-admin/firestore', () => ({
  getFirestore: () => db,
  Timestamp: { fromDate: (d) => ({ iso: d.toISOString() }) },
  FieldValue: { serverTimestamp: () => 'SERVER_TS' },
}));

const { default: handler } = await import('./kismet-events.js');

const call = async (body, { secret = 's3cret', method = 'POST' } = {}) => {
  const res = { setHeader: vi.fn(), status(c) { res.code = c; return res; }, json(b) { res.body = b; return res; } };
  await handler({ method, headers: { 'x-kismet-secret': secret }, body }, res);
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

  it('keeps each year its own event', async () => {
    await call(launch);
    await call({ ...launch, externalId: 'kismet:b:ev1:2028', date: '2028-04-22', endDate: '2028-04-23', year: 2028 });
    expect(docs.size).toBe(2);
  });
});
