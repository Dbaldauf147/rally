// Events that arrived from Kismet, the boat's own app (see api/kismet-events.js).
//
// They're ordinary Rally events, so they need a mark saying where they came from: the title,
// notes, place and dates are Kismet's and get rewritten when the event is edited there, so
// someone changing them here should know where the real copy lives.

// The Kismet deployment. Its own `kismet.vercel.app` name belongs to an unrelated site.
export const KISMET_URL = 'https://kismet-sepia.vercel.app';

export function isFromKismet(event) {
  return event?.source === 'kismet';
}

// A link to the Kismet board the event lives on, or the app itself when the board isn't known.
// The board code is restricted to the characters Kismet itself allows, so a stored value can't
// turn the link into somewhere else.
export function kismetLink(event) {
  if (!isFromKismet(event)) return null;
  const board = String(event?.kismet?.board || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
  return board ? `${KISMET_URL}/?board=${encodeURIComponent(board)}` : `${KISMET_URL}/`;
}

// Hover text: where it came from, and what that means for editing it here.
export function kismetNote(event) {
  if (!isFromKismet(event)) return '';
  const board = event?.kismet?.board;
  return `Created from Kismet${board ? ` (board “${board}”)` : ''}. Its name, dates, place and notes `
    + 'are kept in step with Kismet, so change them there.';
}
