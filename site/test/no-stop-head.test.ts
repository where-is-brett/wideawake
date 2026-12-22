// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANSWERING_ON, answeringState } from './fake-answering.ts';
import { h } from '../public/app/h.js';
import { shortTime } from '../public/app/model.js';
import { slot as sessionSlot, W10_OFF, W10_ON } from '../public/app/slots/session.js';
import { noteState, resetVisitKey } from '../public/app/visit-key.js';

// Off sessions exist only from piece 10, so the test lays the session and the closed mode over the real module; with no override set, every call is the real one.
const ov = vi.hoisted(() => ({ current: undefined as unknown, closed: undefined as unknown }));
vi.mock('../public/app/visit-key.js', async (original) => {
  const actual = await original<typeof import('../public/app/visit-key.js')>();
  return {
    ...actual,
    VisitKey: Object.freeze({ ...actual.VisitKey, current: () => (ov.current !== undefined ? ov.current : actual.VisitKey.current()) }),
    closedMode: () => (ov.closed !== undefined ? ov.closed : actual.closedMode()),
  };
});

const T0 = new Date('2026-12-03T10:00:00Z');
const FROM = '2026-12-03T10:00:00Z';
const UNTIL = '2026-12-03T22:00:00Z';
const ON = { session: 'x', mode: 'on' as const, from: FROM, until: UNTIL };
const OFF = { session: 'x', mode: 'off' as const, from: FROM, until: '-' };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(T0);
  ov.current = undefined;
  ov.closed = undefined;
  resetVisitKey();
  document.body.replaceChildren(h('main', null));
});
afterEach(() => {
  vi.useRealTimers();
  ov.current = undefined;
  ov.closed = undefined;
  resetVisitKey();
  location.hash = '';
});

/** The head for a state, drawn as the page draws it; the text the form must have, exactly. */
function drawn(mode: 'on' | 'off') {
  const state = answeringState(mode === 'off' ? { answering: { ...ANSWERING_ON, mode: 'off' } } : undefined);
  noteState(state);
  return sessionSlot.header(state as never) as HTMLElement;
}

/** The head holds text only: no control, no link, no tab stop, no role, no aria attribute on any node. */
function expectTextOnly(head: HTMLElement, text: string) {
  expect(head.textContent).toBe(text);
  expect(head.matches('button, a, [tabindex], [role]')).toBe(false);
  expect(Array.from(head.querySelectorAll('button, a, [tabindex], [role]'))).toEqual([]);
  const aria = [head, ...Array.from(head.querySelectorAll('*'))].flatMap((node) => Array.from(node.attributes).map((a) => a.name)).filter((name) => name.startsWith('aria-'));
  expect(aria).toEqual([]);
}

describe('the session head', () => {
  it('the session head holds text only, in each of its forms', () => {
    location.hash = '#/list';
    ov.current = ON;
    expectTextOnly(drawn('on'), `Answering open until ${shortTime(UNTIL, new Date())}`);

    ov.current = OFF;
    expectTextOnly(drawn('off'), 'Face ID check off');

    ov.current = undefined;
    ov.closed = 'on';
    expectTextOnly(drawn('on'), W10_ON);

    ov.closed = 'off';
    expectTextOnly(drawn('off'), W10_OFF);
  });
});
