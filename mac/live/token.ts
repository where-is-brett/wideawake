// The token the Mac shows its site: two values from the login keychain, read by the system's own tool. They stay in
// memory: no log line, error or argument of a process holds one.
import { spawn } from 'node:child_process';
import { join } from 'node:path';

/** Runs `run` once, `ms` from now; what it returns calls that off. */
export type After = (ms: number, run: () => void) => () => void;

export interface TokenPair { readonly id: string; readonly secret: string }

export interface TokenParts {
  /** Null where the site has one project, whose keychain items carry no project's name. */
  project: string | null;
  /** The keychain tool. */
  tool: string;
  /** The home folder whose login keychain is read. */
  home: string;
  now(): number;
  after: After;
  log(line: string): void;
}

export interface Token {
  /** The two values, read where none are held or the site has refused them; null where there are none. */
  get(): Promise<TokenPair | null>;
  /** The site refused what `get` gave: read again, at most once in 5 minutes. */
  refused(): void;
  /** Every value read since this was made, for the screen of replies: each time a project's parts are begun anew, none. */
  own(): readonly string[];
  /** A reading under way is given up. */
  close(): void;
}

// The courier's own limit, sizes and forms.
const READ_MS = 10_000;
const AGAIN_MS = 5 * 60_000;
const OUTPUT_MAX = 200;
const ID_RE = /^[0-9a-f]{32}\.access$/;
const SECRET_RE = /^(?:cfast_[A-Za-z0-9]{40}[0-9a-f]{8}|[0-9a-f]{64})$/;

const NONE = 'the keychain holds no token for the site';
const SILENT = 'the keychain gave no answer';

export function token(p: TokenParts): Token {
  const end = p.project === null ? '' : `.${p.project}`;
  const keychain = join(p.home, 'Library/Keychains/login.keychain-db');
  const own = new Set<string>();
  let held: TokenPair | null = null;
  /** To be read again: nothing is held, or the site refused what is. */
  let stale = true;
  let readAt: number | null = null;
  let reading: Promise<TokenPair | null> | null = null;
  /** Gives up the item being read. */
  let giveUp: (() => void) | null = null;
  let closed = false;
  let said = false;

  /** One item of the keychain: its value in the right form, or which word says why there is none. */
  function item(service: string, form: RegExp): Promise<{ value: string } | { why: string }> {
    return new Promise((resolve) => {
      const child = spawn(p.tool, ['find-generic-password', '-s', service, '-a', 'mac', '-w', keychain], { stdio: ['ignore', 'pipe', 'ignore'] });
      const chunks: Buffer[] = [];
      let size = 0;
      let over = false;
      const done = (got: { value: string } | { why: string }): void => {
        if (over) return;
        over = true;
        stop();
        giveUp = null;
        resolve(got);
      };
      const kill = (why: string): void => {
        child.kill('SIGKILL');
        child.stdout?.destroy();
        done({ why });
      };
      const stop = p.after(READ_MS, () => kill(SILENT));
      giveUp = () => kill(NONE);
      // First: a start that fails says so later, and may have made no pipe to listen to.
      child.on('error', () => done({ why: NONE }));
      child.stdout?.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > OUTPUT_MAX) kill(NONE);
        else chunks.push(chunk);
      });
      child.on('close', (code) => {
        const value = Buffer.concat(chunks).toString('utf8').replace(/\n$/, '');
        done(code === 0 && form.test(value) ? { value } : { why: NONE });
      });
    });
  }

  async function both(): Promise<TokenPair | { why: string }> {
    const id = await item(`wideawake-mac-id${end}`, ID_RE);
    if ('why' in id) return id;
    if (closed) return { why: NONE };
    const secret = await item(`wideawake-mac-secret${end}`, SECRET_RE);
    return 'why' in secret ? secret : { id: id.value, secret: secret.value };
  }

  async function read(): Promise<TokenPair | null> {
    readAt = p.now();
    let got: TokenPair | { why: string };
    try {
      got = await both();
    } catch {
      got = { why: NONE };
    }
    if (closed) return null;
    if ('why' in got) {
      held = null;
      if (!said) p.log(got.why);
      said = true;
      return null;
    }
    held = got;
    stale = said = false;
    own.add(got.id).add(got.secret);
    return held;
  }

  return {
    async get() {
      if (closed) return null;
      if (reading !== null) return reading;
      if (!stale || (readAt !== null && p.now() - readAt < AGAIN_MS)) return held;
      reading = read().finally(() => void (reading = null));
      return reading;
    },
    refused() {
      stale = true;
    },
    own: () => [...own],
    close() {
      closed = true;
      held = null;
      giveUp?.();
    },
  };
}
