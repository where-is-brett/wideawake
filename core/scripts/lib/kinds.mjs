import * as approvedTests from '../../extras/approved_tests/index.mjs';
import * as matterBriefs from '../../extras/matter_briefs/index.mjs';
import * as goLive from '../../extras/go_live/index.mjs';
import * as consult from '../../extras/consult/index.mjs';
import { refuse } from './refusal.mjs';

// The seam: the one place an extra adds to the core. The registry holds what the extras that a project
// has on contribute.
// briefKinds: the record kinds of briefs. landingChecks: functions run on a landing, each returning
// null or a `refused: ...` line, each called with { form, stream, changed, modeChanged, before, after,
// base, branch, trailers, project, ctx, message } (message is the lead's message as given).
// trailerKeys: keys a Rulings body may not hold. pageFiles: file names under the records root that
// `land pages` may also change. protectedPatterns: patterns in the protected_patterns grammar.
// fileByFilePatterns: patterns of paths named file by file. loadRules: functions of the project reading
// that return problem lines. messageNotes: functions of the named protected paths that return a note
// paragraph for the landing message, or null. statusLines: functions of (root, project) that return
// lines for `status` to print.
// With no extra on, the registry is the base below and nothing else in core names an extra.
// The base kinds are the core's own, named in its readers and rules (records.mjs and
// words.mjs). A kind an extra adds is a brief kind only while that extra is on, so a `Live:` change
// cannot be covered until then.
//
// The contract of an extra:
// - `register` and every function it returns are pure: no file, process or network access, and no work
//   at module top level beyond definitions. The one exception is a `statusLines` function, which runs
//   only in `status` and may read files; it never writes, and never runs a process other than read-only
//   `git`.
// - The project given may be the landed tree's as well as main's (the protected union, the naming
//   cover and the soundness rule read both), so a part may only add protection, never remove it.
// - A project object, and the registry given for it, are read-only after the first `registryFor` of that
//   project: nothing changes them, and nothing is frozen to make it so.
// - A failure is contained here, with the extra's name and no error text, stack or path: a `register`
//   that throws or returns a bad part leaves one load rule, which makes the project not load (so every
//   landing is refused); a load rule, message note, landing check or status line that fails gives the one
//   line or refusal named below.
// - A promise the extra builds and drops, or one whose `constructor` or species is hostile, cannot be
//   contained by the seam: an extra must not use promises.

// The loader list: [name, module] pairs in a fixed order, each module with register(project, setting)
// returning a partial registry. This is the only place in core/scripts/ that imports from core/extras/.
export const EXTRAS = [
  ['approved_tests', approvedTests],
  ['matter_briefs', matterBriefs],
  ['go_live', goLive],
  ['consult', consult],
];

let override = null;
let cache = new WeakMap();

// Test files only: replaces the loader list until called again with null; returns the previous override.
// It clears the registries kept for the project objects seen.
export function setExtrasForTest(list) {
  const previous = override;
  override = list;
  cache = new WeakMap();
  return previous;
}

const STRINGS = ['briefKinds', 'trailerKeys', 'pageFiles', 'protectedPatterns', 'fileByFilePatterns'];
const FUNCTIONS = ['landingChecks', 'loadRules', 'messageNotes', 'statusLines'];
const isMap = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isStrings = (v) => Array.isArray(v) && v.every((x) => typeof x === 'string');
// A list longer than this is bad at once, before any loop over it.
const MAX_LIST = 10000;
const CONTROL = /(?!\n)\p{Cc}/u;
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

// True when the value is a thenable (an object or function with a `then` function). A promise gets its
// rejection handled through the built-in `then` (so an own `then` cannot dodge it); nothing of it is
// read or called otherwise.
function pending(value) {
  try {
    if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return false;
    if (typeof value.then !== 'function') return false;
    if (value instanceof Promise) {
      try {
        Promise.prototype.then.call(value, undefined, () => {});
      } catch {
        // nothing more to do with it
      }
    }
    return true;
  } catch {
    return true;
  }
}

// A list a function returned, copied by index once (its length read once): the copy when every element is
// a string and none is a thenable, else null. Every element is looked at, so no promise in it goes unhandled.
function stringsOf(list) {
  if (!Array.isArray(list)) return null;
  const length = list.length;
  if (!Number.isSafeInteger(length) || length < 0 || length > MAX_LIST) return null;
  const copy = [];
  let ok = true;
  for (let i = 0; i < length; i++) {
    const item = list[i];
    if (pending(item) || typeof item !== 'string') ok = false;
    copy.push(item);
  }
  return ok ? copy : null;
}

// The part read once: its own entries, each value read a single time, each list copied by index, the
// copy a mapping with no prototype that holds only the registry's keys. A part that is not a plain
// mapping (its prototype is not Object.prototype or null), holds a key that is not an enumerable string
// or not a registry field, or holds a list with a hole or a length that is not a safe integer gives null
// (a getter that throws throws, to the caller's try).
function snapshot(part) {
  if (!isMap(part)) return null;
  const proto = Object.getPrototypeOf(part);
  if (proto !== Object.prototype && proto !== null) return null;
  const keys = Object.keys(part);
  if (Reflect.ownKeys(part).length !== keys.length) return null;
  const copy = Object.create(null);
  // Every value and every list element is read once and looked at, even after the part is known bad, so
  // that no promise in it goes unhandled; a thenable anywhere makes the part bad.
  let ok = true;
  for (const key of keys) {
    if (!STRINGS.includes(key) && !FUNCTIONS.includes(key)) ok = false;
    const value = part[key];
    if (pending(value)) ok = false;
    if (Array.isArray(value)) {
      const length = value.length;
      if (!Number.isSafeInteger(length) || length < 0 || length > MAX_LIST) {
        ok = false;
        continue;
      }
      const list = [];
      for (let i = 0; i < length; i++) {
        if (!(i in value)) ok = false;
        const item = value[i];
        if (pending(item)) ok = false;
        list.push(item);
      }
      copy[key] = list;
    } else copy[key] = value;
  }
  return ok ? copy : null;
}

// A part is sound when it is a plain object whose keys are the registry's and whose values are lists of
// the right element type.
function sound(part) {
  if (!isMap(part)) return false;
  for (const [key, value] of Object.entries(part)) {
    if (STRINGS.includes(key)) {
      if (!isStrings(value)) return false;
    } else if (FUNCTIONS.includes(key)) {
      if (!Array.isArray(value) || !value.every((f) => typeof f === 'function')) return false;
    } else return false;
  }
  return true;
}

// The functions of a part, each wrapped so that its failure shows as one line or one refusal that names
// the extra and nothing of the failure.
function wrapped(name, part) {
  const check = (f) => (...args) => {
    let r;
    try {
      r = f(...args);
    } catch {
      return refuse(`extras.${name}: its landing check failed`);
    }
    if (pending(r)) return refuse(`extras.${name}: its landing check failed`);
    if (typeof r === 'string' && r !== '' && INVISIBLE.test(r)) return `refused: extras.${name}: its landing check holds a control character`;
    if (r === null || (typeof r === 'string' && r !== '')) return r;
    return refuse(`extras.${name}: its landing check failed`);
  };
  const rule = (f) => (...args) => {
    try {
      const r = f(...args);
      const lines = pending(r) ? null : stringsOf(r);
      if (lines !== null) return lines.map((l) => (INVISIBLE.test(l) ? `wideawake.yaml: extras.${name}: its load rule holds a control character` : l));
    } catch {
      // the one line below
    }
    return [`wideawake.yaml: extras.${name}: its load rule failed`];
  };
  const note = (f) => (...args) => {
    let r;
    try {
      r = f(...args);
    } catch {
      return refuse(`extras.${name}: its landing note failed`);
    }
    if (pending(r)) return refuse(`extras.${name}: its landing note failed`);
    if (r === null) return null;
    if (typeof r !== 'string' || r === '') return refuse(`extras.${name}: its landing note failed`);
    if (CONTROL.test(r)) return refuse(`extras.${name}: its landing note holds a control character, which the landing message cannot carry`);
    return r;
  };
  const line = (f) => (...args) => {
    try {
      const r = f(...args);
      const lines = pending(r) ? null : stringsOf(r);
      if (lines !== null) return lines.map((l) => (INVISIBLE.test(l) ? `${name}: its status line holds a control character` : l));
    } catch {
      // the one line below
    }
    return [`${name}: its status line failed`];
  };
  return {
    landingChecks: (part.landingChecks ?? []).map(check),
    loadRules: (part.loadRules ?? []).map(rule),
    messageNotes: (part.messageNotes ?? []).map(note),
    statusLines: (part.statusLines ?? []).map(line),
  };
}

function build(project) {
  const registry = {
    briefKinds: ['piece', 'scope', 'plan'], landingChecks: [], trailerKeys: [], pageFiles: [],
    protectedPatterns: [], fileByFilePatterns: [], loadRules: [], messageNotes: [], statusLines: [],
  };
  const settings = project?.extras ?? {};
  for (const [name, module] of override ?? EXTRAS) {
    const setting = Object.hasOwn(settings, name) ? settings[name] : undefined;
    if (!(setting === 'on' || isMap(setting))) continue;
    let part;
    try {
      const given = module.register(project, setting);
      part = pending(given) ? null : snapshot(given);
    } catch {
      part = null;
    }
    if (!sound(part)) {
      registry.loadRules.push(() => [`wideawake.yaml: extras.${name}: could not be read`]);
      continue;
    }
    for (const kind of part.briefKinds ?? []) if (!registry.briefKinds.includes(kind)) registry.briefKinds.push(kind);
    for (const key of ['trailerKeys', 'pageFiles', 'protectedPatterns', 'fileByFilePatterns']) registry[key].push(...(part[key] ?? []));
    const fns = wrapped(name, part);
    for (const key of FUNCTIONS) registry[key].push(...fns[key]);
  }
  return registry;
}

// One registry per project object (a project that is not an object is built each time).
export function registryFor(project) {
  if (project === null || typeof project !== 'object') return build(project);
  let registry = cache.get(project);
  if (registry === undefined) {
    registry = build(project);
    cache.set(project, registry);
  }
  return registry;
}
