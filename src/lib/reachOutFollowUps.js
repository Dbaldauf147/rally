// Follow-up dates on a Reach Out row's own notes — "What's going on", Work,
// Health, Other. Each note can carry one date (stored beside it as
// `<noteKey>FollowUp`, YYYY-MM-DD); from that day on the person shows on the
// Reach Out page's follow-up card until it's marked done or moved.

export const NOTE_FOLLOWUPS = [
  { noteKey: 'note', dateKey: 'noteFollowUp', label: "What's going on" },
  { noteKey: 'workNote', dateKey: 'workNoteFollowUp', label: 'Work' },
  { noteKey: 'healthNote', dateKey: 'healthNoteFollowUp', label: 'Health' },
  { noteKey: 'otherNote', dateKey: 'otherNoteFollowUp', label: 'Other' },
];

export const NOTE_FOLLOWUP_KEYS = NOTE_FOLLOWUPS.map((f) => f.dateKey);

const ISO = /^\d{4}-\d{2}-\d{2}$/;
export const cleanFollowUpDate = (v) => (typeof v === 'string' && ISO.test(v.trim()) ? v.trim() : '');

// A row's dated notes: [{ dateKey, label, text, date }], soonest first.
export function noteFollowUpsOf(contact) {
  if (!contact) return [];
  return NOTE_FOLLOWUPS
    .map((f) => ({
      dateKey: f.dateKey,
      label: f.label,
      text: String(contact[f.noteKey] || '').trim(),
      date: cleanFollowUpDate(contact[f.dateKey]),
    }))
    .filter((f) => f.date)
    .sort((a, b) => a.date.localeCompare(b.date));
}

// Rows with a note follow-up that has come due (on or before `todayIso`),
// as [{ contact, items }]: the longest-waiting first, then by name.
export function dueNoteFollowUps(contacts, todayIso) {
  return (contacts || [])
    .map((contact) => ({ contact, items: noteFollowUpsOf(contact).filter((f) => f.date <= todayIso) }))
    .filter((x) => x.items.length > 0)
    .sort((a, b) => a.items[0].date.localeCompare(b.items[0].date)
      || (a.contact.name || '').localeCompare(b.contact.name || ''));
}
