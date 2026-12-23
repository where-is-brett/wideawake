# Contributing

Thank you for looking. Please read this before you open a pull request.

## How this project is run

As far as it can, by its own method: design, plan, tests first, review, and a hostile read for anything that touches the core, the checker, the Mac side or the guard.

- **Your change** comes as a pull request. The `check` workflow runs on it once the maintainer has approved the run. The maintainer reads the whole diff and merges it here, on GitHub. Your commits keep your name.
- **The project's own pieces** come as commits, without a pull request. Each is pushed to a branch `piece/<name>` first, where the same check runs, and the same commit goes onto `main` once it is green.

`main` only takes a change whose check is green, whoever made it.

**Not yet:** this repository does not run under its own method yet (it has no `wideawake.yaml`), and no script checks each commit's sign-off; the maintainer looks for it when reading your change.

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
- From outside contributors, a `Signed-off-by:` line in each commit, with your name, certifying the [Developer Certificate of Origin](https://developercertificate.org/): that you wrote the change or have the right to submit it under the project's licence. `git commit -s` adds it. There is no separate contributor agreement.

## Running the checks

```bash
npm ci --ignore-scripts
```

Install scripts are switched off on purpose. The bundler and the local Worker runtime still work without them, and so does the deploy dry-run that `scripts/check` makes.

The core's tests:

```bash
node --import ./core/scripts/test/isolated-home.mjs --test core/scripts/test/
```

Where your own account can write Node or a folder it sits in, as with Homebrew, or a version manager you installed yourself, the tests that install with that Node are skipped, each naming the folder; that run then does not show that the system form's installer, its hand-over scripts and its upgrade work. On GitHub the check first copies Node to a folder only root can write, so these tests run there; if the copy is not right, they fail rather than skip.

The other tests:

```bash
CPU_TIMING_OFF=1 npx vitest run
```

Everything, as a landing would:

```bash
scripts/check
```

On GitHub the check runs in parts, side by side. When one of them is red, run that part alone, by the name of its job: `scripts/check --part rest`.

`scripts/check` also dry-runs a deploy of the example adapter's configuration, with no account and nothing sent. The names scan (`scripts/no-project-names.ts`) takes its private words from `adapters/*/names.txt` and from one file outside the repository: the one `WIDEAWAKE_PRIVATE_WORDS` names, or else `~/.wideawake/private-words`. With no list, it says that names were not checked, and still checks the few method words written in its source.

The picture for shared links, `docs/guide/images/social.png`, is made from `social.svg` beside it. After a change to the SVG, make it again with `swift scripts/social-picture.swift` (macOS only, with Apple's command line tools), and look at it.

## What to expect

Wideawake has one maintainer. Issues and pull requests are read as time allows, and replies come in batches. A merged change is on `main` at once, and in a version with the next release. The way to raise something is an issue on this repository; a security hole goes through [SECURITY.md](SECURITY.md) instead.

## Licence

Wideawake is under the Apache License 2.0. Your contribution is under the same licence.

## Conduct

Everyone here follows [the code of conduct](CODE_OF_CONDUCT.md).
