// Following Secret Santa wishlists (see src/lib/wishlistWatch.js).
//
//   • POST { eventId, me, target, on: true }  — follow. Answers { watching: true, token }:
//                                               the token is the follow's own secret, kept by
//                                               the follower's browser, and needed to stop it.
//   • POST { token, on: false }               — stop the follow that token belongs to.
//   • GET ?unsubscribe=<token>                — the same, from the link in the email.
//   • POST { eventId, target, notify: true }  — `target`'s list just changed (the wishlist page
//                                               sends this after its owner adds a gift): email
//                                               that list's followers what was added, now.
//                                               Always answers { ok: true }, followers or not.
//   • GET (nothing else), Bearer CRON_SECRET  — Vercel Cron, daily: email every follower
//                                               whose lists changed since they last heard.
//
// Nobody can find out who follows whom — not other guests, and not the person
// being followed. There is deliberately no way to *read* follows: no status
// call, nothing on the event doc (which every guest can read), and the
// collection has no client rules, so only this Admin SDK route touches it.
// Following answers the same whether or not the follow already existed, and
// stopping one needs its token, not a guest's name, so neither can be used to
// probe. The page (no sign-in) remembers your own follows in your browser.
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore, FieldValue } from 'firebase-admin/firestore';
import { randomBytes } from 'node:crypto';
import { WATCH_COLLECTION, watchDocId, snapshotOf, checkWatch, planWatchDigest, planListNotify, wishlistUpdateEmail } from '../src/lib/wishlistWatch.js';
import { sendOne, mailConfigured } from '../lib/mailer.js';

if (!getApps().length) {
  const sa = JSON.parse(globalThis.process?.env?.FIREBASE_SERVICE_ACCOUNT || '{}');
  if (sa.project_id) initializeApp({ credential: cert(sa) });
}

const str = (v, n = 200) => String(v ?? '').slice(0, n);
const newToken = () => randomBytes(18).toString('base64url');
const validToken = (t) => /^[A-Za-z0-9_-]{20,64}$/.test(t);

async function stopByToken(db, token) {
  if (!validToken(token)) return 0;
  const q = await db.collection(WATCH_COLLECTION).where('token', '==', token).get();
  for (const d of q.docs) await db.collection(WATCH_COLLECTION).doc(d.id).delete();
  return q.docs.length;
}

const page = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head>
<body style="margin:0;min-height:100vh;display:flex;align-items:center;justify-content:center;background:#0b3d2e;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;padding:1rem;box-sizing:border-box;">
<div style="max-width:420px;background:#fffaf0;border-radius:16px;padding:2rem;text-align:center;color:#2b2118;">
<div style="font-size:2rem;">🔕</div><h1 style="font-family:Georgia,serif;color:#7f1d1d;font-size:1.3rem;">${title}</h1><p style="color:#7a6a58;">${body}</p></div></body></html>`;

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') return res.status(405).json({ error: 'Method not allowed' });
  let db;
  try {
    db = getFirestore();
  } catch {
    return res.status(503).json({ error: 'Updates aren’t set up on this deployment.' });
  }

  if (req.method === 'GET') {
    if (req.query?.unsubscribe !== undefined) {
      await stopByToken(db, str(req.query.unsubscribe, 100));
      // The same page whether or not there was anything to stop.
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.status(200).send(page('Updates stopped', 'You won’t get any more emails about that wishlist. You can follow it again from the wishlist page any time.'));
    }
    const secret = globalThis.process?.env?.CRON_SECRET;
    if (!secret || req.headers.authorization !== `Bearer ${secret}`) return res.status(401).json({ error: 'Unauthorized' });
    return res.status(200).json(await sweep(db));
  }

  const src = req.body || {};
  if (src.notify === true) {
    const eventId = str(src.eventId);
    const target = str(src.target);
    // The same answer whatever happened, so it can't be used to learn whether a list has followers.
    if (eventId && !eventId.includes('/') && target) {
      try {
        await notifyList(db, eventId, target);
      } catch (err) {
        console.error('wishlist-watch notify', err);
      }
    }
    return res.status(200).json({ ok: true });
  }
  if (src.on === false) {
    await stopByToken(db, str(src.token, 100));
    return res.status(200).json({ watching: false });
  }

  const eventId = str(src.eventId);
  const me = str(src.me);
  const target = str(src.target);
  if (!eventId || eventId.includes('/')) return res.status(400).json({ error: 'eventId required' });
  const snap = await db.collection('events').doc(eventId).get();
  if (!snap.exists) return res.status(404).json({ error: 'Event not found' });
  const event = snap.data();
  if (!mailConfigured()) return res.status(503).json({ error: 'Email isn’t set up on this deployment.' });
  const check = checkWatch(event, me, target);
  if (!check.ok) return res.status(check.status).json({ error: check.error });

  // Already following (another device, or a cleared browser): keep what
  // they've been told, or re-tapping would swallow today's changes, and hand
  // back its token so this browser can stop it too.
  const ref = db.collection(WATCH_COLLECTION).doc(watchDocId(eventId, me, target));
  const existing = await ref.get();
  let token = existing.exists ? existing.data().token : null;
  if (!existing.exists) {
    token = newToken();
    await ref.set({
      eventId, watcher: me, target, token,
      seen: snapshotOf(event.wishlists?.[target]?.items),
      createdAt: FieldValue.serverTimestamp(),
    });
  } else if (!validToken(token || '')) {
    token = newToken();
    await ref.update({ token });
  }
  return res.status(200).json({ watching: true, token });
}

// Emails sent the moment a list gains something (see planListNotify). Only
// this list's follows move on — a follower's other lists keep their changes
// for the daily email.
async function notifyList(db, eventId, target) {
  if (!mailConfigured()) return;
  const q = await db.collection(WATCH_COLLECTION).where('eventId', '==', eventId).get();
  const watches = q.docs.map((d) => ({ id: d.id, ...d.data() })).filter((w) => w.target === target && validToken(w.token || ''));
  if (!watches.length) return;
  const snap = await db.collection('events').doc(eventId).get();
  const event = snap.exists ? snap.data() : null;
  const { mail } = planListNotify(event, watches, target);
  for (const m of mail) {
    const { subject, html } = wishlistUpdateEmail({ name: m.name, eventTitle: event.title, eventId, watcher: m.watcher, lists: m.lists, instant: true });
    const r = await sendOne({ to: m.to, subject, html, fromName: 'Rally' });
    if (!r.ok) continue; // the daily sweep tries again
    const batch = db.batch();
    for (const id of m.watchIds) {
      batch.update(db.collection(WATCH_COLLECTION).doc(id), { seen: m.seen[id], sentAt: FieldValue.serverTimestamp(), notifiedAt: Date.now() });
    }
    await batch.commit();
  }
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
    // Follows from before tokens existed get one, for their stop link.
    if (!validToken(w.token || '')) {
      w.token = newToken();
      await db.collection(WATCH_COLLECTION).doc(d.id).update({ token: w.token });
    }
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
      if (!r.ok) { out.failed.push({ eventId, error: r.error || 'send failed' }); continue; }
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
