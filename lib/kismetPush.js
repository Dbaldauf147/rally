// Rally → Kismet: sends a Kismet event's Rally-side edit back to Kismet.
//
// Called by api/kismet-push.js — straight after an edit in the app, and daily for anything an
// edit path didn't report. It only ever sends the event's CURRENT stored state, and only when that
// differs from what Kismet last wrote (`kismet.syncedHash`), so calling it twice, or for an event
// nobody edited, does nothing.
//
// Only copies that aren't over yet are sent. Correcting the notes on last year's copy is a change
// to the record, not to the event Kismet is still running.
//
// Kismet answers with its event's new revision, which is stored as `kismet.revision` along with
// the new fingerprint — so Kismet's own daily resend reads "unchanged" and nothing echoes back.
/* global process */
import { FieldValue } from 'firebase-admin/firestore';
import { kismetFieldsHash, kismetPayloadFrom, isNotOver, KISMET_APP_URL, DEFAULT_TIMEZONE } from './kismetEvent.js';

const TIMEOUT_MS = 8000;

export async function pushToKismet(snap, { now = new Date(), tz = DEFAULT_TIMEZONE, fetchImpl = fetch } = {}) {
  const data = snap.data() || {};
  if (data.source !== 'kismet') return { status: 'skipped', reason: 'not from Kismet' };
  if (!isNotOver(data, now, tz)) return { status: 'skipped', reason: 'past year' };
  const hash = kismetFieldsHash(data);
  // A copy written before fingerprints existed: take what's there as the baseline rather than
  // sending every old event back as though it had been edited.
  if (!data.kismet?.syncedHash) {
    await snap.ref.update({ 'kismet.syncedHash': hash });
    return { status: 'baseline' };
  }
  if (data.kismet.syncedHash === hash) return { status: 'unchanged' };

  const payload = kismetPayloadFrom(data, tz);
  if (!payload?.board || !payload.eventId || !payload.title) return { status: 'skipped', reason: 'incomplete' };
  const secret = process.env.RALLY_KISMET_SECRET;
  if (!secret) return { status: 'error', error: 'RALLY_KISMET_SECRET is not set' };

  const base = (process.env.KISMET_URL || KISMET_APP_URL).replace(/\/$/, '');
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
  try {
    const res = await fetchImpl(`${base}/api/rally-edit`, {
      method: 'POST',
      signal: ctl.signal,
      headers: { 'Content-Type': 'application/json', 'x-kismet-secret': secret },
      body: JSON.stringify(payload),
    });
    const body = await res.json().catch(() => ({}));
    if (res.status === 404) {
      // The event is gone from Kismet. Stop offering this edit; there's nothing to apply it to.
      await snap.ref.update({ 'kismet.syncedHash': hash, 'kismet.orphaned': true });
      return { status: 'orphaned' };
    }
    if (!res.ok) return { status: 'error', error: `Kismet answered ${res.status}: ${body.error || 'no reason given'}` };
    await snap.ref.update({
      'kismet.syncedHash': hash,
      'kismet.revision': Number(body.revision) || Date.now(),
      updatedAt: FieldValue.serverTimestamp(),
    });
    return { status: 'sent' };
  } catch (err) {
    return { status: 'error', error: err?.name === 'AbortError' ? "Kismet didn't answer in time" : `Couldn't reach Kismet: ${err?.message || err}` };
  } finally {
    clearTimeout(timer);
  }
}
