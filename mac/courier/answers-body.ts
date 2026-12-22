// Made-up answers and sessions for the courier's tests. Every value has the shape the courier checks and no more:
// keys and signatures are filled with `A` (a public key begins with `B`, as an uncompressed point does) and are not real. The two types are the overview's SpoolAnswer and SpoolSession,
// declared here because no file on main defines them.

export type SpoolAnswerKind = 'tap' | 'confirmed' | 'tap-off' | 'confirmed-off';

export interface SpoolAnswer {
  id: string;
  session: string;
  item: string;
  kind: SpoolAnswerKind;
  choice: 'proposed' | 'option';
  text: string;
  day: string;
  rev: string;
  builtFrom: string;
  signature: string;
}

export interface SpoolSession {
  id: string;
  mode: 'on' | 'off';
  key: string;
  publicKey: string;
  from: string;
  until: string;
  authenticatorData: string;
  clientDataJSON: string;
  signature: string;
  deviceKey: string | null;
  deviceSignature: string | null;
  switch: string | null;
  switchFrom: string | null;
}

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

// An id of 26 characters: a prefix of 24 and two characters that count up. Index 0 of the answers is the made-up answer id.
function idOf(prefix: string, i: number): string {
  const n = 24 * 32 + 25 + i;
  return `${prefix}${ALPHABET[n >> 5]}${ALPHABET[n & 31]}`;
}
const ANSWER_PREFIX = '0123456789ABCDEFGHJKMNPQ';
const SESSION_PREFIX = 'Z123456789ABCDEFGHJKMNPQ';
const SWITCH_PREFIX = 'Y123456789ABCDEFGHJKMNPQ';

export const answerId = (i: number): string => idOf(ANSWER_PREFIX, i);
export const sessionId = (i: number): string => idOf(SESSION_PREFIX, i);

/** An `on` session: its own id for index i. */
export function onSession(i: number): SpoolSession {
  return {
    id: sessionId(i),
    mode: 'on',
    key: 'abcdefghij234567abcd',
    publicKey: `B${'A'.repeat(86)}`,
    from: '2026-12-03T10:00:00Z',
    until: '2026-12-03T11:00:00Z',
    authenticatorData: 'A'.repeat(50),
    clientDataJSON: 'eyJ0eXBlIjoid2ViYXV0aG4uZ2V0In0',
    signature: `MEUCIQ${'A'.repeat(60)}`,
    deviceKey: null,
    deviceSignature: null,
    switch: null,
    switchFrom: null,
  };
}

/** An `off` session: as `on`, with `until` `-`, a device key and signature, and the switch-off's id and time. */
export function offSession(i: number): SpoolSession {
  return {
    ...onSession(i),
    mode: 'off',
    until: '-',
    deviceKey: `B${'A'.repeat(86)}`,
    deviceSignature: 'A'.repeat(86),
    switch: idOf(SWITCH_PREFIX, i),
    switchFrom: '2026-12-03T09:00:00Z',
  };
}

/** An answer numbered i, naming session `session` (an index, or an id as text). */
export function answer(i: number, session: number | string, kind: SpoolAnswerKind, day = '2000-01-01'): SpoolAnswer {
  return {
    id: answerId(i),
    session: typeof session === 'number' ? sessionId(session) : session,
    item: 'v2-confirm',
    kind,
    choice: 'option',
    text: 'Option two',
    day,
    rev: 'c'.repeat(64),
    builtFrom: 'b'.repeat(40),
    signature: 'A'.repeat(86),
  };
}

/** The body of GET /mac/answers. The parts are plain objects, so a test may bend one into a misshapen value. */
export function body(answers: object[], sessions: object[]): { answers: object[]; sessions: object[] } {
  return { answers, sessions };
}
