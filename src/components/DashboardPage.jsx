import React, { useState, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import { collection, getDocs } from 'firebase/firestore';
import { db } from '../firebase';
import { useEvents } from '../hooks/useEvents';
import { useAuth } from '../contexts/AuthContext';
import { EventForm } from './EventForm';
import { isRecurring } from '../lib/recurrence';
import { seriesStatus } from '../lib/pollSeries';
import { splitShowingLater, dashboardShowDay } from '../lib/dashboardFrom';
import { EventCard } from './EventCard';
import styles from './DashboardPage.module.css';

// Phone widths get a single date-sorted list instead of the stage/category board.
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

export function DashboardPage() {
  const { user } = useAuth();
  // Organizer-only nudges on a card (a yearly guest list waiting to be confirmed).
  const isOrganizer = (e) => e.members?.[user?.uid]?.role === 'owner' || (!!user?.uid && e.createdBy === user.uid);
  const { events, createEvent } = useEvents();
  const navigate = useNavigate();
  const [showCreate, setShowCreate] = useState(false);
  const [createType, setCreateType] = useState('event');
  const isMobile = useIsMobile();
  const [showPast, setShowPast] = useState(false);
  const [showCancelled, setShowCancelled] = useState(false);
  const [showLater, setShowLater] = useState(false);

  const [dateOptionCounts, setDateOptionCounts] = useState({});
  const [dateOptionMonths, setDateOptionMonths] = useState({}); // eventId -> Set of "YYYY-MM"
  const [votingProgress, setVotingProgress] = useState({}); // eventId -> { voted, total, pct }

  useEffect(() => {
    if (events.length === 0) return;
    (async () => {
      const counts = {};
      const months = {};
      const progress = {};
      for (const e of events) {
        try {
          const snap = await getDocs(collection(db, 'events', e.id, 'dateOptions'));
          // Exclude closed/cancelled date options from counts and month buckets
          const openDocs = snap.docs.filter(d => !d.data().closed);
          counts[e.id] = openDocs.length;
          const monthSet = new Set();
          // Per-user count of how many OPEN options they've actually voted on (not 'none')
          const userOpenVoteCount = {};
          for (const d of openDocs) {
            const data = d.data();
            if (data.startDate) {
              const ym = data.startDate.substring(0, 7);
              monthSet.add(ym);
            }
            if (data.votes) {
              for (const [uid, v] of Object.entries(data.votes)) {
                if (v && v.vote && v.vote !== 'none') {
                  userOpenVoteCount[uid] = (userOpenVoteCount[uid] || 0) + 1;
                }
              }
            }
          }
          months[e.id] = [...monthSet];
          // Merge event.members with any poll voters (matches EventDetail's member list)
          const merged = { ...(e.members || {}) };
          for (const d of openDocs) {
            const votes = d.data().votes || {};
            for (const voterId of Object.keys(votes)) {
              if (!merged[voterId]) merged[voterId] = { role: 'viewer', fromVotes: true };
            }
          }
          // Filter out null/invalid entries (EventDetail does the same at line 300)
          const memberEntries = Object.entries(merged).filter(([, m]) => m != null && typeof m === 'object');
          // Per-member own status, then apply plus-one inheritance (matches EventDetail getGroup)
          // Voted = voted on every open option, so a newly suggested date drops the bar
          // until everyone has weighed in on it.
          const ownStatus = {};
          for (const [uid, m] of memberEntries) {
            if (m.skipVote) ownStatus[uid] = 'skip';
            else if (openDocs.length > 0 && (userOpenVoteCount[uid] || 0) >= openDocs.length) ownStatus[uid] = 'voted';
            else ownStatus[uid] = 'waiting';
          }
          const priority = { voted: 0, skip: 1, waiting: 2 };
          const effectiveStatus = {};
          for (const [uid, m] of memberEntries) {
            const own = ownStatus[uid];
            if (!m.plusOneOf || !(m.plusOneOf in ownStatus)) {
              effectiveStatus[uid] = own;
              continue;
            }
            const linked = ownStatus[m.plusOneOf];
            effectiveStatus[uid] = (priority[own] ?? 2) <= (priority[linked] ?? 2) ? own : linked;
          }
          // Denominator excludes skip; numerator is anyone effectively voted
          let anyVoted = 0;
          let totalUnits = 0;
          for (const uid of Object.keys(effectiveStatus)) {
            const s = effectiveStatus[uid];
            if (s === 'skip') continue;
            totalUnits++;
            if (s === 'voted') anyVoted++;
          }
          const pct = totalUnits > 0 && openDocs.length > 0
            ? Math.round((anyVoted / totalUnits) * 100)
            : 0;
          progress[e.id] = { voted: anyVoted, total: totalUnits, pct };
        } catch {
          counts[e.id] = 0;
          months[e.id] = [];
          progress[e.id] = { voted: 0, total: 0, pct: 0 };
        }
      }
      setDateOptionCounts(counts);
      setDateOptionMonths(months);
      setVotingProgress(progress);
    })();
  }, [events]);

  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  // Categorize events by stage
  function getEventStage(e) {
    const stage = e.stage || 'voting';
    if (stage === 'finalized') {
      // Check if the finalized date is in the past
      const d = e.date?.toDate?.() || new Date(e.date);
      if (d < today) return 'past';
      return 'finalized';
    }
    // If no date options exist yet, it's "created" stage
    if (stage === 'voting') return 'voting';
    return 'voting';
  }

  // Events this person asked to be shown from a later day stay off the board
  // and wait in their own collapsed group (lib/dashboardFrom.js). Cancelled
  // ones are left where they are: they already have a group of their own.
  const { showing: allEvents, later: laterEvents } = splitShowingLater(
    events.filter(e => !e.cancelled), user?.uid, now,
  );
  events.forEach(e => { if (e.cancelled) allEvents.push(e); });
  const showsFromLabel = (e) => {
    const d = dashboardShowDay(e, user?.uid, now);
    if (!d) return '';
    return `Shows from ${d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' } : {}) })}`;
  };
  const laterSection = laterEvents.length > 0 && (
    <div className={styles.cancelledWrap} data-testid="showing-later">
      <button className={styles.pastToggle} onClick={() => setShowLater(v => !v)} aria-expanded={showLater}>
        {showLater ? '▾' : '▸'} Showing later ({laterEvents.length})
      </button>
      {showLater && (
        <div className={isMobile ? styles.mobileList : styles.grid} style={{ marginTop: '0.6rem' }}>
          {laterEvents.map(e => (
            <div key={e.id} className={styles.laterItem}>
              <span className={styles.laterBadge}>🕒 {showsFromLabel(e)}</span>
              <EventCard event={e} onClick={() => navigate(`/event/${e.id}`)} isOrganizer={isOrganizer(e)} />
            </div>
          ))}
        </div>
      )}
    </div>
  );
  const created = allEvents.filter(e => getEventStage(e) === 'voting' && !e.stage);
  const voting = allEvents.filter(e => getEventStage(e) === 'voting' && (e.stage === 'voting' || (!e.stage && false)));
  const finalized = allEvents.filter(e => getEventStage(e) === 'finalized');
  const pastEvents = allEvents.filter(e => getEventStage(e) === 'past');

  // Simpler: just use the stage field + date check.
  // The board and Past Events leave cancelled events out — they get their own
  // section at the bottom, beside the past ones.
  const liveEvents = allEvents.filter(e => !e.cancelled);
  const cancelledEvents = allEvents.filter(e => e.cancelled)
    .sort((a, b) => (b.date?.toDate?.() || new Date(b.date)) - (a.date?.toDate?.() || new Date(a.date)));
  const createdEvents = liveEvents.filter(e => {
    if (e.stage === 'finalized') return false;
    if (e.stage === 'created') return true;
    // No explicit stage — check if any date options exist
    const count = dateOptionCounts[e.id];
    if (count === undefined) return false; // still loading
    return count === 0;
  });
  const votingEvents = liveEvents.filter(e => {
    if (e.stage === 'finalized' || e.stage === 'created') return false;
    // Has date options = actively voting
    const count = dateOptionCounts[e.id];
    if (count === undefined) return !e.stage || e.stage === 'voting'; // fallback while loading
    return count > 0;
  });
  const finalizedEvents = liveEvents.filter(e => {
    if (e.stage !== 'finalized') return false;
    const d = e.date?.toDate?.() || new Date(e.date);
    return d >= today;
  });
  const pastFinalizedEvents = liveEvents.filter(e => {
    if (e.stage !== 'finalized') return false;
    const d = e.date?.toDate?.() || new Date(e.date);
    return d < today;
  }).sort((a, b) => (b.date?.toDate?.() || new Date(b.date)) - (a.date?.toDate?.() || new Date(a.date))); // newest first
  const bookedEvents = finalizedEvents.filter(e => e.travelBooked);
  const itineraryCompletedEvents = finalizedEvents.filter(e => e.itineraryComplete && !e.travelBooked);
  const unbookedFinalizedEvents = finalizedEvents.filter(e => !e.itineraryComplete && !e.travelBooked);

  // Badge on the Recurring button, so the count is visible without opening it.
  const recurringCount = events.filter(e => (isRecurring(e) && !e.cancelled) || seriesStatus(e)).length;

  async function handleCreateEvent(data) {
    setShowCreate(false);
    try {
      const id = await createEvent(data);
      if (id) {
        navigate(`/event/${id}`);
      } else {
        // If createEvent returned no ID, event may have failed - show alert
        alert('Event may not have saved. Check your Firestore connection.');
      }
    } catch (err) {
      console.error('Create event error:', err);
      alert('Error creating event: ' + err.message);
    }
  }

  const greeting = (() => {
    const h = now.getHours();
    if (h < 12) return 'Good morning';
    if (h < 17) return 'Good afternoon';
    return 'Good evening';
  })();

  // --- Mobile Home: one date-sorted list of event pills, past events collapsed
  // on top. An event counts as "past" only once its END day has passed, so a
  // trip that's currently happening stays in the main list until it's over.
  const dayOf = (d) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const mStart = (e) => {
    if (e.date) return e.date.toDate?.() || new Date(e.date);
    const months = (dateOptionMonths[e.id] || []).slice().sort();
    if (months[0]) { const [y, m] = months[0].split('-'); return new Date(+y, +m - 1, 1); }
    return null;
  };
  // Effective last day of the trip. Mirrors EventDetail's guard against stale
  // endDate values (a known data quirk): an endDate earlier than the start, or
  // more than 60 days out, is treated as bogus and collapsed to the start day —
  // otherwise a leftover far-future endDate keeps a finished trip "happening".
  const mEnd = (e) => {
    const start = mStart(e);
    const endRaw = e.endDate?.toDate?.() || (e.endDate ? new Date(e.endDate) : null);
    if (!endRaw || isNaN(endRaw.getTime())) return start;
    if (!start || isNaN(start.getTime())) return endRaw;
    if (dayOf(endRaw) < dayOf(start)) return start;
    if (Math.floor((dayOf(endRaw) - dayOf(start)) / 86400000) > 60) return start;
    return endRaw;
  };
  const mIsPast = (e) => {
    if (e.stage !== 'finalized') return false; // still planning → never "past"
    const end = mEnd(e);
    if (!end || isNaN(end.getTime())) return false;
    return dayOf(end) < today;
  };
  const mIsNow = (e) => {
    if (e.stage !== 'finalized') return false;
    const s = mStart(e);
    if (!s || isNaN(s.getTime())) return false;
    const end = mEnd(e);
    const endDay = end && !isNaN(end.getTime()) ? dayOf(end) : dayOf(s);
    return dayOf(s) <= today && today <= endDay;
  };
  const byStart = (a, b) => {
    const da = mStart(a), db = mStart(b);
    const va = da && !isNaN(da.getTime()) ? da.getTime() : Infinity;
    const vb = db && !isNaN(db.getTime()) ? db.getTime() : Infinity;
    return va - vb;
  };
  // Cancelled events are noise among live plans, so they're pulled out of both
  // lists into their own collapsed group at the bottom — hidden until asked for.
  const mCancelled = allEvents.filter(e => e.cancelled).sort(byStart);
  const mUpcoming = allEvents.filter(e => !e.cancelled && !mIsPast(e)).sort(byStart);
  const mPast = allEvents.filter(e => !e.cancelled && mIsPast(e)).sort((a, b) => (mEnd(b)?.getTime() || 0) - (mEnd(a)?.getTime() || 0));

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <div>
          <p className={styles.greeting}>{greeting}, {user?.displayName?.split(' ')[0] || 'there'}</p>
          <h1 className={styles.title}>Your Dashboard</h1>
        </div>
        <div className={styles.headerActions}>
          <button
            className={`${styles.createBtn} ${styles.createBtnAlt}`}
            onClick={() => navigate('/recurring')}
            title="See and edit every event that repeats"
          >
            🔁 Recurring{recurringCount > 0 ? ` (${recurringCount})` : ''}
          </button>
          <button className={styles.createBtn} onClick={() => { setCreateType('event'); setShowCreate(true); }}>
            + New Event
          </button>
          <button className={`${styles.createBtn} ${styles.createBtnAlt}`} onClick={() => { setCreateType('trip'); setShowCreate(true); }}>
            + Plan Trip
          </button>
        </div>
      </div>

      {events.length === 0 ? (
        <div className={styles.empty}>
          <div className={styles.emptyIcon}>🗓</div>
          <h2 className={styles.emptyTitle}>No events yet</h2>
          <p className={styles.emptyDesc}>Create your first event or trip to start planning with friends and family.</p>
          <button className={styles.createBtn} onClick={() => setShowCreate(true)}>+ Create Event</button>
        </div>
      ) : isMobile ? (
        <>
          {mPast.length > 0 && (
            <div className={styles.pastWrap}>
              <button className={styles.pastToggle} onClick={() => setShowPast(v => !v)} aria-expanded={showPast}>
                {showPast ? '▾' : '▸'} Past events ({mPast.length})
              </button>
              {showPast && (
                <div className={styles.mobileList} style={{ marginTop: '0.6rem' }}>
                  {mPast.map(e => <EventCard key={e.id} event={e} onClick={() => navigate(`/event/${e.id}`)} />)}
                </div>
              )}
            </div>
          )}
          <div className={styles.mobileList}>
            {mUpcoming.length === 0 ? (
              <p className={styles.emptyDesc} style={{ textAlign: 'left' }}>No upcoming events.</p>
            ) : mUpcoming.map(e => {
              const pct = (e.stage !== 'finalized' && dateOptionCounts[e.id] > 0) ? (votingProgress[e.id]?.pct ?? 0) : undefined;
              return (
                <div key={e.id} className={styles.mobileItem}>
                  {mIsNow(e) && <span className={styles.nowBadge}>🟢 Happening now</span>}
                  <EventCard event={e} onClick={() => navigate(`/event/${e.id}`)} votePct={pct} isOrganizer={isOrganizer(e)} />
                </div>
              );
            })}
          </div>
          {laterSection}
          {mCancelled.length > 0 && (
            <div className={styles.cancelledWrap}>
              <button className={styles.pastToggle} onClick={() => setShowCancelled(v => !v)} aria-expanded={showCancelled}>
                {showCancelled ? '▾' : '▸'} Cancelled ({mCancelled.length})
              </button>
              {showCancelled && (
                <div className={styles.mobileList} style={{ marginTop: '0.6rem' }}>
                  {mCancelled.map(e => <EventCard key={e.id} event={e} onClick={() => navigate(`/event/${e.id}`)} />)}
                </div>
              )}
            </div>
          )}
        </>
      ) : (
        <>
          {(() => {
            const stages = [
              { key: 'created', label: 'Created', color: '#9CA3AF', events: createdEvents },
              { key: 'voting', label: 'Voting', color: '#F59E0B', events: votingEvents },
              { key: 'finalized', label: 'Date Finalized', color: '#6366F1', events: unbookedFinalizedEvents },
              { key: 'itinerary', label: 'Itinerary Completed', color: '#0891b2', events: itineraryCompletedEvents },
              { key: 'booked', label: 'Travel & Lodging', color: '#16a34a', events: bookedEvents },
            ];

            // Derive the anchor month (YYYY-MM) for each event.
            const anchorMonth = (e, stageKey) => {
              if (stageKey === 'voting') {
                const months = (dateOptionMonths[e.id] || []).slice().sort();
                return months[0] || null;
              }
              if (stageKey === 'created') return null;
              const d = e.date?.toDate?.() || (e.date ? new Date(e.date) : null);
              if (!d || isNaN(d)) return null;
              const y = d.getFullYear();
              const m = String(d.getMonth() + 1).padStart(2, '0');
              return `${y}-${m}`;
            };

            // Collect all months present across any stage (excluding Created/no-date).
            const allMonthSet = new Set();
            for (const stage of stages) {
              for (const e of stage.events) {
                const m = anchorMonth(e, stage.key);
                if (m) allMonthSet.add(m);
              }
            }
            const sortedMonths = Array.from(allMonthSet).sort();
            const monthLabel = (ym) => {
              const [y, m] = ym.split('-');
              const d = new Date(parseInt(y), parseInt(m) - 1, 1);
              return d.toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
            };

            // Group each stage's events by month, remembering leftovers with no month.
            const byStage = {};
            for (const stage of stages) {
              const bucket = { noDate: [] };
              for (const m of sortedMonths) bucket[m] = [];
              for (const e of stage.events) {
                const m = anchorMonth(e, stage.key);
                if (m && bucket[m]) bucket[m].push(e);
                else bucket.noDate.push(e);
              }
              byStage[stage.key] = bucket;
            }

            const rows = [];
            for (const m of sortedMonths) rows.push({ key: m, label: monthLabel(m), isNoDate: false });
            // Add a 'No date yet' row only if any stage has leftovers there.
            const hasNoDate = stages.some(s => byStage[s.key].noDate.length > 0);
            if (hasNoDate) rows.push({ key: '__nodate', label: 'No date yet', isNoDate: true });

            return (
              <div className={styles.stageBoard}>
                {/* Header row: empty corner + 5 stage headers */}
                <div className={styles.stageBoardHeader} />
                {stages.map(col => (
                  <div
                    key={col.key}
                    className={styles.kanbanColHeader}
                    style={{ borderBottomColor: col.color, color: col.color, background: `${col.color}08`, borderRadius: 'var(--radius-lg) var(--radius-lg) 0 0' }}
                  >
                    {col.label}
                    <span className={styles.kanbanColCount}>{col.events.length}</span>
                  </div>
                ))}

                {/* Body rows: each row is a month (or the 'No date yet' row) */}
                {rows.length === 0 ? (
                  <div className={styles.stageBoardEmpty} style={{ gridColumn: '1 / span 6' }}>
                    No events yet
                  </div>
                ) : rows.map(row => (
                  <React.Fragment key={row.key}>
                    <div className={styles.stageMonthLabel}>{row.label}</div>
                    {stages.map(col => {
                      const bucket = byStage[col.key];
                      const cellEvents = row.isNoDate ? bucket.noDate : bucket[row.key];
                      return (
                        <div key={col.key} className={styles.stageCell}>
                          {cellEvents.length === 0 ? (
                            <div className={styles.stageCellEmpty}>—</div>
                          ) : cellEvents.map(e => {
                            const pct = col.key === 'voting' ? (votingProgress[e.id]?.pct ?? 0) : undefined;
                            return (
                              <EventCard
                                key={e.id}
                                event={e}
                                onClick={() => navigate(`/event/${e.id}`)}
                                votePct={pct}
                                isOrganizer={isOrganizer(e)}
                              />
                            );
                          })}
                        </div>
                      );
                    })}
                  </React.Fragment>
                ))}
              </div>
            );
          })()}
          {laterSection}
          {pastFinalizedEvents.length > 0 && (
            <section className={styles.section}>
              <h2 className={styles.sectionTitle}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
                  <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: '#9CA3AF' }} />
                  Past Events ({pastFinalizedEvents.length})
                </span>
              </h2>
              <div className={styles.grid}>
                {pastFinalizedEvents.map(e => <EventCard key={e.id} event={e} onClick={() => navigate(`/event/${e.id}`)} />)}
              </div>
            </section>
          )}
          {cancelledEvents.length > 0 && (
            <section className={styles.section}>
              <h2 className={styles.sectionTitle}>
                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem' }}>
                  <span style={{ width: '8px', height: '8px', borderRadius: '50%', background: '#dc2626' }} />
                  Cancelled Events ({cancelledEvents.length})
                </span>
              </h2>
              <div className={styles.grid}>
                {cancelledEvents.map(e => <EventCard key={e.id} event={e} onClick={() => navigate(`/event/${e.id}`)} />)}
              </div>
            </section>
          )}
        </>
      )}

      {showCreate && (
        <div className={styles.modalOverlay} onClick={() => setShowCreate(false)}>
          <div className={styles.modal} onClick={e => e.stopPropagation()}>
            <button className={styles.modalClose} onClick={() => setShowCreate(false)}>&times;</button>
            <EventForm onSave={handleCreateEvent} onCancel={() => setShowCreate(false)} />
          </div>
        </div>
      )}
    </div>
  );
}
