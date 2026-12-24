import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, renameSync, rmSync, statSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inspect } from 'node:util';
import { vi } from 'vitest';
import { openRecord, replyHash } from './record.ts';
import type { Entry, OwnRecord } from './record.ts';
import { offerHash } from './record.ts';

// Every call runs for real unless a test asks for a fault. What was opened, written and synced is noted.
const disk = vi.hoisted(() => ({
  events: [] as { op: 'open' | 'write' | 'fsync' | 'cut'; fd: number; path: string; text: string }[],
  otherDevice: false,
  notAFile: false,
  write: null as null | 'throw' | 'short',
  shortDone: false,
  fsync: false,
  cut: false,
  onFsync: null as null | (() => void),
  faults: 0,
}));
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>();
  const fault = (code: string): never => {
    disk.faults++;
    throw Object.assign(new Error(`${code}: made up for a test`), { code });
  };
  const cut = <A extends unknown[]>(call: (...args: A) => void) => (...args: A): void => {
    disk.events.push({ op: 'cut', fd: Number(args[0]), path: '', text: '' });
    if (disk.cut) fault('EIO');
    call(...args);
  };
  return {
    ...real,
    fstatSync: (fd: number) => {
      const st = real.fstatSync(fd);
      if (disk.notAFile) st.isFile = () => false;
      return st;
    },
    // The same file number on another device.
    lstatSync: (path: string) => {
      const st = real.lstatSync(path);
      if (disk.otherDevice) st.dev += 1;
      return st;
    },
    openSync: (path: string, flags: number, mode?: number) => {
      const fd = real.openSync(path, flags, mode);
      disk.events.push({ op: 'open', fd, path: String(path), text: '' });
      return fd;
    },
    writeSync: (fd: number, data: string | Uint8Array, ...rest: unknown[]) => {
      const text = typeof data === 'string' ? data : Buffer.from(data).toString('utf8');
      disk.events.push({ op: 'write', fd, path: '', text });
      if (disk.write === null) {
        return (real.writeSync as (...a: unknown[]) => number)(fd, data, ...rest);
      }
      // A short write takes half of what it was given, once; after it the disk is full.
      if (disk.write === 'throw' || disk.shortDone) return fault('ENOSPC');
      disk.shortDone = true;
      disk.faults++;
      const bytes = typeof data === 'string' ? Buffer.from(data) : Buffer.from(data.buffer, data.byteOffset, data.byteLength);
      const offset = typeof data !== 'string' && typeof rest[0] === 'number' ? rest[0] : 0;
      const length = typeof data !== 'string' && typeof rest[1] === 'number' ? rest[1] : bytes.length - offset;
      const position = typeof data === 'string' ? rest[0] : rest[2];
      return real.writeSync(fd, bytes, offset, Math.floor(length / 2), typeof position === 'number' ? position : null);
    },
    fsyncSync: (fd: number) => {
      disk.events.push({ op: 'fsync', fd, path: '', text: '' });
      disk.onFsync?.();
      if (disk.fsync) fault('EIO');
      real.fsyncSync(fd);
    },
    ftruncateSync: cut(real.ftruncateSync),
    truncateSync: cut(real.truncateSync),
  };
});

const calm = (): void => {
  disk.write = null;
  disk.shortDone = false;
  disk.fsync = false;
  disk.cut = false;
  disk.onFsync = null;
  disk.otherDevice = false;
  disk.notAFile = false;
};

const made: string[] = [];
const held = new Set<OwnRecord & { close(): void }>();
afterEach(() => {
  calm();
  disk.events.length = 0;
  disk.faults = 0;
  for (const r of held) r.close();
  held.clear();
  for (const d of made.splice(0)) rmSync(d, { recursive: true, force: true });
});

const temp = (): string => {
  const d = mkdtempSync(join(tmpdir(), 'live-record-'));
  made.push(d);
  return d;
};
const fresh = (): string => join(temp(), 'live-record');
const NOW = 1_800_000_000_000;
const open = (file: string, now = NOW) => {
  const r = openRecord(file, now);
  held.add(r);
  return r;
};
const close = (r: ReturnType<typeof open>): void => {
  held.delete(r);
  r.close();
};
const reopen = (r: ReturnType<typeof open>, file: string) => {
  close(r);
  return open(file);
};

const id = (n: number): string => `M${String(n).padStart(25, '0')}`;
const sha = (text: string): string => createHash('sha256').update(text).digest('hex');
const DAY = '2026-12-23';
const done = (message: string, again: string | null, how: 'answered' | 'stopped'): Entry => ({ t: 'done', id: message, again, how });
const reply = (n: number, day = DAY): Entry => ({ t: 'reply', id: id(n), hash: sha(`reply ${n}`), day });
const offer = (n: number): Entry => ({ t: 'offer', card: id(n), hash: sha(`card ${n}`) });
const read = (file: string): string => readFileSync(file, 'utf8');
const line = (e: unknown): string => `${JSON.stringify(e)}\n`;
const begun = (at: unknown = NOW) => ({ t: 'begun', at });
// The first line of a record begun at NOW.
const FIRST = line(begun());
// The entries of a file: all its lines but the first, which must say when it was begun.
const lines = (file: string): unknown[] => {
  const [first, ...rest] = read(file).split('\n').slice(0, -1).map((l) => JSON.parse(l) as unknown);
  expect(first).toEqual(begun());
  return rest;
};

// What is thrown, after a look that it holds neither the folder's name nor anything of what must not be told.
const thrown = (f: () => unknown, folder: string, ...secrets: string[]): Error => {
  let caught: unknown;
  let threw = false;
  try {
    f();
  } catch (e) {
    caught = e;
    threw = true;
  }
  expect(threw, 'it throws').toBe(true);
  expect(caught).toBeInstanceOf(Error);
  const told = inspect(caught, { depth: 6, breakLength: Infinity, maxStringLength: Infinity });
  for (const secret of [basename(folder), ...secrets]) expect(told).not.toContain(secret);
  return caught as Error;
};

describe('a new record', () => {
  test('the file is made with mode 600, and knows nothing', () => {
    const file = fresh();
    const r = open(file);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    expect(read(file)).toBe(FIRST);
    expect(r.begun).toBe(NOW);
    expect(r.isNew(id(1), null)).toBe(true);
    expect(r.isNew(id(1), id(2))).toBe(true);
    expect(r.offered(id(1), sha('card 1'))).toBe(false);
    expect(r.repliesOn(DAY)).toBe(0);
    expect(r.knowsReply({ id: id(1), chat: '~lead', answers: [], text: '' })).toBe(false);
  });

  test('a file that is there with a wider mode is set to 600', () => {
    const file = fresh();
    writeFileSync(file, FIRST + line(offer(1)));
    chmodSync(file, 0o666);
    expect(open(file).offered(id(1), sha('card 1'))).toBe(true);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  test('the folder of a file that was made is synced', () => {
    const d = temp();
    open(join(d, 'live-record'));
    const at = disk.events.findIndex((e) => e.op === 'open' && e.path === d);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(disk.events.slice(at).some((e) => e.op === 'fsync' && e.fd === disk.events[at]!.fd)).toBe(true);
  });

  test('a folder that is not there is not made, and the throw holds no path', () => {
    const d = temp();
    thrown(() => open(join(d, 'absent', 'live-record')), d);
    expect(existsSync(join(d, 'absent'))).toBe(false);
  });
});

describe('what is added is read back after a new start', () => {
  test('each kind of entry, one line of JSON each, in the order added', () => {
    const file = fresh();
    const answer = { id: id(2), chat: '~lead', answers: [id(1)], text: 'Made-up words.' };
    const entries: Entry[] = [
      { t: 'reply', id: answer.id, hash: replyHash(answer), day: DAY },
      done(id(1), null, 'answered'),
      done(id(3), id(4), 'stopped'),
      offer(5),
    ];
    let r = open(file);
    for (const e of entries) r.add(e);
    for (const when of ['before', 'after']) {
      if (when === 'after') r = reopen(r, file);
      expect(r.isNew(id(1), null), when).toBe(false);
      expect(r.isNew(id(3), id(4)), when).toBe(false);
      expect(r.knowsReply(answer), when).toBe(true);
      expect(r.offered(id(5), sha('card 5')), when).toBe(true);
      expect(r.repliesOn(DAY), when).toBe(1);
    }
    expect(read(file).endsWith('\n')).toBe(true);
    expect(lines(file)).toEqual(entries);
  });

  test('later entries go behind the earlier ones, which stay as they were', () => {
    const file = fresh();
    let r = open(file);
    r.add(offer(1));
    const first = read(file);
    r = reopen(r, file);
    r.add(offer(2));
    expect(read(file).startsWith(first)).toBe(true);
    expect(lines(file)).toEqual([offer(1), offer(2)]);
  });

  test('an offer is known only for its own card and its own hash', () => {
    const r = open(fresh());
    r.add(offer(1));
    r.add(offer(2));
    expect(r.offered(id(1), sha('card 1'))).toBe(true);
    expect(r.offered(id(1), sha('card 2'))).toBe(false);
    expect(r.offered(id(3), sha('card 1'))).toBe(false);
  });

  test('the replies of a day are those with that day', () => {
    const file = fresh();
    let r = open(file);
    r.add(reply(1));
    r.add(reply(2));
    r.add(reply(3, '2026-12-24'));
    r.add(done(id(4), null, 'answered'));
    r.add(offer(5));
    r = reopen(r, file);
    expect(r.repliesOn(DAY)).toBe(2);
    expect(r.repliesOn('2026-12-24')).toBe(1);
    expect(r.repliesOn('2026-12-25')).toBe(0);
  });

  test('one that was told and not stored counts among them, on its own day, and among no cold starts', () => {
    const file = fresh();
    let r = open(file);
    const cut = (day = DAY): Entry => ({ t: 'cut', day });
    r.add(reply(1), cut());
    r.add(cut(), cut('2026-12-24'));
    for (const entry of [{ t: 'cut' }, { ...cut(), id: id(1) }, { t: 'cut', day: '2026-12-3' }]) expect(() => r.add(entry as unknown as Entry)).toThrow();
    r = reopen(r, file);
    expect([r.repliesOn(DAY), r.repliesOn('2026-12-24'), r.coldOn(DAY)]).toEqual([3, 1, 0]);
  });
});

describe('isNew', () => {
  const A = id(91);
  const B = id(92);
  const M = id(1);
  const cases: { name: string; before: Entry[]; open: (string | null)[]; shut: (string | null)[] }[] = [
    { name: 'answered', before: [done(M, null, 'answered')], open: [], shut: [null, A, B] },
    { name: 'answered under an again', before: [done(M, A, 'answered')], open: [], shut: [null, A, B] },
    { name: 'stopped', before: [done(M, null, 'stopped')], open: [A, B], shut: [null] },
    { name: 'stopped under an again', before: [done(M, A, 'stopped')], open: [B], shut: [null, A] },
    { name: 'stopped, then stopped under an again', before: [done(M, null, 'stopped'), done(M, A, 'stopped')], open: [B], shut: [null, A] },
    { name: 'stopped, then answered under an again', before: [done(M, null, 'stopped'), done(M, A, 'answered')], open: [], shut: [null, A, B] },
    { name: 'answered, then stopped', before: [done(M, A, 'answered'), done(M, B, 'stopped')], open: [], shut: [null, A, B, id(93)] },
    // The program died in the middle of the reply: the hash is there and no end.
    { name: 'no end was recorded', before: [reply(2)], open: [null, A], shut: [] },
    { name: 'stopped, and a death in the reply that was asked again', before: [done(M, null, 'stopped'), reply(2)], open: [A], shut: [null] },
  ];
  for (const c of cases) {
    test(c.name, () => {
      const file = fresh();
      let r = open(file);
      for (const e of c.before) r.add(e);
      for (const when of ['before a new start', 'after one']) {
        if (when === 'after one') r = reopen(r, file);
        for (const again of c.open) expect(r.isNew(M, again), `${when}, ${again}`).toBe(true);
        for (const again of c.shut) expect(r.isNew(M, again), `${when}, ${again}`).toBe(false);
        // What ended one message ends no other, under the same again.
        for (const again of [null, A, B]) expect(r.isNew(id(3), again), `${when}, other`).toBe(true);
      }
    });
  }
});

describe('cold starts and warm ones', () => {
  const NEXT = '2026-12-24';
  const cold = (day = DAY): Entry => ({ t: 'cold', day });
  const warm = (day = DAY): Entry => ({ t: 'warm', day });

  test('the day\'s number is its `cold` lines less its `warm` ones', () => {
    const r = open(fresh());
    expect(r.coldOn(DAY)).toBe(0);
    r.add(cold());
    r.add(cold());
    r.add(cold());
    expect(r.coldOn(DAY)).toBe(3);
    r.add(warm());
    expect(r.coldOn(DAY)).toBe(2);
  });

  test('each day counts its own', () => {
    const r = open(fresh());
    r.add(cold(), cold(), cold(NEXT), cold(NEXT), cold(NEXT), warm(NEXT));
    expect([r.coldOn(DAY), r.coldOn(NEXT), r.coldOn('2026-12-25')]).toEqual([2, 2, 0]);
  });

  test('they are lines of the record, and are counted on after a new start', () => {
    const file = fresh();
    let r = open(file);
    r.add(cold());
    r.add(cold(), warm());
    r = reopen(r, file);
    expect(lines(file)).toEqual([cold(), cold(), warm()]);
    expect(r.coldOn(DAY)).toBe(1);
  });

  test('they count among no replies', () => {
    const r = open(fresh());
    r.add(cold(), reply(1));
    expect([r.coldOn(DAY), r.repliesOn(DAY)]).toEqual([1, 1]);
  });

  test('a line of another shape is not added, and stops the opening', () => {
    const file = fresh();
    const r = open(file);
    r.add(cold(), warm(), cold());
    const before = read(file);
    for (const t of ['cold', 'warm']) {
      for (const [name, entry] of [['without a day', { t }], ['with a key more', { t, day: DAY, id: id(1) }], ['with a short day', { t, day: '2026-12-3' }], ['with a number for a day', { t, day: 20261223 }]] as const) {
        expect(() => r.add(entry as unknown as Entry), `${t} ${name}`).toThrow();
        const other = fresh();
        writeFileSync(other, FIRST + line(entry), { mode: 0o600 });
        expect(() => open(other), `${t} ${name}`).toThrow();
      }
    }
    expect(read(file)).toBe(before);
    expect(r.coldOn(DAY)).toBe(1);
  });
});

describe('an entry of the wrong shape', () => {
  const MARK = 'MADEUPMARKER';
  const good = { done: done(id(1), null, 'answered'), reply: reply(2), offer: offer(3) };
  const without = (e: Entry, key: string): unknown => Object.fromEntries(Object.entries(e).filter(([k]) => k !== key));
  const bad: [string, unknown][] = [
    ['null', null],
    ['a text', MARK],
    ['a number', 7],
    ['a list', [good.done]],
    ['an empty object', {}],
    ['an unknown kind', { ...good.done, t: MARK }],
    ['a second first line', begun()],
    ...Object.values(good).flatMap((e) => Object.keys(e).map((k): [string, unknown] => [`a ${e.t} without ${k}`, without(e, k)])),
    ...Object.values(good).map((e): [string, unknown] => [`a ${e.t} with a key more`, { ...e, text: MARK }]),
    ...[MARK, id(1).toLowerCase(), id(1).slice(1), `${id(1)}0`, `${id(1)}\n`, `U${id(1).slice(1)}`, 7, null].flatMap((v): [string, unknown][] => [
      [`a done with the id ${String(v)}`, { ...good.done, id: v }],
      [`a reply with the id ${String(v)}`, { ...good.reply, id: v }],
      [`an offer with the card ${String(v)}`, { ...good.offer, card: v }],
    ]),
    ...[MARK, '', 7, id(1).toLowerCase()].map((v): [string, unknown] => [`a done with the again ${String(v)}`, { ...good.done, again: v }]),
    ['a done that ended another way', { ...good.done, how: MARK }],
    ...[MARK, sha('x').toUpperCase(), sha('x').slice(1), `${sha('x')}0`, `${sha('x')}\n`, `g${sha('x').slice(1)}`, 7].flatMap((v): [string, unknown][] => [
      [`a reply with the hash ${String(v)}`, { ...good.reply, hash: v }],
      [`an offer with the hash ${String(v)}`, { ...good.offer, hash: v }],
    ]),
    ...[MARK, '2026-12-3', '23-12-2026', '2026-12-23T00:00', ` ${DAY}`, `${DAY}\n`, 20261223].map((v): [string, unknown] => [`a reply with the day ${String(v)}`, { ...good.reply, day: v }]),
  ];

  test('is not added: it throws, writes nothing and changes no answer', () => {
    const d = temp();
    const file = join(d, 'live-record');
    const r = open(file);
    r.add(offer(9));
    const before = read(file);
    disk.events.length = 0;
    for (const [name, entry] of bad) {
      expect(() => r.add(entry as Entry), name).toThrow();
      thrown(() => r.add(entry as Entry), d, MARK);
    }
    expect(disk.events.filter((e) => e.op === 'write')).toEqual([]);
    expect(read(file)).toBe(before);
    expect(r.isNew(id(1), null)).toBe(true);
    expect(r.offered(id(3), sha('card 3'))).toBe(false);
    expect(r.repliesOn(DAY)).toBe(0);
    r.add(offer(10));
    expect(lines(file)).toEqual([offer(9), offer(10)]);
  });

  test('is not read back: in a finished line it stops the opening', () => {
    for (const [name, entry] of bad) {
      for (const [where, text] of [['in the middle', FIRST + line(offer(8)) + line(entry) + line(offer(9))], ['at the end', FIRST + line(offer(8)) + line(entry)]]) {
        const d = temp();
        const file = join(d, 'live-record');
        writeFileSync(file, text!, { mode: 0o600 });
        expect(() => open(file), `${name} ${where}`).toThrow();
        thrown(() => open(file), d, MARK);
        expect(read(file), `${name} ${where}`).toBe(text);
      }
    }
  });
});

describe('a finished line that does not parse', () => {
  const MARK = 'MADEUPMARKER';
  const bad = [`${MARK}\n`, `{"t":"offer",${MARK}\n`, '\n', `${JSON.stringify(offer(2))}${JSON.stringify(offer(3))}\n`, `\0\0\0\0\n`];

  test('stops the opening with fixed words and leaves the file, which opens once repaired', () => {
    const messages = new Set<string>();
    for (const middle of bad) {
      const d = temp();
      const file = join(d, 'live-record');
      const text = FIRST + line(offer(1)) + middle + line(offer(4));
      writeFileSync(file, text, { mode: 0o600 });
      messages.add(thrown(() => open(file), d, MARK, sha('card 1')).message);
      expect(read(file)).toBe(text);
      // A refused opening holds nothing.
      writeFileSync(file, FIRST + line(offer(1)) + line(offer(4)));
      const r = open(file);
      expect(r.offered(id(4), sha('card 4'))).toBe(true);
      close(r);
    }
    expect([...messages]).toHaveLength(1);
  });
});

describe('a last line without its line break', () => {
  const answer = { id: id(2), chat: '~lead', answers: [id(1)], text: 'Made-up words.' };
  const lastOnes: Entry[] = [done(id(1), id(7), 'answered'), { t: 'reply', id: answer.id, hash: replyHash(answer), day: DAY }, offer(5)];
  const nothingOf = (r: OwnRecord): void => {
    expect(r.isNew(id(1), id(7))).toBe(true);
    expect(r.knowsReply(answer)).toBe(false);
    expect(r.repliesOn(DAY)).toBe(0);
    expect(r.offered(id(5), sha('card 5'))).toBe(false);
  };

  for (const last of lastOnes) {
    test(`is cut off, wherever a ${last.t} was cut, and does not spoil the next`, () => {
      const whole = line(last);
      // The longest is the whole line but for its break: it parses, and was still never finished.
      const every = Array.from({ length: whole.length - 1 }, (_, n) => n + 1);
      // Every place in a file that holds nothing else, a few behind earlier lines.
      const places: [string, number[]][] = [
        ['', every],
        [FIRST + line(offer(8)) + line(offer(9)), [1, Math.floor(whole.length / 2), whole.length - 2, whole.length - 1]],
      ];
      for (const [before, cuts] of places) {
        // A file with no finished line is begun anew.
        const left = before === '' ? FIRST : before;
        for (const at of cuts) {
          const file = fresh();
          writeFileSync(file, before + whole.slice(0, at), { mode: 0o600 });
          let r = open(file);
          expect(read(file), `cut at ${at}`).toBe(left);
          nothingOf(r);
          r.add(offer(10));
          r = reopen(r, file);
          expect(read(file), `cut at ${at}`).toBe(left + line(offer(10)));
          expect(r.offered(id(10), sha('card 10'))).toBe(true);
          if (before !== '') expect(r.offered(id(9), sha('card 9'))).toBe(true);
          close(r);
        }
      }
    });
  }

  test('is cut off whatever it holds', () => {
    for (const rest of ['\0'.repeat(4096), 'not JSON', ' ']) {
      const file = fresh();
      writeFileSync(file, FIRST + line(offer(8)) + rest, { mode: 0o600 });
      open(file);
      expect(read(file)).toBe(FIRST + line(offer(8)));
    }
  });

  test('is not cut while a finished line before it is bad: the file is left as it was', () => {
    const d = temp();
    const file = join(d, 'live-record');
    const text = `${FIRST}${line(offer(1))}MADEUPMARKER\n${line(offer(2))}{"t":`;
    writeFileSync(file, text, { mode: 0o600 });
    thrown(() => open(file), d, 'MADEUPMARKER');
    expect(read(file)).toBe(text);
  });

  test('is cut off at the start, and the cut is synced', () => {
    const file = fresh();
    writeFileSync(file, `${FIRST}{"t":`, { mode: 0o600 });
    open(file);
    const fd = disk.events.find((e) => e.op === 'open' && e.path === file)!.fd;
    expect(disk.events.filter((e) => e.op !== 'open' && e.fd === fd).map((e) => e.op)).toEqual(['cut', 'fsync']);
  });
});

// A program killed between its write and its sync leaves lines that may not be on the disk yet.
test('a file that is opened is synced before the record is given back', () => {
  const file = fresh();
  writeFileSync(file, FIRST + line(offer(1)), { mode: 0o600 });
  open(file);
  const fd = disk.events.find((e) => e.op === 'open' && e.path === file)!.fd;
  expect(disk.events.filter((e) => e.op !== 'open' && e.fd === fd).map((e) => e.op)).toEqual(['fsync']);
});

describe('when the record was begun', () => {
  const LATER = NOW + 5000;

  test('a new file says it, and keeps saying it after the next start', () => {
    const file = fresh();
    let r = open(file);
    expect(read(file)).toBe(FIRST);
    expect(r.begun).toBe(NOW);
    close(r);
    r = open(file, LATER);
    expect(r.begun).toBe(NOW);
    expect(read(file)).toBe(FIRST);
  });

  test('an empty file that is there is begun', () => {
    const file = fresh();
    writeFileSync(file, '', { mode: 0o600 });
    expect(open(file, LATER).begun).toBe(LATER);
    expect(read(file)).toBe(line(begun(LATER)));
  });

  test('a first line that was never finished, cut anywhere, is written anew', () => {
    for (let at = 1; at < FIRST.length; at++) {
      const file = fresh();
      writeFileSync(file, FIRST.slice(0, at), { mode: 0o600 });
      const r = open(file, LATER);
      expect(r.begun, `cut at ${at}`).toBe(LATER);
      expect(read(file), `cut at ${at}`).toBe(line(begun(LATER)));
      close(r);
    }
  });

  test('the largest safe number is a time', () => {
    const file = fresh();
    writeFileSync(file, line(begun(Number.MAX_SAFE_INTEGER)), { mode: 0o600 });
    expect(open(file).begun).toBe(Number.MAX_SAFE_INTEGER);
  });

  test('a file with lines and no first line that says it, or with two, is not read', () => {
    const bad = [
      line(offer(1)),
      line(done(id(1), null, 'answered')),
      line(offer(1)) + FIRST,
      FIRST + FIRST,
      FIRST + line(offer(1)) + line(begun(LATER)),
      ...[{ t: 'begun' }, begun(0), begun(-1), begun(1.5), begun('1'), begun(null), begun(2 ** 53), { ...begun(), more: 1 }, { t: 'began', at: NOW }].map((v) => line(v) + line(offer(1))),
    ];
    const messages = new Set<string>();
    for (const text of bad) {
      const d = temp();
      const file = join(d, 'live-record');
      writeFileSync(file, text, { mode: 0o600 });
      messages.add(thrown(() => open(file), d).message);
      expect(read(file), text).toBe(text);
    }
    expect([...messages]).toEqual(['record cannot be read']);
  });

  test('a time that is none is not written', () => {
    for (const now of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, 2 ** 53]) {
      const d = temp();
      const file = join(d, 'live-record');
      thrown(() => open(file, now), d);
      expect(read(file), String(now)).toBe('');
    }
  });

  const failures: [string, () => void][] = [
    ['the write fails', () => (disk.write = 'throw')],
    ['the write comes short', () => (disk.write = 'short')],
    // The folder is synced before: only the sync behind the write fails.
    ['the sync fails', () => (disk.onFsync = () => (disk.fsync ||= disk.events.some((e) => e.op === 'write')))],
  ];
  for (const [name, break_] of failures) {
    test(`when ${name} on the first line, the opening fails and holds nothing`, () => {
      const d = temp();
      const file = join(d, 'live-record');
      break_();
      thrown(() => open(file), d);
      expect(disk.faults).toBeGreaterThan(0);
      calm();
      expect(read(file)).toBe('');
      expect(open(file, LATER).begun).toBe(LATER);
    });
  }
});

// Every name in a folder with what stands under it.
const folder = (d: string): [string, string][] =>
  readdirSync(d)
    .sort()
    .map((name) => {
      const at = join(d, name);
      return [name, lstatSync(at).isSymbolicLink() ? `-> ${readlinkSync(at)}` : read(at)];
    });

describe('a file changed by another hand while it is held', () => {
  const WAS = FIRST + line(offer(1));
  // What is done to the file, and how it is made to look as before, where that can be done.
  const changes: { name: string; change: (file: string, d: string) => void; undo?: (file: string, d: string) => void }[] = [
    { name: 'deleted', change: (file) => rmSync(file) },
    { name: 'moved away', change: (file, d) => renameSync(file, join(d, 'away')), undo: (file, d) => renameSync(join(d, 'away'), file) },
    {
      name: 'replaced by another file with the same lines',
      change: (file, d) => {
        renameSync(file, join(d, 'away'));
        writeFileSync(file, WAS, { mode: 0o600 });
      },
      undo: (file, d) => renameSync(join(d, 'away'), file),
    },
    {
      name: 'replaced by a link to itself',
      change: (file, d) => {
        renameSync(file, join(d, 'away'));
        symlinkSync(join(d, 'away'), file);
      },
      undo: (file, d) => renameSync(join(d, 'away'), file),
    },
    { name: 'emptied', change: (file) => truncateSync(file), undo: (file) => appendFileSync(file, WAS) },
    { name: 'grown by a whole line', change: (file) => appendFileSync(file, line(offer(9))), undo: (file) => truncateSync(file, WAS.length) },
    { name: 'grown by half a line', change: (file) => appendFileSync(file, '{"t":'), undo: (file) => truncateSync(file, WAS.length) },
    { name: 'given a second name', change: (file, d) => linkSync(file, join(d, 'second')), undo: (_, d) => rmSync(join(d, 'second')) },
    { name: 'on another device', change: () => (disk.otherDevice = true), undo: () => (disk.otherDevice = false) },
    { name: 'no longer a regular file', change: () => (disk.notAFile = true), undo: () => (disk.notAFile = false) },
  ];
  for (const c of changes) {
    test(`${c.name}: nothing more is taken and no byte is written`, () => {
      const d = temp();
      const file = join(d, 'live-record');
      const r = open(file);
      r.add(offer(1));
      expect(read(file)).toBe(WAS);
      c.change(file, d);
      const left = folder(d);
      const refused = (): void => {
        // Only what the record does: the test's own changes are noted too.
        disk.events.length = 0;
        thrown(() => r.add(offer(2)), d, sha('card 1'), sha('card 2'));
        thrown(() => r.add(done(id(3), null, 'answered')), d);
        expect(disk.events.filter((e) => e.op === 'write' || e.op === 'cut')).toEqual([]);
        expect(r.offered(id(1), sha('card 1'))).toBe(true);
        expect(r.offered(id(2), sha('card 2'))).toBe(false);
        expect(r.isNew(id(3), null)).toBe(true);
      };
      refused();
      expect(folder(d)).toEqual(left);
      if (c.undo) {
        c.undo(file, d);
        expect(folder(d)).toEqual([['live-record', WAS]]);
        refused();
        expect(folder(d)).toEqual([['live-record', WAS]]);
      }
    });
  }

  test('another program\'s line is never cut away with a failed write, nor anything behind it', () => {
    const d = temp();
    const file = join(d, 'live-record');
    let r = open(file);
    r.add(offer(1));
    appendFileSync(file, line(offer(9)));
    thrown(() => r.add(offer(2)), d);
    thrown(() => r.add(offer(3)), d);
    disk.write = 'short';
    thrown(() => r.add(offer(4)), d);
    calm();
    expect(read(file)).toBe(WAS + line(offer(9)));
    r = reopen(r, file);
    for (const n of [1, 9]) expect(r.offered(id(n), sha(`card ${n}`)), String(n)).toBe(true);
    for (const n of [2, 3, 4]) expect(r.offered(id(n), sha(`card ${n}`)), String(n)).toBe(false);
  });
});

describe('several entries in one add', () => {
  const entries: Entry[] = [done(id(1), null, 'answered'), done(id(2), id(3), 'stopped'), offer(4), reply(5)];
  const known = (r: OwnRecord): boolean[] => [!r.isNew(id(1), null), !r.isNew(id(2), id(3)), r.offered(id(4), sha('card 4')), r.repliesOn(DAY) === 1];
  const all = [true, true, true, true];
  const none = [false, false, false, false];

  test('go in one write and one sync, and only then are known', () => {
    const file = fresh();
    let r = open(file);
    disk.events.length = 0;
    const seen: boolean[][] = [];
    disk.onFsync = () => seen.push(known(r));
    r.add(...entries);
    expect(disk.events.map((e) => e.op)).toEqual(['write', 'fsync']);
    expect(disk.events[0]!.text).toBe(entries.map(line).join(''));
    expect(seen).toEqual([none]);
    expect(known(r)).toEqual(all);
    disk.onFsync = null;
    r = reopen(r, file);
    expect(known(r)).toEqual(all);
    expect(lines(file)).toEqual(entries);
  });

  test('one that is none stops them all, wherever it stands', () => {
    const d = temp();
    const file = join(d, 'live-record');
    const r = open(file);
    disk.events.length = 0;
    for (const bad of [{ t: 'offer' }, begun(), null]) {
      for (let at = 0; at <= entries.length; at++) {
        const mixed = [...entries.slice(0, at), bad as Entry, ...entries.slice(at)];
        thrown(() => r.add(...mixed), d);
      }
    }
    expect(disk.events).toEqual([]);
    expect(read(file)).toBe(FIRST);
    expect(known(r)).toEqual(none);
  });

  test('none at all is refused', () => {
    const d = temp();
    const r = open(join(d, 'live-record'));
    disk.events.length = 0;
    thrown(() => r.add(), d);
    expect(disk.events).toEqual([]);
  });

  test('when the write comes short behind a whole line, none of them stays', () => {
    const d = temp();
    const file = join(d, 'live-record');
    let r = open(file);
    disk.write = 'short';
    thrown(() => r.add(...entries), d);
    // Half of what was given holds the first line whole.
    expect(entries.map(line).join('').length / 2).toBeGreaterThan(line(entries[0]).length);
    calm();
    expect(read(file)).toBe(FIRST);
    expect(known(r)).toEqual(none);
    r = reopen(r, file);
    expect(known(r)).toEqual(none);
  });
});

describe('what stands in the file\'s place', () => {
  test('a link to a record is not followed', () => {
    const d = temp();
    const target = join(d, 'elsewhere');
    writeFileSync(target, `${FIRST}${line(offer(1))}unfinished`, { mode: 0o600 });
    symlinkSync(target, join(d, 'live-record'));
    thrown(() => open(join(d, 'live-record')), d);
    expect(read(target)).toBe(`${FIRST}${line(offer(1))}unfinished`);
  });

  test('a file with a second name is refused and left as it is', () => {
    const d = temp();
    const file = join(d, 'live-record');
    const text = `${FIRST}${line(offer(1))}unfinished`;
    writeFileSync(file, text);
    chmodSync(file, 0o644);
    linkSync(file, join(d, 'second'));
    thrown(() => open(file), d);
    expect(read(file)).toBe(text);
    expect(statSync(file).mode & 0o777).toBe(0o644);
    rmSync(join(d, 'second'));
    expect(open(file).offered(id(1), sha('card 1'))).toBe(true);
  });

  // The system itself refuses the lock on anything but a file, so what is held is made to say it is none.
  test('what is held and is no regular file is refused and left as it is', () => {
    const d = temp();
    const file = join(d, 'live-record');
    const text = `${FIRST}unfinished`;
    writeFileSync(file, text);
    chmodSync(file, 0o644);
    disk.notAFile = true;
    thrown(() => open(file), d);
    disk.notAFile = false;
    expect(read(file)).toBe(text);
    expect(statSync(file).mode & 0o777).toBe(0o644);
  });

  test('a link to nothing makes nothing', () => {
    const d = temp();
    symlinkSync(join(d, 'absent'), join(d, 'live-record'));
    thrown(() => open(join(d, 'live-record')), d);
    expect(existsSync(join(d, 'absent'))).toBe(false);
  });

  test('a folder is refused', () => {
    const d = temp();
    mkdirSync(join(d, 'live-record'));
    thrown(() => open(join(d, 'live-record')), d);
  });
});

describe('one program holds the file', () => {
  test('a second opening is refused and touches nothing; after close it opens', () => {
    const d = temp();
    const file = join(d, 'live-record');
    const first = open(file);
    first.add(offer(1));
    // As if the first were in the middle of a line.
    appendFileSync(file, '{"t":');
    const before = read(file);
    thrown(() => open(file), d, sha('card 1'));
    expect(read(file)).toBe(before);
    close(first);
    expect(open(file).offered(id(1), sha('card 1'))).toBe(true);
  });

  test('another program holds it until it ends, however it ends', async () => {
    const d = temp();
    const file = join(d, 'live-record');
    const script = [
      'const { openRecord } = await import(process.argv[1]);',
      "openRecord(process.argv[2], Number(process.argv[5])).add({ t: 'offer', card: process.argv[3], hash: process.argv[4] });",
      "process.stdout.write('held');",
      'setTimeout(() => {}, 30_000);',
    ].join('\n');
    const module = pathToFileURL(join(import.meta.dirname, 'record.ts')).href;
    const child = spawn(process.execPath, ['--input-type=module', '-e', script, module, file, id(1), sha('card 1'), String(NOW)], { stdio: ['ignore', 'pipe', 'pipe'] });
    const ended = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    try {
      let errors = '';
      child.stderr.on('data', (c) => (errors += String(c)));
      await new Promise<void>((resolve, reject) => {
        child.stdout.once('data', () => resolve());
        child.once('exit', () => reject(new Error(`the other program ended: ${errors}`)));
      });
      thrown(() => open(file), d);
    } finally {
      child.kill('SIGKILL');
      await ended;
    }
    expect(open(file).offered(id(1), sha('card 1'))).toBe(true);
  });

  test('a second close does nothing, also to a file opened in between', () => {
    const d = temp();
    const r = open(join(d, 'live-record'));
    close(r);
    const other = open(join(d, 'other'));
    expect(() => r.close()).not.toThrow();
    other.add(offer(1));
    expect(lines(join(d, 'other'))).toEqual([offer(1)]);
  });

  test('a closed record adds nothing, to its own file or any other', () => {
    const d = temp();
    const file = join(d, 'live-record');
    const r = open(file);
    close(r);
    const other = join(d, 'other');
    open(other);
    thrown(() => r.add(offer(1)), d);
    expect(read(file)).toBe(FIRST);
    expect(read(other)).toBe(FIRST);
  });
});

describe('add', () => {
  test('writes the whole line in one write, syncs it, and only then answers', () => {
    const r = open(fresh());
    disk.events.length = 0;
    const seen: boolean[] = [];
    disk.onFsync = () => seen.push(r.isNew(id(1), null));
    r.add(done(id(1), null, 'answered'));
    expect(disk.events.map((e) => e.op)).toEqual(['write', 'fsync']);
    expect(disk.events[1]!.fd).toBe(disk.events[0]!.fd);
    expect(disk.events[0]!.text.endsWith('\n')).toBe(true);
    expect(JSON.parse(disk.events[0]!.text)).toEqual(done(id(1), null, 'answered'));
    expect(seen).toEqual([true]);
    expect(r.isNew(id(1), null)).toBe(false);
  });

  const failures: [string, () => void][] = [
    ['the write fails', () => (disk.write = 'throw')],
    ['the write comes short', () => (disk.write = 'short')],
    ['the sync fails', () => (disk.fsync = true)],
  ];
  for (const [name, break_] of failures) {
    test(`when ${name} it throws, and the file and the answers are as before`, () => {
      const d = temp();
      const file = join(d, 'live-record');
      let r = open(file);
      r.add(offer(1));
      const before = read(file);
      disk.events.length = 0;
      break_();
      for (const e of [done(id(2), null, 'answered'), reply(3), offer(4)]) thrown(() => r.add(e), d, sha('card 1'));
      expect(disk.faults).toBeGreaterThan(0);
      calm();
      expect(read(file)).toBe(before);
      expect(r.isNew(id(2), null)).toBe(true);
      expect(r.repliesOn(DAY)).toBe(0);
      expect(r.offered(id(4), sha('card 4'))).toBe(false);
      r = reopen(r, file);
      expect(read(file)).toBe(before);
      expect(r.isNew(id(2), null)).toBe(true);
    });
  }

  for (const [name, break_] of failures.slice(0, 2)) {
    test(`when ${name} and the file was cut back, the next add is whole`, () => {
      const file = fresh();
      let r = open(file);
      r.add(offer(1));
      break_();
      expect(() => r.add(offer(2))).toThrow();
      calm();
      r.add(offer(3));
      r = reopen(r, file);
      expect(read(file).startsWith(FIRST + line(offer(1)))).toBe(true);
      expect(lines(file)).toEqual([offer(1), offer(3)]);
    });
  }

  test('a short write is cut back, and the cut is synced', () => {
    const r = open(fresh());
    disk.events.length = 0;
    disk.write = 'short';
    expect(() => r.add(offer(1))).toThrow();
    expect(disk.events.map((e) => e.op)).toEqual(['write', 'cut', 'fsync']);
    expect(new Set(disk.events.map((e) => e.fd)).size).toBe(1);
  });

  test('a short write is not followed by a second one', () => {
    const r = open(fresh());
    disk.events.length = 0;
    disk.write = 'short';
    expect(() => r.add(offer(1))).toThrow();
    expect(disk.events.filter((e) => e.op === 'write')).toHaveLength(1);
  });

  test('when the file cannot be cut back, no later add is taken', () => {
    const d = temp();
    const file = join(d, 'live-record');
    let r = open(file);
    r.add(offer(1));
    disk.write = 'short';
    disk.cut = true;
    thrown(() => r.add(offer(2)), d, sha('card 1'), sha('card 2'));
    expect(disk.faults).toBe(2);
    calm();
    const left = read(file);
    thrown(() => r.add(offer(3)), d);
    thrown(() => r.add(done(id(4), null, 'stopped')), d);
    expect(read(file)).toBe(left);
    expect(r.offered(id(1), sha('card 1'))).toBe(true);
    expect(r.offered(id(2), sha('card 2'))).toBe(false);
    expect(r.isNew(id(4), null)).toBe(true);
    // The next start cuts the half line off.
    r = reopen(r, file);
    expect(read(file)).toBe(FIRST + line(offer(1)));
    r.add(offer(3));
    expect(lines(file)).toEqual([offer(1), offer(3)]);
  });
});

describe('replyHash and knowsReply', () => {
  const base = { id: id(1), chat: 'made-up-item', answers: [id(2), id(3)], text: 'The kettle is on.' };
  const others = [
    { ...base, id: id(4) },
    { ...base, chat: '~lead' },
    { ...base, answers: [id(3), id(2)] },
    { ...base, answers: [id(2)] },
    { ...base, answers: [] },
    { ...base, text: 'The kettle is off.' },
    { ...base, text: `${base.text} ` },
  ];

  test('64 lower-case hex, the same for the same reply whatever else the object holds', () => {
    const hash = replyHash(base);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(replyHash({ text: base.text, answers: [...base.answers], chat: base.chat, id: base.id })).toBe(hash);
    expect(replyHash({ ...base, seq: 9 } as typeof base)).toBe(hash);
  });

  test('another for another reply', () => {
    const all = [base, ...others].map(replyHash);
    expect(new Set(all).size).toBe(all.length);
  });

  test('parts cannot be moved into one another', () => {
    const e = { id: '', chat: '', answers: [] as string[], text: '' };
    const all = [
      { ...e, id: 'ab', chat: 'c' },
      { ...e, id: 'a', chat: 'bc' },
      { ...e, chat: 'ab', text: 'c' },
      { ...e, chat: 'a', text: 'bc' },
      { ...e, answers: ['a', 'b'] },
      { ...e, answers: ['a,b'] },
      { ...e, answers: ['a","b'] },
      { ...e, answers: ['a'], text: 'b' },
      { ...e, answers: [''] },
      e,
      { ...e, text: '"]' },
      // Half of a pair is not the sign that stands for what cannot be read.
      { ...e, text: String.fromCharCode(0xd800) },
      { ...e, text: String.fromCharCode(0xfffd) },
    ].map(replyHash);
    expect(new Set(all).size).toBe(all.length);
  });

  test('it is this formula: another would forget every recorded reply', () => {
    expect(replyHash(base)).toBe(sha(JSON.stringify(['live-reply', base.id, base.chat, base.answers, base.text])));
  });

  test('it is not the hash of the bare parts: a fixed word stands first', () => {
    const parts = [base.id, base.chat, base.answers, base.text];
    expect(replyHash(base)).not.toBe(sha(JSON.stringify(parts)));
    expect(replyHash(base)).not.toBe(sha(JSON.stringify(base)));
  });

  test('a reply is known only as it was recorded', () => {
    const r = open(fresh());
    r.add({ t: 'reply', id: base.id, hash: replyHash(base), day: DAY });
    expect(r.knowsReply(base)).toBe(true);
    for (const other of others) expect(r.knowsReply(other)).toBe(false);
  });
});

test('200,000 entries are read back quickly', () => {
  const file = fresh();
  const of = (n: number): Entry => (n % 3 === 0 ? done(id(n), null, 'answered') : n % 3 === 1 ? reply(n) : offer(n));
  writeFileSync(file, FIRST + Array.from({ length: 200_000 }, (_, n) => line(of(n))).join(''), { mode: 0o600 });
  const from = performance.now();
  const r = open(file);
  // The aim is well under two seconds; the rest is for a busy machine.
  expect(performance.now() - from).toBeLessThan(5000);
  expect(r.repliesOn(DAY)).toBe(66_667);
  expect(r.isNew(id(199_998), null)).toBe(false);
  expect(r.offered(id(199_997), sha('card 199997'))).toBe(true);
});

describe('offerHash', () => {
  const words = { words: 'Make the button green.', settles: ['The colour is green.'], reason: 'You chose it here.', replaces: null as null | { card: string } | { item: string } };
  const base = { id: id(1), chat: 'made-up-item', card: words };
  const item = { id: id(1), chat: 'made-up-item', card: { item: 'made-up-item' } };
  const others = [
    { ...base, id: id(2) },
    { ...base, chat: '~lead' },
    { ...base, card: { ...words, words: 'Make the button blue.' } },
    { ...base, card: { ...words, settles: [] } },
    { ...base, card: { ...words, settles: ['The colour is ', 'green.'] } },
    { ...base, card: { ...words, reason: 'You chose it there.' } },
    { ...base, card: { ...words, replaces: { card: id(3) } } },
    { ...base, card: { ...words, replaces: { item: id(3) } } },
    item,
    { ...item, card: { item: 'another-item' } },
  ];

  test('64 lower-case hex, the same for the same card whatever order its keys are in', () => {
    const hash = offerHash(base);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(offerHash({ card: { replaces: null, reason: words.reason, settles: [...words.settles], words: words.words }, chat: base.chat, id: base.id })).toBe(hash);
  });

  test('another for another card, chat or card id, and a card of words never passes for an item\'s', () => {
    const all = [base, ...others].map(offerHash);
    expect(new Set(all).size).toBe(all.length);
  });

  test('it is this formula: another would forget every card offered', () => {
    expect(offerHash(base)).toBe(sha(JSON.stringify(['live-offer', base.id, base.chat, 'words', words.words, words.settles, words.reason, null])));
    const replacing = { ...base, card: { ...words, replaces: { card: id(3) } } };
    expect(offerHash(replacing)).toBe(sha(JSON.stringify(['live-offer', base.id, base.chat, 'words', words.words, words.settles, words.reason, ['card', id(3)]])));
    expect(offerHash(item)).toBe(sha(JSON.stringify(['live-offer', item.id, item.chat, 'item', 'made-up-item'])));
  });

  test('a card is known as offered only as it was recorded, also after a new start', () => {
    const file = fresh();
    let r = open(file);
    r.add({ t: 'offer', card: base.id, hash: offerHash(base) });
    r = reopen(r, file);
    expect(r.offered(base.id, offerHash(base))).toBe(true);
    expect(r.offered(base.id, offerHash({ ...base, card: { ...words, reason: 'Another.' } }))).toBe(false);
  });
});
