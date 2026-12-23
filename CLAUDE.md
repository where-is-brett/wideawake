# Working on Wideawake

Wideawake runs projects with Claude Code sessions: a core that lands work on `main` only under the project's recorded decisions (`core/`), a checker for the Mac the sessions run on (`machine/`), and an optional dashboard (`site/`, `format/`, `mac/`, `heavy/`) with a guard (`guard/`). [ARCHITECTURE.md](ARCHITECTURE.md) maps the folders; [CONTRIBUTING.md](CONTRIBUTING.md) says how a change gets in.

## Rules for a change

- Tests first. Write the failing test, run it, then the code.
- Never change an existing test to make it pass. A change to a rule, a gate, a refusal or an existing test needs the maintainer's approval in an issue first.
- `core/` uses Node's own modules only: no new dependency there.
- No real business, person, machine path, address, key, token or password in any file, test or commit. Made-up data only (`example.test`, `/Users/someone`).
- No attribution lines in commits, code or documents. An outside contributor's commit carries a `Signed-off-by:` line.
- Changes go to a branch. `main` only takes a change whose check is green. A change from outside is a pull request, which the maintainer merges.

## Running the checks

- The core's tests: `node --import ./core/scripts/test/isolated-home.mjs --test core/scripts/test/`
- Everything, after `npm ci --ignore-scripts`: `scripts/check`
- The dashboard on made-up data: `scripts/preview`
- The sample project: `scripts/demo`

The code is runtime-neutral and tested under Node; the dashboard's store sits behind one small interface, with an in-memory store in tests. The deploy tool runs only as a dry run, with `WRANGLER_SEND_METRICS=false`.
