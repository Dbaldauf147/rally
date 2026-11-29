// Sends Rally-side edits of Kismet events back to Kismet — see lib/kismetPush.js.
//
//   POST { id }   one event, right after it was edited in the app. No sign-in needed: it only
//                 sends the event's own stored state, and only if that changed since Kismet last
//                 wrote it, so the worst a stranger can do is ask for a no-op.
//   GET           the daily sweep (Vercel Cron, Bearer CRON_SECRET): every upcoming Kismet event,
//                 for edits made by a path that didn't call POST, or a POST that failed.
/* global process */
import { initializeApp, cert, getApps, getApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { pushToKismet } from '../lib/kismetPush.js';
import { DEFAULT_TIMEZONE } from '../lib/kismetEvent.js';

function rallyApp() {
  if (!getApps().some(a => a.name === '[DEFAULT]')) {
    const sa = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
    if (!sa.project_id) return null;
    initializeApp({ credential: cert(sa) });
  }
  return getApp();
}

const cleanId = (v) => String(v == null ? '' : v).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);

export default async function handler(req, res) {
  if (req.method !== 'POST' && req.method !== 'GET') {
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).json({ error: 'Method not allowed' });
  }
  if (!process.env.RALLY_KISMET_SECRET) return res.status(503).json({ error: 'Kismet sync is not configured' });
  if (req.method === 'GET') {
    const secret = process.env.CRON_SECRET;
    if (!secret || req.headers.authorization !== `Bearer ${secret}`) return res.status(401).json({ error: 'Unauthorized' });
  }
  let id = '';
  if (req.method === 'POST') {
    id = cleanId(req.body?.id);
    if (!id) return res.status(400).json({ error: 'id is required' });
  }

  const app = rallyApp();
  if (!app) return res.status(500).json({ error: 'Rally credentials are not configured' });
  const db = getFirestore(app);
  const tz = (process.env.RALLY_TIMEZONE || DEFAULT_TIMEZONE).trim();

  try {
    if (req.method === 'POST') {
      const snap = await db.collection('events').doc(id).get();
      if (!snap.exists) return res.status(404).json({ error: 'No such event' });
      return res.status(200).json(await pushToKismet(snap, { tz }));
    }
    const all = await db.collection('events').where('source', '==', 'kismet').get();
    const results = [];
    for (const snap of all.docs) results.push({ id: snap.id, ...(await pushToKismet(snap, { tz })) });
    const sent = results.filter((r) => r.status === 'sent').length;
    const failed = results.filter((r) => r.status === 'error').length;
    return res.status(200).json({ ok: failed === 0, events: results.length, sent, failed, results });
  } catch (err) {
    return res.status(500).json({ error: `Could not push to Kismet: ${err.message}` });
  }
}
