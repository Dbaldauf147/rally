import { useState } from 'react';
import { useEvents } from '../hooks/useEvents';
import { busyDays, suggestDates, toYmd } from '../lib/dateSuggest';
import { PERIODS, periodRange, availabilityMessage, dayLine } from '../lib/shareAvailability';
import { DateField } from './DateField';
import styles from './ShareAvailability.module.css';

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const ALL_DAYS = [0, 1, 2, 3, 4, 5, 6];

/* "When am I free?" as a text you can send: pick how far ahead to look and
   which days of the week count, and get back every day your Rally calendar has
   nothing on, weekday and date, ready for the share sheet or the clipboard.

   Busy means any event the Rally calendar shows on that day — a still-voting
   one too, since it's on the calendar (lib/dateSuggest.js, settledOnly off).
   Cancelled events and ones with no date yet don't count. */
export function ShareAvailability({ onClose }) {
  const { events } = useEvents();
  const today = toYmd(new Date());
  const [start, setStart] = useState(today);
  const [period, setPeriod] = useState('2w');
  const [weekdays, setWeekdays] = useState(ALL_DAYS);
  const [status, setStatus] = useState('');

  const range = periodRange(period, start || today);
  // A few months of days against the event list: cheap enough to work out on
  // every render rather than memoize.
  const result = range
    ? suggestDates({ ranges: [range], weekdays, busy: busyDays(events, { ...range, settledOnly: false }), today, max: 400 })
    : { dates: [], busy: [] };

  const message = range ? availabilityMessage({ dates: result.dates, from: range.from, to: range.to, today }) : '';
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
        <p className={styles.hint}>Days with an event on your Rally calendar are left out.</p>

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
          {result.dates.length === 0 ? 'No free days' : `${result.dates.length} free day${result.dates.length === 1 ? '' : 's'}`}
          {result.busy.length > 0 && ` · ${result.busy.length} busy`}
        </div>
        {weekdays.length === 0 && <p className={styles.hint}>Tick at least one day of the week.</p>}
        <pre className={styles.preview} data-testid="availability-text">{message}</pre>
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
