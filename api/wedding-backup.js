/* global process */
// Restore points for the wedding guest list.
//
// The guest list is one array on the user document (`weddingContacts`, and
// `weddingContactsV2` for the second version). One bad write replaces all of
// it, and Firestore keeps no history. This keeps dated copies somewhere the
// browser can't write — `weddingBackups/{uid}/snapshots`, reachable only
// through the Admin SDK here — so whatever a page does to the list, the
// copies survive it.
//
//   • GET  (Vercel Cron, daily) — a copy for every account whose list changed
//     since its last one.
//   • POST { action: 'snapshot' } — a copy now; the guest list page asks for
//     one when it opens (at most hourly).
//   • POST { action: 'list' } — the restore points, newest first.
//   • POST { action: 'restore', id, list: 'main' | 'v2' } — put that copy's
//     list back. The list as it stands is copied first, so a restore can be
//     undone the same way.
//   • POST { action: 'restoreRest', id } — put back everything else that copy
//     holds (venues, checklist, timeline, budget, calendar, settings…), the
//     same way: what's there now is copied first.
//   • POST { action: 'download', id? } — a restore point (or, with no id, the
//     wedding as it is now) as one file, to keep somewhere else.
//   • POST { action: 'email' } — that file, of the wedding as it is now, to
//     the address the caller signs in with. Never an address from the
//     request. (It needn't be verified: they can download the same file.)
//   • The daily run also emails the owner a copy: the first time, then at
//     most weekly and only when the wedding changed (weddingBackups/{uid}
//     .emailedAt / .emailedFingerprint).
//
// Each restore point holds the guest lists (`main`, `v2`) and, since this was
// added, the rest of the Wedding tab (`rest`). A wedding too big for one
// document keeps `rest` in snapshots/{id}/parts/rest instead.
//
// The copies are the wedding's, kept under its owner's uid: a wedding shared
// with someone (lib/weddingSpaceServer.js) has one set of restore points, and
// both of them see and use it.
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { fingerprint, shouldSnapshot, planPrune, backupSummary, restOf, backupFile, backupEmail, emailDue } from '../lib/weddingBackups.js';
import { sendOne, mailConfigured } from '../lib/mailer.js';
import { withGuestLists, replaceGuestList } from '../lib/weddingGuestRead.js';
import { weddingSpaceFor, verifiedEmail } from '../lib/weddingSpaceServer.js';

if (!getApps().length) {
  const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
  if (sa.project_id) initializeApp({ credential: cert(sa) });
}

const KEYS = { main: 'weddingContacts', v2: 'weddingContactsV2' };
const arr = (v) => (Array.isArray(v) ? v : []);
const snapshotsOf = (db, uid) => db.collection(`weddingBackups/${uid}/snapshots`);

const restPart = (db, uid, id) => snapshotsOf(db, uid).doc(id).collection('parts').doc('rest');
// Room left in a restore point's own document (Firestore's limit is 1 MiB).
const INLINE_LIMIT = 900_000;

// Without the guest arrays: enough to list and to decide, cheap to read.
async function summaries(db, uid) {
  const snap = await snapshotsOf(db, uid).select('at', 'reason', 'mainCount', 'v2Count', 'fingerprint', 'parts', 'venueCount').get();
  return snap.docs
    .map((d) => ({ ...backupSummary(d.id, d.data()), fingerprint: d.data()?.fingerprint || '' }))
    .sort((a, b) => b.at - a.at);
}

/* Takes a restore point of `data` (a user document) if one is due. Returns
   its summary, or null when the newest one already covers it. */
export async function takeSnapshot(db, uid, data, reason, now = Date.now()) {
  const main = arr(data?.[KEYS.main]);
  const v2 = arr(data?.[KEYS.v2]);
  const rest = restOf(data);
  const existing = await summaries(db, uid);
  if (!shouldSnapshot({ main, v2, rest, reason, latest: existing[0], now })) return null;
  const entry = {
    at: now, reason, fingerprint: fingerprint(main, v2, rest), main, v2, mainCount: main.length, v2Count: v2.length,
    parts: Object.keys(rest).sort(), venueCount: arr(rest.weddingVenues).length,
  };
  const ref = snapshotsOf(db, uid).doc();
  if (JSON.stringify({ ...entry, rest }).length <= INLINE_LIMIT) {
    await ref.set({ ...entry, rest });
  } else {
    // The rest goes first, so a restore point never lists parts it doesn't hold.
    await restPart(db, uid, ref.id).set({ rest });
    await ref.set({ ...entry, restIn: 'part' });
  }
  const drop = planPrune([...existing, { id: ref.id, at: now }], now);
  await Promise.all(drop.map(async (id) => {
    await restPart(db, uid, id).delete().catch(() => {});
    await snapshotsOf(db, uid).doc(id).delete().catch(() => {});
  }));
  return backupSummary(ref.id, entry);
}

/* A whole restore point: { at, reason, main, v2, rest }, or null. */
async function readSnapshot(db, uid, id) {
  const snap = await snapshotsOf(db, uid).doc(String(id)).get();
  if (!snap.exists) return null;
  const d = snap.data() || {};
  const rest = d.restIn === 'part' ? ((await restPart(db, uid, String(id)).get()).data()?.rest || {}) : (d.rest || {});
  return { at: d.at, reason: d.reason, main: arr(d.main), v2: arr(d.v2), rest };
}

/* Sends the wedding as it is (`data`, a wedding document with its guests) to
   `to`, as the backup file. Returns sendOne's { ok, error? }. */
async function emailCopy(to, data, why) {
  const main = arr(data?.[KEYS.main]);
  const v2 = arr(data?.[KEYS.v2]);
  const file = backupFile({ at: Date.now(), reason: why === 'asked' ? 'email' : 'weekly-email', main, v2, rest: restOf(data) });
  const { subject, html, filename } = backupEmail(file, { why });
  return sendOne({ to, subject, html, fromName: 'Rally Wedding', attachments: [{ filename, content: JSON.stringify(file, null, 1) }] });
}

async function daily(req, res, db) {
  // Vercel sends the project's CRON_SECRET as a bearer token when one is set.
  const secret = process.env.CRON_SECRET;
  if (secret && String(req.headers.authorization || '') !== `Bearer ${secret}`) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  const users = await db.collection('users').get();
  const results = [];
  for (const userDoc of users.docs) {
    try {
      // Each wedding once, through its owner ('' — not through the people it's shared with).
      const space = await weddingSpaceFor(db, userDoc.id, { email: '', userData: userDoc.data() || {} });
      const data = await withGuestLists(db, space.base, space.data);
      const made = await takeSnapshot(db, space.id, data, 'daily');
      const result = made ? { uid: userDoc.id, guests: made.mainCount } : null;
      // The owner's copy by email: their own account's address.
      const to = space.user?.email || space.data?.ownerEmail || '';
      const rest = restOf(data);
      const fp = fingerprint(data?.[KEYS.main], data?.[KEYS.v2], rest);
      const hasWedding = arr(data?.[KEYS.main]).length || Object.keys(rest).length;
      const metaRef = db.doc(`weddingBackups/${space.id}`);
      if (hasWedding && to && mailConfigured() && emailDue({ meta: (await metaRef.get()).data(), fingerprint: fp })) {
        const sent = await emailCopy(to, data, 'weekly');
        if (sent.ok) await metaRef.set({ emailedAt: Date.now(), emailedFingerprint: fp, emailedTo: to }, { merge: true });
        else console.error('Wedding backup email failed for', userDoc.id, sent.error);
        results.push({ ...(result || { uid: userDoc.id }), emailed: !!sent.ok });
      } else if (result) results.push(result);
    } catch (err) {
      console.error('Wedding backup failed for', userDoc.id, err);
      results.push({ uid: userDoc.id, error: err.message });
    }
  }
  return res.status(200).json({ ok: true, saved: results });
}

export default async function handler(req, res) {
  if (req.method !== 'POST' && req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  if (!getApps().length) return res.status(500).json({ error: 'Server is missing FIREBASE_SERVICE_ACCOUNT' });
  const db = getFirestore();
  if (req.method === 'GET') return daily(req, res, db);

  let caller;
  let email = '';
  // The address the caller signs in with, verified or not: where "Email me a
  // copy" goes. Unlike `email`, it never decides whose wedding they can
  // reach — only where a copy of the one they can already download is sent.
  let signInEmail = '';
  try {
    const token = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
    const decoded = await getAuth().verifyIdToken(token);
    caller = decoded.uid;
    email = verifiedEmail(decoded);
    signInEmail = String(decoded.email || '').trim().toLowerCase();
  } catch {
    return res.status(401).json({ error: 'Sign in again' });
  }

  const { action, id, list } = req.body || {};
  // The wedding this person works on: its restore points are kept under its id.
  const space = await weddingSpaceFor(db, caller, { email });
  const uid = space.id;
  const current = async () => withGuestLists(db, space.base, (await space.ref.get()).data() || {});
  const strip = (b) => { const { fingerprint: _f, ...rest } = b; return rest; };

  try {
    if (action === 'list') {
      return res.status(200).json({ backups: (await summaries(db, uid)).map(strip) });
    }

    if (action === 'snapshot') {
      const made = await takeSnapshot(db, uid, await current(), 'open');
      return res.status(200).json({ saved: !!made, backup: made });
    }

    if (action === 'restore') {
      const key = KEYS[list];
      if (!key || !id) return res.status(400).json({ error: 'Which restore point, and which list?' });
      const snap = await snapshotsOf(db, uid).doc(String(id)).get();
      if (!snap.exists) return res.status(404).json({ error: 'That restore point is gone' });
      const guests = arr(snap.data()?.[list]);
      if (!guests.length) return res.status(400).json({ error: 'That restore point has no guests on this list' });
      // What's there now is copied first, so this can be undone.
      const before = await current();
      await takeSnapshot(db, uid, before, 'before-restore');
      await replaceGuestList(db, space.base, before, key, guests);
      return res.status(200).json({ restored: guests.length, replaced: arr(before[key]).length });
    }

    if (action === 'download') {
      let file;
      if (id) {
        const b = await readSnapshot(db, uid, id);
        if (!b) return res.status(404).json({ error: 'That restore point is gone' });
        file = backupFile(b);
      } else {
        const now = await current();
        file = backupFile({ at: Date.now(), reason: 'download', main: now[KEYS.main], v2: now[KEYS.v2], rest: restOf(now) });
      }
      const day = file.savedAt.slice(0, 10);
      return res.status(200).json({ filename: `wedding-backup-${day}.json`, json: JSON.stringify(file, null, 1) });
    }

    if (action === 'email') {
      if (!signInEmail) return res.status(400).json({ error: 'Your account has no email address to send it to' });
      if (!mailConfigured()) return res.status(503).json({ error: 'Email isn’t set up on this deployment' });
      const sent = await emailCopy(signInEmail, await current(), 'asked');
      if (!sent.ok) return res.status(502).json({ error: `The email didn’t go: ${sent.error || 'send failed'}` });
      return res.status(200).json({ sent: true, to: signInEmail });
    }

    if (action === 'restoreRest') {
      if (!id) return res.status(400).json({ error: 'Which restore point?' });
      const b = await readSnapshot(db, uid, id);
      if (!b) return res.status(404).json({ error: 'That restore point is gone' });
      const keys = Object.keys(b.rest);
      if (!keys.length) return res.status(400).json({ error: 'That restore point is from before the rest of the wedding was kept — it only has the guest list' });
      // What's there now is copied first, so this can be undone.
      await takeSnapshot(db, uid, await current(), 'before-restore');
      // Each part replaced whole; anything added since that copy (a part it
      // doesn't have) is left alone.
      await space.ref.set(b.rest, { mergeFields: keys });
      return res.status(200).json({ restored: keys });
    }

    return res.status(400).json({ error: 'Unknown action' });
  } catch (err) {
    console.error('wedding-backup', action, err);
    return res.status(500).json({ error: err.message || 'Something went wrong' });
  }
}
