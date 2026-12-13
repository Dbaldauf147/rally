import { useState, useEffect, useRef } from 'react';
import { useParams, useNavigate, useSearchParams } from 'react-router-dom';
import { doc, collection, onSnapshot, updateDoc, setDoc, arrayUnion, arrayRemove, getDocs, deleteField, query, where, limit } from 'firebase/firestore';
import { db } from '../firebase';
import { planMemberUpsert } from '../lib/members';
import { planComesWithSync } from '../lib/comesWith';
// Creating a friend from here writes through the same path the Friends page
// uses, so someone added mid-invite is a real contact afterwards, not a
// one-off row that only exists on this event.
import { addFriend as writeFriend } from '../lib/friends';
import { groupTokens, bucketByGroup, eventGroupsOf } from '../lib/peopleGroups';
// Same three routes the Friends page uses (native plugin, Android's picker, a
// .vcf file); the rows come back already shaped, so no column mapping here.
import { pickPhoneContacts, contactsSource, NeedsFileFallback, SOURCE } from '../lib/phoneContacts';
import { parseVCards } from '../lib/vcard';
import { isOwnerEmail } from '../lib/pagePrivacy';
import { smsLink, recipientsFor, togglePicked, textProgress, draftToSave, savedDraftOf } from '../lib/textDraft';
import { noteOf, voteUpdate, noteUpdate } from '../lib/voteNotes';
import { fetchEventClimate, normalFor, SPREAD } from '../lib/climate';
import { geocode } from '../lib/weather';
import { WEB_ORIGIN, API_BASE, isNativeApp } from '../native';
import { useAuth } from '../contexts/AuthContext';
import { useEvents } from '../hooks/useEvents';
import { format } from 'date-fns';
import { RSVPWidget } from './RSVPWidget';
import { ChatPanel } from './ChatPanel';
import { isRecurring, repeatBadgeLabel } from '../lib/recurrence';
import { isFromKismet, kismetLink, kismetNote } from '../lib/kismetSource';
import { normalizeGuestListReview, guestListReviewYear } from '../lib/guestListReview';
import { GuestListReview } from './GuestListReview';
import { secretSantaEnabled, looksLikeGiftExchange } from '../lib/secretSanta';
import { SecretSantaPanels } from './SecretSanta';
import { RemindersPopup } from './RemindersPopup';
import { remindersOn } from '../lib/rsvpReminders';
import { SecretSantaHistoryTab } from './SecretSantaHistory';
import { WishlistsTab } from './WishlistPage';
import { GiftIdeasTab } from './GiftIdeasTab';
import { GiftsTab } from './GiftsTab';
import { normalizePollSeries, cadenceLabel, monthLabel, nextSendDate, sendDateLabel, windowLabel, previewDate } from '../lib/pollSeries';
import { formatWhen, isAllDay, timeInputValue, withTimeOfDay } from '../lib/eventTime';
import { EventForm } from './EventForm';
import { EventOutreach } from './EventOutreach';
import { shownTabs, tabSetting } from '../lib/eventTabs';
import { outreachMessage, inviteMessage, composeWithGuestTable, gmailComposeUrl, guestTableHtml, guestTable, withGuestTable, emailHtml } from '../lib/eventOutreach';
import { showsTripPlanning } from '../lib/eventPlanning';
import { DEFAULT_REMINDER_INTERVALS, reminderSendDates, hasMissingAnswers } from '../lib/autoReminders';
import { DEFAULT_EVENT_REMINDER_DAYS, eventReminderRecipients, eventReminderSchedule, eventRemindersSentFor } from '../lib/eventReminders';
import { DatePoll } from './DatePoll';
import { Itinerary } from './Itinerary';
import { DayView } from './DayView';
import { Notes } from './Notes';
import { KeyConsiderations } from './KeyConsiderations';
import { normalizeMenu, normalizeOrder, offerableOptions, summarizeOrders, tallyText, newOptionId, DEFAULT_PROMPT, isYesMaybe, matchOption } from '../lib/foodOrders';
import { EventExpenses } from './EventExpenses';
import { BoatDay, BOAT_NAME, buildBoatSuggestions } from './BoatDay';
import { boatRosterUnion, dateKeyOf } from '../boatDays';
import {
  syncEventToGoogleCalendar,
  removeEventFromGoogleCalendar,
  isGoogleCalendarConnected,
  connectGoogleCalendar,
  listGoogleCalendars,
  getSyncTargetCalendar,
  setSyncTargetCalendar,
  getAutoSyncEnabled,
  setAutoSyncEnabled,
} from '../googleCalendar';
import { isPinned, togglePin, renamePin, subscribePins } from '../pinnedTrips';
import { isHiddenFrom, hiddenPeople, addHiddenFrom, removeHiddenFrom, cleanEmail } from '../lib/eventVisibility';
import styles from './EventDetail.module.css';
import { DateField } from './DateField';
import { SteakhouseList } from './SteakhouseList';
import { steakhouseListOn } from '../lib/guysNight';

// Shared style for items inside the calendar-sync gear dropdown.
// The small round buttons beside an event's title (Pin, Sync, Reminders, Edit).
const headerPillStyle = {
  display: 'inline-flex', alignItems: 'center', gap: '0.25rem',
  border: '1px solid var(--color-border)', background: 'var(--color-surface)',
  color: 'var(--color-text-secondary)', borderRadius: 'var(--radius-full)',
  padding: '0.2rem 0.55rem', fontSize: '0.76rem', fontWeight: 600,
  cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap',
};

// The three "+ Add …" buttons under the guest list. Small pills that sit in a
// row — they used to be full-width bars, three deep, taller than the list of
// a small event.
const addGuestBtnStyle = {
  display: 'inline-flex', alignItems: 'center', marginTop: '0.5rem', marginRight: '0.4rem',
  padding: '0.2rem 0.6rem', border: '1px dashed var(--color-border)', borderRadius: 'var(--radius-full)',
  background: 'none', color: 'var(--color-text-muted)', fontSize: '0.76rem', fontWeight: 600,
  cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap',
};

const calMenuItemStyle = {
  display: 'block',
  width: '100%',
  textAlign: 'left',
  background: 'none',
  border: 'none',
  borderRadius: 'var(--radius-md)',
  padding: '0.5rem 0.55rem',
  fontSize: '0.85rem',
  fontFamily: 'inherit',
  color: 'var(--color-text)',
  cursor: 'pointer',
};

// Today as YYYY-MM-DD on this device — what poll send dates compare against.
function todayYmdLocal() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function EventDetail() {
  const { eventId } = useParams();
  const { user } = useAuth();
  // `events` backs the "+ Add from Event" picker — the user's own events, live.
  const { events, updateEvent, deleteEvent, cancelEvent, restoreEvent, rsvp } = useEvents();
  const navigate = useNavigate();
  // Poll series: "Send poll now" emails this round's guests straight away.
  const [sendingPoll, setSendingPoll] = useState(false);
  const [searchParams, setSearchParams] = useSearchParams();

  // Jump from the Itinerary into the focused Day View for a specific date.
  function openDay(dayKey) {
    const next = new URLSearchParams(searchParams);
    next.set('tab', 'day');
    if (dayKey) next.set('day', dayKey);
    setSearchParams(next);
    setActiveTab('day');
  }
  const [event, setEvent] = useState(null);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState(false);
  const [showReminders, setShowReminders] = useState(false);
  const [activeTab, setActiveTab] = useState(() => {
    const t = searchParams.get('tab');
    return ['details', 'itinerary', 'day', 'boat', 'notes', 'chat', 'secretsanta', 'santa', 'gifts', 'wishlists'].includes(t) ? t : null;
  });
  const initialTabPickedRef = useRef(false);
  const [result, setResult] = useState(null);
  const [showReachOut, setShowReachOut] = useState(false);
  // After an email opens: { kind: 'drafted', account } when the table went
  // straight into a Gmail draft, or { kind: 'paste' | 'text', reason } when it
  // couldn't (no Gmail connection that can write drafts) and fell back.
  const [emailNote, setEmailNote] = useState(null);
  useEffect(() => {
    if (!emailNote) return undefined;
    const t = setTimeout(() => setEmailNote(null), emailNote.kind === 'drafted' ? 8000 : 25000);
    return () => clearTimeout(t);
  }, [emailNote]);
  // The Gmail sign-in window says when it's done (api/google-callback.js).
  useEffect(() => {
    if (emailNote?.kind !== 'connecting') return undefined;
    const onMessage = (e) => {
      if (e.origin !== window.location.origin && !isNativeApp()) return;
      if (e.data?.type === 'gmail-connected') setEmailNote({ kind: 'connected', account: e.data.email || '' });
      if (e.data?.type === 'gmail-error') setEmailNote({ kind: 'error', message: `Gmail didn’t connect — ${e.data.error || 'try again'}` });
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [emailNote]);
  // The Gmail connection the Venues tab uses also writes these drafts.
  async function connectGmail() {
    try {
      const token = await user.getIdToken();
      const r = await fetch(`${API_BASE}/api/wedding-venues`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ action: 'connect', loginHint: user.email || '' }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.url) throw new Error(d.error || `HTTP ${r.status}`);
      window.open(d.url, 'rally-gmail-connect', 'width=520,height=680');
      setEmailNote({ kind: 'connecting' });
    } catch (err) {
      setEmailNote({ kind: 'error', message: `Couldn’t start the Gmail sign-in — ${err.message}` });
    }
  }
  const [inviteSending, setInviteSending] = useState(false);
  const [boatCopied, setBoatCopied] = useState(false);
  const [boatSynced, setBoatSynced] = useState(false);
  // Track a narrow (phone) viewport so the Voted table can tighten up its cells
  // instead of forcing a wide horizontal scroll.
  const [isNarrow, setIsNarrow] = useState(() => typeof window !== 'undefined' && window.innerWidth < 600);
  useEffect(() => {
    const onResize = () => setIsNarrow(window.innerWidth < 600);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  // Who the event is hidden from, from the organizer's panel below.
  const [hideOpen, setHideOpen] = useState(false);
  const [hideDraft, setHideDraft] = useState('');
  // Renaming the event from its own title. null = not renaming.
  const [titleDraft, setTitleDraft] = useState(null);
  const [savingTitle, setSavingTitle] = useState(false);
  const [editMember, setEditMember] = useState(null); // { uid, name, email, rsvp, role }
  // The answer whose note is open, from holding its cell in the Invited table:
  // { uid, name, optId, optLabel, vote, note, draft }.
  const [noteCell, setNoteCell] = useState(null);
  const [editMemberFields, setEditMemberFields] = useState({});
  const [friendLinkSearch, setFriendLinkSearch] = useState('');
  const [showFriendLink, setShowFriendLink] = useState(false);
  const [showMerge, setShowMerge] = useState(false);
  const [mergeSearch, setMergeSearch] = useState('');
  const [dragMemberUid, setDragMemberUid] = useState(null);
  const [dropTargetUid, setDropTargetUid] = useState(null);
  const [reminderSending, setReminderSending] = useState(false);
  // Status-update email. Opens closed and defaults to sending only to you:
  // this one goes to the guest list, so picking that has to be deliberate.
  const [statusOpen, setStatusOpen] = useState(false);
  const [statusScope, setStatusScope] = useState('me');
  const [statusSending, setStatusSending] = useState(false);
  const [friends, setFriends] = useState([]);
  const [dateOptionsVoters, setDateOptionsVoters] = useState({});
  const [showAddFriend, setShowAddFriend] = useState(false);
  // Making a new contact without leaving the invite list. `newContact` is null
  // until the user asks for it, then holds the draft — seeded from whatever
  // they'd typed into the search box, since that's usually the person's name.
  // `eventOnly` puts them on this event without saving them to Friends — the
  // friend of a friend you'll never invite to anything else.
  const [newContact, setNewContact] = useState(null);
  const [savingContact, setSavingContact] = useState(false);
  // The other way out of a failed search: pull the person off the phone.
  // `importRows` is null until contacts come back, then holds what was found;
  // `importPicked` is the set of row indexes ticked to be added.
  const [importRows, setImportRows] = useState(null);
  const [importPicked, setImportPicked] = useState(() => new Set());
  const [importBusy, setImportBusy] = useState(false);
  // The Rally account, not this event's organizer role (`isOwner` below is that
  // and means something different). The friend Groups and Tags filters are
  // named after how one person files their own contacts — "stimmy", "far away",
  // "Kismet core" — so they're shown only to that person; a co-organizer adding
  // guests sees the plain search box.
  const isAppOwner = isOwnerEmail(user?.email);
  const vcfRef = useRef(null);
  // What they were searching for when the import started. A ref because the
  // file input's change event fires long after the click that opened it.
  const importTermRef = useRef('');
  const phoneSource = contactsSource();
  const [friendSearch, setFriendSearch] = useState('');
  const [friendGroupFilter, setFriendGroupFilter] = useState([]);
  const [friendTagFilter, setFriendTagFilter] = useState([]);
  // "+ Add from Event": copy the guest list off another event. Two steps —
  // pick the source event, then tick who comes across (all pre-ticked).
  const [showAddFromEvent, setShowAddFromEvent] = useState(false);
  const [sourceEventId, setSourceEventId] = useState('');
  const [sourceEventSearch, setSourceEventSearch] = useState('');
  const [pickedSourceKeys, setPickedSourceKeys] = useState([]);
  const [copyingFromEvent, setCopyingFromEvent] = useState(false);
  const [showFinalize, setShowFinalize] = useState(false);
  const [finalizeDate, setFinalizeDate] = useState('');
  const [finalizeEndDate, setFinalizeEndDate] = useState('');
  const [showTextAll, setShowTextAll] = useState(false);
  // Who the Text-All draft goes to: 'all' invitees, poll 'missing' (non-responders), 'going' (the yeses), or 'yesmaybe' (yeses and maybes).
  const [textAllAudience, setTextAllAudience] = useState('all');
  // When the open draft was started, and the filter over its recipient chips.
  // Twenty-seven names is a wall; these turn it into a list you work down.
  const [textAllOpenedAt, setTextAllOpenedAt] = useState(0);
  const [textAllQuery, setTextAllQuery] = useState('');
  // Ticked by hand: a Set of uids, or null while one of the audiences above
  // decides. Picking starts from whoever the audience had, so narrowing a
  // group down is unticking rather than starting from nothing.
  const [textAllPicked, setTextAllPicked] = useState(null);
  const [cleaningPhantom, setCleaningPhantom] = useState(false);
  // User-resizable column widths for the vote matrix, keyed by 'name' or a date
  // option id → pixel width. Persisted per event in localStorage.
  const [voteColWidths, setVoteColWidths] = useState({});
  const voteColWidthsLoaded = useRef(false);
  // Load/persist column widths. Kept here with the other top-level hooks —
  // above the loading/!event early returns below — so the hook count stays
  // constant across renders (a useEffect after an early return runs a variable
  // number of times and trips React's "rendered more hooks" invariant).
  useEffect(() => {
    try {
      setVoteColWidths(JSON.parse(localStorage.getItem(`rally.voteCols.${eventId}`) || '{}'));
    } catch { setVoteColWidths({}); }
  }, [eventId]);
  useEffect(() => {
    if (!voteColWidthsLoaded.current) { voteColWidthsLoaded.current = true; return; }
    try { localStorage.setItem(`rally.voteCols.${eventId}`, JSON.stringify(voteColWidths)); } catch {}
  }, [voteColWidths, eventId]);
  // Open the shared text draft with a message and audience. The draft panel
  // lives at the top of People & Poll, so anything opening it from further down
  // the page has to bring the user to it — otherwise the click looks like it
  // did nothing.
  const openTextDraft = (message, audience) => {
    setTextAllMessage(message);
    setTextAllAudience(audience);
    // Stamped so the panel can count progress through THIS send. A member's
    // `texted` is a running timestamp — somebody texted three weeks ago about
    // something else is not done with the message you are writing now.
    setTextAllOpenedAt(Date.now());
    setTextAllQuery('');
    setTextAllPicked(null);
    setShowTextAll(true);
    setTimeout(() => document.getElementById('text-all-draft')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 60);
  };
  // A draft parked for the phone: written on the laptop, sent from Messages.
  // It lives on your own user doc rather than the event (which anyone with the
  // poll link can read), and the event page offers it back on any device you
  // are signed in on. See draftToSave in lib/textDraft.js.
  const [savedDraft, setSavedDraft] = useState(null);
  const [draftSaving, setDraftSaving] = useState(false);
  const [draftSaveError, setDraftSaveError] = useState('');
  useEffect(() => {
    if (!user?.uid) return undefined;
    return onSnapshot(
      doc(db, 'users', user.uid),
      (snap) => setSavedDraft(savedDraftOf(snap.data(), eventId)),
      () => setSavedDraft(null),
    );
  }, [user?.uid, eventId]);
  const saveDraftForPhone = () => {
    if (!user?.uid || !textAllMessage.trim()) return Promise.resolve();
    const draft = draftToSave({ message: textAllMessage, audience: textAllAudience, picked: textAllPicked, openedAt: textAllOpenedAt });
    return setDoc(doc(db, 'users', user.uid), { textDrafts: { [eventId]: draft } }, { merge: true });
  };
  const discardSavedDraft = () => {
    if (!user?.uid) return Promise.resolve();
    return updateDoc(doc(db, 'users', user.uid), { [`textDrafts.${eventId}`]: deleteField() }).catch(() => {});
  };
  const openSavedDraft = () => {
    if (!savedDraft) return;
    openTextDraft(savedDraft.message, savedDraft.audience);
    setTextAllPicked(savedDraft.picked);
    if (savedDraft.openedAt) setTextAllOpenedAt(savedDraft.openedAt);
  };
  // Meals being typed into the Meals tab, uid → what is in the box, held
  // until a blur or Enter writes it. See commitMeal below.
  const [mealDrafts, setMealDrafts] = useState({}); // uid → what is being typed
  // The start-time editor on the hero: whether it is open, and what is typed.
  const [editingTime, setEditingTime] = useState(false);
  const [timeDraft, setTimeDraft] = useState(null);
  const [editingOptionId, setEditingOptionId] = useState(null);
  const [textAllMessage, setTextAllMessage] = useState('');
  const [textAllSending, setTextAllSending] = useState(false);
  const [missingFilter, setMissingFilter] = useState('none'); // 'none' | 'phone' | 'email' | 'both'
  // Invited-list layout: 'table' (day-per-column matrix), 'columns' (compact
  // two-column list of people with tappable day chips), 'cards' (grouped cards).
  const [votedView, setVotedView] = useState('table');
  const [showYesMaybeOnly, setShowYesMaybeOnly] = useState(false); // People & Poll: show only likely attendees (Yes/Maybe)
  // People & Poll: one table per Friends group instead of one long list.
  // Remembered on this device, across events.
  const [groupedPeople, setGroupedPeople] = useState(() => {
    try { return localStorage.getItem('rally.event.groupedPeople') === '1'; } catch { return false; }
  });
  function toggleGroupedPeople() {
    const next = !groupedPeople;
    setGroupedPeople(next);
    try { localStorage.setItem('rally.event.groupedPeople', next ? '1' : '0'); } catch { /* private mode */ }
  }
  const [dayVoteFilter, setDayVoteFilter] = useState({}); // People & Poll: per-day Yes/Maybe column filters { optionId: true }
  const [hiddenDays, setHiddenDays] = useState({}); // People & Poll: date columns hidden from the table view { optionId: true }
  /* Typical weather under each date in the vote table: what the last ten years
     did at the event's location (see lib/climate.js). Off until asked for —
     it costs a lookup — and remembered per event on this device, because it
     is a way of reading the poll rather than anything about the event. */
  const [showWeather, setShowWeather] = useState(() => {
    try { return localStorage.getItem(`rally.eventWeather.${eventId}`) === '1'; } catch { return false; }
  });
  const [climate, setClimate] = useState({ status: 'idle' }); // 'loading' | 'ready' | 'error'
  const toggleWeather = () => setShowWeather(on => {
    const next = !on;
    try { localStorage.setItem(`rally.eventWeather.${eventId}`, next ? '1' : '0'); } catch { /* private mode */ }
    return next;
  });
  const [dismissedContactWarn, setDismissedContactWarn] = useState(() => new Set()); // member uids whose missing-contact warning was dismissed
  const [calSyncing, setCalSyncing] = useState(false);
  const [calSyncMsg, setCalSyncMsg] = useState(null); // { type: 'success' | 'error', message: string }
  const [calTarget, setCalTarget] = useState(() => getSyncTargetCalendar());
  const [calAutoSync, setCalAutoSync] = useState(() => getAutoSyncEnabled());
  const [showCalPicker, setShowCalPicker] = useState(false);
  const [calMenuOpen, setCalMenuOpen] = useState(false); // gear dropdown for sync controls
  const [tripSummary, setTripSummary] = useState(null); // { days, travelLabel } reported by Itinerary
  const [pinned, setPinned] = useState(() => isPinned(eventId));
  useEffect(() => subscribePins(user?.uid, () => setPinned(isPinned(eventId))), [user, eventId]);
  const [calPickerList, setCalPickerList] = useState(null); // null = not loaded, [] = empty
  const [calPickerLoading, setCalPickerLoading] = useState(false);
  const [calPickerError, setCalPickerError] = useState('');

  useEffect(() => {
    const unsub = onSnapshot(doc(db, 'events', eventId), (snap) => {
      if (snap.exists()) setEvent({ id: snap.id, ...snap.data() });
      else setEvent(null);
      setLoading(false);
    });
    return unsub;
  }, [eventId]);

  // Pick the initial tab based on event stage once (if the URL didn't specify one).
  useEffect(() => {
    if (!event || initialTabPickedRef.current) return;
    initialTabPickedRef.current = true;
    if (activeTab) return; // URL ?tab= already set it
    const stage = event.stage || 'voting';
    if (stage === 'finalized' && !event.itineraryComplete && showsTripPlanning(event)) {
      setActiveTab('itinerary');
    } else {
      setActiveTab('details');
    }
  }, [event, activeTab]);

  // The Itinerary tab can go away under the viewer — a link with ?tab=itinerary
  // to an event that plans no trip, or the last planning box unticked in Edit
  // Event. Fall back to the tab every event has rather than a blank page.
  useEffect(() => {
    if (event && activeTab === 'itinerary' && !showsTripPlanning(event)) setActiveTab('details');
    // Likewise ?tab=wishlists on an event with no Secret Santa.
    if (event && activeTab === 'wishlists' && (!secretSantaEnabled(event) || event.cancelled)) setActiveTab('details');
    // And ?tab=secretsanta for anyone but the organizer, or once it's off.
    if (event && activeTab === 'secretsanta' && !(event.members?.[user?.uid]?.role === 'owner' && secretSantaEnabled(event) && !event.cancelled)) setActiveTab('details');
  }, [event, activeTab, user?.uid]);

  // Chat and Expenses are optional tabs (lib/eventTabs.js). On an event where
  // they were never switched on or off, they show only if there's something in
  // them — and their content isn't on the event doc, so look once: is there a
  // message, is there a charge. `done` is what lets a ?tab=chat link wait for
  // the answer instead of being bounced before it arrives.
  const [tabProbe, setTabProbe] = useState({ id: null });
  useEffect(() => {
    if (!user?.uid || !eventId) return undefined;
    let live = true;
    const any = (q) => getDocs(q).then((s) => !s.empty).catch(() => false);
    Promise.all([
      any(query(collection(db, 'events', eventId, 'chat'), limit(1))),
      any(query(collection(db, 'expenses'), where('eventId', '==', eventId), limit(1))),
    ]).then(([chat, expenses]) => { if (live) setTabProbe({ id: eventId, chat, expenses, done: true }); });
    return () => { live = false; };
  }, [eventId, user?.uid]);
  const tabsFound = tabProbe.id === eventId ? tabProbe : {};
  useEffect(() => {
    if (!event || !['meals', 'notes', 'expenses', 'chat'].includes(activeTab)) return;
    if (shownTabs(event, tabsFound)[activeTab]) return;
    // Still looking, and the answer could yet be "show it".
    const waiting = (activeTab === 'chat' || activeTab === 'expenses') && tabSetting(event, activeTab) === null && !tabsFound.done;
    if (!waiting) setActiveTab('details');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [event, activeTab, tabProbe]);

  // Load date option voters to include poll participants in members list + track vote stats
  const [voteStats, setVoteStats] = useState({}); // { visitorId: { total, yes, maybe, no } }
  const [allDateOptions, setAllDateOptions] = useState([]); // [{ id, startDate, endDate, note, votes }]
  useEffect(() => {
    const unsub = onSnapshot(collection(db, 'events', eventId, 'dateOptions'), (snap) => {
      const voters = {};
      const stats = {};
      const options = [];
      // Only open (non-closed) options count toward the "has voted" tally
      const openOptionDocs = snap.docs.filter(d => !d.data().closed);
      const totalOptions = openOptionDocs.length;
      for (const d of snap.docs) {
        const data = d.data();
        options.push({ id: d.id, ...data });
        // Still surface closed-date voters in the members list, but don't count their votes
        for (const voterId of Object.keys(data.votes || {})) {
          if (!voters[voterId]) {
            const v = data.votes[voterId];
            voters[voterId] = { name: v.name || voterId, rsvp: 'pending', role: 'viewer', fromVotes: true };
          }
        }
      }
      for (const d of openOptionDocs) {
        const data = d.data();
        for (const [voterId, v] of Object.entries(data.votes || {})) {
          if (!stats[voterId]) stats[voterId] = { total: 0, yes: 0, maybe: 0, no: 0, totalOptions };
          if (v.vote && v.vote !== 'none') {
            stats[voterId].total++;
            if (v.vote === 'yes') stats[voterId].yes++;
            else if (v.vote === 'maybe') stats[voterId].maybe++;
            else if (v.vote === 'no') stats[voterId].no++;
          }
        }
      }
      options.sort((a, b) => (a.startDate || '').localeCompare(b.startDate || ''));
      setAllDateOptions(options);
      setDateOptionsVoters(voters);
      setVoteStats(stats);
    });
    return unsub;
  }, [eventId]);

  // Load friends to merge phone/email data into event members
  useEffect(() => {
    if (!user) return;
    const unsub = onSnapshot(collection(db, 'users', user.uid, 'friends'), (snap) => {
      setFriends(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    });
    return unsub;
  }, [user]);

  // Keep Boat Day's per-host guest chips in sync with the owner's Friends.
  // Whoever opens the public boat link can't read those Friends, so the owner
  // has to publish the matched lists onto the (public) event doc. Doing it here
  // means it just happens on load — no button to hunt for — and refreshes
  // automatically after Friends change. Owner-only, and a no-op when unchanged.
  useEffect(() => {
    const owner = event?.members?.[user?.uid]?.role === 'owner'
      || (!!user?.uid && event?.createdBy === user?.uid);
    if (!owner || !event?.boatDay?.enabled || !friends || friends.length === 0) return;
    const next = buildBoatSuggestions(friends);
    if (JSON.stringify(event.boatDay.suggestions || null) === JSON.stringify(next)) return;
    updateEvent(eventId, { 'boatDay.suggestions': next });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [event?.boatDay?.enabled, friends, eventId, user]);

  // Auto-sync: backfill missing contact info from friends and propagate across events
  const syncedRef = useRef(false);
  useEffect(() => {
    const isOwnerNow = event?.members?.[user?.uid]?.role === 'owner'
      || (!!user?.uid && event?.createdBy === user.uid);
    if (syncedRef.current || !isOwnerNow || !event?.members || friends.length === 0) return;
    syncedRef.current = true;

    (async () => {
      try {
        // Build master contact lookup from friends
        const master = {};
        for (const f of friends) {
          if (!f) continue;
          const entry = { phone: f.phone || '', email: f.email || '', name: f.name || '' };
          if (f.email) master[f.email.toLowerCase()] = entry;
          if (f.name) master[f.name.toLowerCase()] = entry;
          if (f.phone) master[f.phone.replace(/[^\d]/g, '')] = entry;
        }
        // Also add contacts from this event
        for (const m of Object.values(event.members)) {
          if (!m || typeof m !== 'object') continue;
          const entry = { phone: m.phone || '', email: m.email || '', name: m.name || '' };
          if (m.email) master[m.email.toLowerCase()] = { ...master[m.email.toLowerCase()], ...entry, phone: entry.phone || master[m.email.toLowerCase()]?.phone || '' };
          if (m.name) master[m.name.toLowerCase()] = { ...master[m.name.toLowerCase()], ...entry, phone: entry.phone || master[m.name.toLowerCase()]?.phone || '' };
          if (m.phone) master[m.phone.replace(/[^\d]/g, '')] = { ...master[m.phone.replace(/[^\d]/g, '')], ...entry };
        }

        // Build friend link map: friendId -> linkedToFriendId
        const friendLinks = {};
        for (const f of friends) {
          if (f.linkedTo) friendLinks[f.id] = f.linkedTo;
        }
        // Build friend name/email/phone -> friendId lookup (+ unique first-name fallback)
        const friendIdByName = {};
        const friendIdByEmail = {};
        const friendIdByPhone = {};
        const friendIdByFirstName = {};
        const firstCount = {};
        for (const f of friends) {
          if (f.name) {
            friendIdByName[f.name.toLowerCase()] = f.id;
            const first = f.name.trim().split(/\s+/)[0]?.toLowerCase();
            if (first) {
              firstCount[first] = (firstCount[first] || 0) + 1;
              friendIdByFirstName[first] = f.id;
            }
          }
          if (f.email) friendIdByEmail[f.email.toLowerCase()] = f.id;
          if (f.phone) {
            const digits = f.phone.replace(/[^\d]/g, '');
            if (digits.length >= 7) friendIdByPhone[digits] = f.id;
          }
        }
        function lookupFid(m) {
          if (m.email && friendIdByEmail[m.email.toLowerCase()]) return friendIdByEmail[m.email.toLowerCase()];
          if (m.phone) {
            const d = m.phone.replace(/[^\d]/g, '');
            if (d.length >= 7 && friendIdByPhone[d]) return friendIdByPhone[d];
          }
          if (m.name && friendIdByName[m.name.toLowerCase()]) return friendIdByName[m.name.toLowerCase()];
          if (m.name) {
            const first = m.name.trim().split(/\s+/)[0]?.toLowerCase();
            if (first && firstCount[first] === 1) return friendIdByFirstName[first];
          }
          return null;
        }
        function lookupMaster(m) {
          if (m.email && master[m.email.toLowerCase()]) return master[m.email.toLowerCase()];
          if (m.phone) {
            const d = m.phone.replace(/[^\d]/g, '');
            if (d.length >= 7 && master[d]) return master[d];
          }
          if (m.name && master[m.name.toLowerCase()]) return master[m.name.toLowerCase()];
          return null;
        }

        // Sync all events
        const allEvents = await getDocs(collection(db, 'events'));
        for (const eventDoc of allEvents.docs) {
          const otherMembers = eventDoc.data().members || {};
          const updates = {};

          // Match each event member to a friend ID
          const memberToFriendId = {};
          for (const [uid, m] of Object.entries(otherMembers)) {
            if (!m || typeof m !== 'object') continue;
            const fid = lookupFid(m);
            if (fid) memberToFriendId[uid] = fid;

            // Sync contact info (backfill only — don't overwrite existing)
            const match = lookupMaster(m);
            if (match) {
              if (!m.phone && match.phone) updates[`members.${uid}.phone`] = match.phone;
              if (!m.email && match.email) updates[`members.${uid}.email`] = match.email;
            }
          }

          // Apply friend linkedTo -> event plusOneOf
          const friendIdToMemberUid = {};
          for (const [uid, fid] of Object.entries(memberToFriendId)) {
            friendIdToMemberUid[fid] = uid;
          }
          for (const [uid, fid] of Object.entries(memberToFriendId)) {
            const linkedFriendId = friendLinks[fid];
            if (!linkedFriendId) continue;
            const hostUid = friendIdToMemberUid[linkedFriendId];
            if (!hostUid) continue;
            const m = otherMembers[uid];
            if (!m?.plusOneOf || m.plusOneOf !== hostUid) {
              updates[`members.${uid}.plusOneOf`] = hostUid;
            }
            // Keep it mutual: the host comes by way of this person too — but
            // don't clobber an existing link the host already has elsewhere.
            const hm = otherMembers[hostUid];
            if (!hm?.plusOneOf) {
              updates[`members.${hostUid}.plusOneOf`] = uid;
            }
          }

          if (Object.keys(updates).length > 0) {
            updateDoc(doc(db, 'events', eventDoc.id), updates).catch(() => {});
          }
        }
      } catch {}
    })();
  }, [friends.length, event, user]);

  // Legacy phantom "friend" votes — anonymous votes cast under the generic
  // ?name=Friend invite link before name confirmation was required. Silently
  // clean them up for the owner so the junk voter never surfaces in the UI.
  useEffect(() => {
    const hasFriendMember = !!event?.members?.friend;
    const isOwnerNow = event?.members?.[user?.uid]?.role === 'owner'
      || (!!user?.uid && event?.createdBy === user.uid);
    if (hasFriendMember && isOwnerNow) {
      cleanupPhantomFriend();
    }
  }, [event?.members?.friend, user?.uid, eventId]);

  /* ── Importing contacts from the phone, mid-invite ──────────
     Offered beside "add manually" when a search finds nobody. The phone routes
     hand back rows that are already shaped (Name / Email / Phone / …), so this
     skips the column-mapping step the Friends page needs for spreadsheets and
     goes straight to "who of these do you want". */
  function receiveImportedContacts(rows) {
    if (!rows || rows.length === 0) {
      setResult({ type: 'error', message: 'No contacts found there.' });
      setTimeout(() => setResult(null), 4000);
      return;
    }
    // Tick whoever matches what they were searching for — that's the person
    // they came here for. With no search term nothing starts ticked: a .vcf can
    // hold an entire address book, and volunteering to put all of it on the
    // event is the one mistake this flow could make at scale.
    const term = (importTermRef.current || '').trim().toLowerCase();
    const picked = new Set();
    if (term) {
      rows.forEach((r, i) => {
        if (`${r.Name || ''} ${r.Email || ''}`.toLowerCase().includes(term)) picked.add(i);
      });
    }
    setImportRows(rows);
    setImportPicked(picked);
  }

  async function startContactImport(term) {
    importTermRef.current = term || '';
    // No in-app route on this device: go straight to the file picker.
    if (phoneSource === SOURCE.FILE) { vcfRef.current?.click(); return; }
    try {
      const rows = await pickPhoneContacts();
      if (rows.length === 0) return; // closed the OS sheet without picking
      receiveImportedContacts(rows);
    } catch (err) {
      if (err instanceof NeedsFileFallback) {
        setResult({ type: 'error', message: `${err.message} Pick a vCard (.vcf) exported from Contacts instead.` });
        setTimeout(() => setResult(null), 6000);
        vcfRef.current?.click();
        return;
      }
      setResult({ type: 'error', message: 'Could not read contacts: ' + err.message });
      setTimeout(() => setResult(null), 5000);
    }
  }

  function handleVcfSelect(e) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        receiveImportedContacts(parseVCards(evt.target.result));
      } catch (err) {
        setResult({ type: 'error', message: 'Could not read that vCard: ' + err.message });
        setTimeout(() => setResult(null), 5000);
      }
    };
    reader.readAsText(file);
  }

  function closeContactImport() {
    setImportRows(null);
    setImportPicked(new Set());
  }

  async function cleanupPhantomFriend() {
    if (cleaningPhantom) return;
    setCleaningPhantom(true);
    try {
      const dSnap = await getDocs(collection(db, 'events', eventId, 'dateOptions'));
      for (const d of dSnap.docs) {
        if (d.data().votes?.friend) {
          await updateDoc(doc(db, 'events', eventId, 'dateOptions', d.id), {
            'votes.friend': deleteField(),
          }).catch(() => {});
        }
      }
      await updateDoc(doc(db, 'events', eventId), {
        'members.friend': deleteField(),
        memberUids: arrayRemove('friend'),
      }).catch(() => {});
    } finally {
      setCleaningPhantom(false);
    }
  }

  async function addAltRange(entry) {
    const next = [...(Array.isArray(event?.altRanges) ? event.altRanges : []), entry];
    await updateEvent(eventId, { altRanges: next });
  }

  async function removeAltRange(id) {
    const next = (Array.isArray(event?.altRanges) ? event.altRanges : []).filter(r => r.id !== id);
    await updateEvent(eventId, { altRanges: next });
  }

  async function updateAltRange(id, partial) {
    const next = (Array.isArray(event?.altRanges) ? event.altRanges : []).map(r => r.id === id ? { ...r, ...partial } : r);
    await updateEvent(eventId, { altRanges: next });
  }

  const eventLocation = event?.location || '';
  /* Looked up when the row is switched on, and again if the event's location
     changes. It asks every time it runs rather than guarding on what it has
     already fetched: the answer is cached (per place, for a month), and a
     guard is how this gets stuck — the effect must not depend on the state it
     sets, and under StrictMode's double-mount a "already did this one" ref
     would skip the run whose result actually arrives. */
  useEffect(() => {
    if (!showWeather) return undefined;
    let live = true;
    setClimate({ status: 'loading' });
    fetchEventClimate(eventLocation, { geocoder: geocode })
      .then(c => { if (live) setClimate({ status: 'ready', ...c }); })
      .catch(err => { if (live) setClimate({ status: 'error', message: err.message }); });
    return () => { live = false; };
  }, [showWeather, eventLocation]);

  if (loading) return <div className={styles.loading}>Loading...</div>;
  if (!event) return <div className={styles.loading}>Event not found</div>;
  // Hidden from this person: the event is not theirs to look at, even with the
  // link. Same words as an event that isn't there, so the page doesn't
  // announce that there is something they can't see.
  if (isHiddenFrom(event, user?.email)) return <div className={styles.loading}>Event not found</div>;

  const date = event.date?.toDate ? event.date.toDate() : new Date(event.date);
  const endDate = event.endDate?.toDate ? event.endDate.toDate() : event.endDate ? new Date(event.endDate) : null;
  // Include ALL member entries + voters from date options
  const mergedMembers = { ...(event.members || {}) };
  for (const [voterId, voter] of Object.entries(dateOptionsVoters)) {
    if (!mergedMembers[voterId]) mergedMembers[voterId] = voter;
  }
  const rawMembers = Object.entries(mergedMembers);
  // Build a lookup from friends by email, phone, full name, and first name.
  // First-name only resolves when a single friend has that first name (otherwise
  // we'd match the wrong person — e.g., two "Joannes").
  const friendsByEmail = {};
  const friendsByPhone = {};
  const friendsByName = {};
  const firstNameCounts = {};
  const friendsByFirstName = {};
  for (const f of friends) {
    if (f.email) friendsByEmail[f.email.toLowerCase()] = f;
    if (f.phone) {
      const digits = f.phone.replace(/[^\d]/g, '');
      if (digits.length >= 7) friendsByPhone[digits] = f;
    }
    if (f.name) {
      friendsByName[f.name.toLowerCase()] = f;
      const first = f.name.trim().split(/\s+/)[0]?.toLowerCase();
      if (first) {
        firstNameCounts[first] = (firstNameCounts[first] || 0) + 1;
        friendsByFirstName[first] = f;
      }
    }
  }
  function matchFriend(m) {
    if (!m || typeof m !== 'object') return null;
    if (m.email && friendsByEmail[m.email.toLowerCase()]) return friendsByEmail[m.email.toLowerCase()];
    if (m.phone) {
      const digits = m.phone.replace(/[^\d]/g, '');
      if (digits.length >= 7 && friendsByPhone[digits]) return friendsByPhone[digits];
    }
    if (m.name && friendsByName[m.name.toLowerCase()]) return friendsByName[m.name.toLowerCase()];
    if (m.name) {
      const first = m.name.trim().split(/\s+/)[0]?.toLowerCase();
      if (first && firstNameCounts[first] === 1) return friendsByFirstName[first];
    }
    return null;
  }
  // When no definitive match, surface up to 3 ranked suggestions so the
  // organizer can one-tap link a member to the right Friend record.
  function suggestFriends(m) {
    if (!m || typeof m !== 'object' || !m.name) return [];
    const name = m.name.trim().toLowerCase();
    const first = name.split(/\s+/)[0] || '';
    const scored = [];
    for (const f of friends) {
      if (!f.name) continue;
      const fn = f.name.toLowerCase();
      const fFirst = fn.split(/\s+/)[0] || '';
      let score = 0;
      if (fFirst && first && fFirst === first) score = 3;
      else if (fn.includes(name) || name.includes(fn)) score = 2;
      else if (fFirst && first && (fFirst.startsWith(first) || first.startsWith(fFirst))) score = 1;
      if (score > 0) scored.push({ f, score });
    }
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, 3).map(s => s.f);
  }
  const members = rawMembers.filter(([, m]) => m != null).map(([uid, m]) => {
    if (typeof m === 'string') return [uid, { name: m, rsvp: 'pending', email: '', _friendMatch: null, _friendSuggestions: [] }];
    if (typeof m !== 'object') return [uid, { name: String(m), rsvp: 'pending', email: '', _friendMatch: null, _friendSuggestions: [] }];
    const friendMatch = matchFriend(m);
    if (friendMatch) {
      return [uid, {
        ...m,
        name: m.name || friendMatch.name || '',
        phone: m.phone || friendMatch.phone || '',
        email: m.email || friendMatch.email || '',
        _friendMatch: friendMatch,
        _friendSuggestions: [],
      }];
    }
    return [uid, { ...m, _friendMatch: null, _friendSuggestions: suggestFriends(m) }];
  });

  // Attendance status (Going / Not going / TBD). Defaults to TBD, is derived from
  // how the person voted, and can be manually overridden per member. A stored
  // `m.attendance` wins; otherwise we infer from their date votes.
  function deriveAttendance(uid, m) {
    // A linked +1 who never voted rides on their partner's answer — the same
    // reading the date columns and the Yes/Maybe filter already use. Without
    // this they sat in TBD forever while their half of the couple showed as
    // going, so the Going pill came out well under the date tallies below it.
    // Their own vote still wins wherever they left one; this only fills a blank.
    let vs = voteStats[uid];
    if (!vs || vs.total === 0) {
      const partnerUid = m?.plusOneOf || members.find(([, mm]) => mm?.plusOneOf === uid)?.[0];
      vs = partnerUid ? voteStats[partnerUid] : null;
    }
    if (!vs || vs.total === 0) return 'tbd';
    if (vs.yes > 0) return 'going';           // works for at least one date → going
    if (vs.no > 0 && vs.maybe === 0) return 'notgoing'; // voted, all "no" → not going
    return 'tbd';                              // only maybes / unclear → TBD
  }
  function getAttendance(uid, m) {
    const o = m?.attendance;
    if (o === 'going' || o === 'notgoing' || o === 'tbd') return { status: o, overridden: true };
    return { status: deriveAttendance(uid, m), overridden: false };
  }
  function setAttendance(uid, val, currentlyOverridden, currentStatus) {
    // Clicking the already-active manual choice clears the override → back to auto.
    if (currentlyOverridden && currentStatus === val) {
      updateEvent(eventId, { [`members.${uid}.attendance`]: deleteField() });
    } else {
      updateEvent(eventId, { [`members.${uid}.attendance`]: val });
    }
  }
  const ATTENDANCE_OPTS = [
    { key: 'going', label: 'Going', color: '#16a34a', bg: '#dcfce7' },
    { key: 'tbd', label: 'TBD', color: '#6b7280', bg: '#f3f4f6' },
    { key: 'notgoing', label: 'Not going', color: '#dc2626', bg: '#fee2e2' },
  ];
  // "Yes / Maybe only" filter: a person is a likely attendee when they voted yes
  // or maybe on any open date (their own vote, or one inherited from a linked +1
  // partner), or are manually marked Going. A manual "Not going" always hides
  // them, even if they left a stray positive vote.
  function isYesMaybeAttendee(uid, m) {
    const att = getAttendance(uid, m);
    if (att.overridden && att.status === 'going') return true;
    if (att.overridden && att.status === 'notgoing') return false;
    const vs = voteStats[uid];
    if (vs && (vs.yes > 0 || vs.maybe > 0)) return true;
    // An actual vote always beats one assumed by way of a linked partner. Only
    // somebody who hasn't voted at all rides in on theirs — otherwise a "can't
    // make it" was quietly turned into a yes because their other half said yes.
    if (vs && vs.total > 0) return false;
    const partnerUid = m?.plusOneOf || members.find(([, mm]) => mm?.plusOneOf === uid)?.[0];
    const pv = partnerUid ? voteStats[partnerUid] : null;
    return !!pv && (pv.yes > 0 || pv.maybe > 0);
  }

  // "The yeses" — people actually coming, for the Text Yeses send. A manual
  // Going/Not going always wins; failing that an explicit RSVP decides; failing
  // both we fall back to the same vote-derived Going the pills show. Unlike the
  // Yes/Maybe filter above, a maybe is not a yes.
  function isGoingYes(uid, m) {
    const att = getAttendance(uid, m);
    if (att.overridden) return att.status === 'going';
    if (m?.rsvp === 'yes') return true;
    if (m?.rsvp === 'no') return false;
    return att.status === 'going';
  }

  // "The yeses and maybes" — the Text Yeses & Maybes send. Same precedence as
  // isGoingYes (a manual Going/Not going, then an explicit RSVP), but a maybe
  // counts, and failing both it reads votes the way the Yes/Maybe filter does.
  function isGoingYesMaybe(uid, m) {
    const att = getAttendance(uid, m);
    if (att.overridden && att.status !== 'tbd') return att.status === 'going';
    if (m?.rsvp === 'yes' || m?.rsvp === 'maybe') return true;
    if (m?.rsvp === 'no') return false;
    return isYesMaybeAttendee(uid, m);
  }

  async function linkMemberToFriend(uid, friend) {
    if (!friend) return;
    const updates = {};
    if (friend.name) updates[`members.${uid}.name`] = friend.name;
    if (friend.email) updates[`members.${uid}.email`] = friend.email;
    if (friend.phone) updates[`members.${uid}.phone`] = friend.phone;
    if (Object.keys(updates).length > 0) {
      await updateDoc(doc(db, 'events', eventId), updates).catch(() => {});
    }
  }
  // Fall back to createdBy: a members map can lose its owner role (some events
  // were written without one), which otherwise locks the creator out of their
  // own event. SharePage resolves ownership the same way.
  const isOwner = event.members?.[user?.uid]?.role === 'owner'
    || (!!user?.uid && event.createdBy === user.uid);
  // Editing attendees/votes is allowed for organizers AND editors, matching the
  // rest of the page's permission model (see canEdit/canManageAll below).
  const canManageMembers = isOwner || event.members?.[user?.uid]?.role === 'editor';
  const myRsvp = event.members?.[user?.uid]?.rsvp || 'pending';
  // Whoever may edit the event may set its time.
  const canEditTime = canManageMembers;

  /* Hiding the event from somebody.

     The organizer's own address and the person doing the hiding are refused
     by addHiddenFrom: hiding the event from yourself would take away the page
     that holds this control. */
  async function hideFrom(email) {
    const owner = Object.values(event.members || {}).find((m) => m?.role === 'owner');
    const except = [user?.email, owner?.email].filter(Boolean);
    const next = addHiddenFrom(event.hiddenFrom, email, { except });
    if (next.length === (event.hiddenFrom || []).length) return;
    await updateEvent(eventId, { hiddenFrom: next });
    setHideDraft('');
    setResult({ type: 'success', message: `Hidden from ${cleanEmail(email)}` });
    setTimeout(() => setResult(null), 3000);
  }

  async function unhideFrom(email) {
    await updateEvent(eventId, { hiddenFrom: removeHiddenFrom(event.hiddenFrom, email) });
    setResult({ type: 'success', message: `${cleanEmail(email)} can see this again` });
    setTimeout(() => setResult(null), 3000);
  }

  /* Renaming the event.

     The name is written in one place (the event doc) and read live everywhere
     else, with one exception: a pinned trip carries its own copy for the
     NavBar, so the rename is pushed there too. A name trimmed to nothing is
     refused rather than leaving an event called nothing. */
  async function saveTitle() {
    const name = (titleDraft || '').trim();
    if (!name || savingTitle) return;
    if (name === event.title) { setTitleDraft(null); return; }
    setSavingTitle(true);
    try {
      await updateEvent(eventId, { title: name });
      await renamePin(user?.uid, eventId, name);
      setTitleDraft(null);
      setResult({ type: 'success', message: `Renamed to “${name}”` });
      setTimeout(() => setResult(null), 3000);
    } catch (err) {
      setResult({ type: 'error', message: `Couldn't rename: ${err.message || err}` });
      setTimeout(() => setResult(null), 5000);
    }
    setSavingTitle(false);
  }

  /* Setting the time of day, from the hero.

     Finalizing a date writes it at noon and never asks the hour, so a
     settled event carries a 12:00 PM nobody chose — and the hero printed the
     day only, so there was nowhere to see it, let alone fix it. The Edit
     Event form has a time field, but opening the whole event to move dinner
     to seven is more form than the job needs.

     Only the start. An end time is a range question and belongs in the form
     with the end date; this is the clock everything else prints — the texts,
     the calendar invite, the meal link. */
  const openTimeEditor = () => {
    setTimeDraft(timeInputValue(event, date));
    setEditingTime(true);
  };
  const saveTime = async (hhmm) => {
    const next = withTimeOfDay(date, hhmm);
    setEditingTime(false);
    if (!next) return;
    // allDay is written either way: clearing the time is what makes it an
    // all-day event again, and setting one has to clear the flag.
    await updateEvent(eventId, { date: next, allDay: !hhmm });
  };

  // Detect possible duplicates by phone, email, or first name
  function getDuplicateReason(uid) {
    try {
      const m = members.find(([u]) => u === uid)?.[1];
      if (!m) return null;
      const myFirst = (m.name || '').trim().split(/\s+/)[0].toLowerCase();
      for (const [otherUid, other] of members) {
        if (otherUid === uid || !other) continue;
        if (m.phone && other.phone && String(m.phone).replace(/[^\d]/g, '').length >= 7 && String(m.phone).replace(/[^\d]/g, '') === String(other.phone).replace(/[^\d]/g, '')) return 'phone';
        if (m.email && other.email && String(m.email).toLowerCase().trim() === String(other.email).toLowerCase().trim()) return 'email';
        const otherFirst = (other.name || '').trim().split(/\s+/)[0].toLowerCase();
        if (myFirst && otherFirst && myFirst.length >= 2 && myFirst === otherFirst) return 'name';
      }
    } catch {}
    return null;
  }
  function isDuplicate(uid) { return !!getDuplicateReason(uid); }
  const stage = event.stage || 'voting'; // 'voting' | 'finalized'

  // The chosen date(s) once an event is finalized, as 'YYYY-MM-DD' strings
  // (chronological). Shared by the DatePoll below and the voted-table column
  // highlight so both agree on which option won.
  const finalizedDays = (() => {
    if (stage !== 'finalized' || event.dateTBD) return [];
    const start = event.date?.toDate?.() || (event.date ? new Date(event.date) : null);
    const endRaw = event.endDate?.toDate?.() || (event.endDate ? new Date(event.endDate) : null);
    if (!start || isNaN(start.getTime())) return [];
    let end = endRaw && !isNaN(endRaw.getTime()) ? endRaw : start;
    const startDay = new Date(start.getFullYear(), start.getMonth(), start.getDate());
    const endDay = new Date(end.getFullYear(), end.getMonth(), end.getDate());
    if (endDay < startDay) end = start;
    const dayDiff = Math.floor((endDay - startDay) / 86400000);
    if (dayDiff > 60) end = start;
    const out = [];
    const cur = new Date(start.getFullYear(), start.getMonth(), start.getDate());
    const last = new Date(end.getFullYear(), end.getMonth(), end.getDate());
    while (cur <= last) {
      out.push(`${cur.getFullYear()}-${String(cur.getMonth() + 1).padStart(2, '0')}-${String(cur.getDate()).padStart(2, '0')}`);
      cur.setDate(cur.getDate() + 1);
    }
    return out;
  })();
  const finStart = finalizedDays.length ? finalizedDays[0] : null;
  const finEnd = finalizedDays.length ? finalizedDays[finalizedDays.length - 1] : null;
  // An option is "the chosen one" when its whole range sits inside the
  // finalized window — mirrors DatePoll's isFinalizedOption.
  const isChosenOption = (o) => {
    if (!finStart || !o.startDate) return false;
    const optEnd = o.endDate || o.startDate;
    return o.startDate >= finStart && optEnd <= finEnd;
  };

  // Load saved column widths when the event changes; skip the first save so the
  // empty default doesn't clobber what's stored before the load lands.
  // Begin a drag on a column's right-edge handle. Live-updates that column's
  // width (min 40px) as the pointer moves; commits on release.
  const startColResize = (key, startWidth) => (e) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const onMove = (ev) => {
      const w = Math.max(40, startWidth + (ev.clientX - startX));
      setVoteColWidths(prev => ({ ...prev, [key]: w }));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  // ── Shared people-view pieces ─────────────────────────────────────────────
  // Both views of the invited list — the wide vote table and the compact
  // two-column list — read the same open date options, partner links and vote
  // writer, so these sit at component scope rather than inside one renderer.
  const openOptions = allDateOptions.filter(o => !o.closed);
  // Dates the user has hidden from these views (still counted in the poll —
  // just not shown here). Everything below renders visibleOptions.
  const visibleOptions = openOptions.filter(o => !hiddenDays[o.id]);
  const hiddenOpts = openOptions.filter(o => hiddenDays[o.id]);
  // Symmetric partner map so a linked guest inherits their partner's vote.
  const partnerOf = {};
  for (const [uid, m] of members) if (m.plusOneOf) partnerOf[uid] = m.plusOneOf;
  for (const [uid] of members) {
    if (partnerOf[uid]) continue;
    const inbound = members.find(([, m2]) => m2.plusOneOf === uid);
    if (inbound) partnerOf[uid] = inbound[0];
  }
  // A person's effective vote on a day: their own, else one inherited from a
  // linked +1 partner. Returns [vote, inherited].
  const dayVoteEntry = (uid, o) => {
    const own = o.votes?.[uid]?.vote;
    if (own && own !== 'none') return [own, false];
    const p = partnerOf[uid];
    if (p) { const pv = o.votes?.[p]?.vote; if (pv && pv !== 'none') return [pv, true]; }
    return [null, false];
  };
  const dayVoteOf = (uid, o) => dayVoteEntry(uid, o)[0];
  // Per-day Yes/Maybe filters (toggled from each date header): keep only people
  // who are yes or maybe on every selected day. AND across days.
  const applyDayFilters = (rowMembers) => {
    const active = visibleOptions.filter(o => dayVoteFilter[o.id]);
    if (active.length === 0) return rowMembers;
    return rowMembers.filter(([uid]) =>
      active.every(o => { const v = dayVoteOf(uid, o); return v === 'yes' || v === 'maybe'; }),
    );
  };
  const fmtOpt = (o) => {
    try {
      const s = format(new Date(o.startDate + 'T00:00:00'), 'MMM d');
      return (o.endDate && o.endDate !== o.startDate) ? `${s}–${format(new Date(o.endDate + 'T00:00:00'), 'MMM d')}` : s;
    } catch { return o.note || '—'; }
  };
  /* Which day of the week that date is — "can you do the 20th?" is really
     "can you do that Saturday?". It sits on its own line above the date in the
     vote table's header, because a date column is narrow enough on a phone
     that "Sat Dec 20" on one line would be clipped. */
  const fmtOptWeekday = (o) => {
    try {
      const s = format(new Date(o.startDate + 'T00:00:00'), 'EEE');
      return (o.endDate && o.endDate !== o.startDate) ? `${s}–${format(new Date(o.endDate + 'T00:00:00'), 'EEE')}` : s;
    } catch { return ''; }
  };
  // Click-to-cycle vote editing, right in the cell. Organizers mostly hear
  // answers by text and fill them in themselves, so cycling beats opening a
  // modal per person per date. Cycles off the person's OWN vote, so clicking
  // an inherited (dashed) cell records a real vote for them.
  const VOTE_CYCLE = { none: 'yes', yes: 'maybe', maybe: 'no', no: 'none' };
  const VOTE_LABEL = { yes: 'Works', maybe: 'Maybe', no: "Can't", none: 'no vote' };
  // glyph, fill, ink, label
  const VOTE_STYLE = { yes: ['✓', '#DCFCE7', '#16A34A', 'Works'], maybe: ['?', '#FEF3C7', '#D97706', 'Maybe'], no: ['✗', '#FEE2E2', '#DC2626', "Can't"] };
  const setCellVote = async (uid, o, next, name) => {
    const ref = doc(db, 'events', eventId, 'dateOptions', o.id);
    try {
      // Merged, not replaced, so a note on this answer survives the tap — see
      // lib/voteNotes.
      await updateDoc(ref, voteUpdate(uid, next, name, o.votes?.[uid], deleteField()));
    } catch (err) {
      console.error('Failed to update vote:', err);
      setResult({ type: 'error', message: `Couldn't save that vote: ${err.message || err}` });
      setTimeout(() => setResult(null), 3500);
    }
  };

  // The note about one person's answer on one date.
  const saveCellNote = async (uid, optId, text, name) => {
    const ref = doc(db, 'events', eventId, 'dateOptions', optId);
    const entry = allDateOptions.find(o => o.id === optId)?.votes?.[uid];
    try {
      await updateDoc(ref, noteUpdate(uid, text, name, entry, deleteField()));
      setNoteCell(null);
    } catch (err) {
      console.error('Failed to save note:', err);
      setResult({ type: 'error', message: `Couldn't save that note: ${err.message || err}` });
      setTimeout(() => setResult(null), 3500);
    }
  };

  /* Hold a cell to annotate the answer in it.
   *
   * A press that lasts is a different intention from a tap, and the cell
   * already spends its tap cycling the vote. `fired` suppresses the click the
   * browser sends after the finger comes up, so holding never also moves
   * somebody's answer on the way to writing about it. Moving mid-press is a
   * scroll — the table scrolls sideways on a phone — so that cancels. */
  const holdToNote = (open) => {
    let timer = null;
    let fired = false;
    const start = () => {
      fired = false;
      clearTimeout(timer);
      timer = setTimeout(() => { fired = true; open(); }, 450);
    };
    const cancel = () => clearTimeout(timer);
    return {
      onPointerDown: start,
      onPointerUp: cancel,
      onPointerLeave: cancel,
      onPointerCancel: cancel,
      onPointerMove: cancel,
      onClickCapture: (e) => { if (fired) { e.preventDefault(); e.stopPropagation(); fired = false; } },
      // The long-press callout on iOS, and the right-click menu on a desktop,
      // both land on top of the note editor otherwise.
      onContextMenu: (e) => { e.preventDefault(); if (!fired) { fired = true; open(); } },
      style: { WebkitTouchCallout: 'none', userSelect: 'none' },
    };
  };
  const pill = (vote, inherited) => {
    const p = VOTE_STYLE[vote];
    if (!p) return <span title="No vote on this date" style={{ color: 'var(--color-text-muted)' }}>–</span>;
    const base = { display: 'inline-block', minWidth: '1.3rem', textAlign: 'center', padding: '0.1rem 0.35rem', borderRadius: '999px', fontSize: '0.72rem' };
    if (inherited) {
      return <span title={`${p[3]} — assumed via linked person`} style={{ ...base, background: 'transparent', color: p[2], border: `1px dashed ${p[2]}`, fontWeight: 600 }}>{p[0]}</span>;
    }
    return <span title={p[3]} style={{ ...base, background: p[1], color: p[2], fontWeight: 700 }}>{p[0]}</span>;
  };

  // ── Meals ─────────────────────────────────────────────────────────────────
  // Everything about food lives on its own tab now. It reads the same member
  // rows as the poll, but it is a different job at a different moment — the
  // date is settled, and you are counting plates — so mixing it into the
  // invited list only made both harder to read.
  const mealMenu = normalizeMenu(event.foodMenu);
  const mealOptions = offerableOptions(mealMenu);
  // Their own order, else the one inherited from the host they are a +1 of.
  // Follows plusOneOf only — not the symmetric partnerOf the vote cells use —
  // so this and the tally never disagree about who has ordered.
  const foodEntry = (uid, m) => {
    const own = normalizeOrder(m?.foodOrder);
    if (own) return [own, false];
    const host = m?.plusOneOf ? normalizeOrder(event.members?.[m.plusOneOf]?.foodOrder) : null;
    return [host, !!host];
  };
  // Orders mostly arrive by text or across the kitchen, so the organiser has to
  // be able to set one without opening the guest's link as them — and to write
  // in a meal the menu never covered ("he says he'll have the salmon"). Typing
  // a name that is on the menu resolves to that option, so it still counts on
  // the same line rather than starting one of its own.
  const commitMeal = (uid, raw) => {
    const text = String(raw || '').trim();
    const opt = matchOption(text, mealMenu);
    updateEvent(eventId, {
      [`members.${uid}.foodOrder`]: !text
        ? deleteField()
        : { choice: opt ? opt.id : '', text: opt ? '' : text, at: new Date().toISOString() },
    });
    setMealDrafts(prev => { const n = { ...prev }; delete n[uid]; return n; });
  };

  // Keep linked (+1) members adjacent so connected people stay together.
  const clusterMembers = (rowMembers) => {
    const processed = new Set();
    const clusters = [];
    const memberMap = new Map(rowMembers.map(e => [e[0], e]));
    for (const entry of rowMembers) {
      const [uid, m] = entry;
      if (processed.has(uid)) continue;
      processed.add(uid);
      const cluster = [entry];
      const linked = m.plusOneOf ? memberMap.get(m.plusOneOf) : null;
      if (linked && !processed.has(linked[0])) {
        processed.add(linked[0]);
        cluster.push(linked);
        const ll = linked[1].plusOneOf && linked[1].plusOneOf !== uid ? memberMap.get(linked[1].plusOneOf) : null;
        if (ll && !processed.has(ll[0])) { processed.add(ll[0]); cluster.push(ll); }
      }
      for (const other of rowMembers) {
        if (!processed.has(other[0]) && other[1].plusOneOf === uid) { processed.add(other[0]); cluster.push(other); }
      }
      clusters.push(cluster);
    }
    return clusters;
  };
  /* The counts under each date. These include votes assumed by way of a linked
     partner, which is why they read higher than the ones on the date card down
     the page: that card counts only the people who actually voted. The assumed
     tally is kept alongside so the header can say which is which — two numbers
     disagreeing with no explanation looks like a bug. */
  const tallyFor = (o, rowMembers) => {
    const t = { yes: 0, maybe: 0, no: 0, assumed: 0, voted: 0 };
    for (const [uid] of rowMembers) {
      const [v, inherited] = dayVoteEntry(uid, o);
      if (v !== 'yes' && v !== 'maybe' && v !== 'no') continue;
      t[v] += 1;
      if (inherited) t.assumed += 1; else t.voted += 1;
    }
    return t;
  };
  const tallyTitle = (t) => (t.assumed
    ? `${t.voted} voted, ${t.assumed} assumed from a linked partner (shown dashed).`
      + ' The date card below counts only the votes people actually cast.'
    : `${t.voted} voted.`);
  // Restore chips for dates hidden out of either people view.
  const renderHiddenDayChips = () => (hiddenOpts.length === 0 ? null : (
    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem', alignItems: 'center', marginBottom: '0.4rem' }}>
      <span style={{ fontSize: '0.68rem', color: 'var(--color-text-muted)', fontWeight: 600 }}>Hidden dates:</span>
      {hiddenOpts.map(o => (
        <button
          key={o.id}
          onClick={() => setHiddenDays(h => { const n = { ...h }; delete n[o.id]; return n; })}
          title="Show this date again"
          style={{ fontSize: '0.65rem', fontWeight: 600, padding: '0.15rem 0.5rem', borderRadius: 'var(--radius-full)', border: '1px dashed var(--color-border)', background: 'var(--color-surface)', color: 'var(--color-text-secondary)', cursor: 'pointer', fontFamily: 'inherit' }}
        >
          + {fmtOpt(o)}
        </button>
      ))}
    </div>
  ));

  // The vote matrix: one row per guest (couples clustered), one column per open
  // date option, each cell showing the person's vote (own or assumed-yes via a
  // linked partner). Rendered for whatever member rows are passed, so it works
  // for the whole guest list before anyone has voted — not just the voted group.
  // Split-by-group: which tables a guest lands in (see eventGroupsOf), and the
  // groups on offer when assigning one for this event. The assigning happens
  // in the edit-person popup ("Group for this event"), not under each name in
  // the table: every split table is already headed by its group, so the name
  // cell repeating it was noise.
  const memberGroupsOf = ([uid, m]) => {
    const partner = m.plusOneOf ? members.find(([u]) => u === m.plusOneOf)?.[1]
      : members.find(([, m2]) => m2.plusOneOf === uid)?.[1];
    return eventGroupsOf(m, m._friendMatch?.group, partner, partner?._friendMatch?.group);
  };
  const eventGroupOptions = [...new Set(members.flatMap(e => [
    ...memberGroupsOf(e), ...groupTokens(e[1]._friendMatch?.group),
  ]))].sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));

  // `intro` is the hidden-date chips and hints above the table — drawn once, not
  // again above every group's table when the list is split.
  const renderVoteTable = (rowMembers, { intro = true } = {}) => {
    if (openOptions.length === 0) return null;
    // Resolved column widths (saved override → responsive default) and the total
    // table width. Fixed layout below makes the widths exact and draggable.
    const nameColW = voteColWidths.name || (isNarrow ? 120 : 200);
    const optColW = (id) => voteColWidths[id] || (isNarrow ? 76 : 100);
    rowMembers = applyDayFilters(rowMembers);
    // Notes on answers are gathered into one Comments column at the right
    // rather than marked in the date cells: a row's notes, date by date, on a
    // single line that truncates — the cell's tooltip has them in full — so a
    // long note never makes its row taller than the others. The column only
    // appears once someone in the table has written something on a date shown.
    const commentsOf = (uid) => visibleOptions
      .map(o => [o, noteOf(o.votes?.[uid])])
      .filter(([, note]) => note);
    const showComments = rowMembers.some(([uid]) => commentsOf(uid).length > 0);
    const commentsColW = voteColWidths.comments || (isNarrow ? 160 : 260);
    // When each person was sent an automatic reminder email — for whoever runs
    // the event, once reminders are on or any have gone out.
    const showReminders = canManageMembers && (!!event.autoReminders?.enabled
      || rowMembers.some(([, m]) => m.autoRemindersSent > 0));
    const remindersColW = voteColWidths.reminders || (isNarrow ? 130 : 180);
    const totalColW = nameColW + visibleOptions.reduce((s, o) => s + optColW(o.id), 0) + (showComments ? commentsColW : 0)
      + (showReminders ? remindersColW : 0);
    const resizeHandle = (key, width) => (
      <div
        onMouseDown={startColResize(key, width)}
        title="Drag to resize column"
        style={{ position: 'absolute', top: 0, right: 0, height: '100%', width: '9px', cursor: 'col-resize', zIndex: 2, touchAction: 'none', display: 'flex', justifyContent: 'center', alignItems: 'center' }}
      >
        <span style={{ width: '2px', height: '55%', background: 'var(--color-border)', borderRadius: '1px' }} />
      </div>
    );
    const th ={ position: 'relative', textAlign: 'center', padding: isNarrow ? '0.3rem 0.3rem' : '0.4rem 0.6rem', fontSize: isNarrow ? '0.62rem' : '0.68rem', fontWeight: 600, color: 'var(--color-text-muted)', whiteSpace: 'nowrap', borderBottom: '1px solid var(--color-border)', overflow: 'hidden' };
    const thName = { ...th, textAlign: 'left', position: 'sticky', left: 0, zIndex: 1, background: 'var(--color-surface)' };
    const td = { textAlign: 'center', padding: isNarrow ? '0.3rem 0.3rem' : '0.35rem 0.6rem', borderBottom: '1px solid var(--color-border-light)' };
    const tdName = { ...td, textAlign: 'left', fontWeight: 600, fontSize: isNarrow ? '0.76rem' : '0.82rem', whiteSpace: 'nowrap', position: 'sticky', left: 0, background: 'var(--color-surface)', maxWidth: isNarrow ? '7.5rem' : 'none', overflow: 'hidden', textOverflow: 'ellipsis' };
    const memberByUid = new Map(members);
    const clusters = clusterMembers(rowMembers);
    return (
      <>
        {intro && renderHiddenDayChips()}
        {intro && showWeather && (
          <div style={{ fontSize: '0.68rem', color: climate.status === 'error' ? 'var(--color-danger)' : 'var(--color-text-muted)', marginBottom: '0.35rem' }}>
            {climate.status === 'loading' && 'Looking up typical weather…'}
            {climate.status === 'error' && `Typical weather: ${climate.message}`}
            {climate.status === 'ready' && `Typical weather at ${climate.place?.label || eventLocation} — average high and low for the time of year, ${climate.years[0]}–${climate.years[1]}. Not a forecast.`}
          </div>
        )}
        {intro && canManageMembers && (
          <div style={{ fontSize: '0.68rem', color: 'var(--color-text-muted)', marginBottom: '0.35rem' }}>
            Tap a cell to set a vote: – → ✓ Works → ? Maybe → ✗ Can’t · Hold one to note why
          </div>
        )}
        <div style={{ overflowX: 'auto', marginBottom: '0.5rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)' }}>
        <table style={{ borderCollapse: 'collapse', tableLayout: 'fixed', width: `${totalColW}px`, minWidth: '100%' }}>
          <colgroup>
            <col style={{ width: `${nameColW}px` }} />
            {visibleOptions.map(o => <col key={o.id} style={{ width: `${optColW(o.id)}px` }} />)}
            {showComments && <col style={{ width: `${commentsColW}px` }} />}
            {showReminders && <col style={{ width: `${remindersColW}px` }} />}
            {/* Spacer absorbs any width beyond the sized columns so their
                widths stay exact and draggable instead of stretching. */}
            <col />
          </colgroup>
          <thead>
            <tr>
              <th style={thName}>Person{resizeHandle('name', nameColW)}</th>
              {visibleOptions.map(o => {
                const t = tallyFor(o, rowMembers);
                const chosen = isChosenOption(o);
                return (
                  <th key={o.id} style={chosen ? { ...th, background: 'linear-gradient(135deg, var(--color-surface) 0%, var(--color-success-light) 100%)', borderBottom: '2px solid var(--color-success)', color: 'var(--color-success)' } : th}>
                    {chosen && <div style={{ fontSize: '0.58rem', fontWeight: 800, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--color-success)', marginBottom: '0.1rem' }}>✓ Chosen</div>}
                    {fmtOptWeekday(o) && (
                      <div style={{ fontSize: '0.58rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: chosen ? 'var(--color-success)' : 'var(--color-text-muted)' }}>{fmtOptWeekday(o)}</div>
                    )}
                    <div style={chosen ? { fontWeight: 800, color: 'var(--color-text)' } : undefined}>{fmtOpt(o)}</div>
                    <div title={tallyTitle(t)} style={{ display: 'flex', flexDirection: 'column', gap: '1px', marginTop: '0.3rem', fontSize: '0.62rem', fontWeight: 700, textTransform: 'none', letterSpacing: 0 }}>
                      <span style={{ color: '#16A34A' }}>Going {t.yes}</span>
                      <span style={{ color: '#D97706' }}>TBD {t.maybe}</span>
                      <span style={{ color: '#DC2626' }}>Not going {t.no}</span>
                      {t.assumed > 0 && (
                        <span style={{ color: 'var(--color-text-muted)', fontWeight: 600 }}>{t.assumed} assumed</span>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: '0.2rem', justifyContent: 'center', alignItems: 'center', marginTop: '0.3rem' }}>
                      <button
                        onClick={() => setDayVoteFilter(f => ({ ...f, [o.id]: !f[o.id] }))}
                        title="Show only people who are Yes or Maybe on this day"
                        style={{ fontSize: '0.58rem', fontWeight: 700, padding: '0.1rem 0.4rem', borderRadius: 'var(--radius-full)', border: '1px solid var(--color-border)', background: dayVoteFilter[o.id] ? 'var(--color-accent)' : 'var(--color-surface)', color: dayVoteFilter[o.id] ? '#fff' : 'var(--color-text-secondary)', cursor: 'pointer', fontFamily: 'inherit', whiteSpace: 'nowrap', textTransform: 'none', letterSpacing: 0 }}
                      >
                        {dayVoteFilter[o.id] ? '✓ ' : ''}Y/M
                      </button>
                      <button
                        onClick={() => setHiddenDays(h => ({ ...h, [o.id]: true }))}
                        title="Hide this date from the table"
                        style={{ fontSize: '0.62rem', fontWeight: 700, lineHeight: 1, padding: '0.1rem 0.35rem', borderRadius: 'var(--radius-full)', border: '1px solid var(--color-border)', background: 'var(--color-surface)', color: 'var(--color-text-muted)', cursor: 'pointer', fontFamily: 'inherit' }}
                      >
                        ✕
                      </button>
                    </div>
                    {resizeHandle(o.id, optColW(o.id))}
                  </th>
                );
              })}
              {showComments && (
                <th style={{ ...th, textAlign: 'left', verticalAlign: 'bottom' }}>Comments{resizeHandle('comments', commentsColW)}</th>
              )}
              {showReminders && (
                <th style={{ ...th, textAlign: 'left', verticalAlign: 'bottom' }}>Reminder emails{resizeHandle('reminders', remindersColW)}</th>
              )}
              <th style={th} aria-hidden="true" />
            </tr>
            {showWeather && (
              <tr>
                <th style={{ ...thName, fontWeight: 600, color: 'var(--color-text-secondary)' }}>
                  Typical weather
                  {climate.status === 'ready' && (
                    <div style={{ fontWeight: 500, fontSize: '0.58rem', color: 'var(--color-text-muted)', textTransform: 'none', letterSpacing: 0 }}>
                      {climate.years[0]}–{climate.years[1]} average
                    </div>
                  )}
                </th>
                {visibleOptions.map(o => {
                  const n = climate.status === 'ready' ? normalFor(climate.byDay, o.startDate, o.endDate) : null;
                  const chosen = isChosenOption(o);
                  const cell = { ...th, ...(chosen ? { background: 'var(--color-success-light)' } : {}) };
                  if (climate.status === 'loading') return <th key={o.id} style={cell}>…</th>;
                  if (!n) return <th key={o.id} style={cell}>—</th>;
                  return (
                    <th
                      key={o.id}
                      style={cell}
                      title={`${fmtOpt(o)} at ${climate.place?.label || eventLocation}: average high ${n.high}° and low ${n.low}°, over the ${SPREAD} days either side across ${climate.years[0]}–${climate.years[1]}. Typical for the time of year — not a forecast.`}
                    >
                      <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#DC2626' }}>{n.high}°</span>
                      <span style={{ fontSize: '0.7rem', color: 'var(--color-text-muted)' }}> / </span>
                      <span style={{ fontSize: '0.78rem', fontWeight: 700, color: '#2563EB' }}>{n.low}°</span>
                    </th>
                  );
                })}
                {showComments && <th style={th} aria-hidden="true" />}
                {showReminders && <th style={th} aria-hidden="true" />}
                <th style={th} aria-hidden="true" />
              </tr>
            )}
          </thead>
          <tbody>
            {clusters.map((cluster, ci) => cluster.map(([uid, m], idx) => {
              const topBorder = ci > 0 && idx === 0 ? { borderTop: '2px solid var(--color-border)' } : {};
              const partner = partnerOf[uid];
              const target = partner ? memberByUid.get(partner) : null;
              const mutual = !!(target && m.plusOneOf === partner && target.plusOneOf === uid);
              return (
                <tr key={uid}>
                  <td
                    onClick={canManageMembers ? () => { setEditMember({ uid, ...m }); setEditMemberFields({ name: m.name || '', email: m.email || '', email2: m.email2 || '', phone: m.phone || '', rsvp: m.rsvp || 'pending', role: m.role || 'viewer', plusOneOf: m.plusOneOf || '', eventGroup: m.eventGroup || '' }); } : undefined}
                    title={canManageMembers ? 'Click to edit this person’s votes' : undefined}
                    style={{ ...tdName, ...topBorder, ...(canManageMembers ? { cursor: 'pointer' } : {}) }}
                  >
                    <span style={canManageMembers ? { textDecoration: 'underline', textDecorationStyle: 'dotted', textUnderlineOffset: '2px' } : undefined}>{m.name || 'Guest'}</span>
                    {target && (
                      <span
                        title={mutual ? `Mutually linked with ${target.name || 'Guest'}` : `Assumed yes by way of ${target.name || 'Guest'}`}
                        style={{ marginLeft: '0.4rem', fontSize: '0.68rem', color: 'var(--color-text-muted)', fontWeight: 500, whiteSpace: 'nowrap' }}
                      >
                        {mutual ? '⇄' : '↳'} {target.name || 'Guest'}
                      </span>
                    )}                  </td>
                  {visibleOptions.map(o => {
                    const own = o.votes?.[uid]?.vote;
                    const ownActive = own && own !== 'none';
                    let voteVal = ownActive ? own : null;
                    let inherited = false;
                    if (!ownActive && partner) {
                      const hv = o.votes?.[partner]?.vote;
                      if (hv && hv !== 'none') { voteVal = hv; inherited = true; }
                    }
                    const chosen = isChosenOption(o);
                    const cellStyle = { ...td, ...topBorder, ...(chosen ? { background: 'var(--color-success-light)' } : {}) };
                    // The note belongs to this person's own answer, so a cell
                    // showing a linked partner's vote doesn't show their note.
                    const note = noteOf(o.votes?.[uid]);
                    if (!canManageMembers) {
                      return (
                        <td key={o.id} style={cellStyle} title={note || undefined}>
                          {pill(voteVal, inherited)}
                        </td>
                      );
                    }
                    const next = VOTE_CYCLE[ownActive ? own : 'none'];
                    const openNote = () => setNoteCell({
                      uid,
                      name: m.name || 'Guest',
                      optId: o.id,
                      optLabel: fmtOpt(o),
                      vote: ownActive ? own : 'none',
                      draft: note,
                    });
                    return (
                      <td key={o.id} style={{ ...cellStyle, padding: 0 }}>
                        <button
                          type="button"
                          {...holdToNote(openNote)}
                          onClick={() => setCellVote(uid, o, next, m.name)}
                          title={`${m.name || 'Guest'} — ${fmtOpt(o)}${inherited ? ' (assumed via linked person)' : ''}\nClick to set: ${VOTE_LABEL[next]}\nHold to ${note ? 'edit the note' : 'add a note'}${note ? `:\n“${note}”` : ''}`}
                          style={{ display: 'block', width: '100%', border: 'none', background: 'none', cursor: 'pointer', fontFamily: 'inherit', padding: isNarrow ? '0.3rem' : '0.35rem 0.6rem' }}
                          onMouseEnter={e => e.currentTarget.style.background = 'var(--color-bg)'}
                          onMouseLeave={e => e.currentTarget.style.background = 'none'}
                        >
                          {pill(voteVal, inherited)}
                        </button>
                      </td>
                    );
                  })}
                  {showComments && (() => {
                    const comments = commentsOf(uid);
                    return (
                      <td
                        style={{ ...td, ...topBorder, textAlign: 'left', fontSize: isNarrow ? '0.7rem' : '0.76rem', color: 'var(--color-text-secondary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
                        title={comments.map(([o, note]) => `${fmtOpt(o)}: ${note}`).join('\n') || undefined}
                      >
                        {comments.map(([o, note], i) => (
                          <span key={o.id}>
                            {i > 0 ? ' · ' : null}
                            <span style={{ fontWeight: 700, color: 'var(--color-text-muted)' }}>{fmtOpt(o)}</span> {note}
                          </span>
                        ))}
                      </td>
                    );
                  })()}
                  {showReminders && (() => {
                    const { dates, unknown } = reminderSendDates(m);
                    const fmt = (d) => d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
                    const parts = [...(unknown ? [`${unknown} earlier`] : []), ...dates.map(fmt)];
                    return (
                      <td
                        style={{ ...td, ...topBorder, textAlign: 'left', fontSize: isNarrow ? '0.7rem' : '0.76rem', color: 'var(--color-text-secondary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
                        title={parts.length
                          ? `Automatic reminder emails sent: ${[...(unknown ? [`${unknown} before dates were recorded`] : []), ...dates.map(d => d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))].join(', ')}`
                          : 'No automatic reminder emails sent'}
                      >
                        {parts.length ? parts.join(' · ') : <span style={{ color: 'var(--color-text-muted)' }}>—</span>}
                      </td>
                    );
                  })()}
                  <td style={{ ...td, ...topBorder }} aria-hidden="true" />
                </tr>
              );
            }))}
          </tbody>
        </table>
        </div>
      </>
    );
  };

  // Same people and days as the table, laid out as a two-column list instead of
  // a matrix. One tight row per person — name, then one tappable chip per open
  // date; tap marks the day ✓ Works, tap again clears it. Kept at the table's
  // row density so twice as many people fit on a phone screen, where the matrix
  // needs sideways scrolling to reach the later dates.
  const renderVoteColumns = (rowMembers) => {
    if (openOptions.length === 0) return null;
    rowMembers = applyDayFilters(rowMembers);
    // Adjacent in the flat order isn't enough here: the grid flows
    // left-to-right, so a linked pair starting in the right column lands
    // diagonally across two rows. Pad with a blank cell so any group of linked
    // people opens a fresh row and reads side by side.
    const cells = [];
    for (const cluster of clusterMembers(rowMembers)) {
      if (cluster.length > 1 && cells.length % 2 === 1) cells.push(null);
      cells.push(...cluster);
    }
    const memberByUid = new Map(members);
    // One chip per date, carrying the vote mark only — no date on the chip. The
    // dates repeat identically on every row, so printing them next to each
    // person's vote reads as noise (and a bare day number next to a name reads
    // as something other than a date). The strip above names the dates, the
    // chips sit in that same order, and each chip's tooltip spells it out.
    // Filled when the person has an own vote, dashed when it's inherited from a
    // linked partner, outlined when there's no vote.
    const dayChip = (uid, m, o) => {
      const [voteVal, inherited] = dayVoteEntry(uid, o);
      const s = VOTE_STYLE[voteVal];
      const chosen = isChosenOption(o);
      const base = {
        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        minWidth: '1.45rem', padding: '0.1rem 0.25rem', borderRadius: 'var(--radius-full)',
        fontSize: '0.68rem', fontWeight: 700, lineHeight: 1.35,
        fontFamily: 'inherit', whiteSpace: 'nowrap',
        ...(chosen ? { boxShadow: '0 0 0 1.5px var(--color-success)' } : {}),
      };
      const look = !s
        ? { ...base, background: 'var(--color-bg)', color: 'var(--color-text-muted)', border: '1px solid var(--color-border)', fontWeight: 600 }
        : inherited
          ? { ...base, background: 'transparent', color: s[2], border: `1px dashed ${s[2]}` }
          : { ...base, background: s[1], color: s[2], border: '1px solid transparent' };
      const state = s ? s[3] : 'no vote';
      const mark = s ? s[0] : '–';
      const tip = `${fmtOpt(o)} — ${state}${inherited ? ' (assumed via linked person)' : ''}`;
      if (!canManageMembers) {
        return <span key={o.id} title={tip} style={look}>{mark}</span>;
      }
      // Simple on/off: tap sets Works, tap a day that's already Works to clear
      // it. Maybe / Can't still show through from the table and poll.
      const own = o.votes?.[uid]?.vote;
      const next = own === 'yes' ? 'none' : 'yes';
      return (
        <button
          key={o.id}
          type="button"
          onClick={() => setCellVote(uid, o, next, m.name)}
          title={`${m.name || 'Guest'} · ${tip}\nTap to ${next === 'yes' ? 'mark ✓ Works' : 'clear'}`}
          style={{ ...look, cursor: 'pointer' }}
        >
          {mark}
        </button>
      );
    };
    return (
      <>
        {renderHiddenDayChips()}
        {/* Day strip — the two-column cards have no column headers, so the
            per-day tallies and the Y/M + hide controls live up here. */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', marginBottom: '0.5rem' }}>
          {visibleOptions.map(o => {
            const t = tallyFor(o, rowMembers);
            const chosen = isChosenOption(o);
            const on = !!dayVoteFilter[o.id];
            return (
              <span
                key={o.id}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: '0.35rem',
                  padding: '0.2rem 0.3rem 0.2rem 0.55rem', borderRadius: 'var(--radius-full)',
                  border: `1px solid ${chosen ? 'var(--color-success)' : 'var(--color-border)'}`,
                  background: chosen ? 'var(--color-success-light)' : 'var(--color-surface)',
                  fontSize: '0.68rem',
                }}
              >
                <button
                  type="button"
                  onClick={() => setDayVoteFilter(f => ({ ...f, [o.id]: !f[o.id] }))}
                  title="Show only people who are Yes or Maybe on this day"
                  style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', border: 'none', background: 'none', padding: 0, cursor: 'pointer', fontFamily: 'inherit', fontSize: 'inherit' }}
                >
                  <span style={{ fontWeight: 800, color: on ? 'var(--color-accent)' : 'var(--color-text)' }}>
                    {on ? '✓ ' : ''}{chosen ? '★ ' : ''}{fmtOpt(o)}
                  </span>
                  <span style={{ fontWeight: 700, color: '#16A34A' }}>{t.yes}</span>
                  <span style={{ fontWeight: 700, color: '#D97706' }}>{t.maybe}</span>
                  <span style={{ fontWeight: 700, color: '#DC2626' }}>{t.no}</span>
                </button>
                <button
                  type="button"
                  onClick={() => setHiddenDays(h => ({ ...h, [o.id]: true }))}
                  title="Hide this date from the list"
                  style={{ fontSize: '0.62rem', fontWeight: 700, lineHeight: 1, padding: '0.1rem 0.3rem', borderRadius: 'var(--radius-full)', border: 'none', background: 'none', color: 'var(--color-text-muted)', cursor: 'pointer', fontFamily: 'inherit' }}
                >
                  ✕
                </button>
              </span>
            );
          })}
        </div>
        {canManageMembers && (
          <div style={{ fontSize: '0.68rem', color: 'var(--color-text-muted)', marginBottom: '0.4rem' }}>
            Tap a date to mark it ✓ Works — tap it again to clear.
          </div>
        )}
        {cells.length === 0 ? (
          <div style={{ fontSize: '0.8rem', color: 'var(--color-text-muted)', padding: '0.75rem 0' }}>
            No one matches the current filters.
          </div>
        ) : (
          // One shared box with hairline dividers rather than a card per
          // person, so the rows read at the same density as the table.
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', background: 'var(--color-surface)', overflow: 'hidden', marginBottom: '0.5rem' }}>
            {cells.map((entry, i) => {
              // Divider under every row except the last in each column, and a
              // vertical rule between the two columns.
              const lastRowStart = cells.length - (cells.length % 2 === 0 ? 2 : 1);
              const edges = {
                ...(i < lastRowStart ? { borderBottom: '1px solid var(--color-border-light)' } : {}),
                ...(i % 2 === 0 ? { borderRight: '1px solid var(--color-border-light)' } : {}),
              };
              // Padding cell that bumped a linked group onto a fresh row.
              if (!entry) return <div key={`gap${i}`} style={edges} aria-hidden="true" />;
              const [uid, m] = entry;
              const partner = partnerOf[uid];
              const target = partner ? memberByUid.get(partner) : null;
              const mutual = !!(target && m.plusOneOf === partner && target.plusOneOf === uid);
              return (
                <div
                  key={uid}
                  style={{
                    // Every row one line tall: the chips keep their width and a
                    // long name ellipsizes into whatever's left, rather than
                    // shoving the chips onto a second line and making that one
                    // row taller than its neighbours.
                    minWidth: 0, display: 'flex', alignItems: 'center', gap: '0.3rem',
                    padding: '0.28rem 0.45rem', ...edges,
                  }}
                >
                  <span
                    onClick={canManageMembers ? () => { setEditMember({ uid, ...m }); setEditMemberFields({ name: m.name || '', email: m.email || '', email2: m.email2 || '', phone: m.phone || '', rsvp: m.rsvp || 'pending', role: m.role || 'viewer', plusOneOf: m.plusOneOf || '', eventGroup: m.eventGroup || '' }); } : undefined}
                    title={`${m.name || 'Guest'}${target ? (mutual ? ` — mutually linked with ${target.name || 'Guest'}` : ` — assumed yes by way of ${target.name || 'Guest'}`) : ''}${canManageMembers ? '\nClick to edit this person’s votes' : ''}`}
                    style={{ flex: '1 1 0%', minWidth: '2.5rem', fontWeight: 600, fontSize: '0.76rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', ...(canManageMembers ? { cursor: 'pointer', textDecoration: 'underline', textDecorationStyle: 'dotted', textUnderlineOffset: '2px' } : {}) }}
                  >
                    {m.name || 'Guest'}
                    {target && <span style={{ color: 'var(--color-text-muted)', fontWeight: 500 }}> {mutual ? '⇄' : '↳'}</span>}
                  </span>
                  {/* Shrinks and wraps internally only if the chips alone
                      outgrow the column — many dates on a narrow phone. */}
                  <span style={{ flex: '0 1 auto', minWidth: 0, display: 'flex', flexWrap: 'wrap', justifyContent: 'flex-end', gap: '0.15rem' }}>
                    {visibleOptions.map(o => dayChip(uid, m, o))}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </>
    );
  };

  async function handleDragMerge(srcUid, tgtUid) {
    const srcMember = members.find(([u]) => u === srcUid)?.[1];
    const tgtMember = members.find(([u]) => u === tgtUid)?.[1];
    if (!srcMember || !tgtMember) return;
    const srcName = (srcMember.name || '').trim();
    const tgtName = (tgtMember.name || '').trim();
    if (!window.confirm(`Merge ${srcName || 'this person'} with ${tgtName || 'the other contact'}?`)) return;
    const bestName = srcName.length > tgtName.length ? srcName : tgtName;
    const updates = {};
    updates[`members.${tgtUid}.name`] = bestName;
    if (!tgtMember.phone && srcMember.phone) updates[`members.${tgtUid}.phone`] = srcMember.phone;
    if (!tgtMember.email && srcMember.email) updates[`members.${tgtUid}.email`] = srcMember.email;
    if ((!tgtMember.rsvp || tgtMember.rsvp === 'pending') && srcMember.rsvp && srcMember.rsvp !== 'pending') updates[`members.${tgtUid}.rsvp`] = srcMember.rsvp;
    for (const [mUid, mData] of members) {
      if (mData.plusOneOf === srcUid) updates[`members.${mUid}.plusOneOf`] = tgtUid;
    }
    updates[`members.${srcUid}`] = deleteField();
    // Drop the merged-away key from memberUids too, or it keeps matching
    // array-contains and the event stays on that identity's dashboard.
    updates.memberUids = arrayRemove(srcUid);
    await updateDoc(doc(db, 'events', eventId), updates);
    try {
      const dSnap = await getDocs(collection(db, 'events', eventId, 'dateOptions'));
      for (const d of dSnap.docs) {
        const votes = d.data().votes || {};
        if (votes[srcUid] && !votes[tgtUid]) {
          await updateDoc(doc(db, 'events', eventId, 'dateOptions', d.id), {
            [`votes.${tgtUid}`]: { ...votes[srcUid], name: bestName },
            [`votes.${srcUid}`]: deleteField(),
          });
        } else if (votes[srcUid]) {
          await updateDoc(doc(db, 'events', eventId, 'dateOptions', d.id), { [`votes.${srcUid}`]: deleteField() });
        }
      }
    } catch {}
  }


  // Email this round's poll to the guest list now rather than on its send
  // date — the server checks it's the organizer asking.
  async function sendPollNow() {
    const n = Object.values(event.members || {}).filter(m => m?.email).length;
    if (!window.confirm(`Email the date poll to ${n} guest${n === 1 ? '' : 's'} with an email address now?`)) return;
    setSendingPoll(true);
    try {
      const token = await user.getIdToken();
      const res = await fetch('/api/poll-series', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
        body: JSON.stringify({ eventId }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
      alert(body.failed?.length
        ? `Sent to ${body.sent} of ${body.of}. Couldn't reach: ${body.failed.map(f => f.to).join(', ')}`
        : `Poll emailed to ${body.sent} guest${body.sent === 1 ? '' : 's'}.`);
    } catch (err) {
      alert(`Couldn't send the poll: ${err.message}`);
    } finally {
      setSendingPoll(false);
    }
  }

  async function toggleStage() {
    if (stage === 'voting') {
      // Open modal with empty dates — user must manually pick
      setFinalizeDate('');
      setFinalizeEndDate('');
      setShowFinalize(true);
    } else {
      await updateEvent(eventId, { stage: 'voting' });
    }
  }

  async function confirmFinalize() {
    if (!finalizeDate) return;
    const d = new Date(finalizeDate + 'T12:00:00');
    if (isNaN(d.getTime())) {
      alert('That start date is invalid. Try again.');
      return;
    }
    // Picking a concrete date means the event is no longer "date TBD". Clear the
    // flag so the hero shows the real date and the voted-table chosen-column
    // highlight (which short-circuits on dateTBD) can actually render.
    const updates = { stage: 'finalized', date: d, dateTBD: deleteField() };
    if (finalizeEndDate && finalizeEndDate !== finalizeDate) {
      const ed = new Date(finalizeEndDate + 'T12:00:00');
      if (isNaN(ed.getTime())) {
        alert('That end date is invalid. Try again.');
        return;
      }
      updates.endDate = ed;
    } else {
      // Edit collapsed the range to a single day — drop any stale endDate
      // left over from a previously finalized range so the hero stops
      // showing the old end.
      updates.endDate = deleteField();
    }
    try {
      await updateEvent(eventId, updates);
      // If this save came from clicking ✏️ on a date option card, mirror
      // the new start/end onto that option doc too so the card itself
      // reflects the change (otherwise the card keeps rendering from the
      // unchanged option doc and the edit looks like a no-op).
      if (editingOptionId) {
        const optUpdates = {
          startDate: finalizeDate,
          endDate: (finalizeEndDate && finalizeEndDate !== finalizeDate) ? finalizeEndDate : finalizeDate,
        };
        await updateDoc(doc(db, 'events', eventId, 'dateOptions', editingOptionId), optUpdates).catch(err => {
          console.error('Option date sync failed:', err);
        });
      }
      setEditingOptionId(null);
      setShowFinalize(false);
    } catch (err) {
      console.error('Finalize save failed:', err);
      alert(`Couldn't save the date: ${err.message || err}`);
    }
  }

  async function handleDelete() {
    if (window.confirm('Delete this event? This cannot be undone.')) {
      await deleteEvent(eventId);
      navigate('/');
    }
  }

  async function handleCancel() {
    if (window.confirm('Cancel this event? It stays on your dashboard (dimmed) and you can bring it back anytime.')) {
      await cancelEvent(eventId);
      return true;
    }
    return false;
  }

  async function handleRestore() {
    await restoreEvent(eventId);
  }

  const inviteLink = `${WEB_ORIGIN}/invite/${event.shareToken}`;

  // Poll link addressed to one specific member. The `vid` pins the voter to their
  // existing member key, so identifying themselves on the poll page can't spawn a
  // duplicate person. Only ever use this on a link going to that one person —
  // group messages must keep the generic ?name=Friend link.
  const pinnedPollUrl = (uid, m) =>
    `${WEB_ORIGIN}/poll/${eventId}?name=${encodeURIComponent(m?.name || 'Friend')}&vid=${encodeURIComponent(uid)}`;

  // The food order link, addressed the same way. Its own link rather than a
  // block on the poll page: it goes out after the date is settled, when people
  // actually know what they want.
  const foodUrl = `${WEB_ORIGIN}/food/${eventId}?name=Friend`;
  const pinnedFoodUrl = (uid, m) =>
    `${WEB_ORIGIN}/food/${eventId}?name=${encodeURIComponent(m?.name || 'Friend')}&vid=${encodeURIComponent(uid)}`;

  // Swap whatever guest link is in a shared draft for this member's pinned one.
  // Covers both links a draft can carry — the poll and the food order.
  const personalizePollLink = (text, uid, m) => {
    const swap = (out, path, pinned) => {
      const escaped = `${WEB_ORIGIN}/${path}/${eventId}`.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      // The query string can't end on punctuation, so a hand-edited draft like
      // "Vote here: <link>. Thanks!" keeps its period instead of eating it.
      return out.replace(new RegExp(`${escaped}(\\?[^\\s]*[^\\s.,;:!?)\\]])?`, 'g'), pinned);
    };
    let out = swap(text, 'food', pinnedFoodUrl(uid, m));
    out = swap(out, 'poll', pinnedPollUrl(uid, m));
    return out;
  };

  const itineraryText = (() => {
    const items = (Array.isArray(event.itinerary) ? event.itinerary : [])
      .filter(it => (it.type || 'activity') !== 'travel');
    if (items.length === 0) return '';
    const sorted = [...items].sort((a, b) => {
      const ka = `${a.date || ''} ${a.time || ''}`;
      const kb = `${b.date || ''} ${b.time || ''}`;
      return ka.localeCompare(kb);
    });
    const byDate = new Map();
    const undated = [];
    for (const it of sorted) {
      if (!it.date) { undated.push(it); continue; }
      if (!byDate.has(it.date)) byDate.set(it.date, []);
      byDate.get(it.date).push(it);
    }
    const formatDateHeader = (ymd) => {
      try {
        const d = new Date(ymd + 'T12:00:00');
        return d.toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
      } catch { return ymd; }
    };
    const formatTime = (t) => {
      if (!t) return '';
      const m = /^(\d{1,2}):(\d{2})/.exec(t);
      if (!m) return t;
      let h = parseInt(m[1], 10);
      const mm = m[2];
      const ampm = h >= 12 ? 'PM' : 'AM';
      h = h % 12 || 12;
      return `${h}:${mm} ${ampm}`;
    };
    const renderItem = (it) => {
      const time = formatTime(it.time);
      const title = it.title || '(untitled)';
      let line = time ? `  • ${time} — ${title}` : `  • ${title}`;
      if (it.location) line += ` @ ${it.location}`;
      return line;
    };
    const sections = [];
    for (const [ymd, list] of byDate) {
      sections.push(formatDateHeader(ymd));
      for (const it of list) sections.push(renderItem(it));
      sections.push('');
    }
    if (undated.length) {
      sections.push('TBD');
      for (const it of undated) sections.push(renderItem(it));
    }
    return '\n\nItinerary:\n' + sections.join('\n').trimEnd();
  })();

  const itineraryLink = `${inviteLink}?tab=itinerary`;
  const icsDescription = (event.description || '')
    + itineraryText
    + '\n\nFor more details around travel, please visit this website to view the itinerary: ' + itineraryLink;

  const { calStart, calEnd, calAllDay } = (() => {
    const items = (Array.isArray(event.itinerary) ? event.itinerary : [])
      .filter(it => (it.type || 'activity') !== 'travel' && it.date && it.time);
    const toDate = (it) => {
      const t = /^\d{1,2}:\d{2}$/.test(it.time) ? `${it.time}:00` : it.time;
      const d = new Date(`${it.date}T${t}`);
      return isNaN(d) ? null : d;
    };
    const dates = items.map(toDate).filter(Boolean);
    if (dates.length === 0) {
      // No itinerary times to borrow, so an all-day event stays all-day in the
      // exports below.
      return { calStart: date, calEnd: endDate || new Date(date.getTime() + 3600000), calAllDay: !!event.allDay };
    }
    const start = new Date(Math.min(...dates.map(d => d.getTime())));
    const end = dates.length > 1
      ? new Date(Math.max(...dates.map(d => d.getTime())))
      : new Date(start.getTime() + 3600000);
    return { calStart: start, calEnd: end, calAllDay: false };
  })();

  // Calendar exports want whole local days for an all-day event: a plain
  // yyyy-mm-dd, never an ISO instant, which would land on the wrong day for
  // anyone whose local date differs from UTC's.
  const calYmd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const calLastDay = calAllDay && endDate && endDate > calStart ? endDate : calStart;

  const attendeeEmails = (() => {
    const seen = new Set();
    const out = [];
    for (const [uid, m] of members) {
      if (uid === user?.uid) continue;
      if (m?.rsvp === 'no') continue;
      const raw = (m?.email || (uid.includes('@') ? uid : '')).trim();
      if (!raw || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(raw)) continue;
      const key = raw.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(raw);
    }
    return out;
  })();
  const attendeesParam = attendeeEmails.length ? `&add=${encodeURIComponent(attendeeEmails.join(','))}` : '';

  const icsWhen = calAllDay
    ? `allDay=1&start=${calYmd(calStart)}&end=${calYmd(calLastDay)}`
    : `start=${encodeURIComponent(calStart.toISOString())}&end=${encodeURIComponent(calEnd.toISOString())}`;
  const icsUrl = `/api/calendar-invite?title=${encodeURIComponent(event.title)}&${icsWhen}${event.location ? `&location=${encodeURIComponent(event.location)}` : ''}&description=${encodeURIComponent(icsDescription)}&url=${encodeURIComponent(inviteLink)}`;

  // Google's all-day form is YYYYMMDD/YYYYMMDD with an exclusive end date.
  const googleCalDates = (() => {
    if (!calAllDay) {
      const stamp = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
      return `${stamp(calStart)}/${stamp(calEnd)}`;
    }
    const endExclusive = new Date(calLastDay.getFullYear(), calLastDay.getMonth(), calLastDay.getDate() + 1);
    return `${calYmd(calStart).replace(/-/g, '')}/${calYmd(endExclusive).replace(/-/g, '')}`;
  })();
  const googleCalUrl = `https://calendar.google.com/calendar/render?action=TEMPLATE&text=${encodeURIComponent(event.title)}&dates=${googleCalDates}${event.location ? `&location=${encodeURIComponent(event.location)}` : ''}&details=${encodeURIComponent(icsDescription)}${attendeesParam}`;

  const userCalSync = user?.uid ? event.googleCalendar?.[user.uid] : null;
  const calIsStale = !!userCalSync && (
    userCalSync.calStartMs !== calStart.getTime() ||
    userCalSync.calEndMs !== calEnd.getTime()
  );

  async function handleCalendarSync() {
    if (!user?.uid) return;
    setCalSyncing(true);
    setCalSyncMsg(null);
    try {
      if (!isGoogleCalendarConnected()) {
        await connectGoogleCalendar();
      }
      // Re-sync writes back to the calendar where the event was originally created,
      // so changing your default later doesn't strand existing events.
      const targetId = userCalSync?.calendarId || calTarget.id;
      const targetName = userCalSync?.calendarName || calTarget.name;
      const doSync = () => syncEventToGoogleCalendar({
        event,
        googleEventId: userCalSync?.googleEventId,
        calStart,
        calEnd,
        description: icsDescription,
        calendarId: targetId,
      });
      let googleEventId;
      try {
        googleEventId = await doSync();
      } catch (err) {
        if (err?.code === 'NOT_CONNECTED') {
          await connectGoogleCalendar();
          googleEventId = await doSync();
        } else {
          throw err;
        }
      }
      await updateEvent(eventId, {
        [`googleCalendar.${user.uid}`]: {
          googleEventId,
          calendarId: targetId,
          calendarName: targetName,
          calStartMs: calStart.getTime(),
          calEndMs: calEnd.getTime(),
          syncedAt: new Date().toISOString(),
        },
      });
      setCalSyncMsg({ type: 'success', message: userCalSync ? `Updated in “${targetName}”` : `Added to “${targetName}”` });
    } catch (err) {
      setCalSyncMsg({ type: 'error', message: err?.message || 'Failed to sync to Google Calendar' });
    } finally {
      setCalSyncing(false);
      setTimeout(() => setCalSyncMsg(null), 6000);
    }
  }

  async function handleCalendarRemove() {
    if (!user?.uid || !userCalSync?.googleEventId) return;
    const targetName = userCalSync.calendarName || 'your Google Calendar';
    if (!window.confirm(`Remove this event from “${targetName}”?`)) return;
    setCalSyncing(true);
    setCalSyncMsg(null);
    try {
      await removeEventFromGoogleCalendar(userCalSync.googleEventId, userCalSync.calendarId || 'primary');
      await updateEvent(eventId, { [`googleCalendar.${user.uid}`]: deleteField() });
      setCalSyncMsg({ type: 'success', message: `Removed from “${targetName}”` });
    } catch (err) {
      setCalSyncMsg({ type: 'error', message: err?.message || 'Failed to remove from Google Calendar' });
    } finally {
      setCalSyncing(false);
      setTimeout(() => setCalSyncMsg(null), 5000);
    }
  }

  async function openCalendarPicker() {
    setShowCalPicker(true);
    setCalPickerError('');
    if (calPickerList) return; // already loaded
    setCalPickerLoading(true);
    try {
      if (!isGoogleCalendarConnected()) {
        await connectGoogleCalendar();
      }
      const cals = await listGoogleCalendars();
      setCalPickerList(cals);
    } catch (err) {
      if (err?.code === 'NOT_CONNECTED') {
        try {
          await connectGoogleCalendar();
          const cals = await listGoogleCalendars();
          setCalPickerList(cals);
        } catch (err2) {
          setCalPickerError(err2?.message || 'Failed to load calendars');
        }
      } else {
        setCalPickerError(err?.message || 'Failed to load calendars');
      }
    } finally {
      setCalPickerLoading(false);
    }
  }

  function chooseCalendar(cal) {
    const id = cal.primary ? 'primary' : cal.id;
    setSyncTargetCalendar(id, cal.name);
    setCalTarget({ id, name: cal.name });
    setShowCalPicker(false);
  }

  /* Key Considerations is opt-in per event, the same way Boat Day is: the
     question it asks — what do I want out of this, and what will I do to get
     it — belongs to a wedding or a week away, not to every Tuesday dinner.

     The flag alone decides it, deliberately. Falling back to "show it wherever
     something has been written" would be the safer-looking rule, but it means
     the tab quietly reappears on any event somebody once typed a line into,
     which is the thing this is meant to stop. Nothing is lost by hiding it:
     the considerations stay on the event, and the toggle in People & Poll
     brings the tab back with all of them still there. */
  const keyConsiderationsOn = !!event.keyConsiderationsEnabled;

  // Trip itinerary, and the itinerary/travel steps and buttons: only on events
  // that plan a trip, or already hold one (lib/eventPlanning.js).
  const tripPlanning = showsTripPlanning(event);

  // Meals, Notes, Expenses, Chat: switched on per event in Edit Event.
  const optionalTabs = shownTabs(event, tabsFound);

  const tabs = [
    { key: 'details', label: 'People & Poll' },
    // The draws are on the organizer's own account: the tab is theirs, and the
    // app's admin can open it to look.
    // The draws themselves — who's in, drawing, emailing — on a tab of their
    // own so People & Poll stays about the guest list.
    ...(isOwner && secretSantaEnabled(event) && !event.cancelled ? [{ key: 'secretsanta', label: '🎅 Secret Santa' }] : []),
    ...((isOwner || isAppOwner) && secretSantaEnabled(event) ? [{ key: 'santa', label: '📜 Santa History' }] : []),
    // The app owner's own gift list. It names who they drew, so nobody else
    // gets the tab — not guests, not another organizer.
    ...(isAppOwner && secretSantaEnabled(event) ? [{ key: 'gifts', label: `🎁 ${(user?.displayName || '').trim().split(/\s+/)[0] || 'My'}${(user?.displayName || '').trim() ? '’s' : ''} Gifts` }] : []),
    // Generic gift ideas (lib/gifts.js): each person's own list on their own
    // account, offered beside the Secret Santa tab to whoever gets that one.
    ...((isOwner || isAppOwner) && secretSantaEnabled(event) ? [{ key: 'ideas', label: '💡 Gift Ideas' }] : []),
    // Wishlists are for every guest to read (lib/wishlist.js), so anyone who
    // can open the event gets this one.
    ...(secretSantaEnabled(event) && !event.cancelled ? [{ key: 'wishlists', label: '🎄 Wishlists' }] : []),
    ...(tripPlanning ? [{ key: 'itinerary', label: 'Itinerary' }] : []),
    ...(optionalTabs.day ? [{ key: 'day', label: 'Day' }] : []),
    ...(event.boatDay?.enabled ? [{ key: 'boat', label: '⛵ Boat' }] : []),
    ...(optionalTabs.meals ? [{ key: 'meals', label: '🍽 Meals' }] : []),
    ...(keyConsiderationsOn ? [{ key: 'considerations', label: 'Key Considerations' }] : []),
    ...(optionalTabs.notes ? [{ key: 'notes', label: 'Notes' }] : []),
    ...(optionalTabs.expenses ? [{ key: 'expenses', label: 'Expenses' }] : []),
    ...(optionalTabs.chat ? [{ key: 'chat', label: 'Chat' }] : []),
  ];

  return (
    <div className={`${styles.page} ${activeTab === 'itinerary' || activeTab === 'details' ? styles.pageWide : ''}`}>

      {/* Event progress bar */}
      <div style={{ display: 'flex', alignItems: 'center', gap: 0, marginBottom: '1rem', borderRadius: 'var(--radius-full)', overflow: 'hidden', border: '1px solid var(--color-border)' }}>
        {[
          { key: 'created', label: 'Created' },
          { key: 'voting', label: 'Voting' },
          { key: 'finalized', label: 'Date Finalized' },
          { key: 'itinerary', label: 'Itinerary Completed' },
          { key: 'booked', label: 'Travel Booked' },
        ].filter(step => tripPlanning || (step.key !== 'itinerary' && step.key !== 'booked')).map((step, i, arr) => {
          const isFinalized = stage === 'finalized';
          const isItineraryComplete = isFinalized && event.itineraryComplete;
          const isBooked = isFinalized && event.travelBooked;
          const isActive =
            step.key === 'created' ||
            (step.key === 'voting' && (stage === 'voting' || isFinalized)) ||
            (step.key === 'finalized' && isFinalized) ||
            (step.key === 'itinerary' && isItineraryComplete) ||
            (step.key === 'booked' && isBooked);
          const isCurrent =
            (step.key === 'voting' && stage === 'voting') ||
            (step.key === 'finalized' && isFinalized && !isItineraryComplete && !isBooked) ||
            (step.key === 'itinerary' && isItineraryComplete && !isBooked) ||
            (step.key === 'booked' && isBooked) ||
            (step.key === 'created' && stage !== 'voting' && !isFinalized);
          return (
            <div key={step.key} style={{
              flex: 1, padding: '0.45rem 0', textAlign: 'center',
              fontSize: '0.72rem', fontWeight: isCurrent ? 700 : 500,
              background: isActive ? 'var(--color-accent)' : 'var(--color-surface)',
              color: isActive ? '#fff' : 'var(--color-text-muted)',
              borderRight: i < arr.length - 1 ? '1px solid var(--color-border)' : 'none',
            }}>
              {isActive && step.key !== 'created' ? '✓ ' : ''}{step.label}
            </div>
          );
        })}
      </div>

      <div className={styles.hero}>
        <div className={styles.heroInfo}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            {titleDraft === null ? (
              <h1 className={styles.title} style={{ margin: 0 }}>
                {canManageMembers ? (
                  <button
                    type="button"
                    className={styles.titleBtn}
                    title="Rename this event"
                    onClick={() => setTitleDraft(event.title || '')}
                  >{event.title}</button>
                ) : event.title}
              </h1>
            ) : (
              /* Renaming in place, rather than opening the whole Edit Event
                 form to change one word. Enter saves, Escape puts it back. */
              <form
                style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap' }}
                onSubmit={(e) => { e.preventDefault(); saveTitle(); }}
              >
                <input
                  className={styles.titleInput}
                  value={titleDraft}
                  autoFocus
                  aria-label="Event name"
                  disabled={savingTitle}
                  onChange={(e) => setTitleDraft(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); setTitleDraft(null); } }}
                />
                <button className={styles.editBtn} type="submit" disabled={savingTitle || !titleDraft.trim()}>
                  {savingTitle ? 'Saving…' : 'Save'}
                </button>
                <button className={styles.editBtn} type="button" disabled={savingTitle} onClick={() => setTitleDraft(null)}>Cancel</button>
              </form>
            )}
            {isFromKismet(event) && (
              <a
                data-testid="from-kismet"
                href={kismetLink(event)}
                target="_blank"
                rel="noopener noreferrer"
                title={kismetNote(event)}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: '0.3rem',
                  fontSize: '0.72rem', fontWeight: 700, textDecoration: 'none',
                  color: '#0369A1', background: '#E0F2FE', border: '1px solid #7DD3FC',
                  borderRadius: 'var(--radius-full)', padding: '0.2rem 0.55rem',
                }}
              >⛵ From Kismet ↗</a>
            )}
            {event.cancelled && (
              <span style={{
                display: 'inline-flex', alignItems: 'center', gap: '0.3rem',
                fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.03em',
                color: 'var(--color-warning)', background: 'var(--color-warning-light)',
                border: '1px solid var(--color-warning)', borderRadius: 'var(--radius-full)',
                padding: '0.2rem 0.55rem',
              }}>🚫 Cancelled</span>
            )}
            <button
              type="button"
              onClick={() => togglePin(user?.uid, { id: eventId, title: event.title })}
              title={pinned ? 'Unpin from the top menu' : 'Pin this trip to the top menu'}
              aria-pressed={pinned}
              data-testid="header-pin"
              style={{
                ...headerPillStyle,
                ...(pinned ? { border: '1px solid var(--color-accent)', background: 'var(--color-accent-light)', color: 'var(--color-accent)' } : {}),
              }}
            >📌 {pinned ? 'Pinned' : 'Pin'}</button>
            {/* Not synced yet: the Sync button sits here, beside Pin. Once it is
                synced, the "On my calendar" menu further along takes over. */}
            {user?.uid && stage === 'finalized' && !event.dateTBD && !userCalSync && (
              <>
                <button
                  type="button"
                  data-testid="header-sync"
                  disabled={calSyncing}
                  onClick={handleCalendarSync}
                  title={`Not on your Google Calendar yet — click to add it to ${calTarget.name}`}
                  style={headerPillStyle}
                >📅 {calSyncing ? 'Syncing…' : <>Sync to {calTarget.name} <span style={{ fontWeight: 500, color: 'var(--color-text-muted)' }}>(off)</span></>}</button>
                <button
                  type="button"
                  onClick={openCalendarPicker}
                  title="Change which calendar events sync to"
                  aria-label="Change which calendar events sync to"
                  style={{ background: 'none', border: 'none', padding: 0, color: 'var(--color-text-muted)', cursor: 'pointer', fontFamily: 'inherit', fontSize: '0.72rem' }}
                >change</button>
                {calSyncMsg && (
                  <span style={{ fontSize: '0.78rem', color: calSyncMsg.type === 'success' ? 'var(--color-success)' : 'var(--color-danger, #b91c1c)' }}>
                    {calSyncMsg.message}
                  </span>
                )}
              </>
            )}
            {/* Opens the reminders popup, and says at a glance whether any
                automatic reminder is on for the stage the event is in. */}
            {isOwner && !event.cancelled && (() => {
              const on = remindersOn(event, stage);
              return (
                <button
                  type="button"
                  data-testid="header-reminders"
                  title={on ? 'Email reminders are on — change them' : 'Email reminders are off — set them up'}
                  onClick={() => setShowReminders(true)}
                  style={{
                    ...headerPillStyle,
                    ...(on ? { border: '1px solid var(--color-accent)', background: 'var(--color-accent-light)', color: 'var(--color-accent)' } : {}),
                  }}
                >📧 Email reminders <span style={{ fontWeight: on ? 700 : 500, color: on ? 'var(--color-success)' : 'var(--color-text-muted)' }}>({on ? 'on' : 'off'})</span></button>
              );
            })()}
            {/* The repeat options live in the edit form; this opens it at them.
                Once the event repeats, the badge below says so and Edit
                is where it's changed. */}
            {isOwner && !event.cancelled && !isRecurring(event) && !normalizePollSeries(event.pollSeries) && (
              <button
                type="button"
                data-testid="make-recurring"
                onClick={() => setEditing('repeat')}
                title="Set this event to repeat"
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: '0.25rem',
                  border: '1px solid var(--color-border)', background: 'var(--color-surface)',
                  color: 'var(--color-text-secondary)',
                  borderRadius: 'var(--radius-full)', padding: '0.25rem 0.6rem',
                  fontSize: '0.78rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit',
                }}
              >🔁 Make recurring</button>
            )}
            {user?.uid && stage === 'finalized' && !event.dateTBD && userCalSync && (
              <div style={{ position: 'relative', display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
                <span style={{
                  display: 'inline-flex', alignItems: 'center', gap: '0.3rem',
                  fontSize: '0.82rem', fontWeight: 600,
                  color: calIsStale ? 'var(--color-warning)' : 'var(--color-success)',
                }}>
                  {calSyncing ? 'Syncing…' : calIsStale ? '↻ Calendar update available' : `📅 Synced to ${userCalSync.calendarName || 'Google Calendar'} (on)`}
                </span>
                <button
                  type="button"
                  aria-label="Calendar sync settings"
                  aria-expanded={calMenuOpen}
                  onClick={() => setCalMenuOpen(o => !o)}
                  style={{
                    background: 'none', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-full)',
                    width: '1.8rem', height: '1.8rem', cursor: 'pointer', fontSize: '0.85rem', lineHeight: 1,
                    color: 'var(--color-text-secondary)', flexShrink: 0,
                  }}
                >⚙️</button>
                {calMenuOpen && (
                  <>
                    <div style={{ position: 'fixed', inset: 0, zIndex: 90 }} onClick={() => setCalMenuOpen(false)} />
                    <div style={{
                      position: 'absolute', top: 'calc(100% + 0.4rem)', left: 0, zIndex: 91,
                      minWidth: '240px', background: 'var(--color-surface)', border: '1px solid var(--color-border)',
                      borderRadius: 'var(--radius-lg)', boxShadow: 'var(--shadow-lg)', padding: '0.4rem',
                      display: 'flex', flexDirection: 'column', gap: '0.15rem',
                    }}>
                      <button type="button" disabled={calSyncing} onClick={() => { setCalMenuOpen(false); handleCalendarSync(); }} style={calMenuItemStyle}>
                        {calIsStale ? '↻ Update in Google Calendar (date changed)' : '↻ Re-sync'}
                      </button>
                      <button type="button" disabled={calSyncing} onClick={() => { setCalMenuOpen(false); handleCalendarRemove(); }} style={calMenuItemStyle}>
                        🗑 Remove from Google Calendar
                      </button>
                      <div style={{ borderTop: '1px solid var(--color-border)', margin: '0.25rem 0' }} />
                      <div style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', padding: '0.25rem 0.55rem' }}>
                        Synced to <strong>{userCalSync.calendarName || 'Primary calendar'}</strong>
                        {calAutoSync && <> · <span style={{ color: 'var(--color-success)' }}>Auto-sync on</span></>}
                      </div>
                      <button type="button" onClick={() => { setCalMenuOpen(false); openCalendarPicker(); }} style={calMenuItemStyle}>
                        📆 Change calendar
                      </button>
                    </div>
                  </>
                )}
                {calSyncMsg && (
                  <span style={{ fontSize: '0.82rem', color: calSyncMsg.type === 'success' ? 'var(--color-success)' : 'var(--color-danger, #b91c1c)' }}>
                    {calSyncMsg.message}
                  </span>
                )}
              </div>
            )}
            {user?.email === 'baldaufdan@gmail.com' && (
              <>
                {/* One door to everyone: text or email the guests — the poll or
                    the calendar invite, to all or a slice of them — or hand the
                    invite link to someone who isn't on the list yet. */}
                <button className={styles.shareBtn} data-testid="reach-out" onClick={() => setShowReachOut(true)}>
                  📣 Reach Out
                </button>
              </>
            )}
            {/* Top right of the header: everything about the event itself —
                date, repeat, Secret Santa — is behind this. */}
            {isOwner && (
              <button
                type="button"
                data-testid="header-edit"
                onClick={() => setEditing(true)}
                title="Edit this event"
                style={{ ...headerPillStyle, marginLeft: 'auto', color: 'var(--color-text)' }}
              >✎ Edit</button>
            )}
          </div>
          {isRecurring(event) && !event.dateTBD && (
            <p style={{
              margin: '0.15rem 0 0', display: 'inline-flex', alignItems: 'center', gap: '0.3rem',
              fontSize: '0.78rem', fontWeight: 600, color: 'var(--color-accent)',
              background: 'var(--color-accent-light)', border: '1px solid var(--color-accent)',
              borderRadius: 'var(--radius-full)', padding: '0.15rem 0.55rem',
            }}>
              {/* How it repeats, not when it is — the date line below is the
                  one place the header says the date. */}
              🔁 {repeatBadgeLabel(event.recurrence)}
            </p>
          )}
          {isOwner && isRecurring(event) && !event.dateTBD && normalizeGuestListReview(event.guestListReview) && (
            <p data-testid="guest-list-status" style={{ margin: '0.3rem 0 0', fontSize: '0.78rem', color: 'var(--color-text-secondary)' }}>
              {guestListReviewYear(event)
                ? `📋 The ${guestListReviewYear(event)} guest list is waiting for you to confirm it (under Details).`
                : `✓ Guest list confirmed for ${event.occurrenceYear}. You’ll be asked again each year.`}
            </p>
          )}
          {normalizePollSeries(event.pollSeries) && (() => {
            // A round of a poll-based repeat: which round, how often, and the
            // way to the rounds either side of it.
            const series = normalizePollSeries(event.pollSeries);
            const roundLink = (id, label) => (
              <button
                type="button"
                onClick={() => navigate(`/event/${id}`)}
                style={{ border: 0, background: 'none', padding: 0, font: 'inherit', color: 'inherit', textDecoration: 'underline', cursor: 'pointer' }}
              >{label}</button>
            );
            return (
              <p
                data-testid="poll-series"
                style={{
                  margin: '0.15rem 0 0', display: 'inline-flex', alignItems: 'center', flexWrap: 'wrap', gap: '0.35rem',
                  fontSize: '0.78rem', fontWeight: 600, color: 'var(--color-accent)',
                  background: 'var(--color-accent-light)', border: '1px solid var(--color-accent)',
                  borderRadius: 'var(--radius-full)', padding: '0.15rem 0.6rem',
                }}
              >
                🔁 {cadenceLabel(series.everyMonths)} · round {series.round}
                {event.previousRoundId && <>· {roundLink(event.previousRoundId, '← last round')}</>}
                {event.nextRoundId
                  ? <>· {roundLink(event.nextRoundId, 'next round →')}</>
                  : nextSendDate(event)
                    ? <span style={{ fontWeight: 500 }}>· next round’s poll goes out {sendDateLabel(nextSendDate(event), todayYmdLocal())}</span>
                    : <span style={{ fontWeight: 500 }}>· next round opens for voting once this date has passed</span>}
              </p>
            );
          })()}
          {normalizePollSeries(event.pollSeries) && event.pollSendDate && (
            // This round's poll email: when it goes, or how it went.
            <p data-testid="poll-send" style={{ margin: '0.3rem 0 0', fontSize: '0.8rem', color: 'var(--color-text-secondary)', display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
              {event.pollSentAt ? (
                <span>
                  📨 Poll emailed {sendDateLabel(String(event.pollSentAt).slice(0, 10), todayYmdLocal())}
                  {event.pollSendResults && ` to ${event.pollSendResults.sent} of ${event.pollSendResults.of} guest${event.pollSendResults.of === 1 ? '' : 's'}`}
                  {event.pollSendResults?.failed > 0 && <span style={{ color: 'var(--color-danger)' }}> · {event.pollSendResults.failed} couldn’t be sent</span>}
                </span>
              ) : (
                <>
                  <span>
                    📨 Poll emails go out {sendDateLabel(event.pollSendDate, todayYmdLocal())}{event.pollSendDate <= todayYmdLocal() ? ' (next morning run)' : ''} to everyone on the guest list with an email
                    {event.pollWindow && <> — suggesting dates {windowLabel(event.pollWindow)}</>}
                    {isOwner && (event.pollPreviewSentAt
                      ? (event.pollPreviewResult?.ok === false
                          ? <span style={{ color: 'var(--color-danger)' }}> · your heads-up couldn’t be sent ({event.pollPreviewResult.error})</span>
                          : <> · heads-up emailed to you {sendDateLabel(String(event.pollPreviewSentAt).slice(0, 10), todayYmdLocal())}</>)
                      : <> · you’ll get a heads-up {previewDate(event.pollSendDate) <= todayYmdLocal() ? 'at the next morning run' : sendDateLabel(previewDate(event.pollSendDate), todayYmdLocal())}</>)}
                  </span>
                  {isOwner && (
                    <button
                      type="button"
                      className={styles.editBtn}
                      disabled={sendingPoll}
                      onClick={sendPollNow}
                      style={{ padding: '0.2rem 0.6rem', fontSize: '0.76rem' }}
                    >{sendingPoll ? 'Sending…' : 'Send poll now'}</button>
                  )}
                </>
              )}
            </p>
          )}
          <p className={styles.datetime}>
            {event.dateTBD
              ? (event.targetMonth?.year && event.targetMonth?.month
                  ? `Date TBD — poll for ${monthLabel(event.targetMonth)}`
                  : 'Date TBD')
              : (endDate && format(endDate, 'yyyy-MM-dd') !== format(date, 'yyyy-MM-dd'))
                ? (format(date, 'yyyy') === format(endDate, 'yyyy')
                    ? `${format(date, 'MMM d')} – ${format(endDate, 'MMM d, yyyy')}`
                    : `${format(date, 'MMM d, yyyy')} – ${format(endDate, 'MMM d, yyyy')}`)
                : format(date, 'EEEE, MMMM d, yyyy')}
            {/* The time rides on the end of the date line for a single day, and
                after the range for a trip — in both cases the start time, which
                is the clock everything else prints. */}
            {!event.dateTBD && !isAllDay(event) && !editingTime && (
              <span> · {format(date, 'h:mm a')}</span>
            )}
            {!event.dateTBD && canEditTime && !editingTime && (
              <button
                type="button"
                className={styles.timeEditBtn}
                onClick={openTimeEditor}
                title={isAllDay(event) ? 'Set a start time' : 'Change the start time'}
              >
                {isAllDay(event) ? '+ Add a time' : 'Change'}
              </button>
            )}
            {!event.dateTBD && canEditTime && editingTime && (
              <span className={styles.timeEditRow}>
                <input
                  type="time"
                  className={styles.timeEditInput}
                  value={timeDraft ?? ''}
                  autoFocus
                  aria-label="Start time"
                  onChange={(e) => setTimeDraft(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') saveTime(timeDraft);
                    if (e.key === 'Escape') setEditingTime(false);
                  }}
                />
                <button type="button" className={styles.timeEditSave} onClick={() => saveTime(timeDraft)}>Save</button>
                {!isAllDay(event) && (
                  <button
                    type="button"
                    className={styles.timeEditClear}
                    title="No set time — show the day only"
                    onClick={() => saveTime('')}
                  >All day</button>
                )}
                <button type="button" className={styles.timeEditClear} onClick={() => setEditingTime(false)}>Cancel</button>
              </span>
            )}
            {activeTab === 'itinerary' && tripSummary?.days && (
              <span style={{ color: 'var(--color-text-muted)' }}> · {tripSummary.days} day{tripSummary.days === 1 ? '' : 's'}</span>
            )}
            {activeTab === 'itinerary' && tripSummary?.travelLabel && (
              <span style={{ color: 'var(--color-text-muted)' }}> · 🚗 {tripSummary.travelLabel}</span>
            )}
          </p>
          {event.planning && (event.planning.itinerary || event.planning.travel || event.planning.lodging) && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', marginTop: '0.5rem', alignItems: 'center' }}>
              <span style={{ fontSize: '0.75rem', fontWeight: 600, color: 'var(--color-text-muted)' }}>To plan:</span>
              {[
                { key: 'itinerary', label: 'Itinerary', icon: '🗓️', done: !!event.itineraryComplete },
                { key: 'travel', label: 'Travel', icon: '✈️', done: !!event.travelBooked },
                { key: 'lodging', label: 'Lodging', icon: '🏨', done: !!event.travelBooked },
              ].filter(o => event.planning[o.key]).map(o => (
                <span
                  key={o.key}
                  title={o.done ? `${o.label} — done` : `${o.label} — still to plan`}
                  style={{
                    display: 'inline-flex', alignItems: 'center', gap: '0.3rem',
                    fontSize: '0.75rem', fontWeight: 600, padding: '0.2rem 0.55rem',
                    borderRadius: 'var(--radius-full)',
                    background: o.done ? 'var(--color-success-light)' : 'var(--color-surface-alt)',
                    color: o.done ? 'var(--color-success)' : 'var(--color-text-secondary)',
                    border: `1px solid ${o.done ? 'var(--color-success)' : 'var(--color-border)'}`,
                    textDecoration: o.done ? 'line-through' : 'none',
                  }}
                >
                  <span aria-hidden="true">{o.done ? '✓' : o.icon}</span> {o.label}
                </span>
              ))}
            </div>
          )}
        </div>
      </div>

      {showReminders && (
        <RemindersPopup
          event={event}
          eventId={eventId}
          stage={stage}
          dateOptions={allDateOptions}
          updateEvent={updateEvent}
          onClose={() => setShowReminders(false)}
        />
      )}

      {showCalPicker && (
        <div
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.4)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 200, padding: '1rem' }}
          onClick={() => setShowCalPicker(false)}
        >
          <div
            style={{ background: 'var(--color-surface)', borderRadius: 'var(--radius-lg)', padding: '1.25rem', maxWidth: '420px', width: '100%', boxShadow: 'var(--shadow-lg)' }}
            onClick={e => e.stopPropagation()}
          >
            <h2 style={{ fontSize: '1.05rem', fontWeight: 700, margin: '0 0 0.25rem' }}>Choose Calendar</h2>
            <p style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)', margin: '0 0 0.85rem' }}>
              Future syncs of finalized Rally events will be added to this calendar. Existing synced events stay where they were created.
            </p>
            {calPickerLoading && <p style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)', textAlign: 'center', padding: '1rem 0' }}>Loading calendars…</p>}
            {calPickerError && <p style={{ fontSize: '0.85rem', color: 'var(--color-danger, #b91c1c)' }}>{calPickerError}</p>}
            {!calPickerLoading && calPickerList && calPickerList.length === 0 && (
              <p style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>No writable calendars found.</p>
            )}
            {!calPickerLoading && calPickerList && calPickerList.length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', maxHeight: '320px', overflowY: 'auto' }}>
                {calPickerList.map(cal => {
                  const targetIdForCal = cal.primary ? 'primary' : cal.id;
                  const isSelected = calTarget.id === targetIdForCal;
                  return (
                    <button
                      key={cal.id}
                      type="button"
                      onClick={() => chooseCalendar(cal)}
                      style={{
                        display: 'flex', alignItems: 'center', gap: '0.6rem', padding: '0.6rem 0.75rem',
                        border: isSelected ? '2px solid var(--color-accent)' : '1px solid var(--color-border)',
                        borderRadius: '8px', background: isSelected ? 'var(--color-accent-light)' : 'var(--color-surface)',
                        cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left', width: '100%', boxSizing: 'border-box',
                      }}
                    >
                      <span style={{ width: '12px', height: '12px', borderRadius: '50%', background: cal.color, flexShrink: 0 }} />
                      <span style={{ fontSize: '0.9rem', fontWeight: 500, color: 'var(--color-text)', flex: 1 }}>{cal.name}</span>
                      {cal.primary && <span style={{ fontSize: '0.65rem', color: 'var(--color-text-muted)' }}>Primary</span>}
                    </button>
                  );
                })}
              </div>
            )}
            <label style={{ display: 'flex', alignItems: 'flex-start', gap: '0.55rem', marginTop: '1rem', padding: '0.65rem 0.75rem', border: '1px solid var(--color-border)', borderRadius: '8px', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={calAutoSync}
                onChange={(e) => {
                  setCalAutoSync(e.target.checked);
                  setAutoSyncEnabled(e.target.checked);
                }}
                style={{ accentColor: 'var(--color-accent)', width: '16px', height: '16px', marginTop: '2px' }}
              />
              <span style={{ flex: 1 }}>
                <span style={{ fontSize: '0.88rem', fontWeight: 600, color: 'var(--color-text)' }}>Auto-sync finalized events</span>
                <br />
                <span style={{ fontSize: '0.76rem', color: 'var(--color-text-muted)' }}>
                  Automatically add every finalized Rally event to <strong>{calTarget.name}</strong> while you have Rally open. You won't need to click Sync per event.
                </span>
              </span>
            </label>
            <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.85rem' }}>
              <button
                type="button"
                onClick={() => setShowCalPicker(false)}
                style={{ flex: 1, padding: '0.55rem', border: '1px solid var(--color-border)', borderRadius: '8px', background: 'var(--color-surface)', color: 'var(--color-text)', fontSize: '0.88rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      {savedDraft && !showTextAll && (
        <div id="saved-text-draft" style={{
          display: 'flex',
          alignItems: 'center',
          gap: '0.5rem',
          flexWrap: 'wrap',
          border: '1px solid var(--color-accent)',
          borderRadius: 'var(--radius-md)',
          padding: '0.6rem 0.75rem',
          marginBottom: '0.75rem',
          background: 'var(--color-surface-alt)',
        }}>
          <span style={{ flex: '1 1 14rem', minWidth: 0, fontSize: '0.82rem', color: 'var(--color-text)' }}>
            <strong>📱 Text draft ready to send</strong>
            <span style={{ color: 'var(--color-text-muted)' }}>
              {savedDraft.savedAt ? ` · saved ${format(new Date(savedDraft.savedAt), 'MMM d, h:mm a')}` : ''}
              {savedDraft.picked ? ` · ${savedDraft.picked.size} picked` : ''}
            </span>
            <span style={{ display: 'block', fontSize: '0.76rem', color: 'var(--color-text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
              “{savedDraft.message.replace(/\s+/g, ' ').trim()}”
            </span>
          </span>
          <button className={styles.shareBtn} onClick={openSavedDraft}>Open draft</button>
          <button
            type="button"
            onClick={discardSavedDraft}
            style={{ background: 'none', border: 'none', color: 'var(--color-text-muted)', fontSize: '0.78rem', cursor: 'pointer', fontFamily: 'inherit', padding: '0.2rem 0.3rem' }}
          >
            Discard
          </button>
        </div>
      )}

      {showTextAll && (() => {
        const inAudience = (uid, m) => {
          if (textAllAudience === 'missing') return !voteStats[uid]?.total && !m.skipVote;
          if (textAllAudience === 'going') return isGoingYes(uid, m);
          if (textAllAudience === 'yesmaybe') return isGoingYesMaybe(uid, m);
          // Meals go only to the people who are actually eating — a yes or a
          // maybe. 'noorder' narrows that to whoever still owes an answer,
          // which excludes a +1 riding on their host's order.
          const eating = () => isYesMaybe(uid, m, event.members || {}, voteStats);
          if (textAllAudience === 'eating') return eating();
          if (textAllAudience === 'noorder') return eating() && !foodEntry(uid, m)[0];
          return true;
        };
        // Everyone textable, for the checklist; the recipients, for the send.
        const textable = members.filter(([uid, m]) => uid !== user?.uid && m.phone);
        const recipients = recipientsFor(textable, { picked: textAllPicked, inAudience });
        const phones = recipients.map(([, m]) => m.phone);
        if (textable.length === 0) return null;
        const sendText = () => {
          const isIOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
          const smsUrl = smsLink(phones, textAllMessage, { ios: isIOS });
          if (!smsUrl) return;
          const updates = {};
          recipients.forEach(([uid]) => {
            updates[`members.${uid}.texted`] = new Date().toISOString();
          });
          if (Object.keys(updates).length > 0) updateEvent(eventId, updates);
          // Sent — a draft parked for the phone has done its job.
          if (savedDraft) discardSavedDraft();
          window.location.href = smsUrl;
          setShowTextAll(false);
          setTextAllMessage('');
        };
        // SMS link to a single recipient with the current draft — lets the user
        // text people individually instead of as one group message. Because it
        // goes to exactly one person, the poll link is swapped for their pinned
        // one so voting can't create a duplicate of them. The group send above
        // keeps the generic link — one message, many recipients.
        const smsHref = (phone, uid, m) => smsLink(
          phone,
          personalizePollLink(textAllMessage, uid, m),
          { ios: /iPad|iPhone|iPod/.test(navigator.userAgent) },
        );
        return (
          <div id="text-all-draft" style={{
            border: '1px solid var(--color-border)',
            borderRadius: 'var(--radius-md)',
            padding: '0.75rem',
            marginBottom: '0.75rem',
            background: 'var(--color-surface-alt)',
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.4rem' }}>
              <span style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--color-text-muted)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                Edit text draft — {textAllPicked ? 'picked' : textAllAudience === 'missing' ? 'non-responders' : textAllAudience === 'going' ? 'the yeses' : textAllAudience === 'yesmaybe' ? 'the yeses & maybes' :textAllAudience === 'noorder' ? 'yet to order' : textAllAudience === 'eating' ? 'everyone eating' : 'sending to'} {recipients.length}
                {textAllPicked && ` of ${textable.length}`}
              </span>
              <button
                onClick={() => { if (!textAllSending) { setShowTextAll(false); setTextAllMessage(''); } }}
                disabled={textAllSending}
                style={{ background: 'none', border: 'none', color: 'var(--color-text-muted)', fontSize: '1.1rem', cursor: 'pointer', padding: 0, lineHeight: 1 }}
                title="Close draft"
              >
                ×
              </button>
            </div>
            {/* Twenty-seven chips in a row is a wall, and the only thing you
                want to know while working down it is who is left. So: split by
                whether they have been texted since this draft was opened, count
                the progress, and fold the finished ones away. A member's
                `texted` is a running timestamp, which is why the comparison is
                against the draft rather than against it being set at all. */}
            {/* Pick exactly who this goes to. Ticking starts from whoever the
                audience had, so the usual job — "everyone except those three"
                — is three taps rather than twenty. */}
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap', marginBottom: '0.45rem' }}>
              <button
                type="button"
                onClick={() => setTextAllPicked(textAllPicked ? null : new Set(recipients.map(([uid]) => uid)))}
                style={{ fontSize: '0.7rem', fontWeight: 600, padding: '0.2rem 0.6rem', borderRadius: 'var(--radius-full)', border: '1px solid var(--color-border)', background: textAllPicked ? 'var(--color-accent)' : 'var(--color-surface)', color: textAllPicked ? '#fff' : 'var(--color-text-secondary)', cursor: 'pointer', fontFamily: 'inherit' }}
              >
                {textAllPicked ? '✓ Choosing people' : 'Choose people'}
              </button>
              {textAllPicked && (
                <>
                  <button
                    type="button"
                    onClick={() => setTextAllPicked(new Set(textable.map(([uid]) => uid)))}
                    style={{ fontSize: '0.7rem', padding: '0.2rem 0.55rem', borderRadius: 'var(--radius-full)', border: '1px solid var(--color-border)', background: 'var(--color-surface)', color: 'var(--color-text-secondary)', cursor: 'pointer', fontFamily: 'inherit' }}
                  >All {textable.length}</button>
                  <button
                    type="button"
                    onClick={() => setTextAllPicked(new Set())}
                    style={{ fontSize: '0.7rem', padding: '0.2rem 0.55rem', borderRadius: 'var(--radius-full)', border: '1px solid var(--color-border)', background: 'var(--color-surface)', color: 'var(--color-text-secondary)', cursor: 'pointer', fontFamily: 'inherit' }}
                  >None</button>
                  <span style={{ fontSize: '0.7rem', color: 'var(--color-text-muted)' }}>
                    Tick who this goes to.
                  </span>
                </>
              )}
            </div>
            {textAllPicked && (
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.25rem 0.75rem', marginBottom: '0.55rem', maxHeight: '11rem', overflowY: 'auto' }}>
                {textable.map(([uid, m]) => (
                  <label
                    key={uid}
                    style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.78rem', color: 'var(--color-text)', cursor: 'pointer', minWidth: '9rem' }}
                  >
                    <input
                      type="checkbox"
                      checked={textAllPicked.has(uid)}
                      onChange={() => setTextAllPicked((cur) => togglePicked(cur, uid))}
                      style={{ width: '16px', height: '16px', accentColor: 'var(--color-accent)' }}
                    />
                    {m.name || 'Unnamed'}
                  </label>
                ))}
                {textable.length === 0 && (
                  <span style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>Nobody here has a phone number yet.</span>
                )}
              </div>
            )}
            {(() => {
              const { done } = textProgress(recipients, textAllOpenedAt);
              const doneKeys = new Set(done.map(([uid]) => uid));
              const q = textAllQuery.trim().toLowerCase();
              const todo = recipients
                .filter(([uid]) => !doneKeys.has(uid))
                .filter(([, m]) => !q || (m.name || '').toLowerCase().includes(q));
              const hiddenBySearch = recipients.length - done.length - todo.length;
              const chip = (uid, m, sent) => (
                <a
                  key={uid}
                  href={smsHref(m.phone, uid, m)}
                  onClick={() => { if (textAllMessage.trim()) updateEvent(eventId, { [`members.${uid}.texted`]: new Date().toISOString() }); }}
                  title={sent
                    ? `Texted ${m.name || 'this person'} already — tap to text again`
                    : `Text ${m.name || 'this person'} individually`}
                  style={{
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '0.2rem',
                    fontSize: '0.7rem',
                    padding: '0.15rem 0.5rem',
                    background: sent ? '#DCFCE7' : 'var(--color-surface)',
                    border: `1px solid ${sent ? '#86EFAC' : 'var(--color-border)'}`,
                    borderRadius: 'var(--radius-full)',
                    color: sent ? '#166534' : 'var(--color-text-secondary)',
                    textDecoration: 'none',
                    cursor: 'pointer',
                  }}
                >
                  {sent ? '✓' : '💬'} {m.name || 'Unnamed'}
                </a>
              );
              return (
                <>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', marginBottom: '0.35rem' }}>
                    <span style={{ fontSize: '0.7rem', color: 'var(--color-text-muted)' }}>
                      {done.length > 0
                        ? `${done.length} of ${recipients.length} texted · tap a name for the next one`
                        : '💡 Tap a name to text just that person, or “Open in Messages” below for all of them at once.'}
                    </span>
                    {recipients.length > 8 && (
                      <input
                        type="search"
                        value={textAllQuery}
                        onChange={(e) => setTextAllQuery(e.target.value)}
                        placeholder={`Find someone (${recipients.length})`}
                        aria-label="Find a recipient"
                        style={{ marginLeft: 'auto', flex: '0 1 12rem', padding: '0.2rem 0.5rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-full)', background: 'var(--color-surface)', color: 'var(--color-text)', fontFamily: 'inherit', fontSize: '0.72rem' }}
                      />
                    )}
                  </div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem', marginBottom: '0.5rem' }}>
                    {todo.map(([uid, m]) => chip(uid, m, false))}
                    {todo.length === 0 && (
                      <span style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>
                        {q ? `Nobody matching “${textAllQuery.trim()}” left to text.` : 'Everyone here has been texted.'}
                      </span>
                    )}
                    {hiddenBySearch > 0 && (
                      <span style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', alignSelf: 'center' }}>
                        +{hiddenBySearch} hidden by the search
                      </span>
                    )}
                  </div>
                  {done.length > 0 && (
                    <details style={{ marginBottom: '0.5rem' }}>
                      <summary style={{ fontSize: '0.7rem', color: 'var(--color-text-muted)', cursor: 'pointer' }}>
                        {done.length} already texted
                      </summary>
                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem', marginTop: '0.35rem' }}>
                        {done.map(([uid, m]) => chip(uid, m, true))}
                      </div>
                    </details>
                  )}
                </>
              );
            })()}
            <textarea
              value={textAllMessage}
              onChange={e => setTextAllMessage(e.target.value)}
              rows={4}
              disabled={textAllSending}
              placeholder="Write a message to send to the group..."
              style={{
                width: '100%',
                padding: '0.55rem 0.7rem',
                border: '1px solid var(--color-border)',
                borderRadius: 'var(--radius-md)',
                fontSize: '0.88rem',
                fontFamily: 'inherit',
                resize: 'vertical',
                outline: 'none',
                boxSizing: 'border-box',
                background: 'var(--color-surface)',
                color: 'var(--color-text)',
              }}
            />
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.4rem' }}>
              <span style={{ fontSize: '0.7rem', color: 'var(--color-text-muted)' }}>
                {textAllMessage.length} character{textAllMessage.length !== 1 ? 's' : ''}
              </span>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.4rem', marginLeft: 'auto' }}>
              {(() => {
                // Saved means what is on screen is what the phone will get —
                // the same words, to the same people.
                const sameText = savedDraft && savedDraft.message === textAllMessage
                  && savedDraft.audience === textAllAudience;
                const samePeople = savedDraft && (savedDraft.picked && textAllPicked
                  ? savedDraft.picked.size === textAllPicked.size && [...textAllPicked].every(uid => savedDraft.picked.has(uid))
                  : !savedDraft.picked && !textAllPicked);
                const isSaved = sameText && samePeople;
                return (
                  <button
                    type="button"
                    disabled={!textAllMessage.trim() || textAllSending || draftSaving}
                    onClick={() => {
                      setDraftSaving(true);
                      setDraftSaveError('');
                      saveDraftForPhone()
                        .catch(() => setDraftSaveError('Couldn’t save — try again'))
                        .finally(() => setDraftSaving(false));
                    }}
                    title="Keep this draft on your account so you can open it on your phone and send it from Messages"
                    style={{
                      padding: '0.4rem 0.75rem',
                      border: '1px solid var(--color-border)',
                      borderRadius: 'var(--radius-md)',
                      background: isSaved ? '#DCFCE7' : 'var(--color-surface)',
                      color: isSaved ? '#166534' : 'var(--color-text-secondary)',
                      fontSize: '0.82rem',
                      fontWeight: 600,
                      fontFamily: 'inherit',
                      cursor: !textAllMessage.trim() ? 'not-allowed' : 'pointer',
                      opacity: !textAllMessage.trim() ? 0.5 : 1,
                    }}
                  >
                    {draftSaveError || (draftSaving ? 'Saving…' : isSaved ? '✓ Saved for phone' : savedDraft ? '📱 Update phone draft' : '📱 Save for phone')}
                  </button>
                );
              })()}
              <button
                disabled={!textAllMessage.trim() || textAllSending || phones.length === 0}
                onClick={sendText}
                style={{
                  padding: '0.4rem 0.9rem',
                  border: 'none',
                  borderRadius: 'var(--radius-md)',
                  background: 'var(--color-accent)',
                  color: '#fff',
                  fontSize: '0.82rem',
                  fontWeight: 600,
                  fontFamily: 'inherit',
                  cursor: !textAllMessage.trim() || phones.length === 0 ? 'not-allowed' : 'pointer',
                  opacity: !textAllMessage.trim() || phones.length === 0 ? 0.5 : 1,
                }}
              >
                {phones.length === 0 ? '📤 Nobody ticked' : `📤 Open in Messages (${phones.length})`}
              </button>
              </span>
            </div>
          </div>
        );
      })()}

      {result && <div style={{ padding: '0.4rem 0.75rem', borderRadius: 'var(--radius-md)', fontSize: '0.82rem', fontWeight: 500, marginBottom: '0.5rem', background: 'var(--color-success-light)', color: 'var(--color-success)' }}>{result.message}</div>}

      {/* The Guys Night steakhouse list from Prep Day, on the steak-night
          event its owner organizes (the server checks both again). Above the
          tabs: a finalized event opens on Itinerary, and the list is the
          point of this event. */}
      {(() => {
        const organizer = Object.values(event.members || {}).find(m => m?.role === 'owner');
        if (!isOwnerEmail(organizer?.email)) return null;
        if (steakhouseListOn(event)) {
          return (
            <SteakhouseList
              key={eventId}
              eventId={eventId}
              event={event}
              user={user}
              isOrganizer={isOwner}
              onHide={() => updateEvent(eventId, { steakhouseList: false })}
            />
          );
        }
        return isOwner && event.steakhouseList === false && /\bsteak/i.test(event.title || '') ? (
          <button type="button" className={styles.editBtn} style={{ marginBottom: '1rem', fontSize: '0.78rem' }} onClick={() => updateEvent(eventId, { steakhouseList: true })}>
            🥩 Show the steakhouse list
          </button>
        ) : null;
      })()}

      <div className={styles.tabs}>
        {tabs.map(t => (
          <button key={t.key} className={activeTab === t.key ? styles.tabActive : styles.tab} onClick={() => setActiveTab(t.key)}>{t.label}</button>
        ))}
      </div>

      {activeTab === 'details' && (
        <div className={styles.content}>
          {event.description && (
            <div className={styles.descSection}>
              <h3 className={styles.sectionTitle}>About</h3>
              <p className={styles.description}>{event.description}</p>
            </div>
          )}

          {isOwner && guestListReviewYear(event) && (
            <GuestListReview event={event} eventId={eventId} year={guestListReviewYear(event)} />
          )}

          {isOwner && !secretSantaEnabled(event) && !event.cancelled && looksLikeGiftExchange(event.title) && (
            <div data-testid="secret-santa-offer" style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '1.25rem', padding: '0.7rem 1rem', background: '#FEF2F2', border: '1px solid #FECACA', borderRadius: 'var(--radius-md)' }}>
              <span style={{ flex: '1 1 240px', fontSize: '0.86rem', color: '#991B1B' }}>
                🎅 <strong>Secret Santa</strong> — draw names for this event, review them, and email everyone their person.
              </span>
              <button
                type="button"
                onClick={() => updateEvent(eventId, { secretSanta: { enabled: true } })}
                style={{ padding: '0.45rem 0.9rem', border: 'none', borderRadius: 'var(--radius-md)', background: '#B91C1C', color: '#fff', fontFamily: 'inherit', fontSize: '0.84rem', fontWeight: 600, cursor: 'pointer' }}
              >
                Set up Secret Santa
              </button>
            </div>
          )}

          <div className={styles.membersSection}>
            <h3 className={styles.sectionTitle}>
              Invited ({members.length})
              <span style={{ fontSize: '0.68rem', fontWeight: 400, color: 'var(--color-text-muted)', marginLeft: '0.5rem' }}>
                {members.filter(([uid]) => voteStats[uid]?.total > 0).length} voted · {members.filter(([, m]) => m.skipVote).length} skip · {members.filter(([uid, m]) => !voteStats[uid]?.total && !m.skipVote).length} waiting
              </span>
              {(() => {
                const hasEmail = (uid, m) => !!m.email || uid.includes('@');
                const hasPhone = (uid, m) => !!m.phone;
                const counts = {
                  phone: members.filter(([uid, m]) => !hasPhone(uid, m)).length,
                  email: members.filter(([uid, m]) => !hasEmail(uid, m)).length,
                  both: members.filter(([uid, m]) => !hasPhone(uid, m) && !hasEmail(uid, m)).length,
                };
                const chips = [
                  { key: 'phone', label: 'Missing phone' },
                  { key: 'email', label: 'Missing email' },
                  { key: 'both', label: 'Missing both' },
                // Only the ones with somebody in them. A chip that is switched
                // on stays put even at zero, so its filter can still be cleared.
                ].filter(c => counts[c.key] > 0 || missingFilter === c.key);
                if (chips.length === 0) return null;
                return (
                  <span style={{ display: 'inline-flex', gap: '0.3rem', marginLeft: '0.6rem', flexWrap: 'wrap' }}>
                    {chips.map(c => {
                      const active = missingFilter === c.key;
                      return (
                        <button
                          key={c.key}
                          onClick={() => setMissingFilter(active ? 'none' : c.key)}
                          style={{
                            fontSize: '0.7rem',
                            fontWeight: 600,
                            padding: '0.2rem 0.6rem',
                            borderRadius: 'var(--radius-full)',
                            border: '1px solid var(--color-border)',
                            background: active ? 'var(--color-accent)' : 'var(--color-surface)',
                            color: active ? '#fff' : 'var(--color-text-secondary)',
                            cursor: 'pointer',
                            fontFamily: 'inherit',
                          }}
                          title={`Show only attendees ${c.label.toLowerCase()}`}
                        >
                          {active ? '✓ ' : ''}{c.label} ({counts[c.key]})
                        </button>
                      );
                    })}
                  </span>
                );
              })()}
            </h3>

            {/* Attendance tally — Going / TBD / Not going across all attendees */}
            {(() => {
              const counts = { going: 0, tbd: 0, notgoing: 0 };
              for (const [uid, m] of members) counts[getAttendance(uid, m).status]++;
              return (
                <div style={{ display: 'flex', gap: '0.4rem', margin: '0 0 0.85rem', flexWrap: 'wrap' }}>
                  {ATTENDANCE_OPTS.map(c => (
                    <span key={c.key} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', padding: '0.3rem 0.7rem', borderRadius: 'var(--radius-full)', background: c.bg, color: c.color, fontSize: '0.78rem', fontWeight: 700 }}>
                      {c.label}
                      <span style={{ background: c.color, color: '#fff', borderRadius: '999px', minWidth: '1.1rem', textAlign: 'center', padding: '0 0.3rem', fontSize: '0.72rem' }}>{counts[c.key]}</span>
                    </span>
                  ))}
                </div>
              );
            })()}

            {/* People view toggle + full guest table. Unlike the old per-group
                table, this renders the whole invited list, so it's available
                before anyone votes. */}
            {(() => {
              if (openOptions.length === 0) return null;
              const passesMissing = (uid, m) => {
                const hasEmail = !!m.email || uid.includes('@');
                const hasPhone = !!m.phone;
                if (missingFilter === 'phone' && hasPhone) return false;
                if (missingFilter === 'email' && hasEmail) return false;
                if (missingFilter === 'both' && (hasEmail || hasPhone)) return false;
                return true;
              };
              // Stable, vote-independent order: sort by name (then uid) so rows
              // stay put when someone votes or their RSVP changes. Firestore map
              // key order isn't guaranteed stable across snapshots, so without an
              // explicit sort the table reshuffles itself as votes come in.
              const rows = members
                .filter(([uid, m]) => passesMissing(uid, m))
                .filter(([uid, m]) => !showYesMaybeOnly || isYesMaybeAttendee(uid, m))
                .sort(([ua, ma], [ub, mb]) =>
                  (ma.name || '').localeCompare(mb.name || '', undefined, { sensitivity: 'base' })
                  || ua.localeCompare(ub),
                );
              const yesMaybeCount = members.filter(([uid, m]) => passesMissing(uid, m) && isYesMaybeAttendee(uid, m)).length;
              return (
                <div style={{ marginBottom: '0.75rem' }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', marginBottom: '0.6rem' }}>
                    {[
                      { key: 'table', label: '▦ Table', title: 'One column per date — the full vote matrix' },
                      { key: 'columns', label: '▥ 2-column', title: 'Compact two-column list of people; tap a date to turn it on or off' },
                      { key: 'cards', label: '▤ Cards', title: 'Grouped cards: voted, doesn’t need to vote, waiting' },
                    ].map(v => {
                      const active = votedView === v.key;
                      return (
                        <button
                          key={v.key}
                          onClick={() => setVotedView(v.key)}
                          title={v.title}
                          style={{ fontSize: '0.7rem', fontWeight: 600, padding: '0.25rem 0.7rem', borderRadius: 'var(--radius-full)', border: '1px solid var(--color-border)', background: active ? 'var(--color-accent)' : 'var(--color-surface)', color: active ? '#fff' : 'var(--color-text-secondary)', cursor: 'pointer', fontFamily: 'inherit' }}
                        >
                          {v.label}
                        </button>
                      );
                    })}
                    {votedView !== 'cards' && (
                      <button
                        onClick={() => setShowYesMaybeOnly(v => !v)}
                        style={{ fontSize: '0.7rem', fontWeight: 600, padding: '0.25rem 0.7rem', borderRadius: 'var(--radius-full)', border: '1px solid var(--color-border)', background: showYesMaybeOnly ? 'var(--color-accent)' : 'var(--color-surface)', color: showYesMaybeOnly ? '#fff' : 'var(--color-text-secondary)', cursor: 'pointer', fontFamily: 'inherit', marginLeft: '0.4rem' }}
                        title="Show only people who voted Yes or Maybe (likely attendees). Hides Can't-go and no-shows."
                      >
                        {showYesMaybeOnly ? '✓ ' : ''}Yes / Maybe only ({yesMaybeCount})
                      </button>
                    )}
                    {votedView !== 'cards' && (
                      <button
                        onClick={toggleGroupedPeople}
                        aria-pressed={groupedPeople}
                        style={{ fontSize: '0.7rem', fontWeight: 600, padding: '0.25rem 0.7rem', borderRadius: 'var(--radius-full)', border: '1px solid var(--color-border)', background: groupedPeople ? 'var(--color-accent)' : 'var(--color-surface)', color: groupedPeople ? '#fff' : 'var(--color-text-secondary)', cursor: 'pointer', fontFamily: 'inherit', marginLeft: '0.4rem' }}
                        title="Split people into a separate table for each of their Friends groups"
                      >
                        {groupedPeople ? '✓ ' : ''}Split by group
                      </button>
                    )}
                    {votedView === 'table' && (
                      <button
                        onClick={toggleWeather}
                        style={{ fontSize: '0.7rem', fontWeight: 600, padding: '0.25rem 0.7rem', borderRadius: 'var(--radius-full)', border: '1px solid var(--color-border)', background: showWeather ? 'var(--color-accent)' : 'var(--color-surface)', color: showWeather ? '#fff' : 'var(--color-text-secondary)', cursor: 'pointer', fontFamily: 'inherit', marginLeft: '0.4rem' }}
                        title={eventLocation
                          ? `Typical high and low for each date at ${eventLocation}, averaged over the last ten years. Not a forecast.`
                          : 'Add a location to this event to see typical weather for each date'}
                      >
                        {showWeather ? '✓ ' : ''}Typical weather
                      </button>
                    )}
                  </div>
                  {!groupedPeople && votedView === 'table' && renderVoteTable(rows)}
                  {!groupedPeople && votedView === 'columns' && renderVoteColumns(rows)}
                  {groupedPeople && (() => {
                    // A group set for this event wins; otherwise their Friends
                    // groups, or their linked partner's (see eventGroupsOf).
                    const buckets = bucketByGroup(rows, memberGroupsOf)
                      .filter(b => applyDayFilters(b.items).length > 0);
                    if (buckets.length === 0) return votedView === 'table' ? renderVoteTable(rows) : renderVoteColumns(rows);
                    return buckets.map((b, i) => (
                      <section key={b.label} style={{ marginBottom: '0.9rem' }}>
                        <h4 style={{ fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--color-text-secondary)', margin: '0 0 0.35rem' }}>
                          {b.label} <span style={{ fontWeight: 500, color: 'var(--color-text-muted)' }}>({applyDayFilters(b.items).length})</span>
                        </h4>
                        {votedView === 'table' ? renderVoteTable(b.items, { intro: i === 0 }) : renderVoteColumns(b.items)}
                      </section>
                    ));
                  })()}
                </div>
              );
            })()}

            {(() => {
              // In the table and two-column views the unified guest list above
              // already shows everyone, so skip the grouped card lists entirely.
              if (votedView !== 'cards' && allDateOptions.some(o => !o.closed)) return null;
              // Build a map of which group each host belongs to
              const hostGroup = {};
              for (const [uid, m] of members) {
                if (m.skipVote) hostGroup[uid] = 'skip';
                else if (voteStats[uid]?.total > 0) hostGroup[uid] = 'voted';
                else hostGroup[uid] = 'waiting';
              }
              // Each linked person's partner, made symmetric: whoever they point
              // to (plusOneOf), or — if they point at no one — whoever points at
              // them. So a one-way link (A comes with B) still lets B inherit A's
              // vote, not just A inherit B's. Prevents the linked partner of a
              // voter from being stranded in "Waiting".
              const partnerOf = {};
              for (const [uid, m] of members) {
                if (m.plusOneOf) partnerOf[uid] = m.plusOneOf;
              }
              for (const [uid] of members) {
                if (partnerOf[uid]) continue;
                const inbound = members.find(([u2, m2]) => m2.plusOneOf === uid);
                if (inbound) partnerOf[uid] = inbound[0];
              }
              // Linked members go to the highest-priority group between them
              // Priority: voted > skip > waiting
              function getGroup(uid, m) {
                const own = m.skipVote ? 'skip' : voteStats[uid]?.total > 0 ? 'voted' : 'waiting';
                const partner = partnerOf[uid];
                if (!partner) return own;
                const linked = hostGroup[partner] || 'waiting';
                // Pick whichever is higher priority
                const priority = { voted: 0, skip: 1, waiting: 2 };
                return (priority[own] ?? 2) <= (priority[linked] ?? 2) ? own : linked;
              }
              return [
                { key: 'voted', label: 'Voted', color: '#6366F1' },
                { key: 'skip', label: "Doesn't Need to Vote", color: '#6B7280' },
                { key: 'waiting', label: 'Waiting on Vote', color: '#F59E0B' },
              ].map(group => {
                const groupMembers = members.filter(([uid, m]) => {
                  if (getGroup(uid, m) !== group.key) return false;
                  const hasEmail = !!m.email || uid.includes('@');
                  const hasPhone = !!m.phone;
                  if (missingFilter === 'phone' && hasPhone) return false;
                  if (missingFilter === 'email' && hasEmail) return false;
                  if (missingFilter === 'both' && (hasEmail || hasPhone)) return false;
                  return true;
                });
              if (groupMembers.length === 0) return null;
              return (
                <div key={group.key} style={{ marginBottom: '0.75rem' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.35rem' }}>
                    <span style={{ fontSize: '0.72rem', fontWeight: 600, color: group.color, textTransform: 'uppercase', letterSpacing: '0.04em' }}>
                      {group.label} ({groupMembers.length})
                    </span>
                  </div>
                  <div className={styles.memberList}>
                    {(() => {
                      // Group linked members together (handles mutual links, one-way links, and unlinked)
                      const processed = new Set();
                      const clusters = [];
                      const memberMap = new Map(groupMembers.map(e => [e[0], e]));

                      for (const entry of groupMembers) {
                        const [uid, m] = entry;
                        if (processed.has(uid)) continue;
                        processed.add(uid);

                        // Find all linked members (follow plusOneOf chain)
                        const cluster = [entry];
                        const linked = m.plusOneOf ? memberMap.get(m.plusOneOf) : null;
                        if (linked && !processed.has(linked[0])) {
                          processed.add(linked[0]);
                          cluster.push(linked);
                          // Check if linked member also links to someone else
                          const linkedLinked = linked[1].plusOneOf && linked[1].plusOneOf !== uid ? memberMap.get(linked[1].plusOneOf) : null;
                          if (linkedLinked && !processed.has(linkedLinked[0])) {
                            processed.add(linkedLinked[0]);
                            cluster.push(linkedLinked);
                          }
                        }
                        // Also find anyone pointing TO this member
                        for (const other of groupMembers) {
                          if (!processed.has(other[0]) && other[1].plusOneOf === uid) {
                            processed.add(other[0]);
                            cluster.push(other);
                          }
                        }
                        clusters.push(cluster);
                      }
                      return clusters;
                    })().map((cluster, ci) => (
                      <div key={ci} style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap', alignItems: 'stretch', marginBottom: '0.35rem', ...(cluster.length > 1 ? { border: '2px solid var(--color-accent)', borderRadius: 'calc(var(--radius-md) + 2px)', padding: '0.2rem', background: 'var(--color-accent-light)', width: 'fit-content', maxWidth: '100%', alignSelf: 'flex-start' } : {}) }}>
                        {cluster.map(([uid, m]) => {
                      const dupeReason = getDuplicateReason(uid);
                      const isDupe = !!dupeReason;
                      return (
                      <div key={uid} className={styles.member}
                        draggable={isOwner}
                        onDragStart={e => { e.stopPropagation(); setDragMemberUid(uid); e.dataTransfer.effectAllowed = 'move'; }}
                        onDragOver={e => { e.preventDefault(); e.stopPropagation(); if (dragMemberUid && dragMemberUid !== uid) setDropTargetUid(uid); }}
                        onDragLeave={() => { if (dropTargetUid === uid) setDropTargetUid(null); }}
                        onDrop={e => { e.preventDefault(); e.stopPropagation(); if (dragMemberUid && dragMemberUid !== uid) handleDragMerge(dragMemberUid, uid); setDragMemberUid(null); setDropTargetUid(null); }}
                        onDragEnd={() => { setDragMemberUid(null); setDropTargetUid(null); }}
                        onClick={canManageMembers ? () => { if (!dragMemberUid) { setEditMember({ uid, ...m }); setEditMemberFields({ name: m.name || '', email: m.email || '', email2: m.email2 || '', phone: m.phone || '', rsvp: m.rsvp || 'pending', role: m.role || 'viewer', plusOneOf: m.plusOneOf || '', eventGroup: m.eventGroup || '' }); } } : undefined}
                        style={{ ...(isOwner ? { cursor: dragMemberUid ? 'grabbing' : 'grab' } : {}), ...(isDupe ? { background: '#FEF3C7', border: '1px solid #FDE68A', borderRadius: 'var(--radius-md)' } : {}), ...(dropTargetUid === uid ? { background: '#DBEAFE', border: '2px solid #3B82F6', borderRadius: 'var(--radius-md)' } : {}), ...(dragMemberUid === uid ? { opacity: 0.4 } : {}) }}
                      >
                        <div style={{ flex: 1, minWidth: 0 }}>
                          <span className={styles.memberName}>
                            {m.name || 'Guest'}
                            {isDupe && <span style={{ fontSize: '0.62rem', fontWeight: 600, color: '#D97706', marginLeft: '0.35rem' }}>⚠ Possible duplicate ({dupeReason})</span>}
                          </span>
                          <div style={{ display: 'flex', gap: '0.3rem', marginTop: '1px', alignItems: 'center', flexWrap: 'wrap' }}>
                            {(() => {
                              const hasEmail = !!m.email || uid.includes('@');
                              const hasPhone = !!m.phone;
                              if (hasEmail && hasPhone) return null;
                              if (dismissedContactWarn.has(uid)) return null;
                              const missing = !hasEmail && !hasPhone ? 'email & phone' : !hasEmail ? 'email' : 'phone';
                              return (
                                <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem', fontSize: '0.6rem', fontWeight: 600, padding: '1px 4px 1px 7px', borderRadius: '999px', background: '#FEF3C7', color: '#92400E', border: '1px solid #FDE68A' }}>
                                  ⚠ No {missing}
                                  <button
                                    onClick={e => { e.stopPropagation(); setDismissedContactWarn(prev => new Set(prev).add(uid)); }}
                                    title="Dismiss"
                                    style={{ background: 'none', border: 'none', color: '#B45309', cursor: 'pointer', fontSize: '0.8rem', lineHeight: 1, padding: '0 1px', fontFamily: 'inherit' }}
                                  >&times;</button>
                                </span>
                              );
                            })()}
                            {/* Only warn when a contact is NOT linked to a Friend. */}
                            {isOwner && uid !== user?.uid && !m._friendMatch && (() => {
                              const warnStyle = { display: 'inline-flex', alignItems: 'center', gap: '0.2rem', fontSize: '0.58rem', fontWeight: 600, padding: '1px 6px', borderRadius: '999px', background: '#FEF3C7', color: '#92400E', border: '1px solid #FDE68A' };
                              const top = (m._friendSuggestions || [])[0];
                              if (top) {
                                return (
                                  <button
                                    onClick={e => {
                                      e.stopPropagation();
                                      if (window.confirm(`Link ${m.name || 'this member'} to Friend "${top.name}"?\n\nThis will copy ${top.name}'s name, email, and phone onto this attendee.`)) {
                                        linkMemberToFriend(uid, top);
                                      }
                                    }}
                                    title={`Not linked to a Friend — click to link to ${top.name}`}
                                    style={{ ...warnStyle, cursor: 'pointer', fontFamily: 'inherit' }}
                                  >
                                    ⚠ Not linked · {top.name}?
                                  </button>
                                );
                              }
                              return (
                                <span title="Not linked to a Friend — add this person from the Friends page" style={warnStyle}>
                                  ⚠ Not linked
                                </span>
                              );
                            })()}
                            {(() => {
                              const vs = voteStats[uid];
                              if (!vs || !vs.totalOptions || vs.total === 0) return null;
                              if (vs.total >= vs.totalOptions) return null;
                              const pct = Math.round((vs.total / vs.totalOptions) * 100);
                              return (
                                <span title={`Voted on ${vs.total} of ${vs.totalOptions} open dates`} style={{ fontSize: '0.6rem', fontWeight: 600, padding: '0 5px', borderRadius: '999px', background: '#FEF3C7', color: '#D97706' }}>
                                  {pct}% voted
                                </span>
                              );
                            })()}
                          </div>
                          {(() => {
                            if (m.skipVote) {
                              return (
                                <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem', marginTop: '1px' }}>
                                  {isOwner && (
                                    <button
                                      onClick={e => { e.stopPropagation(); updateEvent(eventId, { [`members.${uid}.skipVote`]: false }); }}
                                      style={{ background: 'none', border: 'none', color: '#9CA3AF', fontSize: '0.6rem', cursor: 'pointer', fontFamily: 'inherit', textDecoration: 'underline' }}
                                    >undo skip</button>
                                  )}
                                </div>
                              );
                            }
                            const vs = voteStats[uid];
                            return (
                              <div style={{ display: 'flex', gap: '0.35rem', alignItems: 'center', marginTop: '1px', flexWrap: 'wrap' }}>
                                {isOwner && !vs && (
                                  <button
                                    onClick={e => { e.stopPropagation(); updateEvent(eventId, { [`members.${uid}.skipVote`]: true }); }}
                                    style={{ fontSize: '0.58rem', fontWeight: 600, padding: '0 5px', borderRadius: '999px', background: '#F3F4F6', color: '#9CA3AF', border: 'none', cursor: 'pointer', fontFamily: 'inherit' }}
                                    title="Mark as doesn't need to vote"
                                  >Skip vote</button>
                                )}
                              </div>
                            );
                          })()}
                          {/* Going / TBD / Not going — defaults to TBD, follows votes, owner can override */}
                          {(() => {
                            const { status, overridden } = getAttendance(uid, m);
                            if (!isOwner) {
                              const opt = ATTENDANCE_OPTS.find(o => o.key === status);
                              return (
                                <div style={{ marginTop: '4px' }}>
                                  <span style={{ display: 'inline-block', padding: '2px 8px', borderRadius: '999px', background: opt.bg, color: opt.color, fontSize: '0.62rem', fontWeight: 700 }}>{opt.label}</span>
                                </div>
                              );
                            }
                            return (
                              <div
                                onClick={e => e.stopPropagation()}
                                style={{ display: 'inline-flex', gap: '2px', marginTop: '5px', border: '1px solid var(--color-border)', borderRadius: '999px', padding: '2px', background: 'var(--color-surface)' }}
                                title={overridden ? 'Manually set — click the active option again to follow votes' : 'Auto from votes — click to override'}
                              >
                                {ATTENDANCE_OPTS.map(o => {
                                  const active = status === o.key;
                                  return (
                                    <button
                                      key={o.key}
                                      onClick={e => { e.stopPropagation(); setAttendance(uid, o.key, overridden, status); }}
                                      style={{
                                        fontSize: '0.62rem', fontWeight: 700, padding: '2px 8px', borderRadius: '999px',
                                        border: 'none', cursor: 'pointer', fontFamily: 'inherit',
                                        background: active ? o.bg : 'transparent',
                                        color: active ? o.color : '#9ca3af',
                                      }}
                                    >
                                      {o.label}{active && overridden ? ' ✎' : ''}
                                    </button>
                                  );
                                })}
                              </div>
                            );
                          })()}
                        </div>
                        {m.phone && uid !== user?.uid && (() => {
                          const name = m.name ? m.name.split(' ')[0] : 'Friend';
                          // Pin the link to this member so their votes land on the
                          // row they're already on instead of creating a duplicate.
                          // Full name in the URL — the poll writes it back as the
                          // member's name, so a first name would truncate it.
                          const pollUrl = pinnedPollUrl(uid, m);
                          const recipientHasVoted = (voteStats[uid]?.total || 0) > 0;
                          const msg = stage === 'finalized'
                            ? `Hey ${name}! Just a reminder about ${event.title}${event.location ? ` at ${event.location}` : ''}.\n\nDetails & RSVP: ${pollUrl}`
                            : recipientHasVoted
                              ? `Hey ${name}! People have suggested additional dates for ${event.title}. Would any of these new dates work for you?\n\nVote here: ${pollUrl}`
                              : `Hey ${name}! You're invited to ${event.title}.\n\nVote here on what dates you can make: ${pollUrl}`;
                          const cleaned = m.phone.replace(/[^\d+]/g, '');
                          return (
                            <a href={`sms:${cleaned}?body=${encodeURIComponent(msg)}`}
                              onClick={(e) => { e.stopPropagation(); updateEvent(eventId, { [`members.${uid}.texted`]: new Date().toISOString() }); }}
                              title={`Text ${m.name || 'member'}`}
                              style={{ fontSize: '0.72rem', padding: '0.15rem 0.4rem', borderRadius: 'var(--radius-full)', background: '#DCFCE7', color: '#166534', fontWeight: 600, textDecoration: 'none', cursor: 'pointer' }}>
                              💬
                            </a>
                          );
                        })()}
                        {m.role === 'owner' && <span style={{ fontSize: '0.68rem', padding: '0.1rem 0.4rem', borderRadius: 'var(--radius-full)', background: 'var(--color-accent-light)', color: 'var(--color-accent)', fontWeight: 600 }}>Organizer</span>}
                        {m.emailed && <span title={`Emailed ${new Date(m.emailed).toLocaleDateString()}`} style={{ fontSize: '0.62rem', padding: '0.1rem 0.35rem', borderRadius: 'var(--radius-full)', background: '#EDE9FE', color: '#7C3AED', fontWeight: 600 }}>✉ Emailed</span>}
                        {m.texted && <span title={`Texted ${new Date(m.texted).toLocaleDateString()}`} style={{ fontSize: '0.62rem', padding: '0.1rem 0.35rem', borderRadius: 'var(--radius-full)', background: '#DCFCE7', color: '#166534', fontWeight: 600 }}>✓ Texted</span>}
                        {stage === 'finalized' && m.rsvp && m.rsvp !== 'pending' && <span className={`${styles.rsvpBadge} ${styles[`rsvp_${m.rsvp}`]}`}>{m.rsvp}</span>}
                        {isOwner && m.role !== 'owner' && uid !== user?.uid && (
                          <button
                            onClick={async (e) => {
                              e.stopPropagation();
                              if (!window.confirm(`Remove ${m.name || 'this person'} from the event?`)) return;
                              // Remove from event members. memberUids has to go too —
                              // it's what `array-contains` matches, so leaving the key
                              // there keeps the event on the removed person's dashboard.
                              await updateDoc(doc(db, 'events', eventId), {
                                [`members.${uid}`]: deleteField(),
                                memberUids: arrayRemove(uid),
                              });
                              // Also remove their votes from all date options so they don't reappear
                              try {
                                const dSnap = await getDocs(collection(db, 'events', eventId, 'dateOptions'));
                                for (const d of dSnap.docs) {
                                  if (d.data().votes?.[uid]) {
                                    await updateDoc(doc(db, 'events', eventId, 'dateOptions', d.id), { [`votes.${uid}`]: deleteField() });
                                  }
                                }
                              } catch {}
                            }}
                            title={`Remove ${m.name || 'member'}`}
                            style={{ background: 'none', border: 'none', color: '#D1D5DB', fontSize: '1rem', cursor: 'pointer', padding: '0 4px', lineHeight: 1, flexShrink: 0 }}
                            onMouseEnter={e => e.target.style.color = '#EF4444'}
                            onMouseLeave={e => e.target.style.color = '#D1D5DB'}
                          >&times;</button>
                        )}
                      </div>
                      );
                    })}
                      </div>
                    ))}
                  </div>
                </div>
              );
              });
            })()}

            {isOwner && (
              showAddFriend ? (() => {
                function friendGroupTokens(value) {
                  return (value || '').split(',').map(g => g.trim()).filter(Boolean);
                }
                const allGroups = [...new Set(friends.flatMap(f => friendGroupTokens(f.group)))].sort();
                const allTags = [...new Set(friends.flatMap(f => (f.tag || '').split(';').map(t => t.trim()).filter(Boolean)))].sort();
                const memberEmails = new Set(members.map(([, m]) => (m.email || '').toLowerCase()).filter(Boolean));
                const memberNames = new Set(members.map(([, m]) => (m.name || '').toLowerCase()).filter(Boolean));
                function notAlreadyMember(f) {
                  if (f.email && memberEmails.has(f.email.toLowerCase())) return false;
                  if (f.name && memberNames.has(f.name.toLowerCase())) return false;
                  return true;
                }
                const available = friends.filter(f => {
                  if (!notAlreadyMember(f)) return false;
                  if (friendGroupFilter.length > 0) {
                    const tokens = friendGroupTokens(f.group);
                    if (!friendGroupFilter.some(g => tokens.includes(g))) return false;
                  }
                  if (friendTagFilter.length > 0) {
                    const tags = (f.tag || '').split(';').map(t => t.trim());
                    if (!friendTagFilter.some(t => tags.includes(t))) return false;
                  }
                  if (!friendSearch.trim()) return true;
                  const term = friendSearch.toLowerCase();
                  return (f.name || '').toLowerCase().includes(term) || (f.email || '').toLowerCase().includes(term);
                });
                // Every row goes through planMemberUpsert, so a friend who is
                // already on the event under another key (their auth uid, say)
                // merges into that row instead of gaining a second one — and the
                // per-field writes leave any plusOneOf/texted/rsvp already there
                // alone. `working` accumulates so a partner added in the same
                // click is visible to the next lookup.
                async function addFriendToEvent(f) {
                  const working = { ...(event.members || {}) };
                  const updates = {};
                  const keys = [];
                  const addedNames = [];
                  const place = (person, extra) => {
                    const { key, isNew, fields } = planMemberUpsert(working, person, { extra });
                    Object.assign(updates, fields);
                    working[key] = {
                      ...(working[key] && typeof working[key] === 'object' ? working[key] : {}),
                      name: person.name || working[key]?.name || '',
                      email: person.email || working[key]?.email || '',
                      phone: person.phone || working[key]?.phone || '',
                    };
                    keys.push(key);
                    if (isNew && person.name) addedNames.push(person.name);
                    return key;
                  };

                  const key = place(f);
                  if (f.linkedTo) {
                    const linked = friends.find(x => x.id === f.linkedTo);
                    if (linked && notAlreadyMember(linked)) {
                      const linkedKey = place(linked, { plusOneOf: key });
                      // Mutual: the person we're adding also comes by way of their partner.
                      updates[`members.${key}.plusOneOf`] = linkedKey;
                    }
                  }
                  // A guest added for this event only has no friend id, and
                  // undefined === undefined would sweep in every unlinked friend.
                  for (const rl of friends.filter(x => f.id && x.linkedTo === f.id && notAlreadyMember(x))) {
                    place(rl, { plusOneOf: key });
                  }
                  // One arrayUnion over every key. This used to be reassigned per
                  // reverse-linked friend, so only the last pair reached memberUids.
                  updates.memberUids = arrayUnion(...new Set(keys));
                  await updateDoc(doc(db, 'events', eventId), updates);
                  return addedNames.filter(Boolean);
                }
                return (
                <div style={{ marginTop: '0.75rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', padding: '0.75rem', background: 'var(--color-surface)' }}>
                  <input
                    type="text"
                    value={friendSearch}
                    onChange={e => setFriendSearch(e.target.value)}
                    placeholder="Search friends by name or email..."
                    autoFocus
                    style={{ width: '100%', padding: '0.5rem 0.75rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', fontSize: '0.88rem', fontFamily: 'inherit', marginBottom: '0.5rem', boxSizing: 'border-box' }}
                  />
                  {isAppOwner && allGroups.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem', marginBottom: '0.5rem', alignItems: 'center' }}>
                      <span style={{ fontSize: '0.68rem', fontWeight: 600, textTransform: 'uppercase', color: 'var(--color-text-muted)', marginRight: '0.2rem' }}>Groups:</span>
                      {allGroups.map(g => {
                        const active = friendGroupFilter.includes(g);
                        return (
                          <button
                            key={g}
                            type="button"
                            onClick={() => setFriendGroupFilter(prev => prev.includes(g) ? prev.filter(x => x !== g) : [...prev, g])}
                            style={{ padding: '0.2rem 0.55rem', borderRadius: 'var(--radius-full)', border: `1px solid ${active ? 'var(--color-accent)' : 'var(--color-border)'}`, background: active ? 'var(--color-accent-light)' : 'var(--color-surface)', color: active ? 'var(--color-accent)' : 'var(--color-text-secondary)', fontSize: '0.72rem', fontWeight: active ? 600 : 500, cursor: 'pointer', fontFamily: 'inherit' }}
                          >
                            {g}
                          </button>
                        );
                      })}
                      {friendGroupFilter.length > 0 && (
                        <button type="button" onClick={() => setFriendGroupFilter([])} style={{ background: 'none', border: 'none', color: 'var(--color-text-muted)', fontSize: '0.7rem', cursor: 'pointer', fontFamily: 'inherit' }}>Clear</button>
                      )}
                    </div>
                  )}
                  {isAppOwner && allTags.length > 0 && (
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem', marginBottom: '0.5rem', alignItems: 'center' }}>
                      <span style={{ fontSize: '0.68rem', fontWeight: 600, textTransform: 'uppercase', color: 'var(--color-text-muted)', marginRight: '0.2rem' }}>Tags:</span>
                      {allTags.map(t => {
                        const active = friendTagFilter.includes(t);
                        return (
                          <button
                            key={t}
                            type="button"
                            onClick={() => setFriendTagFilter(prev => prev.includes(t) ? prev.filter(x => x !== t) : [...prev, t])}
                            style={{ padding: '0.2rem 0.55rem', borderRadius: 'var(--radius-full)', border: `1px solid ${active ? 'var(--color-accent)' : 'var(--color-border)'}`, background: active ? 'var(--color-accent-light)' : 'var(--color-surface)', color: active ? 'var(--color-accent)' : 'var(--color-text-secondary)', fontSize: '0.72rem', fontWeight: active ? 600 : 500, cursor: 'pointer', fontFamily: 'inherit' }}
                          >
                            {t}
                          </button>
                        );
                      })}
                      {friendTagFilter.length > 0 && (
                        <button type="button" onClick={() => setFriendTagFilter([])} style={{ background: 'none', border: 'none', color: 'var(--color-text-muted)', fontSize: '0.7rem', cursor: 'pointer', fontFamily: 'inherit' }}>Clear</button>
                      )}
                    </div>
                  )}
                  {available.length > 0 && (friendGroupFilter.length > 0 || friendTagFilter.length > 0 || friendSearch.trim()) && (
                    <button
                      type="button"
                      onClick={async () => {
                        const all = [];
                        for (const f of available) {
                          const names = await addFriendToEvent(f);
                          all.push(...names);
                        }
                        setResult({ type: 'success', message: `${all.length} added: ${all.slice(0, 4).join(', ')}${all.length > 4 ? '...' : ''}` });
                        setTimeout(() => setResult(null), 3000);
                        setFriendGroupFilter([]);
                        setFriendTagFilter([]);
                        setFriendSearch('');
                      }}
                      style={{ width: '100%', padding: '0.45rem', marginBottom: '0.5rem', border: '1px solid var(--color-accent)', borderRadius: 'var(--radius-md)', background: 'var(--color-accent)', color: '#fff', fontSize: '0.82rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}
                    >
                      + Add all {available.length}
                    </button>
                  )}
                  <div style={{ maxHeight: '200px', overflowY: 'auto' }}>
                    {available.length === 0 ? (
                      <p style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)', textAlign: 'center', margin: '0.5rem 0' }}>{friendSearch.trim() || friendGroupFilter.length > 0 || friendTagFilter.length > 0 ? 'No matching friends' : 'All friends already added'}</p>
                    ) : available.map(f => (
                        <button key={f.id} onClick={async () => {
                          const added = await addFriendToEvent(f);
                          setResult({ type: 'success', message: `${added.join(' & ')} added!` });
                          setTimeout(() => setResult(null), 3000);
                        }} style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', width: '100%', padding: '0.5rem 0.6rem', border: 'none', background: 'none', cursor: 'pointer', fontFamily: 'inherit', borderRadius: 'var(--radius-sm)', textAlign: 'left' }}
                          onMouseEnter={e => e.currentTarget.style.background = 'var(--color-bg)'}
                          onMouseLeave={e => e.currentTarget.style.background = 'none'}
                        >
                          <div style={{ width: '2rem', height: '2rem', borderRadius: '50%', background: 'var(--color-accent-light)', color: 'var(--color-accent)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: '0.82rem' }}>
                            {(f.name || '?')[0].toUpperCase()}
                          </div>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontWeight: 600, fontSize: '0.85rem', color: 'var(--color-text)' }}>{f.name || 'Unknown'}</div>
                            {f.email && <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>{f.email}</div>}
                          </div>
                          <span style={{ fontSize: '0.75rem', color: 'var(--color-accent)', fontWeight: 600 }}>+ Add</span>
                        </button>
                      ))}
                  </div>
                  {/* Not everyone you invite is already a contact, and "No
                      matching friends" is a dead end at exactly the moment you
                      know who you want. Offer to create them here instead. The
                      search text is nearly always the person's name, so it
                      seeds the form — an @ in it means they typed an address. */}
                  {(() => {
                    const term = friendSearch.trim();

                    /* Picked contacts, waiting to be confirmed. Shown instead
                       of the two buttons — the choice has been made by now. */
                    if (importRows) {
                      const rows = importRows;
                      const matched = importPicked.size;
                      async function addPickedContacts() {
                        const chosen = [...importPicked].map(i => rows[i]).filter(Boolean);
                        if (!chosen.length || importBusy) return;
                        setImportBusy(true);
                        const added = [];
                        const failed = [];
                        for (const r of chosen) {
                          const name = (r.Name || '').trim() || (r.Email || '').trim();
                          if (!name) continue;
                          try {
                            // Saved as a contact first, so an imported person
                            // outlives this event, then added through the same
                            // upsert every other row uses.
                            const id = await writeFriend(user.uid, {
                              name,
                              email: r.Email || '',
                              phone: r.Phone || '',
                              workEmail: r['Work Email'] || '',
                              address: r.Address || '',
                              birthday: r.Birthday || '',
                              dob: r['Date of Birth'] || '',
                              group: r.Group || '',
                            });
                            await addFriendToEvent({
                              id,
                              name,
                              email: (r.Email || '').trim().toLowerCase(),
                              phone: (r.Phone || '').trim(),
                            });
                            added.push(name);
                          } catch {
                            failed.push(name);
                          }
                        }
                        setImportBusy(false);
                        closeContactImport();
                        setFriendSearch('');
                        setResult(failed.length
                          ? { type: 'error', message: `${added.length} added, ${failed.length} failed: ${failed.slice(0, 3).join(', ')}` }
                          : { type: 'success', message: `${added.length} added to your contacts and this event` });
                        setTimeout(() => setResult(null), 4500);
                      }
                      return (
                        <div style={{ marginTop: '0.5rem', padding: '0.6rem', border: '1px solid var(--color-accent)', borderRadius: 'var(--radius-md)', background: 'var(--color-bg)' }}>
                          <div style={{ fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--color-text-muted)', marginBottom: '0.4rem' }}>
                            {rows.length} contact{rows.length === 1 ? '' : 's'} found
                            {term && matched > 0 && ` · ${matched} matching “${term}” ticked`}
                          </div>
                          <div style={{ maxHeight: '180px', overflowY: 'auto', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', background: 'var(--color-surface)' }}>
                            {rows.map((r, i) => (
                              <label
                                key={`${r.Name || r.Email || 'row'}-${i}`}
                                style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.4rem 0.55rem', borderBottom: '1px solid var(--color-border-light)', cursor: 'pointer', fontSize: '0.82rem' }}
                              >
                                <input
                                  type="checkbox"
                                  checked={importPicked.has(i)}
                                  onChange={() => setImportPicked(prev => {
                                    const next = new Set(prev);
                                    if (next.has(i)) next.delete(i); else next.add(i);
                                    return next;
                                  })}
                                  style={{ width: 15, height: 15, accentColor: 'var(--color-accent)' }}
                                />
                                <span style={{ flex: 1, minWidth: 0 }}>
                                  <span style={{ display: 'block', fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{r.Name || r.Email || 'Unnamed'}</span>
                                  {(r.Email || r.Phone) && (
                                    <span style={{ display: 'block', fontSize: '0.72rem', color: 'var(--color-text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                                      {[r.Email, r.Phone].filter(Boolean).join(' · ')}
                                    </span>
                                  )}
                                </span>
                              </label>
                            ))}
                          </div>
                          <div style={{ display: 'flex', gap: '0.4rem', marginTop: '0.5rem', alignItems: 'center' }}>
                            <button
                              type="button"
                              onClick={() => setImportPicked(importPicked.size === rows.length ? new Set() : new Set(rows.map((_, i) => i)))}
                              disabled={importBusy}
                              style={{ padding: '0.4rem 0.6rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', background: 'var(--color-surface)', color: 'var(--color-text-secondary)', fontSize: '0.78rem', cursor: 'pointer', fontFamily: 'inherit' }}
                            >
                              {importPicked.size === rows.length ? 'None' : 'All'}
                            </button>
                            <button
                              type="button"
                              onClick={addPickedContacts}
                              disabled={importBusy || importPicked.size === 0}
                              style={{ flex: 1, padding: '0.45rem', border: 'none', borderRadius: 'var(--radius-md)', background: importPicked.size > 0 && !importBusy ? 'var(--color-accent)' : 'var(--color-border)', color: '#fff', fontSize: '0.82rem', fontWeight: 600, cursor: importPicked.size > 0 && !importBusy ? 'pointer' : 'default', fontFamily: 'inherit' }}
                            >
                              {importBusy ? 'Adding…' : `Add ${importPicked.size} to event`}
                            </button>
                            <button
                              type="button"
                              onClick={closeContactImport}
                              disabled={importBusy}
                              style={{ padding: '0.45rem 0.7rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', background: 'var(--color-surface)', color: 'var(--color-text-secondary)', fontSize: '0.82rem', cursor: 'pointer', fontFamily: 'inherit' }}
                            >
                              Cancel
                            </button>
                          </div>
                        </div>
                      );
                    }

                    if (!newContact) {
                      // Worth offering while searching (the person may not be
                      // in the list) and whenever the list has come up empty.
                      if (!term && available.length > 0) return null;
                      const looksLikeEmail = term.includes('@');
                      // Two ways out of a failed search: type the person in, or
                      // pull them off the phone.
                      return (
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', marginTop: '0.5rem' }}>
                          <button
                            type="button"
                            onClick={() => setNewContact({
                              name: looksLikeEmail ? '' : term,
                              email: looksLikeEmail ? term.toLowerCase() : '',
                              phone: '',
                            })}
                            style={{ display: 'block', width: '100%', padding: '0.5rem', border: '1px dashed var(--color-accent)', borderRadius: 'var(--radius-md)', background: 'var(--color-accent-light)', color: 'var(--color-accent)', fontSize: '0.82rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}
                          >
                            + Add {term ? `“${term}”` : 'someone new'} manually
                          </button>
                          <button
                            type="button"
                            onClick={() => setNewContact({
                              name: looksLikeEmail ? '' : term,
                              email: looksLikeEmail ? term.toLowerCase() : '',
                              phone: '',
                              eventOnly: true,
                            })}
                            title="Add them to this event without saving them to your Friends"
                            style={{ display: 'block', width: '100%', padding: '0.5rem', border: '1px dashed var(--color-border)', borderRadius: 'var(--radius-md)', background: 'var(--color-surface)', color: 'var(--color-text-secondary)', fontSize: '0.82rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}
                          >
                            + Add {term ? `“${term}”` : 'someone'} for this event only
                          </button>
                          <button
                            type="button"
                            onClick={() => startContactImport(term)}
                            title={phoneSource === SOURCE.FILE
                              ? 'Export a vCard from your Contacts app, then pick it here'
                              : 'Pick people straight out of your phone’s contacts'}
                            style={{ display: 'block', width: '100%', padding: '0.5rem', border: '1px dashed var(--color-border)', borderRadius: 'var(--radius-md)', background: 'var(--color-surface)', color: 'var(--color-text-secondary)', fontSize: '0.82rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}
                          >
                            📱 {phoneSource === SOURCE.FILE ? 'Import from a vCard (.vcf)' : 'Import from phone contacts'}
                          </button>
                        </div>
                      );
                    }
                    const canSave = newContact.name.trim().length > 0 && !savingContact;
                    const field = (key, placeholder, type) => (
                      <input
                        type={type || 'text'}
                        value={newContact[key]}
                        placeholder={placeholder}
                        onChange={e => setNewContact(c => ({ ...c, [key]: e.target.value }))}
                        style={{ width: '100%', padding: '0.45rem 0.6rem', marginBottom: '0.4rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', fontSize: '0.85rem', fontFamily: 'inherit', boxSizing: 'border-box' }}
                      />
                    );
                    async function saveNewContact() {
                      const name = newContact.name.trim();
                      if (!name || savingContact) return;
                      setSavingContact(true);
                      try {
                        // Written to the friends list first, so the person
                        // outlives this event — then added to the event through
                        // the same upsert every other row uses, which dedupes
                        // them against anyone already on it under another key.
                        // Event-only skips the friends list: no id, so the row is
                        // keyed by email or name like a guest who came in by the
                        // poll link, and can still be linked to a friend later.
                        const id = newContact.eventOnly
                          ? undefined
                          : await writeFriend(user.uid, { name, email: newContact.email, phone: newContact.phone });
                        await addFriendToEvent({
                          id,
                          name,
                          email: newContact.email.trim().toLowerCase(),
                          phone: newContact.phone.trim(),
                        });
                        setResult({ type: 'success', message: newContact.eventOnly
                          ? `${name} added to this event (not saved to Friends)`
                          : `${name} added to your contacts and this event` });
                        setTimeout(() => setResult(null), 3000);
                        setNewContact(null);
                        setFriendSearch('');
                      } catch (err) {
                        setResult({ type: 'error', message: `Couldn’t add ${name}: ${err.message}` });
                        setTimeout(() => setResult(null), 4500);
                      } finally {
                        setSavingContact(false);
                      }
                    }
                    return (
                      <div style={{ marginTop: '0.5rem', padding: '0.6rem', border: '1px solid var(--color-accent)', borderRadius: 'var(--radius-md)', background: 'var(--color-bg)' }}>
                        <div style={{ fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--color-text-muted)', marginBottom: '0.4rem' }}>{newContact.eventOnly ? 'Guest for this event' : 'New contact'}</div>
                        {field('name', 'Name (required)')}
                        {field('email', 'Email (optional)', 'email')}
                        {field('phone', 'Phone (optional)', 'tel')}
                        <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', marginBottom: '0.5rem', fontSize: '0.8rem', color: 'var(--color-text-secondary)', cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={!!newContact.eventOnly}
                            onChange={e => setNewContact(c => ({ ...c, eventOnly: e.target.checked }))}
                            style={{ width: '16px', height: '16px', accentColor: 'var(--color-accent)' }}
                          />
                          This event only — don’t save to my Friends
                        </label>
                        <div style={{ display: 'flex', gap: '0.4rem' }}>
                          <button
                            type="button"
                            onClick={saveNewContact}
                            disabled={!canSave}
                            style={{ flex: 1, padding: '0.45rem', border: 'none', borderRadius: 'var(--radius-md)', background: canSave ? 'var(--color-accent)' : 'var(--color-border)', color: '#fff', fontSize: '0.82rem', fontWeight: 600, cursor: canSave ? 'pointer' : 'default', fontFamily: 'inherit' }}
                          >
                            {savingContact ? 'Adding…' : newContact.eventOnly ? 'Add to event' : 'Add & invite'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setNewContact(null)}
                            disabled={savingContact}
                            style={{ padding: '0.45rem 0.7rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', background: 'var(--color-surface)', color: 'var(--color-text-secondary)', fontSize: '0.82rem', cursor: 'pointer', fontFamily: 'inherit' }}
                          >
                            Cancel
                          </button>
                        </div>
                      </div>
                    );
                  })()}
                  {/* iOS Files reports .vcf as text/x-vcard or nothing at all,
                      so the extension has to be listed alongside the types. */}
                  <input
                    ref={vcfRef}
                    type="file"
                    accept=".vcf,text/vcard,text/x-vcard"
                    style={{ display: 'none' }}
                    onChange={handleVcfSelect}
                  />
                  <button onClick={() => { setShowAddFriend(false); setFriendSearch(''); setFriendGroupFilter([]); setFriendTagFilter([]); setNewContact(null); closeContactImport(); }} style={{ marginTop: '0.5rem', width: '100%', padding: '0.4rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', background: 'var(--color-surface)', color: 'var(--color-text-secondary)', fontSize: '0.82rem', cursor: 'pointer', fontFamily: 'inherit' }}>
                    Done
                  </button>
                </div>
                );
              })() : (
                <>
                <button onClick={() => { setShowAddFriend(true); setShowAddFromEvent(false); }} style={addGuestBtnStyle}>
                  + Add Friends
                </button>
                {/* Straight to the guest form with "This event only" ticked —
                    someone who's coming to this one thing and shouldn't land
                    in your Friends list. */}
                <button onClick={() => { setShowAddFriend(true); setShowAddFromEvent(false); setNewContact({ name: '', email: '', phone: '', eventOnly: true }); }} style={addGuestBtnStyle}>
                  + Add Friend (this event only)
                </button>
                </>
              )
            )}

            {/* Copy a guest list off another event, so a crowd that travels
                together doesn't get re-picked friend by friend every time. */}
            {isOwner && (
              showAddFromEvent ? (() => {
                const toDate = (v) => {
                  const d = v?.toDate?.() || (v ? new Date(v) : null);
                  return d && !isNaN(d) ? d : null;
                };
                // Flatten one event's member map into a people list, tolerating
                // the legacy string-valued members that `members` also handles.
                const peopleOf = (e) => Object.entries(e.members || {})
                  .filter(([, m]) => m != null)
                  .map(([key, m]) => (typeof m === 'object'
                    ? { key, name: m.name || '', email: m.email || '', phone: m.phone || '', plusOneOf: m.plusOneOf || '' }
                    : { key, name: String(m), email: '', phone: '', plusOneOf: '' }))
                  .filter(p => p.name || p.email)
                  // Firestore map key order isn't stable across snapshots, so sort
                  // explicitly — otherwise the checkbox list reshuffles under the
                  // user mid-selection. Key breaks ties for a total order.
                  .sort((a, b) => (a.name || a.email).localeCompare(b.name || b.email) || a.key.localeCompare(b.key));

                // Same dedup rule "+ Add Friends" uses — key, email, or name —
                // so someone already invited here never doubles up.
                const memberKeys = new Set(members.map(([uid]) => uid));
                const memberEmails = new Set(members.map(([, m]) => (m.email || '').toLowerCase()).filter(Boolean));
                const memberNames = new Set(members.map(([, m]) => (m.name || '').trim().toLowerCase()).filter(Boolean));
                const alreadyHere = (p) => memberKeys.has(p.key)
                  || (p.email && memberEmails.has(p.email.toLowerCase()))
                  || (p.name && memberNames.has(p.name.trim().toLowerCase()));

                const term = sourceEventSearch.trim().toLowerCase();
                const candidates = (events || [])
                  .filter(e => e.id !== eventId)
                  .map(e => ({ ...e, _date: toDate(e.date), _people: peopleOf(e) }))
                  .filter(e => e._people.length > 0)
                  .filter(e => !term || (e.title || '').toLowerCase().includes(term))
                  // Most recent first: copying the last trip's list is the common
                  // case. Title breaks ties so same-day events hold their order.
                  .sort((a, b) => (b._date?.getTime() || 0) - (a._date?.getTime() || 0)
                    || (a.title || '').localeCompare(b.title || ''));

                const source = (events || []).find(e => e.id === sourceEventId) || null;
                const sourcePeople = source ? peopleOf(source) : [];
                const copyable = sourcePeople.filter(p => !alreadyHere(p));
                const alreadyCount = sourcePeople.length - copyable.length;
                const picked = copyable.filter(p => pickedSourceKeys.includes(p.key));

                function closePanel() {
                  setShowAddFromEvent(false);
                  setSourceEventId('');
                  setSourceEventSearch('');
                  setPickedSourceKeys([]);
                }

                async function copyPeople() {
                  if (picked.length === 0 || !source) return;
                  setCopyingFromEvent(true);
                  try {
                    const updates = {};
                    const keys = [];
                    // Source keys carry identity — a real uid, or the email key
                    // useEvents auto-links on — so prefer them. A key already in
                    // use here used to be sidestepped by minting `<key>_a1b2`,
                    // which added a second row for someone already present;
                    // planMemberUpsert merges onto their row instead. Contact
                    // details come across, but role, RSVP, votes and sent-message
                    // stamps stay whatever this event already had.
                    const keyMap = {};
                    const working = { ...(event.members || {}) };
                    for (const p of picked) {
                      const { key, fields } = planMemberUpsert(working, { ...p, id: p.key }, { key: working[p.key] ? undefined : p.key });
                      Object.assign(updates, fields);
                      working[key] = {
                        ...(working[key] && typeof working[key] === 'object' ? working[key] : {}),
                        name: p.name || working[key]?.name || '',
                        email: p.email || working[key]?.email || '',
                        phone: p.phone || working[key]?.phone || '',
                      };
                      keyMap[p.key] = key;
                      if (!keys.includes(key)) keys.push(key);
                    }
                    // Keep couples paired, but only where both halves came over.
                    for (const p of picked) {
                      const partnerKey = p.plusOneOf && keyMap[p.plusOneOf];
                      if (partnerKey) updates[`members.${keyMap[p.key]}.plusOneOf`] = partnerKey;
                    }
                    updates.memberUids = arrayUnion(...keys);
                    await updateDoc(doc(db, 'events', eventId), updates);
                    const names = picked.map(p => p.name || p.email).filter(Boolean);
                    setResult({ type: 'success', message: `${picked.length} added from ${source.title || 'event'}: ${names.slice(0, 4).join(', ')}${names.length > 4 ? '…' : ''}` });
                    closePanel();
                  } catch (err) {
                    setResult({ type: 'error', message: `Couldn't copy guests: ${err.message || err}` });
                  }
                  setCopyingFromEvent(false);
                  setTimeout(() => setResult(null), 3500);
                }

                const rowBtn = { display: 'flex', alignItems: 'center', gap: '0.6rem', width: '100%', padding: '0.5rem 0.6rem', border: 'none', background: 'none', cursor: 'pointer', fontFamily: 'inherit', borderRadius: 'var(--radius-sm)', textAlign: 'left' };
                return (
                  <div style={{ marginTop: '0.75rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', padding: '0.75rem', background: 'var(--color-surface)' }}>
                    {!source ? (
                      <>
                        <div style={{ fontSize: '0.68rem', fontWeight: 600, textTransform: 'uppercase', color: 'var(--color-text-muted)', marginBottom: '0.5rem' }}>
                          Copy guests from which event?
                        </div>
                        {(candidates.length > 5 || term) && (
                          <input
                            type="text"
                            value={sourceEventSearch}
                            onChange={e => setSourceEventSearch(e.target.value)}
                            placeholder="Search events..."
                            autoFocus
                            style={{ width: '100%', padding: '0.5rem 0.75rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', fontSize: '0.88rem', fontFamily: 'inherit', marginBottom: '0.5rem', boxSizing: 'border-box' }}
                          />
                        )}
                        <div style={{ maxHeight: '220px', overflowY: 'auto' }}>
                          {candidates.length === 0 ? (
                            <p style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)', textAlign: 'center', margin: '0.5rem 0' }}>
                              {term ? 'No matching events' : 'No other events with guests yet'}
                            </p>
                          ) : candidates.map(e => (
                            <button
                              key={e.id}
                              onClick={() => {
                                setSourceEventId(e.id);
                                // Pre-tick everyone not already invited — copying
                                // the whole list is the usual intent.
                                setPickedSourceKeys(e._people.filter(p => !alreadyHere(p)).map(p => p.key));
                              }}
                              style={rowBtn}
                              onMouseEnter={ev => ev.currentTarget.style.background = 'var(--color-bg)'}
                              onMouseLeave={ev => ev.currentTarget.style.background = 'none'}
                            >
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ fontWeight: 600, fontSize: '0.85rem', color: 'var(--color-text)' }}>
                                  {e.title || 'Untitled event'}{e.cancelled ? ' (cancelled)' : ''}
                                </div>
                                <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>
                                  {e._date ? format(e._date, 'MMM d, yyyy') : 'Date TBD'} · {e._people.length} {e._people.length === 1 ? 'person' : 'people'}
                                </div>
                              </div>
                              <span style={{ fontSize: '0.75rem', color: 'var(--color-accent)', fontWeight: 600, flexShrink: 0 }}>Choose</span>
                            </button>
                          ))}
                        </div>
                      </>
                    ) : (
                      <>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.5rem' }}>
                          <div style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ fontSize: '0.68rem', fontWeight: 600, textTransform: 'uppercase', color: 'var(--color-text-muted)' }}>From</div>
                            <div style={{ fontWeight: 600, fontSize: '0.85rem', color: 'var(--color-text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{source.title || 'Untitled event'}</div>
                          </div>
                          <button
                            type="button"
                            onClick={() => { setSourceEventId(''); setPickedSourceKeys([]); }}
                            style={{ background: 'none', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-full)', padding: '0.2rem 0.6rem', fontSize: '0.72rem', color: 'var(--color-text-secondary)', cursor: 'pointer', fontFamily: 'inherit', flexShrink: 0 }}
                          >
                            Change
                          </button>
                        </div>
                        {alreadyCount > 0 && (
                          <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', marginBottom: '0.4rem' }}>
                            {alreadyCount} already invited here — not shown
                          </div>
                        )}
                        {copyable.length > 0 && (
                          <button
                            type="button"
                            onClick={() => setPickedSourceKeys(picked.length === copyable.length ? [] : copyable.map(p => p.key))}
                            style={{ background: 'none', border: 'none', color: 'var(--color-accent)', fontSize: '0.75rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', padding: '0 0 0.4rem' }}
                          >
                            {picked.length === copyable.length ? 'Clear all' : `Select all ${copyable.length}`}
                          </button>
                        )}
                        <div style={{ maxHeight: '200px', overflowY: 'auto' }}>
                          {copyable.length === 0 ? (
                            <p style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)', textAlign: 'center', margin: '0.5rem 0' }}>
                              Everyone from that event is already invited
                            </p>
                          ) : copyable.map(p => {
                            const on = pickedSourceKeys.includes(p.key);
                            return (
                              <label
                                key={p.key}
                                style={rowBtn}
                                onMouseEnter={ev => ev.currentTarget.style.background = 'var(--color-bg)'}
                                onMouseLeave={ev => ev.currentTarget.style.background = 'none'}
                              >
                                <input
                                  type="checkbox"
                                  checked={on}
                                  onChange={() => setPickedSourceKeys(prev => (on ? prev.filter(k => k !== p.key) : [...prev, p.key]))}
                                  style={{ width: '1rem', height: '1rem', accentColor: 'var(--color-accent)', flexShrink: 0, cursor: 'pointer' }}
                                />
                                <div style={{ width: '2rem', height: '2rem', borderRadius: '50%', background: 'var(--color-accent-light)', color: 'var(--color-accent)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontWeight: 700, fontSize: '0.82rem', flexShrink: 0 }}>
                                  {(p.name || p.email || '?')[0].toUpperCase()}
                                </div>
                                <div style={{ flex: 1, minWidth: 0 }}>
                                  <div style={{ fontWeight: 600, fontSize: '0.85rem', color: 'var(--color-text)' }}>{p.name || 'Unknown'}</div>
                                  {p.email && <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', overflow: 'hidden', textOverflow: 'ellipsis' }}>{p.email}</div>}
                                </div>
                              </label>
                            );
                          })}
                        </div>
                        {copyable.length > 0 && (
                          <button
                            type="button"
                            onClick={copyPeople}
                            disabled={picked.length === 0 || copyingFromEvent}
                            style={{ width: '100%', padding: '0.45rem', marginTop: '0.5rem', border: '1px solid var(--color-accent)', borderRadius: 'var(--radius-md)', background: picked.length === 0 ? 'var(--color-surface)' : 'var(--color-accent)', color: picked.length === 0 ? 'var(--color-text-muted)' : '#fff', fontSize: '0.82rem', fontWeight: 600, cursor: picked.length === 0 || copyingFromEvent ? 'default' : 'pointer', fontFamily: 'inherit', opacity: copyingFromEvent ? 0.7 : 1 }}
                          >
                            {copyingFromEvent ? 'Adding…' : `+ Add ${picked.length} ${picked.length === 1 ? 'person' : 'people'}`}
                          </button>
                        )}
                      </>
                    )}
                    <button onClick={closePanel} style={{ marginTop: '0.5rem', width: '100%', padding: '0.4rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', background: 'var(--color-surface)', color: 'var(--color-text-secondary)', fontSize: '0.82rem', cursor: 'pointer', fontFamily: 'inherit' }}>
                      {source ? 'Cancel' : 'Done'}
                    </button>
                  </div>
                );
              })() : (
                <button onClick={() => { setShowAddFromEvent(true); setShowAddFriend(false); }} style={addGuestBtnStyle}>
                  + Add from Another Event
                </button>
              )
            )}
          </div>

          <DatePoll
            entityType="events"
            entityId={eventId}
            stage={stage}
            canManage={isOwner}
            members={members}
            altRanges={Array.isArray(event.altRanges) ? event.altRanges : []}
            onAddAltRange={addAltRange}
            onRemoveAltRange={removeAltRange}
            onUpdateAltRange={updateAltRange}
            finalizedDates={finalizedDays}
            suggestFrom={normalizePollSeries(event.pollSeries) ? { window: event.pollWindow || null } : null}
            onEditDate={(opt) => {
              setEditingOptionId(opt.id);
              setFinalizeDate(opt.startDate || '');
              setFinalizeEndDate(opt.endDate || opt.startDate || '');
              setShowFinalize(true);
            }}
          />

          {isOwner && (
            <div className={styles.ownerActions}>
              <button className={styles.editBtn} onClick={toggleStage} style={{ background: stage === 'voting' ? 'var(--color-success-light)' : 'var(--color-warning-light)', borderColor: stage === 'voting' ? 'var(--color-success)' : 'var(--color-warning)', color: stage === 'voting' ? 'var(--color-success)' : 'var(--color-warning)' }}>
                {stage === 'voting' ? '✓ Finalize Dates' : '↩ Reopen Voting'}
              </button>
              {stage === 'finalized' && tripPlanning && (
                <button
                  className={styles.editBtn}
                  onClick={() => updateEvent(eventId, { itineraryComplete: !event.itineraryComplete })}
                  style={{
                    background: event.itineraryComplete ? 'var(--color-success-light)' : 'var(--color-surface-alt)',
                    borderColor: event.itineraryComplete ? 'var(--color-success)' : 'var(--color-border)',
                    color: event.itineraryComplete ? 'var(--color-success)' : 'var(--color-text-secondary)',
                  }}
                >
                  {event.itineraryComplete ? '✓ Itinerary Completed' : '📝 Mark Itinerary Complete'}
                </button>
              )}
              {stage === 'finalized' && tripPlanning && (
                <button
                  className={styles.editBtn}
                  onClick={() => updateEvent(eventId, { travelBooked: !event.travelBooked })}
                  style={{
                    background: event.travelBooked ? 'var(--color-success-light)' : 'var(--color-surface-alt)',
                    borderColor: event.travelBooked ? 'var(--color-success)' : 'var(--color-border)',
                    color: event.travelBooked ? 'var(--color-success)' : 'var(--color-text-secondary)',
                  }}
                >
                  {event.travelBooked ? '✓ Travel & Lodging Booked' : '✈ Mark Travel Booked'}
                </button>
              )}
              {stage === 'voting' && (() => {
                const nonResponders = members.filter(([uid, m]) => uid !== user?.uid && !['yes', 'maybe', 'no'].includes(m.rsvp) && m.email && !isHiddenFrom(event, m.email));
                if (nonResponders.length === 0) return null;
                return (
                  <button className={styles.editBtn} disabled={reminderSending} onClick={async () => {
                    const dateStr = event.date ? formatWhen(event, new Date(event.date.seconds ? event.date.seconds * 1000 : event.date), 'EEEE, MMMM d, yyyy') : '';
                    const pollLink = `${WEB_ORIGIN}/poll/${eventId}?name=Friend`;
                    setReminderSending(true);
                    try {
                      const res = await fetch('/api/send-reminder', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({
                          recipients: nonResponders.map(([uid, m]) => ({ name: m.name, email: m.email, pollLink: pinnedPollUrl(uid, m) })),
                          fromName: user?.displayName || 'Someone',
                          eventTitle: event.title,
                          eventDate: dateStr,
                          eventLocation: event.location || '',
                          pollLink,
                          reminderNumber: 1,
                        }),
                      });
                      const data = await res.json();
                      if (data.sent > 0) {
                        // Mark reminded members as emailed
                        const updates = {};
                        nonResponders.forEach(([uid]) => {
                          updates[`members.${uid}.emailed`] = new Date().toISOString();
                        });
                        if (Object.keys(updates).length > 0) updateEvent(eventId, updates);
                      }
                      setResult({ type: data.sent > 0 ? 'success' : 'error', message: data.sent > 0 ? `Reminder sent to ${data.sent} of ${data.total} non-responder${data.total !== 1 ? 's' : ''}!` : (data.message || 'Failed to send reminders') });
                    } catch (err) {
                      setResult({ type: 'error', message: err.message });
                    }
                    setReminderSending(false);
                    setTimeout(() => setResult(null), 5000);
                  }} style={{ background: '#FEF3C7', borderColor: '#F59E0B', color: '#92400E' }}>
                    {reminderSending ? 'Sending...' : `📧 Remind Non-Responders (${nonResponders.length})`}
                  </button>
                );
              })()}
              <button
                className={styles.editBtn}
                onClick={() => setStatusOpen((v) => !v)}
                style={{ background: '#EEF2FF', borderColor: '#6366F1', color: '#3730A3' }}
              >📊 Email Status Update</button>
              <button
                className={styles.editBtn}
                onClick={() => setHideOpen((v) => !v)}
                aria-expanded={hideOpen}
              >🙈 Hide from…{(event.hiddenFrom || []).length > 0 ? ` (${(event.hiddenFrom || []).length})` : ''}</button>
              {hideOpen && (
                <div className={styles.hidePanel}>
                  <div className={styles.hideHead}>Hide this event from</div>
                  <p className={styles.hideNote}>
                    They won&rsquo;t see it on their dashboard, plans or calendar, the page says
                    &ldquo;Event not found&rdquo; if they open the link, and the reminder emails skip them.
                    It stays on their guest list for you.
                  </p>
                  {hiddenPeople(event).length > 0 && (
                    <ul className={styles.hideList}>
                      {hiddenPeople(event).map((p0) => (
                        <li key={p0.email}>
                          <span>{p0.name ? `${p0.name} — ${p0.email}` : p0.email}</span>
                          <button type="button" className={styles.editBtn} onClick={() => unhideFrom(p0.email)}>Unhide</button>
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className={styles.hideAdd}>
                    <select
                      className={styles.hideSelect}
                      aria-label="Someone on the guest list"
                      value=""
                      onChange={(e) => { if (e.target.value) hideFrom(e.target.value); }}
                    >
                      <option value="">Someone on the guest list…</option>
                      {members
                        .filter(([, m]) => m.email && !isHiddenFrom(event, m.email) && cleanEmail(m.email) !== cleanEmail(user?.email))
                        .map(([uid, m]) => <option key={uid} value={m.email}>{m.name || m.email}</option>)}
                    </select>
                    <input
                      className={styles.hideInput}
                      type="email"
                      value={hideDraft}
                      placeholder="or an email address"
                      aria-label="Email address to hide this event from"
                      onChange={(e) => setHideDraft(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); hideFrom(hideDraft); } }}
                    />
                    <button type="button" className={styles.editBtn} disabled={!hideDraft.includes('@')} onClick={() => hideFrom(hideDraft)}>Hide</button>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Where the vote stands, mailed out. The summary itself is built
              server-side from the event, so it always matches this page. */}
          {statusOpen && (() => {
            const withEmail = members.filter(([, m]) => m.email && !m.skipVote);
            const mine = user?.email ? [{ name: user.displayName || 'You', email: user.email }] : [];
            const recipients = statusScope === 'all'
              ? withEmail.map(([, m]) => ({ name: m.name, email: m.email }))
              : mine;
            const radio = (value, label, hint) => (
              <label key={value} style={{ display: 'flex', gap: '0.5rem', alignItems: 'flex-start', cursor: 'pointer', fontSize: '0.85rem' }}>
                <input
                  type="radio"
                  name="status-scope"
                  checked={statusScope === value}
                  onChange={() => setStatusScope(value)}
                  style={{ marginTop: '0.2rem' }}
                />
                <span>
                  <span style={{ fontWeight: 600, color: 'var(--color-text)' }}>{label}</span>
                  <span style={{ display: 'block', color: 'var(--color-text-muted)', fontSize: '0.78rem' }}>{hint}</span>
                </span>
              </label>
            );
            return (
              <div style={{ margin: '0.75rem 0', padding: '0.9rem 1rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', background: 'var(--color-surface)' }}>
                <div style={{ fontSize: '0.78rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--color-text-muted)', marginBottom: '0.5rem' }}>
                  Email a status update
                </div>
                <p style={{ margin: '0 0 0.7rem', fontSize: '0.82rem', color: 'var(--color-text-secondary)' }}>
                  Every date on the table with its Works / Maybe / No tally, which one is leading, and who still owes a vote.
                </p>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem', marginBottom: '0.8rem' }}>
                  {radio('me', 'Just me', user?.email ? `A copy to ${user.email}` : 'No email on your account')}
                  {radio('all', `Everyone on the poll (${withEmail.length})`, withEmail.length === 0 ? 'Nobody here has an email address' : withEmail.map(([, m]) => m.name || m.email).join(', '))}
                </div>
                <div style={{ display: 'flex', gap: '0.5rem', alignItems: 'center' }}>
                  <button
                    className={styles.editBtn}
                    disabled={statusSending || recipients.length === 0}
                    style={{ background: 'var(--color-accent)', borderColor: 'var(--color-accent)', color: '#fff', opacity: recipients.length === 0 ? 0.5 : 1 }}
                    onClick={async () => {
                      setStatusSending(true);
                      try {
                        const res = await fetch('/api/voting-status', {
                          method: 'POST',
                          headers: { 'Content-Type': 'application/json' },
                          body: JSON.stringify({ eventId, recipients, fromName: user?.displayName || user?.email || '' }),
                        });
                        const data = await res.json();
                        setResult(data.sent > 0
                          ? { type: 'success', message: `Status update sent to ${data.sent} of ${data.total}.` }
                          : { type: 'error', message: data.message || data.error || 'Could not send the update.' });
                        if (data.sent > 0) setStatusOpen(false);
                      } catch (err) {
                        setResult({ type: 'error', message: err.message });
                      }
                      setStatusSending(false);
                      setTimeout(() => setResult(null), 6000);
                    }}
                  >
                    {statusSending ? 'Sending…' : `Send to ${recipients.length || 'no one'}`}
                  </button>
                  <button className={styles.editBtn} onClick={() => setStatusOpen(false)}>Cancel</button>
                </div>
              </div>
            );
          })()}

          {/* Boat Day — owner only, and only once it is switched on. Turning it
              on is a tick in the Edit form; an event that doesn't use it
              shouldn't carry an offer for it at the bottom of the page. */}
          {isOwner && event.boatDay?.enabled && (() => {
            const bd = event.boatDay || {};
            const enabled = !!bd.enabled;
            // Boat Day is multi-day, so "aboard" means everyone sailing on any of
            // its days, counted once.
            const boatCrew = boatRosterUnion(bd, dateKeyOf(event.date));
            const aboard = boatCrew.length;
            const boatUrl = `${WEB_ORIGIN}/boat/${eventId}?name=Friend`;
            // Guest lists come from this owner's private Friends, tied to a host by
            // the contact's "guest of" value. Published onto the event so whoever
            // opens the public link (who can't read Friends) still sees them.
            const guestSuggestions = buildBoatSuggestions(friends);
            const guestTotal = Object.values(guestSuggestions).reduce((n, a) => n + a.length, 0);

            // People currently aboard (the boat roster) who aren't yet on the poll.
            // Matched to a Friend by name so we reuse the same member key/contact
            // info the "+ Add Friends" flow uses, keeping dedup consistent.
            const roster = boatCrew;
            const existingNames = new Set(members.map(([, m]) => (m.name || '').trim().toLowerCase()).filter(Boolean));
            const importableGuests = roster.filter(r => (r.name || '').trim() && !existingNames.has(r.name.trim().toLowerCase()));
            async function importBoatGuests() {
              if (importableGuests.length === 0) return;
              const preview = importableGuests.map(r => r.name.trim()).slice(0, 6).join(', ');
              if (!window.confirm(`Add ${importableGuests.length} boat guest${importableGuests.length !== 1 ? 's' : ''} to the poll?\n\n${preview}${importableGuests.length > 6 ? '…' : ''}`)) return;
              const updates = {};
              const keys = [];
              const added = [];
              // Whether someone is already a real poll member (by email or name),
              // matching the "+ Add Friends" dedup so we don't re-add partners.
              const memberEmails = new Set(members.map(([, m]) => (m.email || '').toLowerCase()).filter(Boolean));
              const memberNames = new Set(members.map(([, m]) => (m.name || '').trim().toLowerCase()).filter(Boolean));
              const alreadyMember = (name, email) =>
                (email && memberEmails.has(email.toLowerCase())) || (name && memberNames.has(name.trim().toLowerCase()));
              // Find this person's row or create one. This used to mint a
              // suffixed key (`<key>_a1b2`) whenever the natural key was already
              // taken, which manufactured exactly the duplicate rows it was
              // trying to avoid; planMemberUpsert merges onto the existing row
              // instead, filling gaps without touching what's already set.
              const working = { ...(event.members || {}) };
              const ensureMember = (name, email, phone, id, plusOneOf) => {
                const { key, isNew, fields } = planMemberUpsert(
                  working,
                  { name, email, phone, id },
                  { extra: plusOneOf ? { plusOneOf } : undefined },
                );
                Object.assign(updates, fields);
                working[key] = {
                  ...(working[key] && typeof working[key] === 'object' ? working[key] : {}),
                  name: name || working[key]?.name || '',
                  email: email || working[key]?.email || '',
                  phone: phone || working[key]?.phone || '',
                };
                if (!keys.includes(key)) keys.push(key);
                if (isNew && name) added.push(name);
                return key;
              };
              for (const r of importableGuests) {
                const name = r.name.trim();
                const friend = friends.find(f => (f.name || '').trim().toLowerCase() === name.toLowerCase());
                const key = ensureMember(name, friend?.email, friend?.phone, friend?.id || r.id);
                if (!friend) continue;
                // Couple linking (mirrors + Add Friends): pull in the friend's linked
                // partner and any friends who link to them, with a mutual plusOneOf
                // so they cluster as a couple and inherit each other's "assumed yes".
                const linked = friend.linkedTo ? friends.find(x => x.id === friend.linkedTo) : null;
                if (linked && !alreadyMember(linked.name, linked.email)) {
                  const linkedKey = ensureMember(linked.name, linked.email, linked.phone, linked.id, key);
                  updates[`members.${key}.plusOneOf`] = linkedKey;
                }
                for (const rl of friends.filter(x => x.linkedTo === friend.id && !alreadyMember(x.name, x.email))) {
                  ensureMember(rl.name, rl.email, rl.phone, rl.id, key);
                }
              }
              if (keys.length === 0) return;
              updates.memberUids = arrayUnion(...keys);
              try {
                await updateDoc(doc(db, 'events', eventId), updates);
                setResult(added.length === 0
                  ? { type: 'success', message: 'Everyone aboard was already on the poll.' }
                  : { type: 'success', message: `${added.length} boat guest${added.length !== 1 ? 's' : ''} added to poll: ${added.slice(0, 4).join(', ')}${added.length > 4 ? '…' : ''}` });
              } catch (e) {
                setResult({ type: 'error', message: `Couldn't import boat guests: ${e.message || e}` });
              }
              setTimeout(() => setResult(null), 3500);
            }

            return (
              <div style={{
                marginTop: '1rem',
                padding: '1rem',
                background: enabled ? '#F0F9FF' : 'var(--color-surface)',
                border: `1px solid ${enabled ? '#0EA5E9' : 'var(--color-border)'}`,
                borderRadius: 'var(--radius-lg)',
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                  <div>
                    <div style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--color-text)' }}>
                      ⛵ Boat Day
                    </div>
                    <div style={{ fontSize: '0.75rem', color: enabled ? '#0369A1' : 'var(--color-text-muted)', marginTop: '0.15rem' }}>
                      {enabled
                        ? `${aboard} aboard across the fleet · manage on the Boat tab`
                        : `Add a boat-day roster (${BOAT_NAME}, The Islander + Kyle's & Nick's boats) anyone can add to`}
                    </div>
                  </div>
                  <button
                    onClick={() => updateEvent(eventId, {
                      'boatDay.enabled': !enabled,
                      // Preserve the roster across a disable/re-enable.
                      ...(Array.isArray(bd.roster) ? {} : { 'boatDay.roster': [] }),
                      // Publish guest lists on enable so they're there from the start.
                      ...(!enabled ? { 'boatDay.suggestions': guestSuggestions } : {}),
                    })}
                    style={{
                      flex: 'none',
                      padding: '0.4rem 1rem',
                      border: 'none',
                      borderRadius: 'var(--radius-full)',
                      background: enabled ? '#DC2626' : '#0EA5E9',
                      color: '#fff',
                      fontSize: '0.78rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                      fontFamily: 'inherit',
                    }}
                  >
                    {enabled ? 'Disable' : 'Enable Boat Day'}
                  </button>
                </div>

                {enabled && (
                  <div style={{ marginTop: '0.75rem', display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
                    <button
                      onClick={() => {
                        const fromName = user?.displayName || 'Someone';
                        navigator.clipboard.writeText(`${fromName} is planning a boat day on ${BOAT_NAME} for ${event.title}. Add your people here: ${boatUrl}`);
                        setBoatCopied(true);
                        setTimeout(() => setBoatCopied(false), 2000);
                      }}
                      style={{
                        padding: '0.4rem 0.9rem',
                        border: '1px solid #0EA5E9',
                        borderRadius: 'var(--radius-full)',
                        background: 'transparent',
                        color: '#0369A1',
                        fontSize: '0.75rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                        fontFamily: 'inherit',
                      }}
                    >
                      {boatCopied ? '✓ Copied!' : '🔗 Copy boat link'}
                    </button>
                    <button
                      onClick={() => {
                        updateEvent(eventId, { 'boatDay.suggestions': guestSuggestions });
                        setBoatSynced(true);
                        setTimeout(() => setBoatSynced(false), 2000);
                      }}
                      title="Rebuild each host's guest chips from your Friends (by their “guest of” value)"
                      style={{
                        padding: '0.4rem 0.9rem',
                        border: '1px solid var(--color-border)',
                        borderRadius: 'var(--radius-full)',
                        background: 'transparent',
                        color: 'var(--color-text-secondary)',
                        fontSize: '0.75rem',
                        fontWeight: 600,
                        cursor: 'pointer',
                        fontFamily: 'inherit',
                      }}
                    >
                      {boatSynced ? '✓ Updated' : `↻ Update guest lists (${guestTotal})`}
                    </button>
                    {importableGuests.length > 0 && (
                      <button
                        onClick={importBoatGuests}
                        title="Add everyone currently aboard the boat as guests on this date poll"
                        style={{
                          padding: '0.4rem 0.9rem',
                          border: 'none',
                          borderRadius: 'var(--radius-full)',
                          background: '#0EA5E9',
                          color: '#fff',
                          fontSize: '0.75rem',
                          fontWeight: 600,
                          cursor: 'pointer',
                          fontFamily: 'inherit',
                        }}
                      >
                        ⛵ Add {importableGuests.length} boat guest{importableGuests.length !== 1 ? 's' : ''} to poll
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })()}

          {/* Key Considerations — owner only.

              The tab used to be on every event, and "what do I want out of this
              and what will I do to get it" is a question you ask of a wedding
              or a week away, not of a Tuesday dinner. So it is opt-in per
              event, the same shape as Boat Day above.

              Turning it off hides the tab, not the writing: the considerations
              stay on the event and come back with it. The button is held shut
              while any are written down all the same, so nobody hides their own
              notes without meaning to. */}
          {isOwner && keyConsiderationsOn && (() => {
            const on = keyConsiderationsOn;
            const count = (event.keyConsiderations || []).filter(k => k?.want || k?.action).length;
            return (
              <div style={{
                marginTop: '1rem',
                padding: '1rem',
                background: on ? '#F5F3FF' : 'var(--color-surface)',
                border: `1px solid ${on ? '#8B5CF6' : 'var(--color-border)'}`,
                borderRadius: 'var(--radius-lg)',
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem' }}>
                  <div>
                    <div style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--color-text)' }}>
                      🎯 Key Considerations
                    </div>
                    <div style={{ fontSize: '0.75rem', color: on ? '#6D28D9' : 'var(--color-text-muted)', marginTop: '0.15rem' }}>
                      {on
                        ? `${count || 'No'} ${count === 1 ? 'consideration' : 'considerations'} written down · manage on the tab`
                        : 'Add a tab for what you want out of this event, and what you’ll do to get it'}
                    </div>
                  </div>
                  <button
                    onClick={() => updateEvent(eventId, { keyConsiderationsEnabled: !on })}
                    disabled={on && count > 0}
                    title={on && count > 0
                      ? 'Clear the considerations on the tab first — turning it off would hide them'
                      : undefined}
                    style={{
                      flex: 'none',
                      padding: '0.4rem 1rem',
                      border: 'none',
                      borderRadius: 'var(--radius-full)',
                      background: on ? '#DC2626' : '#8B5CF6',
                      color: '#fff',
                      fontSize: '0.78rem',
                      fontWeight: 600,
                      cursor: on && count > 0 ? 'not-allowed' : 'pointer',
                      opacity: on && count > 0 ? 0.5 : 1,
                      fontFamily: 'inherit',
                    }}
                  >
                    {on ? 'Disable' : 'Enable Key Considerations'}
                  </button>
                </div>
              </div>
            );
          })()}

          {/* Auto-reminder schedule — owner only, voting stage */}
          {isOwner && stage === 'voting' && (() => {
            const ar = event.autoReminders || {};
            const enabled = !!ar.enabled;
            const intervals = ar.intervals || DEFAULT_REMINDER_INTERVALS;
            // Reminders go to anyone with a date still unanswered (lib/autoReminders.js).
            const nonVoterCount = members.filter(([uid, m]) => uid !== user?.uid && !m.skipVote && m.email && hasMissingAnswers(uid, openOptions)).length;

            return (
              <div id="event-email-reminders" style={{
                marginTop: '1rem',
                padding: '1rem',
                background: enabled ? '#EEF2FF' : 'var(--color-surface)',
                border: `1px solid ${enabled ? '#6366F1' : 'var(--color-border)'}`,
                borderRadius: 'var(--radius-lg)',
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: enabled ? '0.75rem' : 0 }}>
                  <div>
                    <div style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--color-text)' }}>
                      📧 Automatic Email Reminders
                    </div>
                    {!enabled && <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginTop: '0.15rem' }}>
                      Send scheduled reminders to {nonVoterCount} {nonVoterCount !== 1 ? 'people' : 'person'} with dates unanswered
                    </div>}
                  </div>
                  <button
                    onClick={() => {
                      if (enabled) {
                        updateEvent(eventId, { autoReminders: { enabled: false, intervals, startedAt: ar.startedAt || '' } });
                      } else {
                        updateEvent(eventId, { autoReminders: { enabled: true, intervals, startedAt: new Date().toISOString() } });
                      }
                    }}
                    style={{
                      padding: '0.4rem 1rem',
                      border: 'none',
                      borderRadius: 'var(--radius-full)',
                      background: enabled ? '#DC2626' : '#6366F1',
                      color: '#fff',
                      fontSize: '0.78rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                      fontFamily: 'inherit',
                    }}
                  >
                    {enabled ? 'Stop Reminders' : 'Enable'}
                  </button>
                </div>

                {enabled && (
                  <>
                    <div style={{ fontSize: '0.72rem', color: '#6366F1', fontWeight: 500, marginBottom: '0.65rem' }}>
                      {ar.startedAt
                        ? <>Active since {new Date(ar.startedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} · {nonVoterCount} {nonVoterCount !== 1 ? 'people' : 'person'} with dates unanswered · checked daily</>
                        : <>Waiting to start · the countdown begins once the poll has dates and guests with emails</>}
                    </div>
                    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                      {[0, 1, 2].map(i => (
                        <div key={i} style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                          <span style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--color-text-secondary)' }}>
                            {i === 0 ? '1st' : i === 1 ? '2nd' : '3rd'}:
                          </span>
                          <input
                            type="number"
                            min={1}
                            max={90}
                            value={intervals[i] || ''}
                            onChange={e => {
                              const next = [...intervals];
                              next[i] = parseInt(e.target.value) || 0;
                              updateEvent(eventId, { 'autoReminders.intervals': next });
                            }}
                            style={{
                              width: '50px',
                              padding: '0.3rem 0.4rem',
                              border: '1px solid var(--color-border)',
                              borderRadius: 'var(--radius-md)',
                              fontSize: '0.82rem',
                              fontFamily: 'inherit',
                              textAlign: 'center',
                              outline: 'none',
                            }}
                          />
                          <span style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>days</span>
                        </div>
                      ))}
                    </div>
                    <div style={{ fontSize: '0.68rem', color: 'var(--color-text-muted)', marginTop: '0.5rem' }}>
                      Reminders sent to non-voters X days after {ar.startedAt ? 'enabling' : 'the countdown starts'}. Members who vote are automatically skipped.
                    </div>
                  </>
                )}
              </div>
            );
          })()}

          {/* Before-the-event reminders to the yeses and maybes — owner only, once a date is set */}
          {isOwner && stage === 'finalized' && !event.cancelled && event.eventReminders?.enabled && (() => {
            const er = event.eventReminders || {};
            const enabled = !!er.enabled;
            const days = Array.isArray(er.daysBefore) ? er.daysBefore : DEFAULT_EVENT_REMINDER_DAYS;
            // Same reading as api/check-reminders.js, so the count is who'll actually get it.
            const recipients = eventReminderRecipients(event, allDateOptions);
            const schedule = eventReminderSchedule({ ...event, eventReminders: { daysBefore: days } });
            const alreadySent = recipients.filter(([, m]) => eventRemindersSentFor(event, m) > 0).length;
            const dayLabel = (ymd) => new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
            const peopleWord = (n) => `${n} ${n !== 1 ? 'people' : 'person'}`;

            return (
              <div id="event-email-reminders" style={{
                marginTop: '1rem',
                padding: '1rem',
                background: enabled ? '#EEF2FF' : 'var(--color-surface)',
                border: `1px solid ${enabled ? '#6366F1' : 'var(--color-border)'}`,
                borderRadius: 'var(--radius-lg)',
              }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: enabled ? '0.75rem' : 0 }}>
                  <div>
                    <div style={{ fontSize: '0.85rem', fontWeight: 700, color: 'var(--color-text)' }}>
                      📧 Event Reminder Emails
                    </div>
                    {!enabled && <div style={{ fontSize: '0.75rem', color: 'var(--color-text-muted)', marginTop: '0.15rem' }}>
                      Email the {peopleWord(recipients.length)} who said yes or maybe before the event
                    </div>}
                  </div>
                  <button
                    onClick={() => updateEvent(eventId, { eventReminders: { enabled: !enabled, daysBefore: days } })}
                    style={{
                      padding: '0.4rem 1rem',
                      border: 'none',
                      borderRadius: 'var(--radius-full)',
                      background: enabled ? '#DC2626' : '#6366F1',
                      color: '#fff',
                      fontSize: '0.78rem',
                      fontWeight: 600,
                      cursor: 'pointer',
                      fontFamily: 'inherit',
                    }}
                  >
                    {enabled ? 'Stop Reminders' : 'Enable'}
                  </button>
                </div>

                {enabled && (
                  <>
                    <div style={{ fontSize: '0.72rem', color: '#6366F1', fontWeight: 500, marginBottom: '0.65rem' }}>
                      {peopleWord(recipients.length)} said yes or maybe and have an email{alreadySent > 0 ? ` · ${alreadySent} already reminded` : ''} · checked daily
                    </div>
                    <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                      {[0, 1].map(i => (
                        <div key={i} style={{ display: 'flex', alignItems: 'center', gap: '0.35rem' }}>
                          <span style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--color-text-secondary)' }}>
                            {i === 0 ? '1st' : '2nd'}:
                          </span>
                          <input
                            type="number"
                            min={0}
                            max={90}
                            value={days[i] ?? ''}
                            onChange={e => {
                              const next = [...days];
                              next[i] = parseInt(e.target.value) || 0;
                              updateEvent(eventId, { 'eventReminders.daysBefore': next });
                            }}
                            style={{
                              width: '50px',
                              padding: '0.3rem 0.4rem',
                              border: '1px solid var(--color-border)',
                              borderRadius: 'var(--radius-md)',
                              fontSize: '0.82rem',
                              fontFamily: 'inherit',
                              textAlign: 'center',
                              outline: 'none',
                            }}
                          />
                          <span style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>days before</span>
                        </div>
                      ))}
                    </div>
                    {schedule.length > 0 && (
                      <div style={{ fontSize: '0.72rem', color: 'var(--color-text-secondary)', marginTop: '0.5rem' }}>
                        Sends {schedule.map(s => `${dayLabel(s.day)}${s.past ? ' (passed)' : ''}`).join(' and ')}
                      </div>
                    )}
                    <div style={{ fontSize: '0.68rem', color: 'var(--color-text-muted)', marginTop: '0.35rem' }}>
                      Goes to everyone marked Going, RSVP'd yes or maybe, or who voted yes or maybe. Anyone who says they can't make it is skipped. Change the date and the reminders reset.
                    </div>
                  </>
                )}
              </div>
            );
          })()}
        </div>
      )}

      {activeTab === 'secretsanta' && isOwner && secretSantaEnabled(event) && !event.cancelled && (
        <div className={styles.content}>
          <SecretSantaPanels
            event={event}
            eventId={eventId}
            user={user}
            friends={friends}
            onOpenHistory={() => setActiveTab('santa')}
            year={event.occurrenceYear ?? date.getFullYear()}
            date={event.dateTBD ? null : date}
          />
        </div>
      )}

      {activeTab === 'gifts' && isAppOwner && secretSantaEnabled(event) && (
        <div className={styles.content}>
          <GiftsTab event={event} eventId={eventId} user={user} friends={friends} year={event.occurrenceYear ?? date.getFullYear()} />
        </div>
      )}

      {activeTab === 'ideas' && (isOwner || isAppOwner) && secretSantaEnabled(event) && (
        <div className={styles.content}>
          <GiftIdeasTab user={user} />
        </div>
      )}

      {activeTab === 'santa' && (isOwner || isAppOwner) && secretSantaEnabled(event) && (
        <div className={styles.content}>
          <SecretSantaHistoryTab event={event} eventId={eventId} user={user} friends={friends} year={event.occurrenceYear ?? date.getFullYear()} />
        </div>
      )}

      {activeTab === 'wishlists' && secretSantaEnabled(event) && !event.cancelled && (
        <div className={styles.content}>
          <WishlistsTab event={event} eventId={eventId} user={user} />
        </div>
      )}

      {activeTab === 'itinerary' && (
        <Itinerary
          event={event}
          canEdit={isOwner || event.members?.[user?.uid]?.role === 'editor'}
          onSave={async (data) => { await updateEvent(eventId, data); }}
          onTripSummary={setTripSummary}
          onOpenDay={openDay}
        />
      )}

      {activeTab === 'day' && (
        <DayView event={event} />
      )}

      {activeTab === 'boat' && (
        <BoatDay
          event={event}
          eventId={eventId}
          viewerId={user?.uid}
          viewerName={event.members?.[user?.uid]?.name || user?.displayName || 'You'}
          isOwner={isOwner}
        />
      )}

      {/* Meals. Everything about food in one place: the menu you set, the link
          you send, a table of who is having what, and the totals in bullets —
          which is the bit you actually read out to whoever is cooking. Only
          people who are a yes or a maybe appear; you order for the people who
          are coming, not for the list you started with. */}
      {activeTab === 'meals' && (() => {
        const summary = summarizeOrders(event, event.foodMenu, voteStats);
        const saveMenu = (patch) => updateEvent(eventId, { foodMenu: { ...mealMenu, ...patch } });
        const tally = tallyText(summary);
        const th = { padding: '0.5rem 0.7rem', textAlign: 'left', fontSize: '0.68rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--color-text-muted)', borderBottom: '2px solid var(--color-border)' };
        const td = { padding: '0.45rem 0.7rem', fontSize: '0.88rem', borderBottom: '1px solid var(--color-border-light, var(--color-border))' };
        return (
          <div className={styles.content}>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap', marginBottom: '0.85rem' }}>
              <h3 className={styles.sectionTitle} style={{ margin: 0 }}>🍽 Meals</h3>
              {mealMenu.enabled && summary.total > 0 && (
                <span style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
                  {summary.orderedCount} / {summary.total} ordered
                </span>
              )}
              {canManageMembers && (
                <label style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: '0.4rem', fontSize: '0.8rem', cursor: 'pointer', color: 'var(--color-text-secondary)' }}>
                  <input type="checkbox" checked={mealMenu.enabled} onChange={(e) => saveMenu({ enabled: e.target.checked })} />
                  Taking orders
                </label>
              )}
            </div>

            {!mealMenu.enabled ? (
              <p style={{ fontSize: '0.9rem', color: 'var(--color-text-muted)', margin: 0 }}>
                Turn this on to set a menu and get an order link you can text once the date is settled.
              </p>
            ) : (
              <>
                {canManageMembers && (
                  <div style={{ padding: '0.75rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', background: 'var(--color-surface)', marginBottom: '0.85rem' }}>
                    <input
                      value={mealMenu.prompt === DEFAULT_PROMPT ? '' : mealMenu.prompt}
                      placeholder={DEFAULT_PROMPT}
                      onChange={(e) => saveMenu({ prompt: e.target.value })}
                      style={{ width: '100%', boxSizing: 'border-box', padding: '0.4rem 0.55rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', fontSize: '0.9rem', fontWeight: 600, fontFamily: 'inherit', marginBottom: '0.5rem' }}
                      aria-label="Question guests are asked"
                    />
                    {mealMenu.options.map((o, i) => (
                      <div key={o.id} style={{ display: 'flex', gap: '0.4rem', alignItems: 'center', marginBottom: '0.35rem' }}>
                        <input
                          value={o.label}
                          placeholder="Menu option"
                          onChange={(e) => saveMenu({ options: mealMenu.options.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })}
                          style={{ flex: 1, minWidth: 0, padding: '0.35rem 0.5rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', fontSize: '0.85rem', fontFamily: 'inherit' }}
                          aria-label={`Option ${i + 1}`}
                        />
                        <button
                          className={styles.deleteBtn}
                          onClick={() => saveMenu({ options: mealMenu.options.filter((_, j) => j !== i) })}
                          title="Remove this option"
                          aria-label={`Remove ${o.label || 'option'}`}
                        >×</button>
                      </div>
                    ))}
                    <button
                      className={styles.editBtn}
                      onClick={() => saveMenu({ options: [...mealMenu.options, { id: newOptionId(), label: '' }] })}
                      style={{ fontSize: '0.8rem' }}
                    >+ Add option</button>
                    <span style={{ marginLeft: '0.6rem', fontSize: '0.75rem', color: 'var(--color-text-muted)' }}>
                      Guests pick one of these. You can type anything into the table below.
                    </span>
                  </div>
                )}

                {canManageMembers && (() => {
                  const dateStr = formatWhen(event, date, 'EEEE, MMMM d');
                  const msg = event.dateTBD
                    ? `Food for ${event.title} — what do you want? Order here: ${foodUrl}`
                    : `We're on for ${event.title}${event.location ? ` at ${event.location}` : ''} on ${dateStr}. What do you want to eat?\n\nOrder here: ${foodUrl}`;
                  const eatersWithPhone = members.filter(([uid, m]) => uid !== user?.uid && m.phone && summary.rows.some(r => r.key === uid));
                  const yetToOrder = eatersWithPhone.filter(([uid, m]) => !foodEntry(uid, m)[0]).length;
                  return (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap', marginBottom: '0.85rem' }}>
                      <span style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--color-text-secondary)' }}>Order link</span>
                      <code style={{ flex: '1 1 12rem', minWidth: 0, fontSize: '0.7rem', color: 'var(--color-text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{foodUrl}</code>
                      <button
                        className={styles.editBtn}
                        style={{ fontSize: '0.75rem' }}
                        onClick={() => { navigator.clipboard?.writeText(foodUrl); setResult({ type: 'success', message: 'Order link copied.' }); setTimeout(() => setResult(null), 3000); }}
                      >Copy link</button>
                      {eatersWithPhone.length > 0 && (
                        <button
                          className={styles.editBtn}
                          style={{ fontSize: '0.75rem' }}
                          onClick={() => { setActiveTab('details'); openTextDraft(msg, 'eating'); }}
                        >💬 Text everyone eating ({eatersWithPhone.length})</button>
                      )}
                      {yetToOrder > 0 && yetToOrder < eatersWithPhone.length && (
                        <button
                          className={styles.editBtn}
                          style={{ fontSize: '0.75rem' }}
                          onClick={() => { setActiveTab('details'); openTextDraft(msg, 'noorder'); }}
                        >💬 Text who hasn’t ordered ({yetToOrder})</button>
                      )}
                    </div>
                  );
                })()}

                {summary.rows.length === 0 ? (
                  <p style={{ fontSize: '0.9rem', color: 'var(--color-text-muted)' }}>
                    Nobody is down for the date yet. Once people vote yes or maybe on the poll they show up here.
                  </p>
                ) : (
                  <>
                    <div style={{ overflowX: 'auto', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)' }}>
                      <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                        <thead>
                          <tr><th style={th}>Person</th><th style={th}>Meal</th></tr>
                        </thead>
                        <tbody>
                          {summary.rows.map((r) => (
                            <tr key={r.key}>
                              <td style={{ ...td, fontWeight: 600 }}>{r.name}</td>
                              <td style={td}>
                                {canManageMembers ? (
                                  // Type-or-pick: the menu shows as suggestions,
                                  // but the box takes anything. Held locally
                                  // while it is being typed, written on blur or
                                  // Enter — bound straight to the snapshot, a
                                  // keystroke can land after the next one and
                                  // eat it.
                                  <input
                                    list={`meal-options-${eventId}`}
                                    value={mealDrafts[r.key] ?? (r.inherited ? '' : r.label)}
                                    placeholder={r.inherited ? `↳ ${r.label} (same as their host)` : 'Type or pick a meal'}
                                    onChange={(e) => setMealDrafts(prev => ({ ...prev, [r.key]: e.target.value }))}
                                    onBlur={(e) => { if (mealDrafts[r.key] !== undefined) commitMeal(r.key, e.target.value); }}
                                    onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
                                    aria-label={`Meal for ${r.name}`}
                                    style={{ width: '100%', maxWidth: '18rem', boxSizing: 'border-box', padding: '0.3rem 0.45rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-sm)', fontSize: '0.85rem', fontFamily: 'inherit', background: 'var(--color-surface)', color: 'var(--color-text)', fontWeight: r.order && !r.inherited ? 600 : 400 }}
                                  />
                                ) : (
                                  <span style={{ color: r.order ? 'var(--color-text)' : 'var(--color-text-muted)' }}>
                                    {r.label || '—'}
                                    {r.inherited && <span style={{ color: 'var(--color-text-muted)', fontSize: '0.78rem' }}> (same as their host)</span>}
                                  </span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                      <datalist id={`meal-options-${eventId}`}>
                        {mealOptions.map(o => <option key={o.id} value={o.label} />)}
                      </datalist>
                    </div>

                    {/* The totals, in bullets — the bit you read out or hand
                        over. The comma-run version was one long line by the
                        time a real guest list had ordered. */}
                    <div style={{ marginTop: '1rem' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', marginBottom: '0.35rem' }}>
                        <h4 style={{ margin: 0, fontSize: '0.8rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--color-text-muted)' }}>The order</h4>
                        {tally && (
                          <button
                            className={styles.editBtn}
                            style={{ fontSize: '0.75rem' }}
                            onClick={() => { navigator.clipboard?.writeText(tally); setResult({ type: 'success', message: 'Order copied.' }); setTimeout(() => setResult(null), 3000); }}
                          >Copy</button>
                        )}
                      </div>
                      {summary.counts.length === 0 ? (
                        <p style={{ fontSize: '0.88rem', color: 'var(--color-text-muted)', margin: 0 }}>Nobody has ordered yet.</p>
                      ) : (
                        <ul style={{ margin: 0, paddingLeft: '1.2rem', fontSize: '0.92rem', lineHeight: 1.7 }}>
                          {summary.counts.map(c => (
                            <li key={c.id}><strong>{c.count} ×</strong> {c.label}</li>
                          ))}
                        </ul>
                      )}
                      {summary.waiting.length > 0 && (
                        <p style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)', marginTop: '0.6rem' }}>
                          Still waiting on: {summary.waiting.join(', ')}
                        </p>
                      )}
                    </div>
                  </>
                )}
              </>
            )}
          </div>
        );
      })()}

      {activeTab === 'considerations' && keyConsiderationsOn && (
        <KeyConsiderations
          event={event}
          currentUser={user}
          canManageAll={isOwner || event.members?.[user?.uid]?.role === 'editor'}
          onSave={async (data) => { await updateEvent(eventId, data); }}
        />
      )}

      {activeTab === 'notes' && (
        <Notes
          event={event}
          currentUser={user}
          canManageAll={isOwner || event.members?.[user?.uid]?.role === 'editor'}
          onSave={async (data) => { await updateEvent(eventId, data); }}
        />
      )}

      {activeTab === 'expenses' && (
        <EventExpenses event={event} />
      )}

      {activeTab === 'chat' && (
        <ChatPanel entityType="events" entityId={eventId} />
      )}

      {editing && (
        <div className={styles.modalOverlay} onClick={() => setEditing(false)}>
          <div className={styles.modal} onClick={e => e.stopPropagation()}>
            <EventForm
              event={event}
              focusRepeat={editing === 'repeat'}
              tabsShown={optionalTabs}
              onSave={async (data) => {
                await updateEvent(eventId, data);
                // The form can rename too, and a pin holds its own copy.
                if (data.title) await renamePin(user?.uid, eventId, data.title);
                setEditing(false);
              }}
              onCancel={() => setEditing(false)}
              // Cancel / Restore / Delete live at the foot of the form. Each
              // closes it once done; a declined confirm leaves it open.
              onCancelEvent={async () => { if (await handleCancel()) setEditing(false); }}
              onRestoreEvent={async () => { await handleRestore(); setEditing(false); }}
              onDeleteEvent={handleDelete}
            />
          </div>
        </div>
      )}

      {showReachOut && (() => {
        // Who a send reaches: guests in the audience, by the same readings the
        // text draft panel uses, who can be reached that way.
        const inAudience = (audience, uid, m) => {
          if (uid === user?.uid) return false;
          if (audience === 'missing') return !voteStats[uid]?.total && !m.skipVote;
          if (audience === 'going') return isGoingYes(uid, m);
          if (audience === 'yesmaybe') return isGoingYesMaybe(uid, m);
          return true;
        };
        const emailOf = (uid, m) => m.email || (uid.includes('@') ? uid : '');
        // Where everyone stands, under every email: the same reading of RSVPs,
        // overrides and votes as the People & Poll table, and its date
        // columns while the date is still open. A text stays short.
        const statusOf = (uid, m) => {
          if (isGoingYes(uid, m)) return 'going';
          const att = getAttendance(uid, m);
          if (att.overridden ? att.status === 'notgoing' : (m.rsvp === 'no' || att.status === 'notgoing')) return 'notgoing';
          return isGoingYesMaybe(uid, m) ? 'maybe' : 'tbd';
        };
        const tableOptions = event.stage === 'finalized' ? [] : visibleOptions;
        const emailTable = {
          guests: members.map(([uid, m]) => ({
            name: m.name || emailOf(uid, m),
            status: statusOf(uid, m),
            votes: Object.fromEntries(tableOptions.map(o => [o.id, dayVoteOf(uid, o)])),
          })),
          options: tableOptions.map(o => {
            const day = fmtOptWeekday(o);
            return { id: o.id, label: day ? `${day} ${fmtOpt(o)}` : fmtOpt(o) };
          }),
        };
        // The same grid as People & Poll, to paste into the email: its rows
        // (sorted by name, couples together), dashed marks for assumed votes,
        // and each date's counts.
        const gridMembers = clusterMembers([...members].sort(([ua, ma], [ub, mb]) =>
          (ma.name || '').localeCompare(mb.name || '', undefined, { sensitivity: 'base' }) || ua.localeCompare(ub))).flat();
        const memberMap = new Map(members);
        const emailGrid = {
          rows: gridMembers.map(([uid, m]) => {
            const target = m.plusOneOf ? memberMap.get(m.plusOneOf) : null;
            return {
              name: m.name || emailOf(uid, m),
              link: target ? { name: target.name || 'Guest', mutual: target.plusOneOf === uid } : null,
              status: statusOf(uid, m),
              cells: tableOptions.map(o => { const [vote, assumed] = dayVoteEntry(uid, o); return { vote, assumed }; }),
            };
          }),
          options: tableOptions.map(o => ({ weekday: fmtOptWeekday(o), date: fmtOpt(o), tally: tallyFor(o, gridMembers) })),
        };
        // Save the email as a draft in the organizer's Gmail with the grid
        // already in it (api/event-email.js), and open that draft. Without a
        // Gmail connection that can write drafts, fall back: the grid goes on
        // the clipboard (rich, with the text list as its plain version) for
        // pasting into a compose link — or, where the browser won't copy, the
        // compose link carries the text list.
        const openEmail = async (emails, message) => {
          // Opened now, inside the click, so the browser doesn't block it once
          // the draft comes back.
          const win = isNativeApp() ? null : window.open('', '_blank');
          if (win) { try { win.document.title = 'Opening Gmail…'; win.document.body.textContent = 'Opening Gmail…'; } catch { /* cross-origin already */ } }
          const go = (url) => {
            if (win && !win.closed) win.location.href = url;
            else window.open(url, '_blank');
          };
          let reason = 'error';
          try {
            const token = await user.getIdToken();
            const r = await fetch(`${API_BASE}/api/event-email`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
              body: JSON.stringify({
                to: emails,
                subject: message.subject,
                body: withGuestTable(message, guestTable(emailTable)).body,
                html: emailHtml(message.body, guestTableHtml(emailGrid)),
              }),
            });
            const d = await r.json().catch(() => ({}));
            if (r.ok && d.url) {
              go(d.url);
              setEmailNote({ kind: 'drafted', account: d.account || '' });
              return;
            }
            reason = d.code || 'error';
          } catch { /* fall back below */ }

          let copied = false;
          try {
            if (navigator.clipboard?.write && typeof ClipboardItem !== 'undefined') {
              await navigator.clipboard.write([new ClipboardItem({
                'text/html': new Blob([guestTableHtml(emailGrid)], { type: 'text/html' }),
                'text/plain': new Blob([guestTable(emailTable)], { type: 'text/plain' }),
              })]);
              copied = true;
            }
          } catch { /* no clipboard: fall back to the text list */ }
          go(copied ? gmailComposeUrl(emails, message) : composeWithGuestTable(emails, message, emailTable));
          setEmailNote({ kind: copied ? 'paste' : 'text', reason });
        };
        const reach = (channel, audience) => members.filter(([uid, m]) =>
          inAudience(audience, uid, m) && (channel === 'text' ? !!m.phone : !!emailOf(uid, m)));
        const send = (choice) => {
          const message = outreachMessage(choice, {
            title: event.title,
            location: event.location,
            finalized: event.stage === 'finalized',
            dateStr: formatWhen(event, date, 'EEEE, MMMM d, yyyy'),
            pollLink: `${WEB_ORIGIN}/poll/${eventId}?name=Friend`,
            calendarLink: `${WEB_ORIGIN}${icsUrl}`,
            googleCalUrl,
            hasAnyVotes: Object.values(voteStats || {}).some(v => v && v.total > 0),
          });
          setShowReachOut(false);
          if (choice.channel === 'text') {
            // The draft panel lives on People & Poll.
            setActiveTab('details');
            openTextDraft(message.body, choice.audience);
            return;
          }
          const to = reach('email', choice.audience);
          openEmail(to.map(([uid, m]) => emailOf(uid, m)), message);
          const updates = {};
          to.forEach(([uid]) => { updates[`members.${uid}.emailed`] = new Date().toISOString(); });
          if (Object.keys(updates).length > 0) updateEvent(eventId, updates);
        };
        const inviteMsg = inviteMessage({
          title: event.title,
          location: event.location,
          dateStr: event.dateTBD ? '' : formatWhen(event, date, 'EEEE, MMMM d, yyyy'),
          inviteLink,
          fromName: user?.displayName,
        });
        return (
          <EventOutreach
            dateTBD={!!event.dateTBD}
            hasGuests={members.some(([uid]) => uid !== user?.uid)}
            share={{
              link: inviteLink,
              message: inviteMsg,
              onEmail: () => openEmail([], inviteMsg),
            }}
            count={(channel, audience) => reach(channel, audience).length}
            onSend={send}
            onClose={() => setShowReachOut(false)}
          />
        );
      })()}

      {emailNote && (() => {
        const canConnect = emailNote.reason === 'not_connected' || emailNote.reason === 'needs_compose';
        const text = {
          drafted: <><strong>Draft saved{emailNote.account ? ` in ${emailNote.account}` : ''}</strong> with the guest table in it — review it in Gmail and send.</>,
          paste: <><strong>The guest table is copied.</strong> In the email, click below your message and paste (Ctrl+V, or ⌘V on a Mac).</>,
          text: <><strong>The guest list is in the email as text.</strong></>,
          connecting: <>Finish signing in to Gmail in the window that opened, then open the email again.</>,
          connected: <><strong>Gmail connected{emailNote.account ? ` (${emailNote.account})` : ''}.</strong> Open the email again and the table will already be in it.</>,
          error: <>{emailNote.message}</>,
        }[emailNote.kind];
        return (
          <div role="status" data-testid="email-note" data-kind={emailNote.kind} style={{ position: 'fixed', left: '50%', bottom: '1.25rem', transform: 'translateX(-50%)', zIndex: 2000, width: 'min(92vw, 440px)', boxSizing: 'border-box', display: 'flex', gap: '0.75rem', alignItems: 'flex-start', padding: '0.8rem 1rem', borderRadius: 'var(--radius-md)', background: 'var(--color-text)', color: 'var(--color-surface)', boxShadow: '0 10px 30px rgba(0,0,0,0.25)', fontSize: '0.85rem', lineHeight: 1.4 }}>
            <span aria-hidden="true">{emailNote.kind === 'paste' ? '📋' : '✉'}</span>
            <span style={{ flex: 1 }}>
              {text}
              {canConnect && (emailNote.kind === 'paste' || emailNote.kind === 'text') && (
                <> <button type="button" data-testid="email-connect-gmail" onClick={connectGmail} style={{ border: 'none', background: 'none', color: 'inherit', font: 'inherit', fontWeight: 700, textDecoration: 'underline', cursor: 'pointer', padding: 0 }}>
                  {emailNote.reason === 'needs_compose' ? 'Let Rally write Gmail drafts' : 'Connect Gmail'}
                </button> so the table goes in by itself next time.</>
              )}
            </span>
            <button type="button" onClick={() => setEmailNote(null)} aria-label="Dismiss" style={{ border: 'none', background: 'none', color: 'inherit', fontSize: '1.1rem', lineHeight: 1, cursor: 'pointer', padding: 0 }}>×</button>
          </div>
        );
      })()}

      {/* Edit member modal */}
      {showFinalize && (
        <div className={styles.modalOverlay} onClick={() => { setShowFinalize(false); setEditingOptionId(null); }}>
          <div className={styles.modal} onClick={e => e.stopPropagation()} style={{ maxWidth: '420px' }}>
            <h2 style={{ fontSize: '1.1rem', fontWeight: 700, margin: '0 0 0.5rem' }}>{stage === 'finalized' ? 'Edit Event Date' : 'Finalize Event Date'}</h2>
            <p style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)', margin: '0 0 1rem' }}>{stage === 'finalized' ? 'Adjust the confirmed date for this event.' : 'Select the confirmed date for this event.'}</p>

            {stage !== 'finalized' && allDateOptions.length > 0 && (
              <div style={{ marginBottom: '1rem' }}>
                <div style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--color-text-secondary)', textTransform: 'uppercase', marginBottom: '0.35rem' }}>Pick from voted dates ({allDateOptions.length})</div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', maxHeight: '320px', overflowY: 'auto' }}>
                  {[...allDateOptions].sort((a, b) => {
                    const aYes = Object.values(a.votes || {}).filter(v => v.vote === 'yes').length;
                    const bYes = Object.values(b.votes || {}).filter(v => v.vote === 'yes').length;
                    // Most-yes first, then chronological so lower-voted dates stay
                    // in a predictable order instead of feeling "missing".
                    if (bYes !== aYes) return bYes - aYes;
                    return (a.startDate || '').localeCompare(b.startDate || '');
                  }).map(opt => {
                    const yesCount = Object.values(opt.votes || {}).filter(v => v.vote === 'yes').length;
                    const maybeCount = Object.values(opt.votes || {}).filter(v => v.vote === 'maybe').length;
                    const isSelected = finalizeDate === opt.startDate;
                    const dateLabel = (() => {
                      if (!opt.startDate) return opt.note || 'Untitled date';
                      try {
                        const d = new Date(opt.startDate + 'T12:00:00');
                        const label = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
                        if (opt.endDate && opt.endDate !== opt.startDate) {
                          const d2 = new Date(opt.endDate + 'T12:00:00');
                          return label + ' – ' + d2.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
                        }
                        return label;
                      } catch { return opt.startDate; }
                    })();
                    return (
                      <button key={opt.id} type="button" onClick={() => { setFinalizeDate(opt.startDate); setFinalizeEndDate(opt.endDate || opt.startDate); }}
                        style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.5rem 0.75rem', border: isSelected ? '2px solid var(--color-accent)' : '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', background: isSelected ? 'var(--color-accent-light)' : 'var(--color-surface)', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left', fontSize: '0.85rem' }}>
                        <span style={{ fontWeight: isSelected ? 700 : 500, color: 'var(--color-text)' }}>{dateLabel}</span>
                        <span style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>
                          {yesCount > 0 && <span style={{ color: 'var(--color-success)', fontWeight: 600 }}>{yesCount} yes</span>}
                          {maybeCount > 0 && <span style={{ marginLeft: '0.35rem', color: '#D97706', fontWeight: 600 }}>{maybeCount} maybe</span>}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div style={{ display: 'flex', gap: '0.75rem', marginBottom: '0.75rem' }}>
              <label style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.72rem', fontWeight: 600, color: 'var(--color-text-secondary)', textTransform: 'uppercase' }}>
                Start Date
                <DateField value={finalizeDate} onChange={e => setFinalizeDate(e.target.value)}
                  style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', fontSize: '0.9rem', fontFamily: 'inherit' }} />
              </label>
              <label style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.72rem', fontWeight: 600, color: 'var(--color-text-secondary)', textTransform: 'uppercase' }}>
                End Date
                <DateField value={finalizeEndDate} onChange={e => setFinalizeEndDate(e.target.value)}
                  style={{ padding: '0.5rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', fontSize: '0.9rem', fontFamily: 'inherit' }} />
              </label>
            </div>

            <div style={{ display: 'flex', gap: '0.75rem' }}>
              <button onClick={confirmFinalize} disabled={!finalizeDate}
                style={{ flex: 1, padding: '0.6rem', border: 'none', borderRadius: 'var(--radius-md)', background: finalizeDate ? 'var(--color-accent)' : 'var(--color-border)', color: '#fff', fontSize: '0.9rem', fontWeight: 600, cursor: finalizeDate ? 'pointer' : 'not-allowed', fontFamily: 'inherit' }}>
                Confirm Date
              </button>
              <button onClick={() => { setShowFinalize(false); setEditingOptionId(null); }}
                style={{ padding: '0.6rem 1.25rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', background: 'var(--color-surface)', color: 'var(--color-text-secondary)', fontSize: '0.9rem', cursor: 'pointer', fontFamily: 'inherit' }}>
                Cancel
              </button>
            </div>
          </div>
        </div>
      )}

      {/* A note about one person's answer on one date, opened by holding its
          cell. The answer itself is shown but not editable here: you got to
          this box by holding the thing that changes it. */}
      {noteCell && (
        <div className={styles.modalOverlay} onClick={() => setNoteCell(null)}>
          <div className={styles.modal} onClick={e => e.stopPropagation()} style={{ maxWidth: '380px' }}>
            <h2 style={{ fontSize: '1.05rem', fontWeight: 700, margin: '0 0 0.2rem' }}>Note on this answer</h2>
            <div style={{ fontSize: '0.85rem', color: 'var(--color-text-secondary)', margin: '0 0 0.75rem' }}>
              {noteCell.name} {'—'} {noteCell.optLabel} {pill(noteCell.vote === 'none' ? null : noteCell.vote, false)}
            </div>
            <textarea
              autoFocus
              value={noteCell.draft}
              onChange={e => setNoteCell(c => ({ ...c, draft: e.target.value }))}
              placeholder="Driving up after work, only if the kids can come, asked twice…"
              rows={3}
              style={{ width: '100%', padding: '0.55rem 0.7rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', fontSize: '0.9rem', fontFamily: 'inherit', resize: 'vertical', outline: 'none' }}
            />
            <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.75rem' }}>
              <button
                onClick={() => saveCellNote(noteCell.uid, noteCell.optId, noteCell.draft, noteCell.name)}
                style={{ flex: 1, padding: '0.6rem', borderRadius: 'var(--radius-md)', border: 'none', background: 'var(--color-accent)', color: '#fff', fontSize: '0.9rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}
              >Save</button>
              <button
                onClick={() => setNoteCell(null)}
                style={{ padding: '0.6rem 0.9rem', borderRadius: 'var(--radius-md)', border: '1px solid var(--color-border)', background: 'var(--color-surface)', color: 'var(--color-text-secondary)', fontSize: '0.9rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}
              >Cancel</button>
            </div>
            <div style={{ fontSize: '0.7rem', color: 'var(--color-text-muted)', marginTop: '0.6rem' }}>
              Saving an empty box removes the note. Notes stay put when the answer changes.
            </div>
          </div>
        </div>
      )}

      {editMember && (
        <div className={styles.modalOverlay} onClick={() => setEditMember(null)}>
          <div className={styles.modal} onClick={e => e.stopPropagation()} style={{ maxWidth: '400px' }}>
            <h2 style={{ fontSize: '1.1rem', fontWeight: 700, margin: '0 0 1rem' }}>Edit Member</h2>
            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.72rem', fontWeight: 600, color: 'var(--color-text-secondary)', textTransform: 'uppercase' }}>
                Name
                <input value={editMemberFields.name} onChange={e => setEditMemberFields(p => ({ ...p, name: e.target.value }))} style={{ padding: '0.55rem 0.75rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', fontSize: '0.9rem', outline: 'none', fontFamily: 'inherit' }} />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.72rem', fontWeight: 600, color: 'var(--color-text-secondary)', textTransform: 'uppercase' }}>
                Email
                <input type="email" value={editMemberFields.email} onChange={e => setEditMemberFields(p => ({ ...p, email: e.target.value }))} style={{ padding: '0.55rem 0.75rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', fontSize: '0.9rem', outline: 'none', fontFamily: 'inherit' }} />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.72rem', fontWeight: 600, color: 'var(--color-text-secondary)', textTransform: 'uppercase' }}>
                Email (secondary)
                <input type="email" value={editMemberFields.email2 || ''} onChange={e => setEditMemberFields(p => ({ ...p, email2: e.target.value }))} placeholder="optional second email" style={{ padding: '0.55rem 0.75rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', fontSize: '0.9rem', outline: 'none', fontFamily: 'inherit' }} />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.72rem', fontWeight: 600, color: 'var(--color-text-secondary)', textTransform: 'uppercase' }}>
                Phone
                <input type="tel" value={editMemberFields.phone || ''} onChange={e => setEditMemberFields(p => ({ ...p, phone: e.target.value }))} placeholder="(555) 123-4567" style={{ padding: '0.55rem 0.75rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', fontSize: '0.9rem', outline: 'none', fontFamily: 'inherit' }} />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.72rem', fontWeight: 600, color: 'var(--color-text-secondary)', textTransform: 'uppercase' }}>
                RSVP Status
                <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                  {[{ key: 'yes', label: 'Going' }, { key: 'maybe', label: 'Maybe' }, { key: 'pending', label: 'Pending' }, { key: 'no', label: "Can't Go" }].map(opt => (
                    <button key={opt.key} type="button" onClick={() => setEditMemberFields(p => ({ ...p, rsvp: opt.key }))}
                      style={{ padding: '0.35rem 0.75rem', borderRadius: 'var(--radius-full)', border: editMemberFields.rsvp === opt.key ? '1px solid var(--color-accent)' : '1px solid var(--color-border)', background: editMemberFields.rsvp === opt.key ? 'var(--color-accent)' : 'var(--color-surface)', color: editMemberFields.rsvp === opt.key ? '#fff' : 'var(--color-text-secondary)', fontSize: '0.78rem', fontWeight: 500, cursor: 'pointer', fontFamily: 'inherit' }}
                    >{opt.label}</button>
                  ))}
                </div>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.72rem', fontWeight: 600, color: 'var(--color-text-secondary)', textTransform: 'uppercase' }}>
                Role
                <div style={{ display: 'flex', gap: '0.35rem' }}>
                  {[{ key: 'viewer', label: 'Guest' }, { key: 'editor', label: 'Editor' }, { key: 'owner', label: 'Organizer' }].map(opt => (
                    <button key={opt.key} type="button" onClick={() => setEditMemberFields(p => ({ ...p, role: opt.key }))}
                      style={{ padding: '0.35rem 0.75rem', borderRadius: 'var(--radius-full)', border: editMemberFields.role === opt.key ? '1px solid var(--color-accent)' : '1px solid var(--color-border)', background: editMemberFields.role === opt.key ? 'var(--color-accent)' : 'var(--color-surface)', color: editMemberFields.role === opt.key ? '#fff' : 'var(--color-text-secondary)', fontSize: '0.78rem', fontWeight: 500, cursor: 'pointer', fontFamily: 'inherit' }}
                    >{opt.label}</button>
                  ))}
                </div>
              </label>
              {/* Plus One */}
              <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.72rem', fontWeight: 600, color: 'var(--color-text-secondary)', textTransform: 'uppercase' }}>
                Assumed Yes By Way Of
                <select
                  value={editMemberFields.plusOneOf || ''}
                  onChange={e => setEditMemberFields(p => ({ ...p, plusOneOf: e.target.value || null }))}
                  style={{ padding: '0.55rem 0.75rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', fontSize: '0.9rem', fontFamily: 'inherit', background: 'var(--color-surface)' }}
                >
                  <option value="">— None —</option>
                  {members.filter(([uid]) => uid !== editMember?.uid).map(([uid, m]) => (
                    <option key={uid} value={uid}>{m.name || 'Guest'}</option>
                  ))}
                </select>
              </label>
              {/* Group for this event only — used by People & Poll's "Split by group" */}
              <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.72rem', fontWeight: 600, color: 'var(--color-text-secondary)', textTransform: 'uppercase' }}>
                Group for this event
                <input
                  list="event-group-options"
                  value={editMemberFields.eventGroup || ''}
                  onChange={e => setEditMemberFields(p => ({ ...p, eventGroup: e.target.value }))}
                  placeholder="Blank = use their Friends group"
                  style={{ padding: '0.55rem 0.75rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', fontSize: '0.9rem', fontFamily: 'inherit', background: 'var(--color-surface)', textTransform: 'none', fontWeight: 400 }}
                />
                <datalist id="event-group-options">
                  {eventGroupOptions.map(g => <option key={g} value={g} />)}
                </datalist>
              </label>


              {/* Date Option Votes — editable */}
              {allDateOptions.length > 0 && (
                <div style={{ borderTop: '1px solid var(--color-border)', paddingTop: '0.75rem' }}>
                  <div style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--color-text-secondary)', textTransform: 'uppercase', marginBottom: '0.5rem' }}>
                    Date Votes ({voteStats[editMember?.uid]?.total || 0}/{allDateOptions.length} voted)
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.35rem', maxHeight: '250px', overflowY: 'auto' }}>
                    {allDateOptions.map(opt => {
                      const memberUid = editMember?.uid;
                      const vote = opt.votes?.[memberUid];
                      const voteValue = vote?.vote || 'none';
                      const dateLabel = (() => {
                        try {
                          const d = new Date(opt.startDate + 'T12:00:00');
                          const label = d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
                          if (opt.endDate && opt.endDate !== opt.startDate) {
                            const d2 = new Date(opt.endDate + 'T12:00:00');
                            return label + ' – ' + d2.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
                          }
                          return label;
                        } catch { return opt.startDate; }
                      })();
                      const voteOptions = [
                        { key: 'yes', bg: 'var(--color-success-light, #dcfce7)', color: 'var(--color-success, #16a34a)', label: 'Yes' },
                        { key: 'maybe', bg: '#FEF3C7', color: '#D97706', label: 'Maybe' },
                        { key: 'no', bg: '#FEE2E2', color: '#DC2626', label: 'No' },
                        { key: 'none', bg: 'var(--color-surface-alt, #f3f4f6)', color: 'var(--color-text-muted)', label: '—' },
                      ];
                      const setVote = async (newVote) => {
                        try {
                          if (newVote === 'none') {
                            await updateDoc(doc(db, 'events', eventId, 'dateOptions', opt.id), { [`votes.${memberUid}`]: deleteField() });
                          } else {
                            await updateDoc(doc(db, 'events', eventId, 'dateOptions', opt.id), {
                              [`votes.${memberUid}`]: { vote: newVote, name: editMemberFields.name || editMember?.name || '' }
                            });
                          }
                        } catch (err) { console.error('Failed to update vote:', err); }
                      };
                      return (
                        <div key={opt.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0.4rem 0.6rem', background: 'var(--color-surface)', border: '1px solid var(--color-border-light, #e5e7eb)', borderRadius: 'var(--radius-md)', fontSize: '0.82rem' }}>
                          <span style={{ fontWeight: 500, color: 'var(--color-text)', flex: 1, minWidth: 0 }}>{dateLabel}</span>
                          <div style={{ display: 'flex', gap: '0.2rem' }}>
                            {voteOptions.map(v => (
                              <button
                                key={v.key}
                                type="button"
                                onClick={() => setVote(v.key)}
                                style={{
                                  padding: '0.15rem 0.45rem',
                                  borderRadius: 'var(--radius-full, 999px)',
                                  background: voteValue === v.key ? v.bg : 'transparent',
                                  color: voteValue === v.key ? v.color : 'var(--color-text-muted)',
                                  fontSize: '0.68rem',
                                  fontWeight: 600,
                                  border: voteValue === v.key ? `1px solid ${v.color}` : '1px solid transparent',
                                  cursor: 'pointer',
                                  fontFamily: 'inherit',
                                  opacity: voteValue === v.key ? 1 : 0.5,
                                  transition: 'all 0.15s ease',
                                }}
                              >{v.label}</button>
                            ))}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              <div style={{ display: 'flex', gap: '0.75rem', marginTop: '0.5rem' }}>
                <button onClick={async () => {
                  const selfUid = editMember.uid;
                  const newPartner = editMemberFields.plusOneOf || null;
                  const prevPartner = editMember.plusOneOf || null;
                  const memberUpdates = { [`members.${selfUid}`]: { ...editMemberFields, eventGroup: (editMemberFields.eventGroup || '').trim() } };
                  // "Assumed yes by way of" is mutual: if A comes by way of B,
                  // make B come by way of A too, so both inherit each other's vote.
                  if (newPartner) {
                    memberUpdates[`members.${newPartner}.plusOneOf`] = selfUid;
                  }
                  // If the link changed or was cleared, drop the old partner's
                  // back-reference — but only when it actually pointed back here.
                  if (prevPartner && prevPartner !== newPartner) {
                    const prevM = members.find(([u]) => u === prevPartner)?.[1];
                    if (prevM && prevM.plusOneOf === selfUid) {
                      memberUpdates[`members.${prevPartner}.plusOneOf`] = deleteField();
                    }
                  }
                  await updateEvent(eventId, memberUpdates);
                  if (user) {
                    // Sync to friends list
                    const friendMatch = friends.find(f =>
                      (f.email && editMemberFields.email && f.email.toLowerCase() === editMemberFields.email.toLowerCase()) ||
                      (f.name && editMemberFields.name && f.name.toLowerCase() === editMemberFields.name.toLowerCase())
                    );
                    if (friendMatch) {
                      const updates = {};
                      if (editMemberFields.phone && editMemberFields.phone !== friendMatch.phone) updates.phone = editMemberFields.phone;
                      if (editMemberFields.email && editMemberFields.email !== friendMatch.email) updates.email = editMemberFields.email;
                      if (editMemberFields.name && editMemberFields.name !== friendMatch.name) updates.name = editMemberFields.name;
                      // Sync "Assumed Yes By Way Of" (plusOneOf) -> friend's linkedTo
                      if (editMemberFields.plusOneOf) {
                        const targetMember = members.find(([uid]) => uid === editMemberFields.plusOneOf)?.[1];
                        const targetFriend = targetMember && friends.find(f =>
                          (f.email && targetMember.email && f.email.toLowerCase() === targetMember.email.toLowerCase()) ||
                          (f.name && targetMember.name && f.name.toLowerCase() === targetMember.name.toLowerCase())
                        );
                        if (targetFriend && targetFriend.id !== friendMatch.id && (friendMatch.linkedTo || '') !== targetFriend.id) {
                          updates.linkedTo = targetFriend.id;
                        }
                      } else if (friendMatch.linkedTo) {
                        // Cleared on the event -> clear on the friend
                        updates.linkedTo = '';
                      }
                      if (Object.keys(updates).length > 0) {
                        await updateDoc(doc(db, 'users', user.uid, 'friends', friendMatch.id), updates).catch(() => {});
                      }
                      // Comes With is mutual: the other half (and anyone they leave) follows.
                      if ('linkedTo' in updates) {
                        for (const w of planComesWithSync(friends, friendMatch.id, updates.linkedTo)) {
                          await updateDoc(doc(db, 'users', user.uid, 'friends', w.id), { linkedTo: w.linkedTo }).catch(() => {});
                        }
                      }
                    }
                    // Sync contact info across ALL other events where this person is a member
                    try {
                      const allEvents = await getDocs(collection(db, 'events'));
                      for (const eventDoc of allEvents.docs) {
                        if (eventDoc.id === eventId) continue;
                        const members = eventDoc.data().members || {};
                        for (const [memberKey, memberData] of Object.entries(members)) {
                          if (!memberData || typeof memberData !== 'object') continue;
                          const nameMatch = memberData.name && editMember.name && memberData.name.toLowerCase() === editMember.name.toLowerCase();
                          const phoneMatch = memberData.phone && editMember.phone && memberData.phone.replace(/[^\d]/g, '') === editMember.phone.replace(/[^\d]/g, '');
                          const emailMatch = memberData.email && editMember.email && memberData.email.toLowerCase() === editMember.email.toLowerCase();
                          if (nameMatch || phoneMatch || emailMatch) {
                            const syncUpdates = {};
                            if (editMemberFields.name) syncUpdates[`members.${memberKey}.name`] = editMemberFields.name;
                            if (editMemberFields.phone) syncUpdates[`members.${memberKey}.phone`] = editMemberFields.phone;
                            if (editMemberFields.email) syncUpdates[`members.${memberKey}.email`] = editMemberFields.email;
                            if (Object.keys(syncUpdates).length > 0) {
                              updateDoc(doc(db, 'events', eventDoc.id), syncUpdates).catch(() => {});
                            }
                            break;
                          }
                        }
                      }
                    } catch {}
                  }
                  setEditMember(null);
                }} style={{ flex: 1, padding: '0.6rem', border: 'none', borderRadius: 'var(--radius-md)', background: 'var(--color-accent)', color: '#fff', fontSize: '0.9rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>Save</button>
                <button onClick={() => setEditMember(null)} style={{ padding: '0.6rem 1.25rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', background: 'var(--color-surface)', color: 'var(--color-text-secondary)', fontSize: '0.9rem', cursor: 'pointer', fontFamily: 'inherit' }}>Cancel</button>
                {editMember.uid !== user?.uid && (
                  <button onClick={async () => {
                    if (window.confirm(`Remove ${editMemberFields.name || 'this person'}?`)) {
                      await updateDoc(doc(db, 'events', eventId), { [`members.${editMember.uid}`]: deleteField() });
                      try {
                        const dSnap = await getDocs(collection(db, 'events', eventId, 'dateOptions'));
                        for (const d of dSnap.docs) {
                          if (d.data().votes?.[editMember.uid]) {
                            await updateDoc(doc(db, 'events', eventId, 'dateOptions', d.id), { [`votes.${editMember.uid}`]: deleteField() });
                          }
                        }
                      } catch {}
                      setEditMember(null);
                    }
                  }} style={{ background: 'none', border: 'none', color: 'var(--color-danger)', fontSize: '0.82rem', cursor: 'pointer', fontFamily: 'inherit' }}>Remove</button>
                )}
              </div>

              {/* Merge with another member */}
              {isOwner && editMember.uid !== user?.uid && (
                <div style={{ borderTop: '1px solid var(--color-border)', paddingTop: '0.75rem', marginTop: '0.5rem' }}>
                  {!showMerge ? (
                    <button
                      type="button"
                      onClick={() => { setShowMerge(true); setMergeSearch(''); }}
                      style={{ width: '100%', padding: '0.45rem', border: '1px dashed var(--color-border)', borderRadius: 'var(--radius-md)', background: 'none', color: 'var(--color-text-muted)', fontSize: '0.78rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}
                    >
                      🔀 Merge with another contact
                    </button>
                  ) : (
                    <div>
                      <div style={{ fontSize: '0.72rem', fontWeight: 600, color: 'var(--color-text-secondary)', textTransform: 'uppercase', marginBottom: '0.25rem' }}>Merge into</div>
                      <p style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', margin: '0 0 0.35rem' }}>This will keep the other contact and remove {editMemberFields.name || 'this person'}, transferring any votes and data.</p>
                      <input
                        type="text"
                        value={mergeSearch}
                        onChange={e => setMergeSearch(e.target.value)}
                        placeholder="Search by name..."
                        autoFocus
                        style={{ width: '100%', padding: '0.4rem 0.6rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', fontSize: '0.82rem', fontFamily: 'inherit', boxSizing: 'border-box', marginBottom: '0.3rem' }}
                      />
                      <div style={{ maxHeight: '140px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '0.2rem' }}>
                        {members
                          .filter(([uid, m]) => uid !== editMember.uid && (
                            !mergeSearch.trim() || (m.name || '').toLowerCase().includes(mergeSearch.toLowerCase())
                          ))
                          .map(([uid, m]) => (
                            <button
                              key={uid}
                              type="button"
                              onClick={async () => {
                                if (!window.confirm(`Merge ${editMemberFields.name || 'this person'} with ${m.name || 'the other contact'}?`)) return;
                                // Pick the more complete name (longer = more complete)
                                const srcName = (editMemberFields.name || '').trim();
                                const tgtName = (m.name || '').trim();
                                const bestName = srcName.length > tgtName.length ? srcName : tgtName;
                                // Fill gaps: use whichever has data
                                const updates = {};
                                updates[`members.${uid}.name`] = bestName;
                                if (!m.phone && editMemberFields.phone) updates[`members.${uid}.phone`] = editMemberFields.phone;
                                if (!m.email && editMemberFields.email) updates[`members.${uid}.email`] = editMemberFields.email;
                                if (!m.rsvp || m.rsvp === 'pending') {
                                  if (editMemberFields.rsvp && editMemberFields.rsvp !== 'pending') updates[`members.${uid}.rsvp`] = editMemberFields.rsvp;
                                }
                                // Transfer plusOneOf relationships pointing to the merged member
                                for (const [mUid, mData] of members) {
                                  if (mData.plusOneOf === editMember.uid) {
                                    updates[`members.${mUid}.plusOneOf`] = uid;
                                  }
                                }
                                // Remove the merged member, memberUids included — the
                                // key is what array-contains matches, so leaving it
                                // keeps the event on that identity's dashboard.
                                updates[`members.${editMember.uid}`] = deleteField();
                                updates.memberUids = arrayRemove(editMember.uid);
                                await updateDoc(doc(db, 'events', eventId), updates);
                                // Transfer votes from dateOptions
                                try {
                                  const dSnap = await getDocs(collection(db, 'events', eventId, 'dateOptions'));
                                  for (const d of dSnap.docs) {
                                    const votes = d.data().votes || {};
                                    if (votes[editMember.uid] && !votes[uid]) {
                                      await updateDoc(doc(db, 'events', eventId, 'dateOptions', d.id), {
                                        [`votes.${uid}`]: { ...votes[editMember.uid], name: bestName },
                                        [`votes.${editMember.uid}`]: deleteField(),
                                      });
                                    } else if (votes[editMember.uid]) {
                                      await updateDoc(doc(db, 'events', eventId, 'dateOptions', d.id), {
                                        [`votes.${editMember.uid}`]: deleteField(),
                                      });
                                    }
                                  }
                                } catch {}
                                setEditMember(null);
                                setShowMerge(false);
                              }}
                              style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.4rem 0.6rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', background: 'var(--color-surface)', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left', width: '100%', boxSizing: 'border-box' }}
                              onMouseEnter={e => e.currentTarget.style.background = 'var(--color-accent-light)'}
                              onMouseLeave={e => e.currentTarget.style.background = 'var(--color-surface)'}
                            >
                              <div style={{ width: '24px', height: '24px', borderRadius: '50%', background: 'var(--color-accent-light)', color: 'var(--color-accent)', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '0.68rem', fontWeight: 700, flexShrink: 0 }}>{(m.name || '?')[0].toUpperCase()}</div>
                              <div style={{ flex: 1, minWidth: 0 }}>
                                <div style={{ fontWeight: 600, fontSize: '0.82rem', color: 'var(--color-text)' }}>{m.name || 'Guest'}</div>
                                {(m.email || m.phone) && <div style={{ fontSize: '0.68rem', color: 'var(--color-text-muted)' }}>{m.email || m.phone}</div>}
                              </div>
                            </button>
                          ))}
                      </div>
                      <button type="button" onClick={() => setShowMerge(false)} style={{ marginTop: '0.35rem', padding: '0.3rem 0.6rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', background: 'var(--color-surface)', fontSize: '0.72rem', cursor: 'pointer', fontFamily: 'inherit', color: 'var(--color-text-muted)' }}>Cancel</button>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
