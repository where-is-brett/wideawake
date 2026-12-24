// The names a project may import, entry by entry. A name is added or taken away here on purpose, or not at all.
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Adapter, BuildInput, BuildOutput } from './adapter.ts';

const words = (text: string): string[] => text.trim().split(/\s+/);

/** An entry file's names, by the file each comes from, as the entry file writes its path. */
type Sources = Record<string, { values: string[]; types: string[] }>;
const from = (values: string, types = ''): Sources[string] => ({ values: words(values).filter(Boolean), types: words(types).filter(Boolean) });
const valuesOf = (sources: Sources): string[] => Object.values(sources).flatMap((s) => s.values);
const typesOf = (sources: Sources): string[] => Object.values(sources).flatMap((s) => s.types);

const ADAPTER: Sources = {
  '../format/display.ts': from(
    'validateDisplay realDay MAX_HEAVY MAX_PLACE MAX_PLAN_COUNT MAX_PLAN_LIST MAX_PLAN_PAST MAX_PLAN_PIECES MAX_PLAN_TEXT ID_RE DAY_RE',
    'Display Group Item Field FieldName Decided Reworked Vocab Usage UsageRow HeavyEntry NewsLine PieceState Plan PlanNext PlanNow PlanPast PlanPiece Track Checked',
  ),
  '../format/screen.ts': from('screenText', 'Finding'),
  '../format/session-records.ts': from('countsOf eachLine isMissing jsonlFiles listDir modelLabel Unreadable', 'Counts'),
  '../mac/spool.ts': from('writeAtomic syncDir'),
  '../mac/node-crypto.ts': from('nodeSha256 nodeVerifyDer nodeVerifyRaw'),
  '../mac/registry.ts': from('checkHeavyActions', 'NewsFile HeavyAction Adapter BuildInput BuildOutput AnswersIO AnswersCommand AnswerEntry AnswerWords AnswersPart'),
  '../mac/certificates.ts': from('certificateHolds', 'CertificateRecords'),
  '../mac/main-commit.ts': from('commitOfMain'),
};
const CERTIFICATE_VALUES = words('certificateOf certificateFault plainCopy bytesOk cryptoCopy');
const CERTIFICATE_TYPES = words('Certificate CertificateCrypto');
const CONTRACT_VALUES = words(`
  ANSWER_ID_RE ANSWER_KINDS ASSERTION_FAILS BARRED BY_RE CERT_TIME_RE CHECK_OFF_COUNTS CHOICES COMMIT40_RE
  DEFAULT_DAY_TIME_ZONE FIELD_ORDER FINGERPRINT_RE HEX64_RE KINDS LOCK_BODY_MAX LOCK_HEADER LOCK_HEADER_RE OFF_MAX_MS
  OPEN_ROUTES PUBLIC_KEY_RE RAW_SIGNATURE_RE RECEIPT_REASONS RECEIPT_REASON_RE RECEIPT_STATES REQUEST_SKEW_MS
  SESSION_MAX_MS SETTLES_MAX SINGLE_FIELDS SWITCH_ON_NEEDS_CHECK SWITCH_PENDING_MS V1_FIELD_NAMES WAIT_SECONDS
  answerHash answerMessage answerable base32 base64urlDecode base64urlEncode certJson certTimesOk challengeOfJson
  checkFieldsV2 checkRegistration checkTimeZone derToRaw fingerprint hasBarred isChoiceText isOpenRoute isP256Spki
  keyForDay kindOf parseAnswerKey rawP256ToSpki readRegistration requestMessage rev sessionDaysOk siteDay splitOptions
  switchJson verifyPasskeyOver verifyRawSignature waitJson
`);
const CONTRACT_TYPES = words('Field Sha256 VerifyDer VerifyRaw AnswerKey KeyFileEntry');
const PROOF_VALUES = [
  ...CONTRACT_VALUES,
  ...words(`
    ACTION_ID_RE HEAVY_HOLD_MS MAX_LIFETIME_MS MAX_LINE MAX_LINES MAX_TEXT_BYTES PROJECT_ID_RE PROOF_CHECKS PROOF_FORMAT
    SKEW_MS approvalText canonical checkHeavyEntry checkLines heavyKey parseApproval proveApproval resumeText textHash
  `),
];
const PROOF_TYPES = [...CONTRACT_TYPES, ...words('ProofSha256 ProofVerifyDer Approval PinnedAction Pins Deps')];
const GUARD_VALUES = words('GUARD_PIN_DIR guardInstalled verifyLine requestSignature');
const TESTING: Sources = {
  '../format/test-p256.ts': from('madeUpKey rawToDer signRaw signUntil', 'MadeUpKey SignForm'),
  '../heavy/test-assertion.ts': from('madeUpAssertion'),
  '../site/src/passkey.ts': from('newId webcryptoSha256 webcryptoVerifyDer webcryptoVerifyRaw'),
  './made-up-answers.ts': from('madeUpAnswers', 'MadeUpAnswer MadeUpSession MadeUpAnswersOptions'),
};

const RECORDS: Sources = { '../adapters/records/project.ts': from('recordsAdapter') };
// For a project with an answers command of its own. It may change with any second-number version.
const ANSWERS: Sources = {
  '../mac/answers.ts': from(
    'answersFor blobAt commandFor fileAt FINALITY git GIT_GLOBALS gitEnv isFinal mainOf messageSets settingsHost writeOutcomes',
    'AnswersCase Facts Io ReceiptIn',
  ),
};
const ENTRY_FILES: [string, Sources][] = [['./adapter.ts', ADAPTER], ['./testing.ts', TESTING], ['./records.ts', RECORDS], ['./answers.ts', ANSWERS]];
const at = (file: string): URL => new URL(file, import.meta.url);
const load = async (file: string): Promise<Record<string, unknown>> => (await import(/* @vite-ignore */ at(file).href)) as Record<string, unknown>;
const read = (file: string): string => readFileSync(at(file), 'utf8');

const twice = (names: string[]): string[] => names.filter((n, i) => names.indexOf(n) !== i);
const differences = (found: string[], wanted: string[]) => ({
  missing: wanted.filter((n) => !found.includes(n)),
  tooMany: found.filter((n) => !wanted.includes(n)),
  listedTwice: [...twice(wanted), ...twice(found)],
});
const NONE = { missing: [], tooMany: [], listedTwice: [] };

// An entry file without its comments, and the one form a statement of it may take.
const code = (file: string): string => read(file).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '').trim();
// No entry renames a name.
const NAMED = String.raw`\w+`;
const LINE = String.raw`export (?:type )?\{\s*${NAMED}(?:\s*,\s*${NAMED})*\s*,?\s*\} from '[^'\n]+';`;

/** The names on the `export type { … }` lines of an entry file. */
const exportedTypes = (file: string): string[] =>
  [...code(file).matchAll(/export type \{([^}]*)\}/g)]
    .flatMap((m) => m[1].split(','))
    .map((part) => part.trim())
    .filter((name) => name !== '');

/** What an entry file takes from each file, the names sorted and each as often as it is written. */
function takenFrom(file: string): Sources {
  const taken: Sources = {};
  for (const [, type, names, path] of code(file).matchAll(/export (type )?\{([^}]*)\} from '([^']+)';/g)) {
    const source = (taken[path] ??= { values: [], types: [] });
    (type === undefined ? source.values : source.types).push(...names.split(',').map((n) => n.trim()).filter(Boolean));
  }
  return sorted(taken);
}
const sorted = (sources: Sources): Sources =>
  Object.fromEntries(Object.entries(sources).map(([path, s]) => [path, { values: [...s.values].sort(), types: [...s.types].sort() }]));

// The folders of what runs: the site, the Mac side, the guard and the machine. A test, and what is in a test folder, is not.
const RUNNING = ['site/src', 'site/public', 'mac', 'guard', 'machine'];
const HELPER_IMPORT = /(?:\bfrom|\bimport)\s*\(?\s*['"](?:[^'"\n]*\/(?:test-(?:p256|assertion)|package\/(?:testing|made-up-answers))(?:\.[a-z]+)?|wideawake\/testing)['"]/;
const running = (): string[] =>
  RUNNING.flatMap((dir) =>
    readdirSync(at(`../${dir}/`), { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => relative(fileURLToPath(at('../')), join(e.parentPath, e.name)))
      .filter((path) => !/\.test\.|(^|\/)test\//.test(path)),
  );

/** The names a JavaScript file declares as types, one `@typedef` to a line. */
function declaredTypes(file: string): string[] {
  const text = read(file);
  const names = [...text.matchAll(/^\/\*\* @typedef \{.*\} (\w+) \*\/$/gm)].map((m) => m[1]);
  // A type written in another form would pass unseen.
  expect(text.match(/@typedef|@callback/g)?.length ?? 0).toBe(names.length);
  return names;
}

describe('the surface, by name', () => {
  it.each([
    ['wideawake/adapter', './adapter.ts', valuesOf(ADAPTER)],
    ['wideawake/contract', '../format/contract.js', CONTRACT_VALUES],
    ['wideawake/proof', '../heavy/proof.mjs', PROOF_VALUES],
    ['wideawake/guard-client', '../guard/client.mjs', GUARD_VALUES],
    ['wideawake/testing', './testing.ts', valuesOf(TESTING)],
    ['wideawake/certificate', '../format/certificate.js', CERTIFICATE_VALUES],
    ['wideawake/records', './records.ts', valuesOf(RECORDS)],
    ['wideawake/answers', './answers.ts', valuesOf(ANSWERS)],
  ])('%s offers exactly these values', async (_entry, file, wanted) => {
    expect(differences(Object.keys(await load(file)), wanted)).toEqual(NONE);
  });

  it.each([
    ['wideawake/adapter', () => exportedTypes('./adapter.ts'), typesOf(ADAPTER)],
    ['wideawake/contract', () => declaredTypes('../format/contract.js'), CONTRACT_TYPES],
    ['wideawake/proof', () => declaredTypes('../heavy/proof.mjs'), PROOF_TYPES],
    ['wideawake/testing', () => exportedTypes('./testing.ts'), typesOf(TESTING)],
    ['wideawake/certificate', () => declaredTypes('../format/certificate.js'), CERTIFICATE_TYPES],
    ['wideawake/records', () => exportedTypes('./records.ts'), typesOf(RECORDS)],
    ['wideawake/answers', () => exportedTypes('./answers.ts'), typesOf(ANSWERS)],
  ])('%s offers exactly these types', (_entry, found, wanted) => {
    expect(differences(found(), wanted)).toEqual(NONE);
  });

  it('wideawake/guard-client offers no type', () => {
    expect(declaredTypes('../guard/client.mjs')).toEqual([]);
  });

  it.each(ENTRY_FILES)('%s holds only comments and named export lines', (file) => {
    const text = code(file);
    expect(text).toMatch(new RegExp(String.raw`^(?:${LINE}\s*)+$`));
    expect(text).not.toMatch(/\bdefault\b/);
  });

  it.each(ENTRY_FILES)('%s takes each name from the file it comes from', (file, sources) => {
    expect(takenFrom(file)).toEqual(sorted(sources));
  });

  it('nothing that runs imports the test helpers that are offered', () => {
    const files = running();
    expect(files).toEqual(expect.arrayContaining(['site/src/passkey.ts', 'mac/registry.ts', 'guard/client.mjs']));
    expect(files.filter((path) => HELPER_IMPORT.test(read(`../${path}`)))).toEqual([]);
  });

  // The type check holds this row: `npm run typecheck`.
  it('the example adapter fits the public type', async () => {
    const a: Adapter = await import('../examples/adapters/tea-stand/index.ts');
    expect(typeof a.build).toBe('function');
  });

  it('a type of the list is usable through the entry', async () => {
    const made: Adapter = {
      timeZone: 'UTC',
      build: (input: BuildInput): BuildOutput => ({
        display: {
          format: 2,
          project: { id: 'shop', name: 'Shop' },
          built: { commit: '0'.repeat(40), at: input.now.toISOString() },
          vocab: { group: 'area', groups: 'areas', coordinator: 'lead', answerPlace: 'the chat', looseGroup: 'other' },
          groups: [],
          items: [],
          decided: [],
          usage: null,
        },
        news: input.news,
      }),
    };
    const news = { snapshot: null, lines: [] };
    const out = made.build({ repo: '/made-up', now: new Date(0), news, allowance: null, projectsDir: '/made-up' });
    const { validateDisplay } = (await load('./adapter.ts')) as unknown as typeof import('./adapter.ts');
    expect(validateDisplay(out.display)).toMatchObject({ ok: true });
    expect(out.news).toBe(news);
  });
});
