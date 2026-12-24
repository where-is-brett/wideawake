# Architecture

A map of the repository. How the parts work together, with a diagram, is in [docs/guide/architecture.md](docs/guide/architecture.md).

## Top-level folders

| Folder | What is in it |
|---|---|
| `core/` | The method: rule pages, scripts, templates, schema. Node modules only. |
| `machine/` | The home base checker and its run list. |
| `site/` | The dashboard's Worker, its store schemas, the phone page and its tests. |
| `format/` | The display format and the data rules shared by page, Worker and Mac side. |
| `mac/` | The Mac side: builds the list, carries it to the site and answers back. Installers. |
| `heavy/` | The signed-approval proof format, shared by the page and projects. |
| `package/` | The dashboard's package: the command `wideawake`, its page for npm and what goes into the file. |
| `guard/` | The guard daemon and its signed ledger. |
| `deploy/` | A deploy check for one host's sign-in gate. |
| `scripts/` | `check`, `preview`, `demo`, the names scan, the installed-files check, the export and its scan, the rename tool, a CPU timing check. |
| `examples/` | A made-up tea stand: the project `scripts/demo` runs, and an example adapter for the dashboard. |
| `adapters/` | Dashboard adapters: each reads a project's records and writes them in the display format. `records/` is the general one, which the local preview uses; `examples/adapters/` holds a made-up one. |
| `docs/` | [The guides](docs/guide/) and [the design pages](docs/design/README.md). |

## Root files

| File | What it is |
|---|---|
| `VERSION` | The version the running code reads. |
| `CHANGELOG.md` | One entry per version, with its hash. |
| `CLAUDE.md` | The rules for sessions working on this repository. |
| `package.json`, `package-lock.json` | Development dependencies: TypeScript, Vitest, a DOM for tests, the host's deploy tool. The core needs none of them. |
| `tsconfig.json`, `vitest.config.ts` | Type check and test settings. |
| `.gitignore` | Files git leaves out. |
| `.github/` | Issue and pull-request templates, and the CI workflow that runs `scripts/check`. |
| `LICENSE`, `NOTICE` | The Apache-2.0 licence and the copyright notice. |
| `README.md`, `ARCHITECTURE.md`, `ROADMAP.md`, `CONTRIBUTING.md`, `SECURITY.md`, `CODE_OF_CONDUCT.md` | The documents for people. |

## Where to start reading

- The method: `core/pages/method.md`, then `core/scripts/land.mjs`.
- The landing rules: `core/scripts/lib/gate.mjs`, each rule a pure function over git trees.
- The dashboard's data rules: `format/contract.js`.
