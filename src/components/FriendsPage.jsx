import React, { useState, useEffect, useRef, useMemo } from 'react';
import { useSearchParams } from 'react-router-dom';
import { collection, query, where, getDocs, getDoc, doc, setDoc, onSnapshot, updateDoc, arrayUnion, arrayRemove, deleteField, addDoc, Timestamp, serverTimestamp, writeBatch } from 'firebase/firestore';
import { db } from '../firebase';
import { planMemberUpsert, planMemberUpserts, findMemberKey } from '../lib/members';
import { useAuth } from '../contexts/AuthContext';
import * as XLSX from 'xlsx';
import { PeopleBackups } from './PeopleBackups';
import { trashFriends, restoreTrash } from '../lib/friendTrash';
import styles from './FriendsPage.module.css';
// Friend writes and the loose-date parsing live in the shared lib so the poll
// page can add a friend through exactly the same path this page uses.
import {
  pad2, parseLooseDate, validParts, normalizeBirthday, normalizeDob, normalizeAnnualDate, formatAnnualDate,
  addFriend as writeFriend, cleanCustomValues, anniversaryYearsLabel,
} from '../lib/friends';
// User-defined fields: definitions on the user doc, values in each friend's
// `custom` map.
import {
  normalizeFieldDefs, coerceCustomValue, coerceCustomMap, formatCustomValue,
  customSortValue, customFieldValues,
} from '../lib/customFields';
// Contacts off the phone itself. Whichever route the device supports, the rows
// come back in the same shape and go through the mapping preview below.
import { parseVCards, headersFor } from '../lib/vcard';
import { pickPhoneContacts, contactsSource, sourceLabel, NeedsFileFallback, SOURCE } from '../lib/phoneContacts';
import { CustomFieldInputs, CustomFieldsModal } from './CustomFields';
import { FriendProfileEditor } from './FriendProfileEditor';
import { joinName, namePartsOf } from '../lib/friendName';
import { linkedinUrl, linkedinSearchUrl } from '../lib/linkedin';
import { profileForEditing, profileForSaving } from '../lib/friendProfile';
import { DateField } from './DateField';
import { groupTokens, bucketByGroup, removeGroup } from '../lib/peopleGroups';
import { kidsForEditing, kidsForSaving, kidLabel, kidAgeLabel } from '../lib/friendKids';
import { dupGroupKey, findDuplicateGroups } from '../lib/friendMerge';
import { commitFriendMerge } from '../lib/friendMergeWrite';
import { PhoneField } from './PhoneField';
import { DuplicatesBanner, DuplicatesModal, MergeModal } from './MergeContacts';
import { FamilyTreeModal } from './FamilyTree';
import { GroupPicker } from './GroupPicker';
import { HolidayTagsPicker } from './HolidayTagsPicker';
import { holidayTagsOf } from '../lib/holidayReachOut';
import { syncHolidayList } from '../lib/holidaySync';
import { loadHolidays } from '../lib/holidayStore';
import { applyColumnFilters, activeColumnFilters } from '../lib/columnFilters';
import { normalizeFamilyTree } from '../lib/familyTree';
import { syncWeddingGuestsToFriends, SYNC_FLAG as WEDDING_SYNC_FLAG } from '../lib/weddingFriendSync';
import { planComesWithSync, planComesWithBackfill } from '../lib/comesWith';

// Short date display: 7/30 for a birthday, 7/30/1985 for a date of birth.
function fmtBirthday(v) {
  const p = parseLooseDate(v);
  return validParts(p) ? `${p.month}/${p.day}` : '';
}
function fmtDob(v) {
  const p = parseLooseDate(v);
  return validParts(p) && p.year ? `${p.month}/${p.day}/${p.year}` : '';
}

// A friend with only a full date of birth still has a birthday — show it rather
// than an em dash. Display only; nothing is written back.
const effectiveBirthday = (f) => f.birthday || normalizeBirthday(f.dob);

function ageFromDob(v) {
  const p = parseLooseDate(v);
  if (!validParts(p) || !p.year) return null;
  const now = new Date();
  const month = now.getMonth() + 1;
  const hadBirthday = month > p.month || (month === p.month && now.getDate() >= p.day);
  const age = now.getFullYear() - p.year - (hadBirthday ? 0 : 1);
  return age >= 0 && age < 150 ? age : null;
}

// Field detectors mirroring handleFileSelect's logic, exposed here so the
// paste-from-clipboard flow auto-maps the same way an uploaded file does.
const PASTE_FIELD_DETECTORS = [
  { key: 'name', match: k => (k.includes('name') && !k.includes('last') && !k.includes('group') && !k.includes('work') && !k.includes('business')) || k === 'full name' },
  { key: 'firstName', match: k => k.includes('first') },
  { key: 'lastName', match: k => k.includes('last') && k.includes('name') },
  { key: 'email', match: k => (k.includes('email') || k.includes('e-mail')) && !k.includes('work') && !k.includes('business') && !k.includes('office') },
  { key: 'workEmail', match: k => (k.includes('work') && (k.includes('email') || k.includes('e-mail'))) || k.includes('business email') || k.includes('office email') },
  { key: 'phone', match: k => k.includes('phone') || k.includes('mobile') || k.includes('cell') },
  { key: 'address', match: k => k === 'address' || k.includes('street') || k.includes('mailing') || k.includes('home address') },
  { key: 'group', match: k => k === 'group' || k === 'category' },
  { key: 'guest', match: k => k === 'guest' || k.includes('plus one') || k.includes('+1') || k.includes('partner') || k.includes('spouse') },
  { key: 'tag', match: k => k === 'tag' || k === 'tags' || k === 'label' || k === 'labels' },
  { key: 'instagram', match: k => k === 'instagram' || k === 'ig' || k.includes('insta') },
  { key: 'birthday', match: k => k.includes('birthday') || k === 'bday' },
  { key: 'dob', match: k => k === 'dob' || k.includes('date of birth') || k.includes('birth date') || k.includes('birthdate') },
  { key: 'anniversary', match: k => k.includes('anniversary') || k === 'wedding' || k.includes('wedding date') },
];

// Custom fields join the auto-detect on an exact label match — they're named by
// the user, so anything looser would misread a column ("Notes" landing on a
// custom "Note to self") on a guess the built-in detectors don't have to make.
function autoDetectMapping(headers, customFields = []) {
  const mapping = {};
  for (const header of headers) {
    const k = header.toLowerCase().trim();
    const custom = customFields.find(f => f.label.toLowerCase().trim() === k);
    if (custom) { mapping[header] = `custom:${custom.id}`; continue; }
    const matched = PASTE_FIELD_DETECTORS.find(f => f.match(k));
    mapping[header] = matched ? matched.key : '';
  }
  return mapping;
}

// Splits one CSV line, honoring "" quoted fields (which can contain commas).
function splitCsvLine(line) {
  const out = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuotes) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') { inQuotes = false; }
      else { cur += ch; }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      out.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  out.push(cur);
  return out.map(s => s.trim());
}

// Turns pasted spreadsheet content into header + row objects. Auto-detects
// the column delimiter: tab (Excel/Sheets paste) is preferred, then comma.
function parsePastedTable(text) {
  const lines = (text || '').replace(/\r\n/g, '\n').split('\n').filter(l => l.trim() !== '');
  if (lines.length === 0) return { headers: [], rows: [] };
  const useTab = lines.some(l => l.includes('\t'));
  const splitLine = useTab
    ? (line) => line.split('\t').map(s => s.trim())
    : splitCsvLine;
  const headers = splitLine(lines[0]).map(h => h || '(unnamed)');
  const rows = lines.slice(1).map(line => {
    const cells = splitLine(line);
    const obj = {};
    headers.forEach((h, i) => { obj[h] = cells[i] || ''; });
    return obj;
  });
  return { headers, rows };
}

// Normalize a friend's addresses into an array of { label, value }.
// Supports legacy friends with a single `address` string.
function getFriendAddresses(friend) {
  if (Array.isArray(friend?.addresses) && friend.addresses.length > 0) {
    return friend.addresses.map(a => ({ label: a.label || '', value: a.value || a.address || '' }));
  }
  if (friend?.address) return [{ label: 'Home', value: friend.address }];
  return [];
}

function AddressListEditor({ value, onChange }) {
  const rows = value && value.length > 0 ? value : [{ label: '', value: '' }];
  function update(i, patch) {
    const next = rows.map((r, idx) => idx === i ? { ...r, ...patch } : r);
    onChange(next);
  }
  function add() {
    onChange([...rows, { label: '', value: '' }]);
  }
  function remove(i) {
    const next = rows.filter((_, idx) => idx !== i);
    onChange(next.length > 0 ? next : [{ label: '', value: '' }]);
  }
  return (
    <div className={styles.addressList}>
      {rows.map((row, i) => (
        <div key={i} className={styles.addressRow}>
          <input
            className={styles.addressLabelInput}
            placeholder="Label (Home, Work...)"
            value={row.label}
            onChange={e => update(i, { label: e.target.value })}
            list={`address-label-options-${i}`}
          />
          <datalist id={`address-label-options-${i}`}>
            <option value="Home" />
            <option value="Work" />
            <option value="Cabin" />
            <option value="Vacation" />
            <option value="Parents" />
          </datalist>
          <input
            className={styles.addressValueInput}
            placeholder="123 Main St, City, State ZIP"
            value={row.value}
            onChange={e => update(i, { value: e.target.value })}
          />
          <button
            type="button"
            className={styles.addressRemoveBtn}
            onClick={() => remove(i)}
            title="Remove address"
            aria-label="Remove address"
          >×</button>
        </div>
      ))}
      <button type="button" className={styles.addressAddBtn} onClick={add}>
        + Add another address
      </button>
    </div>
  );
}

// How long they've been married, next to the Anniversary label — read live off
// whatever is typed, so it appears as soon as the date has a year.
function YearsNote({ value }) {
  const text = anniversaryYearsLabel(value);
  return text ? <span className={styles.yearsNote}> · {text}</span> : null;
}

// A friend's kids: a name and a birthday per row. The birthday takes a year or
// not (3/14 or 3/14/2019) — with one, the kid's age shows beside it here and in
// the table.
// The Mom / Dad boxes. Ticking one puts this person in the Reach Out page's
// Mother's Day (or Father's Day) card, grouped with every other mom or dad.
function ParentBoxes({ isMom, isDad, onChange }) {
  const box = (key, checked, label) => (
    <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontWeight: 500, cursor: 'pointer' }}>
      <input type="checkbox" checked={!!checked} onChange={e => onChange(key, e.target.checked)} style={{ accentColor: 'var(--color-accent)' }} />
      {label}
    </label>
  );
  return (
    <div className={styles.label}>
      <span title="Grouped with the other moms and dads on Reach Out on Mother's Day and Father's Day">Parent</span>
      <div style={{ display: 'flex', gap: '1.25rem', padding: '0.3rem 0' }}>
        {box('isMom', isMom, 'Mom')}
        {box('isDad', isDad, 'Dad')}
      </div>
    </div>
  );
}

function KidsEditor({ value, onChange }) {
  const rows = value && value.length > 0 ? value : [{ name: '', birthday: '' }];
  const update = (i, patch) => onChange(rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  const remove = (i) => {
    const next = rows.filter((_, idx) => idx !== i);
    onChange(next.length > 0 ? next : [{ name: '', birthday: '' }]);
  };
  return (
    <div className={styles.addressList}>
      {rows.map((row, i) => (
        <div key={i} className={styles.kidRow}>
          <input
            className={styles.addressValueInput}
            placeholder="Name"
            aria-label={`Kid ${i + 1} name`}
            value={row.name}
            onChange={e => update(i, { name: e.target.value })}
          />
          <input
            className={styles.addressValueInput}
            placeholder="Birthday — 3/14"
            aria-label={`Kid ${i + 1} birthday`}
            value={row.birthday}
            onChange={e => update(i, { birthday: e.target.value })}
            onBlur={e => update(i, { birthday: formatAnnualDate(e.target.value) || e.target.value })}
          />
          <span className={styles.kidAge} aria-label={`Kid ${i + 1} age`}>{kidAgeLabel(row.birthday)}</span>
          <button
            type="button"
            className={styles.addressRemoveBtn}
            onClick={() => remove(i)}
            title="Remove kid"
            aria-label="Remove kid"
          >×</button>
        </div>
      ))}
      <button type="button" className={styles.addressAddBtn} onClick={() => onChange([...rows, { name: '', birthday: '' }])}>
        + Add a kid
      </button>
    </div>
  );
}

// "Merge with…" on the Edit Contact pop-up: a search box over the other
// contacts; picking one hands both to the Merge pop-up.
function MergeWithPicker({ friends, editFriendId, onPick }) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return undefined;
    const h = e => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open]);
  const term = search.trim().toLowerCase();
  const matches = friends
    .filter(f => f.id !== editFriendId)
    .filter(f => !term || (f.name || '').toLowerCase().includes(term) || (f.email || '').toLowerCase().includes(term) || (f.phone || '').includes(term))
    .sort((a, b) => (a.name || '').localeCompare(b.name || ''))
    .slice(0, 20);
  return (
    <div ref={ref} style={{ position: 'relative', minWidth: 0 }}>
      {!open ? (
        <button type="button" onClick={() => { setOpen(true); setSearch(''); }} style={{ background: 'none', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', padding: '0.35rem 0.7rem', color: 'var(--color-text-secondary)', fontSize: '0.82rem', cursor: 'pointer', fontFamily: 'inherit' }}>
          Merge with…
        </button>
      ) : (
        <input
          autoFocus
          value={search}
          onChange={e => setSearch(e.target.value)}
          onKeyDown={e => { if (e.key === 'Escape') { e.stopPropagation(); setOpen(false); } if (e.key === 'Enter') e.preventDefault(); }}
          placeholder="Merge with which contact?"
          aria-label="Merge with which contact?"
          style={{ width: '14rem', maxWidth: '100%', boxSizing: 'border-box', padding: '0.4rem 0.6rem', border: '1px solid var(--color-accent)', borderRadius: 'var(--radius-md)', fontSize: '0.85rem', fontFamily: 'inherit' }}
        />
      )}
      {open && (
        <div role="listbox" style={{ position: 'absolute', top: '100%', left: 0, right: 0, minWidth: '12rem', marginTop: '4px', background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', boxShadow: '0 4px 12px rgba(0,0,0,0.12)', zIndex: 20, maxHeight: '220px', overflowY: 'auto' }}>
          {matches.map(f => (
            <button key={f.id} type="button" role="option" aria-selected="false" onClick={() => { setOpen(false); onPick(f); }}
              style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-start', width: '100%', padding: '0.45rem 0.65rem', border: 'none', background: 'none', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left' }}
              onMouseEnter={e => { e.currentTarget.style.background = 'var(--color-bg)'; }}
              onMouseLeave={e => { e.currentTarget.style.background = 'none'; }}
            >
              <span style={{ fontWeight: 600, fontSize: '0.85rem', color: 'var(--color-text)' }}>{f.name || '(no name)'}</span>
              {(f.email || f.phone) && <span style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>{f.email || f.phone}</span>}
            </button>
          ))}
          {matches.length === 0 && <div style={{ padding: '0.5rem', fontSize: '0.82rem', color: 'var(--color-text-muted)', textAlign: 'center' }}>No matches</div>}
        </div>
      )}
    </div>
  );
}

function ComesWithPicker({ friends, editFriendId, value, onChange }) {
  const [search, setSearch] = useState('');
  const [open, setOpen] = useState(false);
  const ref = React.useRef(null);
  const linked = friends.find(f => f.id === value);

  React.useEffect(() => {
    if (!open) return;
    const h = e => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open]);

  const filtered = friends
    .filter(f => f.id !== editFriendId)
    .filter(f => !search.trim() || (f.name || '').toLowerCase().includes(search.toLowerCase()) || (f.phone || '').includes(search));

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <label style={{ display: 'flex', flexDirection: 'column', gap: '0.25rem', fontSize: '0.72rem', fontWeight: 600, color: 'var(--color-text-secondary)', textTransform: 'uppercase' }}>
        Comes With (auto +1 on events)
        <div style={{ display: 'flex', gap: '0.35rem' }}>
          <input
            type="text"
            value={open ? search : (linked ? linked.name : '')}
            onChange={e => { setSearch(e.target.value); if (!open) setOpen(true); }}
            onFocus={() => { setOpen(true); setSearch(''); }}
            placeholder="Type a name..."
            style={{ flex: 1, padding: '0.5rem 0.7rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', fontSize: '0.88rem', fontFamily: 'inherit' }}
          />
          {value && (
            <button type="button" onClick={() => { onChange(''); setSearch(''); }} style={{ padding: '0.3rem 0.6rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', background: 'var(--color-surface)', color: 'var(--color-danger)', fontSize: '0.78rem', cursor: 'pointer', fontFamily: 'inherit' }}>Clear</button>
          )}
        </div>
      </label>
      {open && (
        <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, marginTop: '2px', background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', boxShadow: '0 4px 12px rgba(0,0,0,0.1)', zIndex: 10, maxHeight: '180px', overflowY: 'auto' }}>
          {filtered.slice(0, 20).map(f => (
            <button key={f.id} type="button" onClick={() => { onChange(f.id); setSearch(''); setOpen(false); }}
              style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', width: '100%', padding: '0.45rem 0.65rem', border: 'none', background: f.id === value ? 'var(--color-accent-light)' : 'none', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left', fontSize: '0.85rem' }}
              onMouseEnter={e => { if (f.id !== value) e.currentTarget.style.background = 'var(--color-bg)'; }}
              onMouseLeave={e => { if (f.id !== value) e.currentTarget.style.background = 'none'; }}
            >
              <span style={{ fontWeight: 600, color: 'var(--color-text)' }}>{f.name}</span>
              {f.phone && <span style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>{f.phone}</span>}
            </button>
          ))}
          {filtered.length === 0 && <div style={{ padding: '0.5rem', fontSize: '0.82rem', color: 'var(--color-text-muted)', textAlign: 'center' }}>No matches</div>}
        </div>
      )}
    </div>
  );
}

// Tag editor with predictive-search dropdown. Stores tags as a "; "-joined
// string (the existing `tag` field shape). Existing tags show as removable
// chips; typing filters preexisting tags and offers to add a brand-new one.
function TagPicker({ value, onChange, options = [] }) {
  const [input, setInput] = useState('');
  const [open, setOpen] = useState(false);
  const ref = useRef(null);

  useEffect(() => {
    if (!open) return;
    const h = e => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, [open]);

  const tags = (value || '').split(';').map(t => t.trim()).filter(Boolean);
  const has = (t) => tags.some(x => x.toLowerCase() === t.toLowerCase());
  const addTag = (t) => {
    const clean = (t || '').replace(/[;,]+$/, '').trim();
    if (clean && !has(clean)) onChange([...tags, clean].join('; '));
    setInput('');
  };
  const removeTag = (t) => onChange(tags.filter(x => x !== t).join('; '));

  const q = input.trim().toLowerCase();
  const suggestions = options
    .filter(o => !has(o))
    .filter(o => !q || o.toLowerCase().includes(q))
    .slice(0, 8);
  const canAddNew = !!q && !options.some(o => o.toLowerCase() === q) && !has(q);

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      <div
        onClick={() => setOpen(true)}
        style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem', alignItems: 'center', padding: '0.35rem 0.4rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', background: 'var(--color-surface)', cursor: 'text' }}
      >
        {tags.map(t => (
          <span key={t} style={{ display: 'inline-flex', alignItems: 'center', gap: '0.25rem', padding: '0.15rem 0.15rem 0.15rem 0.5rem', background: 'var(--color-accent-light)', color: 'var(--color-accent)', borderRadius: 'var(--radius-full)', fontSize: '0.78rem', fontWeight: 600 }}>
            {t}
            <button type="button" onClick={() => removeTag(t)} aria-label={`Remove ${t}`} style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', fontSize: '1rem', lineHeight: 1, padding: '0 0.15rem' }}>×</button>
          </span>
        ))}
        <input
          value={input}
          onChange={e => { setInput(e.target.value); setOpen(true); }}
          onFocus={() => setOpen(true)}
          onKeyDown={e => {
            if (e.key === 'Enter' || e.key === ';' || e.key === ',') { e.preventDefault(); addTag(input); }
            else if (e.key === 'Backspace' && !input && tags.length > 0) { removeTag(tags[tags.length - 1]); }
          }}
          placeholder={tags.length === 0 ? 'Type to search or add tags…' : 'Add tag…'}
          style={{ flex: 1, minWidth: '120px', border: 'none', outline: 'none', background: 'transparent', fontSize: '0.88rem', fontFamily: 'inherit', color: 'var(--color-text)', padding: '0.2rem' }}
        />
      </div>
      {open && (suggestions.length > 0 || canAddNew) && (
        <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, marginTop: '2px', background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', boxShadow: '0 4px 12px rgba(0,0,0,0.1)', zIndex: 10, maxHeight: '200px', overflowY: 'auto' }}>
          {suggestions.map(o => (
            <button key={o} type="button" onClick={() => addTag(o)}
              style={{ display: 'block', width: '100%', textAlign: 'left', padding: '0.45rem 0.65rem', border: 'none', background: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: '0.85rem', color: 'var(--color-text)' }}
              onMouseEnter={e => e.currentTarget.style.background = 'var(--color-bg)'}
              onMouseLeave={e => e.currentTarget.style.background = 'none'}
            >{o}</button>
          ))}
          {canAddNew && (
            <button type="button" onClick={() => addTag(input)}
              style={{ display: 'block', width: '100%', textAlign: 'left', padding: '0.45rem 0.65rem', border: 'none', borderTop: suggestions.length > 0 ? '1px solid var(--color-border)' : 'none', background: 'none', cursor: 'pointer', fontFamily: 'inherit', fontSize: '0.85rem', color: 'var(--color-accent)', fontWeight: 600 }}
            >+ Add “{input.trim()}”</button>
          )}
        </div>
      )}
    </div>
  );
}

// Table view: pick one of your events, then RSVP each contact for it in a
// single column. Renders inside the Friends & Contacts page on the "Event
// Roster" sub-tab.
//
// The roster opens filtered to "just us" — guests of these people (their
// "Guest of" is one of these names), plus these people themselves — with a
// "Show all" toggle to reveal everyone. Edit this list to change the default.
const ROSTER_PINNED_NAMES = ['dan', 'joanne'];
function RosterTable({
  friends, events, rosterEventId, setRosterEventId,
  rosterEvent, rosterSearch, setRosterSearch,
  setRosterRsvp, removeFromRoster, sanitizeKey, onNewEvent,
}) {
  const members = (rosterEvent && rosterEvent.members && typeof rosterEvent.members === 'object')
    ? rosterEvent.members
    : {};

  // 'all' shows both groups; 'in' only friends on the event; 'out' only those not on it.
  const [view, setView] = useState('all');
  // Opens filtered to just the pinned household; toggle off to see everyone.
  const [householdOnly, setHouseholdOnly] = useState(true);

  // Members can be keyed by a real auth UID (people who actually use the app),
  // not just sanitizeKey(email). So resolve a friend to their member entry the
  // same way the rest of the app does — email → phone → name — falling back to
  // the sanitized-key match. This keeps a contact that voted under their UID
  // showing as Included (with their real RSVP) rather than slipping to the
  // "not included" side. Only truthy member objects count (stale null/tombstone
  // entries are ignored).
  const digitsOf = (s) => (s || '').replace(/[^\d]/g, '');
  const membersByEmail = {}, membersByPhone = {}, membersByName = {};
  for (const [k, m] of Object.entries(members)) {
    if (!m || typeof m !== 'object') continue;
    if (m.email) membersByEmail[m.email.toLowerCase()] = k;
    if (m.phone) { const d = digitsOf(m.phone); if (d.length >= 7) membersByPhone[d] = k; }
    if (m.name) membersByName[m.name.toLowerCase()] = k;
  }
  function memberKeyFor(f) {
    const direct = sanitizeKey(f.email || f.id);
    if (members[direct] && typeof members[direct] === 'object') return direct;
    if (f.email && membersByEmail[f.email.toLowerCase()]) return membersByEmail[f.email.toLowerCase()];
    if (f.phone) { const d = digitsOf(f.phone); if (d.length >= 7 && membersByPhone[d]) return membersByPhone[d]; }
    if (f.name && membersByName[f.name.toLowerCase()]) return membersByName[f.name.toLowerCase()];
    return null;
  }
  const isFriendMember = (f) => memberKeyFor(f) !== null;

  // Resolve a contact's "Guest of" the same way renderRow does: their own
  // guest field, falling back to the member entry's plus-one name.
  const guestOfFriend = (f) => {
    const key = memberKeyFor(f);
    const member = key ? members[key] : null;
    return (f.guest || (member && member.plusOneName) || '').toLowerCase();
  };

  // A contact is "pinned" (part of the default household view) if they are a
  // guest of one of the pinned people (their "Guest of" is Dan or Joanne), or
  // are one of the pinned people themselves.
  const isPinned = (f) => {
    const guestWords = guestOfFriend(f).split(/\s+/);
    if (ROSTER_PINNED_NAMES.some(n => guestWords.includes(n))) return true;
    const nameWords = (f.name || '').toLowerCase().split(/\s+/);
    return ROSTER_PINNED_NAMES.some(n => nameWords.includes(n));
  };

  const sortedFriends = [...friends].sort((a, b) =>
    (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' })
  );
  // Apply the household filter first, then the search box.
  const scopedFriends = householdOnly ? sortedFriends.filter(isPinned) : sortedFriends;
  const q = rosterSearch.trim().toLowerCase();
  const visibleFriends = q
    ? scopedFriends.filter(f =>
        (f.name || '').toLowerCase().includes(q) ||
        (f.email || '').toLowerCase().includes(q)
      )
    : scopedFriends;
  const includedFriends = visibleFriends.filter(isFriendMember);
  const notIncludedFriends = visibleFriends.filter(f => !isFriendMember(f));

  const rsvpOptions = [
    { key: 'yes', label: 'Going', bg: 'var(--color-success-light)', color: 'var(--color-success)' },
    { key: 'maybe', label: 'Maybe', bg: 'var(--color-warning-light)', color: 'var(--color-warning)' },
    { key: 'no', label: 'No', bg: 'var(--color-danger-light)', color: 'var(--color-danger)' },
  ];

  // The guest's status for the selected event, shown as an at-a-glance pill
  // alongside the RSVP buttons. Non-members read as "Not on event".
  const statusMeta = {
    yes: { label: 'Going', color: 'var(--color-success)', bg: 'var(--color-success-light)' },
    maybe: { label: 'Maybe', color: 'var(--color-warning)', bg: 'var(--color-warning-light)' },
    no: { label: 'No', color: 'var(--color-danger)', bg: 'var(--color-danger-light)' },
    pending: { label: 'No reply', color: 'var(--color-text-muted)', bg: 'var(--color-surface-alt)' },
  };

  // Which pinned person a not-included contact is a guest of, used to split the
  // "Not included" section into per-host buckets. Returns a name or null.
  const bucketOf = (f) => {
    const words = guestOfFriend(f).split(/\s+/);
    return ROSTER_PINNED_NAMES.find(n => words.includes(n)) || null;
  };
  const capitalize = (n) => n.charAt(0).toUpperCase() + n.slice(1);

  const totals = { yes: 0, maybe: 0, no: 0, pending: 0 };
  for (const m of Object.values(members)) {
    if (!m || typeof m !== 'object') continue;
    const r = ['yes', 'maybe', 'no'].includes(m.rsvp) ? m.rsvp : 'pending';
    totals[r] = (totals[r] || 0) + 1;
  }
  // Counts follow the current scope (household vs everyone) so the segmented
  // toggle lines up with the two sections below. Ignore the search box here.
  const includedCount = scopedFriends.filter(isFriendMember).length;
  const notIncludedCount = scopedFriends.length - includedCount;

  const pinnedLabel = ROSTER_PINNED_NAMES.map(n => n.charAt(0).toUpperCase() + n.slice(1)).join(' & ');
  const gridCols = 'minmax(140px, 1.2fr) minmax(150px, 1.4fr) minmax(100px, 0.8fr) minmax(100px, 0.8fr) minmax(320px, auto)';

  function renderRow(f) {
    const key = memberKeyFor(f) || sanitizeKey(f.email || f.id);
    const member = members[key];
    const isMember = !!member && typeof member === 'object';
    const currentRsvp = isMember && ['yes', 'maybe', 'no'].includes(member.rsvp) ? member.rsvp : (isMember ? 'pending' : null);
    // Prefer the contact's own "guest of", fall back to the member entry's plus-one name.
    const guestOf = f.guest || (isMember && member.plusOneName) || '';
    const tags = (f.tag || '').split(';').map(t => t.trim()).filter(Boolean);
    return (
      <div
        key={f.id}
        style={{ display: 'grid', gridTemplateColumns: gridCols, alignItems: 'center', padding: '0.55rem 0.85rem', borderBottom: '1px solid var(--color-border)', fontSize: '0.85rem', background: isMember ? 'var(--color-accent-light)' : 'transparent' }}
      >
        <div style={{ fontWeight: 600, color: 'var(--color-text)' }}>
          {f.name || '(unnamed)'}
          {isMember && currentRsvp === 'pending' && (
            <span style={{ marginLeft: '0.4rem', fontSize: '0.68rem', color: 'var(--color-text-muted)', fontWeight: 500 }}>· no reply</span>
          )}
        </div>
        <div style={{ color: 'var(--color-text-muted)', fontSize: '0.8rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={f.email || ''}>
          {f.email || <span style={{ fontStyle: 'italic' }}>no email</span>}
        </div>
        <div style={{ color: 'var(--color-text-muted)', fontSize: '0.8rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={guestOf}>
          {guestOf || <span style={{ opacity: 0.5 }}>—</span>}
        </div>
        <div style={{ display: 'flex', gap: '0.25rem', flexWrap: 'wrap', alignItems: 'center' }} title={tags.join(', ')}>
          {tags.length === 0
            ? <span style={{ opacity: 0.5, color: 'var(--color-text-muted)' }}>—</span>
            : tags.map(t => (
                <span key={t} style={{ padding: '0.1rem 0.45rem', borderRadius: 'var(--radius-full)', background: 'var(--color-surface-alt)', color: 'var(--color-text-secondary)', fontSize: '0.7rem', fontWeight: 600, whiteSpace: 'nowrap' }}>{t}</span>
              ))}
        </div>
        <div style={{ display: 'flex', gap: '0.3rem', flexWrap: 'wrap', alignItems: 'center' }}>
          {(() => {
            const meta = isMember ? statusMeta[currentRsvp] : null;
            const label = meta ? meta.label : 'Not on event';
            const color = meta ? meta.color : 'var(--color-text-muted)';
            const bg = meta ? meta.bg : 'transparent';
            return (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.3rem', padding: '0.15rem 0.5rem', borderRadius: 'var(--radius-full)', background: bg, color, fontSize: '0.72rem', fontWeight: 700, whiteSpace: 'nowrap' }} title={`Status: ${label}`}>
                <span style={{ width: '0.45rem', height: '0.45rem', borderRadius: '50%', background: isMember ? color : 'transparent', border: isMember ? 'none' : `1.5px solid ${color}`, flexShrink: 0 }} />
                {label}
              </span>
            );
          })()}
          {rsvpOptions.map(opt => {
            const active = currentRsvp === opt.key;
            return (
              <button
                key={opt.key}
                type="button"
                onClick={() => setRosterRsvp(f, opt.key, key)}
                style={{
                  padding: '0.25rem 0.65rem',
                  fontSize: '0.75rem',
                  fontWeight: 600,
                  fontFamily: 'inherit',
                  borderRadius: 'var(--radius-full)',
                  cursor: 'pointer',
                  background: active ? opt.bg : 'var(--color-surface)',
                  color: active ? opt.color : 'var(--color-text-secondary)',
                  border: active ? `1px solid ${opt.color}` : '1px solid var(--color-border)',
                }}
                title={isMember ? `Set RSVP to ${opt.label}` : `Add ${f.name || 'contact'} as ${opt.label}`}
              >{opt.label}</button>
            );
          })}
          {isMember && (
            <button
              type="button"
              onClick={() => removeFromRoster(f, key)}
              title="Remove from event"
              aria-label="Remove from event"
              style={{
                marginLeft: '0.15rem',
                padding: '0.2rem 0.45rem',
                fontSize: '0.85rem',
                lineHeight: 1,
                fontFamily: 'inherit',
                borderRadius: 'var(--radius-md)',
                background: 'transparent',
                color: 'var(--color-text-muted)',
                border: '1px solid var(--color-border)',
                cursor: 'pointer',
              }}
            >×</button>
          )}
        </div>
      </div>
    );
  }

  function sectionHeader(label, count, accent) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.5rem 0.85rem', background: 'var(--color-surface-alt)', borderBottom: '1px solid var(--color-border)', fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.03em', color: 'var(--color-text-muted)' }}>
        <span style={{ width: '0.55rem', height: '0.55rem', borderRadius: '50%', background: accent, flexShrink: 0 }} />
        {label}
        <span style={{ color: 'var(--color-text)', fontWeight: 700 }}>{count}</span>
      </div>
    );
  }

  // Lighter sub-header used to divide a section into per-host buckets.
  function bucketHeader(label, count) {
    return (
      <div key={`bucket-${label}`} style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', padding: '0.35rem 0.85rem 0.35rem 1.5rem', background: 'var(--color-surface)', borderBottom: '1px solid var(--color-border)', fontSize: '0.68rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.03em', color: 'var(--color-text-muted)' }}>
        {label}
        <span style={{ color: 'var(--color-text-secondary)', fontWeight: 700 }}>{count}</span>
      </div>
    );
  }

  // Split a list of not-included contacts into per-host buckets (guests of each
  // pinned person) plus an "Other" bucket for everyone else, preserving order.
  function bucketedRows(list) {
    const groups = ROSTER_PINNED_NAMES.map(n => ({ label: `Guests of ${capitalize(n)}`, rows: list.filter(f => bucketOf(f) === n) }));
    const other = list.filter(f => bucketOf(f) === null);
    if (other.length) groups.push({ label: 'Other', rows: other });
    return groups.filter(g => g.rows.length > 0);
  }

  return (
    <div>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.75rem', alignItems: 'center', marginBottom: '0.75rem' }}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: '0.2rem', fontSize: '0.7rem', fontWeight: 600, textTransform: 'uppercase', color: 'var(--color-text-muted)' }}>
          Event
          <div style={{ display: 'flex', gap: '0.4rem', alignItems: 'stretch' }}>
            <select
              value={rosterEventId}
              onChange={e => setRosterEventId(e.target.value)}
              style={{ padding: '0.5rem 0.65rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', fontSize: '0.88rem', fontFamily: 'inherit', minWidth: '260px', background: 'var(--color-surface)', color: 'var(--color-text)' }}
            >
              <option value="">— Pick an event —</option>
              {events.map(evt => {
                const d = evt.date?.toDate ? evt.date.toDate() : (evt.date ? new Date(evt.date) : null);
                const dateStr = d ? d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' }) : '';
                return (
                  <option key={evt.id} value={evt.id}>
                    {evt.title}{dateStr ? ` · ${dateStr}` : ''}
                  </option>
                );
              })}
            </select>
            <button
              type="button"
              onClick={onNewEvent}
              style={{ padding: '0 0.85rem', border: 'none', borderRadius: 'var(--radius-md)', background: 'var(--color-accent)', color: '#fff', fontSize: '0.85rem', fontWeight: 600, fontFamily: 'inherit', cursor: 'pointer', whiteSpace: 'nowrap' }}
              title="Create a new event and open its roster"
            >+ Event</button>
          </div>
        </label>
        {rosterEventId && (
          <input
            type="text"
            value={rosterSearch}
            onChange={e => setRosterSearch(e.target.value)}
            placeholder="Search contacts…"
            style={{ flex: 1, minWidth: '200px', padding: '0.55rem 0.75rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', fontSize: '0.88rem', fontFamily: 'inherit', alignSelf: 'flex-end' }}
          />
        )}
      </div>

      {!rosterEventId ? (
        <div style={{ padding: '2rem', textAlign: 'center', background: 'var(--color-surface)', border: '1px dashed var(--color-border)', borderRadius: 'var(--radius-lg)', color: 'var(--color-text-muted)' }}>
          {events.length === 0
            ? 'No events found. Create one from the Dashboard first.'
            : 'Pick an event above to start building its roster.'}
        </div>
      ) : (
        <>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center', marginBottom: '0.6rem', fontSize: '0.78rem' }}>
            <span style={{ padding: '0.2rem 0.6rem', borderRadius: 'var(--radius-full)', background: 'var(--color-success-light)', color: 'var(--color-success)', fontWeight: 600 }}>Going {totals.yes}</span>
            <span style={{ padding: '0.2rem 0.6rem', borderRadius: 'var(--radius-full)', background: 'var(--color-warning-light)', color: 'var(--color-warning)', fontWeight: 600 }}>Maybe {totals.maybe}</span>
            <span style={{ padding: '0.2rem 0.6rem', borderRadius: 'var(--radius-full)', background: 'var(--color-danger-light)', color: 'var(--color-danger)', fontWeight: 600 }}>No {totals.no}</span>
            {totals.pending > 0 && (
              <span style={{ padding: '0.2rem 0.6rem', borderRadius: 'var(--radius-full)', background: 'var(--color-surface-alt)', color: 'var(--color-text-muted)', fontWeight: 600 }}>Pending {totals.pending}</span>
            )}
            <div style={{ display: 'inline-flex', marginLeft: 'auto', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-full)', overflow: 'hidden' }}>
              {[
                { key: 'all', label: 'All' },
                { key: 'in', label: `Included ${includedCount}` },
                { key: 'out', label: `Not included ${notIncludedCount}` },
              ].map(opt => {
                const active = view === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setView(opt.key)}
                    style={{
                      padding: '0.3rem 0.75rem',
                      fontSize: '0.75rem',
                      fontWeight: 600,
                      fontFamily: 'inherit',
                      border: 'none',
                      cursor: 'pointer',
                      background: active ? 'var(--color-accent)' : 'var(--color-surface)',
                      color: active ? '#fff' : 'var(--color-text-secondary)',
                    }}
                  >{opt.label}</button>
                );
              })}
            </div>
          </div>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.5rem', marginBottom: '0.6rem', fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
            <span>
              {householdOnly
                ? <>Showing just <strong style={{ color: 'var(--color-text)' }}>{pinnedLabel}</strong> ({scopedFriends.length})</>
                : <>Showing <strong style={{ color: 'var(--color-text)' }}>all contacts</strong> ({scopedFriends.length})</>}
            </span>
            <button
              type="button"
              onClick={() => setHouseholdOnly(v => !v)}
              style={{ padding: '0.3rem 0.75rem', fontSize: '0.75rem', fontWeight: 600, fontFamily: 'inherit', borderRadius: 'var(--radius-full)', cursor: 'pointer', background: householdOnly ? 'var(--color-surface)' : 'var(--color-accent)', color: householdOnly ? 'var(--color-text-secondary)' : '#fff', border: householdOnly ? '1px solid var(--color-border)' : 'none' }}
            >{householdOnly ? 'Show all contacts' : `Show just ${pinnedLabel}`}</button>
          </div>
          <div style={{ border: '1px solid var(--color-border)', borderRadius: 'var(--radius-lg)', overflowX: 'auto', background: 'var(--color-surface)' }}>
            <div style={{ display: 'grid', gridTemplateColumns: gridCols, fontSize: '0.72rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.03em', color: 'var(--color-text-muted)', background: 'var(--color-surface-alt)', padding: '0.55rem 0.85rem', borderBottom: '1px solid var(--color-border)' }}>
              <div>Contact</div>
              <div>Email</div>
              <div>Guest of</div>
              <div>Tag</div>
              <div>Status</div>
            </div>
            {visibleFriends.length === 0 ? (
              <div style={{ padding: '1.5rem', textAlign: 'center', color: 'var(--color-text-muted)', fontSize: '0.85rem' }}>
                {friends.length === 0
                  ? 'No contacts yet — add some on the Contacts tab.'
                  : householdOnly && !q
                    ? <>No contacts match <strong>{pinnedLabel}</strong>. <button type="button" onClick={() => setHouseholdOnly(false)} style={{ padding: 0, border: 'none', background: 'none', color: 'var(--color-accent)', fontWeight: 600, fontFamily: 'inherit', fontSize: 'inherit', cursor: 'pointer', textDecoration: 'underline' }}>Show all contacts</button></>
                    : 'No matches.'}
              </div>
            ) : (
              <>
                {view !== 'out' && (
                  <>
                    {sectionHeader('Included', includedFriends.length, 'var(--color-accent)')}
                    {includedFriends.length === 0 ? (
                      <div style={{ padding: '1rem', textAlign: 'center', color: 'var(--color-text-muted)', fontSize: '0.82rem' }}>
                        No one on this event yet{q ? ' matches your search' : ''}. Add contacts from below.
                      </div>
                    ) : includedFriends.map(renderRow)}
                  </>
                )}
                {view !== 'in' && (
                  <>
                    {sectionHeader('Not included', notIncludedFriends.length, 'var(--color-text-muted)')}
                    {notIncludedFriends.length === 0 ? (
                      <div style={{ padding: '1rem', textAlign: 'center', color: 'var(--color-text-muted)', fontSize: '0.82rem' }}>
                        Everyone{q ? ' matching your search' : ''} is on this event.
                      </div>
                    ) : bucketedRows(notIncludedFriends).map(g => (
                      <React.Fragment key={g.label}>
                        {bucketHeader(g.label, g.rows.length)}
                        {g.rows.map(renderRow)}
                      </React.Fragment>
                    ))}
                  </>
                )}
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

// Drag-and-drop tier board: sort contacts into A/B/C priority tiers (plus an
// Unassigned column). Lives on the "Tiers" sub-tab. The tier is stored as a
// `tier` field on each friend doc.
const TIER_COLUMNS = [
  { key: 'A', title: 'A-tier', desc: 'Inner circle — the people you’d call at 2am.', accent: '#16a34a', bg: '#f0fdf4' },
  { key: 'B', title: 'B-tier', desc: 'Genuine friends you make plans with on purpose.', accent: '#2563eb', bg: '#eff6ff' },
  { key: 'C', title: 'C-tier', desc: 'Friendly connections — warm, but context-dependent.', accent: '#d97706', bg: '#fffbeb' },
  { key: 'D', title: 'D-tier', desc: 'Acquaintances — you know them, but aren’t really friends.', accent: '#9333ea', bg: '#faf5ff' },
  { key: '', title: 'Unassigned', desc: 'Drag contacts into a tier', accent: 'var(--color-text-muted)', bg: 'var(--color-surface-alt)' },
];

// Full descriptions + sorting tests, shown in an expandable guide on the board.
const TIER_GUIDE = [
  { key: 'A', title: 'A-tier: your inner circle', accent: '#16a34a', body: 'These are the people you’d call at 2am, who know the unpolished version of your life, and who show up when it costs them something. The relationship is reciprocal — they check on you as much as you check on them — and you can be fully yourself without managing an image. Most people have somewhere between two and five of these, and that’s normal. This tier is defined by trust and effort, not history.' },
  { key: 'B', title: 'B-tier: genuine friends', accent: '#2563eb', body: 'You enjoy them, you trust them with real things (just not everything), and you make plans on purpose rather than only crossing paths. The friendship survives gaps — you can not talk for two months and pick right back up. Many of these are “context-plus” friendships: they started at work or through a hobby, but they’ve outgrown the original context.' },
  { key: 'C', title: 'C-tier: friendly connections', accent: '#d97706', body: 'Coworkers you like, gym acquaintances, friends-of-friends, people you’re warm with but wouldn’t seek out one-on-one. The relationship mostly depends on shared context, and if that context disappeared, it would probably fade. That’s not a flaw — these people add real texture and community to life.' },
  { key: 'D', title: 'D-tier: acquaintances', accent: '#9333ea', body: 'People you know by name and are cordial with — a neighbor you wave to, someone you’ve met a handful of times — but with no real relationship or shared history yet. Pleasant and low-stakes; easy to lose track of, and that’s fine.' },
];
const TIER_TESTS = [
  { name: 'The crisis test', q: 'If something bad happened, would you tell them? Would they drop something to help?' },
  { name: 'The effort test', q: 'Who initiates? If you stopped reaching out entirely, would the friendship survive?' },
  { name: 'The energy test', q: 'Do you feel better or drained after seeing them?' },
  { name: 'The honesty test', q: 'Can you disagree with them, or say no to them, without fearing the relationship?' },
];

function TierBoard({ friends, onSetTier }) {
  const [dragId, setDragId] = useState(null);
  const [overCol, setOverCol] = useState(null);
  const [search, setSearch] = useState('');
  const [fGroup, setFGroup] = useState([]);
  const [fTag, setFTag] = useState([]);
  const [fGuest, setFGuest] = useState([]);

  const tierGroupTokens = (v) => (v || '').split(',').map(g => g.trim()).filter(Boolean);
  const allGroups = [...new Set(friends.flatMap(f => tierGroupTokens(f.group)))].sort();
  const allTags = [...new Set(friends.flatMap(f => (f.tag || '').split(';').map(t => t.trim()).filter(Boolean)))].sort();
  const allGuests = [...new Set(friends.map(f => f.guest).filter(Boolean))].sort();
  const toggle = (setter, val) => setter(prev => (prev.includes(val) ? prev.filter(x => x !== val) : [...prev, val]));

  const q = search.trim().toLowerCase();
  const byTier = { A: [], B: [], C: [], D: [], '': [] };
  for (const f of friends) {
    if (q && !(f.name || '').toLowerCase().includes(q)) continue;
    if (fGroup.length > 0 && !tierGroupTokens(f.group).some(g => fGroup.includes(g))) continue;
    if (fTag.length > 0) {
      const tags = (f.tag || '').split(';').map(t => t.trim());
      if (!fTag.some(t => tags.includes(t))) continue;
    }
    if (fGuest.length > 0 && !fGuest.includes(f.guest)) continue;
    const t = ['A', 'B', 'C', 'D'].includes(f.tier) ? f.tier : '';
    byTier[t].push(f);
  }
  for (const k of Object.keys(byTier)) {
    byTier[k].sort((a, b) => (a.name || '').localeCompare(b.name || '', undefined, { sensitivity: 'base' }));
  }

  const drop = (colKey) => {
    if (dragId != null) onSetTier(dragId, colKey);
    setDragId(null);
    setOverCol(null);
  };

  return (
    <div>
      <details style={{ marginBottom: '0.85rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-lg)', background: 'var(--color-surface)', overflow: 'hidden' }}>
        <summary style={{ cursor: 'pointer', padding: '0.7rem 0.9rem', fontSize: '0.85rem', fontWeight: 600, color: 'var(--color-text)', userSelect: 'none' }}>
          How to sort people into tiers
        </summary>
        <div style={{ padding: '0 0.9rem 0.9rem', display: 'flex', flexDirection: 'column', gap: '0.7rem' }}>
          {TIER_GUIDE.map(g => (
            <div key={g.key}>
              <div style={{ fontSize: '0.82rem', fontWeight: 700, color: g.accent, marginBottom: '0.15rem' }}>{g.title}</div>
              <div style={{ fontSize: '0.82rem', color: 'var(--color-text-secondary)', lineHeight: 1.45 }}>{g.body}</div>
            </div>
          ))}
          <div>
            <div style={{ fontSize: '0.82rem', fontWeight: 700, color: 'var(--color-text)', marginBottom: '0.25rem' }}>A few honest tests to sort people</div>
            <ul style={{ margin: 0, paddingLeft: '1.1rem', display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
              {TIER_TESTS.map(t => (
                <li key={t.name} style={{ fontSize: '0.82rem', color: 'var(--color-text-secondary)', lineHeight: 1.45 }}>
                  <strong style={{ color: 'var(--color-text)' }}>{t.name}:</strong> {t.q}
                </li>
              ))}
            </ul>
          </div>
        </div>
      </details>
      <input
        type="text"
        value={search}
        onChange={e => setSearch(e.target.value)}
        placeholder="Search contacts…"
        style={{ width: '100%', maxWidth: '360px', padding: '0.55rem 0.75rem', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', fontSize: '0.88rem', fontFamily: 'inherit', marginBottom: '0.6rem' }}
      />
      {(allGroups.length > 0 || allTags.length > 0 || allGuests.length > 0) && (
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.4rem', marginBottom: '0.85rem' }}>
          {allGroups.length > 0 && <span style={{ fontSize: '0.7rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.03em', color: 'var(--color-text-muted)' }}>Group</span>}
          {allGroups.map(g => (
            <button key={`g-${g}`} type="button" className={fGroup.includes(g) ? styles.groupChipActive : styles.groupChip} onClick={() => toggle(setFGroup, g)}>{g}</button>
          ))}
          {allTags.length > 0 && <span style={{ fontSize: '0.7rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.03em', color: 'var(--color-text-muted)', marginLeft: allGroups.length > 0 ? '0.35rem' : 0 }}>Tag</span>}
          {allTags.map(t => (
            <button key={`t-${t}`} type="button" className={fTag.includes(t) ? styles.groupChipActive : styles.groupChip} onClick={() => toggle(setFTag, t)}>{t}</button>
          ))}
          {allGuests.length > 0 && <span style={{ fontSize: '0.7rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.03em', color: 'var(--color-text-muted)', marginLeft: (allGroups.length > 0 || allTags.length > 0) ? '0.35rem' : 0 }}>Guest of</span>}
          {allGuests.map(g => (
            <button key={`gu-${g}`} type="button" className={fGuest.includes(g) ? styles.groupChipActive : styles.groupChip} onClick={() => toggle(setFGuest, g)}>{g}</button>
          ))}
          {(fGroup.length > 0 || fTag.length > 0 || fGuest.length > 0) && (
            <button type="button" onClick={() => { setFGroup([]); setFTag([]); setFGuest([]); }} style={{ background: 'none', border: 'none', color: 'var(--color-text-muted)', fontSize: '0.75rem', cursor: 'pointer', fontFamily: 'inherit', textDecoration: 'underline' }}>Clear</button>
          )}
        </div>
      )}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: '0.75rem', alignItems: 'start' }}>
        {TIER_COLUMNS.map(col => {
          const list = byTier[col.key];
          const isOver = overCol === col.key;
          return (
            <div
              key={col.key || 'none'}
              onDragOver={e => { e.preventDefault(); if (overCol !== col.key) setOverCol(col.key); }}
              onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget)) setOverCol(o => (o === col.key ? null : o)); }}
              onDrop={e => { e.preventDefault(); drop(col.key); }}
              style={{
                border: `1px solid ${isOver ? col.accent : 'var(--color-border)'}`,
                boxShadow: isOver ? `0 0 0 2px ${col.accent}33` : 'none',
                borderRadius: 'var(--radius-lg)',
                background: 'var(--color-surface)',
                overflow: 'hidden',
                minHeight: '120px',
              }}
            >
              <div style={{ padding: '0.6rem 0.75rem', background: col.bg, borderBottom: '1px solid var(--color-border)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
                  <span style={{ fontSize: '0.85rem', fontWeight: 700, color: col.accent }}>{col.title}</span>
                  <span style={{ marginLeft: 'auto', fontSize: '0.75rem', fontWeight: 600, color: 'var(--color-text-muted)' }}>{list.length}</span>
                </div>
                <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', marginTop: '0.15rem', lineHeight: 1.3 }}>{col.desc}</div>
              </div>
              <div style={{ padding: '0.5rem', display: 'flex', flexDirection: 'column', gap: '0.4rem', minHeight: '60px' }}>
                {list.map(f => (
                  <div
                    key={f.id}
                    draggable
                    onDragStart={() => setDragId(f.id)}
                    onDragEnd={() => { setDragId(null); setOverCol(null); }}
                    title="Drag to another tier"
                    style={{
                      padding: '0.45rem 0.6rem',
                      border: '1px solid var(--color-border)',
                      borderRadius: 'var(--radius-md)',
                      background: 'var(--color-surface)',
                      cursor: 'grab',
                      opacity: dragId === f.id ? 0.4 : 1,
                      fontSize: '0.85rem',
                    }}
                  >
                    <div style={{ fontWeight: 600, color: 'var(--color-text)' }}>{f.name || '(unnamed)'}</div>
                    {f.email && <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.email}</div>}
                  </div>
                ))}
                {list.length === 0 && (
                  <div style={{ padding: '0.75rem', textAlign: 'center', fontSize: '0.75rem', color: 'var(--color-text-muted)', fontStyle: 'italic' }}>
                    Drop here
                  </div>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* `embed` shows just one contact's Edit Contact pop-up, over whatever page
   renders it — the Wedding guest list uses it so a guest opens with exactly
   the fields (and save behaviour) they'd have here. Shape:
     { friendId, onClose(), onMissing(), onSaved(fields) → promise, onDelete(), extra: node }
   onMissing (optional) runs instead of onClose when there's no such contact.
   onDelete (optional) takes over the pop-up's Delete button, so the page
   embedding it decides what Delete removes — the Wedding list removes the
   guest and leaves the friend alone.
   `extra` is rendered at the top of the pop-up's right column; `onSaved` runs
   after the friend is written and before the pop-up closes. */
export function FriendsPage({ embed = null } = {}) {
  const { user } = useAuth();
  const embedded = !!embed;
  const [showBackups, setShowBackups] = useState(false);
  const [friends, setFriends] = useState([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  // The boxes under the table's column headers: { columnKey: typed text }.
  const [colFilters, setColFilters] = useState({});
  const setColFilter = (key, v) => setColFilters(prev => ({ ...prev, [key]: v }));
  const [showAdd, setShowAdd] = useState(false);
  const [showBulk, setShowBulk] = useState(false);
  const [bulkPreview, setBulkPreview] = useState([]);
  const [bulkRawRows, setBulkRawRows] = useState([]);
  const [bulkHeaders, setBulkHeaders] = useState([]);
  const [bulkMapping, setBulkMapping] = useState({});
  const [showPaste, setShowPaste] = useState(false);
  const [pasteText, setPasteText] = useState('');
  const [uploading, setUploading] = useState(false);
  const [result, setResult] = useState(null);
  const fileRef = useRef(null);
  const vcfRef = useRef(null);
  // Fixed for the life of the page — it depends on the platform, not on state.
  const phoneSource = contactsSource();

  // New contact form
  const [newName, setNewName] = useState('');
  const [newEmail, setNewEmail] = useState('');
  const [newPhone, setNewPhone] = useState('');
  const [newGroup, setNewGroup] = useState('');
  const [newGuest, setNewGuest] = useState('');
  const [newTag, setNewTag] = useState('');
  const [newAddresses, setNewAddresses] = useState([{ label: '', value: '' }]);
  const [newWorkEmail, setNewWorkEmail] = useState('');
  const [newInstagram, setNewInstagram] = useState('');
  const [newSoundsLike, setNewSoundsLike] = useState('');
  const [newBirthday, setNewBirthday] = useState('');
  const [newKids, setNewKids] = useState([{ name: '', birthday: '' }]);
  const [newParent, setNewParent] = useState({ isMom: false, isDad: false });
  const [newAnniversary, setNewAnniversary] = useState('');
  const [newDob, setNewDob] = useState('');
  const [newCustom, setNewCustom] = useState({});
  // User-defined fields, ordered as the user arranged them.
  const [customFields, setCustomFields] = useState([]);
  const weddingSyncStarted = useRef(false);
  const [showCustomFields, setShowCustomFields] = useState(false);
  const [editFriend, setEditFriend] = useState(null); // null=closed, object=editing
  const [editFields, setEditFields] = useState({});
  // The contacts open in the Merge pop-up, or null.
  const [merging, setMerging] = useState(null);
  // Duplicate groups marked "not duplicates" (dupGroupKey), kept on the user
  // doc. null until read, so a dismissed one doesn't flash up as a warning.
  const [dupDismissed, setDupDismissed] = useState(null);
  const dupGroups = useMemo(() => findDuplicateGroups(friends), [friends]);
  const dupWarnings = useMemo(
    () => (dupDismissed ? dupGroups.filter(g => !dupDismissed.has(dupGroupKey(g))) : []),
    [dupGroups, dupDismissed],
  );
  const dupByFriend = useMemo(() => new Map(dupWarnings.flatMap(g => g.friends.map(f => [f.id, g]))), [dupWarnings]);
  const [giftDraft, setGiftDraft] = useState('');
  const [searchParams, setSearchParams] = useSearchParams();

  useEffect(() => {
    if (!user) return;
    const unsub = onSnapshot(collection(db, 'users', user.uid, 'friends'), (snap) => {
      setFriends(snap.docs.map(d => ({ id: d.id, ...d.data() })));
      setLoading(false);
    }, () => setLoading(false));
    return unsub;
  }, [user]);

  // Custom field definitions ride on the user doc alongside the other per-user
  // config (travelList, weddingColumnConfig…), so there's no extra collection
  // to grant rules for.
  useEffect(() => {
    if (!user) return;
    const unsub = onSnapshot(doc(db, 'users', user.uid), (snap) => {
      const data = snap.data() || {};
      setCustomFields(normalizeFieldDefs(data.friendFields));
      setDupDismissed(new Set(Array.isArray(data.notDuplicateFriends) ? data.notDuplicateFriends : []));
      // Wedding guests belong here too. If the guest list hasn't had its one
      // pass onto Friends yet (it normally gets it when the Wedding page
      // opens), do it now so they don't wait on a visit there.
      // Not when embedded: the Wedding page hosting the pop-up runs this same
      // pass itself, and two at once could add the same guest twice.
      if (!embedded && Array.isArray(data.weddingContacts) && data.weddingContacts.length && !data[WEDDING_SYNC_FLAG] && !weddingSyncStarted.current) {
        weddingSyncStarted.current = true;
        syncWeddingGuestsToFriends(user.uid, { markDone: true })
          .catch((err) => console.error('Wedding → Friends sync failed:', err));
      }
    }, () => { setCustomFields([]); setDupDismissed(new Set()); });
    return unsub;
  }, [user, embedded]);

  async function markNotDuplicates(group, dismiss) {
    if (!user) return;
    const key = dupGroupKey(group);
    try {
      await setDoc(doc(db, 'users', user.uid), { notDuplicateFriends: dismiss ? arrayUnion(key) : arrayRemove(key) }, { merge: true });
    } catch (err) {
      setResult({ type: 'error', message: 'Could not save that: ' + err.message });
      setTimeout(() => setResult(null), 3000);
    }
  }

  async function saveCustomFields(next) {
    if (!user) return;
    try {
      await setDoc(doc(db, 'users', user.uid), { friendFields: next }, { merge: true });
      setShowCustomFields(false);
      setResult({ type: 'success', message: 'Custom fields saved' });
    } catch (err) {
      setResult({ type: 'error', message: 'Could not save custom fields: ' + err.message });
    }
    setTimeout(() => setResult(null), 3000);
  }

  const tableCustomFields = customFields.filter(f => f.showInTable);

  // Deep link from elsewhere (e.g. Reach Out's Friend column): /friends?open=<id>
  // opens that contact's editor once, then clears the param.
  const openedFromParamRef = useRef(false);
  useEffect(() => {
    if (openedFromParamRef.current) return;
    const openId = searchParams.get('open');
    if (!openId || friends.length === 0) return;
    const f = friends.find(x => x.id === openId);
    if (f) {
      openEdit(f);
      openedFromParamRef.current = true;
      const next = new URLSearchParams(searchParams);
      next.delete('open');
      setSearchParams(next, { replace: true });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [friends, searchParams]);

  // Embedded: open the one contact once the list has loaded, and hand control
  // back (onClose) as soon as the pop-up shuts — saved, cancelled or deleted.
  const embedOpenedRef = useRef(false);
  const embedFriendId = embed?.friendId;
  useEffect(() => {
    if (!embedFriendId || embedOpenedRef.current || loading) return;
    const f = friends.find(x => x.id === embedFriendId);
    embedOpenedRef.current = true;
    if (f) openEdit(f);
    else (embed.onMissing || embed.onClose)?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [embedFriendId, friends, loading]);
  // A Merge started from the pop-up keeps the embed open until it's done.
  useEffect(() => {
    if (embedFriendId && embedOpenedRef.current && !editFriend && !merging) embed.onClose?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [embedFriendId, editFriend, merging]);

  async function addFriend(data) {
    if (!user) return;
    await writeFriend(user.uid, data);
  }

  /* Deleting moves the contact to the trash (lib/friendTrash.js), where it
     stays for thirty days — photos and all, which is why the family tree's
     pictures are no longer removed here; the trash takes them when it empties.
     The banner offers Undo. If the trash can't be reached, nothing is deleted. */
  async function moveToTrash(ids, reason) {
    try {
      const trashed = await trashFriends(ids, reason);
      if (!trashed.length) return;
      const what = trashed.length === 1 ? (trashed[0].name || 'Contact') : `${trashed.length} contacts`;
      setResult({ type: 'success', message: `${what} moved to the trash — kept for 30 days.`, undo: trashed.map(t => t.itemId) });
      setTimeout(() => setResult(r => (r?.undo ? null : r)), 12000);
    } catch (err) {
      setResult({ type: 'error', message: `Couldn’t delete (${err.message}). Nothing was removed.` });
      setTimeout(() => setResult(null), 6000);
    }
  }
  async function undoTrash(itemIds) {
    try {
      const { restored, skipped } = await restoreTrash(itemIds);
      setResult({
        type: skipped.length ? 'error' : 'success',
        message: `${restored.length ? `Put back ${restored.length === 1 ? restored[0] : `${restored.length} contacts`}.` : ''}${skipped.length ? ` ${skipped.join(', ')} couldn’t be put back: a contact with the same email exists now.` : ''}`.trim(),
      });
    } catch (err) {
      setResult({ type: 'error', message: `Couldn’t undo (${err.message}). They are still in Backups → Recently deleted.` });
    }
    setTimeout(() => setResult(null), 5000);
  }
  async function removeFriend(id) {
    if (!user) return;
    await moveToTrash([id], 'deleted');
  }

  // Drag-and-drop tier assignment on the Tiers sub-tab. '' clears the tier.
  async function setFriendTier(id, tier) {
    if (!user) return;
    await updateDoc(doc(db, 'users', user.uid, 'friends', id), {
      tier: ['A', 'B', 'C', 'D'].includes(tier) ? tier : deleteField(),
    }).catch(err => console.error('Set tier error:', err));
  }

  function openEdit(friend, focus = 'name') {
    const initialAddresses = getFriendAddresses(friend);
    const initial = {
      name: friend.name || '',
      // First, middle and last: what the pop-up edits. `name` is the three
      // joined (lib/friendName.js).
      ...namePartsOf(friend),
      soundsLike: friend.soundsLike || '',
      company: friend.company || '',
      linkedin: friend.linkedin || '',
      email: friend.email || '',
      workEmail: friend.workEmail || '',
      phone: friend.phone || '',
      addresses: initialAddresses.length > 0 ? initialAddresses : [{ label: '', value: '' }],
      group: friend.group || '',
      guest: friend.guest || '',
      tag: friend.tag || '',
      instagram: friend.instagram || '',
      // Shown in the friendly short form; normalized back on save.
      birthday: fmtBirthday(friend.birthday),
      // Ticked: the weekly digest email lists this birthday from three weeks
      // out, with the gift ideas below (see api/weekly-digest.js).
      birthdayEmail: friend.birthdayEmail === true,
      dob: normalizeDob(friend.dob),
      anniversary: formatAnnualDate(friend.anniversary),
      kids: kidsForEditing(friend.kids),
      isMom: friend.isMom === true,
      isDad: friend.isDad === true,
      holidayTags: holidayTagsOf(friend),
      familyTree: normalizeFamilyTree(friend.familyTree),
      notes: friend.notes || '',
      linkedTo: friend.linkedTo || '',
      giftIdeas: Array.isArray(friend.giftIdeas) ? friend.giftIdeas : [],
      // Carried through the editor even for fields that were since hidden or
      // removed — the save below replaces the whole doc, so anything left out
      // here would be dropped.
      custom: (friend.custom && typeof friend.custom === 'object') ? { ...friend.custom } : {},
      // Likes, Foods, Places… — the default sections the friend doesn't have
      // yet are offered, and trimmed back out on save if left empty.
      profile: profileForEditing(friend.profile),
    };
    setEditFields(initial);
    lastSavedJson.current = JSON.stringify(buildEditPayload(initial));
    setGiftDraft('');
    setSaveStatus('');
    setEditFocus(focus);
    setEditFriend(friend);
  }

  /* ── Autosave ──────────────────────────────────────────────
     The pop-up has no Save button: every edit is written a moment after the
     typing stops, and whatever is still pending is written when it closes
     (Close, a click outside, Escape on the Wedding page, or leaving the page).
     lastSavedJson is what was last written (or what the contact held when it
     opened), so re-renders that change nothing don't write. Copying the new
     name/email/phone onto events happens once, on close — it reads every
     event, too heavy to repeat per keystroke. */
  const autosaveTimer = useRef(null);
  const lastSavedJson = useRef('');
  const editLatest = useRef(null); // { friend, fields, giftDraft } while open
  const friendsRef = useRef(friends);
  const embedRef = useRef(embed);
  const finishEditRef = useRef(null);
  const [editFocus, setEditFocus] = useState('name'); // the field the pop-up opens on
  const [saveStatus, setSaveStatus] = useState(''); // '' | 'saving' | 'saved' | 'error'
  useEffect(() => {
    editLatest.current = editFriend ? { friend: editFriend, fields: editFields, giftDraft } : null;
    friendsRef.current = friends;
    embedRef.current = embed;
    finishEditRef.current = finishEdit;
  });

  // The form's fields as they're stored. extraGift folds in a gift idea that
  // was typed but not yet "Added" — only on close, so it isn't added twice.
  function buildEditPayload(fields, extraGift = '') {
    const cleanedAddresses = (fields.addresses || [])
      .map(a => ({ label: (a.label || '').trim(), value: (a.value || '').trim() }))
      .filter(a => a.value);
    return {
      ...fields,
      name: joinName(fields),
      firstName: (fields.firstName || '').trim().replace(/\s+/g, ' '),
      middleName: (fields.middleName || '').trim().replace(/\s+/g, ' '),
      lastName: (fields.lastName || '').trim().replace(/\s+/g, ' '),
      soundsLike: (fields.soundsLike || '').trim(),
      company: (fields.company || '').trim().replace(/\s+/g, ' '),
      linkedin: (fields.linkedin || '').trim(),
      email: (fields.email || '').trim().toLowerCase(),
      workEmail: (fields.workEmail || '').trim().toLowerCase(),
      birthday: normalizeBirthday(fields.birthday),
      dob: normalizeDob(fields.dob),
      anniversary: normalizeAnnualDate(fields.anniversary),
      kids: kidsForSaving(fields.kids),
      holidayTags: holidayTagsOf(fields),
      addresses: cleanedAddresses,
      address: cleanedAddresses[0]?.value || '',
      notes: (fields.notes || '').trim(),
      giftIdeas: [...(fields.giftIdeas || []), ...(extraGift ? [extraGift] : [])],
      profile: profileForSaving(fields.profile),
      custom: cleanCustomValues(coerceCustomMap(customFields, fields.custom)),
    };
  }

  // Writes the payload if it differs from what was last written. True if it wrote.
  async function writeEdit(friend, payload) {
    if (!user || !(payload.name || '').trim()) return false;
    const json = JSON.stringify(payload);
    if (json === lastSavedJson.current) return false;
    lastSavedJson.current = json;
    // Written over the contact as it stands now, not replacing it: fields this
    // form doesn't edit — the tier from the Tiers tab, anything an event wrote
    // back — used to be wiped by every save.
    const { id: _ignoredId, ...stored } = friendsRef.current.find(f => f.id === friend.id) || friend;
    try {
      await setDoc(doc(db, 'users', user.uid, 'friends', friend.id), {
        ...stored,
        ...payload,
        createdAt: friend.createdAt || stored.createdAt || new Date().toISOString(),
      });
    } catch (err) {
      lastSavedJson.current = ''; // so the next edit retries
      throw err;
    }
    // The holiday reminder cron reads the holiday list off the user doc, so
    // make sure it has this device's copy once anyone is tagged.
    if (payload.holidayTags.length) syncHolidayList(user.uid, loadHolidays());
    // Comes With is mutual: the other half (and anyone they leave) follows.
    if ((payload.linkedTo || '') !== (stored.linkedTo || '')) {
      await writeComesWith(planComesWithSync(friendsRef.current, friend.id, payload.linkedTo || ''));
    }
    return true;
  }

  async function writeComesWith(writes) {
    if (!user || !writes.length) return;
    const batch = writeBatch(db);
    for (const w of writes) batch.update(doc(db, 'users', user.uid, 'friends', w.id), { linkedTo: w.linkedTo });
    await batch.commit().catch(err => console.error('Comes With sync failed:', err));
  }

  // Links saved one-way before Comes With was mutual get their other half,
  // once the list loads. Not for the contact open in the pop-up — its form
  // would write the old value straight back.
  const backfillDone = useRef(new Set());
  useEffect(() => {
    if (!user || loading || embedded) return;
    const openId = editFriend?.id;
    const writes = planComesWithBackfill(friends)
      .filter(w => w.id !== openId && !backfillDone.current.has(w.id));
    if (!writes.length) return;
    writes.forEach(w => backfillDone.current.add(w.id));
    writeComesWith(writes);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [friends, loading, user, embedded]);

  async function notifyEmbedSaved(payload) {
    if (!embedRef.current?.onSaved) return;
    try { await embedRef.current.onSaved(payload); }
    catch (err) { console.error('Embedded save hook failed:', err); }
  }

  async function autosaveNow() {
    const cur = editLatest.current;
    if (!cur) return;
    const payload = buildEditPayload(cur.fields);
    if (!(payload.name || '').trim()) return;
    setSaveStatus('saving');
    try {
      if (await writeEdit(cur.friend, payload)) await notifyEmbedSaved(payload);
      setSaveStatus('saved');
    } catch (err) {
      console.error('Autosave failed:', err);
      setSaveStatus('error');
    }
  }

  function cancelAutosave() {
    const pending = !!autosaveTimer.current;
    clearTimeout(autosaveTimer.current);
    autosaveTimer.current = null;
    return pending;
  }

  // Each edit (re)starts a short timer; the write happens when it runs out.
  useEffect(() => {
    if (!editFriend) return undefined;
    if (JSON.stringify(buildEditPayload(editFields)) === lastSavedJson.current) return undefined;
    cancelAutosave();
    autosaveTimer.current = setTimeout(() => { autosaveTimer.current = null; autosaveNow(); }, 700);
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editFields]);

  // The last write of a session, then the copy onto events.
  async function finishEdit(cur, { notify = true } = {}) {
    const payload = buildEditPayload(cur.fields, (cur.giftDraft || '').trim());
    try {
      if (await writeEdit(cur.friend, payload) && notify) await notifyEmbedSaved(payload);
    } catch (err) {
      console.error('Save on close failed:', err);
      setResult({ type: 'error', message: 'Could not save contact: ' + err.message });
      setTimeout(() => setResult(null), 4000);
      return;
    }
    if ((payload.name || '').trim()) propagateToEvents(cur.friend, payload);
  }

  function closeEdit() {
    cancelAutosave();
    const cur = editLatest.current;
    editLatest.current = null;
    setEditFriend(null);
    setShowFamilyTree(false);
    setSaveStatus('');
    if (cur) finishEdit(cur);
  }

  // Leaving the page (or the Wedding page closing the pop-up itself) with the
  // pop-up still open still saves it.
  useEffect(() => () => {
    const cur = editLatest.current;
    clearTimeout(autosaveTimer.current);
    if (cur) finishEditRef.current?.(cur);
  }, []);

  function deleteFromEdit() {
    if (embed?.onDelete) {
      // The Wedding page removes the guest, not the friend — so the friend's
      // edits still get written, but not copied back onto the guest.
      const cur = editLatest.current;
      if (cancelAutosave() && cur) finishEdit(cur, { notify: false });
      editLatest.current = null;
      embed.onDelete();
      return;
    }
    if (!window.confirm('Delete this contact?')) return;
    cancelAutosave();
    editLatest.current = null;
    removeFriend(editFriend.id);
    setEditFriend(null);
    setSaveStatus('');
  }

  // Propagate name/email/phone to any event where this person is a member.
  // Match by the PREVIOUS identity (what the event record currently stores) —
  // email, phone digits, or full/first name — so renames still find them.
  async function propagateToEvents(prevFriend, nextFields) {
    const newName = (nextFields.name || '').trim();
    const newEmail = nextFields.email;
    const newPhone = (nextFields.phone || '').trim();
    if (newName === (prevFriend.name || '').trim()
      && newEmail === (prevFriend.email || '').trim().toLowerCase()
      && newPhone === (prevFriend.phone || '').trim()) return;
    try {
      const prevEmail = (prevFriend.email || '').toLowerCase();
      const prevDigits = (prevFriend.phone || '').replace(/[^\d]/g, '');
      const prevName = (prevFriend.name || '').toLowerCase();
      const prevFirst = prevName.split(/\s+/)[0] || '';

      const allEvents = await getDocs(collection(db, 'events'));
      for (const eventDoc of allEvents.docs) {
        const members = eventDoc.data().members || {};
        const updates = {};
        for (const [key, m] of Object.entries(members)) {
          if (!m || typeof m !== 'object') continue;
          const mEmail = (m.email || '').toLowerCase();
          const mDigits = (m.phone || '').replace(/[^\d]/g, '');
          const mName = (m.name || '').toLowerCase();
          const mFirst = mName.split(/\s+/)[0] || '';
          const hit =
            (prevEmail && mEmail === prevEmail) ||
            (prevDigits && prevDigits.length >= 7 && mDigits === prevDigits) ||
            (prevName && mName === prevName) ||
            (prevFirst && mFirst && mFirst === prevFirst && mName.length <= prevName.length + 1);
          if (!hit) continue;
          if (newName && m.name !== newName) updates[`members.${key}.name`] = newName;
          if (newEmail && m.email !== newEmail) updates[`members.${key}.email`] = newEmail;
          if (newPhone && m.phone !== newPhone) updates[`members.${key}.phone`] = newPhone;
        }
        if (Object.keys(updates).length > 0) {
          updateDoc(doc(db, 'events', eventDoc.id), updates).catch(() => {});
        }
      }
    } catch {}
  }

  function editSet(key, value) { setEditFields(prev => ({ ...prev, [key]: value })); }
  // A name part: `name` follows, since the rest of the pop-up reads it.
  function editSetNamePart(key, value) {
    setEditFields(prev => { const next = { ...prev, [key]: value }; return { ...next, name: joinName(next) }; });
  }
  function editSetCustom(fieldId, value) {
    setEditFields(prev => ({ ...prev, custom: { ...(prev.custom || {}), [fieldId]: value } }));
  }
  function addGiftIdea() {
    const t = giftDraft.trim();
    if (!t) return;
    setEditFields(prev => ({ ...prev, giftIdeas: [...(prev.giftIdeas || []), t] }));
    setGiftDraft('');
  }
  function removeGiftIdea(i) {
    setEditFields(prev => ({ ...prev, giftIdeas: (prev.giftIdeas || []).filter((_, idx) => idx !== i) }));
  }

  async function loadEvents() {
    if (!user) return;
    try {
      const q = query(collection(db, 'events'), where('createdBy', '==', user.uid));
      const snap = await getDocs(q);
      setEvents(snap.docs.map(d => ({ id: d.id, ...d.data() })));
    } catch {}
  }

  function sanitizeKey(str) {
    return (str || '').replace(/[.@#$/\[\]]/g, '_');
  }

  async function addSingleContactToEvent(eventId) {
    if (!user || !editFriend) return;
    setAddingToTrip(true);
    const key = sanitizeKey(editFriend.email || editFriend.id);
    await updateDoc(doc(db, 'events', eventId), {
      [`members.${key}`]: { role: 'viewer', rsvp: 'pending', name: editFriend.name || '', email: editFriend.email || '', phone: editFriend.phone || '' },
      memberUids: arrayUnion(key),
    }).catch(err => console.error('Add to event error:', err));
    setAddingToTrip(false);
    setShowSingleAddToEvent(false);
    setResult({ type: 'success', message: `${editFriend.name} added to event!` });
    setTimeout(() => setResult(null), 3000);
  }

  async function addContactsToEvent(eventId) {
    if (!user || selectedIds.size === 0) return;
    setAddingToTrip(true);
    const selectedFriends = friends.filter(f => selectedIds.has(f.id));
    // This used to write members.<emailSlug> per friend with no dedupe and no
    // read of the event, so adding someone already on the event under their auth
    // uid produced a second row — the duplicate-with-split-votes case. Read the
    // event first and let planMemberUpserts match them onto the row they occupy.
    let existingMembers = {};
    try {
      const snap = await getDoc(doc(db, 'events', eventId));
      existingMembers = snap.data()?.members || {};
    } catch (err) {
      console.error('Add to event read error:', err);
    }
    const { updates, added, merged } = planMemberUpserts(existingMembers, selectedFriends);
    await updateDoc(doc(db, 'events', eventId), updates)
      .catch(err => console.error('Add to event error:', err));
    setAddingToTrip(false);
    setShowAddToTrip(false);
    setSelectedIds(new Set());
    const mergedNote = merged.length ? `, ${merged.length} already on the event` : '';
    setResult({ type: 'success', message: `${added.length} contact${added.length !== 1 ? 's' : ''} added to event${mergedNote}!` });
    setTimeout(() => setResult(null), 3000);
  }

  // Add a friend to the roster event with an explicit RSVP, or update the
  // RSVP if they're already a member. Same write shape addContactsToEvent
  // uses so the member shows up identically on the event detail page.
  async function setRosterRsvp(friend, rsvp, memberKey) {
    if (!user || !rosterEventId || !friend) return;
    // The caller-resolved key wins when it's given (it may be a real auth uid);
    // otherwise match the friend onto whatever row they already occupy rather
    // than assuming the email slug, which would add a second row for anyone
    // already on the event under a different key.
    const { key, fields } = planMemberUpsert(rosterEvent?.members || {}, friend, { key: memberKey, rsvp });
    const updates = { ...fields };
    if (!(rosterEvent?.memberUids || []).includes(key)) updates.memberUids = arrayUnion(key);
    if (Object.keys(updates).length === 0) return;
    await updateDoc(doc(db, 'events', rosterEventId), updates)
      .catch(err => console.error('Set roster RSVP error:', err));
  }

  // Remove a friend from the roster event. Deletes the member entry and
  // pulls the uid from memberUids so EventDetail's count stays correct.
  async function removeFromRoster(friend, memberKey) {
    if (!user || !rosterEventId || !friend) return;
    const key = memberKey || sanitizeKey(friend.email || friend.id);
    await updateDoc(doc(db, 'events', rosterEventId), {
      [`members.${key}`]: deleteField(),
      memberUids: arrayRemove(key),
    }).catch(err => console.error('Remove roster member error:', err));
  }

  function toggleSelect(id) {
    setSelectedIds(prev => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  }

  function selectAll() {
    setSelectedIds(new Set(filtered.map(f => f.id)));
  }

  function selectNone() {
    setSelectedIds(new Set());
  }

  // "Merge with…" from the Edit Contact pop-up: save what's been typed, swap
  // the pop-up for the Merge pop-up on the two contacts (this one carrying the
  // edits just made). Both change in the same render, so an embedded pop-up
  // never sees a moment with neither open. Cancel goes back to the contact.
  const mergeReturnTo = useRef(null);
  function mergeFromEdit(other) {
    const cur = editLatest.current;
    if (!cur) return;
    cancelAutosave();
    editLatest.current = null;
    const payload = buildEditPayload(cur.fields, (cur.giftDraft || '').trim());
    const stored = friendsRef.current.find(f => f.id === cur.friend.id) || cur.friend;
    const latestOther = friendsRef.current.find(f => f.id === other.id) || other;
    mergeReturnTo.current = cur.friend.id;
    setMerging([{ ...stored, ...((payload.name || '').trim() ? payload : {}), id: cur.friend.id }, latestOther]);
    setEditFriend(null);
    setShowFamilyTree(false);
    setSaveStatus('');
    finishEdit(cur);
  }
  function cancelMerge() {
    const back = mergeReturnTo.current && friendsRef.current.find(f => f.id === mergeReturnTo.current);
    mergeReturnTo.current = null;
    if (back) openEdit(back);
    setMerging(null);
  }

  /* Fold `others` into `primary`. lib/friendMergeWrite.js does the writes —
   * kept contact first, duplicates deleted last — and moves "comes with"
   * links, Reach Out rows and wedding guests over to the kept one. */
  async function mergeContacts(primary, others, choices) {
    if (!user) return;
    const merged = await commitFriendMerge(user.uid, friends, primary, others, choices);
    mergeReturnTo.current = null;
    setMerging(null);
    setSelectedIds(new Set());
    setResult({ type: 'success', message: `Merged ${others.length + 1} contacts into ${merged.name || 'one'}` });
    setTimeout(() => setResult(null), 3000);
  }

  // The family tree writes as it goes — a photo is uploaded the moment it's
  // picked — so its changes are saved straight away, and copied into the open
  // form so a later autosave doesn't put the old tree back.
  async function saveFamilyTree({ tree, kids }) {
    if (!user || !editFriend) return;
    const familyTree = normalizeFamilyTree(tree);
    const savedKids = kidsForSaving(kids);
    await updateDoc(doc(db, 'users', user.uid, 'friends', editFriend.id), { familyTree, kids: savedKids });
    setEditFields(prev => ({ ...prev, familyTree, kids: kidsForEditing(savedKids) }));
  }
  // The partner the tree shows: the "comes with" contact, either way round,
  // else whatever's typed in Guest.
  function partnerNameFor(f) {
    const linked = (f.linkedTo && friends.find(x => x.id === f.linkedTo))
      || friends.find(x => x.linkedTo && x.linkedTo === editFriend?.id);
    return linked?.name || (f.guest || '').trim();
  }

  // Deleting a group from the Groups dropdown: it comes off every contact that
  // has it, in one batch (a few hundred contacts at most fits comfortably).
  async function deleteGroupEverywhere(name) {
    if (!user) return;
    const n = String(name || '').trim().toLowerCase();
    const holders = friends.filter(f => groupTokens(f.group).some(t => t.toLowerCase() === n));
    for (let i = 0; i < holders.length; i += 400) {
      const batch = writeBatch(db);
      for (const f of holders.slice(i, i + 400)) {
        batch.update(doc(db, 'users', user.uid, 'friends', f.id), { group: removeGroup(f.group, name) });
      }
      await batch.commit();
    }
    setResult({ type: 'success', message: `Deleted the group “${name}”${holders.length ? ` from ${holders.length} contact${holders.length === 1 ? '' : 's'}` : ''}` });
    setTimeout(() => setResult(null), 3000);
  }

  async function bulkDelete() {
    if (!user || !window.confirm(`Delete ${selectedIds.size} contacts? They go to the trash, where they are kept for 30 days.`)) return;
    const ids = [...selectedIds];
    setSelectedIds(new Set());
    await moveToTrash(ids, 'deleted');
  }

  async function bulkUpdateField(field, value) {
    if (!user) return;
    for (const id of selectedIds) {
      const friend = friends.find(f => f.id === id);
      if (!friend) continue;
      if (field === 'tag') {
        // Append tag instead of replacing
        const existing = (friend.tag || '').split(';').map(t => t.trim()).filter(Boolean);
        if (!existing.includes(value)) existing.push(value);
        await setDoc(doc(db, 'users', user.uid, 'friends', id), { ...friend, tag: existing.join(';') }).catch(() => {});
      } else {
        await setDoc(doc(db, 'users', user.uid, 'friends', id), { ...friend, [field]: value }).catch(() => {});
      }
    }
    setShowBulkAction(null);
    setBulkValue('');
    setResult({ type: 'success', message: `${selectedIds.size} contacts updated` });
    setTimeout(() => setResult(null), 3000);
  }

  async function handleAddSingle(e) {
    e.preventDefault();
    await addFriend({ name: newName, soundsLike: newSoundsLike, email: newEmail, phone: newPhone, group: newGroup, guest: newGuest, tag: newTag, addresses: newAddresses, workEmail: newWorkEmail, instagram: newInstagram, birthday: newBirthday, dob: newDob, anniversary: newAnniversary, kids: newKids, ...newParent, custom: coerceCustomMap(customFields, newCustom) });
    setNewParent({ isMom: false, isDad: false });
    setNewName(''); setNewSoundsLike(''); setNewEmail(''); setNewPhone(''); setNewGroup(''); setNewGuest(''); setNewTag(''); setNewAddresses([{ label: '', value: '' }]); setNewWorkEmail(''); setNewInstagram(''); setNewBirthday(''); setNewDob(''); setNewAnniversary(''); setNewKids([{ name: '', birthday: '' }]); setNewCustom({});
    setShowAdd(false);
    setResult({ type: 'success', message: 'Contact added!' });
    setTimeout(() => setResult(null), 3000);
  }

  function handleFileSelect(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (evt) => {
      try {
        const wb = XLSX.read(evt.target.result, { type: 'binary' });
        const ws = wb.Sheets[wb.SheetNames[0]];
        const rows = XLSX.utils.sheet_to_json(ws, { defval: '' });
        if (rows.length === 0) { setResult({ type: 'error', message: 'File is empty' }); return; }
        const headers = Object.keys(rows[0]);
        setBulkRawRows(rows);
        setBulkHeaders(headers);
        // Same auto-detect the paste flow uses, custom fields included.
        setBulkMapping(autoDetectMapping(headers, customFields));
        setShowBulk(true);
      } catch (err) {
        setResult({ type: 'error', message: 'Could not read file: ' + err.message });
      }
    };
    reader.readAsBinaryString(file);
    e.target.value = '';
  }

  /* ── Contacts from the phone ────────────────────────────────
     Every route (native plugin, Android's picker, a .vcf file) lands here, so
     phone contacts get the same column mapping, the same preview, and the same
     email-keyed dedupe that a spreadsheet import gets. */
  function openImportPreview(rows, emptyMessage) {
    if (!rows || rows.length === 0) {
      setResult({ type: 'error', message: emptyMessage });
      setTimeout(() => setResult(null), 4500);
      return;
    }
    setBulkRawRows(rows);
    setBulkHeaders(headersFor(rows));
    setBulkMapping(autoDetectMapping(headersFor(rows), customFields));
    setShowBulk(true);
  }

  async function handlePhoneImport() {
    try {
      const rows = await pickPhoneContacts();
      // An empty list here means the user closed the OS sheet without picking
      // anyone. That isn't a failure and shouldn't read like one.
      if (rows.length === 0) return;
      openImportPreview(rows, 'No usable contacts in that selection.');
    } catch (err) {
      if (err instanceof NeedsFileFallback) {
        // No in-app route on this device — go straight to the file picker
        // rather than making the user find it, and say why it opened.
        setResult({ type: 'error', message: `${err.message} Pick a vCard (.vcf) exported from your Contacts app instead.` });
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
        openImportPreview(
          parseVCards(evt.target.result),
          'No contacts found in that file. Export a vCard (.vcf) from your Contacts app and try again.',
        );
      } catch (err) {
        setResult({ type: 'error', message: 'Could not read that vCard: ' + err.message });
        setTimeout(() => setResult(null), 5000);
      }
    };
    reader.readAsText(file);
  }

  function applyMapping() {
    return bulkRawRows.map(row => {
      const r = {};
      for (const [header, field] of Object.entries(bulkMapping)) {
        if (!field || !row[header]) continue;
        const val = String(row[header]).trim();
        if (!val) continue;
        if (field.startsWith('custom:')) {
          const cf = customFields.find(f => f.id === field.slice(7));
          if (!cf) continue;
          const coerced = coerceCustomValue(cf, val);
          if (coerced === '' || coerced === false) continue;
          r.custom = { ...(r.custom || {}), [cf.id]: coerced };
        }
        else if (field === 'firstName') r.firstName = val;
        else if (field === 'lastName') r.lastName = val;
        else r[field] = val;
      }
      if (!r.name && (r.firstName || r.lastName)) {
        r.name = [r.firstName, r.lastName].filter(Boolean).join(' ');
      }
      return r;
    }).filter(r => r.name || r.email);
  }

  async function handleBulkUpload() {
    const contacts = applyMapping();
    if (contacts.length === 0) {
      setResult({ type: 'error', message: 'No valid contacts found. Make sure Name or Email is mapped.' });
      return;
    }
    setUploading(true);
    let count = 0;
    const errors = [];
    for (const row of contacts) {
      try {
        await addFriend(row);
        count++;
      } catch (err) {
        errors.push({ name: row.name || row.email || 'Unknown', error: err.message });
      }
    }
    setUploading(false);
    setShowBulk(false);
    setBulkRawRows([]);
    setBulkHeaders([]);
    setBulkMapping({});
    if (errors.length > 0) {
      setResult({ type: 'error', message: `${count} imported, ${errors.length} failed: ${errors.map(e => e.name).join(', ')}` });
    } else {
      setResult({ type: 'success', message: `${count} contact${count !== 1 ? 's' : ''} imported!` });
    }
    setTimeout(() => setResult(null), 5000);
  }

  function handlePasteContinue() {
    const { headers, rows } = parsePastedTable(pasteText);
    if (headers.length === 0 || rows.length === 0) {
      setResult({ type: 'error', message: 'No rows detected. Paste a header row plus at least one contact row.' });
      setTimeout(() => setResult(null), 4500);
      return;
    }
    setBulkRawRows(rows);
    setBulkHeaders(headers);
    setBulkMapping(autoDetectMapping(headers, customFields));
    setShowPaste(false);
    setPasteText('');
    setShowBulk(true);
  }

  function downloadTemplate() {
    // Custom fields go on the end so the example rows below still line up with
    // the built-in columns; their cells come back blank for the user to fill.
    const customHeaders = customFields.map(f => f.label);
    const ws = XLSX.utils.aoa_to_sheet([
      ['Name', 'Email', 'Work Email', 'Phone', 'Address', 'Group', 'Guest', 'Tag', 'Instagram', 'Birthday', 'Date of Birth', 'Anniversary', ...customHeaders],
      ['John Smith', 'john@email.com', 'john.smith@acme.com', '555-1234', '123 Main St, Denver CO 80202', 'College Friends', 'Sarah Smith', 'VIP', '@johnsmith', '7/30', '7/30/1985', '6/2/2015'],
      ['Jane Doe', 'jane@email.com', '', '555-5678', '456 Oak Ave, Austin TX 78701', 'Family', '', 'Close Friend', '@janedoe', '3/14', '', ''],
      ['Mike Johnson', 'mike@email.com', 'mike@bigcorp.com', '', '', 'Work', 'Lisa Johnson', 'Outdoors; Foodie', '', '', '11/2/1990', '9/12'],
    ]);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Contacts');
    XLSX.writeFile(wb, 'rally-contacts-template.xlsx');
  }

  // Polished Excel export of the friends list. Honors the active search and
  // filter state — what the user sees in the table is what gets exported.
  function exportFriendsExcel() {
    const data = filtered.length > 0 ? filtered : friends;
    if (data.length === 0) {
      setResult({ type: 'error', message: 'No contacts to export.' });
      setTimeout(() => setResult(null), 4000);
      return;
    }

    const nameById = {};
    for (const f of friends) nameById[f.id] = f.name || '(unnamed)';

    // Birthday/Date of Birth go after Instagram: the hyperlink loop below
    // addresses columns 1, 2 and 4 by index, so nothing may shift before them.
    // Custom fields land after the built-ins, in the order the user arranged
    // them — including ones hidden from the table, since an export is the whole
    // record rather than the current view.
    const headers = [
      'Name', 'Email', 'Work Email', 'Phone', 'Instagram',
      'Birthday', 'Date of Birth', 'Age', 'Anniversary', 'Kids',
      'Group', 'Guest', 'Tags', 'Linked To', 'Addresses', 'Created',
      ...customFields.map(f => f.label),
    ];
    const rows = data.map(f => {
      const addresses = getFriendAddresses(f)
        .map(a => (a.label ? `${a.label}: ${a.value}` : a.value))
        .join('\n');
      const tags = (f.tag || '').split(';').map(t => t.trim()).filter(Boolean).join(', ');
      const linkedName = f.linkedTo ? (nameById[f.linkedTo] || '') : '';
      const created = f.createdAt
        ? new Date(f.createdAt).toLocaleDateString('en-US', { year: 'numeric', month: 'short', day: 'numeric' })
        : '';
      return [
        f.name || '',
        f.email || '',
        f.workEmail || '',
        f.phone || '',
        f.instagram || '',
        fmtBirthday(effectiveBirthday(f)),
        fmtDob(f.dob),
        ageFromDob(f.dob) ?? '',
        formatAnnualDate(f.anniversary),
        (Array.isArray(f.kids) ? f.kids : []).map(k => kidLabel(k)).join('\n'),
        f.group || '',
        f.guest || '',
        tags,
        linkedName,
        addresses,
        created,
        // Number fields go across as numbers so Excel can sum and sort them;
        // everything else exports as the text the table shows.
        ...customFields.map(cf => {
          const v = f.custom?.[cf.id];
          return cf.type === 'number' && typeof v === 'number' ? v : formatCustomValue(cf, v);
        }),
      ];
    });

    const ws = XLSX.utils.aoa_to_sheet([headers, ...rows]);

    // Column widths tuned to typical contact field lengths.
    ws['!cols'] = [
      { wch: 24 }, // Name
      { wch: 28 }, // Email
      { wch: 28 }, // Work Email
      { wch: 14 }, // Phone
      { wch: 16 }, // Instagram
      { wch: 10 }, // Birthday
      { wch: 14 }, // Date of Birth
      { wch: 6 },  // Age
      { wch: 12 }, // Anniversary
      { wch: 22 }, // Kids
      { wch: 18 }, // Group
      { wch: 18 }, // Guest
      { wch: 22 }, // Tags
      { wch: 18 }, // Linked To
      { wch: 40 }, // Addresses
      { wch: 14 }, // Created
      ...customFields.map(() => ({ wch: 18 })),
    ];

    // Header row + filter dropdowns + frozen first row.
    const lastColLetter = XLSX.utils.encode_col(headers.length - 1);
    ws['!autofilter'] = { ref: `A1:${lastColLetter}${rows.length + 1}` };
    ws['!freeze'] = { ySplit: 1 };
    ws['!rows'] = [{ hpt: 22 }];

    // Hyperlinks: emails open mailto, Instagram opens the public profile.
    for (let i = 0; i < rows.length; i++) {
      const f = data[i];
      const r = i + 1;
      if (f.email) {
        const a = XLSX.utils.encode_cell({ r, c: 1 });
        if (ws[a]) ws[a].l = { Target: `mailto:${f.email}`, Tooltip: 'Email' };
      }
      if (f.workEmail) {
        const a = XLSX.utils.encode_cell({ r, c: 2 });
        if (ws[a]) ws[a].l = { Target: `mailto:${f.workEmail}`, Tooltip: 'Work email' };
      }
      if (f.instagram) {
        const handle = f.instagram.replace(/^@/, '').trim();
        if (handle) {
          const a = XLSX.utils.encode_cell({ r, c: 4 });
          if (ws[a]) ws[a].l = { Target: `https://instagram.com/${handle}`, Tooltip: 'Instagram' };
        }
      }
    }

    const wb = XLSX.utils.book_new();

    // Summary sheet: counts by group and tag, plus quick stats.
    const groupCounts = {};
    const tagCounts = {};
    for (const f of data) {
      const fGroups = groupTokens(f.group);
      if (fGroups.length === 0) groupCounts['(no group)'] = (groupCounts['(no group)'] || 0) + 1;
      for (const g of fGroups) groupCounts[g] = (groupCounts[g] || 0) + 1;
      const fTags = (f.tag || '').split(';').map(t => t.trim()).filter(Boolean);
      for (const t of fTags) tagCounts[t] = (tagCounts[t] || 0) + 1;
    }
    const sortByCountDesc = (a, b) => b[1] - a[1] || a[0].localeCompare(b[0]);
    const withEmail = data.filter(f => f.email).length;
    const withPhone = data.filter(f => f.phone).length;
    const withIG = data.filter(f => f.instagram).length;
    const withAddress = data.filter(f => getFriendAddresses(f).length > 0).length;
    const withBirthday = data.filter(f => effectiveBirthday(f)).length;
    const withDob = data.filter(f => normalizeDob(f.dob)).length;
    const withAnniversary = data.filter(f => normalizeAnnualDate(f.anniversary)).length;

    const summaryAoa = [
      ['Rally — Contacts Export'],
      [`Generated ${new Date().toLocaleString()}`],
      [`Total contacts: ${data.length}`],
      [`With email: ${withEmail}`],
      [`With phone: ${withPhone}`],
      [`With Instagram: ${withIG}`],
      [`With address: ${withAddress}`],
      [`With birthday: ${withBirthday}`],
      [`With date of birth: ${withDob}`],
      [`With anniversary: ${withAnniversary}`],
      [],
      ['Group', 'Count'],
      ...Object.entries(groupCounts).sort(sortByCountDesc),
      [],
      ['Tag', 'Count'],
      ...Object.entries(tagCounts).sort(sortByCountDesc),
    ];
    const summaryWs = XLSX.utils.aoa_to_sheet(summaryAoa);
    summaryWs['!cols'] = [{ wch: 30 }, { wch: 10 }];

    XLSX.utils.book_append_sheet(wb, summaryWs, 'Summary');
    XLSX.utils.book_append_sheet(wb, ws, 'Contacts');

    const datestamp = new Date().toISOString().slice(0, 10);
    XLSX.writeFile(wb, `rally-contacts-${datestamp}.xlsx`);
  }

  const [selectedIds, setSelectedIds] = useState(new Set());
  // Merge: the contacts on the merge screen, and whether the suggested
  // duplicates list is open.
  const [showDuplicates, setShowDuplicates] = useState(false);
  const [showFamilyTree, setShowFamilyTree] = useState(false);
  const [showBulkAction, setShowBulkAction] = useState(null); // null | 'delete' | 'group' | 'tag'
  const [bulkValue, setBulkValue] = useState('');
  const [showAddToTrip, setShowAddToTrip] = useState(false);
  const [showSingleAddToEvent, setShowSingleAddToEvent] = useState(false);
  const [events, setEvents] = useState([]);
  const [addingToTrip, setAddingToTrip] = useState(false);
  const [viewTab, setViewTab] = useState('cards'); // 'cards' | 'roster'
  const [rosterEventId, setRosterEventId] = useState('');
  const [rosterEvent, setRosterEvent] = useState(null);
  const [rosterSearch, setRosterSearch] = useState('');
  const [showNewEvent, setShowNewEvent] = useState(false);
  const [newEventTitle, setNewEventTitle] = useState('');
  const [newEventDate, setNewEventDate] = useState('');
  const [newEventLocation, setNewEventLocation] = useState('');
  const [newEventPlanning, setNewEventPlanning] = useState({ itinerary: false, travel: false, lodging: false });
  const [creatingEvent, setCreatingEvent] = useState(false);

  // Create an event from the roster tab and immediately pick it as the
  // active roster. Mirrors createEvent in hooks/useEvents.js so the new
  // event shows up everywhere else (Dashboard, EventDetail) with the same
  // shape.
  async function createRosterEvent(e) {
    e?.preventDefault?.();
    if (!user || !newEventTitle.trim()) return;
    setCreatingEvent(true);
    try {
      const payload = {
        title: newEventTitle.trim(),
        location: newEventLocation.trim(),
        createdBy: user.uid,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
        memberUids: [user.uid],
        members: {
          [user.uid]: { role: 'owner', rsvp: 'yes', name: user.displayName || user.email || '' },
        },
        visibility: 'private',
        shareToken: crypto.randomUUID().replace(/-/g, '').slice(0, 12),
        planning: { ...newEventPlanning },
      };
      if (newEventDate) {
        payload.date = Timestamp.fromDate(new Date(newEventDate));
        payload.dateTBD = false;
      } else {
        payload.dateTBD = true;
        payload.date = Timestamp.fromDate(new Date());
      }
      const ref = await addDoc(collection(db, 'events'), payload);
      // Refresh the local events list so the picker shows the new entry,
      // then select it.
      await loadEvents();
      setRosterEventId(ref.id);
      setShowNewEvent(false);
      setNewEventTitle('');
      setNewEventDate('');
      setNewEventLocation('');
      setNewEventPlanning({ itinerary: false, travel: false, lodging: false });
      setResult({ type: 'success', message: `${payload.title} created` });
      setTimeout(() => setResult(null), 3000);
    } catch (err) {
      console.error('Create event error:', err);
      setResult({ type: 'error', message: 'Could not create event: ' + err.message });
      setTimeout(() => setResult(null), 4000);
    } finally {
      setCreatingEvent(false);
    }
  }

  // Load events list once the roster tab opens.
  useEffect(() => {
    if (viewTab !== 'roster' || !user) return;
    if (events.length > 0) return;
    loadEvents();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewTab, user]);

  // Live subscribe to the picked roster event so RSVP edits show up
  // immediately without a manual refetch.
  useEffect(() => {
    if (!user || !rosterEventId) { setRosterEvent(null); return; }
    const unsub = onSnapshot(doc(db, 'events', rosterEventId), (snap) => {
      setRosterEvent(snap.exists() ? { id: snap.id, ...snap.data() } : null);
    }, () => setRosterEvent(null));
    return unsub;
  }, [user, rosterEventId]);
  const [showFilters, setShowFilters] = useState(false);
  // `custom` holds one entry per filtered custom field: { [fieldId]: [displayValue, …] }.
  const [filters, setFilters] = useState({ group: [], tag: [], guest: [], hasEmail: '', hasPhone: '', hasInstagram: '', custom: {} });
  const customFilterCount = Object.values(filters.custom || {}).reduce((n, vals) => n + (vals?.length || 0), 0);
  const activeFilterCount = filters.group.length + filters.tag.length + filters.guest.length + (filters.hasEmail ? 1 : 0) + (filters.hasPhone ? 1 : 0) + (filters.hasInstagram ? 1 : 0) + customFilterCount;
  const clearedFilters = { group: [], tag: [], guest: [], hasEmail: '', hasPhone: '', hasInstagram: '', custom: {} };

  // Contacts split into one table per group. Remembered on this device.
  const [groupedView, setGroupedView] = useState(() => {
    try { return localStorage.getItem('rally.friends.groupedView') === '1'; } catch { return false; }
  });
  function toggleGroupedView() {
    const next = !groupedView;
    setGroupedView(next);
    try { localStorage.setItem('rally.friends.groupedView', next ? '1' : '0'); } catch { /* private mode */ }
  }

  // A custom field filters on its displayed value, with "no value" as its own
  // bucket so you can find the contacts still missing an answer. A Yes/No field
  // has no blank state — unchecked reads as No.
  function customFilterValue(cf, friend) {
    if (cf.type === 'checkbox') return friend.custom?.[cf.id] === true ? 'Yes' : 'No';
    return formatCustomValue(cf, friend.custom?.[cf.id]) || '(blank)';
  }
  function customFilterOptions(cf) {
    if (cf.type === 'checkbox') return ['Yes', 'No'];
    const used = customFieldValues(friends, cf);
    // Choice lists offer every configured choice, even ones nobody has yet.
    const all = cf.type === 'select' ? [...new Set([...(cf.options || []), ...used])] : used;
    return [...all, '(blank)'];
  }

  const groups = [...new Set(friends.flatMap(f => groupTokens(f.group)))].sort();
  const allTags = [...new Set(friends.flatMap(f => (f.tag || '').split(';').map(t => t.trim()).filter(Boolean)))].sort();
  const allGuests = [...new Set(friends.map(f => f.guest).filter(Boolean))].sort();

  // Column sorting for the contacts table. Empty values always sort last.
  const [sortKey, setSortKey] = useState('name');
  const [sortDir, setSortDir] = useState('asc');
  const onSort = (key) => {
    if (sortKey === key) setSortDir(d => (d === 'asc' ? 'desc' : 'asc'));
    else { setSortKey(key); setSortDir('asc'); }
  };
  const sortArrow = (key) => (sortKey === key ? (sortDir === 'asc' ? ' ▲' : ' ▼') : '');
  const sortVal = (f, key) => {
    if (key.startsWith('custom:')) {
      const cf = customFields.find(c => c.id === key.slice(7));
      return cf ? customSortValue(cf, f.custom?.[cf.id]) : '';
    }
    switch (key) {
      case 'email': return (f.email || '').toLowerCase();
      case 'phone': return (f.phone || '').replace(/[^\d]/g, '');
      case 'group': return groupTokens(f.group).join(', ').toLowerCase();
      case 'guest': return (f.guest || '').toLowerCase();
      case 'tags': return (f.tag || '').toLowerCase();
      // Birthdays sort by month/day so the list reads as a calendar; dates of
      // birth sort chronologically, oldest first.
      case 'birthday': {
        const p = parseLooseDate(effectiveBirthday(f));
        return validParts(p) ? pad2(p.month) + pad2(p.day) : '';
      }
      case 'dob': return normalizeDob(f.dob);
      // Anniversaries read as a calendar too — the year they started is beside
      // the point when you're scanning for what's coming up.
      case 'anniversary': {
        const p = parseLooseDate(f.anniversary);
        return validParts(p) ? pad2(p.month) + pad2(p.day) : '';
      }
      default: return (f.name || '').toLowerCase();
    }
  };

  // What each column shows for a contact, as text — what its header box
  // matches against, so "7/30" finds a birthday the way it reads in the table.
  const linkedOf = (f) => (f.linkedTo && friends.find(x => x.id === f.linkedTo)) || friends.find(x => x.linkedTo === f.id) || null;
  const columnText = (f, key) => {
    if (key.startsWith('custom:')) {
      const cf = customFields.find(c => c.id === key.slice(7));
      return cf ? formatCustomValue(cf, f.custom?.[cf.id]) : '';
    }
    switch (key) {
      case 'name': return f.name || '';
      case 'email': return [f.email, f.workEmail].filter(Boolean).join(' ');
      case 'phone': return f.phone || '';
      case 'group': return groupTokens(f.group).join(', ');
      case 'guest': return f.guest || '';
      case 'tags': return (f.tag || '').split(';').map(t => t.trim()).filter(Boolean).join(', ');
      case 'birthday': return fmtBirthday(effectiveBirthday(f));
      case 'dob': { const age = ageFromDob(f.dob); return [fmtDob(f.dob), age != null ? String(age) : ''].join(' '); }
      case 'anniversary': return formatAnnualDate(f.anniversary);
      case 'kids': return (Array.isArray(f.kids) ? f.kids : []).map(k => kidLabel(k)).join(' ');
      case 'linked': return linkedOf(f)?.name || '';
      default: return '';
    }
  };

  let filtered = friends;
  // Text search
  if (search.trim()) {
    const q = search.toLowerCase();
    filtered = filtered.filter(f => f.name?.toLowerCase().includes(q));
  }
  // Dropdown filters
  if (filters.group.length > 0) filtered = filtered.filter(f => { const tokens = groupTokens(f.group); return filters.group.some(g => tokens.includes(g)); });
  if (filters.tag.length > 0) filtered = filtered.filter(f => { const tags = (f.tag || '').split(';').map(t => t.trim()); return filters.tag.some(t => tags.includes(t)); });
  if (filters.guest.length > 0) filtered = filtered.filter(f => filters.guest.includes(f.guest));
  if (filters.hasEmail === 'yes') filtered = filtered.filter(f => f.email);
  if (filters.hasEmail === 'no') filtered = filtered.filter(f => !f.email);
  if (filters.hasPhone === 'yes') filtered = filtered.filter(f => f.phone);
  if (filters.hasPhone === 'no') filtered = filtered.filter(f => !f.phone);
  if (filters.hasInstagram === 'yes') filtered = filtered.filter(f => f.instagram);
  if (filters.hasInstagram === 'no') filtered = filtered.filter(f => !f.instagram);
  for (const cf of customFields) {
    const picked = filters.custom?.[cf.id];
    if (!picked || picked.length === 0) continue;
    filtered = filtered.filter(f => picked.includes(customFilterValue(cf, f)));
  }

  filtered = [...filtered].sort((a, b) => {
    const va = sortVal(a, sortKey);
    const vb = sortVal(b, sortKey);
    // Emptiness is '' specifically — a custom number field sorts 0 as a value,
    // not as a blank.
    const ea = va === '';
    const eb = vb === '';
    if (ea && eb) return 0;
    if (ea) return 1;   // empties last, regardless of direction
    if (eb) return -1;
    const cmp = va < vb ? -1 : va > vb ? 1 : 0;
    return sortDir === 'asc' ? cmp : -cmp;
  });
  // The column-header boxes narrow it last. What's left before them decides
  // whether there's a table at all — the boxes live in its header, so it has
  // to stay put (empty, if need be) while someone types.
  const beforeColumnFilters = filtered;
  const columnFiltersOn = activeColumnFilters(colFilters).length > 0;
  filtered = applyColumnFilters(filtered, colFilters, columnText, ['phone']);

  // One contacts table. Drawn once for the whole list, or once per group when
  // the list is split. The header checkbox selects only this table's rows.
  function renderContactsTable(rows) {
    const allSelected = rows.length > 0 && rows.every(f => selectedIds.has(f.id));
    return (
      <div className={styles.tableWrap}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th className={styles.thCheckbox}>
                <input
                  type="checkbox"
                  checked={allSelected}
                  onChange={() => setSelectedIds(prev => {
                    const next = new Set(prev);
                    for (const f of rows) { if (allSelected) next.delete(f.id); else next.add(f.id); }
                    return next;
                  })}
                  title="Select all visible"
                  style={{ accentColor: 'var(--color-accent)' }}
                />
              </th>
              <th className={styles.th} onClick={() => onSort('name')} style={{ cursor: 'pointer', userSelect: 'none' }} title="Sort by name">Name{sortArrow('name')}</th>
              <th className={styles.th} onClick={() => onSort('email')} style={{ cursor: 'pointer', userSelect: 'none' }} title="Sort by email">Email{sortArrow('email')}</th>
              <th className={styles.th} onClick={() => onSort('phone')} style={{ cursor: 'pointer', userSelect: 'none' }} title="Sort by phone">Phone{sortArrow('phone')}</th>
              <th className={styles.th} onClick={() => onSort('group')} style={{ cursor: 'pointer', userSelect: 'none' }} title="Sort by group">Group{sortArrow('group')}</th>
              <th className={styles.th} onClick={() => onSort('guest')} style={{ cursor: 'pointer', userSelect: 'none' }} title="Sort by guest">Guest{sortArrow('guest')}</th>
              <th className={styles.th} onClick={() => onSort('tags')} style={{ cursor: 'pointer', userSelect: 'none' }} title="Sort by tags">Tags{sortArrow('tags')}</th>
              <th className={styles.th} onClick={() => onSort('birthday')} style={{ cursor: 'pointer', userSelect: 'none' }} title="Sort by birthday">Birthday{sortArrow('birthday')}</th>
              <th className={styles.th} onClick={() => onSort('dob')} style={{ cursor: 'pointer', userSelect: 'none' }} title="Sort by date of birth">Date of Birth{sortArrow('dob')}</th>
              <th className={styles.th} onClick={() => onSort('anniversary')} style={{ cursor: 'pointer', userSelect: 'none' }} title="Sort by anniversary">Anniversary{sortArrow('anniversary')}</th>
              <th className={styles.th}>Kids</th>
              <th className={styles.th}>Linked</th>
              {tableCustomFields.map(cf => (
                <th
                  key={cf.id}
                  className={styles.th}
                  onClick={() => onSort(`custom:${cf.id}`)}
                  style={{ cursor: 'pointer', userSelect: 'none' }}
                  title={`Sort by ${cf.label}`}
                >{cf.label}{sortArrow(`custom:${cf.id}`)}</th>
              ))}
              <th className={styles.thAction} />
            </tr>
            <tr className={styles.filterRow}>
              <th className={styles.thCheckbox} />
              {[
                ['name', 'Name'], ['email', 'Email'], ['phone', 'Phone'], ['group', 'Group'], ['guest', 'Guest'],
                ['tags', 'Tags'], ['birthday', 'Birthday'], ['dob', 'Date of birth'], ['anniversary', 'Anniversary'],
                ['kids', 'Kids'], ['linked', 'Linked'],
                ...tableCustomFields.map(cf => [`custom:${cf.id}`, cf.label]),
              ].map(([key, label]) => (
                <th key={key} className={styles.thFilter}>
                  <input
                    className={`${styles.colFilterInput} ${(colFilters[key] || '').trim() ? styles.colFilterOn : ''}`}
                    value={colFilters[key] || ''}
                    onChange={e => setColFilter(key, e.target.value)}
                    placeholder="Filter…"
                    aria-label={`Filter by ${label}`}
                  />
                </th>
              ))}
              <th className={styles.thFilter}>
                {columnFiltersOn && (
                  <button type="button" className={styles.colFilterClear} onClick={() => setColFilters({})} title="Clear the column filters" aria-label="Clear column filters">×</button>
                )}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 && (
              <tr>
                <td className={styles.td} colSpan={13 + tableCustomFields.length} style={{ textAlign: 'center', color: 'var(--color-text-muted)', padding: '1rem' }}>
                  No contacts match the column filters.
                </td>
              </tr>
            )}
            {rows.map(f => {
              // Their partner from the whole list, not just what's showing —
              // filtering the partner out shouldn't blank the Linked cell.
              const linked = linkedOf(f);
              const tags = (f.tag || '').split(';').map(t => t.trim()).filter(Boolean);
              const selected = selectedIds.has(f.id);
              const age = ageFromDob(f.dob);
              return (
                <tr
                  key={f.id}
                  className={`${styles.tr} ${selected ? styles.trSelected : ''}`}
                  onClick={() => openEdit(f)}
                >
                  <td className={styles.tdCheckbox} onClick={e => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      checked={selected}
                      onChange={() => toggleSelect(f.id)}
                      style={{ accentColor: 'var(--color-accent)' }}
                    />
                  </td>
                  <td className={`${styles.td} ${styles.tdName}`}>
                    {f.name || <span className={styles.tdMuted}>—</span>}
                    {dupByFriend.has(f.id) && (
                      <button
                        type="button"
                        className={styles.dupBadge}
                        title={`Possible duplicate: ${dupByFriend.get(f.id).friends.map(x => x.name || '(no name)').join(', ')}. Click to review merging them.`}
                        onClick={e => { e.stopPropagation(); setMerging(dupByFriend.get(f.id).friends); }}
                      >⚠️ Duplicate? Merge</button>
                    )}
                    {f.soundsLike && <div className={styles.soundsLike} title="Sounds like">“{f.soundsLike}”</div>}
                    {/* The Phone column is off the side of a phone's screen. */}
                    <div className={styles.phoneUnderName}>
                      {f.phone || (
                        <button type="button" className={styles.addPhone} aria-label={`Add a phone number for ${f.name || 'this contact'}`} onClick={e => { e.stopPropagation(); openEdit(f, 'phone'); }}>+ Add phone</button>
                      )}
                    </div>
                  </td>
                  <td className={styles.td}>{f.email || <span className={styles.tdMuted}>—</span>}</td>
                  <td className={styles.td}>{f.phone || <span className={styles.tdMuted}>—</span>}</td>
                  <td className={styles.td}>
                    {f.group ? <span className={styles.cardGroup}>{f.group}</span> : <span className={styles.tdMuted}>—</span>}
                  </td>
                  <td className={styles.td}>{f.guest || <span className={styles.tdMuted}>—</span>}</td>
                  <td className={styles.td}>
                    {tags.length === 0
                      ? <span className={styles.tdMuted}>—</span>
                      : tags.map((t, i) => <span key={i} className={styles.tagChip}>{t}</span>)}
                  </td>
                  <td className={styles.td}>{fmtBirthday(effectiveBirthday(f)) || <span className={styles.tdMuted}>—</span>}</td>
                  <td className={styles.td}>
                    {fmtDob(f.dob)
                      ? <>{fmtDob(f.dob)}{age != null && <span className={styles.tdMuted}> · {age}</span>}</>
                      : <span className={styles.tdMuted}>—</span>}
                  </td>
                  <td className={styles.td}>{formatAnnualDate(f.anniversary) || <span className={styles.tdMuted}>—</span>}</td>
                  <td className={styles.td}>
                    {Array.isArray(f.kids) && f.kids.length > 0
                      ? f.kids.map((k, i) => <div key={i} className={styles.kidLine}>{kidLabel(k)}</div>)
                      : <span className={styles.tdMuted}>—</span>}
                  </td>
                  <td className={styles.td}>
                    {linked ? <span className={styles.linkedChip}>↔ {linked.name}</span> : <span className={styles.tdMuted}>—</span>}
                  </td>
                  {tableCustomFields.map(cf => {
                    const shown = formatCustomValue(cf, f.custom?.[cf.id]);
                    return (
                      <td key={cf.id} className={styles.td}>
                        {shown
                          ? (cf.type === 'select'
                              ? <span className={styles.tagChip}>{shown}</span>
                              : shown)
                          : <span className={styles.tdMuted}>—</span>}
                      </td>
                    );
                  })}
                  <td className={styles.tdAction} onClick={e => e.stopPropagation()}>
                    <button
                      className={styles.rowDelete}
                      onClick={() => removeFriend(f.id)}
                      title="Remove"
                      aria-label="Remove"
                    >&times;</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    );
  }

  // The Edit Contact pop-up (and the family tree it opens), shared by the page
  // and the embedded mode below.
  const editModals = (
    <>
        {editFriend && showFamilyTree && (
          <FamilyTreeModal
            uid={user.uid}
            friendId={editFriend.id}
            name={editFields.name}
            partnerName={partnerNameFor(editFields)}
            tree={editFields.familyTree}
            kids={kidsForSaving(editFields.kids)}
            onChange={saveFamilyTree}
            onClose={() => setShowFamilyTree(false)}
          />
        )}

        {/* Edit contact modal */}
        {editFriend && (
          <div className={styles.overlay} onClick={closeEdit}>
            <div className={`${styles.modal} ${styles.modalWide}`} onClick={e => e.stopPropagation()}>
              {/* Stays put while the form scrolls: on a phone the pop-up fills
                  the screen, so there's no backdrop to tap to get out. */}
              <div className={styles.modalHead}>
                <h2 className={styles.modalTitle}>Edit Contact</h2>
                <MergeWithPicker friends={friends} editFriendId={editFriend.id} onPick={mergeFromEdit} />
                <button type="button" className={styles.modalClose} onClick={closeEdit} aria-label="Close" title="Close">×</button>
              </div>
              <form onSubmit={e => { e.preventDefault(); closeEdit(); }} className={styles.form}>
                <div className={styles.editColumns}>
                {/* Left: how to reach them. Right: who they are. */}
                <div className={styles.editColumn}>
                <div className={styles.nameRow}>
                  <label className={styles.label}>First name *<input className={styles.input} value={editFields.firstName || ''} onChange={e => editSetNamePart('firstName', e.target.value)} autoComplete="off" autoFocus={editFocus !== 'phone'} data-testid="friend-first-name" /></label>
                  <label className={styles.label}>Middle name<input className={styles.input} value={editFields.middleName || ''} onChange={e => editSetNamePart('middleName', e.target.value)} autoComplete="off" data-testid="friend-middle-name" /></label>
                  <label className={styles.label}>Last name<input className={styles.input} value={editFields.lastName || ''} onChange={e => editSetNamePart('lastName', e.target.value)} autoComplete="off" data-testid="friend-last-name" /></label>
                </div>
                {/* A div, not a label: there are two controls in here. */}
                <div className={styles.label}>Phone<PhoneField key={editFriend.id} value={editFields.phone} onChange={v => editSet('phone', v)} autoFocus={editFocus === 'phone'} /></div>
                <label className={styles.label}>Sounds like<input className={styles.input} value={editFields.soundsLike || ''} onChange={e => editSet('soundsLike', e.target.value)} placeholder="How to say it — e.g. AH-nya" /></label>
                <label className={styles.label}>Company<input className={styles.input} value={editFields.company || ''} onChange={e => editSet('company', e.target.value)} autoComplete="off" placeholder="Where they work" data-testid="friend-company" /></label>
                <div className={styles.label}>LinkedIn
                  <div className={styles.linkedinRow}>
                    <input className={styles.input} value={editFields.linkedin || ''} onChange={e => editSet('linkedin', e.target.value)} autoComplete="off" placeholder="Profile URL or username" aria-label="LinkedIn" data-testid="friend-linkedin" />
                    {(() => {
                      // Their profile once one is saved; until then, a people
                      // search on their name and company to find it.
                      const profile = linkedinUrl(editFields.linkedin);
                      const href = profile || (!(editFields.linkedin || '').trim() && linkedinSearchUrl(joinName(editFields), editFields.company));
                      if (!href) return null;
                      return <a className={styles.linkedinOpen} href={href} target="_blank" rel="noopener noreferrer" data-testid="friend-linkedin-open">{profile ? 'Open ↗' : 'Find ↗'}</a>;
                    })()}
                  </div>
                </div>
                <label className={styles.label}>Email<input className={styles.input} type="email" value={editFields.email} onChange={e => editSet('email', e.target.value)} /></label>
                <label className={styles.label}>Work Email<input className={styles.input} type="email" value={editFields.workEmail} onChange={e => editSet('workEmail', e.target.value)} /></label>
                <label className={styles.label}>Addresses<AddressListEditor value={editFields.addresses || [{ label: '', value: '' }]} onChange={v => editSet('addresses', v)} /></label>
                <div className={styles.label}>Groups
                  <GroupPicker value={editFields.group} onChange={v => editSet('group', v)} options={friends.map(f => f.group)} onDeleteGroup={deleteGroupEverywhere} />
                </div>
                <label className={styles.label}>Guest<input className={styles.input} value={editFields.guest} onChange={e => editSet('guest', e.target.value)} /></label>
                <label className={styles.label}>Instagram<input className={styles.input} value={editFields.instagram} onChange={e => editSet('instagram', e.target.value)} placeholder="@username or URL" /></label>
                <label className={styles.label}>Birthday<input className={styles.input} value={editFields.birthday || ''} onChange={e => editSet('birthday', e.target.value)} onBlur={e => editSet('birthday', fmtBirthday(e.target.value) || e.target.value)} placeholder="M/D — e.g. 7/30" /></label>
                <label className={styles.label} style={{ flexDirection: 'row', alignItems: 'center', gap: '0.4rem', fontWeight: 500, cursor: 'pointer' }} title="The weekly digest email lists their birthday starting 3 weeks ahead, with your gift ideas for them">
                  <input type="checkbox" checked={!!editFields.birthdayEmail} onChange={e => editSet('birthdayEmail', e.target.checked)} style={{ accentColor: 'var(--color-accent)' }} />
                  Email me before their birthday
                </label>
                <label className={styles.label}>Date of Birth<DateField className={styles.input} value={editFields.dob || ''} onChange={e => editSet('dob', e.target.value)} /></label>
                <label className={styles.label}><span>Anniversary<YearsNote value={editFields.anniversary} /></span><input className={styles.input} value={editFields.anniversary || ''} onChange={e => editSet('anniversary', e.target.value)} onBlur={e => editSet('anniversary', formatAnnualDate(e.target.value) || e.target.value)} placeholder="M/D/YYYY — e.g. 6/2/2015" /></label>
                <div className={styles.label}>Kids<KidsEditor value={editFields.kids} onChange={v => editSet('kids', v)} /></div>
                <ParentBoxes isMom={editFields.isMom} isDad={editFields.isDad} onChange={editSet} />
                <div className={styles.label}>
                  <span title="On each of these holidays, this person shows up on Reach Out and you get a notification to reach out">Holiday reach-out</span>
                  <HolidayTagsPicker value={editFields.holidayTags} onChange={v => editSet('holidayTags', v)} inputClassName={styles.input} />
                </div>
                <button type="button" className={styles.familyTreeBtn} onClick={() => setShowFamilyTree(true)}>
                  👪 Family tree
                  {(editFields.familyTree?.people?.length || 0) > 0 && <span className={styles.familyTreeCount}>{editFields.familyTree.people.length} more</span>}
                </button>
                <label className={styles.label}>Tags<TagPicker value={editFields.tag || ''} onChange={v => editSet('tag', v)} options={allTags} /></label>
                <ComesWithPicker
                  friends={friends}
                  editFriendId={editFriend?.id}
                  value={editFields.linkedTo || ''}
                  onChange={val => editSet('linkedTo', val)}
                />
                <CustomFieldInputs
                  fields={customFields}
                  values={editFields.custom}
                  onChange={editSetCustom}
                />
                </div>
                <div className={styles.editColumn}>
                {embed?.extra}
                <FriendProfileEditor
                  value={editFields.profile}
                  onChange={v => editSet('profile', v)}
                />
                <label className={styles.label}>
                  📝 Notes
                  <textarea
                    className={styles.input}
                    value={editFields.notes || ''}
                    onChange={e => editSet('notes', e.target.value)}
                    placeholder="Anything you want to remember about this contact…"
                    rows={4}
                    style={{ resize: 'vertical', minHeight: '4.5rem', fontFamily: 'inherit', lineHeight: 1.4 }}
                  />
                </label>
                <div className={styles.label}>
                  🎁 Gift ideas
                  {(editFields.giftIdeas || []).length > 0 && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.3rem', margin: '0.35rem 0' }}>
                      {(editFields.giftIdeas || []).map((g, i) => (
                        <div key={i} style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.35rem 0.5rem', background: 'var(--color-surface-alt)', borderRadius: 'var(--radius-md)' }}>
                          <span style={{ flex: 1, fontSize: '0.85rem', fontWeight: 400, color: 'var(--color-text)', wordBreak: 'break-word' }}>{g}</span>
                          <button type="button" onClick={() => removeGiftIdea(i)} title="Remove" aria-label="Remove gift idea" style={{ background: 'none', border: 'none', color: 'var(--color-text-muted)', cursor: 'pointer', fontSize: '1rem', lineHeight: 1, padding: '0 0.2rem' }}>×</button>
                        </div>
                      ))}
                    </div>
                  )}
                  <div style={{ display: 'flex', gap: '0.4rem' }}>
                    <input
                      className={styles.input}
                      value={giftDraft}
                      onChange={e => setGiftDraft(e.target.value)}
                      onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); addGiftIdea(); } }}
                      placeholder="Add a gift idea"
                      style={{ flex: 1 }}
                    />
                    <button type="button" onClick={addGiftIdea} disabled={!giftDraft.trim()} style={{ flexShrink: 0, padding: '0 0.85rem', border: '1px solid var(--color-accent)', borderRadius: 'var(--radius-md)', background: 'var(--color-accent-light)', color: 'var(--color-accent)', fontSize: '0.85rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>Add</button>
                  </div>
                </div>
                </div>
                </div>
                <div className={styles.formActions}>
                  <button className={styles.saveBtn} type="submit">Close</button>
                  <span role="status" aria-live="polite" data-testid="autosave-status" style={{ fontSize: '0.8rem', color: saveStatus === 'error' || !(editFields.name || '').trim() ? 'var(--color-danger)' : 'var(--color-text-muted)' }}>
                    {!(editFields.name || '').trim() ? 'Add a name to save changes'
                      : saveStatus === 'saving' ? 'Saving…'
                      : saveStatus === 'saved' ? '✓ Saved'
                      : saveStatus === 'error' ? 'Couldn’t save — check your connection'
                      : 'Changes save automatically'}
                  </span>
                  <button type="button" onClick={deleteFromEdit} style={{ marginLeft: 'auto', background: 'none', border: 'none', color: 'var(--color-danger)', fontSize: '0.82rem', cursor: 'pointer', fontFamily: 'inherit' }}>Delete</button>
                </div>

              </form>

              {/* Add to Event section */}
              <div style={{ marginTop: '1rem', paddingTop: '1rem', borderTop: '1px solid var(--color-border-light)' }}>
                {!showSingleAddToEvent ? (
                  <button onClick={() => { setShowSingleAddToEvent(true); loadEvents(); }} style={{ width: '100%', padding: '0.55rem', border: '1px solid var(--color-accent)', borderRadius: 'var(--radius-md)', background: 'var(--color-accent-light)', color: 'var(--color-accent)', fontSize: '0.85rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}>
                    + Add to Event
                  </button>
                ) : (
                  <div>
                    <div style={{ fontSize: '0.75rem', fontWeight: 600, textTransform: 'uppercase', color: 'var(--color-text-muted)', marginBottom: '0.4rem' }}>Select an event</div>
                    {events.length === 0 ? (
                      <p style={{ fontSize: '0.82rem', color: 'var(--color-text-muted)', textAlign: 'center', padding: '0.5rem 0' }}>No events found</p>
                    ) : (
                      <div style={{ maxHeight: '180px', overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: '0.3rem' }}>
                        {events.map(evt => {
                          const d = evt.date?.toDate ? evt.date.toDate() : evt.date ? new Date(evt.date) : null;
                          return (
                            <button key={evt.id} onClick={() => addSingleContactToEvent(evt.id)} disabled={addingToTrip}
                              style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.45rem 0.6rem', border: '1px solid var(--color-border)', borderRadius: '6px', background: 'var(--color-surface)', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left', width: '100%' }}
                              onMouseEnter={e => e.currentTarget.style.borderColor = 'var(--color-accent)'}
                              onMouseLeave={e => e.currentTarget.style.borderColor = ''}
                            >
                              <div style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--color-text)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{evt.title}</div>
                              {d && <span style={{ fontSize: '0.68rem', color: 'var(--color-text-muted)', flexShrink: 0 }}>{d.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}</span>}
                            </button>
                          );
                        })}
                      </div>
                    )}
                    <button onClick={() => setShowSingleAddToEvent(false)} style={{ marginTop: '0.4rem', background: 'none', border: 'none', color: 'var(--color-text-muted)', fontSize: '0.75rem', cursor: 'pointer', fontFamily: 'inherit' }}>Cancel</button>
                  </div>
                )}
              </div>
            </div>
          </div>
        )}
    </>
  );
  // The suggestion on the merge screen, if that's what is being merged rather
  // than contacts picked by hand.
  const mergingGroup = merging && dupWarnings.find(g => dupGroupKey(g) === dupGroupKey({ friends: merging }));
  function ignoreMerging() {
    markNotDuplicates(mergingGroup, true);
    cancelMerge();
    setResult({ type: 'success', message: 'Ignored. To bring it back, open Find Duplicates.' });
    setTimeout(() => setResult(null), 4000);
  }
  const mergeModal = merging && (
    <MergeModal
      contacts={merging}
      friendsById={new Map(friends.map(f => [f.id, f]))}
      onCancel={cancelMerge}
      onConfirm={mergeContacts}
      onIgnore={mergingGroup ? ignoreMerging : undefined}
    />
  );

  if (embed) return <>{editModals}{mergeModal}</>;
  return (
    <div className={styles.page}>
      <div className={styles.header}>
        <div>
          <h1 className={styles.title}>Friends & Contacts</h1>
          <p className={styles.desc}>{friends.length} contact{friends.length !== 1 ? 's' : ''}{groups.length > 0 && ` in ${groups.length} group${groups.length !== 1 ? 's' : ''}`}</p>
        </div>
        <div className={styles.actions}>
          <button className={styles.addBtn} onClick={() => setShowAdd(true)}>+ Add Contact</button>
          <input ref={fileRef} type="file" accept=".xlsx,.xls,.csv" style={{ display: 'none' }} onChange={handleFileSelect} />
          {/* text/vcard covers Android; iOS Files reports .vcf as text/x-vcard
              or nothing at all, so the extension has to be listed too. */}
          <input ref={vcfRef} type="file" accept=".vcf,text/vcard,text/x-vcard" style={{ display: 'none' }} onChange={handleVcfSelect} />
          <button
            className={styles.addBtn}
            onClick={() => (phoneSource === SOURCE.FILE ? vcfRef.current?.click() : handlePhoneImport())}
            title={phoneSource === SOURCE.FILE
              ? 'Export a vCard from your Contacts app, then pick it here'
              : 'Pick people straight out of your phone’s contacts'}
          >📱 {sourceLabel(phoneSource)}</button>
          <button className={styles.uploadBtn} onClick={() => fileRef.current?.click()}>Upload Excel</button>
          <button
            className={styles.uploadBtn}
            onClick={() => { setPasteText(''); setShowPaste(true); }}
            title="Paste a range from Excel, Google Sheets, or any CSV/TSV — you'll map columns next"
          >📋 Paste Data</button>
          <button
            className={styles.templateBtn}
            onClick={() => setShowCustomFields(true)}
            title="Add your own fields — shirt size, how you met, anything you want to track"
          >⚙ Custom Fields{customFields.length > 0 && ` (${customFields.length})`}</button>
          <button
            className={styles.templateBtn}
            onClick={() => setShowDuplicates(true)}
            title="Find contacts that share an email, phone number or name, and merge them"
          >⧉ Find Duplicates</button>
          <button className={styles.templateBtn} onClick={downloadTemplate}>Download Template</button>
          <button className={styles.templateBtn} onClick={exportFriendsExcel} title="Download all visible contacts as a polished Excel file">⬇ Export Excel</button>
          <button
            className={styles.templateBtn}
            onClick={() => setShowBackups(true)}
            title="The daily backup files of everyone here: download one, or put back contacts that have gone missing"
          >🛟 Backups</button>
        </div>
      </div>

      {result && (
        <div className={`${styles.result} ${styles[`result_${result.type}`]}`} role="status">
          {result.message}
          {result.undo && (
            <>
              {' '}
              <button type="button" className={styles.resultUndo} onClick={() => undoTrash(result.undo)}>Undo</button>
            </>
          )}
        </div>
      )}
      {showBackups && <PeopleBackups user={user} onClose={() => setShowBackups(false)} />}

      {/* Sub-tabs */}
      <div style={{ display: 'flex', gap: '0.4rem', borderBottom: '1px solid var(--color-border)', marginBottom: '1rem' }}>
        {[
          { key: 'cards', label: 'Contacts' },
          { key: 'tiers', label: 'Tiers' },
          { key: 'roster', label: 'Event Roster' },
        ].map(t => {
          const active = viewTab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setViewTab(t.key)}
              style={{
                background: 'transparent',
                border: 'none',
                padding: '0.55rem 0.85rem',
                marginBottom: '-1px',
                fontSize: '0.88rem',
                fontWeight: 600,
                fontFamily: 'inherit',
                color: active ? 'var(--color-accent)' : 'var(--color-text-secondary)',
                borderBottom: active ? '2px solid var(--color-accent)' : '2px solid transparent',
                cursor: 'pointer',
              }}
            >{t.label}</button>
          );
        })}
      </div>

      {viewTab === 'cards' && (<>
      <DuplicatesBanner groups={dupWarnings} onReview={() => setShowDuplicates(true)} />
      {/* Search */}
      <input
        className={styles.search}
        type="text"
        value={search}
        onChange={e => setSearch(e.target.value)}
        placeholder="Search by name..."
      />

      {/* Filter toggle + panel */}
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', marginBottom: '0.75rem', flexWrap: 'wrap' }}>
        <button
          onClick={() => setShowFilters(p => !p)}
          style={{ padding: '0.35rem 0.75rem', border: activeFilterCount > 0 ? '1px solid var(--color-accent)' : '1px solid var(--color-border)', borderRadius: 'var(--radius-full)', background: activeFilterCount > 0 ? 'var(--color-accent-light)' : 'var(--color-surface)', fontSize: '0.78rem', fontWeight: 500, cursor: 'pointer', fontFamily: 'inherit', color: activeFilterCount > 0 ? 'var(--color-accent)' : 'var(--color-text-secondary)' }}
        >
          Filters{activeFilterCount > 0 && ` (${activeFilterCount})`}
        </button>
        <button
          onClick={toggleGroupedView}
          aria-pressed={groupedView}
          title="Split contacts into a separate table for each group"
          style={{ padding: '0.35rem 0.75rem', border: groupedView ? '1px solid var(--color-accent)' : '1px solid var(--color-border)', borderRadius: 'var(--radius-full)', background: groupedView ? 'var(--color-accent-light)' : 'var(--color-surface)', fontSize: '0.78rem', fontWeight: 500, cursor: 'pointer', fontFamily: 'inherit', color: groupedView ? 'var(--color-accent)' : 'var(--color-text-secondary)' }}
        >
          {groupedView ? '✓ ' : ''}Split by group
        </button>
        {activeFilterCount > 0 && (
          <button onClick={() => setFilters(clearedFilters)} style={{ background: 'none', border: 'none', color: 'var(--color-text-muted)', fontSize: '0.75rem', cursor: 'pointer', fontFamily: 'inherit' }}>Clear all</button>
        )}
        {(activeFilterCount > 0 || search.trim()) && filtered.length > 0 && (
          <button
            onClick={() => { setSelectedIds(new Set(filtered.map(f => f.id))); setShowAddToTrip(true); loadEvents(); }}
            style={{ padding: '0.35rem 0.75rem', border: '1px solid var(--color-accent)', borderRadius: 'var(--radius-full)', background: 'var(--color-accent)', color: '#fff', fontSize: '0.78rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit' }}
            title="Add everyone matching the current filters to an event"
          >
            + Add {filtered.length} to Event
          </button>
        )}
        {/* Group chips */}
        {groups.length > 0 && groups.map(g => (
          <button key={g} className={filters.group.includes(g) ? styles.groupChipActive : styles.groupChip} onClick={() => setFilters(prev => ({ ...prev, group: prev.group.includes(g) ? prev.group.filter(x => x !== g) : [...prev.group, g] }))}>{g}</button>
        ))}
      </div>

      {showFilters && (() => {
        function MultiCheck({ label, options, selected, onToggle }) {
          return (
            <div>
              <div style={{ fontSize: '0.68rem', fontWeight: 600, textTransform: 'uppercase', color: 'var(--color-text-muted)', marginBottom: '0.3rem' }}>
                {label} {selected.length > 0 && <span style={{ color: 'var(--color-accent)' }}>({selected.length})</span>}
              </div>
              <div style={{ maxHeight: '130px', overflowY: 'auto', border: '1px solid var(--color-border)', borderRadius: '6px', padding: '0.25rem' }}>
                {options.map(opt => (
                  <label key={opt} style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', padding: '0.2rem 0.4rem', fontSize: '0.75rem', cursor: 'pointer', borderRadius: '4px' }}
                    onMouseEnter={e => e.currentTarget.style.background = 'var(--color-surface-alt)'}
                    onMouseLeave={e => e.currentTarget.style.background = 'none'}
                  >
                    <input type="checkbox" checked={selected.includes(opt)} onChange={() => onToggle(opt)} style={{ accentColor: 'var(--color-accent)' }} />
                    {opt}
                  </label>
                ))}
                {options.length === 0 && <div style={{ padding: '0.3rem', fontSize: '0.72rem', color: 'var(--color-text-muted)', textAlign: 'center' }}>None</div>}
              </div>
            </div>
          );
        }
        function toggleArr(key, val) {
          setFilters(prev => ({ ...prev, [key]: prev[key].includes(val) ? prev[key].filter(x => x !== val) : [...prev[key], val] }));
        }
        return (
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(170px, 1fr))', gap: '0.75rem', padding: '0.75rem', background: 'var(--color-surface)', border: '1px solid var(--color-border)', borderRadius: 'var(--radius-md)', marginBottom: '0.75rem' }}>
            <MultiCheck label="Group" options={groups} selected={filters.group} onToggle={v => toggleArr('group', v)} />
            <MultiCheck label="Tag" options={allTags} selected={filters.tag} onToggle={v => toggleArr('tag', v)} />
            <MultiCheck label="Guest" options={allGuests} selected={filters.guest} onToggle={v => toggleArr('guest', v)} />
            <div>
              <div style={{ fontSize: '0.68rem', fontWeight: 600, textTransform: 'uppercase', color: 'var(--color-text-muted)', marginBottom: '0.3rem' }}>Has Email</div>
              <select value={filters.hasEmail} onChange={e => setFilters(prev => ({ ...prev, hasEmail: e.target.value }))} style={{ width: '100%', padding: '0.35rem', border: '1px solid var(--color-border)', borderRadius: '4px', fontSize: '0.78rem', fontFamily: 'inherit' }}>
                <option value="">All</option><option value="yes">Yes</option><option value="no">No</option>
              </select>
            </div>
            <div>
              <div style={{ fontSize: '0.68rem', fontWeight: 600, textTransform: 'uppercase', color: 'var(--color-text-muted)', marginBottom: '0.3rem' }}>Has Phone</div>
              <select value={filters.hasPhone} onChange={e => setFilters(prev => ({ ...prev, hasPhone: e.target.value }))} style={{ width: '100%', padding: '0.35rem', border: '1px solid var(--color-border)', borderRadius: '4px', fontSize: '0.78rem', fontFamily: 'inherit' }}>
                <option value="">All</option><option value="yes">Yes</option><option value="no">No</option>
              </select>
            </div>
            <div>
              <div style={{ fontSize: '0.68rem', fontWeight: 600, textTransform: 'uppercase', color: 'var(--color-text-muted)', marginBottom: '0.3rem' }}>Has Instagram</div>
              <select value={filters.hasInstagram} onChange={e => setFilters(prev => ({ ...prev, hasInstagram: e.target.value }))} style={{ width: '100%', padding: '0.35rem', border: '1px solid var(--color-border)', borderRadius: '4px', fontSize: '0.78rem', fontFamily: 'inherit' }}>
                <option value="">All</option><option value="yes">Yes</option><option value="no">No</option>
              </select>
            </div>
            {customFields.map(cf => (
              <MultiCheck
                key={cf.id}
                label={cf.label}
                options={customFilterOptions(cf)}
                selected={filters.custom?.[cf.id] || []}
                onToggle={v => setFilters(prev => {
                  const cur = prev.custom?.[cf.id] || [];
                  const next = cur.includes(v) ? cur.filter(x => x !== v) : [...cur, v];
                  return { ...prev, custom: { ...prev.custom, [cf.id]: next } };
                })}
              />
            ))}
          </div>
        );
      })()}

      {/* Bulk-action toolbar — visible whenever any contact is selected */}
      {selectedIds.size > 0 && (
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', padding: '0.6rem 0.75rem', background: 'var(--color-accent-light)', border: '1px solid var(--color-accent)', borderRadius: 'var(--radius-md)', marginBottom: '0.75rem', flexWrap: 'wrap' }}>
          <span style={{ fontSize: '0.82rem', fontWeight: 600, color: 'var(--color-accent)' }}>{selectedIds.size} selected</span>
          <button onClick={selectAll} style={{ background: 'none', border: 'none', color: 'var(--color-accent)', fontSize: '0.78rem', fontWeight: 500, cursor: 'pointer', fontFamily: 'inherit' }}>Select All ({filtered.length})</button>
          <button onClick={selectNone} style={{ background: 'none', border: 'none', color: 'var(--color-text-muted)', fontSize: '0.78rem', cursor: 'pointer', fontFamily: 'inherit' }}>Clear</button>
          <div style={{ marginLeft: 'auto', display: 'flex', gap: '0.4rem' }}>
            <button onClick={() => { setShowAddToTrip(true); loadEvents(); }} disabled={selectedIds.size === 0} style={{ padding: '0.3rem 0.65rem', border: '1px solid var(--color-accent)', borderRadius: '6px', background: 'var(--color-accent)', fontSize: '0.75rem', fontWeight: 600, cursor: 'pointer', fontFamily: 'inherit', color: '#fff', opacity: selectedIds.size === 0 ? 0.4 : 1 }}>Add to Event</button>
            <button onClick={() => setShowBulkAction('group')} disabled={selectedIds.size === 0} style={{ padding: '0.3rem 0.65rem', border: '1px solid var(--color-border)', borderRadius: '6px', background: 'var(--color-surface)', fontSize: '0.75rem', fontWeight: 500, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--color-text-secondary)', opacity: selectedIds.size === 0 ? 0.4 : 1 }}>Set Group</button>
            <button onClick={() => setShowBulkAction('tag')} disabled={selectedIds.size === 0} style={{ padding: '0.3rem 0.65rem', border: '1px solid var(--color-border)', borderRadius: '6px', background: 'var(--color-surface)', fontSize: '0.75rem', fontWeight: 500, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--color-text-secondary)', opacity: selectedIds.size === 0 ? 0.4 : 1 }}>Add Tag</button>
            <button onClick={() => setMerging(friends.filter(f => selectedIds.has(f.id)))} disabled={selectedIds.size < 2} title={selectedIds.size < 2 ? 'Select two or more contacts to merge' : 'Merge the selected contacts into one'} style={{ padding: '0.3rem 0.65rem', border: '1px solid var(--color-border)', borderRadius: '6px', background: 'var(--color-surface)', fontSize: '0.75rem', fontWeight: 500, cursor: selectedIds.size < 2 ? 'default' : 'pointer', fontFamily: 'inherit', color: 'var(--color-text-secondary)', opacity: selectedIds.size < 2 ? 0.4 : 1 }}>Merge</button>
            <button onClick={bulkDelete} disabled={selectedIds.size === 0} style={{ padding: '0.3rem 0.65rem', border: '1px solid var(--color-danger)', borderRadius: '6px', background: 'var(--color-surface)', fontSize: '0.75rem', fontWeight: 500, cursor: 'pointer', fontFamily: 'inherit', color: 'var(--color-danger)', opacity: selectedIds.size === 0 ? 0.4 : 1 }}>Delete</button>
          </div>
        </div>
      )}

      {/* Bulk action modal */}
      {showBulkAction && (
        <div className={styles.overlay} onClick={() => setShowBulkAction(null)}>
          <div className={styles.modal} onClick={e => e.stopPropagation()} style={{ maxWidth: '360px' }}>
            <h2 className={styles.modalTitle}>{showBulkAction === 'group' ? 'Set Group' : 'Add Tag'} for {selectedIds.size} contacts</h2>
            <div className={styles.form}>
              <input
                className={styles.input}
                value={bulkValue}
                onChange={e => setBulkValue(e.target.value)}
                placeholder={showBulkAction === 'group' ? 'Group name...' : 'Tag name...'}
                autoFocus
                list={showBulkAction === 'group' ? 'bulk-group-opts' : 'bulk-tag-opts'}
                onKeyDown={e => { if (e.key === 'Enter' && bulkValue.trim()) bulkUpdateField(showBulkAction, bulkValue.trim()); }}
              />
              {showBulkAction === 'group' && groups.length > 0 && <datalist id="bulk-group-opts">{groups.map(g => <option key={g} value={g} />)}</datalist>}
              {showBulkAction === 'tag' && allTags.length > 0 && <datalist id="bulk-tag-opts">{allTags.map(t => <option key={t} value={t} />)}</datalist>}
              {(showBulkAction === 'group' ? groups : allTags).length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.3rem', marginTop: '0.5rem' }}>
                  {(showBulkAction === 'group' ? groups : allTags).map(v => (
                    <button key={v} onClick={() => bulkUpdateField(showBulkAction, v)} style={{ padding: '0.25rem 0.6rem', borderRadius: 'var(--radius-full)', border: '1px solid var(--color-border)', background: 'var(--color-surface)', fontSize: '0.75rem', cursor: 'pointer', fontFamily: 'inherit', color: 'var(--color-text-secondary)' }}>{v}</button>
                  ))}
                </div>
              )}
              <div className={styles.formActions} style={{ marginTop: '0.75rem' }}>
                <button className={styles.saveBtn} onClick={() => bulkUpdateField(showBulkAction, bulkValue.trim())} disabled={!bulkValue.trim()}>Apply</button>
                <button className={styles.cancelBtn} onClick={() => setShowBulkAction(null)}>Cancel</button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Add to Event/Trip modal */}
      {showAddToTrip && (
        <div className={styles.overlay} onClick={() => setShowAddToTrip(false)}>
          <div className={styles.modal} onClick={e => e.stopPropagation()} style={{ maxWidth: '440px' }}>
            <h2 className={styles.modalTitle}>Add {selectedIds.size} contact{selectedIds.size !== 1 ? 's' : ''} to an event</h2>
            <p style={{ fontSize: '0.85rem', color: 'var(--color-text-muted)', margin: '0 0 1rem' }}>Select an event to add the selected contacts as members.</p>
            {events.length === 0 ? (
              <div style={{ textAlign: 'center', padding: '1.5rem', color: 'var(--color-text-muted)' }}>
                <p style={{ fontSize: '0.88rem', margin: '0 0 0.75rem' }}>No events found. Create one first.</p>
                <a href="/" style={{ color: 'var(--color-accent)', fontWeight: 600, fontSize: '0.85rem' }}>Go to Dashboard</a>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem', maxHeight: '300px', overflowY: 'auto' }}>
                {events.map(evt => {
                  const d = evt.date?.toDate ? evt.date.toDate() : evt.date ? new Date(evt.date) : null;
                  const memberCount = evt.members ? Object.values(evt.members).filter(Boolean).length : 0;
                  return (
                    <button
                      key={evt.id}
                      onClick={() => addContactsToEvent(evt.id)}
                      disabled={addingToTrip}
                      style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', padding: '0.65rem 0.75rem', border: '1px solid var(--color-border)', borderRadius: '8px', background: 'var(--color-surface)', cursor: 'pointer', fontFamily: 'inherit', textAlign: 'left', width: '100%', transition: 'border-color 0.15s' }}
                      onMouseEnter={e => e.currentTarget.style.borderColor = 'var(--color-accent)'}
                      onMouseLeave={e => e.currentTarget.style.borderColor = ''}
                    >
                      <div style={{ width: '40px', height: '40px', borderRadius: '8px', background: 'var(--color-accent-light)', display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
                        {d && <>
                          <span style={{ fontSize: '0.55rem', fontWeight: 700, textTransform: 'uppercase', color: 'var(--color-accent)', lineHeight: 1 }}>{d.toLocaleDateString('en-US', { month: 'short' })}</span>
                          <span style={{ fontSize: '0.95rem', fontWeight: 700, color: 'var(--color-accent)', lineHeight: 1 }}>{d.getDate()}</span>
                        </>}
                      </div>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: '0.88rem', fontWeight: 600, color: 'var(--color-text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{evt.title}</div>
                        <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)' }}>
                          {d && d.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}
                          {evt.location && ` · ${evt.location}`}
                          {memberCount > 0 && ` · ${memberCount} member${memberCount !== 1 ? 's' : ''}`}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
            <div className={styles.formActions} style={{ marginTop: '1rem' }}>
              <button className={styles.cancelBtn} onClick={() => setShowAddToTrip(false)}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {/* Contact list */}
      {loading ? (
        <p className={styles.loading}>Loading contacts...</p>
      ) : beforeColumnFilters.length === 0 ? (
        <div className={styles.empty}>
          <div className={styles.emptyIcon}>👥</div>
          <h2 className={styles.emptyTitle}>No contacts yet</h2>
          <p className={styles.emptyDesc}>Add friends and family to easily invite them to events and trips.</p>
          <div style={{ display: 'flex', gap: '0.5rem', justifyContent: 'center', marginTop: '1rem' }}>
            <button className={styles.addBtn} onClick={() => setShowAdd(true)}>+ Add Contact</button>
            <button className={styles.uploadBtn} onClick={() => fileRef.current?.click()}>Upload Excel</button>
          </div>
        </div>
      ) : groupedView ? (
        // Bucketed before the column boxes, then narrowed table by table, so a
        // group whose rows all filter out keeps its table — and the box being
        // typed in — on screen.
        bucketByGroup(beforeColumnFilters, f => groupTokens(f.group)).map(b => {
          const rows = applyColumnFilters(b.items, colFilters, columnText, ['phone']);
          return (
            <section key={b.label} style={{ marginBottom: '1.25rem' }}>
              <h3 style={{ fontSize: '0.8rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--color-text-secondary)', margin: '0 0 0.4rem' }}>
                {b.label} <span style={{ fontWeight: 500, color: 'var(--color-text-muted)' }}>({columnFiltersOn ? `${rows.length} of ${b.items.length}` : b.items.length})</span>
              </h3>
              {renderContactsTable(rows)}
            </section>
          );
        })
      ) : renderContactsTable(filtered)}
      </>)}

      {viewTab === 'tiers' && (
        <TierBoard friends={friends} onSetTier={setFriendTier} />
      )}

      {viewTab === 'roster' && (
        <RosterTable
          friends={friends}
          events={events}
          rosterEventId={rosterEventId}
          setRosterEventId={setRosterEventId}
          rosterEvent={rosterEvent}
          rosterSearch={rosterSearch}
          setRosterSearch={setRosterSearch}
          setRosterRsvp={setRosterRsvp}
          removeFromRoster={removeFromRoster}
          sanitizeKey={sanitizeKey}
          onNewEvent={() => setShowNewEvent(true)}
        />
      )}

      {showNewEvent && (
        <div className={styles.overlay} onClick={() => setShowNewEvent(false)}>
          <div className={styles.modal} onClick={e => e.stopPropagation()} style={{ maxWidth: '420px' }}>
            <h2 className={styles.modalTitle}>New Event</h2>
            <form className={styles.form} onSubmit={createRosterEvent}>
              <label className={styles.label}>
                Title *
                <input
                  className={styles.input}
                  value={newEventTitle}
                  onChange={e => setNewEventTitle(e.target.value)}
                  placeholder="Spain trip, game night, birthday dinner…"
                  autoFocus
                  required
                />
              </label>
              <label className={styles.label}>
                Date <span style={{ textTransform: 'none', fontWeight: 400, color: 'var(--color-text-muted)' }}>(optional — leave blank for TBD)</span>
                <input
                  className={styles.input}
                  type="datetime-local"
                  value={newEventDate}
                  onChange={e => setNewEventDate(e.target.value)}
                />
              </label>
              <label className={styles.label}>
                Location
                <input
                  className={styles.input}
                  value={newEventLocation}
                  onChange={e => setNewEventLocation(e.target.value)}
                  placeholder="Address or venue (optional)"
                />
              </label>
              <div>
                <div className={styles.label} style={{ marginBottom: '0.35rem' }}>What needs planning?</div>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem 1rem' }}>
                  {[
                    { key: 'itinerary', label: 'Itinerary', icon: '🗓️' },
                    { key: 'travel', label: 'Travel', icon: '✈️' },
                    { key: 'lodging', label: 'Lodging', icon: '🏨' },
                  ].map(opt => (
                    <label key={opt.key} style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', cursor: 'pointer', fontSize: '0.88rem', fontWeight: 500, color: newEventPlanning[opt.key] ? 'var(--color-accent)' : 'var(--color-text-secondary)' }}>
                      <input
                        type="checkbox"
                        checked={newEventPlanning[opt.key]}
                        onChange={() => setNewEventPlanning(p => ({ ...p, [opt.key]: !p[opt.key] }))}
                        style={{ width: '18px', height: '18px', accentColor: 'var(--color-accent)' }}
                      />
                      <span aria-hidden="true">{opt.icon}</span>
                      {opt.label}
                    </label>
                  ))}
                </div>
              </div>
              <div className={styles.formActions}>
                <button className={styles.saveBtn} type="submit" disabled={!newEventTitle.trim() || creatingEvent}>
                  {creatingEvent ? 'Creating…' : 'Create & open roster'}
                </button>
                <button className={styles.cancelBtn} type="button" onClick={() => setShowNewEvent(false)}>Cancel</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showCustomFields && (
        <CustomFieldsModal
          fields={customFields}
          friends={friends}
          onSave={saveCustomFields}
          onClose={() => setShowCustomFields(false)}
        />
      )}

      {/* Add single contact modal */}
      {showAdd && (
        <div className={styles.overlay} onClick={() => setShowAdd(false)}>
          <div className={styles.modal} onClick={e => e.stopPropagation()}>
            <h2 className={styles.modalTitle}>Add Contact</h2>
            <form onSubmit={handleAddSingle} className={styles.form}>
              <label className={styles.label}>
                Name *
                <input className={styles.input} value={newName} onChange={e => setNewName(e.target.value)} required autoFocus placeholder="Full name" />
              </label>
              <label className={styles.label}>
                Sounds like
                <input className={styles.input} value={newSoundsLike} onChange={e => setNewSoundsLike(e.target.value)} placeholder="How to say it — e.g. AH-nya" />
              </label>
              <label className={styles.label}>
                Email
                <input className={styles.input} type="email" value={newEmail} onChange={e => setNewEmail(e.target.value)} placeholder="email@example.com" />
              </label>
              <div className={styles.label}>
                Phone
                <PhoneField value={newPhone} onChange={setNewPhone} />
              </div>
              {/* A div, not a label: a label would hand every click inside the
                  open dropdown to its button and snap it shut. */}
              <div className={styles.label}>
                Groups
                <GroupPicker value={newGroup} onChange={setNewGroup} options={friends.map(f => f.group)} onDeleteGroup={deleteGroupEverywhere} />
              </div>
              <label className={styles.label}>
                Work Email
                <input className={styles.input} type="email" value={newWorkEmail} onChange={e => setNewWorkEmail(e.target.value)} placeholder="work@company.com" />
              </label>
              <label className={styles.label}>
                Addresses
                <AddressListEditor value={newAddresses} onChange={setNewAddresses} />
              </label>
              <label className={styles.label}>
                Guest
                <input className={styles.input} value={newGuest} onChange={e => setNewGuest(e.target.value)} placeholder="Guest or +1 name" />
              </label>
              <label className={styles.label}>
                Instagram
                <input className={styles.input} value={newInstagram} onChange={e => setNewInstagram(e.target.value)} placeholder="@username or URL" />
              </label>
              <label className={styles.label}>
                Birthday
                <input
                  className={styles.input}
                  value={newBirthday}
                  onChange={e => setNewBirthday(e.target.value)}
                  onBlur={e => setNewBirthday(fmtBirthday(e.target.value) || e.target.value)}
                  placeholder="M/D — e.g. 7/30"
                />
              </label>
              <label className={styles.label}>
                Date of Birth
                <DateField className={styles.input} value={newDob} onChange={e => setNewDob(e.target.value)} />
              </label>
              <label className={styles.label}>
                <span>Anniversary<YearsNote value={newAnniversary} /></span>
                <input
                  className={styles.input}
                  value={newAnniversary}
                  onChange={e => setNewAnniversary(e.target.value)}
                  onBlur={e => setNewAnniversary(formatAnnualDate(e.target.value) || e.target.value)}
                  placeholder="M/D/YYYY — e.g. 6/2/2015"
                />
              </label>
              <div className={styles.label}>
                Kids
                <KidsEditor value={newKids} onChange={setNewKids} />
              </div>
              <ParentBoxes
                isMom={newParent.isMom}
                isDad={newParent.isDad}
                onChange={(k, v) => setNewParent(p => ({ ...p, [k]: v }))}
              />
              <label className={styles.label}>
                Tags
                <TagPicker value={newTag} onChange={setNewTag} options={allTags} />
              </label>
              <CustomFieldInputs
                fields={customFields}
                values={newCustom}
                onChange={(id, v) => setNewCustom(prev => ({ ...prev, [id]: v }))}
              />
              <div className={styles.formActions}>
                <button className={styles.saveBtn} type="submit">Add Contact</button>
                <button className={styles.cancelBtn} type="button" onClick={() => setShowAdd(false)}>Cancel</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showDuplicates && !merging && (
        <DuplicatesModal
          groups={dupGroups}
          dismissed={dupDismissed || new Set()}
          onDismiss={g => markNotDuplicates(g, true)}
          onRestore={g => markNotDuplicates(g, false)}
          onReview={group => setMerging(group)}
          onClose={() => setShowDuplicates(false)}
        />
      )}
      {mergeModal}

      {editModals}

      {/* Paste contact data — first stage; column mapping happens in the bulk-upload modal once parsed. */}
      {showPaste && (
        <div
          style={{ position: 'fixed', inset: 0, background: 'rgba(15,23,42,0.55)', zIndex: 1000, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '1rem' }}
          onClick={e => { if (e.target === e.currentTarget) { setShowPaste(false); setPasteText(''); } }}
        >
          <div style={{ background: 'var(--color-surface)', borderRadius: '12px', maxWidth: '720px', width: '100%', maxHeight: '90vh', overflow: 'auto', padding: '1.25rem 1.5rem', boxShadow: '0 20px 50px rgba(0,0,0,0.25)' }}>
            <h2 style={{ margin: '0 0 0.25rem', fontSize: '1.1rem' }}>Paste contact data</h2>
            <p style={{ margin: '0 0 1rem', fontSize: '0.85rem', color: 'var(--color-text-muted)' }}>
              Copy a range from Excel, Google Sheets, Numbers, or any spreadsheet — include the header row. Tab-separated and comma-separated both work.
            </p>
            <textarea
              value={pasteText}
              onChange={e => setPasteText(e.target.value)}
              placeholder={'Name\tEmail\tPhone\tGroup\nJohn Smith\tjohn@email.com\t555-1234\tCollege Friends\nJane Doe\tjane@email.com\t555-5678\tFamily'}
              style={{ width: '100%', minHeight: '220px', padding: '0.6rem 0.75rem', border: '1px solid var(--color-border)', borderRadius: '8px', fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: '0.82rem', resize: 'vertical', background: 'var(--color-surface-alt)' }}
              autoFocus
            />
            <div style={{ marginTop: '0.5rem', fontSize: '0.78rem', color: 'var(--color-text-muted)' }}>
              {pasteText.trim() ? (() => {
                const { headers, rows } = parsePastedTable(pasteText);
                if (headers.length === 0) return 'No data detected.';
                return `Detected ${headers.length} column${headers.length === 1 ? '' : 's'} and ${rows.length} row${rows.length === 1 ? '' : 's'}. Click Continue to map columns.`;
              })() : 'Paste a header row followed by your contacts.'}
            </div>
            <div style={{ marginTop: '1rem', display: 'flex', justifyContent: 'flex-end', gap: '0.5rem' }}>
              <button className={styles.templateBtn} onClick={() => { setShowPaste(false); setPasteText(''); }}>Cancel</button>
              <button
                className={styles.addBtn}
                onClick={handlePasteContinue}
                disabled={!pasteText.trim()}
              >Continue → Map columns</button>
            </div>
          </div>
        </div>
      )}

      {/* Bulk upload — column mapping + preview modal */}
      {showBulk && (() => {
        const FIELD_OPTIONS = [
          { key: '', label: '— Skip —' },
          { key: 'name', label: 'Name' },
          { key: 'firstName', label: 'First Name' },
          { key: 'lastName', label: 'Last Name' },
          { key: 'email', label: 'Email' },
          { key: 'workEmail', label: 'Work Email' },
          { key: 'phone', label: 'Phone' },
          { key: 'address', label: 'Address' },
          { key: 'group', label: 'Group' },
          { key: 'guest', label: 'Guest' },
          { key: 'tag', label: 'Tag' },
          { key: 'instagram', label: 'Instagram' },
          { key: 'birthday', label: 'Birthday' },
          { key: 'dob', label: 'Date of Birth' },
          { key: 'anniversary', label: 'Anniversary' },
          ...customFields.map(f => ({ key: `custom:${f.id}`, label: f.label })),
        ];
        const preview = applyMapping();
        const unmapped = bulkHeaders.filter(h => !bulkMapping[h]);
        const hasNameOrEmail = Object.values(bulkMapping).includes('name') || Object.values(bulkMapping).includes('firstName') || Object.values(bulkMapping).includes('email');
        return (
          <div className={styles.overlay} onClick={() => { setShowBulk(false); setBulkRawRows([]); }}>
            <div className={styles.modal} onClick={e => e.stopPropagation()} style={{ maxWidth: '720px' }}>
              <h2 className={styles.modalTitle}>Import Contacts</h2>

              {/* Column mapping */}
              <div style={{ marginBottom: '1.25rem' }}>
                <h3 style={{ fontSize: '0.78rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--color-text-muted)', margin: '0 0 0.5rem' }}>Column Mapping</h3>
                <p style={{ fontSize: '0.78rem', color: 'var(--color-text-muted)', margin: '0 0 0.75rem' }}>Match your file columns to the correct fields. Unmatched columns will be skipped.</p>
                <div style={{ display: 'grid', gridTemplateColumns: '1fr auto 1fr', gap: '0.4rem', alignItems: 'center' }}>
                  <div style={{ fontSize: '0.68rem', fontWeight: 600, textTransform: 'uppercase', color: 'var(--color-text-muted)', padding: '0 0.4rem' }}>Your Column</div>
                  <div></div>
                  <div style={{ fontSize: '0.68rem', fontWeight: 600, textTransform: 'uppercase', color: 'var(--color-text-muted)', padding: '0 0.4rem' }}>Maps To</div>
                  {bulkHeaders.map(header => (
                    <React.Fragment key={header}>
                      <div style={{ padding: '0.35rem 0.5rem', background: 'var(--color-surface-alt)', borderRadius: '4px', fontSize: '0.82rem', fontWeight: 500 }}>{header}</div>
                      <span style={{ color: 'var(--color-text-muted)', fontSize: '0.82rem' }}>→</span>
                      <select
                        value={bulkMapping[header] || ''}
                        onChange={e => setBulkMapping(prev => ({ ...prev, [header]: e.target.value }))}
                        style={{ padding: '0.35rem 0.5rem', border: `1px solid ${bulkMapping[header] ? 'var(--color-accent)' : 'var(--color-border)'}`, borderRadius: '6px', fontSize: '0.82rem', fontFamily: 'inherit', color: bulkMapping[header] ? 'var(--color-accent)' : 'var(--color-text-muted)', background: bulkMapping[header] ? 'var(--color-accent-light)' : 'var(--color-surface)', fontWeight: bulkMapping[header] ? 600 : 400 }}
                      >
                        {FIELD_OPTIONS.map(f => <option key={f.key} value={f.key}>{f.label}</option>)}
                      </select>
                    </React.Fragment>
                  ))}
                </div>
                {!hasNameOrEmail && (
                  <div style={{ marginTop: '0.5rem', padding: '0.4rem 0.75rem', background: 'var(--color-danger-light)', borderRadius: '6px', fontSize: '0.78rem', color: 'var(--color-danger)', fontWeight: 500 }}>
                    Map at least Name or Email to import contacts.
                  </div>
                )}
              </div>

              {/* Preview */}
              <div style={{ marginBottom: '1rem' }}>
                <h3 style={{ fontSize: '0.78rem', fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em', color: 'var(--color-text-muted)', margin: '0 0 0.5rem' }}>Preview ({preview.length} contacts)</h3>
                <div style={{ maxHeight: '200px', overflowY: 'auto', border: '1px solid var(--color-border)', borderRadius: '8px' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
                    <thead>
                      <tr style={{ background: 'var(--color-surface-alt)', position: 'sticky', top: 0 }}>
                        {['Name', 'Email', 'Phone', 'Group'].map(h => (
                          <th key={h} style={{ padding: '0.4rem', textAlign: 'left', fontWeight: 600, fontSize: '0.68rem', textTransform: 'uppercase', color: 'var(--color-text-muted)' }}>{h}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {preview.slice(0, 10).map((r, i) => (
                        <tr key={i} style={{ borderBottom: '1px solid var(--color-border-light)' }}>
                          <td style={{ padding: '0.35rem 0.4rem', fontWeight: 500 }}>{r.name || '—'}</td>
                          <td style={{ padding: '0.35rem 0.4rem', color: 'var(--color-text-secondary)' }}>{r.email || '—'}</td>
                          <td style={{ padding: '0.35rem 0.4rem', color: 'var(--color-text-secondary)' }}>{r.phone || '—'}</td>
                          <td style={{ padding: '0.35rem 0.4rem' }}>{r.group || '—'}</td>
                        </tr>
                      ))}
                      {preview.length > 10 && <tr><td colSpan={4} style={{ padding: '0.35rem 0.4rem', color: 'var(--color-text-muted)', fontStyle: 'italic', textAlign: 'center' }}>+{preview.length - 10} more...</td></tr>}
                    </tbody>
                  </table>
                </div>
                {preview.length === 0 && hasNameOrEmail && (
                  <div style={{ padding: '0.5rem', fontSize: '0.78rem', color: 'var(--color-warning)', textAlign: 'center' }}>No valid contacts found with current mapping.</div>
                )}
              </div>

              <div className={styles.formActions}>
                <button className={styles.saveBtn} onClick={handleBulkUpload} disabled={uploading || preview.length === 0}>
                  {uploading ? 'Importing...' : `Import ${preview.length} Contacts`}
                </button>
                <button className={styles.cancelBtn} onClick={() => { setShowBulk(false); setBulkRawRows([]); }}>Cancel</button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );
}
