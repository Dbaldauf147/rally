import { describe, it, expect } from 'vitest';
import { noteFollowUpsOf, dueNoteFollowUps, cleanFollowUpDate } from './reachOutFollowUps';

describe('note follow-ups', () => {
  const mike = {
    id: 'm', name: 'Mike', note: 'Moving house', noteFollowUp: '2026-12-10',
    workNote: 'Test', workNoteFollowUp: '2026-12-08',
    healthNote: '', healthNoteFollowUp: '2026-12-01',
    otherNote: 'x', otherNoteFollowUp: 'garbage',
  };

  it('lists dated notes soonest first, ignoring bad dates', () => {
    expect(noteFollowUpsOf(mike)).toEqual([
      { dateKey: 'healthNoteFollowUp', label: 'Health', text: '', date: '2026-12-01' },
      { dateKey: 'workNoteFollowUp', label: 'Work', text: 'Test', date: '2026-12-08' },
      { dateKey: 'noteFollowUp', label: "What's going on", text: 'Moving house', date: '2026-12-10' },
    ]);
    expect(noteFollowUpsOf(undefined)).toEqual([]);
    expect(cleanFollowUpDate(' 2026-01-02 ')).toBe('2026-01-02');
    expect(cleanFollowUpDate(null)).toBe('');
  });

  it('shows a follow-up from its day on, longest waiting first', () => {
    const amy = { id: 'a', name: 'Amy', otherNote: 'Trip', otherNoteFollowUp: '2026-11-30' };
    const zed = { id: 'z', name: 'Zed' };
    expect(dueNoteFollowUps([mike, amy, zed], '2026-11-29')).toEqual([]);
    const due = dueNoteFollowUps([mike, amy, zed], '2026-12-08');
    expect(due.map((x) => x.contact.name)).toEqual(['Amy', 'Mike']);
    expect(due[1].items.map((i) => i.dateKey)).toEqual(['healthNoteFollowUp', 'workNoteFollowUp']);
  });
});
