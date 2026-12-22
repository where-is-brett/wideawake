// A child process for extras-seam.test.mjs: takes one scenario name from argv and runs it, so the
// rows there need no code string with a computed import. Not a test file.
const scenario = process.argv[2];

const wait = () => new Promise((done) => setTimeout(done, 100));
const detail = () => new Error('secret-detail /private/some/path');

// The register and call of each nested-promise and huge-list case, by name.
const CASES = {
  'nested-brief-kinds-promise': { register: () => ({ briefKinds: Promise.reject(detail()) }), call: (r) => r.loadRules[0]({}), wait: true },
  'nested-brief-kinds-list': { register: () => ({ briefKinds: [Promise.reject(detail())] }), call: (r) => r.loadRules[0]({}), wait: true },
  'nested-status-line-list': { register: () => ({ statusLines: [() => [Promise.reject(detail())]] }), call: (r) => r.statusLines[0]('/r', {}), wait: true },
  'nested-load-rule-list': { register: () => ({ loadRules: [() => [Promise.reject(detail())]] }), call: (r) => r.loadRules[0]({}), wait: true },
  'nested-own-then': {
    register: () => ({
      statusLines: [
        () => {
          const p = Promise.reject(detail());
          p.then = function () {
            return this;
          };
          return p;
        },
      ],
    }),
    call: (r) => r.statusLines[0]('/r', {}),
    wait: true,
  },
  'huge-brief-kinds': { register: () => ({ briefKinds: new Array(2 ** 32 - 1) }), call: (r) => r.loadRules[0]({}) },
  'huge-status-line': { register: () => ({ statusLines: [() => new Array(1e9)] }), call: (r) => r.statusLines[0]('/r', {}) },
  'huge-load-rule': { register: () => ({ loadRules: [() => new Array(1e9)] }), call: (r) => r.loadRules[0]({}) },
};

async function cycle() {
  const { registryFor, EXTRAS } = await import('../lib/kinds.mjs');
  const project = { extras: Object.fromEntries(EXTRAS.map(([name]) => [name, 'on'])), approved_tests: ['tests/approved'] };
  const r = registryFor(project);
  if (!Array.isArray(r.protectedPatterns) || r.protectedPatterns.length === 0) process.exit(3);
}

if (scenario === 'async-reject') {
  const { registryFor, setExtrasForTest } = await import('../lib/kinds.mjs');
  const text = 'secret-detail /private/some/path';
  setExtrasForTest([
    ['zz', { register: async () => { throw new Error(text); } }],
    ['yy', { register: () => ({ landingChecks: [async () => { throw new Error(text); }] }) }],
  ]);
  const r = registryFor({ extras: { zz: 'on', yy: 'on' } });
  try { r.landingChecks[0]({}); } catch {}
  await wait();
} else if (Object.hasOwn(CASES, scenario)) {
  const { registryFor, setExtrasForTest } = await import('../lib/kinds.mjs');
  const one = CASES[scenario];
  setExtrasForTest([['zz', { register: one.register }]]);
  const r = registryFor({ extras: { zz: 'on' } });
  console.log(JSON.stringify(one.call(r)));
  if (one.wait) await wait();
} else if (scenario === 'cycle-protected.mjs') {
  await import('../lib/protected.mjs');
  await cycle();
} else if (scenario === 'cycle-project.mjs') {
  await import('../lib/project.mjs');
  await cycle();
} else if (scenario === 'cycle-records.mjs') {
  await import('../lib/records.mjs');
  await cycle();
} else if (scenario === 'cycle-words.mjs') {
  await import('../lib/words.mjs');
  await cycle();
} else if (scenario === 'cycle-gate.mjs') {
  await import('../lib/gate.mjs');
  await cycle();
} else if (scenario === 'cycle-landing.mjs') {
  await import('../lib/landing.mjs');
  await cycle();
} else if (scenario === 'cycle-kinds.mjs') {
  await import('../lib/kinds.mjs');
  await cycle();
} else {
  console.error('unknown scenario');
  process.exit(2);
}
