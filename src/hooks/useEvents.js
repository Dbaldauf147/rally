import { useState, useEffect } from 'react';
import { collection, query, where, onSnapshot, addDoc, updateDoc, deleteDoc, doc, serverTimestamp, arrayUnion, deleteField, Timestamp } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from '../contexts/AuthContext';
import { activeOccurrence, isRecurring } from '../lib/recurrence';
import { visibleEvents } from '../lib/eventVisibility';
import { API_BASE } from '../native';

// The fields Kismet and Rally both keep for an event that came from Kismet.
const KISMET_SHARED_FIELDS = new Set(['title', 'description', 'location', 'date', 'endDate', 'allDay']);

// A yearly event lives in a single doc whose date/endDate are one occurrence
// (the anchor). Every consumer of this list — dashboard, cards, the Plans grid,
// Google sync — just reads `date`, so the list hands them the occurrence that's
// running now or coming next instead of the anchor, which would otherwise sink
// into the past a year after it was created.
//
// The stored anchor stays reachable as seriesDate/seriesEndDate, and the
// `recurrence` rule is left untouched, so anything that needs the whole series
// (the calendar grid) can still expand it.
function withCurrentOccurrence(event, now) {
  if (!isRecurring(event) || event.dateTBD) return event;
  const occ = activeOccurrence(event, now);
  if (!occ) return event;
  return {
    ...event,
    date: Timestamp.fromDate(occ.start),
    endDate: occ.hasEnd ? Timestamp.fromDate(occ.end) : (event.endDate ?? null),
    seriesDate: event.date,
    seriesEndDate: event.endDate ?? null,
    occurrenceYear: occ.year,
  };
}

export function useEvents() {
  const { user } = useAuth();
  const [events, setEvents] = useState([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!user) { setEvents([]); setLoading(false); return; }
    const timeout = setTimeout(() => setLoading(false), 5000);

    // Query events created by user
    const qCreated = query(collection(db, 'events'), where('createdBy', '==', user.uid));
    // Query events where user is a member (by UID)
    const qMember = query(collection(db, 'events'), where('memberUids', 'array-contains', user.uid));
    // Also query by email-based key (for friends added before they had an account)
    // Must match sanitizeKey in FriendsPage: replaces . @ # $ / [ ] with _
    const emailKey = (user.email || '').replace(/[.@#$/\[\]]/g, '_').toLowerCase();
    const qEmailMember = emailKey ? query(collection(db, 'events'), where('memberUids', 'array-contains', emailKey)) : null;

    const eventsMap = new Map();
    let received = 0;
    const totalQueries = qEmailMember ? 3 : 2;

    function mergeAndUpdate() {
      const now = new Date();
      // An event hidden from this person never reaches their dashboard, their
      // plans or their calendar — see lib/eventVisibility.js.
      const items = visibleEvents([...eventsMap.values()], user.email).map(e => withCurrentOccurrence(e, now));
      items.sort((a, b) => {
        const aDate = a.date?.toDate?.() || new Date(a.date);
        const bDate = b.date?.toDate?.() || new Date(b.date);
        return aDate - bDate;
      });
      setEvents(items);
      if (received >= totalQueries) {
        clearTimeout(timeout);
        setLoading(false);
      }
    }

    // Auto-link: when we find an event where user's email key is a member but UID isn't, add their UID
    async function autoLink(eventDoc) {
      const data = eventDoc.data();
      const members = data.members || {};
      const memberUids = data.memberUids || [];
      if (memberUids.includes(user.uid)) return; // Already linked
      if (!members[emailKey]) return; // Email key not in members
      // Merge the email-keyed member into UID-keyed member.
      // deleteField(), not null: assigning null leaves an explicit null sitting in
      // the members map, which every reader then has to filter out and which still
      // counts toward member totals. arrayRemove keeps memberUids in step, or the
      // dead key keeps matching array-contains and the event stays on the
      // dashboard of whoever that key belonged to.
      // memberUids is rewritten rather than arrayUnion'd because the same write
      // has to drop emailKey, and Firestore won't take two transforms on one
      // field. Doing it in a single write also means a failure can't leave the
      // uid added but the dead key still there.
      const existing = members[emailKey];
      const nextUids = [...new Set([...memberUids.filter(u => u !== emailKey), user.uid])];
      await updateDoc(doc(db, 'events', eventDoc.id), {
        [`members.${user.uid}`]: { ...existing, name: user.displayName || existing.name || '', email: user.email || existing.email || '' },
        [`members.${emailKey}`]: deleteField(),
        memberUids: nextUids,
      }).catch(() => {});
    }

    const unsub1 = onSnapshot(qCreated, (snap) => {
      snap.docs.forEach(d => eventsMap.set(d.id, { id: d.id, ...d.data() }));
      received++;
      mergeAndUpdate();
    }, () => { received++; mergeAndUpdate(); });

    const unsub2 = onSnapshot(qMember, (snap) => {
      snap.docs.forEach(d => eventsMap.set(d.id, { id: d.id, ...d.data() }));
      received++;
      mergeAndUpdate();
    }, () => { received++; mergeAndUpdate(); });

    let unsub3 = null;
    if (qEmailMember) {
      unsub3 = onSnapshot(qEmailMember, (snap) => {
        snap.docs.forEach(d => {
          eventsMap.set(d.id, { id: d.id, ...d.data() });
          autoLink(d);
        });
        received++;
        mergeAndUpdate();
      }, () => { received++; mergeAndUpdate(); });
    }

    return () => { unsub1(); unsub2(); if (unsub3) unsub3(); };
  }, [user]);

  async function createEvent(data) {
    if (!user) return;
    const eventData = {
      ...data,
      createdBy: user.uid,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      memberUids: [user.uid],
      members: {
        [user.uid]: { role: 'owner', rsvp: 'yes', name: user.displayName || user.email || '' }
      },
      visibility: 'private',
      shareToken: crypto.randomUUID().replace(/-/g, '').slice(0, 12),
    };
    const ref = await addDoc(collection(db, 'events'), eventData);
    return ref.id;
  }

  async function updateEvent(eventId, data) {
    await updateDoc(doc(db, 'events', eventId), { ...data, updatedAt: serverTimestamp() });
    // An event that came from Kismet: an edit to the fields Kismet keeps goes back to Kismet.
    // Fire-and-forget — the server sends only if something actually changed, and a daily sweep
    // catches anything this misses (an offline save, or a screen that writes Firestore itself).
    const ev = events.find((e) => e.id === eventId);
    if (ev?.source === 'kismet' && Object.keys(data || {}).some((k) => KISMET_SHARED_FIELDS.has(k))) {
      fetch(`${API_BASE}/api/kismet-push`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id: eventId }),
      }).catch(() => {});
    }
  }

  async function deleteEvent(eventId) {
    await deleteDoc(doc(db, 'events', eventId));
  }

  // Soft-cancel: keeps the event (and all its data) intact but flags it as
  // cancelled so it can be dimmed in the UI and brought back later.
  async function cancelEvent(eventId) {
    await updateDoc(doc(db, 'events', eventId), {
      cancelled: true,
      cancelledAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  }

  async function restoreEvent(eventId) {
    await updateDoc(doc(db, 'events', eventId), {
      cancelled: false,
      cancelledAt: null,
      updatedAt: serverTimestamp(),
    });
  }

  async function rsvp(eventId, response) {
    if (!user) return;
    await updateDoc(doc(db, 'events', eventId), {
      [`members.${user.uid}.rsvp`]: response,
      updatedAt: serverTimestamp(),
    });
  }

  async function addMember(eventId, uid, name) {
    await updateDoc(doc(db, 'events', eventId), {
      [`members.${uid}`]: { role: 'viewer', rsvp: 'pending', name },
      memberUids: arrayUnion(uid),
      updatedAt: serverTimestamp(),
    });
  }

  return { events, loading, createEvent, updateEvent, deleteEvent, cancelEvent, restoreEvent, rsvp, addMember };
}
