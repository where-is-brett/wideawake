import { describe, expect, it } from 'vitest';
import * as contract from './contract.js';
import { DEFAULT_DAY_TIME_ZONE, checkTimeZone, sessionDaysOk, siteDay } from './contract.js';

// The day's time zone is a setting: the contract holds no zone of its own, and the default is UTC.

describe('the default zone', () => {
  it('is UTC, and the contract no longer holds a fixed zone', () => {
    expect(DEFAULT_DAY_TIME_ZONE).toBe('UTC');
    expect('DAY_TIME_ZONE' in contract).toBe(false);
  });
});

describe('checkTimeZone', () => {
  it.each([
    ['UTC', 'UTC'],
    ['Pacific/Auckland', 'Pacific/Auckland'],
  ])('%s is a time zone', (zone, back) => {
    expect(checkTimeZone(zone)).toBe(back);
  });

  it.each([
    ['a zone that does not exist', 'Mars/Base'],
    ['a zone with a command after it', 'UTC; rm'],
    ['the empty text', ''],
    ['a number', 42],
    ['nothing', undefined],
    ['null', null],
    ['a path out of the zone folder', '../UTC'],
  ])('%s is refused', (_why, zone) => {
    expect(checkTimeZone(zone)).toBeNull();
  });
});

describe('siteDay takes the zone it is given', () => {
  const UTC_CASES: [string, number, string][] = [
    ['one second before midnight', Date.UTC(2026, 11, 3, 23, 59, 59), '2026-12-03'],
    ['midnight', Date.UTC(2026, 11, 4, 0, 0, 0), '2026-12-04'],
  ];
  const AUCKLAND_CASES: [string, number, string][] = [
    ['one second before midnight, summer time', Date.UTC(2026, 11, 3, 10, 59, 59), '2026-12-03'],
    ['midnight, summer time', Date.UTC(2026, 11, 3, 11, 0, 0), '2026-12-04'],
  ];

  it.each(UTC_CASES)('UTC, %s', (_why, ms, day) => {
    expect(siteDay(ms, 'UTC')).toBe(day);
  });

  it.each(AUCKLAND_CASES)('Pacific/Auckland, %s', (_why, ms, day) => {
    expect(siteDay(ms, 'Pacific/Auckland')).toBe(day);
  });

  it('an instant is two days in two zones', () => {
    // 20:30 UTC: UTC is still the 3rd. 11:30 UTC: Auckland is already the 4th.
    expect(siteDay(Date.UTC(2026, 11, 3, 20, 30, 0), 'UTC')).toBe('2026-12-03');
    expect(siteDay(Date.UTC(2026, 11, 3, 11, 30, 0), 'Pacific/Auckland')).toBe('2026-12-04');
    expect(siteDay(Date.UTC(2026, 11, 3, 11, 30, 0), 'UTC')).toBe('2026-12-03');
  });

  it('throws on a zone it is not given', () => {
    expect(() => siteDay(0, undefined as never)).toThrow('not a time zone: undefined');
  });

  it('throws on a zone that is refused', () => {
    expect(() => siteDay(0, 'Mars/Base')).toThrow('not a time zone: Mars/Base');
    expect(() => siteDay(0, 'UTC; rm')).toThrow('not a time zone: UTC; rm');
  });
});

describe('sessionDaysOk takes the zone it is given', () => {
  // 11:30 to 23:30 UTC on the 3rd: UTC days 3rd only; Auckland days 4th only (00:30 to 12:30).
  const c = { mode: 'on', from: '2026-12-03T11:30:00Z', until: '2026-12-03T23:30:00Z' };

  it('counts the session days in that zone', () => {
    // UTC: the day before the first day (the 2nd) up to the 3rd. Auckland: the 3rd up to the 4th.
    expect(sessionDaysOk(c, '2026-12-02', 'UTC')).toBe(true);
    expect(sessionDaysOk(c, '2026-12-03', 'UTC')).toBe(true);
    expect(sessionDaysOk(c, '2026-12-04', 'UTC')).toBe(false);
    expect(sessionDaysOk(c, '2026-12-02', 'Pacific/Auckland')).toBe(false);
    expect(sessionDaysOk(c, '2026-12-03', 'Pacific/Auckland')).toBe(true);
    expect(sessionDaysOk(c, '2026-12-04', 'Pacific/Auckland')).toBe(true);
    expect(sessionDaysOk(c, '2026-12-05', 'Pacific/Auckland')).toBe(false);
  });

  it('a day stamped in one zone is refused, never accepted, by the check in another that would not take it', () => {
    // The 4th is a day of a site in Auckland; a Mac checking in UTC refuses it. The 2nd is a day of a site in UTC; a Mac in Auckland refuses it.
    expect(sessionDaysOk(c, '2026-12-04', 'UTC')).toBe(false);
    expect(sessionDaysOk(c, '2026-12-02', 'Pacific/Auckland')).toBe(false);
  });

  it('a check in another zone accepts a day only when that day is a real day of the session there too', () => {
    // The 3rd is a day of the session in UTC (stamped by a UTC site) and also a day of it in Auckland: accepted by both.
    expect(sessionDaysOk(c, '2026-12-03', 'UTC')).toBe(true);
    expect(sessionDaysOk(c, '2026-12-03', 'Pacific/Auckland')).toBe(true);
    // Every day the Auckland check accepts lies inside the session's days there; none outside them is accepted.
    for (const day of ['2026-12-01', '2026-12-02', '2026-12-05']) expect(sessionDaysOk(c, day, 'Pacific/Auckland'), day).toBe(false);
  });

  it('throws, as siteDay does, with no zone or a refused one', () => {
    expect(() => sessionDaysOk(c, '2026-12-03', undefined as never)).toThrow('not a time zone: undefined');
    expect(() => sessionDaysOk(c, '2026-12-03', 'Mars/Base')).toThrow('not a time zone: Mars/Base');
  });
});
