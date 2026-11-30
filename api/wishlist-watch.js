// Following Secret Santa wishlists (see src/lib/wishlistWatch.js).
//
//   • GET ?eventId=&me=   — which lists `me` follows on that event:
//                           { watching: [targetKey], canEmail }.
//   • POST { eventId, me, target, on } — follow (on: true) or stop following.
//   • GET (no eventId), Bearer CRON_SECRET — Vercel Cron, daily: email every
//     follower whose lists changed since they last heard, then remember the
//     lists as they now stand.
//
// No sign-in, like the wishlist page itself: a guest is whoever they tapped.
// What this guards is that only the event's own guests, with an email on the
// guest list, can follow, and that the follows themselves stay out of the
// event doc every guest can read (they'd hint at who drew whom). The
// collection has no client rules, so only this Admin SDK route touches it.
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { WATCH_COLLECTION, watchDocId, snapshotOf, checkWatch, planWatchDigest, wishlistUpdateEmail } from '../src/lib/wishlistWatch.js';
import { sendOne, mailConfigured } from '../lib/mailer.js';

if (!getApps().length) {
  const sa = JSON.parse(globalThis.process?.env?.FIREBASE_SERVICE_ACCOUNT || '{}');
  if (sa.project_id) initializeApp({ credential: cert(sa) });
}

const str = (v, n = 200) => String(v ?? '').slice(0, n);

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  let db;
  try {
    db = getFirestore();
  } catch {
    return res.status(503).json({ error: 'Updates aren’t set up on this deployment.' });
  }

  if (req.method === 'GET' && !req.query?.eventId) {
    const secret = globalThis.process?.env?.CRON_SECRET;
    if (!secret || req.headers.authorization !== `Bearer ${secret}`) return res.status(401).json({ error: 'Unauthorized' });
    return res.status(200).json(await sweep(db));
  }

  const src = req.method === 'GET' ? req.query : (req.body || {});
  const eventId = str(src.eventId);
  const me = str(src.me);
  if (!eventId || eventId.includes('/')) return res.status(400).json({ error: 'eventId required' });
  const snap = await db.collection('events').doc(eventId).get();
  if (!snap.exists) return res.status(404).json({ error: 'Event not found' });
  const event = snap.data();

  if (req.method === 'GET') {
    if (!me) return res.status(400).json({ error: 'me required' });
    const q = await db.collection(WATCH_COLLECTION).where('eventId', '==', eventId).where('watcher', '==', me).get();
    const canEmail = String(event.members?.[me]?.email || '').includes('@');
    return res.status(200).json({ watching: q.docs.map((d) => d.data().target), canEmail });
  }

  const target = str(src.target);
  const ref = db.collection(WATCH_COLLECTION).doc(watchDocId(eventId, me, target));
  if (src.on === false) {
    await ref.delete();
    return res.status(200).json({ watching: false });
  }
  if (!mailConfigured()) return res.status(503).json({ error: 'Email isn’t set up on this deployment.' });
  const check = checkWatch(event, me, target);
  if (!check.ok) return res.status(check.status).json({ error: check.error });
  // Already following: keep what they've already been told, or re-tapping
  // would swallow today's changes.
  const existing = await ref.get();
  if (!existing.exists) {
    await ref.set({
      eventId, watcher: me, target,
      seen: snapshotOf(event.wishlists?.[target]?.items),
      createdAt: FieldValue.serverTimestamp(),
    });
  }
  return res.status(200).json({ watching: true });
}

// The daily emails. Each follower gets one email covering every list they
// follow that changed; `seen` moves on only once that email has gone, so a
// failed send is retried the next day with everything in it.
async function sweep(db) {
  if (!mailConfigured()) return { skipped: 'no email provider' };
  const all = await db.collection(WATCH_COLLECTION).get();
  const byEvent = new Map();
  for (const d of all.docs) {
    const w = { id: d.id, ...d.data() };
    if (!byEvent.has(w.eventId)) byEvent.set(w.eventId, []);
    byEvent.get(w.eventId).push(w);
  }

  const out = { events: byEvent.size, sent: 0, failed: [], dropped: 0 };
  for (const [eventId, watches] of byEvent) {
    const snap = eventId ? await db.collection('events').doc(String(eventId)).get() : null;
    const event = snap?.exists ? snap.data() : null;
    const { mail, drop } = planWatchDigest(event, watches);
    // A deleted event, one whose exchange is switched off, or a guest no
    // longer on it takes those follows with it.
    for (const id of drop) await db.collection(WATCH_COLLECTION).doc(id).delete();
    out.dropped += drop.length;

    for (const m of mail) {
      const { subject, html } = wishlistUpdateEmail({ name: m.name, eventTitle: event.title, eventId, watcher: m.watcher, lists: m.lists });
      const r = await sendOne({ to: m.to, subject, html, fromName: 'Rally' });
      if (!r.ok) { out.failed.push({ eventId, watcher: m.watcher, error: r.error || 'send failed' }); continue; }
      out.sent += 1;
      const batch = db.batch();
      for (const id of m.watchIds) {
        batch.update(db.collection(WATCH_COLLECTION).doc(id), { seen: m.seen[id], sentAt: FieldValue.serverTimestamp() });
      }
      await batch.commit();
    }
  }
  return out;
}
