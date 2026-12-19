// The Plans page's three-week grid, built server-side, for Prep Day's weekly
// meal-vote email (it draws it at the top). Auth is the shared secret
// (?key= matched to PLANS_EXPORT_KEY), the same as plans-export.js and
// pto-export.js.
//
// GET ?key=…[&email=…] → { grid, sources }
//   grid    — lib/plansGrid.js's { weeks: [...] }
//   sources — how each part went: { google, weather } as 'ok', 'off' or an
//             error message, so a caller can tell "nothing on" from "couldn't
//             read". A part that fails is left empty; the grid still answers.
//
// What the page keeps in the browser, this reads from Firestore:
//   plansCalendarTokens/{uid}  { refreshToken, selectedIds, holidays } — saved
//                              by the Plans page through api/plans-settings.js.
//                              No Firestore rule, so only the server reads it.
//   users/{uid}.plansWeather   the forecast location (already synced)
//   users/{uid}.voting         the Voting page's state and custom dates
import { initializeApp, cert, getApps } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { getAuth } from 'firebase-admin/auth';
import { buildPlansGrid, plansWindow, googleByDay, rallyByDay, holidayMap } from '../lib/plansGrid.js';
import { getVotingEventsForState } from '../src/electionDates.js';
import { fetchDailyForecast } from '../src/lib/weather.js';

// The grid's days are local days. Pin "local" to where the owner lives, so a
// 10 PM event lands on the day their browser puts it on, not UTC's.
globalThis.process.env.TZ = 'America/New_York';

if (!getApps().length) {
  const sa = JSON.parse(globalThis.process.env.FIREBASE_SERVICE_ACCOUNT || '{}');
  if (sa.project_id) initializeApp({ credential: cert(sa) });
}

const DEFAULT_EMAIL = 'baldaufdan@gmail.com';
// Same fallback as the Plans page.
const DEFAULT_WEATHER = { lat: 40.7128, lng: -74.006 };

async function googleAccessToken(refreshToken) {
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      refresh_token: refreshToken,
      client_id: globalThis.process.env.GOOGLE_CLIENT_ID || '',
      client_secret: globalThis.process.env.GOOGLE_CLIENT_SECRET || '',
      grant_type: 'refresh_token',
    }),
  });
  const t = await r.json().catch(() => ({}));
  if (!t.access_token) throw new Error(t.error_description || t.error || `token HTTP ${r.status}`);
  return t.access_token;
}

async function googleJson(url, accessToken) {
  const r = await fetch(url, { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!r.ok) throw new Error(`Google HTTP ${r.status}`);
  return r.json();
}

/** Every selected calendar's events in the window: [{ color, events }]. */
export async function readGoogle({ refreshToken, selectedIds }, winStart, winEnd) {
  const accessToken = await googleAccessToken(refreshToken);
  const list = await googleJson('https://www.googleapis.com/calendar/v3/users/me/calendarList', accessToken);
  const colorById = Object.fromEntries((list.items || []).map((c) => [c.id, c.backgroundColor || '#4285F4']));
  const timeMin = new Date(winStart.getFullYear(), winStart.getMonth(), winStart.getDate()).toISOString();
  const timeMax = new Date(winEnd.getFullYear(), winEnd.getMonth(), winEnd.getDate(), 23, 59, 59).toISOString();
  return Promise.all(selectedIds.map(async (id) => {
    const params = new URLSearchParams({ singleEvents: 'true', orderBy: 'startTime', maxResults: '2500', timeMin, timeMax });
    const data = await googleJson(`https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(id)}/events?${params}`, accessToken);
    return {
      color: colorById[id] || '#4285F4',
      events: (data.items || []).filter((e) => e.status !== 'cancelled').map((e) => ({
        title: e.summary || '(No title)',
        start: e.start?.dateTime || e.start?.date || '',
        end: e.end?.dateTime || e.end?.date || '',
        allDay: !!e.start?.date,
      })),
    };
  }));
}

async function readRallyEvents(db, uid, email) {
  // Created, joined, or invited by email before signing up — as plans-export.js.
  const emailKey = email.replace(/[.@#$/[\]]/g, '_');
  const col = db.collection('events');
  const snaps = await Promise.all([
    col.where('createdBy', '==', uid).get(),
    col.where('memberUids', 'array-contains', uid).get(),
    col.where('memberUids', 'array-contains', emailKey).get(),
  ]);
  const byId = new Map();
  for (const s of snaps) for (const d of s.docs) byId.set(d.id, { id: d.id, ...d.data() });
  return [...byId.values()];
}

export default async function handler(req, res) {
  if (req.method !== 'GET') return res.status(405).json({ error: 'Method not allowed' });
  const expectedKey = globalThis.process.env.PLANS_EXPORT_KEY;
  if (!expectedKey) return res.status(200).json({ skipped: true, reason: 'No PLANS_EXPORT_KEY configured', grid: null });
  if ((req.query?.key || '').toString().trim() !== expectedKey.trim()) return res.status(401).json({ error: 'Unauthorized' });

  const email = (req.query?.email || DEFAULT_EMAIL).toString().trim().toLowerCase();
  try {
    const db = getFirestore();
    const uid = (await getAuth().getUserByEmail(email)).uid;
    const today = new Date();
    const { start, end } = plansWindow(today);
    const [userSnap, tokenSnap, events] = await Promise.all([
      db.collection('users').doc(uid).get(),
      db.doc(`plansCalendarTokens/${uid}`).get(),
      readRallyEvents(db, uid, email),
    ]);
    const user = userSnap.exists ? userSnap.data() : {};
    const saved = tokenSnap.exists ? tokenSnap.data() : {};
    const sources = {};

    let google = {};
    const selectedIds = Array.isArray(saved.selectedIds) ? saved.selectedIds.filter((x) => typeof x === 'string') : [];
    if (!saved.refreshToken || selectedIds.length === 0) sources.google = 'off';
    else {
      try {
        google = googleByDay(await readGoogle({ refreshToken: saved.refreshToken, selectedIds }, start, end), start, end);
        sources.google = 'ok';
      } catch (err) {
        sources.google = err.message || 'failed';
      }
    }

    let weather = {};
    const w = user.plansWeather;
    const loc = w && typeof w.lat === 'number' && typeof w.lng === 'number' ? w : DEFAULT_WEATHER;
    try {
      weather = await fetchDailyForecast(loc.lat, loc.lng);
      sources.weather = 'ok';
    } catch (err) {
      sources.weather = err.message || 'failed';
    }

    const v = user.voting && typeof user.voting === 'object' ? user.voting : {};
    const grid = buildPlansGrid({
      today,
      google,
      rally: rallyByDay(events, start, end),
      votingEvents: getVotingEventsForState(v.state || '', Array.isArray(v.customDates) ? v.customDates : []),
      holidays: holidayMap(saved.holidays, start, end),
      weather,
    });
    return res.status(200).json({ grid, sources });
  } catch (err) {
    return res.status(200).json({ ok: false, reason: err.message, grid: null });
  }
}
