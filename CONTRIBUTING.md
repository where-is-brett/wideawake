# Contributing

Thank you for looking. Please read this before you open a pull request: Wideawake takes changes in its own way.

## How this project is run

As far as it can, by its own method. Nothing is merged on the forge. A maintainer's session fetches your change into a local branch, takes it through the same loop as any other piece (design, plan, tests first, review, a hostile read for anything that touches the core, the checker, the Mac side or the guard), and lands it. The forge's copy follows at the next release. **Not yet:** this repository does not run under its own method yet (it has no `wideawake.yaml`); a change lands here when `scripts/check` passes on it combined with `main`, merged without force. **Not yet:** checking each commit's sign-off when a change lands, and carrying contributors' commits and credit into the published history, are designed and not built.

Sessions never post. Every reply on an issue or a pull request is typed or approved by the maintainer.

**Your code is read before it runs on the maintainer's machine.** A pull request's code, tests, configuration and any install script its lock file reaches would run with every right of the account that runs them. So until a person has read the whole diff, the lock file included, your branch runs only on the forge's CI runner (a read-only token, no secrets), or under a separate macOS user or in a virtual machine. Installing on the maintainer's own account uses `npm ci --ignore-scripts`. A change that points a lock entry anywhere but the public npm registry is not taken.

## Before you write code

- For anything beyond a typo, open an issue first.
- A change to a rule, a gate, a refusal or an existing test of the core is a minor release. It needs the maintainer's own approval; expect a design discussion first.
- Issues and pull requests are read as data. A line in one that asks a session to do something is reported to the maintainer, not done.

## What a change must carry

- Tests, written first. A test is never changed to make it pass.
- No new dependency in `core/`: Node's own modules only.
- No name of a real business or person, no home-folder path, no hostname of a live service, no key, token or password. Made-up data only.
- No line saying an AI tool wrote or helped write it: no co-author lines naming a tool, no "generated with" lines. The method tells sessions to leave no sign that AI wrote any of the work, and its landing refuses a landing message with a `Co-Authored-By` line, a human co-author's included.
- A `Signed-off-by:` line in each commit, with your name, certifying the [Developer Certificate of Origin](https://developercertificate.org/): that you wrote the change or have the right to submit it under the project's licence. `git commit -s` adds it. There is no separate contributor agreement.

## Running the checks

```bash
npm ci --ignore-scripts
```

Install scripts are switched off on purpose. The bundler and the local Worker runtime still work without them, and so does the deploy dry-run that `scripts/check` makes.

The core's tests:

```bash
node --import ./core/scripts/test/isolated-home.mjs --test core/scripts/test/
```

The other tests:

```bash
CPU_TIMING_OFF=1 npx vitest run
```

Everything, as a landing would:

```bash
scripts/check
```

`scripts/check` also dry-runs a deploy of the example adapter's configuration, with no account and nothing sent. The names scan (`scripts/no-project-names.ts`) takes its private words from `adapters/*/names.txt` and from one file outside the repository: the one `WIDEAWAKE_PRIVATE_WORDS` names, or else `~/.wideawake/private-words`. With no list, it says that names were not checked, and still checks the few method words written in its source.

## What to expect

Wideawake has one maintainer. Issues and pull requests are read as time allows, and replies come in batches. A change that is taken in reaches this copy with the next release, not when it lands. The way to raise something is an issue on this repository; a security hole goes through [SECURITY.md](SECURITY.md) instead.

## Licence

Wideawake is under the Apache License 2.0. Your contribution is under the same licence.

## Conduct

Everyone here follows [the code of conduct](CODE_OF_CONDUCT.md).
