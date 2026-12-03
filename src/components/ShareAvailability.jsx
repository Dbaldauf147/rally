import { useEffect, useState } from 'react';
import { useEvents } from '../hooks/useEvents';
import { busyDays, suggestDates, toYmd } from '../lib/dateSuggest';
import { PERIODS, periodRange, availabilityMessage, dayLine, googleBusyDays, mergeBusy } from '../lib/shareAvailability';
import { isGoogleCalendarConnected, fetchGoogleCalendarEvents } from '../googleCalendar';
import { DateField } from './DateField';
import styles from './ShareAvailability.module.css';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

// The Google calendars the Rally Calendar page shows (its "Manage Calendars"
// picks), else the primary one.
function googleCalendarIds() {
  try {
    const ids = JSON.parse(localStorage.getItem('google-cal-selected-multi') || '[]');
    return Array.isArray(ids) && ids.length ? ids : ['primary'];
  } catch {
    return ['primary'];
  }
}

/* The Google Calendar events between two days, from every calendar the Rally
   Calendar shows. { events, state } where state is 'off' (not connected),
   'loading', 'ok' or 'error'. */
function useGoogleEvents(from, to) {
  const [got, setGot] = useState({ key: '', events: [], state: 'loading' });
  const key = `${from}|${to}`;
  const connected = isGoogleCalendarConnected();
  useEffect(() => {
    if (!connected || !from || !to) return undefined;
    let live = true;
    const [y1, m1, d1] = from.split('-').map(Number);
    const [y2, m2, d2] = to.split('-').map(Number);
    const timeMin = new Date(y1, m1 - 1, d1).toISOString();
    const timeMax = new Date(y2, m2 - 1, d2 + 1).toISOString();
    Promise.allSettled(googleCalendarIds().map((calendarId) => fetchGoogleCalendarEvents({ timeMin, timeMax, calendarId })))
      .then((results) => {
        if (!live) return;
        const ok = results.filter((r) => r.status === 'fulfilled');
        setGot({ key, events: ok.flatMap((r) => r.value), state: ok.length ? 'ok' : 'error' });
      });
    return () => { live = false; };
  }, [connected, from, to, key]);
  if (!connected) return { events: [], state: 'off' };
  return got.key === key ? got : { events: [], state: 'loading' };
}

/* "When am I free?" as a text you can send: pick how far ahead to look and
   which days of the week count, and get back every day your Rally calendar has
   nothing on, weekday and date, ready for the share sheet or the clipboard.

   Busy means any event the Rally calendar shows on that day: Rally events,
   still-voting ones too (lib/dateSuggest.js, settledOnly off), and the Google
   Calendar events it lays alongside them, fetched here for the whole period.
   Cancelled events and ones with no date yet don't count. Nothing can be
   shared until the Google events are in, so a half-checked list never goes out. */
export function ShareAvailability({ onClose }) {
  const { events } = useEvents();
  const today = toYmd(new Date());
  const [start, setStart] = useState(today);
  const [period, setPeriod] = useState('2w');
  const [weekdays, setWeekdays] = useState(ALL_DAYS);
  const [status, setStatus] = useState('');

  const range = periodRange(period, start || today);
  const google = useGoogleEvents(range?.from, range?.to);
  // A few months of days against the event lists: cheap enough to work out on
  // every render rather than memoize.
  const result = range
    ? suggestDates({
      ranges: [range],
      weekdays,
      busy: mergeBusy(busyDays(events, { ...range, settledOnly: false }), googleBusyDays(google.events, range)),
      today,
      max: 400,
    })
    : { dates: [], busy: [] };

  const ready = range && google.state !== 'loading';
  const message = ready ? availabilityMessage({ dates: result.dates, today }) : '';
  const toggleDay = (wd) => setWeekdays((w) => (w.includes(wd) ? w.filter((x) => x !== wd) : [...w, wd].sort()));

  async function copy() {
    try {
      await navigator.clipboard.writeText(message);
      setStatus('Copied');
    } catch {
      setStatus('Couldn’t copy — select the text above instead');
    }
  }

  async function share() {
    setStatus('');
    if (navigator.share) {
      try {
        await navigator.share({ text: message });
        return;
      } catch (err) {
        if (err?.name === 'AbortError') return; // closed the share sheet
      }
    }
    await copy();
  }

  return (
    <>
      <div className={styles.scrim} onClick={onClose} />
      <div className={styles.sheet} role="dialog" aria-label="Share my availability" data-testid="share-availability">
        <div className={styles.head}>
          <strong>Share my availability</strong>
          <button type="button" className={styles.link} onClick={onClose}>Close</button>
        </div>
        <p className={styles.hint}>
          Days with an event on your Rally calendar are left out
          {google.state === 'off' ? '.' : ', Google Calendar events included.'}
        </p>
        {google.state === 'error' && <p className={styles.warn}>Couldn’t read your Google Calendar — only Rally events were checked.</p>}

        <div className={styles.label}>Starting</div>
        <DateField className={styles.date} value={start} min={today} onChange={(e) => setStart(e.target.value)} aria-label="Starting" clearable={false} />

        <div className={styles.label}>For the next</div>
        <div className={styles.chips} role="group" aria-label="How far ahead">
          {PERIODS.map((p) => (
            <button key={p.key} type="button" aria-pressed={period === p.key} className={period === p.key ? styles.chipOn : styles.chip} onClick={() => setPeriod(p.key)}>
              {p.label}
            </button>
          ))}
        </div>

        <div className={styles.label}>On</div>
        <div className={styles.chips} role="group" aria-label="Days of the week">
          {WEEKDAYS.map((name, wd) => (
            <button key={name} type="button" aria-pressed={weekdays.includes(wd)} className={weekdays.includes(wd) ? styles.chipOn : styles.chip} onClick={() => toggleDay(wd)}>
              {name}
            </button>
          ))}
        </div>

        <div className={styles.label} data-testid="availability-count">
          {!ready ? 'Checking…' : result.dates.length === 0 ? 'No free days' : `${result.dates.length} free day${result.dates.length === 1 ? '' : 's'}`}
          {ready && result.busy.length > 0 && ` · ${result.busy.length} busy`}
        </div>
        {weekdays.length === 0 && <p className={styles.hint}>Tick at least one day of the week.</p>}
        <pre className={styles.preview} data-testid="availability-text">{ready ? message : 'Checking your Google Calendar…'}</pre>
        {result.busy.length > 0 && (
          <details className={styles.busy}>
            <summary>Left out</summary>
            <ul>
              {result.busy.map((b) => (
                <li key={b.date}>{dayLine(b.date, today.slice(0, 4))} — {b.titles.join(', ')}</li>
              ))}
            </ul>
          </details>
        )}

        <div className={styles.actions}>
          <button type="button" className={styles.primary} onClick={share} disabled={!message} data-testid="availability-share">Share</button>
          <button type="button" className={styles.secondary} onClick={copy} disabled={!message}>Copy</button>
          {status && <span className={styles.status}>{status}</span>}
        </div>
      </div>
    </>
  );
}
