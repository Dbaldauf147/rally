import { useState, useEffect, useCallback, useRef } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { TodayPage } from './TodayPage';
import { doc, onSnapshot, setDoc } from 'firebase/firestore';
import { format, startOfWeek, addDays, addWeeks, eachDayOfInterval, isSameDay } from 'date-fns';
import { db } from '../firebase';
import { useAuth } from '../contexts/AuthContext';
import { useEvents } from '../hooks/useEvents';
import { getVotingEventsForState, VOTING_TYPES } from '../electionDates';
import { getHolidayMap } from '../holidays';
import { loadHolidays } from '../lib/holidayStore';
import { isRecurring, occurrencesInRange } from '../lib/recurrence';
import { API_BASE, isNativeApp } from '../native';
import { fetchDailyForecast, geocode, wetDay } from '../lib/weather';
import styles from './Plans.module.css';

function toDateStr(d) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Phone widths stack the three weeks in sequence instead of side by side.
const MOBILE_QUERY = '(max-width: 760px)';
function useIsMobile() {
  const [mobile, setMobile] = useState(() => typeof window !== 'undefined' && window.matchMedia(MOBILE_QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia(MOBILE_QUERY);
    const onChange = (e) => setMobile(e.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return mobile;
}

// Google returns all-day events with date-only strings like "2026-05-04".
// new Date("2026-05-04") parses as UTC midnight, which in any timezone
// west of UTC rolls back to the previous calendar day. Parse the components
// directly so the date stays put.
function parseEventDate(s) {
  if (!s) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, m - 1, d);
  }
  return new Date(s);
}

async function getValidGoogleToken() {
  const token = localStorage.getItem('google-cal-token');
  const expiry = Number(localStorage.getItem('google-cal-expiry') || 0);
  if (token && Date.now() < expiry - 60_000) return token;
  const refreshToken = localStorage.getItem('google-cal-refresh');
  if (refreshToken) {
    try {
      const res = await fetch(`${API_BASE}/api/google-refresh?refreshToken=${encodeURIComponent(refreshToken)}`);
      const data = await res.json();
      if (data.accessToken) {
        localStorage.setItem('google-cal-token', data.accessToken);
        localStorage.setItem('google-cal-expiry', String(Date.now() + (data.expiresIn || 3600) * 1000));
        return data.accessToken;
      }
    } catch {}
  }
  return token || null;
}

// Where the forecast is for until the user picks somewhere else. Same
// coordinates the Itinerary map already falls back to, so the two agree.
const DEFAULT_WEATHER_LOC = { label: 'New York, NY, US', lat: 40.7128, lng: -74.006 };
const WEATHER_LOC_KEY = 'rally.plans.weatherLoc';
// Your own list of places, typed straight into the Plans page. Lives on the
// user doc so it follows you between devices, mirrored to localStorage so the
// card paints before Firestore answers.
const DATE_IDEAS_KEY = 'rally.plans.dateIdeas';
// The date-night card and its reminder are personal, not shared trip planning
// — everyone else on Rally gets the weeks grid without them. The endpoint that
// backs the card enforces the same thing server-side, since a hidden card is
// not a closed door.
const OWNER_EMAIL = 'baldaufdan@gmail.com';

// A rain/thunder warning under the date, and nothing at all on the days you
// can ignore. Temperature deliberately isn't here — a clear day should read as
// empty space, so the wet ones are the only thing the eye catches when you
// scan three weeks at once.
function WeatherLine({ w }) {
  const wet = wetDay(w);
  if (!wet) return null;
  const title = [wet.label, wet.precip != null ? `${wet.precip}% chance of precipitation` : null]
    .filter(Boolean).join(' · ');
  return (
    <span className={styles.weather} role="img" aria-label={title} title={title}>
      {wet.icon && <span aria-hidden="true">{wet.icon}</span>}
      {wet.precip != null && <span aria-hidden="true">{wet.precip}%</span>}
    </span>
  );
}

export function Plans() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  // "Today" now lives as a subtab here rather than its own top-level tab.
  const view = searchParams.get('view') === 'today' ? 'today' : 'plans';
  const setView = (v) => setSearchParams(v === 'today' ? { view: 'today' } : {});
  const { user } = useAuth();
  const { events } = useEvents();
  const isMobile = useIsMobile();
  const isOwner = user?.email === OWNER_EMAIL;
  // The user's saved Voting page prefs (state + custom dates), used to overlay
  // election dates onto this grid. Falls back to localStorage for fast paint.
  const [votingPrefs, setVotingPrefs] = useState(() => {
    try {
      return {
        state: localStorage.getItem('rally.voting.state') || '',
        customDates: JSON.parse(localStorage.getItem('rally.voting.customDates') || '[]'),
      };
    } catch { return { state: '', customDates: [] }; }
  });
  useEffect(() => {
    if (!user?.uid) return;
    return onSnapshot(doc(db, 'users', user.uid), (snap) => {
      const data = snap.exists() ? snap.data() : {};
      const v = data.voting;
      if (v && typeof v === 'object') {
        setVotingPrefs({ state: v.state || '', customDates: Array.isArray(v.customDates) ? v.customDates : [] });
      }
      const w = data.plansWeather;
      if (w && typeof w.lat === 'number' && typeof w.lng === 'number') {
        setWeatherLoc({ label: w.label || '', lat: w.lat, lng: w.lng });
        try { localStorage.setItem(WEATHER_LOC_KEY, JSON.stringify(w)); } catch { /* ignore */ }
      }
      const ideas = data.plansDateIdeas;
      if (Array.isArray(ideas) && !ideasDirty.current) {
        setDateIdeas(ideas.map(String));
        try { localStorage.setItem(DATE_IDEAS_KEY, JSON.stringify(ideas)); } catch { /* ignore */ }
      }
    });
  }, [user]);
  // Forecast location, mirrored to localStorage so the grid paints weather on
  // first load instead of waiting for the user doc to arrive.
  const [weatherLoc, setWeatherLoc] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(WEATHER_LOC_KEY) || 'null');
      if (saved && typeof saved.lat === 'number' && typeof saved.lng === 'number') return saved;
    } catch { /* fall through to the default */ }
    return DEFAULT_WEATHER_LOC;
  });
  const [weatherByDay, setWeatherByDay] = useState({}); // 'YYYY-MM-DD' -> forecast
  const [showLocPicker, setShowLocPicker] = useState(false);
  const [locQuery, setLocQuery] = useState('');
  const [locResults, setLocResults] = useState(null); // null = no search run yet
  const [locBusy, setLocBusy] = useState(false);
  const [locError, setLocError] = useState('');
  const [dateSpots, setDateSpots] = useState([]); // want-to-try date spots from Prep Day
  // Your own bullet list of places. One string per row; blank rows are kept
  // while you type and dropped on save.
  const [dateIdeas, setDateIdeas] = useState(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(DATE_IDEAS_KEY) || 'null');
      if (Array.isArray(saved)) return saved.map(String);
    } catch { /* fall through to an empty list */ }
    return [];
  });
  const ideaRefs = useRef([]);
  const ideasSaveTimer = useRef(null);
  // Set while an edit is in flight. Our own write comes back through the
  // snapshot listener below, and adopting it mid-keystroke would bounce the
  // caret to the end of the input.
  const ideasDirty = useRef(false);
  useEffect(() => () => clearTimeout(ideasSaveTimer.current), []);
  const [googleConnected, setGoogleConnected] = useState(() => !!localStorage.getItem('google-cal-token'));
  const [calendars, setCalendars] = useState([]);
  const [selectedIds, setSelectedIds] = useState(() => {
    try { return JSON.parse(localStorage.getItem('google-cal-selected-multi') || '[]'); } catch { return []; }
  });
  const [showCalPicker, setShowCalPicker] = useState(false);
  const [eventsByDay, setEventsByDay] = useState({}); // { 'YYYY-MM-DD': [{ title, time, calColor }] }
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  // Dismissal state for the "plan a date with Joanne" reminder. Once marked
  // Planned or Skipped, the banner stays hidden (persisted in localStorage).
  const [dateReminder, setDateReminder] = useState(() => localStorage.getItem('rally.joanneDate.status') || '');
  const dismissDateReminder = (status) => {
    setDateReminder(status);
    try { localStorage.setItem('rally.joanneDate.status', status); } catch {}
  };

  // Pull the forecast whenever the location changes. A failure here is not
  // worth a banner — the grid is still perfectly usable without weather, so we
  // just leave the lines off.
  useEffect(() => {
    if (!weatherLoc) return;
    let cancelled = false;
    fetchDailyForecast(weatherLoc.lat, weatherLoc.lng)
      .then(map => { if (!cancelled) setWeatherByDay(map); })
      .catch(() => { if (!cancelled) setWeatherByDay({}); });
    return () => { cancelled = true; };
  }, [weatherLoc]);

  // Five "want to try" date spots from Prep Day. The endpoint answers with an
  // empty list when it isn't configured, so an un-wired install shows nothing
  // rather than an error.
  useEffect(() => {
    // Nobody else can read this list, so nobody else should ask for it.
    if (!user || user.email !== OWNER_EMAIL) return;
    let cancelled = false;
    (async () => {
      try {
        const token = await user.getIdToken();
        const res = await fetch(`${API_BASE}/api/prepday-datespots?limit=5`, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) return;
        const data = await res.json();
        if (!cancelled && Array.isArray(data.spots)) setDateSpots(data.spots);
      } catch { /* Prep Day is a nice-to-have here — stay quiet */ }
    })();
    return () => { cancelled = true; };
  }, [user]);

  // Bullet rows. Every edit writes through to localStorage immediately and to
  // Firestore on a short debounce, so typing doesn't fire a write per key.
  function updateDateIdeas(next) {
    ideasDirty.current = true;
    setDateIdeas(next);
    try { localStorage.setItem(DATE_IDEAS_KEY, JSON.stringify(next)); } catch { /* ignore */ }
    if (!user?.uid) return;
    clearTimeout(ideasSaveTimer.current);
    ideasSaveTimer.current = setTimeout(() => {
      // Blank rows are scaffolding for typing, not places — they stay on
      // screen but never reach the saved list.
      const clean = next.map(s => s.trim()).filter(Boolean);
      setDoc(doc(db, 'users', user.uid), { plansDateIdeas: clean }, { merge: true })
        .catch(() => {})
        .finally(() => { ideasDirty.current = false; });
    }, 600);
  }

  // The new row doesn't exist until React repaints, so focus lands a frame later.
  function focusIdea(i) {
    requestAnimationFrame(() => {
      const el = ideaRefs.current[i];
      if (!el) return;
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    });
  }

  function addIdea() {
    updateDateIdeas([...dateIdeas, '']);
    focusIdea(dateIdeas.length);
  }

  function removeIdea(i) {
    updateDateIdeas(dateIdeas.filter((_, j) => j !== i));
  }

  function onIdeaKeyDown(e, i) {
    if (e.key === 'Enter') {
      e.preventDefault();
      const next = [...dateIdeas];
      next.splice(i + 1, 0, '');
      updateDateIdeas(next);
      focusIdea(i + 1);
    } else if (e.key === 'Backspace' && dateIdeas[i] === '') {
      e.preventDefault();
      removeIdea(i);
      focusIdea(Math.max(0, i - 1));
    }
  }

  async function saveWeatherLoc(loc) {
    setWeatherLoc(loc);
    setShowLocPicker(false);
    setLocQuery('');
    setLocResults(null);
    try { localStorage.setItem(WEATHER_LOC_KEY, JSON.stringify(loc)); } catch { /* ignore */ }
    if (user?.uid) {
      await setDoc(doc(db, 'users', user.uid), { plansWeather: loc }, { merge: true }).catch(() => {});
    }
  }

  async function searchLocation(e) {
    e?.preventDefault?.();
    const q = locQuery.trim();
    if (!q) return;
    setLocBusy(true);
    setLocError('');
    try {
      const results = await geocode(q);
      setLocResults(results);
      if (results.length === 0) setLocError('No match — try a city, or "city, state".');
    } catch (err) {
      setLocError(err.message || 'Could not look that up.');
      setLocResults([]);
    } finally {
      setLocBusy(false);
    }
  }

  // Compute the three weeks (Monday-anchored)
  const today = new Date();
  const week1Start = startOfWeek(today, { weekStartsOn: 1 });
  const week2Start = addWeeks(week1Start, 1);
  const week3Start = addWeeks(week1Start, 2);
  const week3End = addDays(week3Start, 6);
  const week1Days = eachDayOfInterval({ start: week1Start, end: addDays(week1Start, 6) });
  const week2Days = eachDayOfInterval({ start: week2Start, end: addDays(week2Start, 6) });
  const week3Days = eachDayOfInterval({ start: week3Start, end: week3End });

  // Finalized Rally events (dates locked in) mapped onto the days they cover
  // within the visible window. These render alongside the Google events;
  // cancelled ones are left off entirely.
  const rallyByDay = {};
  const winStart = new Date(week1Start.getFullYear(), week1Start.getMonth(), week1Start.getDate());
  const winEnd = new Date(week3End.getFullYear(), week3End.getMonth(), week3End.getDate());
  for (const ev of events) {
    if (ev.stage !== 'finalized' || ev.dateTBD || ev.cancelled) continue;
    // A yearly event is expanded across the window rather than read off its
    // dates: the stored occurrence is the *next* one, which would miss a
    // repeat that already happened earlier this week.
    const spans = isRecurring(ev)
      ? occurrencesInRange(ev, winStart, new Date(winEnd.getFullYear(), winEnd.getMonth(), winEnd.getDate(), 23, 59, 59))
          .map(o => ({ start: o.start, end: o.end }))
      : (() => {
          const start = ev.date?.toDate ? ev.date.toDate() : (ev.date ? new Date(ev.date) : null);
          if (!start || isNaN(start)) return [];
          let end = ev.endDate?.toDate ? ev.endDate.toDate() : (ev.endDate ? new Date(ev.endDate) : start);
          if (!end || isNaN(end)) end = start;
          return [{ start, end }];
        })();
    for (const { start, end } of spans) {
      const cur = new Date(start.getFullYear(), start.getMonth(), start.getDate());
      const last = new Date(end.getFullYear(), end.getMonth(), end.getDate());
      for (let i = 0; i < 400 && cur <= last; i++) {
        if (cur >= winStart && cur <= winEnd) {
          const ds = toDateStr(cur);
          (rallyByDay[ds] = rallyByDay[ds] || []).push({ id: ev.id, title: ev.title || '(untitled)', repeating: isRecurring(ev) });
        }
        cur.setDate(cur.getDate() + 1);
      }
    }
  }
  const hasRally = Object.keys(rallyByDay).length > 0;

  // Voting calendar events (national + curated state dates + custom) that fall
  // inside the visible window — single-day, mapped onto their date.
  const votingByDay = {};
  for (const ev of getVotingEventsForState(votingPrefs.state, votingPrefs.customDates)) {
    if (!ev.date || !/^\d{4}-\d{2}-\d{2}$/.test(ev.date)) continue;
    const d = parseEventDate(ev.date);
    if (!d || isNaN(d)) continue;
    if (d < winStart || d > winEnd) continue;
    const ds = toDateStr(d);
    (votingByDay[ds] = votingByDay[ds] || []).push(ev);
  }
  const hasVoting = Object.keys(votingByDay).length > 0;

  // Tracked holidays overlaid on the grid (covers the year(s) the window spans).
  const holidayByDay = getHolidayMap([...new Set([winStart.getFullYear(), winEnd.getFullYear()])]);

  // Persist calendar selection
  useEffect(() => {
    localStorage.setItem('google-cal-selected-multi', JSON.stringify(selectedIds));
  }, [selectedIds]);

  // The owner's grid also goes out at the top of Prep Day's meal-vote email,
  // built server-side (api/plans-grid-export.js). Everything that grid needs
  // and only this browser knows — the Google connection, the calendars picked,
  // the Holidays list — is copied up whenever it changes. Disconnecting
  // forgets it there too (see disconnect()).
  const lastSync = useRef('');
  useEffect(() => {
    if (!isOwner || !googleConnected || !user) return;
    const body = {
      refreshToken: localStorage.getItem('google-cal-refresh') || '',
      selectedIds,
      holidays: loadHolidays(),
    };
    const json = JSON.stringify(body);
    if (json === lastSync.current) return;
    (async () => {
      try {
        const token = await user.getIdToken();
        const res = await fetch(`${API_BASE}/api/plans-settings`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: json,
        });
        if (res.ok) lastSync.current = json;
      } catch { /* the email just shows the last copy; the page is unaffected */ }
    })();
  }, [isOwner, googleConnected, user, selectedIds]);

  // Listen for OAuth popup callback so connecting refreshes state without a reload
  useEffect(() => {
    function onMessage(e) {
      if (e.data?.type === 'google-auth-success') {
        localStorage.setItem('google-cal-token', e.data.accessToken);
        if (e.data.refreshToken) localStorage.setItem('google-cal-refresh', e.data.refreshToken);
        localStorage.setItem('google-cal-expiry', String(Date.now() + (e.data.expiresIn || 3600) * 1000));
        setGoogleConnected(true);
      }
    }
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, []);

  // Load the user's calendar list when connected
  const fetchCalendars = useCallback(async () => {
    const token = await getValidGoogleToken();
    if (!token) { setGoogleConnected(false); return; }
    setGoogleConnected(true);
    try {
      const res = await fetch(`${API_BASE}/api/google-calendars?accessToken=${encodeURIComponent(token)}`);
      const data = await res.json();
      if (data.needsAuth) { setGoogleConnected(false); return; }
      if (data.calendars) {
        setCalendars(data.calendars);
        if (selectedIds.length === 0) setShowCalPicker(true);
      }
    } catch {}
  }, [selectedIds.length]);

  useEffect(() => {
    if (googleConnected) fetchCalendars();
  }, [googleConnected, fetchCalendars]);

  // Fetch events across the 14-day window for every selected calendar
  const fetchEvents = useCallback(async () => {
    if (selectedIds.length === 0) { setEventsByDay({}); return; }
    const token = await getValidGoogleToken();
    if (!token) { setGoogleConnected(false); return; }

    setLoading(true);
    setError('');
    const map = {};
    const colorById = Object.fromEntries(calendars.map(c => [c.id, c.color]));

    try {
      const timeMin = new Date(week1Start.getFullYear(), week1Start.getMonth(), week1Start.getDate(), 0, 0, 0).toISOString();
      const timeMax = new Date(week3End.getFullYear(), week3End.getMonth(), week3End.getDate(), 23, 59, 59).toISOString();
      for (const calId of selectedIds) {
        try {
          const res = await fetch(`${API_BASE}/api/google-calendar?accessToken=${encodeURIComponent(token)}&timeMin=${timeMin}&timeMax=${timeMax}&calendarId=${encodeURIComponent(calId)}`);
          const data = await res.json();
          if (data.needsAuth) { setGoogleConnected(false); continue; }
          if (!data.events) continue;
          for (const evt of data.events) {
            const start = parseEventDate(evt.start);
            const end = parseEventDate(evt.end || evt.start);
            if (!start) continue;
            const days = evt.allDay
              ? eachDayOfInterval({ start, end: new Date(end.getTime() - 86400000) })
              : [start];
            for (const d of days) {
              const ds = toDateStr(d);
              if (!map[ds]) map[ds] = [];
              // Dedupe: same title + same start time on the same day = same event
              // appearing on multiple selected calendars (or imported twice).
              const dedupeKey = `${(evt.title || '').trim().toLowerCase()}|${evt.allDay ? 'allday' : start.getTime()}`;
              if (map[ds].some(e => e._key === dedupeKey)) continue;
              map[ds].push({
                _key: dedupeKey,
                title: evt.title,
                time: evt.allDay ? '' : format(start, 'h:mm a'),
                color: colorById[calId] || '#4285F4',
                allDay: evt.allDay,
                rawStart: start.getTime(),
              });
            }
          }
        } catch (err) {
          setError(err.message || 'Failed to load one of the calendars.');
        }
      }
      // Sort each day's events: all-day first, then by start time
      for (const ds of Object.keys(map)) {
        map[ds].sort((a, b) => {
          if (a.allDay && !b.allDay) return -1;
          if (!a.allDay && b.allDay) return 1;
          return a.rawStart - b.rawStart;
        });
      }
      setEventsByDay(map);
    } finally {
      setLoading(false);
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedIds.join(','), calendars.length]);

  useEffect(() => {
    fetchEvents();
  }, [fetchEvents]);

  function toggleCalendar(id) {
    setSelectedIds(prev => prev.includes(id) ? prev.filter(x => x !== id) : [...prev, id]);
  }

  async function connect() {
    if (isNativeApp()) {
      // Native: open Google in the system browser (Google blocks embedded
      // webviews). The callback returns via the rally://google-auth deep link,
      // handled in useShareDeepLink → posts the same message this page listens for.
      try {
        const { Browser } = await import('@capacitor/browser');
        await Browser.open({ url: `${API_BASE}/api/google-auth?platform=native` });
      } catch (err) {
        // Surface the failure instead of doing nothing — this usually means the
        // build is missing the native Browser plugin (needs a fresh `cap sync`).
        console.warn('Could not open Google sign-in:', err);
        setError('Could not open Google sign-in. Make sure the app is updated to the latest build, then try again.');
      }
      return;
    }
    window.open('/api/google-auth', 'google-auth', 'width=500,height=700,left=200,top=100');
  }

  function disconnect() {
    if (isOwner && user) {
      user.getIdToken()
        .then((token) => fetch(`${API_BASE}/api/plans-settings`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({ disconnect: true }),
        }))
        .catch(() => {});
      lastSync.current = '';
    }
    localStorage.removeItem('google-cal-token');
    localStorage.removeItem('google-cal-refresh');
    localStorage.removeItem('google-cal-expiry');
    setGoogleConnected(false);
    setCalendars([]);
    setEventsByDay({});
  }

  function renderCell(day) {
    const ds = toDateStr(day);
    const rally = rallyByDay[ds] || [];
    const voting = votingByDay[ds] || [];
    const items = eventsByDay[ds] || [];
    const holidays = holidayByDay[ds] || [];
    if (rally.length === 0 && voting.length === 0 && items.length === 0 && holidays.length === 0) return <span className={styles.empty}>—</span>;
    return (
      <>
        {holidays.map((name, i) => (
          <span
            key={`h-${i}`}
            className={styles.votingLine}
            style={{ background: '#fff7ed', color: '#b45309', borderColor: '#fed7aa', cursor: 'default' }}
            title={`${name} — holiday`}
          >
            🎉 {name}
          </span>
        ))}
        {voting.map((v, i) => {
          const meta = VOTING_TYPES[v.type] || VOTING_TYPES.other;
          return (
            <span
              key={`v-${i}`}
              className={styles.votingLine}
              style={{ background: `${meta.color}1a`, color: meta.color, borderColor: `${meta.color}55` }}
              title={`${v.label} — voting calendar (click for details)`}
              onClick={() => navigate('/voting')}
              role="button"
              tabIndex={0}
              onKeyDown={(e) => { if (e.key === 'Enter') navigate('/voting'); }}
            >
              {meta.icon} {v.label}
            </span>
          );
        })}
        {rally.map((r, i) => (
          <span
            key={`r-${i}`}
            className={styles.rallyLine}
            title={`${r.title} — ${r.repeating ? 'repeats every year' : 'finalized Rally event'} (click to open)`}
            onClick={() => navigate(`/event/${r.id}`)}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => { if (e.key === 'Enter') navigate(`/event/${r.id}`); }}
          >
            {r.repeating ? '🔁' : '🎉'} {r.title}
          </span>
        ))}
        {items.map((evt, i) => (
          <span key={i} className={styles.eventLine} title={evt.title}>
            <span style={{ display: 'inline-block', width: 6, height: 6, borderRadius: '50%', background: evt.color, marginRight: 6, verticalAlign: 'middle' }} />
            {evt.time && <span style={{ color: 'var(--color-text-muted)', fontSize: '0.72rem', marginRight: 4 }}>{evt.time}</span>}
            {evt.title}
          </span>
        ))}
      </>
    );
  }

  const weekdayLabels = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

  return (
    <>
      <div className={styles.subtabBar}>
        <div className={styles.subtabInner}>
          <button type="button" className={view === 'plans' ? styles.subtabActive : styles.subtab} onClick={() => setView('plans')}>Plans</button>
          <button type="button" className={view === 'today' ? styles.subtabActive : styles.subtab} onClick={() => setView('today')}>Today</button>
        </div>
      </div>
      {view === 'today' ? <TodayPage /> : (
    <div className={styles.page}>
      {isOwner && !dateReminder && (
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', padding: '0.7rem 0.9rem', marginBottom: '1rem', background: '#fdf2f8', border: '1px solid #f9a8d4', borderRadius: 'var(--radius-md)', color: '#9d174d', fontSize: '0.9rem', fontWeight: 600 }}>
        <span style={{ fontSize: '1.15rem' }} aria-hidden="true">💜</span>
        <span>Reminder: plan a date with Joanne.</span>
        <div style={{ display: 'flex', gap: '0.4rem', marginLeft: 'auto' }}>
          <button type="button" onClick={() => dismissDateReminder('planned')} style={{ padding: '0.3rem 0.7rem', background: '#9d174d', color: '#fff', border: 'none', borderRadius: 'var(--radius-md)', fontSize: '0.8rem', fontWeight: 600, cursor: 'pointer' }}>Planned</button>
          <button type="button" onClick={() => dismissDateReminder('skipped')} style={{ padding: '0.3rem 0.7rem', background: 'transparent', color: '#9d174d', border: '1px solid #f9a8d4', borderRadius: 'var(--radius-md)', fontSize: '0.8rem', fontWeight: 600, cursor: 'pointer' }}>Skip</button>
        </div>
      </div>
      )}
      <div className={styles.header}>
        <div className={styles.titleBlock}>
          <h1 className={styles.title}>Plans</h1>
          <p className={styles.subtitle}>
            {format(week1Start, 'MMM d')} – {format(week3End, 'MMM d, yyyy')}
            {selectedIds.length > 0 && ` · ${selectedIds.length} calendar${selectedIds.length !== 1 ? 's' : ''}`}
          </p>
        </div>
        <div className={styles.controls}>
          <button
            className={styles.btn}
            onClick={() => setShowLocPicker(v => !v)}
            title="Where the forecast is for"
          >
            📍 {weatherLoc?.label || 'Set location'}
          </button>
          {googleConnected && (
            <>
              <button className={styles.btn} onClick={() => setShowCalPicker(v => !v)}>
                {showCalPicker ? 'Hide calendars' : 'Choose calendars'}
              </button>
              <button className={styles.btn} onClick={fetchEvents} disabled={loading}>
                {loading ? 'Refreshing…' : '↻ Refresh'}
              </button>
              <button className={styles.btn} onClick={disconnect} title="Disconnect Google">Disconnect</button>
            </>
          )}
        </div>
      </div>

      {!googleConnected && (
        <div className={styles.connectCard}>
          <h2 className={styles.connectTitle}>Connect Google Calendar</h2>
          <p className={styles.connectDesc}>Pick the calendars you want to combine into a single two-week view.</p>
          <button className={styles.btnPrimary} onClick={connect}>Connect Google Calendar</button>
        </div>
      )}

      {showLocPicker && (
        <div className={styles.calPickerCard}>
          <div className={styles.calPickerHeader}>
            <h3 className={styles.calPickerTitle}>Forecast location</h3>
            <button className={styles.calPickerClose} onClick={() => setShowLocPicker(false)} aria-label="Close">×</button>
          </div>
          <p className={styles.connectDesc}>
            Showing rain and storm days for <strong>{weatherLoc?.label || 'nowhere yet'}</strong>. Search for a city or zip to change it.
          </p>
          <form className={styles.locForm} onSubmit={searchLocation}>
            <input
              className={styles.locInput}
              value={locQuery}
              onChange={e => setLocQuery(e.target.value)}
              placeholder="City, state or zip"
              aria-label="Search for a place"
            />
            <button className={styles.btnPrimary} type="submit" disabled={locBusy || !locQuery.trim()}>
              {locBusy ? 'Searching…' : 'Search'}
            </button>
          </form>
          {locError && <p className={styles.locError}>{locError}</p>}
          {locResults?.length > 0 && (
            <div className={styles.calList}>
              {locResults.map((r, i) => (
                <button key={`${r.lat},${r.lng},${i}`} className={styles.locResult} onClick={() => saveWeatherLoc(r)}>
                  📍 {r.label}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {googleConnected && showCalPicker && (
        <div className={styles.calPickerCard}>
          <div className={styles.calPickerHeader}>
            <h3 className={styles.calPickerTitle}>Choose calendars to combine</h3>
            <button className={styles.calPickerClose} onClick={() => setShowCalPicker(false)} aria-label="Close">×</button>
          </div>
          {calendars.length === 0
            ? <p className={styles.empty}>Loading your calendars…</p>
            : (
              <div className={styles.calList}>
                {calendars.map(c => (
                  <label key={c.id} className={styles.calRow}>
                    <input
                      type="checkbox"
                      checked={selectedIds.includes(c.id)}
                      onChange={() => toggleCalendar(c.id)}
                    />
                    <span className={styles.calColor} style={{ background: c.color }} />
                    <span className={styles.calName}>{c.name}</span>
                    {c.primary && <span className={styles.calBadge}>Primary</span>}
                  </label>
                ))}
              </div>
            )}
        </div>
      )}

      {error && <div className={styles.errorBanner}>{error}</div>}

      {googleConnected && selectedIds.length === 0 && !showCalPicker && !hasRally && !hasVoting && (
        <div className={styles.connectCard}>
          <h2 className={styles.connectTitle}>No calendars selected</h2>
          <p className={styles.connectDesc}>Pick one or more calendars to populate this view.</p>
          <button className={styles.btnPrimary} onClick={() => setShowCalPicker(true)}>Choose calendars</button>
        </div>
      )}

      {((googleConnected && selectedIds.length > 0) || hasRally || hasVoting) && isMobile && (
        <div className={styles.weekList}>
          {[
            { label: 'This Week', start: week1Start, days: week1Days },
            { label: 'Next Week', start: week2Start, days: week2Days },
            { label: 'Week After Next', start: week3Start, days: week3Days },
          ].map((wk) => (
            <section key={wk.label} className={styles.weekSection}>
              <h2 className={styles.weekHeading}>
                {wk.label}
                <span className={styles.weekRange}>{format(wk.start, 'MMM d')} – {format(addDays(wk.start, 6), 'MMM d')}</span>
              </h2>
              <div className={styles.dayList}>
                {wk.days.map((day, i) => {
                  const isToday = isSameDay(day, today);
                  return (
                    <div key={toDateStr(day)} className={`${styles.dayRow}${isToday ? ` ${styles.dayRowToday}` : ''}`}>
                      <div className={styles.dayLabel}>
                        <span className={styles.dayName}>{weekdayLabels[i]}</span>
                        <span className={styles.dayDate}>{format(day, 'MMM d')}</span>
                        <WeatherLine w={weatherByDay[toDateStr(day)]} />
                      </div>
                      <div className={styles.dayEvents}>{renderCell(day)}</div>
                    </div>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}

      {((googleConnected && selectedIds.length > 0) || hasRally || hasVoting) && !isMobile && (
        <table className={styles.table}>
          <colgroup>
            <col style={{ width: 130 }} />
            <col />
            <col style={{ width: 130 }} />
            <col />
            <col style={{ width: 130 }} />
            <col />
          </colgroup>
          <thead>
            <tr>
              <th>Weekday</th>
              <th>This Week</th>
              <th>Weekday</th>
              <th>Next Week</th>
              <th>Weekday</th>
              <th>Week After Next</th>
            </tr>
          </thead>
          <tbody>
            {weekdayLabels.map((label, i) => {
              const w1 = week1Days[i];
              const w2 = week2Days[i];
              const w3 = week3Days[i];
              const w1IsToday = isSameDay(w1, today);
              const w2IsToday = isSameDay(w2, today);
              const w3IsToday = isSameDay(w3, today);
              const isWeekend = i === 4 || i === 5; // Friday or Saturday
              const wkCls = (isToday) => `${styles.weekdayCell}${isToday ? ` ${styles.todayCell}` : ''}`;
              const evCls = (day, isToday) => {
                const ds = toDateStr(day);
                const empty = (eventsByDay[ds] || []).length === 0 && (rallyByDay[ds] || []).length === 0 && (votingByDay[ds] || []).length === 0;
                return `${styles.eventCell}${isToday ? ` ${styles.todayCell}` : ''}${isWeekend && empty ? ` ${styles.emptyWeekend}` : ''}`;
              };
              return (
                <tr key={label}>
                  <td className={wkCls(w1IsToday)}>
                    {label}
                    <span className={styles.dateLabel}>{format(w1, 'MMM d')}</span>
                    <WeatherLine w={weatherByDay[toDateStr(w1)]} />
                  </td>
                  <td className={evCls(w1, w1IsToday)}>{renderCell(w1)}</td>
                  <td className={wkCls(w2IsToday)}>
                    {label}
                    <span className={styles.dateLabel}>{format(w2, 'MMM d')}</span>
                    <WeatherLine w={weatherByDay[toDateStr(w2)]} />
                  </td>
                  <td className={evCls(w2, w2IsToday)}>{renderCell(w2)}</td>
                  <td className={wkCls(w3IsToday)}>
                    {label}
                    <span className={styles.dateLabel}>{format(w3, 'MMM d')}</span>
                    <WeatherLine w={weatherByDay[toDateStr(w3)]} />
                  </td>
                  <td className={evCls(w3, w3IsToday)}>{renderCell(w3)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      {/* Last on the page: read the three weeks first, then pick somewhere to
          drop into them. Sits below the mobile day cards too — only the
          desktop table above is viewport-gated, this card shows either way. */}
        {isOwner && (
        <section className={styles.spotsCard} aria-label="Date nights to try">
          <h2 className={styles.spotsTitle}>💜 Date nights to try</h2>
          {/* Our own list leads: it's the one we actually add to, and Prep Day's
              suggestions underneath are the place to draw from. Nothing here
              syncs back to Prep Day. One bullet per row: Enter starts the next
              place, Backspace on an empty row deletes it and puts the caret
              back on the line above. */}
          <div className={styles.ideas}>
            <h3 className={styles.ideasTitle}>Our own list</h3>
            {dateIdeas.length === 0 && (
              <p className={styles.ideasEmpty}>Anywhere you&apos;ve been meaning to try.</p>
            )}
            <ul className={styles.ideasList}>
              {dateIdeas.map((text, i) => (
                <li key={i} className={styles.ideasItem}>
                  <span className={styles.ideasBullet} aria-hidden="true">&bull;</span>
                  <input
                    className={styles.ideasInput}
                    value={text}
                    placeholder="Somewhere to try..."
                    aria-label={`Place ${i + 1}`}
                    ref={el => { ideaRefs.current[i] = el; }}
                    onChange={e => updateDateIdeas(dateIdeas.map((t, j) => (j === i ? e.target.value : t)))}
                    onKeyDown={e => onIdeaKeyDown(e, i)}
                  />
                  <button
                    type="button"
                    className={styles.ideasRemove}
                    aria-label={`Remove ${text || 'this place'}`}
                    onClick={() => removeIdea(i)}
                  >
                    &times;
                  </button>
                </li>
              ))}
            </ul>
            <button type="button" className={styles.ideasAdd} onClick={addIdea}>+ Add a place</button>
          </div>
          {/* The divider rides with this block rather than sitting on the list
              above, so with no suggestions to show the card ends cleanly at
              "+ Add a place" instead of on a rule with nothing under it. */}
          {dateSpots.length > 0 && (
          <div className={styles.prepDay}>
            <p className={styles.spotsSub}>From your Prep Day Date Nights list — somewhere to put on the calendar. Anywhere you&apos;ve already taken Joanne is left out; ones you haven&apos;t been to at all come first.</p>
            {/* Narrow screens scroll this sideways rather than crushing the
                columns — the weeks table above just hides itself on mobile, but
                three columns still read fine here. */}
            <div className={styles.spotsTableWrap}>
              <table className={`${styles.table} ${styles.spotsTable}`}>
                <colgroup>
                  <col />
                  <col style={{ width: '30%' }} />
                  <col style={{ width: 66 }} />
                </colgroup>
                <thead>
                  <tr>
                    <th>Place</th>
                    <th>What to get</th>
                    {/* No "Joanne" column any more: every row here is somewhere
                        she hasn't been, so the tick would always read "—". */}
                    <th className={styles.spotTickCol}>Been</th>
                  </tr>
                </thead>
                <tbody>
                  {dateSpots.map(spot => (
                    <tr key={spot.id}>
                      <td>
                        <span className={styles.spotName}>
                          {spot.url
                            ? <a href={spot.url} target="_blank" rel="noreferrer" className={styles.spotLink}>{spot.name}</a>
                            : spot.name}
                        </span>
                        {spot.address && <span className={styles.spotMeta}>{spot.address}</span>}
                      </td>
                      <td className={styles.spotDish}>{spot.dish || '—'}</td>
                      <td className={styles.spotTick}>{spot.visited ? '✓' : '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
          )}
        </section>
        )}
    </div>
      )}
    </>
  );
}
