import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { answer, answerId, body, offSession, onSession } from './answers-body.ts';
import { runZsh } from './harness.ts';
import { exampleDisplay } from '../../format/example-display.ts';
import { KEY, KEY_ID, SLEEPING_PLUTIL, stage1World } from './fake-site.ts';

// The run at stage 1: the waiting reply behind a header, and answer receipts in the outbox. Nothing here reaches a network.

const MSG = '0123abcd-4567-89ab-cdef-0123456789ab';
const REPLY = '1700000000002-0123abcd-reply.json';
const OUTCOME = '1700000000001-0123abcd-outcome.json';
const LANDED = { id: answerId(0), state: 'landed', commit: 'd'.repeat(40), reason: null };
const outcome = (...receipts: object[]) => JSON.stringify({ receipts });
const one = () => outcome(LANDED);
const messages = (text = 'hello', id = MSG) =>
  `{"messages":[{"id":"${id}","item":"q-1","from":"owner","text":${JSON.stringify(text)},"at":"2026-12-03T10:00:00Z","pickedUpAt":null}]}`;
const names = (dir: string) => (existsSync(dir) ? readdirSync(dir).sort() : []);

describe('with Part A\'s waiting reply it is Part A\'s courier', { timeout: 120_000 }, () => {
  it('the same calls in the same order, the header on the waiting call only, and nothing new', () => {
    const w = stage1World();
    w.display(exampleDisplay);
    w.outbox(REPLY, '{"item":"q-1","text":"hello"}');
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.sent()).toEqual(['PUT display', 'POST replies', 'GET waiting']);
    expect(w.headers().filter((h) => h.includes('Wideawake-Courier'))).toEqual(['GET waiting Wideawake-Courier: 2']);
    expect(w.calls()[2]).toContain('--max-filesize 4096');
    expect(w.spoolFile('answers.json')).toBeUndefined();
    expect(w.spoolFile('pending-key.json')).toBeUndefined();
    expect(w.field('answers')).toBe('none');
    expect(w.field('held')).toBe('0');
    expect(w.field('pending')).toBe('none');
    expect(w.field('waiting')).toBe('0');
  });
});

describe('asleep while the settings are off', { timeout: 120_000 }, () => {
  it('a reply with both at 0 calls neither route and writes no new file', () => {
    const w = stage1World();
    w.can('GET_mac_waiting.body', '{"messages":0,"answers":0,"pendingKey":0}');
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.sent()).toEqual(['GET waiting']);
    expect(w.sent().some((c) => c.includes('answers') || c.includes('pending-key'))).toBe(false);
    expect(names(w.spool)).toEqual(['inbox.json', 'outbox']);
    expect(names(w.state)).toEqual(['.wait', '.wait-code']);
    expect(w.field('waiting')).toBe('0');
    expect(w.field('answers')).toBe('0');
    expect(w.field('held')).toBe('0');
    expect(w.field('pending')).toBe('0');
  });
});

describe('a waiting reply that is not taken logs the defaults', { timeout: 120_000 }, () => {
  it('a waiting 503', () => {
    const w = stage1World();
    w.can('GET_mac_waiting.code', '503');
    w.run();
    expect(w.field('waiting')).toBe('error:503');
    expect(w.field('answers')).toBe('none');
    expect(w.field('held')).toBe('0');
    expect(w.field('pending')).toBe('none');
  });

  it('a misshapen reply is not taken, and nothing is fetched', () => {
    const w = stage1World();
    w.can('GET_mac_waiting.body', '{"messages":0,"answers":0}');
    w.run();
    expect(w.field('waiting')).toBe('error:shape');
    expect(w.sent()).toEqual(['GET waiting']);
    expect(w.field('answers')).toBe('none');
  });
});

describe('a large count does not stop chat pickup', { timeout: 120_000 }, () => {
  it.each(['123456789', '9999999999999999999', '18446744073709551615'])('answers %s', (count) => {
    const w = stage1World();
    w.can('GET_mac_waiting.body', `{"messages":1,"answers":${count},"pendingKey":0}`);
    w.can('GET_mac_messages.body', messages());
    w.can('GET_mac_answers.code', '503');
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.sent()).toEqual(['GET waiting', 'GET messages', 'GET answers']);
    expect(w.spoolFile('inbox.json')).toContain(MSG);
    expect(w.spoolFile('flag')).toBe('waiting\n');
    expect(w.field('waiting')).toBe('1');
    expect(w.field('flag')).toBe('1');
    expect(w.field('answers')).toBe('error:503');
  });

  it('a messages count of 19 digits writes nothing to standard error', () => {
    const w = stage1World();
    w.can('GET_mac_waiting.body', '{"messages":9999999999999999999,"answers":0,"pendingKey":0}');
    w.can('GET_mac_messages.body', messages());
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.sent()).toEqual(['GET waiting', 'GET messages']);
    expect(w.spoolFile('inbox.json')).toContain(MSG);
    expect(w.field('waiting')).toBe('1');
  });
});

describe('answer receipts go out', { timeout: 120_000 }, () => {
  it('an outcome file is posted to answer-receipts as JSON, and removed on 200', () => {
    const w = stage1World();
    w.outbox(OUTCOME, one());
    w.run();
    expect(w.sent()).toEqual(['POST answer-receipts', 'GET waiting']);
    expect(w.headers()).toContain('POST answer-receipts Content-Type: application/json');
    expect(w.logFile('bodies.log')).toContain(`"state":"landed"`);
    expect(w.outboxNames()).toEqual([]);
    expect(w.field('outbox')).toBe('1/0/0');
  });

  it('it is kept on 503, and posted again the next run', () => {
    const w = stage1World();
    w.outbox(OUTCOME, one());
    w.can('POST_mac_answer-receipts.code', '503');
    w.run();
    expect(w.outboxNames()).toEqual([OUTCOME]);
    expect(w.field('outbox')).toBe('0/1/0');
    w.can('POST_mac_answer-receipts.code', '200');
    w.run();
    expect(w.count('POST answer-receipts')).toBe(2);
    expect(w.outboxNames()).toEqual([]);
  });

  it('a landed receipt with no commit is dropped and never posted', () => {
    const w = stage1World();
    w.outbox(OUTCOME, outcome({ ...LANDED, commit: null }));
    w.run();
    expect(w.count('POST answer-receipts')).toBe(0);
    expect(w.outboxNames()).toEqual([]);
    expect(w.field('outbox')).toBe('0/0/1');
  });
});

describe('an outcome file meets a 404', { timeout: 120_000 }, () => {
  it('is posted once and dropped, and the run goes on', () => {
    const w = stage1World();
    w.outbox(OUTCOME, one());
    w.can('POST_mac_answer-receipts.code', '404');
    w.run();
    expect(w.count('POST answer-receipts')).toBe(1);
    expect(w.outboxNames()).toEqual([]);
    expect(w.field('outbox')).toBe('0/0/1');
    expect(w.field('ostatus')).toBe('404');
    expect(w.sent()).toContain('GET waiting');
  });
});

describe('an outcome file meets each status', { timeout: 120_000 }, () => {
  it.each(['400', '409', '413', '422'])('%s drops it, as 404 does', (code) => {
    const w = stage1World();
    w.outbox(OUTCOME, one());
    w.can('POST_mac_answer-receipts.code', code);
    w.run();
    expect(w.count('POST answer-receipts')).toBe(1);
    expect(w.outboxNames()).toEqual([]);
    expect(w.field('outbox')).toBe('0/0/1');
    expect(w.field('ostatus')).toBe(code);
    expect(w.sent()).toContain('GET waiting');
  });

  it.each(['401', '403', '429'])('%s keeps it and stops the run before the waiting call', (code) => {
    const w = stage1World();
    w.outbox(OUTCOME, one());
    w.can('POST_mac_answer-receipts.code', code);
    w.run();
    expect(w.count('POST answer-receipts')).toBe(1);
    expect(w.outboxNames()).toEqual([OUTCOME]);
    expect(w.field('outbox')).toBe('0/1/0');
    expect(w.field('ostatus')).toBe(code);
    expect(w.sent()).not.toContain('GET waiting');
  });

  it.each(['408', '418', '500', '503', '000'])('%s keeps it, and the files after it, and the run goes on', (code) => {
    const w = stage1World();
    w.outbox(OUTCOME, one());
    w.outbox(REPLY, '{"item":"q-1","text":"hello"}');
    w.can('POST_mac_answer-receipts.code', code);
    w.run();
    expect(w.count('POST answer-receipts')).toBe(1);
    expect(w.count('POST replies')).toBe(0);
    expect(w.outboxNames()).toEqual([OUTCOME, REPLY]);
    expect(w.field('outbox')).toBe('0/2/0');
    expect(w.sent()).toContain('GET waiting');
  });
});

describe('an outcome file stopped by the clock is kept', { timeout: 120_000 }, () => {
  it('is kept and named in late-outbox, then posted by the next run', () => {
    const w = stage1World();
    const fifty = outcome(...Array.from({ length: 50 }, (_, i) => ({ ...LANDED, id: answerId(i) })));
    w.outbox(OUTCOME, fifty);
    w.runAs({ display: 2, body: 2 }, { plutil: SLEEPING_PLUTIL });
    expect(w.outboxNames()).toEqual([OUTCOME]);
    expect(w.field('outbox')).toBe('0/1/0');
    expect(w.count('POST answer-receipts')).toBe(0);
    expect(w.stateFile('late-outbox')).toBe(`${OUTCOME} 1`);
    w.runAs('lifted');
    expect(w.count('POST answer-receipts')).toBe(1);
    expect(w.outboxNames()).toEqual([]);
    expect(w.field('outbox')).toBe('1/0/0');
    expect(w.stateFile('late-outbox')).toBeUndefined();
  }, 180_000);
});

describe('a waiting reply the clock stops', { timeout: 120_000 }, () => {
  it('is logged waiting=error:late, and nothing more is done that run', () => {
    const w = stage1World();
    w.can('GET_mac_waiting.body', '{"messages":1,"answers":0,"pendingKey":0}');
    w.can('GET_mac_messages.body', messages());
    w.runAs({ display: 1, body: 1 }, { plutil: '#!/bin/sh\nsleep 1.2\nexec /usr/bin/plutil "$@"\n' });
    expect(w.field('waiting')).toBe('error:late');
    expect(w.sent()).toEqual(['GET waiting']);
    expect(w.spoolFile('inbox.json')).toBeUndefined();
    expect(w.field('answers')).toBe('none');
  });
});

describe('the new state files are links or nothing', { timeout: 120_000 }, () => {
  it.each(['.answers', '.held', '.pending'])('a link at state/%s stops the run before any call', (name) => {
    const w = stage1World();
    w.display();
    const target = join(w.root, 'target');
    writeFileSync(target, 'keep');
    symlinkSync(target, join(w.state, name));
    w.run();
    expect(w.field('waiting')).toBe('error:link');
    expect(w.sent()).toEqual([]);
  });
});

// ---- the run's answers ------------------------------------------------------------------------

const AHEAD = '2999-12-31';
const siteToday = () =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Auckland', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const text = (o: object) => JSON.stringify(o);
type World = ReturnType<typeof stage1World>;

/** A world whose waiting reply says `count` answers are kept, and whose answers call gives `bodyText`. */
function withAnswers(count: number | string, bodyText: string | null, pre?: string): World {
  const w = stage1World({ extraSettings: ['zone=Pacific/Auckland'] });
  w.can('GET_mac_waiting.body', `{"messages":0,"answers":${count},"pendingKey":0}`);
  if (bodyText !== null) w.can('GET_mac_answers.body', bodyText);
  if (pre !== undefined) writeFileSync(join(w.spool, 'answers.json'), pre);
  return w;
}
const flaggedIds = (w: World) => (w.stateFile('flagged') ?? '').split('\n').filter((l) => l !== '').sort();
const spoolBody = (w: World) => JSON.parse(w.spoolFile('answers.json')!);
const spoolBodyCount = (w: World) => spoolBody(w).answers.length;
const PRE = text(body([answer(7, 7, 'tap')], [onSession(7)]));
const TWO = text(body([answer(0, 0, 'tap'), answer(1, 1, 'tap-off')], [onSession(0), offSession(1)]));
const workingCopies = (w: World) => names(w.state).filter((n) => n === '.answers' || n === '.held');

describe('answers are fetched and delivered as soon as they are kept', { timeout: 120_000 }, () => {
  it('delivers the body as it came, flags both ids once, and logs the count', () => {
    const w = withAnswers(2, TWO);
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.sent()).toEqual(['GET waiting', 'GET answers']);
    expect(w.calls()[1]).toContain('--max-filesize 1048576');
    expect(w.spoolFile('answers.json')).toBe(TWO);
    expect(w.spoolFile('flag')).toBe('waiting\n');
    expect(flaggedIds(w)).toEqual([answerId(0), answerId(1)]);
    expect(w.field('answers')).toBe('2');
    expect(w.field('held')).toBe('0');
    expect(w.field('flag')).toBe('1');
    expect(w.logText().trimEnd().split('\n')).toHaveLength(1);
    w.run();
    expect(w.field('flag')).toBe('0');
    expect(w.field('answers')).toBe('2');
    expect(flaggedIds(w)).toEqual([answerId(0), answerId(1)]);
  });

  it("today, in the site's zone, is carried", () => {
    const w = withAnswers(1, text(body([answer(0, 0, 'tap', siteToday())], [onSession(0)])));
    w.run();
    expect(spoolBody(w).answers).toHaveLength(1);
    expect(w.field('answers')).toBe('1');
    expect(w.field('held')).toBe('0');
  });
});

describe('an answer dated ahead is held, and its session only when no carried answer names it', { timeout: 120_000 }, () => {
  const a0 = answer(0, 0, 'tap');
  const a2 = answer(2, 0, 'confirmed');
  const heldBody = (day: string) => text(body([a0, answer(1, 1, 'tap-off', day), a2], [offSession(1), onSession(0)]));

  it('leaves the held answer and its own session out, then carries them once the day comes', () => {
    const w = withAnswers(3, heldBody(AHEAD));
    w.run();
    expect(spoolBody(w)).toEqual(body([a0, a2], [onSession(0)]));
    expect(w.field('answers')).toBe('2');
    expect(w.field('held')).toBe('1');
    expect(flaggedIds(w)).toEqual([answerId(0), answerId(2)]);
    expect(w.spoolFile('flag')).toBe('waiting\n');
    w.can('GET_mac_answers.body', heldBody('2000-01-02'));
    w.run();
    expect(spoolBody(w)).toEqual(body([a0, answer(1, 1, 'tap-off', '2000-01-02'), a2], [offSession(1), onSession(0)]));
    expect(w.field('answers')).toBe('3');
    expect(w.field('held')).toBe('0');
    expect(w.field('flag')).toBe('1');
    expect(flaggedIds(w)).toEqual([answerId(0), answerId(1), answerId(2)]);
  });

  it('a shared session stays with the carried answer', () => {
    const w = withAnswers(2, text(body([answer(0, 0, 'tap'), answer(1, 0, 'confirmed', AHEAD)], [onSession(0)])));
    w.run();
    expect(spoolBody(w)).toEqual(body([answer(0, 0, 'tap')], [onSession(0)]));
    expect(w.field('answers')).toBe('1');
    expect(w.field('held')).toBe('1');
    expect(flaggedIds(w)).toEqual([answerId(0)]);
  });

  it('holds two answers and two sessions, the highest index first', () => {
    const answers = [answer(0, 0, 'tap', AHEAD), answer(1, 1, 'tap-off'), answer(2, 2, 'tap', AHEAD), answer(3, 3, 'tap-off')];
    const w = withAnswers(4, text(body(answers, [onSession(0), offSession(1), onSession(2), offSession(3)])));
    w.run();
    expect(spoolBody(w)).toEqual(body([answers[1], answers[3]], [offSession(1), offSession(3)]));
    expect(w.field('answers')).toBe('2');
    expect(w.field('held')).toBe('2');
  });

  it('every answer ahead leaves the file as it was, and raises no flag', () => {
    const w = withAnswers(2, text(body([answer(0, 0, 'tap', AHEAD), answer(1, 1, 'tap-off', AHEAD)], [onSession(0), offSession(1)])), PRE);
    w.run();
    expect(w.spoolFile('answers.json')).toBe(PRE);
    expect(w.field('answers')).toBe('0');
    expect(w.field('held')).toBe('2');
    expect(w.field('flag')).toBe('0');
    expect(w.spoolFile('flag')).toBeUndefined();
    expect(flaggedIds(w)).toEqual([]);
  });
});

describe('a signature is never lost from this Mac', { timeout: 120_000 }, () => {
  it('a count of 0 never empties the file, and fetches nothing', () => {
    const w = withAnswers(0, null, PRE);
    w.run();
    expect(w.spoolFile('answers.json')).toBe(PRE);
    expect(w.sent()).toEqual(['GET waiting']);
    expect(w.field('answers')).toBe('0');
  });

  it('a body with no answers is never delivered, whatever the count said', () => {
    const w = withAnswers(3, '{"answers":[],"sessions":[]}', PRE);
    w.run();
    expect(w.spoolFile('answers.json')).toBe(PRE);
    expect(w.field('answers')).toBe('empty');
    expect(w.field('flag')).toBe('0');
    expect(w.spoolFile('flag')).toBeUndefined();
  });

  it('a misshapen body is not carried', () => {
    const bad = { ...answer(0, 0, 'tap'), id: answerId(0).toLowerCase() };
    const w = withAnswers(1, text(body([bad], [onSession(0)])), PRE);
    w.run();
    expect(w.spoolFile('answers.json')).toBe(PRE);
    expect(w.field('answers')).toBe('refused:answers[0].id:shape');
    expect(w.field('flag')).toBe('0');
  });

  it('a body the clock stops is not carried, and is asked for again', () => {
    const w = withAnswers(2, TWO, PRE);
    w.runAs({ display: 2, body: 2 }, { plutil: '#!/bin/sh\ncase " $* " in *" sessions "*) sleep 3 ;; esac\nexec /usr/bin/plutil "$@"\n' });
    expect(w.spoolFile('answers.json')).toBe(PRE);
    expect(w.field('answers')).toMatch(/^refused:.*:late$/);
    w.runAs('lifted');
    expect(w.spoolFile('answers.json')).toBe(TWO);
  });
});

describe('the answers route off, and in error', { timeout: 120_000 }, () => {
  it('a 404 is nothing to do', () => {
    const w = withAnswers(2, null, PRE);
    w.can('GET_mac_answers.code', '404');
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.field('answers')).toBe('off');
    expect(w.spoolFile('answers.json')).toBe(PRE);
    expect(w.field('waiting')).toBe('0');
    expect(workingCopies(w)).toEqual([]);
  });

  it('a 503 is an error, and nothing is written', () => {
    const w = withAnswers(2, TWO, PRE);
    w.can('GET_mac_answers.code', '503');
    w.run();
    expect(w.field('answers')).toBe('error:503');
    expect(w.spoolFile('answers.json')).toBe(PRE);
    expect(w.spoolFile('flag')).toBeUndefined();
  });

  it.each(['401', '403', '429'])('%s stops the run, and the log still says so', (code) => {
    const w = withAnswers(2, TWO, PRE);
    w.can('GET_mac_answers.code', code);
    w.run();
    expect(w.field('answers')).toBe(`error:${code}`);
    expect(w.spoolFile('answers.json')).toBe(PRE);
    expect(w.logText().trimEnd().split('\n')).toHaveLength(1);
  });
});

describe('the working copies are gone', { timeout: 120_000 }, () => {
  it('after a run that fetched, held and delivered', () => {
    const w = withAnswers(2, text(body([answer(0, 0, 'tap'), answer(1, 1, 'tap-off', AHEAD)], [onSession(0), offSession(1)])));
    w.run();
    expect(w.field('held')).toBe('1');
    expect(w.spoolFile('answers.json')).toBeDefined();
    expect(workingCopies(w)).toEqual([]);
  });

  it('after a refusal', () => {
    const w = withAnswers(1, '{"answers":[],"sessions":[1]}');
    w.run();
    expect(w.field('answers')).toMatch(/^refused:/);
    expect(workingCopies(w)).toEqual([]);
  });
});

describe('a link at the answers places', { timeout: 120_000 }, () => {
  const linked = (place: 'spool/answers.json' | 'state/.answers' | 'state/.held') => {
    const w = withAnswers(2, text(body([answer(0, 0, 'tap'), answer(1, 1, 'tap-off', AHEAD)], [onSession(0), offSession(1)])));
    const target = join(w.root, 'target');
    writeFileSync(target, 'keep');
    symlinkSync(target, join(w.base, place));
    return { w, target };
  };

  it('the same run without a link does write', () => {
    const w = withAnswers(2, TWO);
    w.run();
    expect(w.spoolFile('answers.json')).toBe(TWO);
  });

  it('a link at spool/answers.json is not written through', () => {
    const { w, target } = linked('spool/answers.json');
    w.run();
    expect(readFileSync(target, 'utf8')).toBe('keep');
    expect(w.field('answers')).toBe('error:link');
    expect(w.field('flag')).toBe('0');
  });

  it.each(['state/.answers', 'state/.held'] as const)('a link at %s stops the run before any call', (place) => {
    const { w, target } = linked(place);
    w.run();
    expect(readFileSync(target, 'utf8')).toBe('keep');
    expect(w.field('waiting')).toBe('error:link');
    expect(w.sent()).toEqual([]);
  });

  it('a link planted at state/.answers while the call runs is not written through', () => {
    const w = withAnswers(2, TWO, PRE);
    const target = join(w.root, 'target');
    writeFileSync(target, 'keep');
    w.can('hook_GET_mac_answers.sh', `rm -f .answers\nln -s '${target}' .answers\n`);
    w.run();
    expect(readFileSync(target, 'utf8')).toBe('keep');
    expect(w.field('answers')).toBe('refused:answers:link');
    expect(w.spoolFile('answers.json')).toBe(PRE);
    expect(workingCopies(w)).toEqual([]);
  });

  it('a link planted at state/.held while the call runs is not written through', () => {
    const w = withAnswers(2, text(body([answer(0, 0, 'tap'), answer(1, 1, 'tap-off', AHEAD)], [onSession(0), offSession(1)])), PRE);
    const target = join(w.root, 'target');
    writeFileSync(target, 'keep');
    w.can('hook_GET_mac_answers.sh', `ln -s '${target}' .held\n`);
    w.run();
    expect(readFileSync(target, 'utf8')).toBe('keep');
    expect(w.field('answers')).toBe('error:link');
    expect(w.spoolFile('answers.json')).toBe(PRE);
    expect(workingCopies(w)).toEqual([]);
  });
});

describe('shell text in an answer is data', { timeout: 120_000 }, () => {
  it('is delivered as it is, carried or held-around, and nothing runs', () => {
    const w = withAnswers(0, null);
    const marker = join(w.root, 'marker');
    const hostile = `$(touch ${marker})\n\`touch ${marker}\`\n"'; touch ${marker}`;
    const carried = { ...answer(0, 0, 'tap'), text: hostile };
    const b = text(body([carried], [onSession(0)]));
    w.can('GET_mac_waiting.body', '{"messages":0,"answers":1,"pendingKey":0}');
    w.can('GET_mac_answers.body', b);
    w.run();
    expect(w.spoolFile('answers.json')).toBe(b);
    expect(existsSync(marker)).toBe(false);
    expect(w.logText().trimEnd().split('\n')).toHaveLength(1);
    const held = text(body([carried, answer(1, 1, 'tap-off', AHEAD)], [onSession(0), offSession(1)]));
    w.can('GET_mac_waiting.body', '{"messages":0,"answers":2,"pendingKey":0}');
    w.can('GET_mac_answers.body', held);
    w.run();
    expect(spoolBody(w)).toEqual(body([carried], [onSession(0)]));
    expect(existsSync(marker)).toBe(false);
    expect(w.logText().trimEnd().split('\n')).toHaveLength(2);
  });
});

describe('the key goes only on standard input, and no temp file', { timeout: 120_000 }, () => {
  it('a full run with answers, a held answer and an outcome', () => {
    const w = withAnswers(2, text(body([answer(0, 0, 'tap'), answer(1, 1, 'tap-off', AHEAD)], [onSession(0), offSession(1)])));
    w.outbox(OUTCOME, one());
    const clean = join(w.root, 'tmp');
    mkdirSync(clean);
    const r = w.run({ TMPDIR: clean, TMPPREFIX: join(clean, 'zsh') });
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.sent()).toEqual(['POST answer-receipts', 'GET waiting', 'GET answers']);
    expect(w.field('held')).toBe('1');
    expect(spoolBodyCount(w)).toBe(1);
    expect(names(clean)).toEqual([]);
    const args = w.logFile('args.log');
    expect(args).not.toContain(KEY);
    expect(args).not.toContain(KEY_ID);
    expect(args).not.toContain('a'.repeat(32));
    expect(readFileSync(join(import.meta.dirname, 'courier'), 'utf8')).not.toContain('<<');
  });
});

// ---- later cases 1 ------------------------------------------------------------------------------

/**
 * One run of the courier whose clock reads `iso`: a driver sources the copy and shadows `strftime`, so every epoch the run formats is moved
 * by the same offset, from the real now to `iso`. A day the run takes from `EPOCHSECONDS`, in whatever zone, is the day at `iso`.
 */
function runAtUtc(w: World, iso: string) {
  const driver = join(w.root, 'clock.zsh');
  writeFileSync(
    driver,
    [
      `source '${w.copy}'`,
      `FAKE_OFF=$(( ${Date.parse(iso) / 1000} - EPOCHSECONDS ))`,
      'strftime() {',
      '  local -a a=("$@")',
      '  a[-1]=$(( a[-1] + FAKE_OFF ))',
      '  builtin strftime "${a[@]}"',
      '}',
      'run',
      '',
    ].join('\n'),
  );
  return runZsh(driver, [], { path: w.path, home: w.home, cwd: w.root });
}
const siteDayAt = (iso: string) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Auckland', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(iso));
// A day moved by whole calendar days: the date is rebuilt from its parts, never by adding seconds.
const shiftDay = (day: string, by: number) => {
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1, d + by)).toISOString().slice(0, 10);
};

describe('the day an answer is held against is the run\'s own day in the site\'s zone', { timeout: 120_000 }, () => {
  it.each([
    ['09:20 UTC, evening in the site\'s zone', '2026-12-03T09:20:00Z', '2026-12-03'],
    ['14:30 UTC, after midnight in the site\'s zone', '2026-12-03T14:30:00Z', '2026-12-04'],
    ['10:59 UTC, the last minute before midnight in the site\'s zone', '2026-12-03T10:59:00Z', '2026-12-03'],
    ['11:59 UTC, the first hour of the next day in the site\'s zone', '2026-12-03T11:59:00Z', '2026-12-04'],
  ])('%s', (_why, iso, today) => {
    expect(siteDayAt(iso)).toBe(today);
    const yesterday = shiftDay(today, -1);
    const tomorrow = shiftDay(today, 1);
    const answers = [answer(0, 0, 'tap', yesterday), answer(1, 1, 'tap-off', today), answer(2, 2, 'confirmed', tomorrow)];
    const w = withAnswers(3, text(body(answers, [onSession(0), offSession(1), onSession(2)])));
    const r = runAtUtc(w, iso);
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.field('answers')).toBe('2');
    expect(w.field('held')).toBe('1');
    expect(spoolBody(w)).toEqual(body([answers[0], answers[1]], [onSession(0), offSession(1)]));
    expect(flaggedIds(w)).toEqual([answerId(0), answerId(1)]);
  });

  it('the answer dated tomorrow is carried the day after, at the same hour', () => {
    const answers = [answer(0, 0, 'tap', '2026-12-03'), answer(1, 1, 'tap-off', '2026-12-04')];
    const w = withAnswers(2, text(body(answers, [onSession(0), offSession(1)])));
    const first = runAtUtc(w, '2026-12-03T09:20:00Z');
    expect(first).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.field('held')).toBe('1');
    expect(w.field('answers')).toBe('1');
    expect(spoolBody(w).answers).toHaveLength(1);
    const second = runAtUtc(w, '2026-12-04T09:20:00Z');
    expect(second).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.field('held')).toBe('0');
    expect(w.field('answers')).toBe('2');
    expect(spoolBody(w).answers).toHaveLength(2);
  });
});

describe('what is left of a run that did not finish is cleared', { timeout: 120_000 }, () => {
  it('a stale .answers and .held are gone after a run with a count of 0', () => {
    const w = withAnswers(0, null, PRE);
    writeFileSync(join(w.state, '.answers'), 'stale');
    writeFileSync(join(w.state, '.held'), 'stale');
    w.run();
    expect(workingCopies(w)).toEqual([]);
    expect(w.spoolFile('answers.json')).toBe(PRE);
    expect(w.field('answers')).toBe('0');
  });

  it('and after a run with Part A\'s reply', () => {
    const w = stage1World();
    writeFileSync(join(w.state, '.answers'), 'stale');
    writeFileSync(join(w.state, '.held'), 'stale');
    w.run();
    expect(workingCopies(w)).toEqual([]);
  });
});

describe('a link at the flag places, planted while the call runs', { timeout: 120_000 }, () => {
  const planted = (hook: (target: string) => string) => {
    const w = withAnswers(2, TWO);
    const target = join(w.root, 'target');
    writeFileSync(target, 'keep');
    w.can('hook_GET_mac_answers.sh', hook(target));
    w.run();
    return { w, target };
  };

  it('spool/flag is not written through', () => {
    const { w, target } = planted((t) => `ln -s '${t}' ../spool/flag\n`);
    expect(readFileSync(target, 'utf8')).toBe('keep');
    expect(w.spoolFile('answers.json')).toBe(TWO);
    expect(w.field('flag')).toBe('0');
    expect(w.stateFile('flagged')).toBeUndefined();
  });

  it('state/flagged is not written through', () => {
    const { w, target } = planted((t) => `ln -s '${t}' flagged\n`);
    expect(readFileSync(target, 'utf8')).toBe('keep');
    expect(w.spoolFile('answers.json')).toBe(TWO);
  });
});

describe('the held-out copy is checked again', { timeout: 120_000 }, () => {
  it('a copy that still carries a session no carried answer names is not delivered', () => {
    // A stand-in plutil whose session removal does nothing: only the second check can see the orphan session.
    const dropsNothing = `#!/bin/sh\ncase "$*" in *"-remove sessions."*) exec /bin/cat ;; esac\nexec /usr/bin/plutil "$@"\n`;
    const w = stage1World({ fakes: { plutil: dropsNothing } });
    w.can('GET_mac_waiting.body', '{"messages":0,"answers":2,"pendingKey":0}');
    w.can('GET_mac_answers.body', text(body([answer(0, 0, 'tap'), answer(1, 1, 'tap-off', AHEAD)], [onSession(0), offSession(1)])));
    writeFileSync(join(w.spool, 'answers.json'), PRE);
    w.run();
    expect(w.spoolFile('answers.json')).toBe(PRE);
    expect(w.field('answers')).toMatch(/^refused:sessions\[\d\]:shape$/);
    expect(w.field('held')).toBe('0');
    expect(w.field('flag')).toBe('0');
    expect(workingCopies(w)).toEqual([]);
  });
});

// ---- the run's pending key --------------------------------------------------------------------

const SPKI_HEAD = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE';
// A real P-256 key, made for this run.
const newSpki = () => generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ type: 'spki', format: 'der' }).toString('base64url');
const SPKI = newSpki();
const FINGERPRINT = 'abcdefghij234567abcd';
const pendingBody = (spki = SPKI) => text({ spki, fingerprint: FINGERPRINT, at: '2026-12-03T10:00:00Z' });
const OLD_KEY = pendingBody(newSpki());
/** A world whose waiting reply says the pending key is on, and whose pending-key call gives `bodyText`. */
function withPending(bodyText: string | null, pre?: string, answers = 0): World {
  const w = stage1World();
  w.can('GET_mac_waiting.body', `{"messages":0,"answers":${answers},"pendingKey":1}`);
  if (bodyText !== null) w.can('GET_mac_pending-key.body', bodyText);
  if (pre !== undefined) writeFileSync(join(w.spool, 'pending-key.json'), pre);
  return w;
}
const pendingCopies = (w: World) => names(w.state).filter((n) => n === '.pending' || n === '.answers' || n === '.held');
const oneLogLine = (w: World) => w.logText().trimEnd().split('\n');

describe('the pending key is fetched while registration is on', { timeout: 120_000 }, () => {
  it('a good body is kept as it came, nothing is flagged, and no working copy is left', () => {
    const w = withPending(pendingBody(), OLD_KEY);
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.sent()).toEqual(['GET waiting', 'GET pending-key']);
    expect(w.calls()[1]).toContain('--max-filesize 4096');
    expect(w.spoolFile('pending-key.json')).toBe(pendingBody());
    expect(w.field('pending')).toBe('1');
    expect(w.field('flag')).toBe('0');
    expect(w.spoolFile('flag')).toBeUndefined();
    expect(pendingCopies(w)).toEqual([]);
    expect(oneLogLine(w)).toHaveLength(1);
  });

  it('a 121-character spki is refused and the old file stays', () => {
    const w = withPending(pendingBody(SPKI.slice(0, 121)), OLD_KEY);
    w.run();
    expect(w.field('pending')).toBe('refused:spki:shape');
    expect(w.spoolFile('pending-key.json')).toBe(OLD_KEY);
    expect(pendingCopies(w)).toEqual([]);
  });

  it.each([
    ['a compressed point (02)', `${SPKI_HEAD.slice(0, 35)}C${'A'.repeat(86)}`],
    ['a compressed point (03)', `${SPKI_HEAD.slice(0, 35)}D${'A'.repeat(86)}`],
    ['a hybrid point (06)', `${SPKI_HEAD.slice(0, 35)}G${'A'.repeat(86)}`],
    ['another header', `A${SPKI_HEAD.slice(1)}${'A'.repeat(86)}`],
    ['a header changed in its middle', `${SPKI_HEAD.slice(0, 20)}X${SPKI_HEAD.slice(21)}${'A'.repeat(86)}`],
    ['all A', 'A'.repeat(122)],
  ])('122 characters that are %s are refused, and the old file stays', (_why, spki) => {
    expect(spki).toHaveLength(122);
    const w = withPending(pendingBody(spki), OLD_KEY);
    w.run();
    expect(w.field('pending')).toBe('refused:spki:shape');
    expect(w.spoolFile('pending-key.json')).toBe(OLD_KEY);
    expect(pendingCopies(w)).toEqual([]);
  });

  it('a body of the wrong shape is refused at its key path', () => {
    const w = withPending(text({ spki: SPKI, fingerprint: FINGERPRINT.toUpperCase(), at: '2026-12-03T10:00:00Z' }), OLD_KEY);
    w.run();
    expect(w.field('pending')).toBe('refused:fingerprint:shape');
    expect(w.spoolFile('pending-key.json')).toBe(OLD_KEY);
  });

  it('a 404 is off', () => {
    const w = withPending(null, OLD_KEY);
    w.can('GET_mac_pending-key.code', '404');
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.field('pending')).toBe('off');
    expect(w.spoolFile('pending-key.json')).toBe(OLD_KEY);
    expect(pendingCopies(w)).toEqual([]);
  });

  it('a 503 is an error, and the run goes on to its log', () => {
    const w = withPending(pendingBody(), OLD_KEY);
    w.can('GET_mac_pending-key.code', '503');
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.field('pending')).toBe('error:503');
    expect(w.spoolFile('pending-key.json')).toBe(OLD_KEY);
    expect(pendingCopies(w)).toEqual([]);
  });

  it.each(['401', '403', '429'])('%s stops the run, the log line is still written, and no working copy is left', (code) => {
    const w = withPending(pendingBody(), OLD_KEY);
    w.can('GET_mac_pending-key.code', code);
    const r = w.run();
    expect(r).toMatchObject({ code: 0, out: '', err: '' });
    expect(w.field('pending')).toBe(`error:${code}`);
    expect(w.spoolFile('pending-key.json')).toBe(OLD_KEY);
    expect(oneLogLine(w)).toHaveLength(1);
    expect(pendingCopies(w)).toEqual([]);
  });

  it.each(['401', '403', '429'])('a %s on the answers call stops the run before the pending call', (code) => {
    const w = withPending(pendingBody(), OLD_KEY, 2);
    w.can('GET_mac_answers.body', TWO);
    w.can('GET_mac_answers.code', code);
    w.run();
    expect(w.sent()).toEqual(['GET waiting', 'GET answers']);
    expect(w.field('answers')).toBe(`error:${code}`);
    expect(w.field('pending')).toBe('none');
    expect(oneLogLine(w)).toHaveLength(1);
    expect(pendingCopies(w)).toEqual([]);
  });

  it('an outbox 401 stops the run before the pending call', () => {
    const w = withPending(pendingBody(), OLD_KEY);
    w.outbox(OUTCOME, one());
    w.can('POST_mac_answer-receipts.code', '401');
    w.run();
    expect(w.sent()).toEqual(['POST answer-receipts']);
    expect(w.field('pending')).toBe('none');
    expect(oneLogLine(w)).toHaveLength(1);
  });
});

describe('the pending key stays asleep until the reply points to it', { timeout: 120_000 }, () => {
  it('a pendingKey of 0 makes no call and logs 0', () => {
    const w = stage1World();
    w.can('GET_mac_waiting.body', '{"messages":0,"answers":0,"pendingKey":0}');
    w.can('GET_mac_pending-key.body', pendingBody());
    writeFileSync(join(w.spool, 'pending-key.json'), OLD_KEY);
    w.run();
    expect(w.sent()).toEqual(['GET waiting']);
    expect(w.field('pending')).toBe('0');
    expect(w.spoolFile('pending-key.json')).toBe(OLD_KEY);
  });

  it('Part A\'s reply makes no call and logs none', () => {
    const w = stage1World();
    w.can('GET_mac_pending-key.body', pendingBody());
    w.run();
    expect(w.sent()).toEqual(['GET waiting']);
    expect(w.field('pending')).toBe('none');
    expect(w.spoolFile('pending-key.json')).toBeUndefined();
  });

  it('a stale .pending is gone after a run that did not ask', () => {
    const w = stage1World();
    writeFileSync(join(w.state, '.pending'), 'stale');
    w.run();
    expect(pendingCopies(w)).toEqual([]);
  });
});

describe('a link at the pending places', { timeout: 120_000 }, () => {
  it('the same run without a link does write', () => {
    const w = withPending(pendingBody());
    w.run();
    expect(w.spoolFile('pending-key.json')).toBe(pendingBody());
  });

  it('a link at spool/pending-key.json is not written through', () => {
    const w = withPending(pendingBody());
    const target = join(w.root, 'target');
    writeFileSync(target, 'keep');
    symlinkSync(target, join(w.spool, 'pending-key.json'));
    w.run();
    expect(readFileSync(target, 'utf8')).toBe('keep');
    expect(w.field('pending')).toBe('error:link');
    expect(pendingCopies(w)).toEqual([]);
  });

  it('a link at spool/.staged, the write behind the delivery, is not written through', () => {
    const w = withPending(pendingBody(), OLD_KEY);
    const target = join(w.root, 'target');
    writeFileSync(target, 'keep');
    symlinkSync(target, join(w.spool, '.staged'));
    w.run();
    expect(readFileSync(target, 'utf8')).toBe('keep');
    expect(w.field('pending')).toBe('error:link');
    expect(w.spoolFile('pending-key.json')).toBe(OLD_KEY);
    expect(pendingCopies(w)).toEqual([]);
  });

  it('a link at state/.pending stops the run before any call, and nothing is written through it', () => {
    const w = withPending(pendingBody());
    const target = join(w.root, 'target');
    writeFileSync(target, 'keep');
    symlinkSync(target, join(w.state, '.pending'));
    w.run();
    expect(readFileSync(target, 'utf8')).toBe('keep');
    expect(w.field('waiting')).toBe('error:link');
    expect(w.sent()).toEqual([]);
    expect(w.spoolFile('pending-key.json')).toBeUndefined();
  });

  it('a link planted at state/.pending while the call runs is not written through', () => {
    const w = withPending(pendingBody(), OLD_KEY);
    const target = join(w.root, 'target');
    writeFileSync(target, 'keep');
    w.can('hook_GET_mac_pending-key.sh', `rm -f .pending\nln -s '${target}' .pending\n`);
    w.run();
    expect(readFileSync(target, 'utf8')).toBe('keep');
    expect(w.field('pending')).toBe('refused:pending:link');
    expect(w.spoolFile('pending-key.json')).toBe(OLD_KEY);
    expect(pendingCopies(w)).toEqual([]);
  });
});

describe('every curl line of a run that calls every new route', { timeout: 120_000 }, () => {
  it('names only overview routes, over https only, with the same fixed options and no redirect', () => {
    const w = withPending(pendingBody(), undefined, 2);
    w.can('GET_mac_answers.body', TWO);
    w.outbox(OUTCOME, one());
    w.run();
    expect(w.sent()).toEqual(['POST answer-receipts', 'GET waiting', 'GET answers', 'GET pending-key']);
    const lines = w.calls();
    expect(lines).toHaveLength(4);
    const overview = ['display', 'replies', 'settle', 'receipts', 'answer-receipts', 'waiting', 'messages', 'answers', 'pending-key'];
    for (const line of lines) {
      expect(line.startsWith('-q ')).toBe(true);
      expect(line).toContain('--proto =https');
      expect(line).toContain('--cacert /etc/ssl/cert.pem');
      expect(line).toMatch(/ https:\/\/dashboard\.example\.test\/mac\/[a-z-]+$/);
      expect(line).not.toMatch(/(^| )(-L|--location\S*)( |$)/);
      expect(line).toContain('--max-redirs 0');
      expect(overview).toContain(line.slice(line.lastIndexOf('/') + 1));
    }
  });
});

describe('what a killed run left in state is cleared, whatever stops the chain', { timeout: 120_000 }, () => {
  it.each(['401', '403', '429'])('an outbox %s stops before do_answers, and a stale .answers, .held and .pending are gone', (code) => {
    const w = withPending(pendingBody(), OLD_KEY, 2);
    writeFileSync(join(w.state, '.answers'), 'stale');
    writeFileSync(join(w.state, '.held'), 'stale');
    writeFileSync(join(w.state, '.pending'), 'stale');
    w.outbox(OUTCOME, one());
    w.can('POST_mac_answer-receipts.code', code);
    w.run();
    expect(w.sent()).toEqual(['POST answer-receipts']);
    expect(pendingCopies(w)).toEqual([]);
    expect(oneLogLine(w)).toHaveLength(1);
  });

  it('the answers call stopped by a 401 leaves no .answers behind', () => {
    const w = withAnswers(2, TWO, PRE);
    w.can('GET_mac_answers.code', '401');
    w.run();
    expect(w.sent()).toEqual(['GET waiting', 'GET answers']);
    expect(w.field('answers')).toBe('error:401');
    expect(workingCopies(w)).toEqual([]);
  });
});
