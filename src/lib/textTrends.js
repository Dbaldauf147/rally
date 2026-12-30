// Who texts you most, and how that changes: the daily counts that
// api/text-received.js keeps, added up by week or by month. Pure.
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const PERIODS = 12;

const keyOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const dateOf = (key) => { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d); };

/* The last `n` weeks (Sunday to Saturday) or months, oldest first, the current
   one last: [{ start, end, label }] with day keys, both inclusive. */
export function periodsBack(by, todayKey, n = PERIODS) {
  const t = dateOf(todayKey);
  return Array.from({ length: n }, (_, i) => {
    const back = n - 1 - i;
    if (by === 'month') {
      const start = new Date(t.getFullYear(), t.getMonth() - back, 1);
      return { start: keyOf(start), end: keyOf(new Date(start.getFullYear(), start.getMonth() + 1, 0)), label: `${MONTHS[start.getMonth()]} ${start.getFullYear()}` };
    }
    const start = new Date(t.getFullYear(), t.getMonth(), t.getDate() - t.getDay() - 7 * back);
    return {
      start: keyOf(start), end: keyOf(new Date(start.getFullYear(), start.getMonth(), start.getDate() + 6)),
      label: `Week of ${MONTHS[start.getMonth()]} ${start.getDate()}`,
    };
  });
}

/* `counts` is { contactId: { 'YYYY-MM-DD': n } }. Returns
   { periods, since, max, rows: [{ id, name, values, total, before }] }.
   `before` is the same stretch just before this one, or null when counting
   hadn't started by then: no texts on record isn't the same as none sent. */
export function textTrends(counts, contacts, by, todayKey) {
  const all = periodsBack(by, todayKey, PERIODS * 2);
  const periods = all.slice(PERIODS);
  const since = Object.values(counts || {}).flatMap((days) => Object.keys(days || {})).sort()[0] || null;
  const rows = (contacts || []).map((c) => {
    const days = Object.entries(counts?.[c.id] || {});
    const sums = all.map((p) => days.reduce((n, [d, v]) => (d >= p.start && d <= p.end ? n + (Number(v) || 0) : n), 0));
    const sum = (list) => list.reduce((a, b) => a + b, 0);
    const values = sums.slice(PERIODS);
    return { id: c.id, name: c.name, values, total: sum(values), before: since && since <= all[0].start ? sum(sums.slice(0, PERIODS)) : null };
  }).filter((r) => r.total > 0);
  return { periods, since, max: Math.max(0, ...rows.flatMap((r) => r.values)), rows };
}

/** Most texts first: over the whole stretch, or in one period of it. */
export function rankTexts(rows, index = null) {
  const n = (r) => (index == null ? r.total : r.values[index]);
  return [...rows].filter((r) => n(r) > 0).sort((a, b) => n(b) - n(a) || b.total - a.total || a.name.localeCompare(b.name));
}
