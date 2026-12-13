import { describe, it, expect } from 'vitest';
import { buildGiftEmail, giftEmailDue, giftEmailDateKey, giftEmailScheduleText } from './giftEmail';

// 2026-12-08 is a Tuesday. 13:30 UTC is 8:30 AM Eastern.
const tue830 = new Date(Date.UTC(2026, 11, 8, 13, 30));
const tue700 = new Date(Date.UTC(2026, 11, 8, 12, 0));

describe('giftEmailDue', () => {
  it('sends daily from 8 AM local, once a day', () => {
    const cfg = { enabled: true, frequency: 'daily', timezone: 'America/New_York' };
    expect(giftEmailDue(cfg, tue830)).toBe(true);
    expect(giftEmailDue(cfg, tue700)).toBe(false);
    expect(giftEmailDue({ ...cfg, lastSentDate: '2026-12-08' }, tue830)).toBe(false);
    expect(giftEmailDue({ ...cfg, lastSentDate: '2026-12-07' }, tue830)).toBe(true);
  });

  it('sends weekly only on the chosen day', () => {
    const cfg = { enabled: true, frequency: 'weekly', timezone: 'America/New_York' };
    expect(giftEmailDue({ ...cfg, sendWeekday: 2 }, tue830)).toBe(true);
    expect(giftEmailDue({ ...cfg, sendWeekday: 0 }, tue830)).toBe(false);
  });

  it('waits for the start date each year', () => {
    const cfg = { enabled: true, frequency: 'daily', timezone: 'America/New_York' };
    expect(giftEmailDue({ ...cfg, startDate: '12-08' }, tue830)).toBe(true);
    expect(giftEmailDue({ ...cfg, startDate: '12-09' }, tue830)).toBe(false);
    expect(giftEmailDue({ ...cfg, startDate: '11-15' }, tue830)).toBe(true);
    // The owner's own day counts: 02:00 UTC on Dec 9 is still Dec 8 in New York.
    const dec9utc = new Date(Date.UTC(2026, 11, 9, 2));
    expect(giftEmailDue({ ...cfg, startDate: '12-09', timezone: 'America/New_York', lastSentDate: '' }, dec9utc)).toBe(false);
    expect(giftEmailDue({ ...cfg, startDate: '12-09', timezone: 'Asia/Seoul' }, dec9utc)).toBe(true); // 11 AM Dec 9 there
  });

  it('sends every other week on the chosen day', () => {
    const cfg = { enabled: true, frequency: 'every2weeks', sendWeekday: 2, timezone: 'America/New_York' };
    expect(giftEmailDue(cfg, tue830)).toBe(true); // never sent
    expect(giftEmailDue({ ...cfg, lastSentDate: '2026-12-01' }, tue830)).toBe(false); // a week ago
    expect(giftEmailDue({ ...cfg, lastSentDate: '2026-11-24' }, tue830)).toBe(true); // two weeks ago
    expect(giftEmailDue({ ...cfg, lastSentDate: '2026-11-24', sendWeekday: 3 }, tue830)).toBe(false); // wrong day
    expect(giftEmailScheduleText({ frequency: 'every2weeks', sendWeekday: 0, startDate: '11-15' })).toBe('every other Sunday from November 15');
  });

  it('never sends when turned off', () => {
    expect(giftEmailDue({ enabled: false, frequency: 'daily' }, tue830)).toBe(false);
    expect(giftEmailDue(undefined, tue830)).toBe(false);
  });

  it('keys the day in the owner’s timezone', () => {
    expect(giftEmailDateKey(new Date(Date.UTC(2026, 11, 9, 2)), 'America/New_York')).toBe('2026-12-08');
    expect(giftEmailScheduleText({ frequency: 'weekly', sendWeekday: 0 })).toBe('every Sunday');
    expect(giftEmailScheduleText({ frequency: 'daily' })).toBe('every day');
  });
});

describe('buildGiftEmail', () => {
  const groups = [{
    eventId: 'e1', title: 'Christmas', year: 2026, date: new Date(2026, 11, 25), daysUntil: 17,
    rows: [
      { key: 'pick:main', role: 'Secret Santa pick', name: 'Milan', found: true, ideas: ['Whisky'], got: true, gift: 'Bourbon <XO>' },
      { key: 'pick:kids', role: 'Secret Santa pick — Kids', name: null, found: false, ideas: [], got: false, gift: '' },
      { key: 'person:sally', role: 'Mom', name: 'Sally', found: true, ideas: ['Tea https://x.com/t'], got: false, gift: '' },
      { key: 'person:yejoon', role: 'Also buying for', name: 'Yejoon', found: false, ideas: [], got: false, gift: '' },
    ],
  }];

  it('says nothing when there is nothing to send', () => {
    expect(buildGiftEmail([])).toBeNull();
    expect(buildGiftEmail(undefined)).toBeNull();
  });

  it('counts what is left and lists each person', () => {
    const { subject, html } = buildGiftEmail(groups, { appUrl: 'https://app', schedule: 'every Sunday' });
    expect(subject).toBe('🎁 Gift list: 2 still to buy (1 of 3 done)');
    expect(html).toContain('1 of 3 bought');
    expect(html).toContain('Bourbon &lt;XO&gt;');
    expect(html).toContain('✓ Got it');
    expect(html).toContain('href="https://x.com/t"');
    expect(html).toContain('Not on your Friends page');
    expect(html).toContain('https://app/event/e1');
    expect(html).toContain('Sent every Sunday');
  });

  it('celebrates a finished list', () => {
    const done = [{ ...groups[0], rows: groups[0].rows.map((r) => ({ ...r, got: !!r.name })) }];
    expect(buildGiftEmail(done).subject).toBe('🎁 Gift list: all 3 bought');
  });
});
