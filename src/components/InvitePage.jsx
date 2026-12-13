import { useState, useEffect } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { collection, query, where, getDocs, doc, getDoc, updateDoc, arrayUnion, deleteField } from 'firebase/firestore';
import { db } from '../firebase';
import { findMemberKey } from '../lib/members';
import { useAuth } from '../contexts/AuthContext';
import { formatWhen } from '../lib/eventTime';
import styles from './InvitePage.module.css';

export function InvitePage() {
  const { token } = useParams();
  const { user } = useAuth();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();
  const tab = searchParams.get('tab');
  const tabSuffix = tab ? `?tab=${encodeURIComponent(tab)}` : '';
  const [event, setEvent] = useState(null);
  const [loading, setLoading] = useState(true);
  const [joining, setJoining] = useState(false);
  const [joined, setJoined] = useState(false);
  const [needsAuth, setNeedsAuth] = useState(false);

  useEffect(() => {
    const timeout = setTimeout(() => setLoading(false), 5000);
    async function load() {
      try {
        const q = query(collection(db, 'events'), where('shareToken', '==', token));
        const snap = await getDocs(q);
        if (!snap.empty) {
          const d = snap.docs[0];
          setEvent({ id: d.id, ...d.data() });
        }
      } catch (err) {
        console.error('Invite load error:', err);
        setNeedsAuth(true);
      }
      clearTimeout(timeout);
      setLoading(false);
    }
    load();
    return () => clearTimeout(timeout);
  }, [token]);

  // Someone who isn't signed in has no use for a sign-up wall: send them to the
  // event's poll, where they pick their own name off the guest list and vote or
  // RSVP. The itinerary link still lands here — that view lives on the event page.
  useEffect(() => {
    if (user || !event || tab === 'itinerary') return;
    navigate(`/poll/${event.id}?name=Friend`, { replace: true });
  }, [user, event, tab, navigate]);

  async function handleJoin() {
    if (!user || !event) return;
    setJoining(true);
    const updates = {
      [`members.${user.uid}`]: { role: 'viewer', rsvp: 'pending', name: user.displayName || user.email || '', email: user.email || '' },
      memberUids: arrayUnion(user.uid),
    };
    // Check whether they're already a member under a different key — by email,
    // phone or name, not email alone, since someone invited by phone or added
    // by name would otherwise join as a second row.
    if (event.members) {
      const key = findMemberKey(event.members, { email: user.email, name: user.displayName }, { skipKey: user.uid });
      const m = key ? event.members[key] : null;
      if (m) {
        // Merge the existing row (rsvp, phone, plusOneOf, …) into the uid-keyed entry
        updates[`members.${user.uid}`] = { ...m, name: user.displayName || m.name || '', email: user.email || m.email || '' };
        // Retire the old key with deleteField(), not null — null leaves an explicit
        // null in the members map that every reader has to filter out and that still
        // counts toward member totals. memberUids is rewritten in the same write
        // (Firestore won't take arrayUnion and arrayRemove on one field) so the dead
        // key can't keep matching array-contains and leave the event on that
        // person's dashboard.
        updates[`members.${key}`] = deleteField();
        updates.memberUids = [...new Set([
          ...(event.memberUids || []).filter(u => u !== key),
          user.uid,
        ])];
      }
    }
    await updateDoc(doc(db, 'events', event.id), updates);
    setJoined(true);
    setJoining(false);
    setTimeout(() => navigate(`/event/${event.id}${tabSuffix}`), 1000);
  }

  if (loading || (!user && event && tab !== 'itinerary')) return <div className={styles.page}><p className={styles.loading}>Loading invite...</p></div>;
  if (needsAuth || (!event && !user)) return (
    <div className={styles.page}>
      <div className={styles.card}>
        <p className={styles.inviteLabel}>You've been invited!</p>
        <h1 className={styles.title}>Sign in to view this event</h1>
        <p style={{ fontSize: '0.88rem', color: 'var(--color-text-muted)', margin: '0 0 1.5rem' }}>Create a free account or sign in to see the event details and RSVP.</p>
        <button className={styles.joinBtn} onClick={() => navigate(`/login?redirect=${encodeURIComponent(`/invite/${token}${tabSuffix}`)}`)}>Sign In or Create Account</button>
      </div>
    </div>
  );
  if (!event) return <div className={styles.page}><p className={styles.loading}>Invite not found or expired.</p></div>;

  const date = event.date?.toDate ? event.date.toDate() : new Date(event.date);
  const alreadyMember = user && event.members?.[user.uid];

  return (
    <div className={styles.page}>
      <div className={styles.card}>
        <p className={styles.inviteLabel}>You're invited to</p>
        <h1 className={styles.title}>{event.title}</h1>
        <p className={styles.date}>{formatWhen(event, date, 'EEEE, MMMM d, yyyy')}</p>
        {event.location && <p className={styles.location}>📍 {event.location}</p>}
        {event.description && <p className={styles.desc}>{event.description}</p>}

        <div className={styles.actions}>
          {joined ? (
            <p className={styles.joinedMsg}>You're in! Redirecting...</p>
          ) : alreadyMember ? (
            <button className={styles.joinBtn} onClick={() => navigate(`/event/${event.id}${tabSuffix}`)}>{tab === 'itinerary' ? 'View Itinerary' : 'View Event'}</button>
          ) : user ? (
            <button className={styles.joinBtn} onClick={handleJoin} disabled={joining}>{joining ? 'Joining...' : 'Join Event'}</button>
          ) : (
            <button className={styles.joinBtn} onClick={() => navigate('/login')}>Sign in to Join</button>
          )}
        </div>
      </div>
    </div>
  );
}
