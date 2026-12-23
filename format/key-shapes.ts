// The shapes of a key, written once more from scripts/export-scan.ts: a test holds the two equal.

export type Span = [number, number];

const BEGIN = /-----[ ]*BEGIN(?! PUBLIC KEY-----)[ A-Z0-9]*-----/gi;
/** The last line of a key block, whatever its label. */
const END = /-----[ ]*END[ A-Z0-9]*-----/gi;
const CLOUD_ID = /AKIA[0-9A-Z]{16}/g;
const MAPS_KEY = /AIza[0-9A-Za-z_-]{35}/g;
const KEY_PATTERNS = [
  BEGIN,
  /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{20,}/g,
  /(?<![A-Za-z0-9_-])sk_live_[A-Za-z0-9]{10,}/g,
  /gh[pousr]_[A-Za-z0-9]{30,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /xox[abprs]-[A-Za-z0-9-]{10,}/g,
  CLOUD_ID,
  MAPS_KEY,
  /glpat-[A-Za-z0-9_-]{20,}/g,
];
/** Of a fixed length, so a second match that begins inside a first one reaches further. */
const OVERLAPPING = new Set([CLOUD_ID, MAPS_KEY]);

const LONG_RUN = /[A-Za-z0-9+/_-]{32,}={0,2}/g;
const P256_HEADER = 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE';
const BASE64_ALPHABETS = [
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/',
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_',
];
const INTEGRITY = ['sha512-', 'sha384-', 'sha256-', 'sha1-'];

function all(re: RegExp, line: string): Span[] {
  const out: Span[] = [];
  re.lastIndex = 0;
  for (let m = re.exec(line); m; m = re.exec(line)) {
    out.push([m.index, m.index + m[0].length]);
    if (OVERLAPPING.has(re)) re.lastIndex = m.index + 1;
  }
  return out;
}

function isLongKey(run: string): boolean {
  if (run === P256_HEADER || BASE64_ALPHABETS.includes(run)) return false;
  if (INTEGRITY.some((p) => run.startsWith(p) && /^[A-Za-z0-9+/]+={0,2}$/.test(run.slice(p.length)))) return false;
  return /[0-9]/.test(run) && /[a-z]/.test(run) && /[A-Z]/.test(run);
}

/** The spans in order, those that overlap or touch made one. */
export function joined(spans: Span[]): Span[] {
  const out: Span[] = [];
  for (const [start, end] of [...spans].sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && start <= last[1]) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
  }
  return out;
}

/** Where one line holds a key's shape, as [start, end). */
export function keySpans(line: string): Span[] {
  const long = all(LONG_RUN, line).filter(([a, b]) => isLongKey(line.slice(a, b)));
  return joined([...KEY_PATTERNS.flatMap((re) => all(re, line)), ...long]);
}

/** Where one line begins a key block, and where it ends one. */
export function blockMarks(line: string): { begins: Span[]; ends: Span[] } {
  return { begins: all(BEGIN, line), ends: all(END, line) };
}
