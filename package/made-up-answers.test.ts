// The made-up answers a project's own tests read, held to the contract's own checks and to what the site serves.
import {
  ANSWER_ID_RE, answerHash, answerMessage, certJson, certTimesOk, challengeOfJson, fingerprint, rev, sessionDaysOk, switchJson,
  verifyPasskeyOver, verifyRawSignature,
} from '../format/contract.js';
import type { Field } from '../format/display.ts';
import { madeUpKey } from '../format/test-p256.ts';
import { webcryptoSha256, webcryptoVerifyDer, webcryptoVerifyRaw } from '../site/src/passkey.ts';
import { idOf, put } from '../site/test/answer-chains.ts';
import { MODES, answersWorld } from '../site/test/answers-world.ts';
import { madeUpAnswers } from './made-up-answers.ts';

type Made = Awaited<ReturnType<typeof madeUpAnswers>>;
type Expected = { project: string; item: string; fields: Field[]; hostname: string };

const PROJECT = 'example-project';
const ITEM = 'q-1';
const HOSTNAME = 'dash.example.test';
const FIELDS: Field[] = [
  { name: 'question', text: 'Ship the made-up thing?' },
  { name: 'proposal', text: 'Yes' },
  { name: 'option', text: 'No' },
  { name: 'why', text: 'A made-up reason.' },
  { name: 'otherwise', text: 'Nothing happens.' },
  { name: 'meanwhile', text: 'We wait.' },
  { name: 'context', text: 'A made-up place.' },
  { name: 'purpose', text: 'A made-up purpose.' },
  { name: 'asked', text: '2026-12-01' },
  { name: 'by', text: 'tap' },
];
const BASE = { project: PROJECT, item: ITEM, fields: FIELDS };
const EXPECTED: Expected = { ...BASE, hostname: HOSTNAME };

/**
 * What the contract says of the one answer and its session, for the project, item, fields and site name a reader expects.
 * `rev`: the answer's rev is that of the expected entry. `answer`: the session's key signed the expected text.
 * `passkey`: the passkey's assertion covers the certificate (on) or the switch (off). `device`: off only, the device
 * key signed the certificate.
 */
async function verdict(made: Made, want: Expected) {
  const [a] = made.answers;
  const [s] = made.sessions;
  const entryRev = await rev(want.project, want.item, want.fields, webcryptoSha256);
  const hash = await answerHash(
    { id: a.id, project: want.project, item: want.item, kind: a.kind, choice: a.choice, text: a.text, day: a.day, rev: entryRev, builtFrom: a.builtFrom },
    webcryptoSha256,
  );
  const certificate = certJson({ session: s.id, project: want.project, mode: s.mode, publicKey: s.publicKey, from: s.from, until: s.until });
  const signedByPasskey = s.mode === 'on'
    ? certificate
    : switchJson({ switch: s.switch as string, project: want.project, to: 'off', deviceKey: s.deviceKey as string, from: s.switchFrom as string });
  const assertion = await verifyPasskeyOver(
    { authenticatorData: s.authenticatorData, clientDataJSON: s.clientDataJSON, signature: s.signature },
    { hostname: want.hostname, challenge: await challengeOfJson(signedByPasskey, webcryptoSha256), spki: made.passkey.spki },
    { sha256: webcryptoSha256, verifyDer: webcryptoVerifyDer },
  );
  return {
    rev: a.rev === entryRev,
    answer: await verifyRawSignature(s.publicKey, a.signature, answerMessage(a.session, hash), webcryptoVerifyRaw),
    passkey: assertion.ok,
    device: s.mode === 'on' ? null : await verifyRawSignature(s.deviceKey as string, s.deviceSignature as string, certificate, webcryptoVerifyRaw),
  };
}

describe.each(MODES)('madeUpAnswers, %s', (mode) => {
  const good = { rev: true, answer: true, passkey: true, device: mode === 'off' ? true : null };
  const kind = mode === 'on' ? 'tap' : 'tap-off';

  it('has the keys the site serves, in its order', async () => {
    const w = await answersWorld(mode);
    put(w.raw, 'answers', await w.chains.answer(idOf(301), w.session, w.sessionKey));
    const res = await w.call('mac', 'GET', '/mac/answers');
    expect(res.status).toBe(200);
    const served = (await res.json()) as { answers: object[]; sessions: object[] };
    expect([served.answers.length, served.sessions.length]).toEqual([1, 1]);

    const made = await madeUpAnswers({ ...BASE, mode });
    expect([made.answers.length, made.sessions.length]).toEqual([1, 1]);
    expect(Object.keys(made.answers[0])).toEqual(Object.keys(served.answers[0]));
    expect(Object.keys(made.sessions[0])).toEqual(Object.keys(served.sessions[0]));
  });

  it('the answer, the certificate and the switch verify by the contract', async () => {
    const made = await madeUpAnswers({ ...BASE, mode });
    const [a] = made.answers;
    const [s] = made.sessions;
    expect(await verdict(made, EXPECTED)).toEqual(good);
    expect(s.mode).toBe(mode);
    expect(a.item).toBe(ITEM);
    expect(a.session).toBe(s.id);
    expect(a.id).toMatch(ANSWER_ID_RE);
    expect(s.id).toMatch(ANSWER_ID_RE);
    expect(certTimesOk(s)).toBe(true);
    expect(sessionDaysOk(s, a.day, 'UTC')).toBe(true);
    if (mode === 'on') {
      expect([s.deviceKey, s.deviceSignature, s.switch, s.switchFrom]).toEqual([null, null, null, null]);
    } else {
      expect(s.switch).toMatch(ANSWER_ID_RE);
    }
  });

  it.each<[string, Partial<Expected>, object]>([
    ['another item', { item: 'q-2' }, { rev: false, answer: false }],
    ['another field text', { fields: FIELDS.map((f) => (f.name === 'question' ? { ...f, text: 'Ship another thing?' } : f)) }, { rev: false, answer: false }],
    ['another project', { project: 'another-project' }, { rev: false, answer: false, passkey: false, device: mode === 'off' ? false : null }],
  ])('%s does not verify', async (_name, change, refused) => {
    const made = await madeUpAnswers({ ...BASE, mode });
    expect(await verdict(made, EXPECTED)).toEqual(good);
    expect(await verdict(made, { ...EXPECTED, ...change })).toEqual({ ...good, ...refused });
  });

  it('the fingerprint is that of the passkey it returns', async () => {
    const made = await madeUpAnswers({ ...BASE, mode });
    expect(made.sessions[0].key).toBe(await fingerprint(made.passkey.spki, webcryptoSha256));
  });

  it('gives the defaults when only the project, item and fields are given', async () => {
    // The mode is left out in the 'on' run, as 'on' is its default.
    const made = await madeUpAnswers(mode === 'on' ? BASE : { ...BASE, mode });
    const [a] = made.answers;
    const [s] = made.sessions;
    expect(await verdict(made, EXPECTED)).toEqual(good);
    expect({ kind: a.kind, choice: a.choice, text: a.text, day: a.day, builtFrom: a.builtFrom })
      .toEqual({ kind, choice: 'proposed', text: 'Yes', day: '2026-12-03', builtFrom: '0'.repeat(40) });
    expect({ mode: s.mode, from: s.from, until: s.until, switchFrom: s.switchFrom })
      .toEqual({ mode, from: '2026-12-03T10:00:00Z', until: mode === 'on' ? '2026-12-03T16:00:00Z' : '-', switchFrom: mode === 'on' ? null : '2026-12-03T09:50:00Z' });
  });

  it('with the defaults alone, the day is inside the session in every time zone', async () => {
    const made = await madeUpAnswers(mode === 'on' ? BASE : { ...BASE, mode });
    const [a] = made.answers;
    const [s] = made.sessions;
    const zones = [...Intl.supportedValuesOf('timeZone'), 'Pacific/Kiritimati'];
    expect(zones.filter((zone) => !sessionDaysOk(s, a.day, zone))).toEqual([]);
  });

  it.each(['not a time', '2026-12-03', '2026-12-03T10:00:00.000Z', '2026-12-03T10:00:00+01:00'])('refuses %s as from, by name', async (from) => {
    await expect(madeUpAnswers({ ...BASE, mode, from })).rejects.toThrow(new Error('madeUpAnswers: from is not a time like 2026-12-03T10:00:00Z'));
  });

  it('uses every option given', async () => {
    const given = {
      project: 'another-project',
      item: 'q-7',
      fields: FIELDS.map((f) => (f.name === 'by' ? { ...f, text: 'confirm' } : f)),
      hostname: 'other.example.test',
    };
    const values = {
      kind: mode === 'on' ? 'confirmed' : 'confirmed-off',
      choice: 'option',
      text: 'No',
      day: '2026-12-09',
      builtFrom: '1234567890'.repeat(4),
    };
    const made = await madeUpAnswers({ ...given, ...values, mode, from: '2026-12-09T02:00:00Z' });
    const [a] = made.answers;
    const [s] = made.sessions;
    expect(await verdict(made, given)).toEqual(good);
    // The site name is in what the passkey signed, so the default one is refused.
    expect(await verdict(made, { ...given, hostname: HOSTNAME })).toEqual({ ...good, passkey: false });
    expect({ item: a.item, kind: a.kind, choice: a.choice, text: a.text, day: a.day, builtFrom: a.builtFrom }).toEqual({ item: 'q-7', ...values });
    expect({ mode: s.mode, from: s.from, until: s.until, switchFrom: s.switchFrom })
      .toEqual({ mode, from: '2026-12-09T02:00:00Z', until: mode === 'on' ? '2026-12-09T08:00:00Z' : '-', switchFrom: mode === 'on' ? null : '2026-12-09T01:50:00Z' });
    expect(sessionDaysOk(s, a.day, 'UTC')).toBe(true);
  });

  it('returns the passkey it is given, and signs with it', async () => {
    const passkey = await madeUpKey();
    const made = await madeUpAnswers({ ...BASE, mode, passkey });
    expect(made.passkey).toBe(passkey);
    expect(await verdict({ ...made, passkey }, EXPECTED)).toEqual(good);
    expect(made.sessions[0].key).toBe(await fingerprint(passkey.spki, webcryptoSha256));
  });
});
