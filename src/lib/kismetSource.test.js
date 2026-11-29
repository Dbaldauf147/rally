import { describe, it, expect } from 'vitest';
import { isFromKismet, kismetLink, kismetNote, KISMET_URL } from './kismetSource.js';

describe('kismetSource', () => {
  const ev = { source: 'kismet', kismet: { board: 'kismet-crew', eventId: 'ev1', year: 2027 } };

  it('recognises only events Kismet created', () => {
    expect(isFromKismet(ev)).toBe(true);
    expect(isFromKismet({ source: 'wealth-architect' })).toBe(false);
    expect(isFromKismet({})).toBe(false);
    expect(isFromKismet(null)).toBe(false);
  });

  it('links to the board the event came from', () => {
    expect(kismetLink(ev)).toBe(`${KISMET_URL}/?board=kismet-crew`);
  });

  it('falls back to the app when the board is unknown', () => {
    expect(kismetLink({ source: 'kismet' })).toBe(`${KISMET_URL}/`);
  });

  it("can't be steered off Kismet by a stored board code", () => {
    expect(kismetLink({ source: 'kismet', kismet: { board: '"><script>x//evil.test' } }))
      .toBe(`${KISMET_URL}/?board=scriptxeviltest`);
  });

  it('has no link or note for other events', () => {
    expect(kismetLink({ title: 'Dinner' })).toBeNull();
    expect(kismetNote({ title: 'Dinner' })).toBe('');
  });

  it('says where to edit it', () => {
    expect(kismetNote(ev)).toContain('board “kismet-crew”');
    expect(kismetNote(ev)).toContain('change them here or there');
  });
});
