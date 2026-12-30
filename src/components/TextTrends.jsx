import { useEffect, useMemo, useState } from 'react';
import { API_BASE } from '../native';
import { PERIODS, rankTexts, textTrends } from '../lib/textTrends';
import styles from './TextTrends.module.css';

const TOP = 10;
const texts = (n) => `${n} text${n === 1 ? '' : 's'}`;
const shortDay = (key) => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }); };

/* Who texts you most, and how it changes: a row per person, with a bar for each
   of the last twelve weeks or months, all on one scale. Picking a bar ranks
   everyone by that week or month. `stamp` changes when a text comes in. */
export function TextTrends({ user, contacts, todayKey, stamp }) {
  const [counts, setCounts] = useState(null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [by, setBy] = useState('week');
  const [picked, setPicked] = useState(null); // index of a week or month
  const [showAll, setShowAll] = useState(false);

  useEffect(() => {
    const ctrl = new AbortController();
    (async () => {
      try {
        const res = await fetch(`${API_BASE}/api/text-trends`, { headers: { Authorization: `Bearer ${await user.getIdToken()}` }, signal: ctrl.signal });
        if (!res.ok) throw new Error(`text-trends answered ${res.status}`);
        setCounts((await res.json()).counts || {});
        setFailed(false);
      } catch (err) {
        if (ctrl.signal.aborted) return;
        console.warn('Could not load text counts', err);
        setFailed(true);
      }
    })();
    return () => ctrl.abort();
  }, [user, stamp, attempt]);

  const { periods, since, max, rows } = useMemo(() => textTrends(counts, contacts, by, todayKey), [counts, contacts, by, todayKey]);
  const ranked = rankTexts(rows, picked);
  const shown = showAll ? ranked : ranked.slice(0, TOP);
  const stretch = `${PERIODS} ${by}s`;
  const choose = (next) => { setBy(next); setPicked(null); };

  return (
    <section className={styles.card} aria-label="Who texts you most">
      <div className={styles.head}>
        <h2 className={styles.title}>Who texts you most</h2>
        <div className={styles.toggle} role="group" aria-label="Show by">
          {['week', 'month'].map(k => (
            <button key={k} type="button" aria-pressed={by === k} onClick={() => choose(k)}>{k === 'week' ? 'Weeks' : 'Months'}</button>
          ))}
        </div>
      </div>

      {failed && !counts ? (
        <p className={styles.note} role="alert">Couldn’t load your text counts. <button type="button" className={styles.link} onClick={() => setAttempt(n => n + 1)}>Try again</button></p>
      ) : !counts ? (
        <p className={styles.note} role="status">Loading…</p>
      ) : rows.length === 0 ? (
        <p className={styles.note}>{since ? `No texts in the last ${stretch}.` : 'Nothing counted yet. The next text from someone on this page starts the count.'}</p>
      ) : (
        <>
          <p className={styles.note} aria-live="polite">
            {picked == null
              ? <>Texts received in the last {stretch}. Pick a bar to rank everyone by that {by}.</>
              : <><b>{periods[picked].label}</b>{picked === PERIODS - 1 && ', so far'}. <button type="button" className={styles.link} onClick={() => setPicked(null)}>Show all {stretch}</button></>}
          </p>
          {picked != null && ranked.length === 0 && <p className={styles.note}>No texts that {by}.</p>}
          <ol className={styles.rows}>
            {shown.map((r) => {
              const change = picked == null && r.before != null ? r.total - r.before : null;
              return (
                <li key={r.id} className={styles.row}>
                  <span className={styles.name}>{r.name}</span>
                  <span className={styles.count}>
                    {texts(picked == null ? r.total : r.values[picked])}
                    {change != null && <small>{change === 0 ? 'same as' : `${Math.abs(change)} ${change > 0 ? 'more' : 'fewer'} than`} the {stretch} before</small>}
                  </span>
                  <span className={styles.bars}>
                    {r.values.map((v, i) => (
                      <button
                        key={periods[i].start}
                        type="button"
                        className={picked != null && picked !== i ? styles.dim : ''}
                        aria-pressed={picked === i}
                        aria-label={`${periods[i].label}: ${texts(v)} from ${r.name}`}
                        title={`${periods[i].label}: ${texts(v)}`}
                        onClick={() => setPicked(picked === i ? null : i)}
                      ><span style={{ height: v ? `max(3px, ${(v / max) * 100}%)` : 0 }} /></button>
                    ))}
                  </span>
                </li>
              );
            })}
          </ol>
          {shown.length > 0 && <p className={styles.axis} aria-hidden="true"><span>{periods[0].label}</span><span>This {by}</span></p>}
          {ranked.length > TOP && <button type="button" className={styles.link} onClick={() => setShowAll(v => !v)}>{showAll ? `Show the top ${TOP}` : `Show all ${ranked.length}`}</button>}
          <p className={styles.foot}>Counting since {shortDay(since)}. Only texts you receive: one-word texts and texts you send aren’t counted.</p>
        </>
      )}
    </section>
  );
}
