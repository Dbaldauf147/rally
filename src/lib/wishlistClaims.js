// Claiming a gift off somebody's Secret Santa wishlist (lib/wishlist.js): a
// guest says "I'll get this", every other guest then sees it is claimed — but
// not by whom — and the person whose list it is isn't told anything.
//
// Claims are NOT kept on the event doc, which every guest (the list's owner
// included) can read. They live in `wishlistClaims`, a collection only the
// server touches (api/wishlist-claim.js), one doc per claimed gift:
//   { eventId, target, wishId, token, createdAt }
// Who claimed it isn't written down anywhere. `token` is a random secret made
// by the claimer's browser and kept there; it is how the page knows a claim is
// yours, and the only way to undo it.
//
// Pure: no Firebase or DOM imports, so it can be tested.
import { secretSantaEnabled } from './secretSanta.js';
import { wishlistPeople } from './wishlist.js';

export const CLAIM_COLLECTION = 'wishlistClaims';

/** The claim doc's id: one per gift, so a gift can only be claimed once. */
export function claimDocId(eventId, target, wishId) {
  return [eventId, target, wishId].map((s) => encodeURIComponent(String(s ?? '')).replace(/~/g, '%7E')).join('~');
}

export const validClaimToken = (t) => typeof t === 'string' && /^[A-Za-z0-9_-]{20,64}$/.test(t);

const no = (status, error) => ({ ok: false, status, error });

/** Whether `me` may see this event's claims: { ok: true } or { ok: false, status, error }. */
export function checkClaimViewer(event, me) {
  if (!event || !secretSantaEnabled(event) || event.cancelled) return no(400, 'This event has no Secret Santa wishlists.');
  if (!me || !wishlistPeople(event).some((p) => p.key === me)) return no(400, 'Pick your name on the page first.');
  return { ok: true };
}

/** Whether `me` may claim gift `wishId` off `target`'s list. */
export function checkClaim(event, me, target, wishId) {
  const viewer = checkClaimViewer(event, me);
  if (!viewer.ok) return viewer;
  if (me === target) return no(400, 'That’s your own list.');
  const person = wishlistPeople(event).find((p) => p.key === target);
  if (!person || !wishId || !person.wishes.some((w) => w.id === wishId)) return no(404, 'That gift isn’t on the list any more.');
  return { ok: true };
}

/**
 * What `me` may be told: { [target]: [wishId] } for everybody's list but
 * their own, which is left out entirely.
 */
export function claimsFor(me, claims) {
  const out = {};
  for (const c of Array.isArray(claims) ? claims : []) {
    if (!c?.target || !c.wishId || c.target === me) continue;
    (out[c.target] ||= []).push(c.wishId);
  }
  return out;
}
