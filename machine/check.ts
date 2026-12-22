import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseMachineList, type ParsedMachineList } from './list.ts';
import { realProbe, type Probe } from './probe.ts';
import { formatReport, leftOutRows } from './report.ts';
import type { Row } from './row.ts';
import { jobRows } from './rows-jobs.ts';
import { listRow, managedSettingsRow, rulesPageRow } from './rows-files.ts';
import { projectRows, versionsRow } from './rows-projects.ts';

export const USAGE = 'Usage: node machine/check.ts [--list <path>]';
export const DEFAULT_LIST = '/usr/local/etc/wideawake/machine';

type Result = { out: string; code: 0 | 1 | 2 };

// Only a value shaped like a login is ever printed back from the list.
const LOGIN = /^[a-z_][a-z0-9_-]*$/;

function parseArgs(argv: string[]): { listPath: string } | undefined {
  if (argv.length === 0) return { listPath: DEFAULT_LIST };
  if (argv.length === 2 && argv[0] === '--list' && argv[1] !== '' && !argv[1].startsWith('--')) {
    return { listPath: argv[1] };
  }
  return undefined;
}

function notChecked(part: string, reason: string, you: string): Row {
  return { part, status: 'cannot tell', detail: [`not checked: ${reason}`], you: [you] };
}

export function runCheck(argv: string[], p: Probe, readTemplate: (name: string) => string): Result {
  const args = parseArgs(argv);
  if (args === undefined) return { out: USAGE + '\n', code: 2 };
  const { listPath } = args;

  const who = p.user();
  if (who.uid === 0) return { out: "Run this as the sessions' user, not as root.\n", code: 2 };

  const read = p.readText(listPath);
  const parsed: ParsedMachineList | undefined = read.ok ? parseMachineList(read.value) : undefined;

  if (parsed !== undefined && 'unknownFormat' in parsed) {
    return { out: 'This checker reads machine list format 1; the list names another.\n', code: 2 };
  }
  if (parsed !== undefined && parsed.list.user !== '' && parsed.list.user !== who.login) {
    const out = LOGIN.test(parsed.list.user)
      ? `Run this as ${parsed.list.user}, the sessions' user named in the machine list.\n`
      : "Run this as the sessions' user named in the machine list.\n";
    return { out, code: 2 };
  }

  const rows: Row[] = [listRow(p, listPath, parsed)];
  if (parsed === undefined) {
    const you = 'You: put the machine list in place, then run this check again';
    for (const part of ['Rules page', 'Managed settings', 'Installed versions', 'Branch copy', 'Runner']) {
      rows.push(notChecked(part, 'no machine list', you));
    }
  } else {
    const { list } = parsed;
    const noLine = (key: string) => `You, at the admin login: add a line ${key}=<path> to the machine list`;
    rows.push(
      list.rulesPage === ''
        ? notChecked('Rules page', 'the machine list has no usable rules_page line', noLine('rules_page'))
        : rulesPageRow(p, list, readTemplate('rules-page.md')),
    );
    rows.push(
      list.managedSettings === ''
        ? notChecked('Managed settings', 'the machine list has no usable managed_settings line', noLine('managed_settings'))
        : managedSettingsRow(p, list, readTemplate('managed-settings.json')),
    );
    rows.push(versionsRow(p, list));
    rows.push(...jobRows(p, list));
    rows.push(...projectRows(p, list));
  }
  rows.push(...leftOutRows());

  const failed = rows.some((r) => r.status === 'missing' || r.status === 'stale');
  return { out: formatReport(rows), code: failed ? 1 : 0 };
}

// Runtimes that strip types but lack import.meta.main still run the check when this file is the program.
export function isMain(meta: { main?: boolean; url: string }, program: string | undefined): boolean {
  if (meta.main === true) return true;
  return program !== undefined && path.resolve(program) === fileURLToPath(meta.url);
}

if (isMain(import.meta, process.argv[1])) {
  const readTemplate = (name: string): string =>
    fs.readFileSync(new URL('./templates/' + name, import.meta.url), { encoding: 'utf8' });
  const result = runCheck(process.argv.slice(2), realProbe(), readTemplate);
  process.stdout.write(result.out);
  process.exit(result.code);
}
