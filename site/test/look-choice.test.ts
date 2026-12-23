// @vitest-environment happy-dom
// The frozen list of themes and the one word the phone remembers.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readChoice, writeChoice } from '../public/app/look/choice.js';
import { CHOICES, DEFAULT_THEME, THEMES, TODAY, themeOf } from '../public/app/look/themes.js';

const SET = ['quay', 'today'];
const harbour = { id: DEFAULT_THEME, name: 'Harbour', bar: { light: '#ffffff', dark: '#000000' } };
const quay = { id: 'quay', name: 'Quay', bar: { light: '#eeeeee', dark: '#111111' } };
const refuse = () => {
  throw new Error('refused');
};

beforeEach(() => localStorage.clear());
afterEach(() => vi.unstubAllGlobals());

describe('the remembered choice', () => {
  it('stores one word from the set under `look` and reads it back', () => {
    expect(readChoice(SET)).toBeNull();
    expect(writeChoice('quay', SET)).toBe(true);
    expect(localStorage.length).toBe(1);
    expect(localStorage.getItem('look')).toBe('quay');
    expect(readChoice(SET)).toBe('quay');
    expect(writeChoice('elsewhere', SET)).toBe(false);
    expect(localStorage.getItem('look')).toBe('quay');
  });

  it('takes today and not harbour with the default choices', () => {
    expect(writeChoice('today')).toBe(true);
    expect(readChoice()).toBe('today');
    expect(writeChoice('harbour')).toBe(false);
    expect(localStorage.getItem('look')).toBe('today');
  });

  it('never writes on a read', () => {
    expect(readChoice(SET)).toBeNull();
    expect(readChoice()).toBeNull();
    expect(localStorage.length).toBe(0);
  });

  it.each([
    ['a word that is gone', 'gone'],
    ['a word in other letters', 'QUAY'],
    ['the empty text', ''],
    ['10,000 characters', 'q'.repeat(10_000)],
  ])('reads %s as no choice and leaves it where it is', (_, stored) => {
    localStorage.setItem('look', stored);
    expect(readChoice(SET)).toBeNull();
    expect(localStorage.getItem('look')).toBe(stored);
  });

  it('reads as no choice when getItem throws', () => {
    vi.stubGlobal('localStorage', { getItem: refuse, setItem: () => {} });
    expect(readChoice(SET)).toBeNull();
  });

  it('says false when setItem throws', () => {
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: refuse });
    expect(writeChoice('quay', SET)).toBe(false);
  });

  it('gives null and false when reaching the storage itself throws', () => {
    const before = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')!;
    Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: refuse });
    try {
      expect(readChoice(SET)).toBeNull();
      expect(writeChoice('quay', SET)).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'localStorage', before);
    }
  });
});

describe('the list of themes', () => {
  it('is frozen, and the only choice is today', () => {
    expect(Object.isFrozen(THEMES)).toBe(true);
    expect(Object.isFrozen(CHOICES)).toBe(true);
    expect(CHOICES).toEqual(['today']);
  });

  it('gives the theme with the id, and the default theme for no id', () => {
    expect(themeOf('quay', [harbour, quay])).toBe(quay);
    expect(themeOf(null, [harbour, quay])).toBe(harbour);
  });

  it('gives the default theme for an id that is gone', () => {
    expect(themeOf('gone', [harbour, quay])).toBe(harbour);
  });

  it('gives null for an id that is gone when the default is not in the list', () => {
    expect(themeOf('gone', [quay])).toBeNull();
  });

  it('gives null for no id while the list is empty', () => {
    expect(themeOf(null)).toBeNull();
  });
});

describe('the default theme', () => {
  it('is named by no other source file of the site', () => {
    const word = new RegExp(`\\b${DEFAULT_THEME}\\b`, 'i');
    const files = ['public/app', 'src'].flatMap((dir) => {
      const root = join(__dirname, '..', dir);
      return (readdirSync(root, { recursive: true }) as string[])
        .filter((name) => /\.(js|ts|css|html)$/.test(name))
        .map((name) => join(root, name));
    });
    const list = join(__dirname, '..', 'public', 'app', 'look', 'themes.js');
    expect(files).toContain(list);
    expect(files.length).toBeGreaterThan(20);
    expect(files.filter((file) => file !== list && word.test(readFileSync(file, 'utf8')))).toEqual([]);
  });

  it('is a theme the page knows: a plain word while the list is empty, sharp with the first theme', () => {
    if (THEMES.length === 0) {
      expect(DEFAULT_THEME).toMatch(/^[a-z]+$/);
      expect(DEFAULT_THEME).not.toBe(TODAY);
    } else {
      expect(THEMES.map((t) => t.id)).toContain(DEFAULT_THEME);
    }
  });
});
