import { Fragment, useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useEvents } from '../hooks/useEvents';
import { format, startOfMonth, endOfMonth, eachDayOfInterval, getDay, isSameDay, isToday, startOfWeek, endOfWeek, addDays } from 'date-fns';
import { getHolidayMap } from '../holidays';
import { isRecurring, occurrencesInRange, describeRecurrence } from '../lib/recurrence';
import { doc, onSnapshot } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from '../contexts/AuthContext';
import { getVotingEventsForState, VOTING_TYPES } from '../electionDates';
import { ShareAvailability } from './ShareAvailability';
import styles from './CalendarView.module.css';

/* The bottom of the endless week: when it scrolls into view (or nearly — a
   screen's worth early, so the next weeks are there before you reach them),
   more days are added. A button too, for the rare browser without
   IntersectionObserver and for anyone who'd rather tap. */
function MoreDays({ done, onMore }) {
  const ref = useRef(null);
  useEffect(() => {
    if (done || !ref.current || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver((entries) => { if (entries.some((e) => e.isIntersecting)) onMore(); }, { rootMargin: '600px 0px' });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [done, onMore]);
  if (done) return <div className={styles.moreDays}>That's two years ahead — use the arrows to jump further.</div>;
  return (
    <div ref={ref} className={styles.moreDays}>
      <button type="button" className={styles.todayBtn} onClick={onMore}>Show more days</button>
    </div>
  );
}

// Phones open on the week — a month grid there is seven slivers of
// "+2 more" — and anything wider on the month. Whichever you pick after that is
// remembered on this device.
const VIEW_KEY = 'rally.calendar.view';
const PHONE_QUERY = '(max-width: 760px)';
function initialView() {
  try {
    const saved = localStorage.getItem(VIEW_KEY);
    if (saved === 'week' || saved === 'month') return saved;
  } catch { /* storage unavailable */ }
  return typeof window !== 'undefined' && window.matchMedia?.(PHONE_QUERY).matches ? 'week' : 'month';
}

// The phone breakpoint, live — rotating a phone or resizing a window moves
// between the stacked, endless week and the seven-column one.
function useIsPhone() {
  const [phone, setPhone] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(PHONE_QUERY).matches);
  useEffect(() => {
    const mq = window.matchMedia?.(PHONE_QUERY);
    if (!mq) return undefined;
    const on = (e) => setPhone(e.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return phone;
}

// On a phone the week view doesn't stop at Saturday: it opens with this many
// weeks and keeps adding more as you scroll toward the bottom.
const FIRST_WEEKS = 4;
const MORE_WEEKS = 4;
const MAX_WEEKS = 104;

/* A date off the Voting page — registration deadline, early voting, the
   election itself — as a chip in its type's colour. Tapping it opens the
   Voting page, where the date came from and where it's edited. */
function VotingChip({ v, onOpen, className }) {
  const meta = VOTING_TYPES[v.type] || VOTING_TYPES.other;
  return (
    <button
      type="button"
      className={className}
      onClick={onOpen}
      title={`${v.label || meta.label} — ${meta.label} (from the Voting page)`}
      style={{ background: `${meta.color}14`, color: meta.color, borderColor: `${meta.color}55` }}
    >
      {meta.icon} {v.label || meta.label}
    </button>
  );
}

export function CalendarView() {
  const { events } = useEvents();
  const navigate = useNavigate();
  const { user } = useAuth();
  // The Voting page's dates: your state's curated deadlines and elections, the
  // national ones, and any you added. Read from the same saved prefs the
  // Voting and Plans pages use, through the same helper, so all three agree.
  const [votingPrefs, setVotingPrefs] = useState(() => {
    try {
      return {
        state: localStorage.getItem('rally.voting.state') || '',
        customDates: JSON.parse(localStorage.getItem('rally.voting.customDates') || '[]'),
      };
    } catch { return { state: '', customDates: [] }; }
  });
  useEffect(() => {
    if (!user?.uid) return undefined;
    return onSnapshot(doc(db, 'users', user.uid), (snap) => {
      const v = snap.exists() ? snap.data().voting : null;
      if (v && typeof v === 'object') {
        setVotingPrefs({ state: v.state || '', customDates: Array.isArray(v.customDates) ? v.customDates : [] });
      }
    }, () => {});
  }, [user]);
  const votingByDay = useMemo(() => {
    const map = {};
    for (const ev of getVotingEventsForState(votingPrefs.state, votingPrefs.customDates)) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(ev.date || ''))) continue;
      (map[ev.date] = map[ev.date] || []).push(ev);
    }
    return map;
  }, [votingPrefs]);
  const openVoting = () => navigate('/voting');
  const [currentDate, setCurrentDate] = useState(new Date());
  const [view, setViewState] = useState(initialView);
  const [sharingAvailability, setSharingAvailability] = useState(false);
  const setView = (v) => {
    setViewState(v);
    try { localStorage.setItem(VIEW_KEY, v); } catch { /* storage unavailable */ }
  };
  const isPhone = useIsPhone();
  const endless = view === 'week' && isPhone;
  const [weeksShown, setWeeksShown] = useState(FIRST_WEEKS);
  // The last day the endless list reaches, as a number so it can sit in deps.
  const agendaEndMs = endless ? addDays(startOfWeek(currentDate), 7 * weeksShown - 1).getTime() : 0;
  const [googleConnected, setGoogleConnected] = useState(false);
  const [googleEvents, setGoogleEvents] = useState([]);
  const [loadingGoogle, setLoadingGoogle] = useState(false);
  const [googleCalendars, setGoogleCalendars] = useState([]);
  const [selectedCalendarIds, setSelectedCalendarIds] = useState(() => {
    try { return JSON.parse(localStorage.getItem('google-cal-selected-multi') || '[]'); } catch { return []; }
  });
  const [showCalPicker, setShowCalPicker] = useState(false);

  // Check if Google is connected — auto-refresh if token expired but refresh token exists
  useEffect(() => {
    async function checkToken() {
      const token = localStorage.getItem('google-cal-token');
      const expiry = localStorage.getItem('google-cal-expiry');
      const refreshToken = localStorage.getItem('google-cal-refresh');

      if (token && (!expiry || Date.now() < Number(expiry))) {
        setGoogleConnected(true);
        return;
      }

      // Token expired — try to refresh
      if (refreshToken) {
        try {
          const res = await fetch(`/api/google-refresh?refreshToken=${encodeURIComponent(refreshToken)}`);
          const data = await res.json();
          if (data.accessToken) {
            localStorage.setItem('google-cal-token', data.accessToken);
            localStorage.setItem('google-cal-expiry', String(Date.now() + (data.expiresIn || 3600) * 1000));
            setGoogleConnected(true);
            return;
          }
        } catch {}
      }

      setGoogleConnected(false);
    }
    checkToken();
  }, []);

  // Listen for OAuth callback
  useEffect(() => {
    function handleMessage(e) {
      if (e.data?.type === 'google-auth-success') {
        localStorage.setItem('google-cal-token', e.data.accessToken);
        if (e.data.refreshToken) localStorage.setItem('google-cal-refresh', e.data.refreshToken);
        localStorage.setItem('google-cal-expiry', String(Date.now() + (e.data.expiresIn || 3600) * 1000));
        setGoogleConnected(true);
        // Fetch calendar list so user can pick
        fetchCalendarList(e.data.accessToken);
      }
    }
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
  }, []);

  async function fetchCalendarList(token) {
    try {
      const res = await fetch(`/api/google-calendars?accessToken=${encodeURIComponent(token || localStorage.getItem('google-cal-token'))}`);
      const data = await res.json();
      if (data.calendars) {
        setGoogleCalendars(data.calendars);
        // If no calendars selected yet, show picker
        if (selectedCalendarIds.length === 0) setShowCalPicker(true);
      }
    } catch {}
  }

  // Fetch calendar list on mount if connected
  useEffect(() => {
    if (googleConnected && googleCalendars.length === 0) {
      fetchCalendarList();
    }
  }, [googleConnected]);

  // Get a valid access token, refreshing if needed
  async function getValidToken() {
    let token = localStorage.getItem('google-cal-token');
    const expiry = localStorage.getItem('google-cal-expiry');
    const refreshToken = localStorage.getItem('google-cal-refresh');

    // If token is still valid (with 60s buffer), use it
    if (token && expiry && Date.now() < Number(expiry) - 60000) return token;

    // Try to refresh
    if (refreshToken) {
      try {
        const res = await fetch(`/api/google-refresh?refreshToken=${encodeURIComponent(refreshToken)}`);
        const data = await res.json();
        if (data.accessToken) {
          localStorage.setItem('google-cal-token', data.accessToken);
          localStorage.setItem('google-cal-expiry', String(Date.now() + (data.expiresIn || 3600) * 1000));
          setGoogleConnected(true);
          return data.accessToken;
        }
      } catch {}
    }

    // Refresh failed — disconnect
    setGoogleConnected(false);
    localStorage.removeItem('google-cal-token');
    localStorage.removeItem('google-cal-expiry');
    return null;
  }

  // Fetch Google Calendar events from ALL selected calendars for the current month
  const fetchGoogleEvents = useCallback(async () => {
    if (selectedCalendarIds.length === 0) return;
    const token = await getValidToken();
    if (!token) return;
    setLoadingGoogle(true);
    try {
      // Every day on screen, not just the calendar month: the grey days either
      // side of a month, and a week that runs into the next month.
      const mStart = startOfWeek(startOfMonth(currentDate));
      // …and on a phone, as far down as the list has been scrolled.
      const gridEnd = endOfWeek(endOfMonth(currentDate));
      const mEnd = agendaEndMs > gridEnd.getTime() ? endOfWeek(new Date(agendaEndMs)) : gridEnd;
      const allEvents = [];
      for (const calId of selectedCalendarIds) {
        try {
          const res = await fetch(`/api/google-calendar?accessToken=${encodeURIComponent(token)}&timeMin=${mStart.toISOString()}&timeMax=${mEnd.toISOString()}&calendarId=${encodeURIComponent(calId)}`);
          const data = await res.json();
          if (data.needsAuth) {
            const newToken = await getValidToken();
            if (newToken) {
              const retry = await fetch(`/api/google-calendar?accessToken=${encodeURIComponent(newToken)}&timeMin=${mStart.toISOString()}&timeMax=${mEnd.toISOString()}&calendarId=${encodeURIComponent(calId)}`);
              const retryData = await retry.json();
              if (retryData.events) allEvents.push(...retryData.events);
            } else {
              setGoogleConnected(false);
              localStorage.removeItem('google-cal-token');
              break;
            }
          } else if (data.events) {
            // Tag each event with its calendar info
            const cal = googleCalendars.find(c => c.id === calId);
            const tagged = data.events.map(e => ({ ...e, _calColor: cal?.color, _calName: cal?.name }));
            allEvents.push(...tagged);
          }
        } catch {}
      }
      setGoogleEvents(allEvents);
    } catch {}
    setLoadingGoogle(false);
  }, [currentDate, selectedCalendarIds, googleCalendars, agendaEndMs]);

  useEffect(() => {
    if (googleConnected && selectedCalendarIds.length > 0) fetchGoogleEvents();
  }, [googleConnected, selectedCalendarIds, fetchGoogleEvents]);

  function connectGoogle() {
    window.open('/api/google-auth', 'google-auth', 'width=500,height=700,left=200,top=100');
  }

  function disconnectGoogle() {
    localStorage.removeItem('google-cal-token');
    localStorage.removeItem('google-cal-refresh');
    localStorage.removeItem('google-cal-expiry');
    localStorage.removeItem('google-cal-selected-multi');
    setGoogleConnected(false);
    setSelectedCalendarIds([]);
    setGoogleEvents([]);
    setGoogleCalendars([]);
  }

  const mStart = startOfMonth(currentDate);
  const mEnd = endOfMonth(currentDate);
  const days = eachDayOfInterval({ start: mStart, end: mEnd });
  const startPadding = getDay(mStart);

  // Fill in overlap days
  const calStart = new Date(mStart);
  calStart.setDate(calStart.getDate() - startPadding);
  const calDays = [];
  for (let i = 0; i < 42; i++) {
    const d = new Date(calStart);
    d.setDate(d.getDate() + i);
    calDays.push(d);
  }
  // Trim if last row is entirely next month
  const lastRow = calDays.slice(-7);
  const trimmed = lastRow.every(d => d.getMonth() !== currentDate.getMonth()) ? calDays.slice(0, -7) : calDays;
  // The days the week view shows: Sunday to Saturday, or — on a phone — every
  // week from this one down to as far as the list has been scrolled.
  const weekStart = startOfWeek(currentDate);
  const shownDays = Array.from({ length: endless ? 7 * weeksShown : 7 }, (_, i) => addDays(weekStart, i));
  const holidayMap = getHolidayMap([...new Set([...trimmed, ...shownDays].map(d => d.getFullYear()))]);

  // Yearly events are one doc each, so the grid expands their rule across the
  // visible weeks — that's how a repeating event shows up in years other than
  // the one it was created in. The range runs on past the month for a phone's
  // endless week.
  const gridStartMs = trimmed[0]?.getTime() ?? 0;
  const gridEndMs = Math.max(trimmed[trimmed.length - 1]?.getTime() ?? 0, shownDays[shownDays.length - 1].getTime());
  const recurringByDay = useMemo(() => {
    if (!gridStartMs || !gridEndMs) return {};
    const gridStart = new Date(gridStartMs);
    const gridEnd = new Date(gridEndMs);
    const rangeStart = new Date(gridStart.getFullYear(), gridStart.getMonth(), gridStart.getDate());
    const rangeEnd = new Date(gridEnd.getFullYear(), gridEnd.getMonth(), gridEnd.getDate(), 23, 59, 59);
    const map = {};
    for (const e of events) {
      if (e.cancelled || !isRecurring(e)) continue;
      for (const occ of occurrencesInRange(e, rangeStart, rangeEnd)) {
        const key = format(occ.start, 'yyyy-MM-dd');
        (map[key] = map[key] || []).push({ ...e, _occurrence: occ });
      }
    }
    return map;
  }, [events, gridStartMs, gridEndMs]);

  // Cancelled events are dropped from the grid — nothing is happening that day.
  function getRallyEventsForDay(day) {
    const oneOffs = events.filter(e => {
      if (e.cancelled || isRecurring(e)) return false;
      const d = e.date?.toDate ? e.date.toDate() : new Date(e.date);
      return isSameDay(d, day);
    });
    return [...oneOffs, ...(recurringByDay[format(day, 'yyyy-MM-dd')] || [])];
  }

  // All-day Google events arrive as date-only strings (e.g. "2026-07-18"). Parsing
  // those with `new Date(s)` treats them as UTC midnight, which lands on the
  // previous day in western timezones — so parse them as LOCAL dates instead.
  function parseGoogleDate(s) {
    if (typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s)) {
      const [y, m, dd] = s.split('-').map(Number);
      return new Date(y, m - 1, dd);
    }
    return new Date(s);
  }

  function getGoogleEventsForDay(day) {
    const dayStart = new Date(day.getFullYear(), day.getMonth(), day.getDate());
    return googleEvents.filter(e => {
      const start = parseGoogleDate(e.start);
      if (!e.allDay) return isSameDay(start, day);
      // Google's all-day end date is exclusive, so the last covered day is end − 1.
      const endEx = e.end ? parseGoogleDate(e.end) : new Date(start.getTime() + 86400000);
      const firstDay = new Date(start.getFullYear(), start.getMonth(), start.getDate());
      const lastDay = new Date(endEx.getFullYear(), endEx.getMonth(), endEx.getDate() - 1);
      return dayStart >= firstDay && dayStart <= lastDay;
    });
  }

  function prevMonth() {
    setCurrentDate(new Date(currentDate.getFullYear(), currentDate.getMonth() - 1, 1));
  }
  function nextMonth() {
    setCurrentDate(new Date(currentDate.getFullYear(), currentDate.getMonth() + 1, 1));
  }
  // The arrows step by whatever is showing. Moving starts the endless list
  // afresh from the new week.
  const goTo = (d) => { setCurrentDate(d); setWeeksShown(FIRST_WEEKS); };
  const prev = () => (view === 'week' ? goTo(addDays(currentDate, -7)) : prevMonth());
  const next = () => (view === 'week' ? goTo(addDays(currentDate, 7)) : nextMonth());

  // The week holding `currentDate`, Sunday first like the month grid.
  const weekEnd = shownDays[6];
  const weekTitle = weekStart.getMonth() === weekEnd.getMonth()
    ? `${format(weekStart, 'MMM d')} – ${format(weekEnd, 'd, yyyy')}`
    : weekStart.getFullYear() === weekEnd.getFullYear()
      ? `${format(weekStart, 'MMM d')} – ${format(weekEnd, 'MMM d, yyyy')}`
      : `${format(weekStart, 'MMM d, yyyy')} – ${format(weekEnd, 'MMM d, yyyy')}`;

  // A clock time for an event that has one; all-day events show none.
  function rallyTime(e) {
    if (e._occurrence) return e.allDay || e.dateTBD ? '' : format(e._occurrence.start, 'h:mm a');
    if (e.allDay || e.dateTBD) return '';
    const d = e.date?.toDate ? e.date.toDate() : new Date(e.date);
    return isNaN(d) ? '' : format(d, 'h:mm a');
  }
  function googleTime(e) {
    if (e.allDay) return '';
    const d = parseGoogleDate(e.start);
    return isNaN(d) ? '' : format(d, 'h:mm a');
  }
  // A day's events in the order they happen: all-day first, then by the clock.
  function dayEvents(day) {
    const rally = getRallyEventsForDay(day).map(e => ({ ...e, source: 'rally', _time: rallyTime(e) }));
    const google = getGoogleEventsForDay(day).map(e => ({ ...e, source: 'google', _time: googleTime(e) }));
    const minutes = (t) => {
      if (!t) return -1;
      const d = new Date(`2000-01-01 ${t}`);
      return isNaN(d) ? -1 : d.getHours() * 60 + d.getMinutes();
    };
    return [...rally, ...google].sort((a, b) => minutes(a._time) - minutes(b._time));
  }

  return (
    <div className={styles.page}>
      {sharingAvailability && <ShareAvailability onClose={() => setSharingAvailability(false)} />}
      <h1 style={{ fontSize: '1.5rem', fontWeight: 700, letterSpacing: '-0.02em', margin: '0 0 0.75rem' }}>Rally Calendar</h1>
      <div className={styles.topBar}>
        <div className={styles.header}>
          <button className={styles.navBtn} onClick={prev} aria-label={view === 'week' ? 'Previous week' : 'Previous month'}>‹</button>
          <h2 className={styles.monthTitle}>{endless ? `${format(weekStart, 'MMM d, yyyy')} on` : view === 'week' ? weekTitle : format(currentDate, 'MMMM yyyy')}</h2>
          <button className={styles.navBtn} onClick={next} aria-label={view === 'week' ? 'Next week' : 'Next month'}>›</button>
        </div>
        <div className={styles.viewBar}>
          <div className={styles.viewToggle} role="group" aria-label="Calendar view">
            <button type="button" className={view === 'month' ? styles.viewOn : styles.viewBtn} aria-pressed={view === 'month'} onClick={() => setView('month')}>Month</button>
            <button type="button" className={view === 'week' ? styles.viewOn : styles.viewBtn} aria-pressed={view === 'week'} onClick={() => setView('week')}>Week</button>
          </div>
          <button type="button" className={styles.todayBtn} onClick={() => goTo(new Date())}>Today</button>
          <button type="button" className={styles.todayBtn} onClick={() => setSharingAvailability(true)} data-testid="share-availability-open">📤 Share availability</button>
        </div>
        <div className={styles.googleBar}>
          {googleConnected ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
              <span style={{ fontSize: '0.78rem', color: 'var(--color-success)', fontWeight: 500 }}>
                {selectedCalendarIds.length > 0 ? `${selectedCalendarIds.length} calendar${selectedCalendarIds.length !== 1 ? 's' : ''} synced` : 'Google Calendar connected'}
              </span>
              {loadingGoogle && <span style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>Syncing...</span>}
              <button onClick={() => { fetchCalendarList(); setShowCalPicker(true); }} style={{ background: 'none', border: 'none', color: 'var(--color-accent)', fontSize: '0.72rem', cursor: 'pointer', fontFamily: 'inherit' }}>Manage Calendars</button>
              <button onClick={fetchGoogleEvents} style={{ background: 'none', border: 'none', color: 'var(--color-accent)', fontSize: '0.72rem', cursor: 'pointer', fontFamily: 'inherit' }}>Refresh</button>
              <button onClick={disconnectGoogle} style={{ background: 'none', border: 'none', color: 'var(--color-text-muted)', fontSize: '0.72rem', cursor: 'pointer', fontFamily: 'inherit' }}>Disconnect</button>
            </div>
          ) : (
            <button onClick={connectGoogle} style={{ padding: '0.35rem 0.85rem', border: '1px solid #4285F4', borderRadius: '6px', background: '#EEF3FF', color: '#4285F4', fontSize: '0.78rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
              <svg width="14" height="14" viewBox="0 0 48 48"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>
              Connect Google Calendar
            </button>
          )}
        </div>
      </div>

      {view === 'week' ? (
        <div className={styles.week} data-testid="week-view">
          {shownDays.map((day, i) => {
            const evts = dayEvents(day);
            const holidays = holidayMap[format(day, 'yyyy-MM-dd')] || [];
            // In the endless list, a heading wherever a new month begins (and
            // over the first day), so a long scroll still says where you are.
            const monthBreak = endless && (i === 0 || day.getDate() === 1);
            return (
              <Fragment key={day.toISOString()}>
              {monthBreak && <h3 className={styles.monthDivider}>{format(day, 'MMMM yyyy')}</h3>}
              <section className={`${styles.weekDay} ${isToday(day) ? styles.weekToday : ''}`} aria-label={format(day, 'EEEE, MMMM d')}>
                <div className={styles.weekDayHead}>
                  <span className={styles.weekDow}>{format(day, 'EEE')}</span>
                  <span className={styles.weekDate}>{format(day, 'MMM d')}</span>
                  {isToday(day) && <span className={styles.todayPill}>Today</span>}
                </div>
                <div className={styles.weekEvents}>
                  {holidays.map((name, i) => (
                    <span key={`h-${i}`} className={styles.weekHoliday}>🎉 {name}</span>
                  ))}
                  {(votingByDay[format(day, 'yyyy-MM-dd')] || []).map((v, vi) => (
                    <VotingChip key={`v-${vi}`} v={v} onOpen={openVoting} className={styles.weekVoting} />
                  ))}
                  {evts.map((e, i) => (
                    e.source === 'rally' ? (
                      <button
                        key={e._occurrence ? `${e.id}-${e._occurrence.year}` : e.id}
                        className={styles.weekEvent}
                        onClick={() => navigate(`/event/${e.id}`)}
                        title={e._occurrence ? `${e.title} — ${describeRecurrence(e.recurrence)}` : e.title}
                      >
                        {e._time && <span className={styles.weekTime}>{e._time}</span>}
                        <span className={styles.weekTitle}>{e._occurrence ? '🔁 ' : ''}{e.title}</span>
                      </button>
                    ) : (
                      <a key={e.id || i} className={`${styles.weekEvent} ${styles.weekGoogle}`} href={e.htmlLink} target="_blank" rel="noopener noreferrer" title={e.title}>
                        {e._time && <span className={styles.weekTime}>{e._time}</span>}
                        <span className={styles.weekTitle}>{e.title}</span>
                      </a>
                    )
                  ))}
                  {evts.length === 0 && holidays.length === 0 && !votingByDay[format(day, 'yyyy-MM-dd')] && <span className={styles.weekEmpty}>Nothing planned</span>}
                </div>
              </section>
              </Fragment>
            );
          })}
          {endless && <MoreDays done={weeksShown >= MAX_WEEKS} onMore={() => setWeeksShown(w => Math.min(w + MORE_WEEKS, MAX_WEEKS))} />}
        </div>
      ) : (
      <div className={styles.grid}>
        {['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map(d => (
          <div key={d} className={styles.dayLabel}>{d}</div>
        ))}
        {trimmed.map(day => {
          const isCurrentMonth = day.getMonth() === currentDate.getMonth();
          const rallyEvts = getRallyEventsForDay(day);
          const googleEvts = getGoogleEventsForDay(day);
          const allEvents = [...rallyEvts.map(e => ({ ...e, source: 'rally' })), ...googleEvts.map(e => ({ ...e, source: 'google' }))];
          return (
            <div key={day.toISOString()} className={`${styles.cell} ${isToday(day) ? styles.cellToday : ''} ${!isCurrentMonth ? styles.cellOther : ''}`}>
              <span className={styles.dayNum}>{format(day, 'd')}</span>
              {(holidayMap[format(day, 'yyyy-MM-dd')] || []).map((name, i) => (
                <span
                  key={`h-${i}`}
                  title={`${name} — holiday`}
                  style={{ display: 'block', padding: '0.05rem 0.3rem', marginBottom: '0.15rem', borderRadius: '4px', background: '#fff7ed', color: '#b45309', border: '1px solid #fed7aa', fontSize: '0.68rem', fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
                >
                  🎉 {name}
                </span>
              ))}
              {(votingByDay[format(day, 'yyyy-MM-dd')] || []).map((v, vi) => (
                <VotingChip key={`v-${vi}`} v={v} onOpen={openVoting} className={styles.votingChip} />
              ))}
              {allEvents.slice(0, 3).map((e, i) => (
                e.source === 'rally' ? (
                  <button
                    key={e._occurrence ? `${e.id}-${e._occurrence.year}` : e.id}
                    className={styles.eventChip}
                    onClick={() => navigate(`/event/${e.id}`)}
                    title={e._occurrence ? `${e.title} — ${describeRecurrence(e.recurrence)}` : e.title}
                  >
                    {e._occurrence ? '🔁 ' : ''}{e.title}
                  </button>
                ) : (
                  <a key={e.id || i} className={styles.googleChip} href={e.htmlLink} target="_blank" rel="noopener noreferrer" title={e.title}>
                    {e.title}
                  </a>
                )
              ))}
              {allEvents.length > 3 && <span className={styles.moreCount}>+{allEvents.length - 3} more</span>}
            </div>
          );
        })}
      </div>
      )}

      <div style={{ display: 'flex', gap: '1rem', marginTop: '0.75rem', fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>
        <span style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}><span style={{ width: '10px', height: '10px', borderRadius: '2px', background: 'var(--color-accent)' }} /> Rally Events</span>
        {Object.keys(votingByDay).length > 0 && <span style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>🗳️ Voting calendar</span>}
        {googleConnected && <span style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}><span style={{ width: '10px', height: '10px', borderRadius: '2px', background: '#4285F4' }} /> Google Calendar</span>}
      </div>

      {/* Calendar picker modal */}
      {showCalPicker && (
        <div style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 200, padding: '1rem' }}>
          <div style={{ background: 'var(--color-surface)', borderRadius: 'var(--radius-lg)', padding: '1.5rem', maxWidth: '400px', width: '100%', boxShadow: 'var(--shadow-lg)' }} onClick={e => e.stopPropagation()}>
            <h2 style={{ fontSize: '1.1rem', fontWeight: 700, margin: '0 0 0.25rem' }}>Choose Calendars</h2>
            <p style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)', margin: '0 0 1rem' }}>Select which Google Calendars to sync. Events from all selected calendars will appear on your calendar.</p>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', maxHeight: '300px', overflowY: 'auto' }}>
              {googleCalendars.map(cal => {
                const isSelected = selectedCalendarIds.includes(cal.id);
                return (
                <label
                  key={cal.id}
                  style={{
                    display: 'flex', alignItems: 'center', gap: '0.6rem', padding: '0.6rem 0.75rem',
                    border: isSelected ? '2px solid var(--color-accent)' : '1px solid var(--color-border)',
                    borderRadius: '8px', background: isSelected ? 'var(--color-accent-light)' : 'var(--color-surface)',
                    cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left', width: '100%', boxSizing: 'border-box',
                  }}
                >
                  <input
                    type="checkbox"
                    checked={isSelected}
                    onChange={() => {
                      setSelectedCalendarIds(prev => {
                        const next = isSelected ? prev.filter(id => id !== cal.id) : [...prev, cal.id];
                        localStorage.setItem('google-cal-selected-multi', JSON.stringify(next));
                        return next;
                      });
                    }}
                    style={{ accentColor: 'var(--color-accent)', width: '16px', height: '16px' }}
                  />
                  <span style={{ width: '12px', height: '12px', borderRadius: '50%', background: cal.color, flexShrink: 0 }} />
                  <span style={{ fontSize: '0.88rem', fontWeight: 500, color: 'var(--color-text)', flex: 1 }}>{cal.name}</span>
                  {cal.primary && <span style={{ fontSize: '0.65rem', color: 'var(--color-text-muted)' }}>Primary</span>}
                </label>
                );
              })}
              {googleCalendars.length === 0 && <p style={{ color: 'var(--color-text-muted)', fontSize: '0.85rem', textAlign: 'center', padding: '1rem 0' }}>Loading calendars...</p>}
            </div>
            <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.75rem' }}>
              <button onClick={() => setShowCalPicker(false)} style={{ flex: 1, padding: '0.55rem', border: 'none', borderRadius: '8px', background: 'var(--color-accent)', color: '#fff', fontSize: '0.88rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>Done ({selectedCalendarIds.length} selected)</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
