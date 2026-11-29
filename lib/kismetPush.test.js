/* global process */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('firebase-admin/firestore', () => ({ FieldValue: { serverTimestamp: () => 'SERVER_TS' } }));
const { pushToKismet } = await import('./kismetPush.js');
const { kismetFieldsHash, kismetPayloadFrom } = await import('./kismetEvent.js');

const ts = (iso) => ({ toDate: () => new Date(iso) });
const now = new Date('2026-11-29T15:00:00Z');
function snapOf(data) {
  const ref = { updates: [], update: async (u) => { ref.updates.push(u); } };
  return { id: 'r1', ref, data: () => data };
}
const base = () => ({
  source: 'kismet', title: 'Regatta', description: 'fenders', location: 'Norwalk',
  date: ts('2026-12-20T05:00:00Z'), endDate: null, allDay: true,
  kismet: { board: 'b', eventId: 'ev1', year: 2026, revision: 100 },
});
const synced = (over = {}) => { const d = { ...base(), ...over }; d.kismet = { ...d.kismet, syncedHash: kismetFieldsHash(base()) }; return d; };
const okFetch = (body = { ok: true, revision: 555 }, status = 200) =>
  vi.fn(async () => ({ ok: status < 300, status, json: async () => body }));

beforeEach(() => { process.env.RALLY_KISMET_SECRET = 's3cret'; delete process.env.KISMET_URL; });
afterEach(() => { delete process.env.RALLY_KISMET_SECRET; });

describe('kismetPayloadFrom', () => {
  it('turns Rally timestamps back into Kismet calendar dates and a clock time, on the boat\'s calendar', () => {
    expect(kismetPayloadFrom({ ...base(), date: ts('2026-12-27T14:30:00Z'), endDate: ts('2026-12-28T14:30:00Z'), allDay: false }))
      .toEqual({ board: 'b', eventId: 'ev1', title: 'Regatta', date: '2026-12-27', endDate: '2026-12-28', time: '09:30', place: 'Norwalk', notes: 'fenders' });
  });
  it('sends no time for an all-day event, and no end for a one-day one', () => {
    expect(kismetPayloadFrom(base())).toMatchObject({ date: '2026-12-20', endDate: '', time: '' });
  });
  it('reads a late-evening start as that evening, not the next UTC day', () => {
    expect(kismetPayloadFrom({ ...base(), date: ts('2026-12-21T02:00:00Z'), allDay: false })).toMatchObject({ date: '2026-12-20', time: '21:00' });
  });
});

describe('pushToKismet', () => {
  it('sends nothing when the shared fields are as Kismet wrote them', async () => {
    const f = okFetch();
    expect((await pushToKismet(snapOf(synced()), { now, fetchImpl: f })).status).toBe('unchanged');
    expect(f).not.toHaveBeenCalled();
  });

  it('sends an edit made here, then records Kismet\'s revision and the new fingerprint', async () => {
    const f = okFetch();
    const snap = snapOf(synced({ title: 'Regatta (renamed)', location: 'Block Island' }));
    expect((await pushToKismet(snap, { now, fetchImpl: f })).status).toBe('sent');
    const [url, init] = f.mock.calls[0];
    expect(url).toBe('https://kismet-sepia.vercel.app/api/rally-edit');
    expect(init.headers['x-kismet-secret']).toBe('s3cret');
    expect(JSON.parse(init.body)).toMatchObject({ board: 'b', eventId: 'ev1', title: 'Regatta (renamed)', place: 'Block Island', date: '2026-12-20' });
    expect(snap.ref.updates[0]).toMatchObject({
      'kismet.revision': 555, 'kismet.syncedHash': kismetFieldsHash({ ...base(), title: 'Regatta (renamed)', location: 'Block Island' }),
    });
  });

  it('never sends a past year', async () => {
    const f = okFetch();
    const r = await pushToKismet(snapOf(synced({ title: 'x', date: ts('2025-12-20T05:00:00Z') })), { now, fetchImpl: f });
    expect(r).toMatchObject({ status: 'skipped', reason: 'past year' });
    expect(f).not.toHaveBeenCalled();
  });

  it('takes an old copy with no fingerprint as the baseline instead of sending it', async () => {
    const f = okFetch();
    const snap = snapOf(base());
    expect((await pushToKismet(snap, { now, fetchImpl: f })).status).toBe('baseline');
    expect(f).not.toHaveBeenCalled();
    expect(snap.ref.updates[0]).toEqual({ 'kismet.syncedHash': kismetFieldsHash(base()) });
  });

  it('stops offering an edit for an event Kismet no longer has', async () => {
    const snap = snapOf(synced({ title: 'x' }));
    expect((await pushToKismet(snap, { now, fetchImpl: okFetch({ error: 'gone' }, 404) })).status).toBe('orphaned');
    expect(snap.ref.updates[0]['kismet.orphaned']).toBe(true);
  });

  it('leaves the fingerprint alone when Kismet can\'t take it, so the daily sweep retries', async () => {
    const snap = snapOf(synced({ title: 'x' }));
    const r = await pushToKismet(snap, { now, fetchImpl: okFetch({ error: 'down' }, 503) });
    expect(r.status).toBe('error');
    expect(snap.ref.updates).toEqual([]);
  });

  it('ignores events Rally made itself', async () => {
    expect((await pushToKismet(snapOf({ ...base(), source: undefined }), { now, fetchImpl: okFetch() })).status).toBe('skipped');
  });
});
