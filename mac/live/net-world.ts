// Test helper only. A clock that moves when told, made-up token values, a made-up keychain tool, made-up sockets and a
// look for the values in what was written.
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Socket, SocketEvents, SocketMaker } from './line.ts';
import type { After, Token, TokenPair } from './token.ts';

export const BASE = 'https://site.example.test/mac';

// Put together here, so that nothing in the file has the shape of a key.
const made = (parts: string[]): string => parts.join('');
const HEX = ['7f3a9c1e', '2b8d4f60', 'a5c7e913', '0d64b2f8', 'c19e5a37', '48f0d6ba', '93b7c2e5', '6a1d8f04'];
export const FIRST: TokenPair = { id: `${made(HEX.slice(0, 4))}.access`, secret: made(HEX) };
export const SECOND: TokenPair = { id: `${made(HEX.slice(4))}.access`, secret: made([...HEX].reverse()) };
/** The other form a secret may have: a word, 40 letters and digits, 8 of hex. */
export const PREFIXED: TokenPair = { id: FIRST.id, secret: made(['cf', 'ast_', 'Qx7Lm2Rt9Kp4Ws6Zn3Vb', 'Hj8Ya5Cd1Fg0Te2Ui7Oq', 'b04e7a19']) };

/** Fails where any 8 units on end of any value stand in any of the texts. */
export function noValueIn(texts: unknown[], values: readonly string[] = [FIRST.id, FIRST.secret, SECOND.id, SECOND.secret, PREFIXED.secret]): void {
  const all = texts.map((t) => (t instanceof Error ? `${t.message} ${t.stack} ${String(t.cause)}` : typeof t === 'string' ? t : JSON.stringify(t))).join('\n');
  for (const value of values) {
    for (let at = 0; at + 8 <= value.length; at++) {
      const piece = value.slice(at, at + 8);
      if (piece !== '.access' && all.includes(piece)) throw new Error(`a part of a token value was written, at ${at} of ${value.length}`);
    }
  }
}

/** For what a real process or socket does, which takes its time on a busy computer. */
export const PATIENCE = { timeout: 15_000 };

export async function flush(rounds = 20): Promise<void> {
  for (let i = 0; i < rounds; i++) await new Promise((r) => setImmediate(r));
}

/** `rounds`: how many rounds of the event loop are given between two timers. */
export function manualClock(start = 1_000_000, rounds = 20) {
  let now = start;
  let timers: { due: number; run: () => void }[] = [];
  const after: After = (ms, run) => {
    const timer = { due: now + ms, run };
    timers.push(timer);
    return () => void (timers = timers.filter((t) => t !== timer));
  };
  /** Time passes; each timer runs at its own time. */
  async function pass(ms: number): Promise<void> {
    const until = now + ms;
    for (;;) {
      await flush(rounds);
      const next = timers.filter((t) => t.due <= until).sort((a, b) => a.due - b.due)[0];
      if (next === undefined) break;
      now = Math.max(now, next.due);
      timers = timers.filter((t) => t !== next);
      next.run();
    }
    now = Math.max(now, until);
    await flush(rounds);
  }
  return {
    now: () => now,
    after,
    pass,
    /** The computer slept: the time is later at once, and what was due runs late. */
    async jump(ms: number): Promise<void> {
      now += ms;
      await pass(0);
    },
    timers: (): number => timers.length,
    /** How long until the next timer, or null where there is none. */
    next: (): number | null => (timers.length === 0 ? null : Math.max(0, Math.min(...timers.map((t) => t.due)) - now)),
  };
}

/** A token held in memory: what a test sets is what `get` gives. */
export function madeUpToken(pair: TokenPair | null = FIRST) {
  const h = {
    pair,
    gets: 0,
    refusals: 0,
    get: async (): Promise<TokenPair | null> => {
      h.gets++;
      return h.pair;
    },
    refused: (): void => void h.refusals++,
    own: (): readonly string[] => (h.pair === null ? [] : [h.pair.id, h.pair.secret]),
    close: (): void => {},
  };
  return h satisfies Token;
}

/**
 * A script in place of the keychain tool, in a folder of its own. It writes down its arguments and its process id, and
 * gives what was stored under the service's name.
 */
export function keychainTool() {
  const dir = mkdtempSync(join(tmpdir(), 'live-token-'));
  const tool = join(dir, 'tool');
  writeFileSync(
    tool,
    `#!/bin/sh
printf '%s\\n' "$*" >> '${dir}/argv'
printf '%s\\n' "$$" >> '${dir}/pids'
if [ -f '${dir}/hang' ]; then exec sleep 60; fi
if [ -f '${dir}/flood' ]; then exec yes; fi
cat "${dir}/item-$3" 2>/dev/null || exit 44
if [ -f '${dir}/fail' ]; then exit 1; fi
`,
  );
  chmodSync(tool, 0o755);
  const lines = (name: string): string[] => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), 'utf8').split('\n').filter(Boolean) : []);
  return {
    dir,
    tool,
    /** Stores a value; `\n` is added as the tool adds it. */
    store(service: string, value: string): void {
      writeFileSync(join(dir, `item-${service}`), `${value}\n`);
    },
    keep(pair: TokenPair, project: string | null = 'demo'): void {
      const end = project === null ? '' : `.${project}`;
      this.store(`wideawake-mac-id${end}`, pair.id);
      this.store(`wideawake-mac-secret${end}`, pair.secret);
    },
    remove(service: string): void {
      rmSync(join(dir, `item-${service}`), { force: true });
    },
    /** From now on the tool answers nothing. */
    hang(): void {
      writeFileSync(join(dir, 'hang'), '');
    },
    /** From now on the tool writes without end. */
    flood(): void {
      writeFileSync(join(dir, 'flood'), '');
    },
    /** From now on the tool fails, whatever it has written. */
    fail(): void {
      writeFileSync(join(dir, 'fail'), '');
    },
    calls: (): string[] => lines('argv'),
    pids: (): number[] => lines('pids').map(Number),
    end(): void {
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

export interface MadeSocket extends Socket {
  url: string;
  headers: Record<string, string>;
  on: SocketEvents;
  sent: string[];
  /** Asked to close; as with a real one whose listeners are off, nothing follows. */
  closed: boolean;
  isOpen: boolean;
  /** What `unsent` says. */
  waiting: number;
  open(): void;
  /** A message from the room. */
  hears(m: unknown): void;
  /** The other side, or the net, ends it. */
  ends(code: number): void;
}

/** Sockets that do what a test says. `made` holds each one ever made. */
export function madeUpSockets() {
  const made: MadeSocket[] = [];
  const h = {
    made,
    throws: false,
    maker: ((url, headers, on) => {
      if (h.throws) throw new Error('made up');
      let over = false;
      const end = (code: number): void => {
        if (over) return;
        over = true;
        s.isOpen = false;
        on.close(code);
      };
      const s: MadeSocket = {
        url, headers, on, sent: [], closed: false, isOpen: false, waiting: 0,
        send(text) {
          if (!s.isOpen) throw new Error('not open');
          s.sent.push(text);
        },
        close() {
          s.closed = true;
          s.isOpen = false;
        },
        unsent: () => s.waiting,
        open() {
          s.isOpen = true;
          on.open();
        },
        hears(m) {
          on.message(typeof m === 'string' ? m : JSON.stringify(m));
        },
        ends: end,
      };
      made.push(s);
      return s;
    }) as SocketMaker,
    last: (): MadeSocket => made.at(-1)!,
    /** Those the line has not left. */
    live: (): MadeSocket[] => made.filter((s) => !s.closed),
  };
  return h;
}
