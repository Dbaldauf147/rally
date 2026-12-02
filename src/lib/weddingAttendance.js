/* Wedding → Guests: how many people to expect, given the share of each group
   you think won't accept or attend.

   Every group can have its own rate (0–100, kept on the user doc as
   `weddingGroupDeclineRates`, by group name). A group without one uses the
   overall rate (`weddingDeclineRate`), except group E ("Inviting but won't
   come"), which is 100 until you say otherwise.

   A rate is applied only to guests who haven't answered yet. Someone marked
   Confirmed is counted in full and someone marked Not coming isn't counted at
   all — their answer beats the guess.

   The whole estimate can be switched off (`on: false`, kept as
   `weddingDeclineOn`): then no rate applies anywhere — not even group E's —
   and only guests marked Not coming drop out.

   Each group's number is rounded on its own and the total is their sum, so
   the chips in a row add up to the figure beside Expected. Pure, for testing
   without React. */

export const CONFIRMED = 'Confirmed';
export const DECLINED = 'Not coming';
/** How guests with no group are keyed in the saved rates. */
export const NO_GROUP = '__none__';

/** The stored rate as a number from 0 to 100, or null when it isn't set. */
export function normalizeDeclineRate(v) {
  const n = typeof v === 'string' ? Number(v.trim().replace(/%$/, '')) : v;
  if (typeof n !== 'number' || !Number.isFinite(n) || (typeof v === 'string' && !v.trim())) return null;
  return Math.min(100, Math.max(0, Math.round(n * 10) / 10));
}

/** Group E by its letter — "E", "E - Inviting but won't come", however it's been reworded. */
export const isWontComeGroup = (name) => /^e(\s*[-–—:]|\s*$)/i.test(String(name || '').trim());

const groupKey = (name) => String(name || '').trim() || NO_GROUP;

/** A group's own saved rate, or null when it has none. */
export const ownGroupRate = (name, groupRates) => {
  const key = groupKey(name);
  return groupRates && Object.prototype.hasOwnProperty.call(groupRates, key) ? normalizeDeclineRate(groupRates[key]) : null;
};

/** What a group falls back to without a rate of its own: 100 for E, else the overall rate. */
export const defaultGroupRate = (name, overall) => (isWontComeGroup(name) ? 100 : normalizeDeclineRate(overall));

/** The rate in force for a group: its own, or its default. Null = no guess, everyone open is expected. */
export const groupRate = (name, overall, groupRates) => ownGroupRate(name, groupRates) ?? defaultGroupRate(name, overall);

/**
 * `field` is the column the guests are grouped by ('group' or 'group2').
 * byGroup is keyed by group name, '' for guests with none.
 */
export function expectedAttendance(guests, rate, { groupRates = {}, field = 'group', on = true } = {}) {
  const list = Array.isArray(guests) ? guests : [];
  const byGroup = new Map();
  for (const g of list) {
    const name = String(g?.[field] || '').trim();
    if (!byGroup.has(name)) byGroup.set(name, { total: 0, confirmed: 0, declined: 0, open: 0 });
    const b = byGroup.get(name);
    b.total += 1;
    if (g?.status === CONFIRMED) b.confirmed += 1;
    else if (g?.status === DECLINED) b.declined += 1;
    else b.open += 1;
  }
  const sum = { total: 0, confirmed: 0, declined: 0, open: 0, expected: 0 };
  let guessed = false;
  for (const [name, b] of byGroup) {
    b.rate = on ? groupRate(name, rate, groupRates) : null;
    if (b.rate !== null) guessed = true;
    b.expected = b.confirmed + (b.rate === null ? b.open : Math.round(b.open * (1 - b.rate / 100)));
    for (const k of Object.keys(sum)) sum[k] += b[k];
  }
  return {
    total: sum.total, confirmed: sum.confirmed, declined: sum.declined, open: sum.open,
    rate: on ? normalizeDeclineRate(rate) : null,
    // Whether any rate at all was applied — false means the figure is just
    // everyone who hasn't said no.
    guessed,
    notAttending: sum.total - sum.expected,
    expected: sum.expected,
    byGroup,
  };
}
