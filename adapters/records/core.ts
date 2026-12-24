// The core is plain JavaScript: loaded by a computed specifier and typed here, so tsc does not follow it.
// Only the fields the adapter reads are declared.

import type { CoreTree } from './map.ts';

export interface CoreTurn {
  n: number;
  question: string;
  needs: string;
  options: string;
  proposed: string;
  basis: string;
  ifOtherwise: string;
  meanwhile: string;
  asked: string;
  answer: { kind: 'none' | 'invalid' | 'lead' | 'void' | 'principal'; quote?: string; date?: string };
  protectedPaths: string[] | null;
  settles: unknown;
  answerLine: number; // counted from 1; 0 when the turn has no Answer line
  identity: string; // every line of the turn but "Answer:"
}

export interface CoreBrief {
  brief: string;
  kind: string;
  stream: string;
  feature: string;
  piece: string;
  milestone: string;
  state: string;
  updated: string;
  whereThisSits: string;
  whatItIsFor: string;
  turns: CoreTurn[];
  file: string;
}

export interface CorePiece {
  piece: string;
  status: string;
}

export interface CoreStream {
  stream: string;
  stateText: string;
  stateDate: string;
  features: { rows: CorePiece[] }[];
  file: string;
}

export interface CoreRecords {
  project: { project: string; principal: { name: string } } | null;
  streams: CoreStream[];
  briefs: CoreBrief[];
  problems: string[];
}

export interface CoreStatus {
  principal_list: { brief: string; turn: string; question: string; asked: string }[];
}

export interface CoreTrailer {
  key: string;
  value: string;
}

// The words of one trailer; brief and turn only when it names a turn.
export interface CoreWords {
  quote: string;
  date: string;
  brief?: string;
  turn?: number;
}

export interface CoreChange {
  kind: string;
  where: string;
  quote?: string; // the words a new line, a scope or a Live entry rests on
  date?: string;
}

// The non-blank lines of a brief that no turn holds: above "## Turns", and from there to the first turn.
export interface CoreMargins {
  above: string[];
  lead: { line: number; text: string }[];
}

export interface CoreWordsContext {
  trailer: string;
}

type Libs = {
  overlay(base: CoreTree, changes: Map<string, string | null>): CoreTree;
  readYaml(text: string | null): { value: Record<string, unknown> | null };
  readWordsTrailer(value: string): CoreWords | null;
  messageTrailers(message: string): CoreTrailer[];
  wordsContext(projectText: string | null): CoreWordsContext | null;
  principalChanges(before: CoreTree, after: CoreTree): CoreChange[];
  coverage(changes: CoreChange[], trailers: CoreTrailer[], after: CoreTree, protectedUsed: string[], wctx: CoreWordsContext | null): { uncovered: CoreChange[] };
  refusedTrailer(before: CoreTree, trailers: CoreTrailer[], day: string): object | null;
  refTree(root: string, ref: string): CoreTree;
  gitTry(root: string, ...args: string[]): string | null;
  cleanEnv(root: string): NodeJS.ProcessEnv;
  useEnvFor(root: string, env: NodeJS.ProcessEnv): void;
  clearEnvFor(root: string): void;
  loadRecords(tree: CoreTree): CoreRecords;
  briefMargins(text: string): CoreMargins;
  realDate(day: string): boolean;
  buildStatus(tree: CoreTree): CoreStatus;
};

const lib = (file: string): string => new URL(`../../core/scripts/lib/${file}.mjs`, import.meta.url).href;

const tree = (await import(lib('tree'))) as Pick<Libs, 'refTree' | 'overlay' | 'gitTry' | 'cleanEnv' | 'useEnvFor' | 'clearEnvFor'>;
const yaml = (await import(lib('yaml'))) as Pick<Libs, 'readYaml'>;
const words = (await import(lib('words'))) as Pick<Libs, 'readWordsTrailer' | 'messageTrailers' | 'wordsContext' | 'principalChanges' | 'coverage' | 'refusedTrailer' | 'realDate'>;
const records = (await import(lib('records'))) as Pick<Libs, 'loadRecords' | 'briefMargins'>;
const report = (await import(lib('report'))) as Pick<Libs, 'buildStatus'>;

export const { refTree, overlay, gitTry, cleanEnv, useEnvFor, clearEnvFor } = tree;
export const { readYaml } = yaml;
export const { readWordsTrailer, messageTrailers, wordsContext, principalChanges, coverage, refusedTrailer, realDate } = words;
export const { loadRecords, briefMargins } = records;
export const { buildStatus } = report;
