/* global process */
// The scheduled Christmas gift email: the owner's gift list from the Gifts tab
// (who they're buying for, what they've got, the ideas for the rest), mailed
// to their own address on the schedule they set on that tab.
//
//   • GET  (Vercel Cron, 12:00 and 13:00 UTC) — sends to each user whose
//     `giftEmail` is due (src/lib/giftEmail.js giftEmailDue), once a day.
//   • POST { uid, preview: true } — returns the HTML without sending.
//   • POST { uid } — "send one to me now", to the account's own address only.
//
// Nothing goes out when there is no coming event with Secret Santa names
// drawn, so the email stops on its own once Christmas has passed.
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { sendOne, mailConfigured } from '../lib/mailer.js';
import { secretSantaGifts } from '../src/lib/giftDigest.js';
import { buildGiftEmail, giftEmailDue, giftEmailDateKey, giftEmailScheduleText } from '../src/lib/giftEmail.js';
import { cleanGiftEmail } from '../src/lib/gifts.js';

if (!getApps().length) {
  const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
  if (sa.project_id) initializeApp({ credential: cert(sa) });
}

const APP_URL = 'https://rally-seven-theta.vercel.app';

// The day in the owner's timezone, as a local-midnight Date for secretSantaGifts.
function todayIn(tz, now) {
  const [y, m, d] = giftEmailDateKey(now, tz).split('-').map(Number);
  return new Date(y, m - 1, d);
}

async function buildFor(db, uid, userData, now) {
  const email = (await getAuth().getUser(uid).catch(() => null))?.email || '';
  const emailKey = email.toLowerCase().replace(/[.@#$/[\]]/g, '_');
  const eventsCol = db.collection('events');
  const queries = [
    eventsCol.where('createdBy', '==', uid).get(),
    eventsCol.where('memberUids', 'array-contains', uid).get(),
  ];
  if (emailKey) queries.push(eventsCol.where('memberUids', 'array-contains', emailKey).get());
  const byId = new Map();
  for (const snap of await Promise.all(queries)) {
    for (const d of snap.docs) byId.set(d.id, { id: d.id, ...d.data() });
  }
  const events = [...byId.values()].filter((e) => e.secretSanta?.enabled === true);
  const cfg = cleanGiftEmail(userData.giftEmail);
  let groups = [];
  if (events.length) {
    const friendsSnap = await db.collection('users').doc(uid).collection('friends').get();
    groups = secretSantaGifts({
      events,
      userDoc: userData,
      friends: friendsSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
      me: { uid, email },
      today: todayIn(cfg.timezone, now),
    });
  }
  return { email, cfg, built: buildGiftEmail(groups, { appUrl: APP_URL, schedule: giftEmailScheduleText(cfg) }) };
}

export default async function handler(req, res) {
  if (req.method !== 'GET' && req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  let db;
  try {
    db = getFirestore();
  } catch {
    return res.status(200).json({ skipped: true, reason: 'Firebase Admin not configured.' });
  }
  const now = new Date();

  if (req.method === 'POST') {
    const uid = typeof req.body?.uid === 'string' ? req.body.uid : '';
    if (!uid) return res.status(400).json({ error: 'uid required' });
    try {
      const snap = await db.collection('users').doc(uid).get();
      if (!snap.exists) return res.status(404).json({ error: 'user not found' });
      const { email, built } = await buildFor(db, uid, snap.data(), now);
      if (!built) return res.status(200).json({ skipped: 'there’s no coming event with Secret Santa names drawn' });
      if (req.body?.preview) return res.status(200).json({ subject: built.subject, html: built.html });
      if (!mailConfigured()) return res.status(200).json({ skipped: 'no email provider is configured' });
      // Only ever the account's own address — never one out of the request.
      if (!email) return res.status(200).json({ skipped: 'no address on your account' });
      const mail = await sendOne({ to: email, subject: built.subject, html: built.html, fromName: 'Rally' });
      if (!mail.ok) return res.status(502).json({ error: mail.error });
      return res.status(200).json({ sent: 1, sentTo: [email] });
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  }

  if (!mailConfigured()) {
    return res.status(200).json({ skipped: true, reason: 'No email provider configured' });
  }

  const results = [];
  try {
    const users = await db.collection('users').where('giftEmail.enabled', '==', true).get();
    for (const userDoc of users.docs) {
      const data = userDoc.data();
      if (!giftEmailDue(data.giftEmail, now)) continue;
      try {
        const { email, cfg, built } = await buildFor(db, userDoc.id, data, now);
        const dayKey = giftEmailDateKey(now, cfg.timezone);
        if (!built || !email) {
          results.push({ uid: userDoc.id, skipped: !built ? 'nothing to send' : 'no address' });
          continue;
        }
        const mail = await sendOne({ to: email, subject: built.subject, html: built.html, fromName: 'Rally' });
        if (mail.ok) await userDoc.ref.set({ giftEmail: { lastSentDate: dayKey } }, { merge: true });
        results.push({ uid: userDoc.id, sent: mail.ok, error: mail.error });
      } catch (err) {
        results.push({ uid: userDoc.id, error: err.message });
      }
    }
    return res.status(200).json({ results });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
