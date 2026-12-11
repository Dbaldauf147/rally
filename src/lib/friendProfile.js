// What a friend is into, what you appreciate about them, and what they're
// dealing with — kept on the
// friend doc as `profile`.
//
// Each section ("Likes", "Things I appreciate") is an outline: categories with
// the specifics under them, and sometimes a note under those — "Drinking" →
// "Coffee" → "Cold brew, get her a big jug for her bday". The outline is stored
// flat, one row per line with a depth, rather than as a tree. That's the shape
// the editor works in (a line is indented, outdented, inserted or removed), and
// it keeps every edit a matter of changing one array.
//
// Kept pure so the parsing and editing can be unit-tested; FriendsPage owns the
// reading and writing.

export const MAX_DEPTH = 3;

// What a friend with nothing recorded starts with. Offered in the editor, and
// only stored once something is written under one.
export const DEFAULT_SECTIONS = ['Likes', 'Things I appreciate', 'Foods', 'Drinks', 'Desserts', 'Places', 'Pains'];

// What an empty line asks for, where "Category" would be the wrong question.
// Pains is a log of what someone is dealing with — a bad back, a rough stretch
// at work, a parent in hospital — with the particulars nested under each.
const LINE_HINTS = {
  pains: ['Something they’re dealing with', 'Detail, or how it’s going'],
};

export function lineHint(sectionTitle, depth) {
  const [top, nested] = LINE_HINTS[String(sectionTitle ?? '').trim().toLowerCase()] || ['Category', 'Detail'];
  return depth === 0 ? top : nested;
}

let seq = 0;
export function makeId() {
  try {
    if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  } catch { /* fall through */ }
  seq += 1;
  return `p${Date.now().toString(36)}${seq}`;
}

// A follow-up date is a real 'YYYY-MM-DD' day, or it isn't kept.
function cleanFollowUp(raw) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(raw ?? '').trim());
  if (!m) return '';
  const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return d.getMonth() === Number(m[2]) - 1 && d.getDate() === Number(m[3]) ? m[0] : '';
}

const clampDepth = (d) => Math.max(0, Math.min(MAX_DEPTH, Math.floor(Number(d) || 0)));

/* The rows of one outline, with depths repaired.

   A row can sit at most one level under the row above it — a line indented
   three steps under a category has no parent at the two levels between — so
   anything deeper is pulled back up rather than rendered floating. */
export function normalizeItems(raw) {
  const out = [];
  (Array.isArray(raw) ? raw : []).forEach((r) => {
    const text = String(r?.text ?? '');
    const prev = out[out.length - 1];
    const cap = prev ? prev.depth + 1 : 0;
    const item = {
      id: String(r?.id ?? '').trim() || makeId(),
      text,
      depth: Math.min(clampDepth(r?.depth), cap),
    };
    // Only when there is one: Firestore refuses an undefined field, and a row
    // without a date shouldn't carry an empty one around.
    const followUp = cleanFollowUp(r?.followUp);
    if (followUp) item.followUp = followUp;
    out.push(item);
  });
  return out;
}

export function normalizeProfile(raw) {
  return (Array.isArray(raw) ? raw : []).map((s) => ({
    id: String(s?.id ?? '').trim() || makeId(),
    title: String(s?.title ?? '').trim(),
    items: normalizeItems(s?.items),
  }));
}

/* What the editor opens with: the stored sections, then any default the friend
   doesn't have yet. Offering the missing ones (rather than only seeding a
   friend with nothing) is what lets a default added later reach friends who
   already have a profile; empty ones are dropped again on save. */
export function profileForEditing(raw) {
  const sections = normalizeProfile(raw);
  const have = new Set(sections.map((s) => s.title.toLowerCase()));
  const missing = DEFAULT_SECTIONS.filter((title) => !have.has(title.toLowerCase()));
  return [...sections, ...missing.map((title) => ({ id: makeId(), title, items: [] }))];
}

/* What gets saved. Blank lines go, and so does a section with nothing written
   in it — an untouched "Things I appreciate" isn't worth a field on every doc.
   A section you've titled yourself stays even while empty, because naming it
   was the point. */
export function profileForSaving(sections) {
  return normalizeProfile(sections)
    .map((s) => ({ ...s, items: normalizeItems(s.items.filter((i) => i.text.trim()).map((i) => ({ ...i, text: i.text.trim() }))) }))
    .filter((s) => s.items.length > 0 || (s.title && !DEFAULT_SECTIONS.includes(s.title)));
}

export const hasProfile = (raw) => normalizeProfile(raw).some((s) => s.items.some((i) => i.text.trim()));

// --- editing one outline -----------------------------------------------------
//
// Each takes the rows and hands back new ones. Out-of-range indices are no-ops,
// so the row buttons can stay live without the caller checking first.

// The row and everything nested under it.
function subtreeEnd(items, index) {
  const depth = items[index].depth;
  let end = index + 1;
  while (end < items.length && items[end].depth > depth) end += 1;
  return end;
}

// A new row after `index`, at its depth unless one is given — or at the top
// when the outline is empty or `index` is -1.
export function insertItem(items, index, { text = '', depth: wanted } = {}) {
  const rows = normalizeItems(items);
  const at = Math.max(-1, Math.min(index, rows.length - 1));
  const depth = wanted ?? (at >= 0 ? rows[at].depth : 0);
  const item = { id: makeId(), text, depth };
  return { items: normalizeItems([...rows.slice(0, at + 1), item, ...rows.slice(at + 1)]), id: item.id };
}

export function setItemText(items, index, text) {
  const rows = normalizeItems(items);
  if (!rows[index]) return rows;
  return rows.map((r, i) => (i === index ? { ...r, text } : r));
}

// Set, change or (with '') clear the day to follow up on a row.
export function setItemFollowUp(items, index, date) {
  const rows = normalizeItems(items);
  if (!rows[index]) return rows;
  return normalizeItems(rows.map((r, i) => (i === index ? { ...r, followUp: date } : r)));
}

/* Indent a row under the one above it. What's nested under it comes along, so
   indenting "Coffee" doesn't leave "Cold brew" behind under "Drinking". */
export function indentItem(items, index) {
  const rows = normalizeItems(items);
  if (index <= 0 || !rows[index]) return rows;
  if (rows[index].depth > rows[index - 1].depth) return rows; // already the first child
  const end = subtreeEnd(rows, index);
  if (rows.slice(index, end).some((r) => r.depth >= MAX_DEPTH)) return rows;
  return rows.map((r, i) => (i >= index && i < end ? { ...r, depth: r.depth + 1 } : r));
}

export function outdentItem(items, index) {
  const rows = normalizeItems(items);
  if (!rows[index] || rows[index].depth === 0) return rows;
  const end = subtreeEnd(rows, index);
  return normalizeItems(rows.map((r, i) => (i >= index && i < end ? { ...r, depth: r.depth - 1 } : r)));
}

/* Put a row at a given level (0 = header, 1 = subheader, 2+ = a line in the
   list), taking what's nested under it along by the same step. The level is
   held to what the row above allows — at most one deeper than it, and the
   first row is always a header — and to MAX_DEPTH for anything under it. */
export function maxDepthAt(items, index) {
  const rows = normalizeItems(items);
  if (!rows[index] || index === 0) return 0;
  return Math.min(MAX_DEPTH, rows[index - 1].depth + 1);
}

export function setItemDepth(items, index, depth) {
  const rows = normalizeItems(items);
  if (!rows[index]) return rows;
  const end = subtreeEnd(rows, index);
  const deepest = Math.max(...rows.slice(index, end).map((r) => r.depth - rows[index].depth));
  const target = Math.max(0, Math.min(clampDepth(depth), maxDepthAt(rows, index), MAX_DEPTH - deepest));
  const delta = target - rows[index].depth;
  if (!delta) return rows;
  return normalizeItems(rows.map((r, i) => (i >= index && i < end ? { ...r, depth: r.depth + delta } : r)));
}

/* A section summed up for its card: each header with the subheaders under it
   and how many lines sit beneath it in all. Blank lines don't count. */
export function previewOf(items) {
  const out = [];
  normalizeItems(items).forEach((r) => {
    const text = r.text.trim();
    if (!text) return;
    if (r.depth === 0) { out.push({ id: r.id, text, subs: [], count: 0 }); return; }
    const head = out[out.length - 1];
    if (!head) return;
    head.count += 1;
    if (r.depth === 1) head.subs.push(text);
  });
  return out;
}

/* Remove a row. What was under it moves up a level rather than going with it —
   deleting the word "Food" shouldn't quietly delete the omakase place. */
export function removeItem(items, index) {
  const rows = normalizeItems(items);
  if (!rows[index]) return rows;
  const end = subtreeEnd(rows, index);
  return normalizeItems([
    ...rows.slice(0, index),
    ...rows.slice(index + 1, end).map((r) => ({ ...r, depth: r.depth - 1 })),
    ...rows.slice(end),
  ]);
}

// Move a row, with what's under it, past its neighbouring sibling.
export function moveItem(items, index, delta) {
  const rows = normalizeItems(items);
  if (!rows[index]) return rows;
  const depth = rows[index].depth;
  const end = subtreeEnd(rows, index);
  const block = rows.slice(index, end);
  if (delta < 0) {
    let prev = index - 1;
    while (prev >= 0 && rows[prev].depth > depth) prev -= 1;
    if (prev < 0 || rows[prev].depth !== depth) return rows;
    return normalizeItems([...rows.slice(0, prev), ...block, ...rows.slice(prev, index), ...rows.slice(end)]);
  }
  if (end >= rows.length || rows[end].depth !== depth) return rows;
  const nextEnd = subtreeEnd(rows, end);
  return normalizeItems([...rows.slice(0, index), ...rows.slice(end, nextEnd), ...block, ...rows.slice(nextEnd)]);
}

/* Drag and drop: take the row at `from`, with what's nested under it, and put
   it in the gap before row `gap` (the indexes as they are now; `gap` equal to
   the row count is the end). It keeps its level where it can — a subheader
   dragged elsewhere is still a subheader — but can sit at most one level
   under the row it lands after, so a dragged item that lands right under a
   header becomes a subheader. Dropping it into itself changes nothing. */
export function dropItem(items, from, gap) {
  const rows = normalizeItems(items);
  if (!rows[from]) return rows;
  const end = subtreeEnd(rows, from);
  const at = Math.max(0, Math.min(gap, rows.length));
  if (at >= from && at <= end) return rows;
  const block = rows.slice(from, end);
  const rest = [...rows.slice(0, from), ...rows.slice(end)];
  const pos = at > from ? at - block.length : at;
  const prev = rest[pos - 1];
  const delta = Math.min(block[0].depth, prev ? prev.depth + 1 : 0) - block[0].depth;
  const moved = block.map((r) => ({ ...r, depth: r.depth + delta }));
  return normalizeItems([...rest.slice(0, pos), ...moved, ...rest.slice(pos)]);
}

// --- follow-ups --------------------------------------------------------------
//
// A line under Pains can carry a day to check back in — "Knee surgery",
// follow up on the 20th. From that day on it's flagged on the Reach Out page,
// and stays flagged until it's marked done there or the date is moved: a
// follow-up that quietly vanished the day after would be the one that got
// missed.

const isPains = (title) => String(title ?? '').trim().toLowerCase() === 'pains';

// Whether a section's lines are offered a follow-up date in the editor.
export const offersFollowUp = (sectionTitle) => isPains(sectionTitle);

/* Every dated line on a profile: [{ itemId, text, under, date }], soonest
   first. `under` is the line it's nested beneath ("Bad back" for "Physio on
   Tuesdays"), so a dated detail still says what it's about. Read off any
   section rather than only Pains — if the section was renamed after the date
   was set, the reminder was still asked for. */
export function followUpsOf(profile) {
  const out = [];
  normalizeProfile(profile).forEach((s) => {
    s.items.forEach((item, i) => {
      if (!item.followUp || !item.text.trim()) return;
      let under = '';
      for (let p = i - 1; p >= 0; p -= 1) {
        if (s.items[p].depth < item.depth) { under = s.items[p].text.trim(); break; }
      }
      out.push({ itemId: item.id, text: item.text.trim(), under, date: item.followUp });
    });
  });
  return out.sort((a, b) => a.date.localeCompare(b.date));
}

// The friends with a follow-up that has come due (on or before `todayIso`),
// as [{ friend, items }]: the longest-waiting first, then by name.
export function dueFollowUps(friends, todayIso) {
  return (friends || [])
    .map((friend) => ({ friend, items: followUpsOf(friend?.profile).filter((f) => f.date <= todayIso) }))
    .filter((x) => x.items.length > 0)
    .sort((a, b) => a.items[0].date.localeCompare(b.items[0].date)
      || (a.friend.name || '').localeCompare(b.friend.name || ''));
}

/* The profile with one line's follow-up date taken off — "done". Works on the
   profile as stored and touches nothing else, so marking a follow-up done from
   the Reach Out page can't reshape what the pop-up wrote. */
export function clearFollowUp(profile, itemId) {
  return (Array.isArray(profile) ? profile : []).map((s) => ({
    ...s,
    items: (Array.isArray(s?.items) ? s.items : []).map((item) => {
      if (item?.id !== itemId || !('followUp' in item)) return item;
      const rest = { ...item };
      delete rest.followUp;
      return rest;
    }),
  }));
}

/* The profile with one line's follow-up moved to another day — snoozing it
   from the Reach Out page. Same rules as clearFollowUp: only that line's date
   changes, and an empty date means done. */
export function setFollowUp(profile, itemId, date) {
  if (!date) return clearFollowUp(profile, itemId);
  return (Array.isArray(profile) ? profile : []).map((s) => ({
    ...s,
    items: (Array.isArray(s?.items) ? s.items : []).map((item) => (
      item?.id === itemId && 'followUp' in item ? { ...item, followUp: date } : item
    )),
  }));
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// "today", or "since Nov 12" for one that has been waiting ("since Nov 12,
// 2025" once it's a different year).
export function followUpWhen(date, todayIso) {
  if (date === todayIso) return 'today';
  const [y, m, d] = date.split('-').map(Number);
  const year = String(todayIso).startsWith(`${y}-`) ? '' : `, ${y}`;
  return `since ${MONTHS[m - 1]} ${d}${year}`;
}

// --- pasting a list in -------------------------------------------------------

const BULLET = /^(?:[-*•◦▪‣·]|\d+[.)])\s+/;

// Leading whitespace as a width: a tab is a step of its own, like four spaces.
const indentWidth = (line) => {
  const lead = /^[\t ]*/.exec(line)[0];
  return [...lead].reduce((n, c) => n + (c === '\t' ? 4 : 1), 0);
};

/* A list typed or pasted from somewhere else — Notes, a doc, an email — as
   outline rows.

   Nesting comes from indentation, whatever unit it was done in: each deeper
   indent than the line above is one level in, and a shallower one goes back
   to whichever earlier level it lines up with. Bullets and numbers are
   stripped. A line starting "# " begins a new section, which is how one paste
   can fill "Likes" and "Things I appreciate" at once.

   Returns sections; the first has an empty title when the text doesn't open
   with a heading, meaning "whichever section it was pasted into". */
export function parseOutline(text) {
  const sections = [{ title: '', items: [] }];
  let widths = []; // indent width at each depth of the current run

  String(text ?? '').replace(/\r\n?/g, '\n').split('\n').forEach((line) => {
    if (!line.trim()) return;
    const heading = /^\s*#+\s+(.*)$/.exec(line);
    if (heading) {
      sections.push({ title: heading[1].trim(), items: [] });
      widths = [];
      return;
    }
    const width = indentWidth(line);
    let depth;
    if (!widths.length) {
      depth = 0;
      widths = [width];
    } else if (width > widths[widths.length - 1]) {
      depth = widths.length;
      widths.push(width);
    } else {
      while (widths.length > 1 && width < widths[widths.length - 1]) widths.pop();
      depth = widths.length - 1;
    }
    const body = line.trim().replace(BULLET, '').trim();
    if (body) sections[sections.length - 1].items.push({ text: body, depth });
  });

  return sections
    .map((s) => ({ title: s.title, items: normalizeItems(s.items) }))
    .filter((s, i) => i > 0 || s.items.length > 0);
}

/* Paste into a profile. A heading that matches an existing section (ignoring
   case) adds to it; a new heading adds a section; untitled lines go into
   `intoSectionId`. Appended, never replacing what's there. */
export function mergeParsed(sections, parsed, intoSectionId) {
  let out = normalizeProfile(sections);
  parsed.forEach((p) => {
    const target = p.title
      ? out.find((s) => s.title.toLowerCase() === p.title.toLowerCase())
      : out.find((s) => s.id === intoSectionId) || out[0];
    if (target) {
      out = out.map((s) => (s.id === target.id
        ? { ...s, items: normalizeItems([...s.items.filter((i) => i.text.trim()), ...p.items]) }
        : s));
    } else {
      out = [...out, { id: makeId(), title: p.title || 'Likes', items: p.items }];
    }
  });
  return out;
}
