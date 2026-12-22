// The approved_tests extra: the project file lists patterns (the protected_patterns grammar) of approved
// tests. Each matching path is protected and named file by file, and a landing that changes one lists it
// in the message under "Approved tests changed:".
import { byCode, patternCovers, patternProblem } from '../../scripts/lib/protected.mjs';

export function register(project) {
  const p = project.approved_tests ?? [];
  return {
    protectedPatterns: p,
    fileByFilePatterns: p,
    loadRules: [rule],
    messageNotes: [(named) => note(p, named)],
  };
}

// The load problems of the list: a pattern the reader refuses, or one that matches all of a records folder.
function rule(project) {
  const problems = [];
  const bad = (msg) => problems.push(`wideawake.yaml: approved_tests: ${msg}`);
  const folders = [project.records?.root, project.records?.specs, project.records?.plans].filter((f) => typeof f === 'string');
  for (const pattern of project.approved_tests ?? []) {
    const why = patternProblem(pattern);
    if (why !== null) {
      bad(`"${pattern}" ${why}`);
      continue;
    }
    const all = folders.find((f) => [f, `${f}/wideawake-probe`, `${f}/wideawake-probe/wideawake-probe`].some((probe) => patternCovers(pattern, probe)));
    if (all !== undefined) bad(`"${pattern}" matches all of "${all}"`);
  }
  return problems;
}

// The note of a landing: the protected paths it names that an approved pattern covers, in code order.
function note(p, named) {
  const paths = [...named.keys()].filter((path) => p.some((pattern) => patternCovers(pattern, path))).sort(byCode);
  if (paths.length === 0) return null;
  return ['Approved tests changed:', ...paths.map((path) => `- ${path}`)].join('\n');
}
