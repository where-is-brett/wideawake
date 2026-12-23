// For a project's own tests: one signed answer and its session, as GET /mac/answers serves them. Every key and value is made up.
import { answerHash, answerMessage, base64urlEncode, certJson, certTimesOk, challengeOfJson, fingerprint, rev, switchJson } from '../format/contract.js';
import type { Field } from '../format/display.ts';
import { madeUpKey, signRaw } from '../format/test-p256.ts';
import type { MadeUpKey } from '../format/test-p256.ts';
import { madeUpAssertion, nodeSha256 } from '../heavy/test-assertion.ts';
import { newId } from '../site/src/passkey.ts';

export type MadeUpAnswer = { id: string; session: string; item: string; kind: string; choice: string; text: string; day: string; rev: string; builtFrom: string; signature: string };
export type MadeUpSession = { id: string; mode: 'on' | 'off'; key: string; publicKey: string; from: string; until: string; authenticatorData: string; clientDataJSON: string; signature: string; deviceKey: string | null; deviceSignature: string | null; switch: string | null; switchFrom: string | null };
export type MadeUpAnswersOptions = {
  project: string; item: string;
  /** Signed as given, good or bad. */
  fields: Field[];
  /** The site name the passkey signs for. Default: 'dash.example.test'. */
  hostname?: string;
  /** Default: 'on'. */
  mode?: 'on' | 'off';
  /** Default: 'tap', or 'tap-off' when the mode is 'off'. Not read from `fields`: for an entry that is to be confirmed, give it. */
  kind?: string;
  /** Default: 'proposed'. */
  choice?: string;
  /** Default: 'Yes'. Not read from `fields`: when the proposal is not 'Yes', give it. */
  text?: string;
  /** Default: '2026-12-03'. Goes together with `from`: give both or neither. */
  day?: string;
  /** Default: '2026-12-03T10:00:00Z'. Goes together with `day`. An 'on' session lasts 6 hours; an 'off' one was switched ten minutes before. */
  from?: string;
  /** Default: forty zeros. */
  builtFrom?: string;
  /** Default: a new made-up key. */
  passkey?: MadeUpKey;
};

export async function madeUpAnswers(o: MadeUpAnswersOptions): Promise<{ answers: MadeUpAnswer[]; sessions: MadeUpSession[]; passkey: MadeUpKey }> {
  const {
    project, item, fields, hostname = 'dash.example.test', mode = 'on', kind = mode === 'on' ? 'tap' : 'tap-off', choice = 'proposed',
    text = 'Yes', day = '2026-12-03', from = '2026-12-03T10:00:00Z', builtFrom = '0'.repeat(40),
  } = o;
  if (!certTimesOk({ mode: 'off', from, until: '-' })) throw new Error('madeUpAnswers: from is not a time like 2026-12-03T10:00:00Z');
  const passkey = o.passkey ?? (await madeUpKey());
  const sessionKey = await madeUpKey();

  const sign = async (key: MadeUpKey, message: string) => base64urlEncode(await signRaw(key, new TextEncoder().encode(message)));
  const assert = async (message: string) => madeUpAssertion(await challengeOfJson(message, nodeSha256), hostname, passkey);
  const at = (ms: number) => new Date(Date.parse(from) + ms).toISOString().replace(/\.\d{3}Z$/, 'Z');

  const id = newId();
  const key = await fingerprint(passkey.spki, nodeSha256);
  const publicKey = base64urlEncode(sessionKey.raw65);
  let session: MadeUpSession;
  if (mode === 'on') {
    const until = at(6 * 3_600_000);
    const assertion = await assert(certJson({ session: id, project, mode, publicKey, from, until }));
    session = { id, mode, key, publicKey, from, until, ...assertion, deviceKey: null, deviceSignature: null, switch: null, switchFrom: null };
  } else {
    const device = await madeUpKey();
    const deviceKey = base64urlEncode(device.raw65);
    const switchId = newId();
    const switchFrom = at(-600_000);
    const assertion = await assert(switchJson({ switch: switchId, project, to: 'off', deviceKey, from: switchFrom }));
    const deviceSignature = await sign(device, certJson({ session: id, project, mode, publicKey, from, until: '-' }));
    session = { id, mode, key, publicKey, from, until: '-', ...assertion, deviceKey, deviceSignature, switch: switchId, switchFrom };
  }

  const answer = { id: newId(), session: id, item, kind, choice, text, day, rev: await rev(project, item, fields, nodeSha256), builtFrom };
  const signature = await sign(sessionKey, answerMessage(id, await answerHash({ ...answer, project }, nodeSha256)));
  return { answers: [{ ...answer, signature }], sessions: [session], passkey };
}
