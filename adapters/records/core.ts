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
}

export interface CoreBrief {
  brief: string;
  kind: string;
  stream: string;
  piece: string;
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

type Libs = {
  refTree(root: string, ref: string): CoreTree;
  gitTry(root: string, ...args: string[]): string | null;
  cleanEnv(root: string): NodeJS.ProcessEnv;
  useEnvFor(root: string, env: NodeJS.ProcessEnv): void;
  clearEnvFor(root: string): void;
  loadRecords(tree: CoreTree): CoreRecords;
  buildStatus(tree: CoreTree): CoreStatus;
};

const lib = (file: string): string => new URL(`../../core/scripts/lib/${file}.mjs`, import.meta.url).href;

const tree = (await import(lib('tree'))) as Pick<Libs, 'refTree' | 'gitTry' | 'cleanEnv' | 'useEnvFor' | 'clearEnvFor'>;
const records = (await import(lib('records'))) as Pick<Libs, 'loadRecords'>;
const report = (await import(lib('report'))) as Pick<Libs, 'buildStatus'>;

export const { refTree, gitTry, cleanEnv, useEnvFor, clearEnvFor } = tree;
export const { loadRecords } = records;
export const { buildStatus } = report;
