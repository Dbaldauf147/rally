import { useState, useEffect, useMemo, useRef } from 'react';
import { Link } from 'react-router-dom';
import { doc, collection, onSnapshot, setDoc, updateDoc } from 'firebase/firestore';
import { db } from '../firebase';
import { useAuth } from '../contexts/AuthContext';
import { REACH_OUT_SEED } from '../reachOutSeed';
import { PUSH_STATUS_TEXT } from '../hooks/usePushRegistration';
import { isNativeApp } from '../native';
import styles from './ReachOutPage.module.css';
import { DateField } from './DateField';
import { TextLogSetup } from './TextLogSetup';
import { TextTrends } from './TextTrends';
import { annualDateInfo, formatAnnualDate } from '../lib/looseDate';
import { kidsWithBirthdayToday, kidBirthdayLine } from '../lib/friendKids';
import { parentHolidayOn, parentsFor } from '../lib/parentHolidays';
import { holidayReachOutsOn, holidayTagsOf } from '../lib/holidayReachOut';
import { loadHolidays } from '../lib/holidayStore';
import { dueFollowUps, clearFollowUp, setFollowUp, followUpWhen } from '../lib/friendProfile';
import { friendFor, reachLinks, withReachOut, undoReachOut, howText } from '../lib/reachOutLog';
import { predictMatches } from '../lib/reachOutMatch';
import { textLogProblems } from '../../lib/heardFrom.js';
import { NOTE_FOLLOWUPS, NOTE_FOLLOWUP_KEYS, dueNoteFollowUps } from '../lib/reachOutFollowUps';

// What two people have in common, so it's clear which of them to fix.
const sharedWhy = (o, p) => ({
  contact: `${o.name} is also mapped to ${p.friend?.name}`,
  number: `${o.name}’s contact${o.friend ? ` (${o.friend.name})` : ''} has the same phone number as ${p.friend?.name}`,
  name: `${o.name} has the same name, here or in Contacts`,
}[o.via]);
// Why a person's texts might not be logged (textLogProblems), in words.
const textProblemText = (p) => ({
  shared: `${p.with?.map(o => sharedWhy(o, p)).join('; ')}, so texts are logged to neither`,
  unmapped: 'Not mapped to a contact',
  nonumber: `No phone number for ${p.friend?.name} in Contacts`,
}[p.kind]);

const normalizeName = (s) => (s || '').trim().toLowerCase().replace(/\s+/g, ' ');

const METHODS = ['Text', 'Call'];
const KNOWN_CATEGORIES = ['Family', 'City Friends', 'Npt Friends', 'Far Away Friends', 'GF', 'Girlfriend', 'Holiday'];

function genId() {
  return crypto.randomUUID?.() || `r-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

function todayKey() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function parseKey(s) {
  if (!s || typeof s !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return isNaN(d) ? null : d;
}

function daysBetween(a, b) {
  return Math.round((b - a) / 86400000);
}

function addDays(d, n) {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
}

const fmtMDY = (d) => d ? `${d.getMonth() + 1}/${d.getDate()}/${d.getFullYear()}` : '';

// 1st, 2nd, 3rd, 11th — for "their 11th anniversary".
function ordinal(n) {
  const rem100 = n % 100;
  if (rem100 >= 11 && rem100 <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] || 'th'}`;
}

// True when a yyyy-mm-dd key falls on today's month/day (any year).
function isMonthDayToday(key, today) {
  const d = parseKey(key);
  return !!d && d.getMonth() === today.getMonth() && d.getDate() === today.getDate();
}

// Extra fields edited straight from the mobile long-press details popup: two
// free-labelled dates of birth (a spouse, a kid, a parent — you name the slot)
// and three running note fields.
const DETAIL_DOBS = [
  { labelKey: 'dob1Label', dateKey: 'dob1', placeholder: 'Whose? e.g. Wife' },
  { labelKey: 'dob2Label', dateKey: 'dob2', placeholder: 'Whose? e.g. Son' },
];
const DETAIL_NOTES = [
  { key: 'workNote', label: 'Work', placeholder: 'New role, projects, job hunt…' },
  { key: 'healthNote', label: 'Health', placeholder: 'Surgery, recovery, how they’re doing…' },
  { key: 'otherNote', label: 'Other', placeholder: 'Anything else worth remembering…' },
];
const DETAIL_FIELDS = [
  ...DETAIL_DOBS.flatMap(d => [d.labelKey, d.dateKey]),
  ...DETAIL_NOTES.map(n => n.key),
  // A follow-up date per note (see lib/reachOutFollowUps) — "What's going on"
  // included, so its date rides the same draft/payload as the others.
  ...NOTE_FOLLOWUP_KEYS,
];
const followUpKeyOf = (noteKey) => NOTE_FOLLOWUPS.find(f => f.noteKey === noteKey)?.dateKey;
const detailDraftFrom = (c) => Object.fromEntries(DETAIL_FIELDS.map(k => [k, c?.[k] || '']));
const detailPayloadFrom = (o) => Object.fromEntries(DETAIL_FIELDS.map(k => [k, (o[k] || '').trim()]));

// "Wife 6/2/1987 · Son 4/11/2016" for the desktop column.
function dobSummary(c) {
  return DETAIL_DOBS.map(f => {
    const d = parseKey(c[f.dateKey]);
    if (!d) return null;
    const label = (c[f.labelKey] || '').trim();
    return label ? `${label} ${fmtMDY(d)}` : fmtMDY(d);
  }).filter(Boolean).join(' · ');
}

// Derive the schedule fields for a contact relative to today. Anniversaries
// are kept on the Friends record rather than here, so one only reaches a row
// through the friend it's linked to — `anniversary` is that friend's, raw.
function decorate(c, today, anniversary) {
  const last = parseKey(c.lastReachOut);
  const cadence = (typeof c.cadenceDays === 'number' && c.cadenceDays > 0) ? c.cadenceDays : null;
  const bday = parseKey(c.birthday);
  const daysSince = last ? daysBetween(last, today) : null;
  let reachDay = null;
  let overdue = null;
  if (last && cadence) {
    reachDay = addDays(last, cadence);
    // Overdue = days since the last reach-out minus the cadence (Days column).
    // >0 means overdue, <0 means not due yet.
    overdue = daysSince - cadence;
  }
  const hasCadence = !!cadence;
  const status = c.status === 'retired' ? 'retired' : 'active';
  const retired = status === 'retired';
  const due = hasCadence && !c.done && !retired && overdue != null && overdue >= 0;
  // Birthday today (by month/day), and "coming up within two weeks".
  let bdaySoon = false;
  let bdayToday = false;
  if (bday) {
    bdayToday = bday.getMonth() === today.getMonth() && bday.getDate() === today.getDate();
    let next = new Date(today.getFullYear(), bday.getMonth(), bday.getDate());
    if (next < today) next = new Date(today.getFullYear() + 1, bday.getMonth(), bday.getDate());
    const until = daysBetween(today, next);
    bdaySoon = until >= 0 && until <= 14;
  }
  // The same two questions the birthday above asks — today? within a
  // fortnight? — answered by the shared helper.
  const anniv = annualDateInfo(anniversary, today);
  return {
    ...c, _last: last, _bday: bday, _bdaySoon: bdaySoon, _bdayToday: bdayToday,
    _anniv: anniv, _annivText: anniv ? formatAnnualDate(anniversary) : '',
    _annivToday: !!anniv?.isToday, _annivSoon: !!anniv && anniv.daysUntil <= 14,
    _reachDay: reachDay, _overdue: overdue, _daysSince: daysSince,
    _hasCadence: hasCadence, _status: status, _retired: retired, _due: due,
  };
}

// The comparable value for a contact under a given sort column. Returns null
// for "empty" values, which always sort to the bottom regardless of direction.
function sortValue(c, key) {
  switch (key) {
    case 'lastReachOut': return c._last ? c._last.getTime() : null;
    case 'check': return c.done ? 1 : 0;
    case 'person': return (c.name || '').toLowerCase() || null;
    case 'note': return (c.note || '').toLowerCase() || null;
    case 'category': return (c.category || '').toLowerCase() || null;
    case 'overdue': return c._overdue ?? null;
    case 'days': return c._hasCadence ? c.cadenceDays : null;
    case 'birthday': return c._bday ? c._bday.getMonth() * 100 + c._bday.getDate() : null;
    case 'anniversary': return c._anniv ? c._anniv.month * 100 + c._anniv.day : null;
    case 'status': return c._status || 'active';
    // Sort by the first extra DOB's month/day, matching how Birthday sorts.
    case 'dobs': {
      for (const f of DETAIL_DOBS) {
        const d = parseKey(c[f.dateKey]);
        if (d) return d.getMonth() * 100 + d.getDate();
      }
      return null;
    }
    case 'workNote': case 'healthNote': case 'otherNote':
      return (c[key] || '').toLowerCase() || null;
    default: return null;
  }
}

function compareRows(a, b, key, dir) {
  const va = sortValue(a, key);
  const vb = sortValue(b, key);
  const aEmpty = va === null || va === undefined;
  const bEmpty = vb === null || vb === undefined;
  if (aEmpty && bEmpty) return 0;
  if (aEmpty) return 1;   // empties always last
  if (bEmpty) return -1;
  const cmp = typeof va === 'string' ? va.localeCompare(vb) : va - vb;
  return dir === 'asc' ? cmp : -cmp;
}

// "Every N days" as typed → a whole number of days (at least 1), or null for
// blank / unusable input, which means no cadence.
function parseCadence(text) {
  const n = parseInt(String(text ?? '').trim(), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

const BLANK_FORM = { name: '', category: 'Family', method: 'Text', cadenceDays: '', lastReachOut: todayKey(), note: '', birthday: '', ...detailDraftFrom(null) };

// Columns the user can show/hide (Person is always on).
// `off` columns start hidden so the table doesn't suddenly widen for people who
// never asked for them — tick them on in the Columns menu.
const COLS_KEY = 'rally.reachout.cols';
const COLUMNS = [
  { key: 'lastReachOut', label: 'Last Reach Out' },
  { key: 'check', label: 'Done ✓' },
  { key: 'note', label: "What's going on" },
  { key: 'category', label: 'Category' },
  { key: 'overdue', label: 'Overdue' },
  { key: 'days', label: 'Days' },
  { key: 'birthday', label: 'Birthday' },
  { key: 'anniversary', label: 'Anniversary' },
  { key: 'dobs', label: 'Other DOBs', off: true },
  { key: 'workNote', label: 'Work', off: true },
  { key: 'healthNote', label: 'Health', off: true },
  { key: 'otherNote', label: 'Other', off: true },
  { key: 'status', label: 'Status' },
  { key: 'friend', label: 'Friend' },
];
function loadColVis() {
  const base = Object.fromEntries(COLUMNS.map(c => [c.key, !c.off]));
  try {
    const saved = JSON.parse(localStorage.getItem(COLS_KEY) || '{}');
    return { ...base, ...(saved && typeof saved === 'object' ? saved : {}) };
  } catch { return base; }
}

// Below this width we switch to the phone layout: Person leads, the Last Reach
// Out and check columns are hidden, and the name long-presses to mark reached-out.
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

// How long to hold the name before it counts as "reached out today". The fill
// bar animates over the same duration, so the two must stay in sync.
const HOLD_MS = 650;

// The Person cell. On desktop it's a plain name (a row click opens the editor).
// On mobile the name is the whole row: a quick tap opens the "Reached out?"
// yes/no popup, and a press-and-hold (a bar runs across the name) opens the
// full details popup.
function PersonCell({ name, warning, isMobile, onTap, onHold, onRemove }) {
  const [holding, setHolding] = useState(false);
  const timerRef = useRef(null);
  const heldRef = useRef(false);

  function clearTimer() {
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
  }
  function startPress() {
    heldRef.current = false;
    setHolding(true);
    clearTimer();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      heldRef.current = true; // crossed into a hold → details, not a tap
      setHolding(false);
      try { navigator.vibrate?.(15); } catch { /* unsupported */ }
      onHold();
    }, HOLD_MS);
  }
  function endPress() {
    // Released, left, or cancelled by a scroll: no longer a hold.
    clearTimer();
    setHolding(false);
  }
  useEffect(() => clearTimer, []);

  const warn = warning && <span role="img" aria-label={warning} title={warning}> ⚠️</span>;

  // The × sits by the name: the table is wider than the page, so in a last
  // column it was scrolled out of sight.
  if (!isMobile) {
    return (
      <td className={styles.person}>
        <div className={styles.personRow}>
          <span>{name}{warn}</span>
          <button type="button" className={styles.iconBtn} onClick={e => { e.stopPropagation(); onRemove(); }} title="Remove from Reach Out" aria-label="Remove from Reach Out">×</button>
        </div>
      </td>
    );
  }

  return (
    <td
      className={styles.personHold}
      onPointerDown={startPress}
      onPointerUp={endPress}
      onPointerLeave={endPress}
      onPointerCancel={endPress}
      onClick={(e) => {
        e.stopPropagation();
        // A tap acts on the click, not on release: the click comes after, and
        // would land on whatever the popup had just put under the finger.
        if (!heldRef.current) onTap();
      }}
      onContextMenu={(e) => e.preventDefault()}
    >
      <span
        className={styles.holdBar}
        aria-hidden="true"
        style={holding ? { width: '100%', transition: `width ${HOLD_MS}ms linear` } : { width: 0, transition: 'none' }}
      />
      <span className={styles.personName}>{name}{warn}</span>
    </td>
  );
}

// The small "Follow up" date beside a note. From that day the person shows on
// the follow-up card at the top of the page until it's marked done.
function FollowUpPicker({ value, onChange, what, className = styles.input, inline = false }) {
  return (
    // A div, not a <label>: a label re-sends the click to the date button inside
    // it, which opens the calendar and shuts it again in the same tap.
    <div className={inline ? styles.followPickInline : styles.followPick}>
      <span className={styles.followPickLabel} aria-hidden="true">🔔 Follow up</span>
      <DateField
        className={className}
        value={value || ''}
        onChange={e => onChange(e.target.value || '')}
        title="Show a follow-up for this person on this day"
        ariaLabel={`Follow-up date for ${what}`}
      />
    </div>
  );
}

export function ReachOutPage() {
  const { user } = useAuth();
  const isMobile = useIsMobile();
  const [contacts, setContacts] = useState(null); // null = loading
  const [friendsList, setFriendsList] = useState([]);
  const [friendsLoaded, setFriendsLoaded] = useState(false);
  const [pushStatus, setPushStatus] = useState(null); // push registration outcome (native only)
  const [textLog, setTextLog] = useState(null); // { token, lastAt, lastMatched } once received texts are set up
  const [heardFrom, setHeardFrom] = useState({}); // contact id -> the day they last texted
  const [friendDraft, setFriendDraft] = useState({}); // per-row in-progress typeahead text
  const [categoryFilter, setCategoryFilter] = useState('all');
  const [dueOnly, setDueOnly] = useState(false);
  const [editingId, setEditingId] = useState(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState(BLANK_FORM);
  const [confirmReach, setConfirmReach] = useState(null); // contact pending the tap "Reached out?" popup
  const [justReached, setJustReached] = useState(null); // { how, before } once that popup has opened a call or text
  const [detailsContact, setDetailsContact] = useState(null); // contact whose details popup (long-press) is open
  const [detailsDraft, setDetailsDraft] = useState(null); // in-progress edits inside that popup
  const [detailsCadence, setDetailsCadence] = useState(''); // the popup's "Every N days" box, as typed
  const detailsSavedRef = useRef(null); // last values written for the open contact, so re-saves are no-ops
  const contactsRef = useRef(null); // always-current list, so blur/close saves never write a stale snapshot
  const [colVis, setColVis] = useState(loadColVis);
  // Default sort: Overdue largest→smallest (matches the source sheet).
  const [sortKey, setSortKey] = useState('overdue');
  const [sortDir, setSortDir] = useState('desc');

  function onSort(key) {
    if (sortKey === key) {
      setSortDir(d => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortKey(key);
      // Numeric/date columns feel natural starting high→low; text starts A→Z.
      setSortDir(['overdue', 'days', 'lastReachOut', 'birthday', 'anniversary', 'dobs', 'check'].includes(key) ? 'desc' : 'asc');
    }
  }
  const sortArrow = (key) => (sortKey === key ? (sortDir === 'asc' ? ' ▲' : ' ▼') : '');

  function toggleCol(key) {
    setColVis(prev => {
      const next = { ...prev, [key]: !prev[key] };
      try { localStorage.setItem(COLS_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
  }

  useEffect(() => {
    if (!user) return;
    const unsub = onSnapshot(doc(db, 'users', user.uid), (snap) => {
      const data = snap.exists() ? snap.data() : {};
      const list = Array.isArray(data.reachOuts) ? data.reachOuts : [];
      contactsRef.current = list;
      setContacts(list);
      setPushStatus(data.pushStatus || null);
      setTextLog(data.textLog || null);
      setHeardFrom(data.heardFrom || {});
    }, () => { contactsRef.current = []; setContacts([]); });
    return unsub;
  }, [user]);

  // The user's Friends-page contacts, for linking each reach-out person.
  useEffect(() => {
    if (!user) return;
    const unsub = onSnapshot(collection(db, 'users', user.uid, 'friends'), (snap) => {
      setFriendsLoaded(true);
      setFriendsList(snap.docs
        .map(d => ({
          id: d.id, name: d.data().name || '', phone: d.data().phone || '', anniversary: d.data().anniversary || '',
          kids: Array.isArray(d.data().kids) ? d.data().kids : [],
          isMom: d.data().isMom === true, isDad: d.data().isDad === true,
          holidayTags: holidayTagsOf(d.data()),
          profile: Array.isArray(d.data().profile) ? d.data().profile : [],
        }))
        .sort((a, b) => a.name.localeCompare(b.name)));
    }, () => setFriendsList([]));
    return unsub;
  }, [user]);

  const today = useMemo(() => { const d = new Date(); d.setHours(0, 0, 0, 0); return d; }, []);

  const [saveError, setSaveError] = useState('');
  async function persist(next) {
    contactsRef.current = next;
    setContacts(next); // optimistic
    if (user) {
      try { await setDoc(doc(db, 'users', user.uid), { reachOuts: next }, { merge: true }); }
      catch (err) { console.error('Failed to save reach-outs:', err); setSaveError(err.message || 'unknown error'); return; }
      setSaveError('');
    }
  }

  async function importSeed() {
    const seeded = REACH_OUT_SEED.map(c => ({ id: genId(), ...c }));
    await persist(seeded);
  }

  function startAdd() {
    setForm({ ...BLANK_FORM, lastReachOut: todayKey() });
    setAdding(true);
    setEditingId(null);
  }

  function startEdit(c) {
    // Read the live row, not the caller's snapshot — the details popup hands us a
    // decorated copy taken before its own inline edits were written.
    const cur = (contactsRef.current || []).find(x => x.id === c.id) || c;
    setForm({
      name: cur.name || '', category: cur.category || 'Family', method: cur.method || 'Text',
      cadenceDays: cur.cadenceDays == null ? '' : String(cur.cadenceDays),
      lastReachOut: cur.lastReachOut || '', note: cur.note || '', birthday: cur.birthday || '',
      ...detailDraftFrom(cur),
      friendId: cur.friendId || '', friendText: null,
    });
    setEditingId(c.id);
    setAdding(false);
  }

  function cancelForm() { setAdding(false); setEditingId(null); }

  // Who the person in the form is mapped to in Contacts. `friendText` is null
  // until the field is typed in, so the link shows even if contacts load late.
  // null = mapped to no one; undefined = a typed name that isn't a contact.
  const formLinked = friendsList.find(f => f.id === form.friendId) || null;
  const formFriend = (() => {
    if (form.friendText == null) return formLinked;
    const typed = normalizeName(form.friendText);
    if (!typed) return null;
    // Two contacts can share a name: retyping the linked one keeps that one.
    if (formLinked && normalizeName(formLinked.name) === typed) return formLinked;
    return friendsList.find(f => normalizeName(f.name) === typed);
  })();
  // The field and its ↗ show a new mapping before Save, so say it isn't kept yet.
  const savedFriendId = (contacts || []).find(c => c.id === editingId)?.friendId || '';
  const mappingUnsaved = !!editingId && form.friendText != null && formFriend !== undefined
    && (formFriend?.id || '') !== savedFriendId;

  async function saveForm() {
    if (!form.name.trim()) return;
    const payload = {
      name: form.name.trim(),
      category: form.category.trim() || 'Family',
      method: form.method || 'Text',
      cadenceDays: parseCadence(form.cadenceDays),
      lastReachOut: form.lastReachOut || '',
      note: form.note.trim(),
      birthday: form.birthday || '',
      ...detailPayloadFrom(form),
      // Only when the field was touched: a name that matches no contact leaves
      // the link as it was, the same as the Friend column.
      ...(form.friendText != null && formFriend !== undefined ? { friendId: formFriend?.id || '' } : {}),
    };
    const list = contacts || [];
    let next;
    if (adding) {
      next = [...list, { id: genId(), done: false, ...payload }];
    } else {
      next = list.map(c => c.id === editingId ? { ...c, ...payload } : c);
    }
    await persist(next);
    cancelForm();
  }

  // The check column doubles as "reached out today": checking it stamps the
  // last reach-out to today (so the row drops down the overdue sort); unchecking
  // just clears the flag and leaves the date.
  async function toggleDone(id) {
    const next = (contacts || []).map(c => {
      if (c.id !== id) return c;
      return c.done ? { ...c, done: false } : { ...c, done: true, lastReachOut: todayKey() };
    });
    await persist(next);
  }

  // The "Reached out?" popup: mark done, stamp today and log how ('Text', 'Call'
  // or '' for a plain yes). Unlike the checkbox toggle, it never un-marks.
  async function markReachedOut(id, how = '') {
    await persist((contactsRef.current || []).map(c => c.id === id ? withReachOut(c, todayKey(), how) : c));
  }

  // Open the dialer or Messages, log it, and leave the popup up with an undo:
  // there's no way to know whether the call or text went through.
  function startReachOut(id, how, href) {
    const before = (contactsRef.current || []).find(c => c.id === id);
    if (!before) return;
    markReachedOut(id, how);
    setJustReached({ how, before });
    window.location.assign(href);
  }
  function closeConfirm() {
    setConfirmReach(null);
    setJustReached(null);
  }
  async function undoReached() {
    const { before } = justReached;
    closeConfirm();
    await persist((contactsRef.current || []).map(c => c.id === before.id ? undoReachOut(c, before) : c));
  }

  // The long-press details popup edits the DOB/notes fields in place. Edits live
  // in a local draft and are written on blur and again on close, so a half-typed
  // note doesn't hit Firestore on every keystroke.
  function openDetails(c) {
    const draft = detailDraftFrom(c);
    detailsSavedRef.current = draft;
    setDetailsDraft(draft);
    setDetailsCadence(c._hasCadence ? String(c.cadenceDays) : '');
    setDetailsContact(c);
  }

  // The popup's "Every N days" box. Blank clears the cadence (no more nudges);
  // anything else is a whole number of days, at least 1 — same rule as the form.
  async function saveDetailsCadence(text) {
    const id = detailsContact?.id;
    if (!id) return;
    const cadenceDays = parseCadence(text);
    const cur = (contactsRef.current || []).find(c => c.id === id);
    if (!cur || (cur.cadenceDays ?? null) === cadenceDays) return;
    await persist((contactsRef.current || []).map(c => c.id === id ? { ...c, cadenceDays } : c));
  }

  async function saveDetailsDraft(draft) {
    const id = detailsContact?.id;
    if (!id || !draft) return;
    const clean = Object.fromEntries(DETAIL_FIELDS.map(k => [k, (draft[k] || '').trim()]));
    const saved = detailsSavedRef.current || {};
    if (DETAIL_FIELDS.every(k => clean[k] === (saved[k] || '').trim())) return;
    detailsSavedRef.current = clean;
    await persist((contactsRef.current || []).map(c => c.id === id ? { ...c, ...clean } : c));
  }

  function closeDetails() {
    saveDetailsDraft(detailsDraft);
    saveDetailsCadence(detailsCadence);
    setDetailsContact(null);
    setDetailsDraft(null);
    detailsSavedRef.current = null;
  }

  async function remove(id) {
    const c = (contacts || []).find(x => x.id === id);
    if (!confirm(`Remove ${c?.name || 'this person'} from Reach Out?`)) return;
    await persist((contacts || []).filter(x => x.id !== id));
  }

  async function setStatus(id, status) {
    const next = (contacts || []).map(c => c.id === id ? { ...c, status } : c);
    await persist(next);
  }

  async function setFriendLink(id, friendId) {
    const next = (contacts || []).map(c => c.id === id ? { ...c, friendId } : c);
    await persist(next);
  }

  // Typeahead handlers for the Friend column. Resolve the typed text to a
  // same-named Friends contact; an exact match links it, empty clears it.
  function onFriendInput(c, text) {
    setFriendDraft(prev => ({ ...prev, [c.id]: text }));
    const match = friendsList.find(f => normalizeName(f.name) === normalizeName(text));
    if (match) { if (match.id !== c.friendId) setFriendLink(c.id, match.id); }
    else if (!text.trim() && c.friendId) setFriendLink(c.id, '');
  }
  function onFriendBlur(c, text) {
    setFriendDraft(prev => { const n = { ...prev }; delete n[c.id]; return n; });
    const match = friendsList.find(f => normalizeName(f.name) === normalizeName(text));
    if (match) { if (match.id !== c.friendId) setFriendLink(c.id, match.id); }
    else if (!text.trim() && c.friendId) setFriendLink(c.id, '');
    // No match + non-empty: leave the existing link; clearing the draft reverts
    // the field to the linked friend's name.
  }

  async function mapAllPredicted(predictions) {
    const ids = Object.keys(predictions);
    if (ids.length === 0) { alert('No predicted matches to map.'); return; }
    if (!confirm(`Map ${ids.length} ${ids.length === 1 ? 'person' : 'people'} to their predicted Friends contact?`)) return;
    const next = (contacts || []).map(c => predictions[c.id] ? { ...c, friendId: predictions[c.id].id } : c);
    await persist(next);
  }

  const annivByFriend = useMemo(
    () => new Map(friendsList.filter(f => f.anniversary).map(f => [f.id, f.anniversary])),
    [friendsList],
  );
  // Friends with a kid whose birthday is today → those kids, with the age they
  // turn. Kids live on the Friends record, so like anniversaries they reach a
  // row only through its linked friend.
  const kidsTodayByFriend = useMemo(() => {
    const map = new Map();
    for (const f of friendsList) {
      const kids = kidsWithBirthdayToday(f.kids, today);
      if (kids.length) map.set(f.id, kids);
    }
    return map;
  }, [friendsList, today]);
  // Mother's Day / Father's Day, when today is one: the friends ticked Mom
  // (or Dad) on their Friends pop-up. Like kids, the tag lives on the Friends
  // record and reaches a row only through its linked friend.
  const parentHoliday = useMemo(() => parentHolidayOn(today), [today]);
  const parentFriends = useMemo(() => parentsFor(friendsList, parentHoliday), [friendsList, parentHoliday]);
  const parentFriendIds = useMemo(() => new Set(parentFriends.map(f => f.id)), [parentFriends]);
  const decorated = useMemo(
    () => (contacts || []).map(c => {
      const row = decorate(c, today, annivByFriend.get(c.friendId) || '');
      // Retired means stop nudging — kids' birthdays and Mother's Day included.
      return {
        ...row,
        _kidsToday: row._retired ? [] : (kidsTodayByFriend.get(c.friendId) || []),
        _parentToday: !row._retired && !!c.friendId && parentFriendIds.has(c.friendId),
      };
    }),
    [contacts, today, annivByFriend, kidsTodayByFriend, parentFriendIds],
  );
  const categories = useMemo(() => {
    const set = new Set(decorated.map(c => c.category).filter(Boolean));
    return [...set].sort();
  }, [decorated]);
  const dueCount = decorated.filter(c => c._due).length;

  const visible = useMemo(() => {
    let rows = decorated;
    if (categoryFilter !== 'all') rows = rows.filter(c => c.category === categoryFilter);
    if (dueOnly) rows = rows.filter(c => c._due);
    return [...rows].sort((a, b) => {
      // Phone layout: today's birthdays ride above everything else, whatever
      // the chosen sort — they're the one reach-out that can't slip a day.
      if (isMobile && !!a._bdayToday !== !!b._bdayToday) return a._bdayToday ? -1 : 1;
      // Then anyone whose kid has a birthday today, on every layout — the
      // call is today's or it's late.
      const ak = a._kidsToday.length > 0;
      const bk = b._kidsToday.length > 0;
      if (ak !== bk) return ak ? -1 : 1;
      // On Mother's / Father's Day the moms (or dads) sit together just below,
      // so they're called as a group rather than wherever the sort put them.
      if (a._parentToday !== b._parentToday) return a._parentToday ? -1 : 1;
      return compareRows(a, b, sortKey, sortDir);
    });
  }, [decorated, categoryFilter, dueOnly, sortKey, sortDir, isMobile]);

  // Everyone whose birthday is today — the phone's hero card at the top of the
  // page. Retired contacts stay out of it.
  const birthdaysToday = useMemo(
    () => decorated.filter(c => c._bdayToday && !c._retired),
    [decorated],
  );

  // Every friend whose anniversary lands today, paired with the reach-out row
  // they're linked to when there is one. Read off the Friends list rather than
  // the contacts: an anniversary is worth knowing about for someone who was
  // never added to the rotation, and that person has no row to hang it on.
  const anniversariesToday = useMemo(() => {
    const rowByFriend = new Map();
    for (const c of decorated) {
      if (c.friendId && !rowByFriend.has(c.friendId)) rowByFriend.set(c.friendId, c);
    }
    return friendsList
      .map(f => ({ friend: f, info: annualDateInfo(f.anniversary, today), contact: rowByFriend.get(f.id) || null }))
      // A retired row means "stop nudging me about this person", and that
      // covers their anniversary as much as their cadence.
      .filter(x => x.info?.isToday && !x.contact?._retired);
  }, [friendsList, decorated, today]);

  // Every friend with a kid's birthday today, paired with their reach-out row
  // when they have one — the anniversary card's rules exactly: read off the
  // Friends list so a friend outside the rotation still shows, and a retired
  // row keeps its person out.
  const kidBirthdaysToday = useMemo(() => {
    const rowByFriend = new Map();
    for (const c of decorated) {
      if (c.friendId && !rowByFriend.has(c.friendId)) rowByFriend.set(c.friendId, c);
    }
    return friendsList
      .filter(f => kidsTodayByFriend.has(f.id))
      .map(f => ({ friend: f, kids: kidsTodayByFriend.get(f.id), contact: rowByFriend.get(f.id) || null }))
      .filter(x => !x.contact?._retired);
  }, [friendsList, decorated, kidsTodayByFriend]);

  // The Mother's / Father's Day card: every tagged parent, with their reach-out
  // row when they have one — the anniversary card's rules again.
  const parentsToday = useMemo(() => {
    const rowByFriend = new Map();
    for (const c of decorated) {
      if (c.friendId && !rowByFriend.has(c.friendId)) rowByFriend.set(c.friendId, c);
    }
    return parentFriends
      .map(f => ({ friend: f, contact: rowByFriend.get(f.id) || null }))
      .filter(x => !x.contact?._retired);
  }, [parentFriends, decorated]);

  // Any other holiday starting today that someone was tagged with on their
  // Friends pop-up ("Holiday reach-out") — one card per holiday.
  const holidayGroupsToday = useMemo(() => {
    const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const rowByFriend = new Map();
    for (const c of decorated) {
      if (c.friendId && !rowByFriend.has(c.friendId)) rowByFriend.set(c.friendId, c);
    }
    return holidayReachOutsOn(friendsList, loadHolidays(), iso)
      .map(g => ({
        holiday: g.holiday,
        people: g.friends.map(f => ({ friend: f, contact: rowByFriend.get(f.id) || null })).filter(x => !x.contact?._retired),
      }))
      .filter(g => g.people.length > 0);
  }, [friendsList, decorated, today]);

  // Follow-ups set on a friend's Pains (their Friends pop-up) that have come
  // due, with the reach-out row they're linked to when there is one. Unlike the
  // cards above, a retired row doesn't hide these: retiring stops the standing
  // nudges, and this is a date someone picked on purpose. It stays until it's
  // marked done or the date is moved.
  const followUpsDue = useMemo(() => {
    const iso = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const rowByFriend = new Map();
    for (const c of decorated) {
      if (c.friendId && !rowByFriend.has(c.friendId)) rowByFriend.set(c.friendId, c);
    }
    // One card per person: a friend's dated Pains and their reach-out row's
    // dated notes (What's going on / Work / Health / Other) share it.
    const groups = new Map();
    const order = [];
    const groupFor = (key, init) => {
      if (!groups.has(key)) { groups.set(key, { key, items: [], ...init }); order.push(key); }
      return groups.get(key);
    };
    for (const x of dueFollowUps(friendsList, iso)) {
      const contact = rowByFriend.get(x.friend.id) || null;
      const g = groupFor(contact ? `c:${contact.id}` : `f:${x.friend.id}`, { friend: x.friend, contact, name: x.friend.name });
      for (const it of x.items) g.items.push({ ...it, kind: 'pain', key: `p:${it.itemId}`, when: followUpWhen(it.date, iso) });
    }
    for (const x of dueNoteFollowUps(decorated, iso)) {
      const friend = x.contact.friendId ? friendsList.find(f => f.id === x.contact.friendId) || null : null;
      const g = groupFor(`c:${x.contact.id}`, { friend, contact: x.contact, name: x.contact.name });
      for (const it of x.items) {
        g.items.push({ ...it, kind: 'note', key: `n:${it.dateKey}`, under: it.label, text: it.text, when: followUpWhen(it.date, iso) });
      }
    }
    return order.map(k => groups.get(k)).map(g => ({ ...g, items: g.items.sort((a, b) => a.date.localeCompare(b.date)) }))
      .sort((a, b) => a.items[0].date.localeCompare(b.items[0].date) || (a.name || '').localeCompare(b.name || ''));
  }, [friendsList, decorated, today]);
  const followUpCount = followUpsDue.reduce((n, x) => n + x.items.length, 0);

  // Move a follow-up to another day. A later date takes it off this card until
  // then; it comes back on that day.
  async function moveFollowUp(friend, itemId, date) {
    if (!user || !date) return;
    try {
      await updateDoc(doc(db, 'users', user.uid, 'friends', friend.id), { profile: setFollowUp(friend.profile, itemId, date) });
    } catch (err) {
      console.error('Could not move the follow-up:', err);
    }
  }

  // "Done": take the date off that line. The pain itself stays on the friend.
  async function finishFollowUp(friend, itemId) {
    if (!user) return;
    try {
      await updateDoc(doc(db, 'users', user.uid, 'friends', friend.id), { profile: clearFollowUp(friend.profile, itemId) });
    } catch (err) {
      console.error('Could not clear the follow-up:', err);
      window.alert('Could not mark that follow-up done. Please try again.');
    }
  }

  // A note follow-up lives on the reach-out row itself: move it, or clear it
  // ("Done") — the note's text stays.
  async function setNoteFollowUp(contactId, dateKey, date) {
    const list = contactsRef.current || [];
    if (!list.some(c => c.id === contactId)) return;
    await persist(list.map(c => c.id === contactId ? { ...c, [dateKey]: date || '' } : c));
    // Keep an open details popup's draft in step, so closing it doesn't write the old date back.
    if (detailsContact?.id === contactId) {
      setDetailsDraft(d => (d ? { ...d, [dateKey]: date || '' } : d));
      if (detailsSavedRef.current) detailsSavedRef.current = { ...detailsSavedRef.current, [dateKey]: date || '' };
    }
  }

  // Fuzzy-predicted Friends match for each unlinked person (id -> friend).
  const predictions = useMemo(() => predictMatches(contacts, friendsList), [contacts, friendsList]);
  // Whose texts the iPhone log could miss. Only once it's set up, and only once
  // Contacts are in, or everyone would look unmapped for a moment.
  const textProblems = useMemo(
    () => (textLog?.token && friendsLoaded ? textLogProblems(contacts, friendsList, heardFrom) : new Map()),
    [textLog?.token, friendsLoaded, contacts, friendsList, heardFrom],
  );
  const predictedCount = Object.keys(predictions).length;

  // Daily goal: reach out to at least one family member and one friend today.
  const todayK = todayKey();

  // One person on a holiday card (Mother's / Father's Day, or a tagged holiday).
  const holidayPersonCard = ({ friend, contact }) => {
    const reachedAlready = contact?.lastReachOut === todayK;
    const meta = [contact?.category, contact?.method ? `${contact.method} them` : null].filter(Boolean).join(' · ');
    return (
      <div key={friend.id} className={styles.bdayCard}>
        {contact
          ? <button className={styles.bdayName} onClick={() => openDetails(contact)}>{friend.name}</button>
          : <Link className={styles.bdayName} to={`/friends?open=${friend.id}`}>{friend.name}</Link>}
        {meta && <p className={styles.bdayMeta}>{meta}</p>}
        {contact?.note && <p className={styles.bdayNote}>{contact.note}</p>}
        <div className={styles.bdayActions}>
          {contact && (reachedAlready
            ? <span className={styles.bdayDone}>✅ Reached out today</span>
            : <button className={styles.bdayBtn} onClick={() => setConfirmReach(contact)}>Reach out now</button>)}
          {contact
            ? <button className={styles.bdayBtnGhost} onClick={() => openDetails(contact)}>Details</button>
            : <Link className={styles.bdayBtnGhost} to={`/friends?open=${friend.id}`}>Open in Contacts</Link>}
        </div>
      </div>
    );
  };

  const reachedToday = (match) => (contacts || []).some(c => c.lastReachOut === todayK && match(c.category || ''));
  const reachedFamilyToday = reachedToday(cat => cat === 'Family');
  const reachedFriendToday = reachedToday(cat => /friend/i.test(cat));
  const dailyNeeds = [
    ...(!reachedFamilyToday ? ['a family member'] : []),
    ...(!reachedFriendToday ? ['a friend'] : []),
  ];
  // How many distinct people were reached out to today (stamped lastReachOut).
  // Past 2, the day counts as done.
  const reachedTodayCount = (contacts || []).filter(c => c.lastReachOut === todayK).length;
  const completedToday = reachedTodayCount > 2;

  // Who has texted you today (api/text-received.js). Not counted above: hearing
  // from someone isn't reaching out to them.
  const heardToday = (contacts || []).filter(c => heardFrom[c.id] === todayK);

  // On mobile, Last Reach Out and the check column are hidden (the data is still
  // tracked); the name long-press replaces the checkbox.
  const showLast = !isMobile && colVis.lastReachOut !== false;
  const showCheck = !isMobile && colVis.check !== false;

  if (contacts === null) {
    return <div className={styles.page}><div className={styles.header}><h1 className={styles.title}>Reach Out</h1></div><p className={styles.muted}>Loading…</p></div>;
  }

  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>Reach Out</h1>
          <p className={styles.subtitle}>
            {dueCount > 0 ? `${dueCount} due now` : 'All caught up 🎉'} · {decorated.length} {decorated.length === 1 ? 'person' : 'people'} · {reachedTodayCount} reached out today
          </p>
        </div>
        <div className={styles.headerActions}>
          <button className={styles.btnPrimary} onClick={startAdd}>+ Add person</button>
        </div>
      </div>

      {/* Phone: the birthday card sits above everything else on the page, with
          the name big enough to read at a glance and a one-tap way to act on
          it. Desktop keeps the golden row in the table instead. */}
      {isMobile && birthdaysToday.length > 0 && (
        <section className={styles.bdayHero} aria-label="Birthdays today">
          <div className={styles.bdayHeroTop}>
            <span className={styles.bdayHeroCake} aria-hidden="true">🎂</span>
            <span className={styles.bdayHeroKicker}>
              {birthdaysToday.length === 1 ? "It's their birthday today" : `${birthdaysToday.length} birthdays today`}
            </span>
          </div>
          {birthdaysToday.map(c => {
            const reachedToday = c.lastReachOut === todayK;
            const meta = [c.category, c.method ? `${c.method} them` : null].filter(Boolean).join(' · ');
            return (
              <div key={c.id} className={styles.bdayCard}>
                <button className={styles.bdayName} onClick={() => openDetails(c)}>{c.name}</button>
                {meta && <p className={styles.bdayMeta}>{meta}</p>}
                {c.note && <p className={styles.bdayNote}>{c.note}</p>}
                <div className={styles.bdayActions}>
                  {reachedToday ? (
                    <span className={styles.bdayDone}>✅ Wished today</span>
                  ) : (
                    <button className={styles.bdayBtn} onClick={() => setConfirmReach(c)}>Reach out now</button>
                  )}
                  <button className={styles.bdayBtnGhost} onClick={() => openDetails(c)}>Details</button>
                </div>
              </div>
            );
          })}
        </section>
      )}

      {/* Anniversaries come off the Friends list, so this card shows on every
          layout — a friend with no reach-out row has nowhere else to appear. */}
      {anniversariesToday.length > 0 && (
        <section className={`${styles.bdayHero} ${styles.annivHero}`} aria-label="Anniversaries today">
          <div className={styles.bdayHeroTop}>
            <span className={styles.bdayHeroCake} aria-hidden="true">💍</span>
            <span className={styles.bdayHeroKicker}>
              {anniversariesToday.length === 1 ? "It's their anniversary today" : `${anniversariesToday.length} anniversaries today`}
            </span>
          </div>
          {anniversariesToday.map(({ friend, info, contact }) => {
            const reachedAlready = contact?.lastReachOut === todayK;
            const meta = [
              formatAnnualDate(friend.anniversary),
              info.years ? `${ordinal(info.years)} anniversary` : null,
              contact?.method ? `${contact.method} them` : null,
            ].filter(Boolean).join(' · ');
            return (
              <div key={friend.id} className={styles.bdayCard}>
                {contact
                  ? <button className={styles.bdayName} onClick={() => openDetails(contact)}>{friend.name}</button>
                  : <Link className={styles.bdayName} to={`/friends?open=${friend.id}`}>{friend.name}</Link>}
                {meta && <p className={styles.bdayMeta}>{meta}</p>}
                {contact?.note && <p className={styles.bdayNote}>{contact.note}</p>}
                <div className={styles.bdayActions}>
                  {contact && (reachedAlready
                    ? <span className={styles.bdayDone}>✅ Reached out today</span>
                    : <button className={styles.bdayBtn} onClick={() => setConfirmReach(contact)}>Reach out now</button>)}
                  {contact
                    ? <button className={styles.bdayBtnGhost} onClick={() => openDetails(contact)}>Details</button>
                    : <Link className={styles.bdayBtnGhost} to={`/friends?open=${friend.id}`}>Open in Contacts</Link>}
                </div>
              </div>
            );
          })}
        </section>
      )}

      {/* A friend's kid's birthday — shown on every layout, like anniversaries,
          since the parent may have no reach-out row to hang it on. */}
      {kidBirthdaysToday.length > 0 && (
        <section className={`${styles.bdayHero} ${styles.kidsHero}`} aria-label="Kids' birthdays today">
          <div className={styles.bdayHeroTop}>
            <span className={styles.bdayHeroCake} aria-hidden="true">🎈</span>
            <span className={styles.bdayHeroKicker}>
              {kidBirthdaysToday.length === 1 ? "Their kid's birthday is today" : `${kidBirthdaysToday.length} friends' kids have birthdays today`}
            </span>
          </div>
          {kidBirthdaysToday.map(({ friend, kids, contact }) => {
            const reachedAlready = contact?.lastReachOut === todayK;
            const meta = [
              kids.map(kidBirthdayLine).join(' · '),
              contact?.method ? `${contact.method} them` : null,
            ].filter(Boolean).join(' · ');
            return (
              <div key={friend.id} className={styles.bdayCard}>
                {contact
                  ? <button className={styles.bdayName} onClick={() => openDetails(contact)}>{friend.name}</button>
                  : <Link className={styles.bdayName} to={`/friends?open=${friend.id}`}>{friend.name}</Link>}
                <p className={styles.bdayMeta}>{meta}</p>
                {contact?.note && <p className={styles.bdayNote}>{contact.note}</p>}
                <div className={styles.bdayActions}>
                  {contact && (reachedAlready
                    ? <span className={styles.bdayDone}>✅ Reached out today</span>
                    : <button className={styles.bdayBtn} onClick={() => setConfirmReach(contact)}>Reach out now</button>)}
                  {contact
                    ? <button className={styles.bdayBtnGhost} onClick={() => openDetails(contact)}>Details</button>
                    : <Link className={styles.bdayBtnGhost} to={`/friends?open=${friend.id}`}>Open in Contacts</Link>}
                </div>
              </div>
            );
          })}
        </section>
      )}

      {/* Mother's Day / Father's Day: everyone ticked Mom (or Dad) on the
          Friends page, gathered in one card so they're reached as a group. */}
      {parentHoliday && parentsToday.length > 0 && (
        <section className={`${styles.bdayHero} ${styles.parentHero}`} aria-label={`${parentHoliday.name} today`}>
          <div className={styles.bdayHeroTop}>
            <span className={styles.bdayHeroCake} aria-hidden="true">{parentHoliday.emoji}</span>
            <span className={styles.bdayHeroKicker}>
              Happy {parentHoliday.name} — {parentsToday.length} {parentsToday.length === 1 ? parentHoliday.label.slice(0, -1) : parentHoliday.label} to reach out to
            </span>
          </div>
          {parentsToday.map(holidayPersonCard)}
        </section>
      )}

      {/* Holidays a contact was tagged with on the Friends pop-up. */}
      {holidayGroupsToday.map(({ holiday, people }) => (
        <section key={holiday.id} className={`${styles.bdayHero} ${styles.parentHero}`} aria-label={`${holiday.name} today`}>
          <div className={styles.bdayHeroTop}>
            <span className={styles.bdayHeroCake} aria-hidden="true">🎉</span>
            <span className={styles.bdayHeroKicker}>
              {holiday.name} — {people.length} {people.length === 1 ? 'person' : 'people'} to reach out to
            </span>
          </div>
          {people.map(holidayPersonCard)}
        </section>
      ))}

      {/* Follow-ups on what someone is dealing with — set on their Friends pop-up
          (Pains) or beside a note on their Reach Out row. Shown from the day
          picked until marked done. */}
      {followUpsDue.length > 0 && (
        <section className={`${styles.bdayHero} ${styles.followHero}`} aria-label="Follow-ups due">
          <div className={styles.bdayHeroTop}>
            <span className={styles.bdayHeroCake} aria-hidden="true">🩹</span>
            <span className={styles.bdayHeroKicker}>
              {followUpCount === 1 ? '1 follow-up to check in on' : `${followUpCount} follow-ups to check in on`}
            </span>
          </div>
          {followUpsDue.map(({ key, name, friend, items, contact }) => (
            <div key={key} className={styles.bdayCard}>
              {contact
                ? <button className={styles.bdayName} onClick={() => openDetails(contact)}>{name}</button>
                : <Link className={styles.bdayName} to={`/friends?open=${friend.id}`}>{name}</Link>}
              <ul className={styles.followList}>
                {items.map(it => {
                  const what = it.text || it.under;
                  return (
                    <li key={it.key} className={styles.followItem}>
                      <span className={styles.followText}>
                        {it.under && it.text && <span className={styles.followUnder}>{it.under} › </span>}
                        {what}
                        <span className={styles.followWhen}>{it.when}</span>
                      </span>
                      <DateField
                        className={styles.followDate}
                        value={it.date}
                        onChange={(e) => (it.kind === 'note'
                          ? setNoteFollowUp(contact.id, it.dateKey, e.target.value)
                          : moveFollowUp(friend, it.itemId, e.target.value))}
                        clearable={false}
                        title="Change the follow-up date"
                        ariaLabel={`Follow-up date for ${what} (${name})`}
                      />
                      <button
                        className={styles.followDone}
                        onClick={() => (it.kind === 'note'
                          ? setNoteFollowUp(contact.id, it.dateKey, '')
                          : finishFollowUp(friend, it.itemId))}
                        aria-label={`Mark the follow-up on ${what} for ${name} done`}
                      >Done</button>
                    </li>
                  );
                })}
              </ul>
              <div className={styles.bdayActions}>
                {contact && (contact.lastReachOut === todayK
                  ? <span className={styles.bdayDone}>✅ Reached out today</span>
                  : <button className={styles.bdayBtn} onClick={() => setConfirmReach(contact)}>Reach out now</button>)}
                {friend
                  ? <Link className={styles.bdayBtnGhost} to={`/friends?open=${friend.id}`}>Open in Contacts</Link>
                  : <button className={styles.bdayBtnGhost} onClick={() => openDetails(contact)}>Details</button>}
              </div>
            </div>
          ))}
        </section>
      )}

      {/* The daily 9am nudge only reaches a device that registered for push, and
          every way that fails is silent on the phone — so say so here. */}
      {isNativeApp() && pushStatus && pushStatus.state !== 'registered' && (
        <div className={styles.warning} role="status">
          <span className={styles.alertIcon}>⚠️</span>
          <span>
            Daily reminders are off — {PUSH_STATUS_TEXT[pushStatus.state] || 'push notifications are not set up'}.
            {pushStatus.message ? ` (${pushStatus.message})` : ''}
          </span>
        </div>
      )}

      {saveError && (
        <div className={styles.warning} role="alert">
          <span className={styles.alertIcon}>⚠️</span>
          <span>Your last change wasn’t saved ({saveError}). Please try it again.</span>
        </div>
      )}

      {contacts.length > 0 && dailyNeeds.length > 0 && (
        <div className={styles.alert} role="status">
          <span className={styles.alertIcon}>🔔</span>
          <span>Reach out to {dailyNeeds.join(' and ')} today.</span>
        </div>
      )}

      {heardToday.length > 0 && (
        <p className={styles.heard}>💬 Texted you today: {heardToday.map((c, i) => (
          <span key={c.id}>{i > 0 && ', '}<button type="button" className={styles.heardName} onClick={() => setConfirmReach(c)}>{c.name}</button></span>
        ))}</p>
      )}

      {completedToday && (
        <div className={styles.completed} role="status">
          <span className={styles.alertIcon}>✅</span>
          <span>Completed for today — you've reached out to {reachedTodayCount} people.</span>
        </div>
      )}

      {contacts.length === 0 && !adding && (
        <div className={styles.emptyCard}>
          <p className={styles.muted}>No one here yet.</p>
          <button className={styles.btnPrimary} onClick={importSeed}>Import starter list ({REACH_OUT_SEED.length} people)</button>
        </div>
      )}

      {(adding || editingId) && (
        <div className={styles.form}>
          <div className={styles.formRow}>
            <label className={styles.field}>
              <span>Name</span>
              <input className={styles.input} value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="Person's name" autoFocus />
            </label>
            <label className={styles.field}>
              <span>Category</span>
              <input className={styles.input} list="reachout-cats" value={form.category} onChange={e => setForm({ ...form, category: e.target.value })} />
              <datalist id="reachout-cats">
                {[...new Set([...KNOWN_CATEGORIES, ...categories])].map(c => <option key={c} value={c} />)}
              </datalist>
            </label>
          </div>
          <div className={styles.field}>
            <span>Mapped to contact</span>
            <div className={styles.mappedRow}>
              <input
                className={styles.input}
                list="reachout-friends"
                value={form.friendText ?? (formLinked?.name || '')}
                onChange={e => setForm({ ...form, friendText: e.target.value })}
                placeholder="Not mapped — type a contact's name"
                aria-label="Mapped to contact"
              />
              {formFriend && (
                <Link to={`/friends?open=${formFriend.id}`} className={styles.friendLink} title="Open in Contacts" aria-label={`Open ${formFriend.name} in Contacts`}>↗</Link>
              )}
              {formFriend === null && editingId && predictions[editingId] && (
                <button
                  type="button"
                  className={styles.friendSuggest}
                  onClick={() => setForm({ ...form, friendId: predictions[editingId].id, friendText: predictions[editingId].name })}
                  title={`Use predicted match: ${predictions[editingId].name}`}
                >≈ {predictions[editingId].name}</button>
              )}
            </div>
            {formFriend === undefined && (
              <span className={styles.mappedHint}>No contact has that exact name, so the mapping won't change.</span>
            )}
            {mappingUnsaved && (
              <span className={styles.mappedUnsaved} role="status">Not saved yet. Tap Save below to keep this change.</span>
            )}
          </div>
          <div className={styles.formRow}>
            <label className={styles.field}>
              <span>Method</span>
              <select className={styles.input} value={form.method} onChange={e => setForm({ ...form, method: e.target.value })}>
                {METHODS.map(m => <option key={m} value={m}>{m}</option>)}
              </select>
            </label>
            <label className={styles.field}>
              <span>Every (days)</span>
              <input className={styles.input} type="number" min="1" value={form.cadenceDays} onChange={e => setForm({ ...form, cadenceDays: e.target.value })} placeholder="e.g. 30" />
            </label>
          </div>
          <div className={styles.formRow}>
            <label className={styles.field}>
              <span>Last reached out</span>
              <DateField className={styles.input} value={form.lastReachOut} onChange={e => setForm({ ...form, lastReachOut: e.target.value })} />
            </label>
            <label className={styles.field}>
              <span>Birthday</span>
              <DateField className={styles.input} value={form.birthday} onChange={e => setForm({ ...form, birthday: e.target.value })} />
            </label>
          </div>
          <div className={styles.field}>
            <span>What's going on</span>
            <div className={styles.noteRow}>
              <input className={styles.input} value={form.note} onChange={e => setForm({ ...form, note: e.target.value })} placeholder="Optional note" aria-label="What's going on" />
              <FollowUpPicker value={form.noteFollowUp} onChange={v => setForm({ ...form, noteFollowUp: v })} what="What's going on" />
            </div>
          </div>
          <div className={styles.field}>
            <span>Other dates of birth</span>
            {DETAIL_DOBS.map(f => (
              <div key={f.dateKey} className={styles.dobRow}>
                <input
                  className={styles.input}
                  value={form[f.labelKey]}
                  onChange={e => setForm({ ...form, [f.labelKey]: e.target.value })}
                  placeholder={f.placeholder}
                  aria-label="Whose date of birth"
                />
                <DateField
                  className={styles.input}
                  value={form[f.dateKey]}
                  onChange={e => setForm({ ...form, [f.dateKey]: e.target.value })}
                  aria-label="Date of birth"
                />
              </div>
            ))}
          </div>
          {DETAIL_NOTES.map(f => (
            <div key={f.key} className={styles.field}>
              <span>{f.label}</span>
              <div className={styles.noteRow}>
                <textarea
                  className={`${styles.input} ${styles.noteInput}`}
                  rows={2}
                  value={form[f.key]}
                  onChange={e => setForm({ ...form, [f.key]: e.target.value })}
                  placeholder={f.placeholder}
                  aria-label={f.label}
                />
                <FollowUpPicker value={form[followUpKeyOf(f.key)]} onChange={v => setForm({ ...form, [followUpKeyOf(f.key)]: v })} what={f.label} />
              </div>
            </div>
          ))}
          <div className={styles.formActions}>
            <button className={styles.btn} onClick={cancelForm}>Cancel</button>
            <button className={styles.btnPrimary} onClick={saveForm} disabled={!form.name.trim()}>{adding ? 'Add' : 'Save'}</button>
          </div>
        </div>
      )}

      {contacts.length > 0 && (
        <div className={styles.filters}>
          <select className={styles.filterSelect} value={categoryFilter} onChange={e => setCategoryFilter(e.target.value)}>
            <option value="all">All categories</option>
            {categories.map(c => <option key={c} value={c}>{c}</option>)}
          </select>
          <button
            className={dueOnly ? styles.toggleActive : styles.toggle}
            onClick={() => setDueOnly(v => !v)}
          >{dueOnly ? '● Due only' : 'Due only'}</button>
          {predictedCount > 0 && (
            <button className={styles.toggleActive} onClick={() => mapAllPredicted(predictions)} title="Link all predicted Friends matches">✨ Map predicted ({predictedCount})</button>
          )}
          <details className={styles.colMenu}>
            <summary className={styles.colMenuBtn}>Columns ▾</summary>
            <div className={styles.colMenuPanel}>
              {COLUMNS.map(col => (
                <label key={col.key} className={styles.colMenuItem}>
                  <input type="checkbox" checked={colVis[col.key] !== false} onChange={() => toggleCol(col.key)} />
                  {col.label}
                </label>
              ))}
            </div>
          </details>
        </div>
      )}

      {textProblems.size > 0 && (
        <details className={styles.textWarn}>
          <summary>⚠️ Texts from {textProblems.size} {textProblems.size === 1 ? 'person' : 'people'} may not be logged</summary>
          <p>Without a mapped contact and phone number, a text is logged only if the name on your iPhone exactly matches the name here or in Contacts. Click a name to fix the mapping. When two people clash, the wrong mapping can be on either one.</p>
          <ul>
            {contacts.filter(c => textProblems.has(c.id)).map(c => {
              const p = textProblems.get(c.id);
              return (
                <li key={c.id}>
                  <button type="button" className={styles.heardName} onClick={() => startEdit(c)}>{c.name}</button>
                  {' — '}{textProblemText(p)}
                  {p.with?.map(o => (
                    <span key={o.id}>{' · '}<button type="button" className={styles.heardName} onClick={() => startEdit(o)}>Edit {o.name}</button></span>
                  ))}
                  {p.friend && <>{' '}<Link to={`/friends?open=${p.friend.id}`} className={styles.friendLink} title="Open in Contacts" aria-label={`Open ${p.friend.name} in Contacts`}>↗</Link></>}
                </li>
              );
            })}
          </ul>
        </details>
      )}

      {contacts.length > 0 && (
        <div className={styles.legend}>
          {textProblems.size > 0 && <span className={styles.legendItem}>⚠️ Texts may not be logged</span>}
          <span className={styles.legendItem}><span className={`${styles.sw} ${styles.swBday}`} />Birthday today</span>
          <span className={styles.legendItem}><span className={`${styles.sw} ${styles.swDone}`} />Reached out this cycle</span>
          <span className={styles.legendItem}><span className={`${styles.sw} ${styles.swRetired}`} />Retired</span>
          <span className={styles.legendItem}><span className={`${styles.sw} ${styles.swBdaySoon}`} />Birthday within 2 weeks</span>
          <span className={styles.legendItem}><span className={`${styles.sw} ${styles.swAnniv}`} />Anniversary today</span>
          <span className={styles.legendItem}><span className={`${styles.sw} ${styles.swKids}`} />Kid's birthday today</span>
          <span className={styles.legendItem}><span className={`${styles.sw} ${styles.swAnnivSoon}`} />Anniversary within 2 weeks</span>
          <span className={styles.legendItem}><b className={styles.over}>+N</b> Overdue</span>
          <span className={styles.legendItem}><b className={styles.overToday}>0</b> Due today</span>
        </div>
      )}

      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead>
            <tr>
              {isMobile && <th className={styles.thSort} onClick={() => onSort('person')}>Person{sortArrow('person')}</th>}
              {showLast && <th className={styles.thSort} onClick={() => onSort('lastReachOut')}>Last Reach Out{sortArrow('lastReachOut')}</th>}
              {showCheck && <th className={`${styles.colCheck} ${styles.thSort}`} title="Reached out today" onClick={() => onSort('check')}>✓{sortArrow('check')}</th>}
              {!isMobile && <th className={styles.thSort} onClick={() => onSort('person')}>Person{sortArrow('person')}</th>}
              {!isMobile && colVis.note !== false && <th className={styles.thSort} onClick={() => onSort('note')}>What's going on{sortArrow('note')}</th>}
              {!isMobile && colVis.category !== false && <th className={styles.thSort} onClick={() => onSort('category')}>Category{sortArrow('category')}</th>}
              {!isMobile && colVis.overdue !== false && <th className={styles.thSort} onClick={() => onSort('overdue')}>Overdue{sortArrow('overdue')}</th>}
              {!isMobile && colVis.days !== false && <th className={styles.thSort} onClick={() => onSort('days')}>Days{sortArrow('days')}</th>}
              {!isMobile && colVis.birthday !== false && <th className={styles.thSort} onClick={() => onSort('birthday')}>Birthday{sortArrow('birthday')}</th>}
              {!isMobile && colVis.anniversary !== false && <th className={styles.thSort} onClick={() => onSort('anniversary')}>Anniversary{sortArrow('anniversary')}</th>}
              {!isMobile && colVis.dobs !== false && <th className={styles.thSort} onClick={() => onSort('dobs')}>Other DOBs{sortArrow('dobs')}</th>}
              {!isMobile && DETAIL_NOTES.map(f => colVis[f.key] !== false && (
                <th key={f.key} className={styles.thSort} onClick={() => onSort(f.key)}>{f.label}{sortArrow(f.key)}</th>
              ))}
              {!isMobile && colVis.status !== false && <th className={styles.thSort} onClick={() => onSort('status')}>Status{sortArrow('status')}</th>}
              {!isMobile && colVis.friend !== false && <th>Friend</th>}
            </tr>
          </thead>
          <tbody>
            {visible.map(c => {
              const problem = textProblems.get(c.id);
              const textWarning = problem ? `Texts may not be logged: ${textProblemText(problem)}` : '';
              const overdueClass = c._overdue == null ? ''
                : c._overdue > 0 ? styles.over
                : c._overdue === 0 ? styles.overToday
                : styles.under;
              const rowClass = c._bdayToday ? styles.trBday
                : c._annivToday ? styles.trAnniv
                : c._kidsToday.length ? styles.trKids
                : c._parentToday ? styles.trParent
                : (c._retired ? styles.trRetired : (c.done ? styles.trDone : ''));
              return (
                <tr key={c.id} className={rowClass} onClick={isMobile ? undefined : () => startEdit(c)} title={isMobile ? undefined : 'Click to edit'}>
                  {isMobile && <PersonCell name={c._bdayToday ? `🎂 ${c.name}` : c._kidsToday.length ? `🎈 ${c.name}` : c._parentToday ? `${parentHoliday.emoji} ${c.name}` : c.name} warning={textWarning} isMobile onTap={() => setConfirmReach(c)} onHold={() => openDetails(c)} />}
                  {showLast && <td>{fmtMDY(c._last)}</td>}
                  {showCheck && (
                    <td className={styles.colCheck} onClick={e => e.stopPropagation()}>
                      <input type="checkbox" checked={!!c.done} onChange={() => toggleDone(c.id)} aria-label="Reached out today" title="Reached out today" />
                    </td>
                  )}
                  {!isMobile && <PersonCell name={c._kidsToday.length ? `🎈 ${c.name}` : c._parentToday ? `${parentHoliday.emoji} ${c.name}` : c.name} warning={textWarning} isMobile={false} onRemove={() => remove(c.id)} />}
                  {!isMobile && colVis.note !== false && <td className={styles.tdNote}>{c.note}</td>}
                  {!isMobile && colVis.category !== false && <td>{c.category}</td>}
                  {!isMobile && colVis.overdue !== false && <td className={`${styles.colNum} ${overdueClass}`}>{c._overdue == null ? '' : c._overdue}</td>}
                  {!isMobile && colVis.days !== false && <td className={styles.colNum}>{c._hasCadence ? c.cadenceDays : ''}</td>}
                  {!isMobile && colVis.birthday !== false && (
                    <td className={c._bdayToday ? '' : (c._bdaySoon ? styles.bdaySoon : '')}>
                      {c._bdayToday && c._bday ? `🎂 ${fmtMDY(c._bday)}` : fmtMDY(c._bday)}
                    </td>
                  )}
                  {!isMobile && colVis.anniversary !== false && (
                    <td className={c._annivToday ? '' : (c._annivSoon ? styles.annivSoon : '')}>
                      {c._annivToday ? `💍 ${c._annivText}` : c._annivText}
                    </td>
                  )}
                  {!isMobile && colVis.dobs !== false && <td>{dobSummary(c)}</td>}
                  {!isMobile && DETAIL_NOTES.map(f => colVis[f.key] !== false && (
                    <td key={f.key} className={styles.tdNote} title={c[f.key] || ''}>{c[f.key] || ''}</td>
                  ))}
                  {!isMobile && colVis.status !== false && (
                    <td onClick={e => e.stopPropagation()}>
                      <select className={styles.statusSelect} value={c._status} onChange={e => setStatus(c.id, e.target.value)} aria-label="Status">
                        <option value="active">Active</option>
                        <option value="retired">Retired</option>
                      </select>
                    </td>
                  )}
                  {!isMobile && colVis.friend !== false && (
                    <td onClick={e => e.stopPropagation()}>
                      <div className={styles.friendCell}>
                        <input
                          className={styles.friendInput}
                          list="reachout-friends"
                          value={friendDraft[c.id] ?? (friendsList.find(f => f.id === c.friendId)?.name || '')}
                          onChange={e => onFriendInput(c, e.target.value)}
                          onBlur={e => onFriendBlur(c, e.target.value)}
                          placeholder="Type a name…"
                          aria-label="Linked friend"
                        />
                        {c.friendId && friendsList.some(f => f.id === c.friendId) && (
                          <Link to={`/friends?open=${c.friendId}`} className={styles.friendLink} title="Open in Friends">↗</Link>
                        )}
                        {!c.friendId && predictions[c.id] && (
                          <button
                            className={styles.friendSuggest}
                            onClick={() => setFriendLink(c.id, predictions[c.id].id)}
                            title={`Use predicted match: ${predictions[c.id].name}`}
                          >≈ {predictions[c.id].name}</button>
                        )}
                      </div>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
        {contacts.length > 0 && visible.length === 0 && (
          <p className={styles.muted}>No one matches this filter.</p>
        )}
        <datalist id="reachout-friends">
          {friendsList.map(f => <option key={f.id} value={f.name} />)}
        </datalist>
      </div>

      {contacts.length > 0 && textLog?.lastAt && <TextTrends user={user} contacts={contacts} todayKey={todayK} stamp={textLog.lastAt} />}

      {contacts.length > 0 && <TextLogSetup user={user} textLog={textLog} />}

      {confirmReach && (() => {
        const c = confirmReach;
        const friend = friendFor(c, friendsList);
        // A computer has no dialer to open, so it keeps the plain question.
        const onPhone = isMobile || isNativeApp();
        const links = onPhone ? reachLinks(friend?.phone) : null;
        const ways = c.method === 'Call' ? ['Call', 'Text'] : ['Text', 'Call'];
        return (
          <div className={styles.overlay} onClick={closeConfirm}>
            <div className={styles.modal} role="dialog" aria-modal="true" aria-label={`Reach out to ${c.name}`} onClick={e => e.stopPropagation()}>
              {justReached ? (
                <>
                  <p className={styles.modalText}>✅ Logged: {howText(justReached.how).toLowerCase()} <b>{c.name}</b> today.</p>
                  <div className={`${styles.modalActions} ${styles.confirmActions}`}>
                    <button className={styles.btn} onClick={undoReached}>Didn’t happen, undo</button>
                    <button className={styles.btnPrimary} onClick={closeConfirm}>Done</button>
                  </div>
                </>
              ) : (
                <>
                  <p className={styles.modalText}>{links ? <>Reach out to <b>{c.name}</b></> : <>Reached out to <b>{c.name}</b> today?</>}</p>
                  {links && (
                    <div className={`${styles.modalActions} ${styles.confirmActions} ${styles.reachWays}`}>
                      {ways.map((how, i) => (
                        <button key={how} className={i === 0 ? styles.btnPrimary : styles.btn} onClick={() => startReachOut(c.id, how, links[how])}>
                          <span aria-hidden="true">{how === 'Call' ? '📞' : '💬'}</span> {how}
                        </button>
                      ))}
                    </div>
                  )}
                  <div className={`${styles.modalActions} ${styles.confirmActions}`}>
                    <button className={styles.btn} onClick={closeConfirm}>{links ? 'Not now' : 'No'}</button>
                    <button className={links ? styles.btn : styles.btnPrimary} onClick={() => { markReachedOut(c.id); closeConfirm(); }}>{links ? 'Already did' : 'Yes'}</button>
                  </div>
                  {onPhone && !links && (
                    <p className={styles.reachHint}>
                      To call or text from here, {friend
                        ? <Link to={`/friends?open=${friend.id}`}>add {friend.name}’s number in Contacts</Link>
                        : <>add them to <Link to="/friends">Contacts</Link> as “{c.name}”, with a number</>}.
                    </p>
                  )}
                </>
              )}
            </div>
          </div>
        );
      })()}

      {detailsContact && detailsDraft && (() => {
        const c = detailsContact;
        const draft = detailsDraft;
        const setField = (key, value) => setDetailsDraft(d => ({ ...d, [key]: value }));
        const friendName = friendsList.find(f => f.id === c.friendId)?.name;
        // Worked out from the box as typed, so the countdown follows the edit.
        const cadence = parseCadence(detailsCadence);
        const overdue = c._last && cadence ? c._daysSince - cadence : null;
        const plural = (n) => `${n} day${n === 1 ? '' : 's'}`;
        const overdueText = overdue == null ? null
          : overdue > 0 ? `${plural(overdue)} overdue`
          : overdue === 0 ? 'due today'
          : `${plural(-overdue)} to go`;
        const nextText = c._last && cadence ? fmtMDY(addDays(c._last, cadence)) : null;
        return (
          <div className={`${styles.overlay} ${styles.detailsOverlay}`} onClick={closeDetails} data-testid="contact-details-overlay">
            <div className={`${styles.modal} ${styles.detailsModal}`} role="dialog" aria-modal="true" aria-label={`${c.name} details`} onClick={e => e.stopPropagation()}>
              {/* Pinned above the scrolling body, so there's always a way out —
                  on a phone the popup can fill nearly the whole screen. */}
              <div className={styles.detailsHead}>
                <h2 className={styles.modalTitle}>{c.name}</h2>
                <button type="button" className={styles.detailsClose} onClick={closeDetails} aria-label="Close" data-testid="contact-details-close">✕</button>
              </div>
              <div className={styles.detailsBody}>
              <dl className={styles.detailList}>
                {c.category && (<><dt>Category</dt><dd>{c.category}</dd></>)}
                {(c.note || draft.noteFollowUp) && (
                  <><dt>What's going on</dt><dd className={styles.noteStack}>
                    {c.note && <span className={styles.noteText}>{c.note}</span>}
                    <FollowUpPicker
                      className={styles.detailInput}
                      value={draft.noteFollowUp}
                      onChange={v => { setField('noteFollowUp', v); saveDetailsDraft({ ...draft, noteFollowUp: v }); }}
                      what="What's going on"
                      inline
                    />
                  </dd></>
                )}
                <dt>Last reach out</dt>
                <dd>{c._last ? `${fmtMDY(c._last)} · ${c._daysSince === 0 ? 'today' : `${plural(c._daysSince)} ago`}` : '—'}</dd>
                {heardFrom[c.id] && (<><dt>Last texted you</dt><dd>{fmtMDY(parseKey(heardFrom[c.id]))}</dd></>)}
                {c.history?.length > 0 && (
                  <><dt>Log</dt><dd>
                    {c.history.slice(0, 5).map(h => <div key={`${h.date}${h.how}`}>{fmtMDY(parseKey(h.date))} · {howText(h.how)}</div>)}
                  </dd></>
                )}
                <dt>Reach out every</dt>
                <dd className={styles.cadenceEdit}>
                  <input
                    className={`${styles.detailInput} ${styles.cadenceInput}`}
                    type="number"
                    inputMode="numeric"
                    min="1"
                    value={detailsCadence}
                    onChange={e => setDetailsCadence(e.target.value)}
                    onBlur={() => saveDetailsCadence(detailsCadence)}
                    placeholder="—"
                    aria-label="Reach out every (days)"
                  />
                  <span>days</span>
                </dd>
                <dt>Next reach out</dt>
                <dd>{nextText ? `${nextText} · ${overdueText}` : (cadence ? '—' : 'No schedule set')}</dd>
                {c.method && (<><dt>Method</dt><dd>{c.method}</dd></>)}
                {c._bday && (<><dt>Birthday</dt><dd>{c._bdayToday ? `🎂 ${fmtMDY(c._bday)}` : fmtMDY(c._bday)}</dd></>)}
                {c._anniv && (
                  <><dt>Anniversary</dt><dd>
                    {c._annivToday
                      ? `💍 ${c._annivText}${c._anniv.years ? ` · their ${ordinal(c._anniv.years)}` : ''}`
                      : c._annivText}
                  </dd></>
                )}
                <dt>Status</dt><dd>{c._status === 'retired' ? 'Retired' : 'Active'}</dd>
                {friendName && (<><dt>Friend</dt><dd>{friendName}</dd></>)}
              </dl>

              <div className={styles.editSection}>
                <div className={styles.editGroup}>
                  <span className={styles.editLabel}>Other dates of birth</span>
                  {DETAIL_DOBS.map(f => (
                    <div key={f.dateKey} className={styles.dobRow}>
                      <input
                        className={styles.detailInput}
                        value={draft[f.labelKey]}
                        onChange={e => setField(f.labelKey, e.target.value)}
                        onBlur={() => saveDetailsDraft(draft)}
                        placeholder={f.placeholder}
                        aria-label="Whose date of birth"
                      />
                      <DateField
                        className={styles.detailInput}
                        value={draft[f.dateKey]}
                        onChange={e => setField(f.dateKey, e.target.value)}
                        onBlur={() => saveDetailsDraft(draft)}
                        aria-label="Date of birth"
                      />
                      {isMonthDayToday(draft[f.dateKey], today) && (
                        <span className={styles.cake} title="Today">🎂</span>
                      )}
                    </div>
                  ))}
                </div>
                {DETAIL_NOTES.map(f => {
                  const dk = followUpKeyOf(f.key);
                  return (
                    <div key={f.key} className={styles.editGroup}>
                      <span className={styles.editLabel}>{f.label}</span>
                      <div className={styles.noteStack}>
                        <textarea
                          className={`${styles.detailInput} ${styles.noteInput}`}
                          rows={2}
                          value={draft[f.key]}
                          onChange={e => setField(f.key, e.target.value)}
                          onBlur={() => saveDetailsDraft(draft)}
                          placeholder={f.placeholder}
                          aria-label={f.label}
                        />
                        <FollowUpPicker
                          className={styles.detailInput}
                          value={draft[dk]}
                          onChange={v => { setField(dk, v); saveDetailsDraft({ ...draft, [dk]: v }); }}
                          what={f.label}
                          inline
                        />
                      </div>
                    </div>
                  );
                })}
              </div>

              </div>

              <div className={`${styles.modalActions} ${styles.detailsActions}`}>
                <button className={styles.btn} onClick={() => { const id = c.id; closeDetails(); remove(id); }}>Delete</button>
                <span style={{ flex: 1 }} />
                <button className={styles.btn} onClick={closeDetails}>Close</button>
                <button className={styles.btnPrimary} onClick={() => { closeDetails(); startEdit(c); }}>Edit</button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
