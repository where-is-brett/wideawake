# Upgrading

For the code after Wideawake 0.1.0, not yet released.

> **Nothing to upgrade to yet.** 0.1.0 is the only release. This page describes how `land upgrade` works in the code now, so you know what a move will ask of you. 0.1.0's own `land upgrade` does less: see the end of "Moving a project to a new version". A move from 0.1.0 was walked on a made-up project, to a made-up next version.

## What a version is

A version is the files under `core/` plus the root `VERSION`, at the tag `v<version>`. `CHANGELOG.md` has one entry per version:

```
## 0.2.0 (2027-01-15)
Hash: sha256:<64 hex characters>
Safe mid-piece: no
Approved: the maintainer, 2027-01-14

What changed, for whom, in plain words.
```

- `Hash:` is the version's hash. `fetch` prints the hash it computes; you compare the two by eye, and `land upgrade` checks the installed copy against this line itself.
- `Safe mid-piece:` says whether a minor may land while a piece is in flight.
- `Approved:` is required for a minor or a major.

(`core/scripts/lib/changelog.mjs`)

## What a move carries

One landing brings the project everything the version hands over:

- the two version lines of `wideawake.yaml`;
- the rule block in `CLAUDE.md`;
- the three scripts, `scripts/land`, `scripts/check` and `scripts/status`. A script is written when it is missing or not runnable on `main`, or differs from the version's copy. Your own edits to one of the three are replaced, and a check of yours that runs one of them runs the new one.

The same commit holds `status.json` and `status.md`, written by the new version. Before `main` moves, the landing tries the result: see "The trial".

Your own check must not be one of the three scripts, or the move would replace it. The landing refuses, even when that script would not change:

```
land: refused: wideawake.yaml says "check: <file>", and the move writes that file, so it would replace the project's own check; move the check to another file and name that file there first
```

Do what it says in a landing of its own, with your words, and then move.

Where git's `core.fileMode` is `false` and a script on `main` is missing or not runnable, the move is refused too, since git would not record the mode. Set it to `true` and run the move again.

(`core/scripts/lib/move.mjs`)

## Moving a project to a new version

1. Bring your clone up to date, with its `main` checked out:

   ```bash
   git -C <clone> pull --ff-only --tags
   ```

   `git fetch --tags` is not enough: `land upgrade` reads the change log on the clone's own `main`, which only a pull moves, and refuses with `no change log entry for <version> on <clone>'s main`. A clone of the tag alone and GitHub's source archive do not serve either: the first has no `main`, the second has no history and no tags.

   Then fetch the new version, and compare the hash it prints with its change log entry:

   ```bash
   node <clone>/core/scripts/fetch.mjs <version>
   ```

2. The lead lands a brief with a turn that asks you about the move, and reads you the entry and the hash. Use a brief of kind `plan`: it belongs to no stream or piece, and needs no extra. The turn's `- Protected:` line names every protected file the move changes, and no other. That is `wideawake.yaml`, `CLAUDE.md` when `main` has one, and each of the three scripts the move writes, for example `- Protected: wideawake.yaml; CLAUDE.md; scripts/land`. To see whether a script is one of them, compare it with the new version's copy, for each of the three:

   ```bash
   git diff --no-index ~/.wideawake/versions/<version>/core/scripts/handover/land scripts/land
   ```

   No output means the move leaves it. It writes a script whose text differs, one that is not runnable (the output is `old mode 100755`, `new mode 100644`) and one that is missing (`error: Could not access`).

3. You answer. On `main`, the lead records your answer in that turn, sets the brief's `state:` to `closed`, leaves both uncommitted, and lands the move with the turn named in the message:

   ```bash
   scripts/land upgrade <version> --from <clone> -F <message file>
   ```

   Write the message file outside the project, since the landing refuses a file it does not know. It needs a first line, an empty line, and then your words:

   ```
   Move to Wideawake <version>

   Principal-words: <brief>#T<n>: "<your words>" (<date>)
   ```

   The landing writes what the move carries itself. Besides that, the lead may change only a brief (to record your answer) or the notes page.

If you say no, nothing moves. The lead records your answer with `scripts/land pages -F <message file>`, the same kind of message and the brief left open, and closes the brief in a second `scripts/land pages`, whose message has no `Principal-words` line. Both in one landing are refused.

The records stay where the install put them: no landing moves the records (`records.root`, `top_page`, `specs` or `plans`), an upgrade included; choose their place at install. A landing form that moves the records is later work.

An answer dated before the question's `Asked` line covers no change; quote a fresh answer.

In the `user` form, every upgrade, patches included, needs your dated answer this way. With no trailer the landing refuses (`land upgrade needs the principal's dated words: ...`); with plain dated words that name no turn, or a brief left open, it refuses because what it changes is protected. (`core/scripts/test/upgrade.test.mjs`)

**On 0.1.0**, the move away from it runs 0.1.0's own `land upgrade`, which moves the version lines and the rule block, runs no trial and carries no script, so its turn names `wideawake.yaml` and `CLAUDE.md` only; if the new version's scripts differ, a second landing, the settle, brings them.

## The trial

Before it commits, `land upgrade` tries the result in a private temporary repository, with the scripts that are about to land and the new version. It takes about half a minute. There:

1. `scripts/status` runs, and writes the two status files that the landing commits.
2. `scripts/status --check` passes, so the new version reads the project file and every record.
3. `scripts/land` and `scripts/check` are each started, to see that they reach the new version and answer.

If a step fails, nothing moves, and the landing says which script and why:

```
land: refused: Wideawake <version> cannot run this project: scripts/<name>: <first line of what it said>
```

When the temporary repository cannot be made, the line is `land: refused: Wideawake <version> could not be tried: <git's first line>`.

The trial does not cover two things: your repository's own git hooks and git settings, and your project's own check under the new version.

**Your check must not run `scripts/status --check`.** The landing runs your check before the commit, while the old version is still the pinned one. If the two versions write different status files, that command fails and the move is refused. A check that fails in an upgrade gives this line. It begins `main's own check` instead when `main`'s copy of the check failed, which runs only if the move changes something in the check's folder besides the three scripts:

```
land: refused: the check failed on the landing tree; if the check runs scripts/status --check, take that line out first
```

(`core/scripts/lib/trial.mjs`, `land-upgrade.mjs`)

## Settling

`land upgrade` to the version the project already names is a settle. It changes no version line and carries whatever of the rule block and the scripts is not that version's: after a move made by 0.1.0, or to repair a script. It is tried like a move and needs your dated answer the same way. Its turn names only the files it changes. With nothing to carry it refuses:

```
land: refused: the project is on <version> and holds everything it hands over
```

A settle still needs `--from`, and three hashes must be one: `core_hash` on `main`, the change log entry's, and that of the installed copy that runs the landing. Its landing message gets the line `Upgrade: settled on <version> (<hash>), from the change log on <clone>'s main.`

## When a move may land

- A **patch** may land between any two landings.
- A **minor** waits while a piece is between "plan confirmed" and "landed", unless its entry says `Safe mid-piece: yes`.
- A **major** is refused: 0.1.0 runs no migration, so `land upgrade` never crosses a major.
- A **settle** does not wait: the version does not change.

(`core/pages/lead.md`, "Versions"; `core/scripts/lib/land-upgrade.mjs`)

## Dates and words a landing refuses

Whether you upgrade or not, a landing refuses:

- a question for you that lands unanswered under an earlier `Asked` date: re-date it to the landing day;
- an edit above the turns of a `plan` or `scope` brief once your question stands in it: use a new brief for a plan, a new question for a scope;
- new text before a brief's first question;
- an answer dated after the landing day, or before the answer or scope it replaces;
- old words quoted again with only their case or punctuation changed, and words holding an invisible character;
- a voided question blanked;
- a new HTML comment in a record, and your words inside a code fence on the top page or a stream's page.

The landing day is read in the project's `time_zone`. When `wideawake.yaml` names none, any date that is today somewhere on Earth passes. A zone this machine does not know is refused; if `main` holds one, the landing that corrects it is judged with the new one. To check a name before you set it, run this; it prints `known` for a good one:

```bash
node -e "new Intl.DateTimeFormat('en', { timeZone: 'Europe/Paris' }); console.log('known')"
```

## Going back

`land upgrade` to the earlier version, with your words. It carries that version's scripts and rule block, and is tried the same way. It is refused across a major.

## Recovery

A move that is refused, or stopped with Ctrl-C, leaves `main`, the index and your files as they were. Do not edit `wideawake.yaml`, `CLAUDE.md` or one of the three scripts while a landing runs: an undo writes the old text back over your edit. Read the line, deal with it and run the move again. The other cases:

| What happened | What is left | What to do |
|---|---|---|
| The landing was killed outright, or the power went, before the commit | `main` has not moved. Some files may be written. The lock folder stays, and `scripts/.<name>.new` may | See "A landing that was killed" below |
| The same, after the commit | `main` has moved, whole, to a version the trial ran. The lock folder stays | Check that no landing runs, remove the lock folder, run `scripts/check` |
| `land: could not put back scripts/<name>: <error>; restore it with: git restore scripts/<name>` | The landing was undone, but that script in your checkout is still the new one | Run the `git restore` it names |
| `land: refused: scripts/.<name>.new exists in the checkout, and the landing would write over it; delete it and run this again` | A file from a run that was cut short | Delete it and run the move again |
| `land: refused: scripts/.<name>.new is tracked on main, and the landing would write over it; take it off main in a landing of its own and run this again` | Such a file was committed to `main`; deleting it in the move's own landing is refused | Delete it in a landing of its own, then run the move again |
| `scripts/land` in your checkout is missing or damaged, and `main`'s is good | Nothing can start through it | `git restore scripts/land` |
| `scripts/land` on `main` is missing or broken | Nothing can start through it | Settle with the installed copy, below |
| A move made by 0.1.0, to a version that cannot run the project | `main` names that version, and no landing starts | You revert that one commit on `main` by hand, outside `land`. No session does it |

**A landing that was killed.** The next landing says `land: refused: another landing holds the lock (<path>)`. `git log -1 main` shows whether the move was committed. If it was not:

1. Make sure no landing is running, then remove the folder that line names. Your project's check runs on its own and can outlive a killed landing: if it is still running, stop it first.
2. Delete any `scripts/.land.new`, `scripts/.check.new` or `scripts/.status.new`.
3. Run `git status`. For each of `wideawake.yaml`, `CLAUDE.md`, the three scripts, `status.json` and `status.md` that it lists, run `git restore --staged --worktree <path>`, or delete it if `git status` shows it as untracked. The last two are in your records' folder.
4. Leave the brief with your answer as it is, and run the move again.

A killed landing also leaves folders in the temporary folder (`$TMPDIR`, or `/tmp`), which you may delete once nothing of the landing runs: `land-trial-*` from the trial, a script of which may still be running; `land-main-check-*` from your check; and `wideawake.*` or `wideawake-upgrade-*`, private copies of the version. Small ones named `land-index-*`, `land-view-*`, `land-merge-*`, `user-levels-*` or `trailers-*` may be left too. Some are read-only, so run `chmod -R u+w <folder>` before you delete one.

**The installed copy** of the script runs from your project's folder like `scripts/land` does:

```bash
~/.wideawake/versions/<version>/core/scripts/handover/land upgrade <version> --from <clone> -F <message file>
```

In the `system` form the path is `/usr/local/lib/wideawake/<version>/core/scripts/handover/land`. Here `<version>` is the one `wideawake.yaml` names. The settle needs your answer first; the lead lands the question with the same script, `... handover/land pages`.
