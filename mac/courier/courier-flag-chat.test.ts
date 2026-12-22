import { statSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import { answer, body, onSession } from './answers-body.ts';
import { stage1World } from './fake-site.ts';

// The courier tells the wake a chat from a tap: a fresh message id writes spool/flag-chat as well as spool/flag.

const MSG = '0123abcd-4567-89ab-cdef-0123456789ab';
const messages = (id = MSG) =>
  `{"messages":[{"id":"${id}","item":"q-1","from":"owner","text":"hello","at":"2026-12-03T10:00:00Z","pickedUpAt":null}]}`;

type World = ReturnType<typeof stage1World>;

function withMessage(): World {
  const w = stage1World();
  w.can('GET_mac_waiting.body', '{"messages":1,"answers":0,"pendingKey":0}');
  w.can('GET_mac_messages.body', messages());
  return w;
}

function withAnswer(): World {
  const w = stage1World();
  w.can('GET_mac_waiting.body', '{"messages":0,"answers":1,"pendingKey":0}');
  w.can('GET_mac_answers.body', JSON.stringify(body([answer(0, 0, 'tap')], [onSession(0)])));
  return w;
}

const mtime = (w: World, name: string) => statSync(join(w.spool, name)).mtimeMs;
const back = (w: World, name: string) => {
  const t = new Date(Date.now() - 600_000);
  utimesSync(join(w.spool, name), t, t);
  return mtime(w, name);
};

describe('the courier writes flag-chat for a chat', { timeout: 120_000 }, () => {
  it('a fresh message writes flag-chat and flag, flag-chat first', () => {
    const w = withMessage();
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.spoolFile('flag-chat')).toBe('waiting\n');
    expect(w.spoolFile('flag')).toBe('waiting\n');
    expect(mtime(w, 'flag-chat')).toBeLessThanOrEqual(mtime(w, 'flag'));
    expect(w.field('flag')).toBe('1');
  });

  it('a fresh answer writes flag only', () => {
    const w = withAnswer();
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.spoolFile('flag')).toBe('waiting\n');
    expect(w.spoolFile('flag-chat')).toBeUndefined();
    expect(w.field('flag')).toBe('1');
  });

  it('a message already flagged writes neither again', () => {
    const w = withMessage();
    w.run();
    const chat = back(w, 'flag-chat');
    const flag = back(w, 'flag');
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.field('flag')).toBe('0');
    expect(mtime(w, 'flag-chat')).toBe(chat);
    expect(mtime(w, 'flag')).toBe(flag);
  });
});
