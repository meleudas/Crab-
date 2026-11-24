import { describe, expect, it } from 'vitest';
import { findRelativeDay, relativeDayOffset, resolveRelativeDay } from '../index.js';

describe('relativeDayOffset', () => {
  it('knows Ukrainian and English words, case/punctuation-insensitive', () => {
    expect(relativeDayOffset('сьогодні')).toBe(0);
    expect(relativeDayOffset('Вчора')).toBe(-1);
    expect(relativeDayOffset('учора,')).toBe(-1);
    expect(relativeDayOffset('позавчора')).toBe(-2);
    expect(relativeDayOffset('ЗАВТРА!')).toBe(1);
    expect(relativeDayOffset('післязавтра')).toBe(2);
    expect(relativeDayOffset('yesterday')).toBe(-1);
    expect(relativeDayOffset('кава')).toBeNull();
    expect(relativeDayOffset('')).toBeNull();
  });
});

describe('resolveRelativeDay', () => {
  it('"вчора" at 01:30 Kyiv (23:30 UTC previous day) is the previous KYIV day', () => {
    const at = '2026-11-23T23:30:00Z'; // у Києві вже 24.11 01:30
    expect(resolveRelativeDay('сьогодні', 'Europe/Kyiv', at)).toBe('2026-11-24');
    expect(resolveRelativeDay('вчора', 'Europe/Kyiv', at)).toBe('2026-11-23');
    expect(resolveRelativeDay('позавчора', 'Europe/Kyiv', at)).toBe('2026-11-22');
    // А в UTC-household це був би інший день:
    expect(resolveRelativeDay('вчора', 'UTC', at)).toBe('2026-11-22');
  });

  it('just before Kyiv midnight it is still the same day', () => {
    const at = '2026-11-23T21:59:00Z'; // 23:59 у Києві
    expect(resolveRelativeDay('сьогодні', 'Europe/Kyiv', at)).toBe('2026-11-23');
    expect(resolveRelativeDay('вчора', 'Europe/Kyiv', at)).toBe('2026-11-22');
  });

  it('crosses month and year boundaries', () => {
    expect(resolveRelativeDay('вчора', 'Europe/Kyiv', '2026-12-31T22:10:00Z')).toBe('2026-12-31');
    expect(resolveRelativeDay('сьогодні', 'Europe/Kyiv', '2026-12-31T22:10:00Z')).toBe(
      '2027-01-01',
    );
    expect(resolveRelativeDay('вчора', 'Europe/Kyiv', '2026-03-01T10:00:00Z')).toBe('2026-02-28');
  });

  it('works on DST days', () => {
    // 30.03.2026 00:30 у Києві (UTC+3) = 29.03 21:30Z
    expect(resolveRelativeDay('вчора', 'Europe/Kyiv', '2026-03-29T21:30:00Z')).toBe('2026-03-29');
    expect(resolveRelativeDay('сьогодні', 'Europe/Kyiv', '2026-10-25T01:30:00Z')).toBe(
      '2026-10-25',
    );
  });

  it('returns null for non-relative words', () => {
    expect(resolveRelativeDay('таксі', 'Europe/Kyiv', '2026-11-24T10:00:00Z')).toBeNull();
  });
});

describe('findRelativeDay', () => {
  it('finds the word inside a phrase', () => {
    expect(findRelativeDay('таксі 240 грн вчора', 'Europe/Kyiv', '2026-11-23T23:30:00Z')).toEqual({
      word: 'вчора',
      date: '2026-11-23',
    });
    expect(findRelativeDay('кава 65', 'Europe/Kyiv', '2026-11-23T23:30:00Z')).toBeNull();
  });
});
