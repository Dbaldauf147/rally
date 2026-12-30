// Guessing which contact an unmapped Reach Out person is, by spelling alone.
// Only ever a suggestion: a wrong one that gets accepted sends one person's
// texts, birthdays and calls to another.
import { friendFor } from './reachOutLog.js';

const letters = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
const normal = (s) => String(s || '').trim().toLowerCase().replace(/\s+/g, ' ');

function bigrams(s) {
  const grams = [];
  for (let i = 0; i < s.length - 1; i++) grams.push(s.slice(i, i + 2));
  return grams;
}

// Sørensen–Dice on letter bigrams: "Mike Baldauf" ≈ "Michael Baldauf".
function diceScore(a, b) {
  const A = bigrams(letters(a)), B = bigrams(letters(b));
  if (!A.length || !B.length) return normal(a) && normal(a) === normal(b) ? 1 : 0;
  const counts = new Map();
  for (const g of A) counts.set(g, (counts.get(g) || 0) + 1);
  let inter = 0;
  for (const g of B) { const c = counts.get(g) || 0; if (c > 0) { inter += 1; counts.set(g, c - 1); } }
  return (2 * inter) / (A.length + B.length);
}

const THRESHOLD = 0.5;
// A name this short has so few bigrams that chance overlap scores high: "Dad"
// is 0.67 like "Adam E" and 0.8 like "Adam". So it needs a closer score and the
// same first letter.
const SHORT = 5;
const SHORT_THRESHOLD = 0.75;

function closeEnough(a, b, score) {
  const x = letters(a), y = letters(b);
  if (Math.min(x.length, y.length) > SHORT) return score >= THRESHOLD;
  return score >= SHORT_THRESHOLD && x[0] === y[0];
}

/* { contact id: friend } for each person with no mapping and a likely match. A
   friend who is already someone else on the list (mapped, or by exact name) is
   never suggested, and one friend is suggested to one person at most: the
   closest, or nobody on a tie. */
export function predictMatches(contacts, friends) {
  const people = contacts || [];
  const owners = new Map(); // friend id -> ids of the people they already are
  for (const c of people) {
    const id = friendFor(c, friends)?.id;
    if (id) owners.set(id, [...(owners.get(id) || []), c.id]);
  }
  const claims = new Map(); // friend id -> { friend, score, ids }
  for (const c of people) {
    if (c.friendId) continue;
    let best = null, bestScore = 0;
    for (const f of friends || []) {
      if ((owners.get(f.id) || []).some((id) => id !== c.id)) continue;
      const score = diceScore(c.name, f.name);
      if (score > bestScore && closeEnough(c.name, f.name, score)) { best = f; bestScore = score; }
    }
    if (!best) continue;
    const held = claims.get(best.id);
    if (!held || bestScore > held.score) claims.set(best.id, { friend: best, score: bestScore, ids: [c.id] });
    else if (bestScore === held.score) held.ids.push(c.id);
  }
  const out = {};
  for (const { friend, ids } of claims.values()) if (ids.length === 1) out[ids[0]] = friend;
  return out;
}
