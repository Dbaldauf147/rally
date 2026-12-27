import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { doc, onSnapshot, setDoc, updateDoc, arrayUnion, deleteField, FieldPath } from 'firebase/firestore';
import { db } from '../firebase';
import { API_BASE } from '../native';
import { useSecretSantaHistory } from '../hooks/useSecretSantaHistory';
import {
  giftPeople, extraGiftPeople, isAlwaysGiftPerson, giftRelation, findFriend, taggedFriend, giftLinkKey,
  giftFriendLinks, giftIdeasOf, myPick, linkify, giftRowKey, giftStatusFor, giftsBought, giftsWrapped, giftRowState, GIFT_ROW_COLORS, sortGiftRows, cleanArrives, cleanCard, cleanGiftEmail, GIFT_EMAIL_MAX_PHASES,
} from '../lib/gifts';
import { WEEKDAYS, MONTHS, giftEmailScheduleText } from '../lib/giftEmail';
import { FriendsPage } from './FriendsPage';

// The owner's own gift list on an event with a Secret Santa (lib/gifts.js),
// as a table: who they drew in each draw, plus the people they always buy for
// and anyone added for this event — each with a tick for "got it", a line for
// what they got, and (tap the name) the gift ideas saved on the Friends page.
// What's bought is kept per event and year on the user doc (`giftStatus`).
// Below it, the schedule for the gift email (api/gift-digest.js). It names the
// owner's Secret Santa pick, so the event page shows this tab to the owner alone.
export function GiftsTab({ event, eventId, user, friends, year }) {
  const { history, draws, loadError } = useSecretSantaHistory(user, eventId);
  const [saved, setSaved] = useState(undefined); // the extra people; undefined until read
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [links, setLinks] = useState({}); // name → Friends contact, tagged by hand
  const [status, setStatus] = useState({}); // rowKey → { got, wrapped, card, gift, arrivesFrom, arrivesTo }, this event and year
  const [emailCfg, setEmailCfg] = useState(null);
  const [drawPicks, setDrawPicks] = useState({}); // drawId → { loaded, pick } for each extra draw
  const firstName = (user?.displayName || '').trim().split(/\s+/)[0];

  useEffect(() => {
    if (!user?.uid) return undefined;
    return onSnapshot(doc(db, 'users', user.uid), (snap) => {
      const data = snap.exists() ? snap.data() : {};
      const list = data.giftPeople?.[eventId];
      setSaved(Array.isArray(list) ? list : null);
      setLinks(giftFriendLinks(data.giftFriendLinks));
      setStatus(giftStatusFor(data.giftStatus, eventId, year));
      setEmailCfg(cleanGiftEmail(data.giftEmail));
    }, () => setSaved(null));
  }, [user?.uid, eventId, year]);

  const people = giftPeople(saved ?? undefined);
  const me = { uid: user?.uid, email: user?.email };
  // A pick is stored as it was at the draw; show the guest as they are now.
  const current = (ref) => {
    const m = ref?.key ? event.members?.[ref.key] : null;
    return m && typeof m === 'object' ? { name: m.name || ref.name, email: m.email || ref.email } : ref;
  };

  async function savePeople(list) {
    setError('');
    try {
      await setDoc(doc(db, 'users', user.uid), { giftPeople: { [eventId]: extraGiftPeople(list) } }, { mergeFields: [new FieldPath('giftPeople', eventId)] });
    } catch (err) {
      setError(`Couldn't save: ${err.message || err}`);
    }
  }
  // Tag a name on this list to a Friends contact, or (no friendId) clear the
  // tag. One map for every event; only this name's entry is written.
  async function tagPerson(person, friendId) {
    const key = giftLinkKey(person);
    if (!key) return;
    await setDoc(doc(db, 'users', user.uid), { giftFriendLinks: { [key]: friendId || deleteField() } }, { mergeFields: [new FieldPath('giftFriendLinks', key)] });
  }
  // One row's tick and note. Only that row's entry is written.
  async function saveEntry(key, patch) {
    if (!key) return;
    const merged = { got: false, wrapped: false, card: '', gift: '', arrivesFrom: '', arrivesTo: '', ...status[key], ...patch };
    const next = { ...merged, ...cleanArrives(merged.arrivesFrom, merged.arrivesTo) };
    setStatus((s) => ({ ...s, [key]: next }));
    const y = String(year);
    await setDoc(
      doc(db, 'users', user.uid),
      { giftStatus: { [eventId]: { [y]: { [key]: { got: next.got === true, wrapped: next.wrapped === true, card: cleanCard(next.card), gift: String(next.gift || '').trim().slice(0, 300), arrivesFrom: next.arrivesFrom, arrivesTo: next.arrivesTo } } } } },
      { mergeFields: [new FieldPath('giftStatus', eventId, y, key)] },
    );
  }
  function addPerson() {
    const clean = name.trim().replace(/\s+/g, ' ');
    if (!clean) return;
    if (people.some((p) => p.toLowerCase() === clean.toLowerCase())) { setError(`${clean} is already on the list.`); return; }
    savePeople([...people, clean]);
    setName('');
    setAdding(false);
  }

  const mainPick = history ? myPick(history[year], me) : null;
  const rowProps = { friends, links, onTag: tagPerson, user, status, onSave: saveEntry };
  // Only rows with someone on them count: a draw with no pick for you can't
  // be ticked, so it mustn't keep the list from reaching "all done".
  const keys = [
    ...(mainPick ? [giftRowKey({ kind: 'pick', drawId: '' })] : []),
    ...draws.filter((d) => drawPicks[d.id]?.pick).map((d) => giftRowKey({ kind: 'pick', drawId: d.id })),
    ...people.map((p) => giftRowKey({ kind: 'person', name: p })),
  ];
  const got = giftsBought(status, keys);
  // Every row, then ordered by colour: untouched first, yellow, green last.
  const rows = sortGiftRows([
    ...(history === null && !loadError ? [] : [{
      key: 'main', testid: 'gift-pick-main', rowKey: giftRowKey({ kind: 'pick', drawId: '' }),
      label: `Secret Santa pick${draws.length ? ' — Secret Santa' : ''}`,
      person: mainPick ? current(mainPick) : null, empty: `No pick yet for ${year}`,
    }]),
    ...draws.filter((d) => drawPicks[d.id]?.loaded).map((d) => ({
      key: `draw-${d.id}`, testid: `gift-pick-${d.id}`, rowKey: giftRowKey({ kind: 'pick', drawId: d.id }),
      label: `Secret Santa pick — ${d.name}`,
      person: drawPicks[d.id].pick ? current(drawPicks[d.id].pick) : null, empty: `No pick yet for ${d.name}`,
    })),
    ...people.map((p) => ({
      key: `person-${p}`, testid: `gift-person-${p}`, rowKey: giftRowKey({ kind: 'person', name: p }),
      label: isAlwaysGiftPerson(p) ? (giftRelation(p) || 'Always buying for') : 'Also buying for',
      person: { name: p, email: '' },
      onRemove: isAlwaysGiftPerson(p) ? undefined : () => savePeople(people.filter((x) => x !== p)),
    })),
  ], (r) => (r.person ? status[r.rowKey] : null));
  const wrapped = giftsWrapped(status, keys);

  return (
    <div data-testid="gifts-tab" style={{ maxWidth: '900px' }}>
      <h3 style={{ margin: '0 0 0.25rem', fontSize: '1.05rem', fontWeight: 700, color: '#991B1B' }}>🎁 {firstName ? `${firstName}’s` : 'My'} Gifts</h3>
      <p style={hint}>
        Everyone you’re buying for in {year}. Tick someone off once you’ve got their gift and note what it was, add when it arrives (a day, or a range), then tick Wrapped once it’s wrapped — one tick turns the row yellow, both green. Under Card, say whether they need a card too. Tap a name for the gift ideas saved on the Friends page. Only you can see this page.
      </p>
      {loadError && <p style={{ ...hint, color: '#B91C1C' }}>Couldn’t load your Secret Santa picks: {loadError}</p>}

      <div data-testid="gift-progress" style={{ margin: '0 0 0.5rem', fontSize: '0.85rem', fontWeight: 600, color: got === keys.length && wrapped === keys.length ? '#15803D' : '#374151' }}>
        {got} of {keys.length} bought · {wrapped} wrapped{got === keys.length && wrapped === keys.length ? ' — all done! 🎉' : ''}
      </div>

      {/* Six columns don't fit a phone: there the table keeps its width and
          scrolls sideways rather than squeezing "What I got" to nothing. */}
      <div data-testid="gift-table-wrap" style={{ border: '1px solid #FECACA', borderRadius: 'var(--radius-md)', overflowX: 'auto', overflowY: 'hidden', background: '#fff' }}>
        <table data-testid="gift-table" style={{ width: '100%', minWidth: '720px', borderCollapse: 'collapse', tableLayout: 'fixed' }}>
          <colgroup>
            <col style={{ width: '3.4rem' }} />
            <col style={{ width: '4.4rem' }} />
            <col style={{ width: '5rem' }} />
            <col style={{ width: '30%' }} />
            <col />
            <col style={{ width: '9.5rem' }} />
          </colgroup>
          <thead>
            <tr>
              <th style={th}>Got it</th>
              <th style={th}>Wrapped</th>
              <th style={th}>Card?</th>
              <th style={th}>Who</th>
              <th style={th}>What I got</th>
              <th style={th}>Arrives by</th>
            </tr>
          </thead>
          {history === null && !loadError && (
            <tbody><tr><td colSpan={6} style={{ ...td, color: '#6B7280' }}>Loading…</td></tr></tbody>
          )}
          {draws.map((d) => (
            <DrawPick key={d.id} draw={d} eventId={eventId} year={year} me={me} user={user} onPick={(v) => setDrawPicks((m) => (m[d.id]?.loaded === v.loaded && JSON.stringify(m[d.id]?.pick) === JSON.stringify(v.pick) ? m : { ...m, [d.id]: v }))} />
          ))}
          {rows.map(({ key, ...r }) => <GiftRow {...rowProps} {...r} key={key} />)}
        </table>
      </div>

      <div data-testid="gift-add-person" style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.6rem' }}>
        {!adding ? (
          <button type="button" style={link} onClick={() => { setAdding(true); setError(''); }}>+ Add someone else you’re buying for</button>
        ) : (
          <>
            <input
              autoFocus
              list="gift-friend-names"
              placeholder="Name"
              aria-label="Person to add"
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') addPerson(); }}
              style={input}
            />
            <datalist id="gift-friend-names">
              {(friends || []).filter((f) => (f.name || '').trim()).map((f) => <option key={f.id} value={f.name.trim()} />)}
            </datalist>
            <button type="button" style={btn} onClick={addPerson}>Add</button>
            <button type="button" style={{ ...link, color: '#6B7280' }} onClick={() => { setAdding(false); setName(''); setError(''); }}>Cancel</button>
          </>
        )}
      </div>
      {error && <p style={{ margin: '0.4rem 0 0', fontSize: '0.8rem', color: '#B91C1C' }}>{error}</p>}

      {emailCfg && <GiftEmailSettings user={user} cfg={emailCfg} />}
    </div>
  );
}

// Who the owner drew in one of the event's extra draws ("Sibs Secret Santa").
// Renders nothing: it reports { loaded, pick } up so the row can be sorted
// with the rest.
function DrawPick({ draw, eventId, year, me, user, onPick }) {
  const { history, loadError } = useSecretSantaHistory(user, eventId, draw.id);
  const loaded = !(history === null && !loadError);
  const pick = history ? myPick(history[year], me) : null;
  const pickJson = JSON.stringify(pick);
  useEffect(() => { onPick({ loaded, pick }); }, [loaded, pickJson]); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
}

// One person: a table row with the tick, who they are and what you got them,
// and — opened by tapping the name — their gift ideas from Friends.
function GiftRow({ testid, rowKey, label, person, empty, friends, links, onTag, user, onRemove, status, onSave }) {
  const [open, setOpen] = useState(false);
  const [contactOpen, setContactOpen] = useState(false);
  const entry = status[rowKey] || { got: false, wrapped: false, card: '', gift: '', arrivesFrom: '', arrivesTo: '' };
  // What's being typed; null when not editing, so the box shows the saved
  // note (and follows it when it changes on another device).
  const [draft, setDraft] = useState(null);
  const [error, setError] = useState('');
  const friend = person ? findFriend(friends, person, links) : null;
  const ideas = giftIdeasOf(friend);
  const shownName = friend?.name || person?.name || person?.email || 'Someone';

  async function save(patch) {
    setError('');
    try {
      await onSave(rowKey, patch);
    } catch (err) {
      setError(`Couldn't save: ${err.message || err}`);
    }
  }
  const commitDraft = () => {
    if (draft !== null && draft.trim() !== entry.gift) save({ gift: draft });
    setDraft(null);
  };

  return (
    <tbody data-testid={testid}>
      <tr data-state={giftRowState(entry) || undefined} style={{ background: GIFT_ROW_COLORS[giftRowState(entry)] }}>
        <td style={{ ...td, textAlign: 'center' }}>
          <input
            type="checkbox"
            data-testid="gift-got"
            checked={entry.got}
            disabled={!person}
            onChange={(e) => save({ got: e.target.checked })}
            aria-label={person ? `Got a gift for ${shownName}` : 'No pick yet'}
            style={{ width: '1.15rem', height: '1.15rem', accentColor: '#15803D', cursor: person ? 'pointer' : 'default' }}
          />
        </td>
        <td style={{ ...td, textAlign: 'center' }}>
          <input
            type="checkbox"
            data-testid="gift-wrapped"
            checked={entry.wrapped === true}
            disabled={!person}
            onChange={(e) => save({ wrapped: e.target.checked })}
            aria-label={person ? `Wrapped the gift for ${shownName}` : 'No pick yet'}
            style={{ width: '1.15rem', height: '1.15rem', accentColor: '#15803D', cursor: person ? 'pointer' : 'default' }}
          />
        </td>
        <td style={{ ...td, textAlign: 'center' }}>
          {person && (
            <select
              data-testid="gift-card"
              value={entry.card || ''}
              onChange={(e) => save({ card: e.target.value })}
              aria-label={`Does ${shownName} need a card?`}
              style={{ ...input, width: '100%', boxSizing: 'border-box', padding: '0.35rem 0.2rem', color: entry.card ? undefined : '#9CA3AF' }}
            >
              <option value="">—</option>
              <option value="yes">Yes</option>
              <option value="no">No</option>
            </select>
          )}
        </td>
        <td style={td}>
          {person ? (
            <>
              {/* The name opens the contact's pop-up (as on Friends); with no
                  contact to open it unfolds the row, where it can be tagged. */}
              <button
                type="button"
                data-testid="gift-name"
                onClick={() => (friend ? setContactOpen(true) : setOpen((o) => !o))}
                title={friend ? `Open ${shownName}’s contact` : undefined}
                style={{ ...plainBtn, fontSize: '0.92rem', fontWeight: 700, color: entry.got ? '#6B7280' : '#1F2937', textDecoration: entry.got ? 'line-through' : 'none', overflowWrap: 'anywhere' }}
              >
                {shownName}
              </button>
              <span style={{ display: 'block', fontSize: '0.7rem', color: '#991B1B', fontWeight: 600, marginTop: '1px' }}>{label}</span>
              <button
                type="button"
                data-testid="gift-toggle"
                onClick={() => setOpen((o) => !o)}
                aria-expanded={open}
                style={{ ...plainBtn, display: 'block', fontSize: '0.72rem', color: friend ? '#6B7280' : '#B45309', marginTop: '1px' }}
              >
                {open ? '▾' : '▸'} {!friend ? 'Not on Friends' : ideas.length ? `${ideas.length} idea${ideas.length === 1 ? '' : 's'}` : 'No ideas yet'}
              </button>
              {contactOpen && friend && (
                <FriendsPage key={friend.id} embed={{ friendId: friend.id, onClose: () => setContactOpen(false) }} />
              )}
            </>
          ) : (
            <>
              <span style={{ fontSize: '0.85rem', color: '#9CA3AF' }}>{empty}</span>
              <span style={{ display: 'block', fontSize: '0.7rem', color: '#991B1B', fontWeight: 600, marginTop: '1px' }}>{label}</span>
            </>
          )}
        </td>
        <td style={td}>
          {person && (
            <input
              data-testid="gift-what"
              value={draft ?? entry.gift}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={commitDraft}
              onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }}
              placeholder="What did you get?"
              aria-label={`What you got ${shownName}`}
              maxLength={300}
              style={{ ...input, width: '100%', boxSizing: 'border-box' }}
            />
          )}
          {error && <div style={{ marginTop: '0.25rem', fontSize: '0.75rem', color: '#B91C1C' }}>{error}</div>}
        </td>
        <td style={td}>
          {person && (
            <>
              {/* A day, or a range: the second box shows once there's a
                  first date, and stays empty for a single day. */}
              <input
                type="date"
                data-testid="gift-arrives-from"
                value={entry.arrivesFrom || ''}
                onChange={(e) => save({ arrivesFrom: e.target.value })}
                aria-label={`When the gift for ${shownName} arrives`}
                style={{ ...input, ...dateInput }}
              />
              {entry.arrivesFrom && (
                <input
                  type="date"
                  data-testid="gift-arrives-to"
                  value={entry.arrivesTo || ''}
                  min={entry.arrivesFrom}
                  onChange={(e) => save({ arrivesTo: e.target.value })}
                  aria-label={`Latest it arrives for ${shownName} (optional)`}
                  title="Optional: the last day of a delivery window"
                  style={{ ...input, ...dateInput, marginTop: '0.25rem', color: entry.arrivesTo ? undefined : '#9CA3AF' }}
                />
              )}
            </>
          )}
        </td>
      </tr>
      {person && open && (
        <tr>
          <td colSpan={6} style={{ ...td, background: '#FFFBFB', paddingTop: '0.5rem' }}>
            <PersonDetails person={person} friend={friend} ideas={ideas} friends={friends} links={links} onTag={onTag} user={user} onRemove={onRemove} />
          </td>
        </tr>
      )}
    </tbody>
  );
}

// The opened part of a row: the gift ideas from Friends, a box to add one,
// and the tag to a Friends contact for a name the list can't place.
function PersonDetails({ person, friend, ideas, friends, links, onTag, user, onRemove }) {
  const navigate = useNavigate();
  const [draft, setDraft] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const tagged = !!taggedFriend(friends, person, links);
  const listedAs = person?.name || person?.email || '';
  const choices = (friends || [])
    .filter((f) => f && (f.name || '').trim())
    .sort((a, b) => a.name.trim().localeCompare(b.name.trim()));

  async function tag(friendId) {
    setError('');
    try {
      await onTag(person, friendId);
    } catch (err) {
      setError(`Couldn't save: ${err.message || err}`);
    }
  }

  async function addIdea() {
    const text = draft.trim();
    if (!text || !friend) return;
    setBusy(true);
    setError('');
    try {
      await updateDoc(doc(db, 'users', user.uid, 'friends', friend.id), { giftIdeas: arrayUnion(text) });
      setDraft('');
    } catch (err) {
      setError(`Couldn't save: ${err.message || err}`);
    }
    setBusy(false);
  }

  return (
    <div>
      <div style={{ display: 'flex', gap: '0.75rem', flexWrap: 'wrap', marginBottom: '0.35rem' }}>
        {friend && <button type="button" style={link} onClick={() => navigate('/friends')} title="Gift ideas are kept on this person’s Friends page">Open Friends</button>}
        {tagged && <button type="button" style={{ ...link, color: '#6B7280' }} onClick={() => tag('')} title={`Stop using this friend for ${listedAs}`}>Untag</button>}
        {onRemove && <button type="button" style={{ ...link, color: '#6B7280' }} onClick={onRemove} aria-label={`Remove ${person.name} from this list`}>Remove from list</button>}
      </div>
      {tagged && <div data-testid="gift-tagged" style={{ fontSize: '0.75rem', color: '#6B7280' }}>Tagged from “{listedAs}”</div>}
      {!friend ? (
        <>
          <div style={{ fontSize: '0.82rem', color: '#B45309' }}>
            Not found on your Friends page, so there are no gift ideas to show. Tag them to a friend below, or add them on the Friends page under this name.
          </div>
          {onTag && (
            <select
              data-testid="gift-tag-friend"
              aria-label={`Tag ${listedAs} to a friend`}
              value=""
              onChange={(e) => { if (e.target.value) tag(e.target.value); }}
              style={{ ...input, marginTop: '0.45rem', maxWidth: '100%' }}
            >
              <option value="">{choices.length ? 'Tag to a friend…' : 'No friends to tag yet'}</option>
              {choices.map((f) => <option key={f.id} value={f.id}>{f.name.trim()}</option>)}
            </select>
          )}
        </>
      ) : (
        <>
          {ideas.length === 0 ? (
            <div style={{ fontSize: '0.82rem', color: '#9CA3AF' }}>No gift ideas saved for them yet.</div>
          ) : (
            <ul data-testid="gift-ideas" style={{ margin: '0.1rem 0 0', paddingLeft: '1.1rem', fontSize: '0.86rem', color: '#374151', lineHeight: 1.5 }}>
              {ideas.map((idea, i) => (
                <li key={i} style={{ overflowWrap: 'anywhere' }}>
                  {linkify(idea).map((piece, j) => (piece.href
                    ? <a key={j} href={piece.href} target="_blank" rel="noopener noreferrer" style={{ color: '#B91C1C' }}>{piece.text}</a>
                    : <span key={j}>{piece.text}</span>))}
                </li>
              ))}
            </ul>
          )}
          <div style={{ display: 'flex', gap: '0.5rem', marginTop: '0.5rem' }}>
            <input
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') addIdea(); }}
              placeholder="Add a gift idea"
              aria-label={`Add a gift idea for ${friend.name}`}
              style={{ ...input, flex: 1 }}
            />
            <button type="button" style={{ ...btn, opacity: busy || !draft.trim() ? 0.5 : 1 }} disabled={busy || !draft.trim()} onClick={addIdea}>Add</button>
          </div>
        </>
      )}
      {error && <p style={{ margin: '0.35rem 0 0', fontSize: '0.78rem', color: '#B91C1C' }}>{error}</p>}
    </div>
  );
}

// The gift email's schedule (always shown, so it can be set before it's
// turned on): on/off, daily, weekly, twice a week or every other week (and
// which days), from a start date each year (or as soon as names are drawn),
// changing on later dates if phases are added (same dates every year), at
// 8 AM in the browser's timezone to the account's own address. The cron in
// api/gift-digest.js reads these off the user doc.
function GiftEmailSettings({ user, cfg }) {
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState(null);

  async function save(patch) {
    setMsg(null);
    let tz = '';
    try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch { /* keep the saved one */ }
    try {
      await setDoc(doc(db, 'users', user.uid), { giftEmail: { ...patch, ...(tz ? { timezone: tz } : {}) } }, { merge: true });
    } catch (err) {
      setMsg({ ok: false, text: `Couldn’t save: ${err.message || err}` });
    }
  }

  // The whole list is written each time (a merge replaces an array), tidied
  // and in date order, so two phases on one day collapse to the later edit.
  function savePhases(phases) {
    const latestFirst = [...phases].reverse();
    const unique = latestFirst.filter((p, i) => latestFirst.findIndex((q) => q.from === p.from) === i).reverse();
    return save({ phases: cleanGiftEmail({ phases: unique }).phases });
  }

  // A new phase starts a month after the last change (or the start date, or
  // December 1), twice a week on the days already chosen.
  function addPhase() {
    const last = cfg.phases[cfg.phases.length - 1]?.from || cfg.startDate;
    let from = '12-01';
    if (last) {
      const [m, d] = last.split('-').map(Number);
      if (m < 12) from = `${String(m + 1).padStart(2, '0')}-${String(Math.min(d, new Date(2024, m + 1, 0).getDate())).padStart(2, '0')}`;
      else from = d < 31 ? `12-${String(d + 1).padStart(2, '0')}` : '';
    }
    if (!from || cfg.phases.some((p) => p.from === from)) {
      setMsg({ ok: false, text: 'No later date left this year — change an existing one instead.' });
      return;
    }
    const prev = cfg.phases[cfg.phases.length - 1] || cfg;
    savePhases([...cfg.phases, { from, frequency: 'twiceweekly', sendWeekday: prev.sendWeekday, sendWeekday2: prev.sendWeekday2 }]);
  }

  async function sendNow() {
    if (busy) return;
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch(`${API_BASE}/api/gift-digest`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ uid: user.uid }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) setMsg({ ok: false, text: data.error || `Send failed (${res.status})` });
      else if (data.skipped) setMsg({ ok: false, text: `Nothing sent — ${data.skipped}.` });
      else setMsg({ ok: true, text: `Sent to ${(data.sentTo || [user.email]).join(', ')}.` });
    } catch (err) {
      setMsg({ ok: false, text: err.message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div data-testid="gift-email" style={{ marginTop: '1.25rem', padding: '0.85rem 1rem', border: '1px solid #FECACA', borderRadius: 'var(--radius-md)', background: '#fff' }}>
      <div style={{ fontSize: '0.9rem', fontWeight: 700, color: '#991B1B' }}>📧 Gift list email</div>
      <p style={{ ...hint, margin: '0.2rem 0 0.6rem' }}>
        This list, mailed to {user?.email ? <strong>{user.email}</strong> : 'you'}: who’s still to buy for, what you got everyone else, and the ideas for the rest. It stops on its own once the day has passed.
      </p>
      <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '0.88rem', cursor: 'pointer' }}>
        <input type="checkbox" data-testid="gift-email-enabled" checked={cfg.enabled} onChange={(e) => save({ enabled: e.target.checked })} />
        <span>Email me my gift list on a schedule</span>
      </label>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem 1rem', alignItems: 'center', marginTop: '0.6rem', fontSize: '0.85rem', color: '#374151' }}>
        <RuleFields rule={cfg} testid="gift-email" onChange={save} />
        <span>at 8:00 AM</span>
        <MonthDayPicker label="Start each year on" emptyLabel="As soon as names are drawn" testid="gift-email-start"
          value={cfg.startDate} onChange={(startDate) => save({ startDate })} />
      </div>
      {cfg.phases.map((p, i) => (
        <div key={p.from} data-testid={`gift-email-phase-${i}`}
          style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem 1rem', alignItems: 'center', marginTop: '0.6rem', paddingTop: '0.6rem', borderTop: '1px dashed #FECACA', fontSize: '0.85rem', color: '#374151' }}>
          <MonthDayPicker label="Then from" testid={`gift-email-phase-${i}-from`} value={p.from}
            onChange={(from) => savePhases(cfg.phases.map((q, j) => (j === i ? { ...q, from } : q)))} />
          <RuleFields rule={p} testid={`gift-email-phase-${i}`}
            onChange={(patch) => savePhases(cfg.phases.map((q, j) => (j === i ? { ...q, ...patch } : q)))} />
          <button type="button" data-testid={`gift-email-phase-${i}-remove`} style={link}
            onClick={() => savePhases(cfg.phases.filter((_, j) => j !== i))}>Remove</button>
        </div>
      ))}
      {cfg.phases.length < GIFT_EMAIL_MAX_PHASES && (
        <button type="button" data-testid="gift-email-add-phase" style={{ ...link, marginTop: '0.6rem' }} onClick={addPhase}>
          + Change how often from a later date
        </button>
      )}
      <div data-testid="gift-email-summary" style={{ marginTop: '0.45rem', fontSize: '0.78rem', color: cfg.enabled ? '#6B7280' : '#B45309' }}>
        {cfg.enabled
          ? `Sends ${giftEmailScheduleText(cfg)} at 8 AM (${cfg.timezone.replace(/_/g, ' ')}).`
          : `Off. Tick the box above to get it ${giftEmailScheduleText(cfg)} at 8 AM.`}
      </div>
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap', marginTop: '0.7rem' }}>
        <button type="button" data-testid="gift-email-send" style={{ ...btn, opacity: busy ? 0.6 : 1 }} disabled={busy} onClick={sendNow}>
          {busy ? 'Sending…' : 'Send one to me now'}
        </button>
        {msg && <span role="status" style={{ fontSize: '0.8rem', color: msg.ok ? '#15803D' : '#B91C1C' }}>{msg.text}</span>}
      </div>
    </div>
  );
}

// How often the email goes and on which days — the base schedule or a phase.
// Twice a week asks for a second day.
function RuleFields({ rule, testid, onChange }) {
  return (
    <>
      <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
        How often
        <select data-testid={`${testid}-frequency`} value={rule.frequency} onChange={(e) => onChange({ frequency: e.target.value })} style={input}>
          <option value="daily">Every day</option>
          <option value="weekly">Once a week</option>
          <option value="twiceweekly">Twice a week</option>
          <option value="every2weeks">Every other week</option>
        </select>
      </label>
      {rule.frequency !== 'daily' && (
        <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem' }}>
          On
          <select data-testid={`${testid}-weekday`} value={rule.sendWeekday} onChange={(e) => onChange({ sendWeekday: Number(e.target.value) })} style={input}>
            {WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
          </select>
          {rule.frequency === 'twiceweekly' && (
            <>
              and
              <select data-testid={`${testid}-weekday2`} value={rule.sendWeekday2} onChange={(e) => onChange({ sendWeekday2: Number(e.target.value) })} style={input}>
                {WEEKDAYS.map((d, i) => (i === rule.sendWeekday ? null : <option key={d} value={i}>{d}</option>))}
              </select>
            </>
          )}
        </label>
      )}
    </>
  );
}

// A day of the year as 'MM-DD'. With `emptyLabel`, '' is allowed (the start
// date's "as soon as names are drawn"). Picking a month keeps the day,
// clamped to that month.
function MonthDayPicker({ label, emptyLabel, testid, value, onChange }) {
  const [m, d] = value ? value.split('-').map(Number) : [0, 0];
  const daysIn = (month) => new Date(2024, month, 0).getDate(); // 2024: Feb has 29
  const pad = (n) => String(n).padStart(2, '0');
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexBasis: emptyLabel ? '100%' : 'auto', flexWrap: 'wrap' }}>
      {label}
      <select data-testid={`${testid}-month`} value={m || ''} style={input}
        onChange={(e) => {
          const month = Number(e.target.value);
          onChange(month ? `${pad(month)}-${pad(Math.min(d || 1, daysIn(month)))}` : '');
        }}>
        {emptyLabel && <option value="">{emptyLabel}</option>}
        {MONTHS.map((name, i) => <option key={name} value={i + 1}>{name}</option>)}
      </select>
      {m > 0 && (
        <select data-testid={`${testid}-day`} value={d} style={input} onChange={(e) => onChange(`${pad(m)}-${pad(Number(e.target.value))}`)}>
          {Array.from({ length: daysIn(m) }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1}</option>)}
        </select>
      )}
    </label>
  );
}

const hint = { margin: '0 0 0.9rem', fontSize: '0.82rem', color: '#6B7280', lineHeight: 1.45 };
const th = { textAlign: 'left', padding: '0.5rem 0.6rem', background: '#FEF2F2', color: '#991B1B', fontSize: '0.68rem', fontWeight: 700, textTransform: 'uppercase', letterSpacing: '0.04em', borderBottom: '1px solid #FECACA' };
const td = { padding: '0.55rem 0.6rem', borderBottom: '1px solid #F3F4F6', verticalAlign: 'top' };
const link = { padding: 0, border: 'none', background: 'none', fontFamily: 'inherit', fontSize: '0.8rem', fontWeight: 600, color: '#B91C1C', cursor: 'pointer', textDecoration: 'underline' };
const plainBtn = { padding: 0, border: 'none', background: 'none', textAlign: 'left', cursor: 'pointer', fontFamily: 'inherit' };
const dateInput = { width: '100%', boxSizing: 'border-box', padding: '0.3rem 0.35rem', fontSize: '0.8rem' };
const input = { minWidth: 0, padding: '0.35rem 0.55rem', border: '1px solid #E5E7EB', borderRadius: '8px', background: '#fff', fontFamily: 'inherit', fontSize: '0.85rem' };
const btn = { padding: '0.35rem 0.8rem', border: '1px solid #B91C1C', borderRadius: '999px', background: '#fff', color: '#B91C1C', fontFamily: 'inherit', fontSize: '0.78rem', fontWeight: 600, cursor: 'pointer' };
