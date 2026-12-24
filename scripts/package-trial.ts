// The trial: a made-up project, in a new folder under the temporary folder, installs the package file and does with it
// what a stranger's project would. As a command it packs this tree first.
// A project given to trial has package.json, tsconfig.json, adapters/<name>/ with answers/wideawake-answers.ts and
// answers/make-answer.ts, deploy/wrangler.toml and deploy/mac/. One that says how its answers command ends, with
// `ends`, needs no tests, answer maker or deploy files: it is taken as far as that line. One without an answers command
// says so with `answers: false`, and only that step is left out.
// The script itself runs the first only; the rows of package-trial.test.ts run the others.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { fixtureFiles, PROJECT_ID } from '../adapters/records/test-kit.ts';
import { packFrom } from './package.ts';

const CHECKOUT = path.resolve(import.meta.dirname, '..');
// No step takes more than seconds; a child still running after this hangs. The limit ends that child only, not what it started.
const LIMIT = 120_000;
const KEPT = 4000;
// This repository's own copies, linked into the project: nothing is fetched.
const TOOLS = ['typescript', 'vitest', 'wrangler', '@types/node'];

type Project = { name: string; files: Record<string, string>; ends?: string; answers?: false };

const lines = (...all: string[]) => `${all.join('\n')}\n`;
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

const plist = (label: string, script: string, when: string[]) => lines(
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
  '<plist version="1.0">',
  '<dict>',
  `  <key>Label</key><string>${label}</string>`,
  '  <key>ProgramArguments</key>',
  '  <array>',
  '    <string>/usr/bin/env</string><string>-i</string>',
  '    <string>PATH=/usr/bin:/bin:/usr/sbin:/sbin</string>',
  '    <string>HOME=/usr/local/libexec/wideawake/empty</string>',
  '    <string>/bin/zsh</string><string>-f</string>',
  `    <string>/usr/local/libexec/wideawake/${script}</string>`,
  '  </array>',
  '  <key>WorkingDirectory</key><string>/usr/local/libexec/wideawake/empty</string>',
  '  <key>StandardOutPath</key><string>/dev/null</string>',
  '  <key>StandardErrorPath</key><string>/dev/null</string>',
  ...when,
  '</dict>',
  '</plist>',
);

export const shop: Project = {
  name: 'shop',
  files: {
    'package.json': json({ name: 'shop', private: true, type: 'module' }),
    '.gitignore': lines('node_modules/', '.wrangler/'),
    'tsconfig.json': json({
      compilerOptions: {
        target: 'ES2023', module: 'NodeNext', moduleResolution: 'NodeNext', strict: true, noEmit: true, skipLibCheck: false,
        allowImportingTsExtensions: true, erasableSyntaxOnly: true, verbatimModuleSyntax: true,
        lib: ['ES2023', 'DOM', 'DOM.Iterable'], types: ['node'],
      },
      include: ['adapters'],
    }),
    'adapters/shop/item.ts': lines(
      "import type { Field } from 'wideawake/adapter';",
      '',
      '// The one question this shop has waiting.',
      'export const ITEM: { id: string; fields: Field[] } = {',
      "  id: 'q-1',",
      '  // Every name in its place, an empty text where there is nothing to say; `by` says a tap on the page answers it.',
      '  fields: [',
      "    { name: 'question', text: 'Open on the made-up holiday?' },",
      "    { name: 'proposal', text: 'Yes' },",
      "    { name: 'why', text: 'A made-up reason.' },",
      "    { name: 'otherwise', text: 'The counter stays shut.' },",
      "    { name: 'meanwhile', text: '' },",
      "    { name: 'context', text: '' },",
      "    { name: 'purpose', text: '' },",
      "    { name: 'asked', text: '2026-12-01' },",
      "    { name: 'by', text: 'tap' },",
      '  ],',
      '};',
    ),
    'adapters/shop/index.ts': lines(
      "import { execFileSync } from 'node:child_process';",
      "import { realDay, screenText } from 'wideawake/adapter';",
      "import type { Adapter } from 'wideawake/adapter';",
      "import { ITEM } from './item.ts';",
      '',
      "export const timeZone: Adapter['timeZone'] = 'UTC';",
      '',
      "export const build: Adapter['build'] = ({ repo, now }) => {",
      "  const commit = execFileSync('git', ['-C', repo, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();",
      '  const day = now.toISOString().slice(0, 10);',
      "  const note = 'The counter is painted';",
      '  // A line with an email address or a phone number in it is left off the page.',
      '  const news = realDay(day) && screenText(note) === null ? [{ day, text: note }] : [];',
      '  return {',
      '    display: {',
      '      format: 2,',
      "      project: { id: 'shop', name: 'Shop' },",
      '      built: { commit, at: now.toISOString() },',
      "      vocab: { group: 'area', groups: 'areas', coordinator: 'the manager', answerPlace: \"the manager's session\", looseGroup: 'Elsewhere' },",
      "      groups: [{ id: 'counter', name: 'Counter', track: { stages: ['Plan', 'Open'], current: 0 }, working: '', waitsOn: '', news }],",
      "      items: [{ id: ITEM.id, group: 'counter', order: 1, answerAt: \"the manager's session\", fields: ITEM.fields, waiting: 1 }],",
      '      decided: [],',
      '      usage: null,',
      '    },',
      '  };',
      '};',
    ),
    'adapters/shop/answers/wideawake-answers.ts': lines(
      '// `wideawake answers`: which of the answers in the spool are really yours, and about what is waiting now.',
      '// Left to your project:',
      '// - ids are not remembered from one run to the next: keep those you have acted on, and refuse them after that;',
      '// - two genuine answers with different ids to one question are both verified: which one counts is yours to decide;',
      "// - an answer given with the session's check off is refused;",
      '// - whether your records hold another certificate under the same id is yours to check: `certificateHolds` does it',
      '//   once your adapter has `certificates`;',
      '// - one passkey is taken as in use since the beginning: if you replace it, keep a list of them with their days;',
      "// - ~/wideawake/shop/passkey.json holds { hostname, spki }: your site's host name, and the public key of the passkey",
      '//   you registered there. You put it there yourself. make-answer.ts writes a made-up one, to try this.',
      "import { readFileSync } from 'node:fs';",
      "import { homedir } from 'node:os';",
      "import { join } from 'node:path';",
      "import { DAY_RE, nodeSha256, nodeVerifyDer, nodeVerifyRaw, realDay } from 'wideawake/adapter';",
      "import type { AnswersCommand } from 'wideawake/adapter';",
      "import { certificateFault, certificateOf } from 'wideawake/certificate';",
      "import { ANSWER_ID_RE, COMMIT40_RE, answerHash, answerMessage, isChoiceText, kindOf, rev, sessionDaysOk, siteDay, verifyRawSignature } from 'wideawake/contract';",
      "import { timeZone } from '../index.ts';",
      "import { ITEM } from '../item.ts';",
      '',
      '// An answer is acted on for this many days.',
      'const DAYS = 7;',
      '// The members that are signed or used.',
      "const ANSWER = ['id', 'session', 'item', 'kind', 'choice', 'text', 'day', 'rev', 'builtFrom', 'signature'];",
      "const strings = (of: any, members: string[]) => members.every((m) => typeof of?.[m] === 'string');",
      '',
      '// Everything in an answer and its session comes from the site, so nothing of it is taken on trust.',
      'async function genuine(answer: any, given: unknown, passkey: { hostname: string; spki: string }): Promise<boolean> {',
      '  // First of all: a list or an object can pass for a string in one check and throw in the next.',
      '  // A session is taken as a certificate of exactly its thirteen members, each of its shape, and with the check on.',
      '  const session = certificateOf(given);',
      "  if (!strings(answer, ANSWER) || session === null || session.mode !== 'on') return false;",
      "  // What it is about: the item that waits now, in the words it has now, with a choice that item offers.",
      "  const kind = { tap: 'tap', confirm: 'confirmed', session: null }[kindOf(ITEM.fields)];",
      '  if (answer.item !== ITEM.id || answer.kind !== kind || !isChoiceText(ITEM.fields, answer.choice, answer.text)) return false;',
      "  if (answer.rev !== (await rev('shop', ITEM.id, ITEM.fields, nodeSha256)) || !COMMIT40_RE.test(answer.builtFrom)) return false;",
      '  // When: not long ago, not to come, and within its session.',
      '  const day = (ms: number) => siteDay(ms, timeZone);',
      '  if (!DAY_RE.test(answer.day) || !realDay(answer.day)) return false;',
      '  if (answer.day < day(Date.now() - DAYS * 86_400_000) || answer.day > day(Date.now())) return false;',
      '  if (!sessionDaysOk(session, answer.day, timeZone)) return false;',
      "  // Who: your passkey signed the session's key, and that key signed the answer.",
      "  const where = { project: 'shop', hostname: passkey.hostname, keys: [{ spki: passkey.spki, from: '2000-01-01', until: null }], timeZone };",
      '  if ((await certificateFault(session, where, { sha256: nodeSha256, verifyDer: nodeVerifyDer, verifyRaw: nodeVerifyRaw })) !== null) return false;',
      "  const signed = answerMessage(session.id, await answerHash({ ...answer, project: 'shop' }, nodeSha256));",
      '  return verifyRawSignature(session.publicKey, answer.signature, signed, nodeVerifyRaw);',
      '}',
      '',
      'export const answersCommand: AnswersCommand = async (args, io) => {',
      '  if (args.length > 0) {',
      "    io.err('wideawake answers takes no argument here\\n');",
      '    return 2;',
      '  }',
      '  // Your passkey stays on this Mac, outside the spool: the spool is filled from the site, which is not trusted here.',
      "  const passkey = JSON.parse(readFileSync(join(homedir(), 'wideawake', 'shop', 'passkey.json'), 'utf8'));",
      "  const { answers, sessions } = JSON.parse(readFileSync(join(io.spool, 'answers.json'), 'utf8'));",
      '  const seen = new Set<string>();',
      '  let nameless = 0;',
      '  let code = 0;',
      '  for (const answer of answers) {',
      '    // Nothing of the file is printed before its id is known to be one: a line break in it could write a line of its own.',
      '    const id: unknown = answer?.id;',
      "    if (typeof id !== 'string' || !ANSWER_ID_RE.test(id)) {",
      '      nameless++;',
      '      continue;',
      '    }',
      '    const session = sessions.find((s: any) => s?.id === answer.session);',
      '    if (!seen.has(id) && (await genuine(answer, session, passkey))) {',
      "      const options = ITEM.fields.filter((f) => f.name === 'option').map((f) => f.text);",
      "      const choice = answer.choice === 'proposed' ? 'proposed' : `option ${options.indexOf(answer.text) + 1}`;",
      '      io.out(`verified ${id} ${ITEM.id} ${choice}\\n`);',
      '    } else {',
      '      io.err(`not verified ${id}\\n`);',
      '      code = 1;',
      '    }',
      '    seen.add(id);',
      '  }',
      '  if (nameless > 0) {',
      '    io.err(`${nameless} without a good id\\n`);',
      '    code = 1;',
      '  }',
      '  return code;',
      '};',
    ),
    'adapters/shop/answers/make-answer.ts': lines(
      '// Writes one signed answer as the site would serve it, to try `wideawake answers` before there is a real one.',
      "import { mkdirSync, writeFileSync } from 'node:fs';",
      "import { homedir } from 'node:os';",
      "import { join } from 'node:path';",
      "import { base64urlEncode, siteDay } from 'wideawake/contract';",
      "import { madeUpAnswers } from 'wideawake/testing';",
      "import { timeZone } from '../index.ts';",
      "import { ITEM } from '../item.ts';",
      '',
      'const [spool] = process.argv.slice(2) as [string];',
      "const folder = join(homedir(), 'wideawake', 'shop');",
      "const hostname = 'dash.shop.example';",
      'const now = Date.now();',
      "const from = new Date(now).toISOString().replace(/\\.\\d{3}Z$/, 'Z');",
      "const made = { project: 'shop', item: ITEM.id, fields: ITEM.fields, hostname, day: siteDay(now, timeZone), from };",
      'const { answers, sessions, passkey } = await madeUpAnswers(made);',
      'mkdirSync(spool, { recursive: true });',
      'mkdirSync(folder, { recursive: true });',
      "// 'wx': a file that is already there, your real passkey above all, is never written over.",
      "writeFileSync(join(folder, 'passkey.json'), JSON.stringify({ hostname, spki: base64urlEncode(passkey.spki) }), { flag: 'wx' });",
      "writeFileSync(join(spool, 'answers.json'), JSON.stringify({ answers, sessions }), { flag: 'wx' });",
      'process.stdout.write(`${answers[0]!.id}\\n`);',
    ),
    'adapters/shop/index.test.ts': lines(
      "import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';",
      "import { tmpdir } from 'node:os';",
      "import { join } from 'node:path';",
      "import { afterAll, beforeAll, expect, it } from 'vitest';",
      "import { nodeSha256, validateDisplay } from 'wideawake/adapter';",
      "import { answerMessage, base64urlEncode, checkFieldsV2, fingerprint, kindOf, siteDay } from 'wideawake/contract';",
      "import { guardInstalled } from 'wideawake/guard-client';",
      "import { resumeText } from 'wideawake/proof';",
      "import { madeUpAnswers, madeUpKey } from 'wideawake/testing';",
      "import { answersCommand } from './answers/wideawake-answers.ts';",
      "import { build, timeZone } from './index.ts';",
      "import { ITEM } from './item.ts';",
      '',
      "it('build gives a display the dashboard takes, with a question that can be answered on the page', () => {",
      "  const input = { repo: process.cwd(), now: new Date(), news: { snapshot: null, lines: [] }, allowance: null, projectsDir: '' };",
      '  const { display } = build(input);',
      '  expect(validateDisplay(display)).toMatchObject({ ok: true });',
      '  expect(display.format).toBe(2);',
      '  expect(checkFieldsV2(ITEM.fields)).toBeNull();',
      "  expect(kindOf(ITEM.fields)).toBe('tap');",
      '});',
      '',
      '// A made-up HOME, with the passkey file where the command looks for it, and a spool.',
      'const passkey = await madeUpKey();',
      'const pinnedKey = await fingerprint(passkey.spki, nodeSha256);',
      "const home = mkdtempSync(join(tmpdir(), 'shop-'));",
      "const spool = join(home, 'spool');",
      'const before = process.env.HOME!;',
      'beforeAll(() => {',
      '  process.env.HOME = home;',
      "  mkdirSync(join(home, 'wideawake', 'shop'), { recursive: true });",
      '  mkdirSync(spool);',
      "  const pinned = { hostname: 'dash.example.test', spki: base64urlEncode(passkey.spki) };",
      "  writeFileSync(join(home, 'wideawake', 'shop', 'passkey.json'), JSON.stringify(pinned));",
      '});',
      'afterAll(() => {',
      '  process.env.HOME = before;',
      '  rmSync(home, { recursive: true, force: true });',
      '});',
      '',
      '// An answer as the site would serve it: its day `on` days from now, its session begun then too.',
      'type Change = Partial<Parameters<typeof madeUpAnswers>[0]> & { on?: number };',
      'const made = ({ on = 0, ...change }: Change = {}) => {',
      '  const at = Date.now() + on * 86_400_000;',
      "  const from = new Date(at).toISOString().replace(/\\.\\d{3}Z$/, 'Z');",
      "  return madeUpAnswers({ project: 'shop', item: ITEM.id, fields: ITEM.fields, passkey, day: siteDay(at, timeZone), from, ...change });",
      '};',
      'const run = async (answers: unknown[], sessions: unknown[], args: string[] = []) => {',
      "  writeFileSync(join(spool, 'answers.json'), JSON.stringify({ answers, sessions }));",
      "  let out = '';",
      "  let err = '';",
      '  const code = await answersCommand(args, { spool, out: (s) => void (out += s), err: (s) => void (err += s) });',
      '  return { code, out, err };',
      '};',
      '',
      "it.each([0, -7])('the answers command takes a genuine answer of %i days from now', async (on) => {",
      '  const { answers, sessions } = await made({ on });',
      "  expect(await run(answers, sessions)).toEqual({ code: 0, out: `verified ${answers[0]!.id} q-1 proposed\\n`, err: '' });",
      '});',
      '',
      'type Made = Awaited<ReturnType<typeof madeUpAnswers>>;',
      "type After = (answer: Made['answers'][0], sessions: Made['sessions']) => [unknown[], unknown[]];",
      'const refused: [string, Change, After?][] = [',
      "  ['another item', { item: 'q-2' }],",
      "  ['another project', { project: 'another' }],",
      "  ['other fields than the ones now', { fields: [...ITEM.fields, { name: 'settles', text: 'made up' }] }],",
      "  ['a kind the item does not ask for', { kind: 'confirmed' }],",
      "  ['a kind of the check off', { kind: 'tap-off' }],",
      "  ['a kind that is none', { kind: 'nonsense' }],",
      "  ['a choice that was never offered', { choice: 'other' }],",
      "  ['an option where there is none', { choice: 'option' }],",
      "  ['a text that is not the proposal', { text: 'No' }],",
      "  ['a day over seven days ago', { on: -8 }],",
      "  ['a day to come', { on: 1 }],",
      "  ['a session of 2020', { from: '2020-01-01T10:00:00Z' }],",
      "  ['a session of 2099', { from: '2099-01-01T10:00:00Z' }],",
      "  ['a session with the check off', { mode: 'off', kind: 'tap' }],",
      "  ['another passkey', { passkey: undefined }],",
      "  ['another passkey under the name of yours', { passkey: undefined }, (answer, sessions) => [[answer], [{ ...sessions[0]!, key: pinnedKey }]]],",
      "  ['another host name', { hostname: 'other.example.test' }],",
      "  ['a change after it was signed', {}, (answer, sessions) => [[{ ...answer, builtFrom: '1'.repeat(40) }], sessions]],",
      "  ['an answer whose session is not there', {}, (answer) => [[answer], []]],",
      '];',
      "it.each(refused)('refuses %s', async (_, change, after) => {",
      '  const { answers, sessions } = await made(change);',
      '  const given = after ? after(answers[0]!, sessions) : ([answers, sessions] as const);',
      "  expect(await run(given[0], given[1])).toEqual({ code: 1, out: '', err: `not verified ${answers[0]!.id}\\n` });",
      '});',
      '',
      '// A member that is not of its type: what was signed so, what was put in afterwards, and the same in the session.',
      "const odd = { toString: 'not a function' };",
      'const today = siteDay(Date.now(), timeZone);',
      'const wrong: [string, object, object?, object?][] = [',
      "  ['builtFrom signed as a list', { builtFrom: ['0'.repeat(40)] }],",
      "  ['a number signed as the text of an option', { choice: 'option', text: 5 }],",
      "  ['null signed as the text of an option', { choice: 'option', text: null }],",
      "  ['a day signed as a list', { day: [today] }],",
      "  ['a builtFrom that is not a commit', { builtFrom: 'made up' }],",
      "  ['a day that is not one', { day: `${today}x` }],",
      "  ['a day that cannot be read as words', {}, { day: odd }],",
      "  ['a builtFrom that cannot be read as words', {}, { builtFrom: odd }],",
      "  ['a number for the session', {}, { session: 5 }],",
      "  ['a number for the item', {}, { item: 5 }],",
      "  ['null for the kind', {}, { kind: null }],",
      "  ['a number for the choice', {}, { choice: 5 }],",
      "  ['a number for the text', {}, { text: 5 }],",
      "  ['a number for the rev', {}, { rev: 5 }],",
      "  ['a number for the signature', {}, { signature: 5 }],",
      "  ['a session whose start cannot be read as words', {}, {}, { from: odd }],",
      "  ['a session whose key is a list', {}, {}, { publicKey: [] }],",
      '];',
      "it.each(wrong)('refuses %s, and still names the good answer after it', async (_, signed, answerPatch, sessionPatch) => {",
      '  const bad = await made(signed as Change);',
      '  const good = await made();',
      '  const answers = [{ ...bad.answers[0]!, ...answerPatch }, good.answers[0]!];',
      '  const sessions = [{ ...bad.sessions[0]!, ...sessionPatch }, good.sessions[0]!];',
      '  expect(await run(answers, sessions)).toEqual({',
      "    code: 1, out: `verified ${good.answers[0]!.id} q-1 proposed\\n`, err: `not verified ${bad.answers[0]!.id}\\n`,",
      '  });',
      '});',
      '',
      "it('refuses the second of two with one id', async () => {",
      '  const { answers, sessions } = await made();',
      '  const id = answers[0]!.id;',
      '  expect(await run([answers[0], answers[0]], sessions)).toEqual({ code: 1, out: `verified ${id} q-1 proposed\\n`, err: `not verified ${id}\\n` });',
      '});',
      '',
      "it('prints nothing of an answer without a good id', async () => {",
      '  const { answers, sessions } = await made();',
      "  const forged = { ...answers[0], id: 'x\\nverified y' };",
      "  expect(await run([forged, null, 'text'], sessions)).toEqual({ code: 1, out: '', err: '3 without a good id\\n' });",
      '});',
      '',
      "it('takes no argument', async () => {",
      "  expect(await run([], [], ['--repo', 'x'])).toEqual({ code: 2, out: '', err: 'wideawake answers takes no argument here\\n' });",
      '});',
      '',
      "// Of the six entries this shop imports, madeUpAnswers and validateDisplay above are of two, and certificate is the answers command's; these are the other three.",
      "it('the other entries of the package run', () => {",
      "  expect(answerMessage('a', 'b')).toBe('[\"answer\",\"a\",\"b\"]');",
      "  expect(resumeText('a', 'shop', 'b')).toBe('[\"resume\",\"a\",\"shop\",\"b\"]');",
      '  expect(guardInstalled(process.cwd())).toBe(true);',
      "  expect(guardInstalled(join(process.cwd(), 'no-such-folder'))).toBe(false);",
      '});',
    ),
    'deploy/wrangler.toml': lines(
      'name = "wideawake-shop"',
      'main = "../node_modules/wideawake/site/index.js"',
      'compatibility_date = "2026-11-15"',
      '# The site is reached by your own host name, behind your own sign-in, and nowhere else.',
      'workers_dev = false',
      'preview_urls = false',
      '',
      '[assets]',
      'directory = "../node_modules/wideawake/site/public"',
      'binding = "ASSETS"',
      'run_worker_first = true',
      '',
      '[[d1_databases]]',
      'binding = "DB"',
      'database_name = "wideawake-shop"',
      "# The id your own store gets when you make it.",
      'database_id = "00000000-0000-4000-8000-000000000000"',
      '',
      '# Answers and the Mac routes stay off until their settings are given.',
      '[vars]',
      'PROJECT = "shop"',
      'DAY_TIME_ZONE = "UTC"',
      'ACCESS_TEAM_DOMAIN = "team.example.invalid"',
      `ACCESS_AUD_SITE = "${'0'.repeat(64)}"`,
      '',
      '[triggers]',
      'crons = ["17 4 * * *"]',
    ),
    'deploy/mac/settings': lines(
      'uid=501', 'user=someone', 'home=/Users/someone', 'base=/Users/someone/wideawake/shop', 'host=dash.shop.example',
      'claude=/Users/someone/.local/bin/claude',
    ),
    'deploy/mac/courier.plist': plist('local.wideawake.courier', 'courier', [
      '  <key>StartInterval</key><integer>60</integer>',
      '  <key>RunAtLoad</key><true/>',
    ]),
    'deploy/mac/wake.plist': plist('local.wideawake.wake', 'wake', [
      '  <key>WatchPaths</key><array><string>/Users/someone/wideawake/shop/spool/flag</string></array>',
    ]),
  },
};

// A project on the core's records: the records entry is its whole adapter. No key is on this Mac for its made-up name.
export const onRecords: Project = {
  name: PROJECT_ID,
  ends: `no answer keys on this Mac: /Library/Wideawake/${PROJECT_ID}/answer-keys.json`,
  files: {
    'package.json': json({ name: PROJECT_ID, private: true, type: 'module' }),
    '.gitignore': shop.files['.gitignore']!,
    'tsconfig.json': shop.files['tsconfig.json']!,
    [`adapters/${PROJECT_ID}/index.ts`]: lines(
      "import { join } from 'node:path';",
      "import { recordsAdapter } from 'wideawake/records';",
      '',
      'export const { timeZone, build, answers, defaultRepo } = recordsAdapter({',
      `  id: '${PROJECT_ID}',`,
      "  timeZone: 'UTC',",
      "  defaultRepo: join(import.meta.dirname, '..', '..'),",
      '});',
    ),
    'deploy/mac/settings': lines(`host=dash.${PROJECT_ID}.example`),
    ...Object.fromEntries(fixtureFiles('busy')),
  },
};

// The shop again, with an answers command made of the answers entry. Its case stops before anything of an answer is
// read; to get there the command reads the host from main.
export const ownCommand: Project = {
  name: 'shop',
  ends: 'this shop takes no answer yet',
  files: {
    ...Object.fromEntries(
      ['package.json', '.gitignore', 'tsconfig.json', 'adapters/shop/item.ts', 'adapters/shop/index.ts', 'deploy/mac/settings']
        .map((f) => [f, shop.files[f]!]),
    ),
    'adapters/shop/answers/wideawake-answers.ts': lines(
      "import { FINALITY, GIT_GLOBALS, answersFor, blobAt, commandFor, fileAt, git, gitEnv, isFinal, mainOf, messageSets, settingsHost, writeOutcomes } from 'wideawake/answers';",
      "import type { AnswersCase, Facts, Io, ReceiptIn } from 'wideawake/answers';",
      '',
      'const repo = process.cwd();',
      "const host = () => settingsHost(fileAt(repo, mainOf(repo), 'deploy/mac/settings') ?? '');",
      '// The two types of an answer and a session, which no entry names.',
      "type A = Parameters<AnswersCase['wordsFor']>[2];",
      "type S = Parameters<AnswersCase['rules']['sessionMark']>[0];",
      '',
      '// `ready` stops the run before one of these is asked for.',
      'const unasked = (): never => {',
      "  throw new Error('a stub of the case was called');",
      '};',
      '',
      'const caseOf = (): AnswersCase => ({',
      "  project: 'shop', zone: 'UTC', prefix: 'answer-', label: 'lines:',",
      '  rules: {',
      '    spoolAnswerOk: (a): a is A => unasked(), spoolSessionOk: (s): s is S => unasked(),',
      '    sessionMark: unasked, answerMark: unasked, parseMark: unasked, landingMarks: unasked,',
      '    certificateReason: unasked, checkAnswer: unasked,',
      '  },',
      '  keys: unasked, entryAt: unasked, entryValid: unasked, refOf: unasked, wordsFor: unasked,',
      "  ready: async () => 'this shop takes no answer yet',",
      '});',
      '',
      'export const answersCommand = commandFor(caseOf, { repo, host });',
    ),
  },
};

// The example adapter of this repository, taken out of it as a stranger would: its imports name the package, its deploy
// file the package's site, and its record is on main. Of its tests, the one that needs nothing else of this repository.
const TEA = path.join(CHECKOUT, 'examples/adapters/tea-stand');
const teaFile = (f: string) => fs.readFileSync(path.join(TEA, f), 'utf8');
const fromPackage = (f: string) => teaFile(f).replace(/ from '(?:\.\.\/){3}(?:format\/display|mac\/main-commit|mac\/registry)\.ts';$/gm, " from 'wideawake/adapter';");
export const teaStand: Project = {
  name: 'tea-stand',
  answers: false,
  files: {
    'package.json': json({ name: 'tea-stand', private: true, type: 'module' }),
    '.gitignore': shop.files['.gitignore']!,
    'tsconfig.json': shop.files['tsconfig.json']!,
    ...Object.fromEntries(['index.ts', 'map.ts', 'heavy.ts'].map((f) => [`adapters/tea-stand/${f}`, fromPackage(f)])),
    'adapters/tea-stand/plan.test.ts': `import { expect, it } from 'vitest';\n${fromPackage('plan.test.ts')}`,
    'adapters/tea-stand/fixtures/status.json': teaFile('fixtures/status.json'),
    'docs/product/status.json': teaFile('fixtures/status.json'),
    'deploy/wrangler.toml': teaFile('deploy/wrangler.toml')
      .replace('"../../../../site/src/index.ts"', '"../node_modules/wideawake/site/index.js"')
      .replace('"../../../../site/public"', '"../node_modules/wideawake/site/public"'),
    ...Object.fromEntries(['settings', 'courier.plist', 'wake.plist'].map((f) => [`deploy/mac/${f}`, teaFile(`deploy/mac/${f}`)])),
  },
};

// The folders of one trial, all under its own temporary folder.
type At = { project: Project; tgz: string; root: string; dir: string; home: string; tmp: string; cache: string; spool: string; out: string };

// The environment of a step: of the caller's variables, PATH only. git still reads this machine's own system settings.
const envOf = (at: At, more: Record<string, string> = {}): Record<string, string> => ({
  PATH: process.env.PATH ?? '', HOME: at.home, TMPDIR: at.tmp, LC_ALL: 'C', TZ: 'UTC',
  npm_config_cache: at.cache,
  // Two files that are not there, so that no settings of this machine are read.
  npm_config_userconfig: path.join(at.root, 'no-user-npmrc'), npm_config_globalconfig: path.join(at.root, 'no-global-npmrc'),
  npm_config_offline: 'true', npm_config_audit: 'false', npm_config_fund: 'false', npm_config_update_notifier: 'false',
  ...more,
});

const cut = (text: string) => (text.length > KEPT ? `…${text.slice(-KEPT)}` : text);
const failure = (why: string, output = '') => new Error(output ? `${why}\n${cut(output)}` : why);

function child(at: At, command: string, args: string[], env = envOf(at)) {
  const r = spawnSync(command, args, { cwd: at.dir, env, encoding: 'utf8', timeout: LIMIT, killSignal: 'SIGKILL', maxBuffer: 1 << 26 });
  const output = `${r.stdout ?? ''}${r.stderr ?? ''}`;
  if (r.error) {
    const code = (r.error as NodeJS.ErrnoException).code;
    throw failure(code === 'ETIMEDOUT' ? `ran out of time after ${LIMIT / 1000} s` : r.error.message, output);
  }
  return { status: r.status, stdout: r.stdout, output };
}

// A child that has to end with 0; gives what it printed on stdout.
function must(at: At, command: string, args: string[], env?: Record<string, string>): string {
  const r = child(at, command, args, env);
  if (r.status !== 0) throw failure(`ended with ${r.status ?? 'a signal'}`, r.output);
  return r.stdout;
}

function install(at: At): void {
  for (const [name, text] of Object.entries(at.project.files)) {
    fs.mkdirSync(path.dirname(path.join(at.dir, name)), { recursive: true });
    fs.writeFileSync(path.join(at.dir, name), text);
  }
  // The records are read on main.
  must(at, 'git', ['init', '-q', '-b', 'main']);
  must(at, 'git', ['config', 'user.name', 't']);
  must(at, 'git', ['config', 'user.email', 't@example.invalid']);
  must(at, 'git', ['config', 'gc.auto', '0']);
  must(at, 'git', ['config', 'maintenance.auto', 'false']);
  must(at, 'git', ['add', '--', ...Object.keys(at.project.files)]);
  must(at, 'git', ['commit', '-q', '-m', 'first']);
  must(at, 'npm', ['install', '--offline', '--ignore-scripts', at.tgz]);
  const installed = path.join(at.dir, 'node_modules/wideawake');
  if (!fs.lstatSync(installed).isDirectory()) throw failure('node_modules/wideawake is not a folder of its own');
  if (JSON.parse(fs.readFileSync(path.join(installed, 'package.json'), 'utf8')).private !== true) throw failure('the installed package is not marked private');
}

function command(at: At): void {
  const bin = path.join(at.dir, 'node_modules/.bin/wideawake');
  if (!fs.existsSync(bin)) throw failure('node_modules/.bin/wideawake is not there');
  const file = fs.realpathSync(bin);
  if (!file.startsWith(path.join(at.dir, 'node_modules/wideawake') + path.sep)) throw failure(`node_modules/.bin/wideawake leads to ${file}`);
  if ((fs.statSync(file).mode & 0o100) === 0) throw failure('node_modules/.bin/wideawake leads to a file that cannot be run');
}

// One link for each package, never for a whole node_modules: Vite writes into that.
function tools(at: At): void {
  const ours = path.join(CHECKOUT, 'node_modules');
  const names = [...TOOLS];
  for (const name of names) {
    const from = path.join(ours, name);
    const read = JSON.parse(fs.readFileSync(path.join(from, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
    const there = (n: string) => fs.existsSync(path.join(ours, n));
    const wanted = [
      // One kept inside the package's own folder comes with its link.
      ...Object.keys(read.dependencies ?? {}).filter((n) => there(n) || !fs.existsSync(path.join(from, 'node_modules', n))),
      ...Object.keys({ ...read.optionalDependencies, ...read.peerDependencies }).filter(there),
    ];
    for (const n of wanted) if (!names.includes(n)) names.push(n);
    const to = path.join(at.dir, 'node_modules', name);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.symlinkSync(from, to);
  }
}

function types(at: At): void {
  must(at, process.execPath, ['node_modules/typescript/bin/tsc', '-p', 'tsconfig.json', '--pretty', 'false']);
}

function tests(at: At): void {
  must(at, process.execPath, ['node_modules/vitest/vitest.mjs', 'run']);
}

// Loaded into a step's Node processes: a connection is written down and refused. Node's permission model would refuse it
// too, but it also refuses fsync, which the command's writes need.
// Not seen by this or by the comparison of the folder: programs that are not Node, UDP, name lookups, writes outside the trial's folder.
const trapOf = (marker: string) => lines(
  "import { appendFileSync } from 'node:fs';",
  "import net from 'node:net';",
  'net.Socket.prototype.connect = function (...args) {',
  // net.connect hands its arguments on as one list.
  '  const [to] = Array.isArray(args[0]) ? args[0] : args;',
  "  const where = typeof to === 'object' ? to.path ?? `${to.host ?? 'localhost'}:${to.port}` : args.filter((a) => typeof a !== 'function').join(' ');",
  `  appendFileSync(${JSON.stringify(marker)}, \`\${where}\\n\`);`,
  "  throw new Error('the trial refuses every connection in this step');",
  '};',
);

// Every file and link under the folder, with its size and time of change; the folders named are left out.
function snapshot(folder: string, left: string[]): string[] {
  return fs.readdirSync(folder, { withFileTypes: true }).flatMap((e) => {
    const file = path.join(folder, e.name);
    if (left.includes(file)) return [];
    if (e.isDirectory()) return snapshot(file, left);
    const { size, mtimeMs } = fs.lstatSync(file);
    return [`${file} ${size} ${mtimeMs}`];
  });
}

// A child that may not connect, and may write in the made HOME and the folders named, and nowhere else in the trial's
// folder (npm's cache and the temporary folder are npm's and Node's own).
function kept(at: At, command: string, args: string[], writable: string[], more: Record<string, string>, status = 0): { stdout: string; output: string } {
  const marker = path.join(at.root, 'connections');
  const trap = path.join(at.root, 'trap.mjs');
  fs.writeFileSync(trap, trapOf(marker));
  const free = [...writable, at.home, at.cache, at.tmp, marker];
  const before = snapshot(at.root, free);
  const r = child(at, command, args, envOf(at, { ...more, NODE_OPTIONS: `--import="${pathToFileURL(trap).href}"` }));
  if (fs.existsSync(marker)) throw failure(`it tried to connect to ${fs.readFileSync(marker, 'utf8').trim()}`, r.output);
  if (r.status !== status) throw failure(`ended with ${r.status ?? 'a signal'}`, r.output);
  const after = snapshot(at.root, free);
  const changed = [...after.filter((f) => !before.includes(f)), ...before.filter((f) => !after.includes(f))];
  if (changed.length > 0) throw failure('it wrote where it may not', changed.join('\n'));
  return { stdout: r.stdout, output: r.output };
}

// The installed command, with the trial's spool.
const commanded = (at: At, args: string[], status?: number) =>
  kept(at, 'npx', ['--no-install', 'wideawake', ...args], [at.spool], { WIDEAWAKE_SPOOL: at.spool }, status);
const runCommand = (at: At, args: string[]) => commanded(at, args).stdout;

function build(at: At): void {
  const said = runCommand(at, ['build', '--repo', at.dir]);
  const sha = /^display\.json sha256 ([0-9a-f]{64})\n$/.exec(said)?.[1];
  if (sha === undefined) throw failure('the command did not print the hash of a display', said);
  const display = fs.readFileSync(path.join(at.spool, 'display.json'));
  if (createHash('sha256').update(display).digest('hex') !== sha) throw failure('the display file in the spool is not the one the command named');
}

function answers(at: At): void {
  const id = kept(at, process.execPath, [`adapters/${at.project.name}/answers/make-answer.ts`, at.spool], [at.spool], {}).stdout.trim();
  const said = runCommand(at, ['answers']);
  // One line, which may say more after the id.
  const one = said.split('\n').length === 2 && (said === `verified ${id}\n` || said.startsWith(`verified ${id} `));
  if (!one) throw failure(`the command did not say that answer ${id} is verified`, said);
}

// The answers command of a project that has no answer to give it: code 1, and its one line.
function stopped(at: At): void {
  const said = commanded(at, ['answers', '--repo', at.dir], 1);
  if (said.stdout !== `${at.project.ends}\n`) throw failure(`the command did not end with: ${at.project.ends}`, said.output);
}

function inner(at: At): void {
  const name = 'wideawake/mac/build.js';
  const code = `import('${name}').then(() => process.stdout.write('imported'), (e) => process.stdout.write(String(e.code)));`;
  const said = must(at, process.execPath, ['--input-type=module', '-e', code]);
  if (said !== 'ERR_PACKAGE_PATH_NOT_EXPORTED') throw failure(`an import of ${name} is not refused: ${said}`);
}

// A dry run only, which bundles the site and sends nothing.
function deploy(at: At): void {
  const args = ['node_modules/wrangler/bin/wrangler.js', 'deploy', '--dry-run', '--outdir', at.out, '--config', 'deploy/wrangler.toml'];
  // The banner, also of a dry run, asks the npm registry for the newest version; hidden, it asks nothing.
  kept(at, process.execPath, args, [at.out], { WRANGLER_SEND_METRICS: 'false', WRANGLER_HIDE_BANNER: 'true' });
  if (!fs.existsSync(path.join(at.out, 'index.js'))) throw failure('the dry run left no bundle of the site');
}

function installer(at: At): void | 'skipped: not macOS' {
  if (process.platform !== 'darwin') return 'skipped: not macOS';
  const said = must(at, '/bin/zsh', ['-f', 'node_modules/wideawake/mac/install/wideawake-install', '--hash-only', at.dir]);
  if (!/^(?:[0-9a-f]{64}  \/\S+\n){6}overall [0-9a-f]{64}\n$/.test(said)) throw failure('the installer did not print six files and their overall hash', said);
}

const STEPS: [string, (at: At) => void | string][] = [
  ['install', install], ['command', command], ['tools', tools], ['types', types], ['tests', tests],
  ['build', build], ['answers', answers], ['inner', inner], ['deploy', deploy], ['installer', installer],
];
// For a project that says how its answers command ends.
const TO_THE_END: typeof STEPS = [
  ['install', install], ['command', command], ['tools', tools], ['types', types], ['build', build], ['answers', stopped],
];

const seconds = (since: number) => `${((performance.now() - since) / 1000).toFixed(1)} s`;

// Removes a folder of ours after its use. After an error, one from the removal is not the one to report.
function thenRemoved(folder: string, use: () => void): void {
  let done = false;
  try {
    use();
    done = true;
  } finally {
    try {
      fs.rmSync(folder, { recursive: true, force: true });
    } catch (e) {
      if (done) throw e;
    }
  }
}

function steps(project: Project, tgz: string, say: (line: string) => void): void {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'trial-')));
  thenRemoved(root, () => {
    const under = (name: string) => path.join(root, name);
    const at: At = {
      project, tgz: path.resolve(tgz), root, dir: under('project'), home: under('home'), tmp: under('tmp'),
      cache: under('npm-cache'), spool: under('spool'), out: under('out'),
    };
    for (const folder of [at.dir, at.home, at.tmp, at.cache, at.spool]) fs.mkdirSync(folder);
    for (const [name, step] of project.ends === undefined ? STEPS : TO_THE_END) {
      if (name === 'answers' && project.answers === false) continue;
      const began = performance.now();
      let skipped: void | string;
      try {
        skipped = step(at);
      } catch (e) {
        throw new Error(`${name}: ${(e as Error).message}`);
      }
      say(`${name} ${skipped ?? seconds(began)}`);
    }
  });
}

/** Throws an Error whose message starts with the name of the step that failed and holds that step's output. */
export function trial(project: Project, tgz: string, say: (line: string) => void = () => {}): void {
  steps(project, tgz, say);
}

if (import.meta.main) {
  const began = performance.now();
  const packed = fs.mkdtempSync(path.join(os.tmpdir(), 'trial-package-'));
  const say = (line: string) => void process.stdout.write(`${line}\n`);
  // Ctrl-C reaches the running child too: its step fails and the folders are removed. Without a handler Node would end
  // here at once. The script runs synchronously, so the signal is heard only after it is through.
  let stopped = false;
  process.on('SIGINT', () => {
    stopped = true;
  });
  try {
    thenRemoved(packed, () => {
      const { file } = packFrom(CHECKOUT, packed);
      say(`pack ${seconds(began)}`);
      steps(shop, file, say);
      say(`total ${seconds(began)}`);
    });
  } catch (e) {
    process.stderr.write(`${(e as Error).message}\n`);
    process.exitCode = 1;
  }
  // A moment in which a signal that came meanwhile is handed to the handler.
  await new Promise((done) => setTimeout(done, 50));
  if (stopped) process.exitCode = 130;
}
