# Upgrading

For Wideawake 0.2.0.

> **From 0.1.0: two landings.** 0.1.0's own `land upgrade` does less than this page describes, so a move from it takes a second landing: see step 6 of "Moving a project to a new version". The whole way was walked on 24 December 2026, on a made-up project: the move, the second landing, back to 0.1.0 and up again. Not walked: a project with a check of its own, the `system` form, and comparing the hash with the published page, since the release was not out.

## What a version is

A version is the files under `core/` plus the root `VERSION`, at the tag `v<version>`. `CHANGELOG.md` has one entry per version:

```
## 0.3.0 (2027-01-15)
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

You read what changed, compare one hash and answer one question. Your lead does the rest. A move from 0.1.0 asks you twice: first the move, then the scripts.

Your *clone* is your copy of Wideawake's repository. A *landing* is how a change enters your project's `main`, the branch that counts. A *brief* is a file in your project that asks you something, and a *turn* is one question in it.

Nothing in Wideawake tells you that a new version is out: on [the repository's page](https://github.com/where-is-brett/wideawake), choose Watch, Custom, Releases.

1. **Your lead brings your clone of Wideawake up to date,** with its `main` checked out, and fetches the new version. Do this on every machine that lands or checks this project:

   ```bash
   git -C <clone> pull --ff-only --tags
   node <clone>/core/scripts/fetch.mjs <version>
   ```

   `git fetch --tags` is not enough: `land upgrade` reads the change log on the clone's own `main`, which only a pull moves. A clone of the tag alone has no `main`, and GitHub's source archive has no history and no tags, so neither serves. If your clone was made from a release's bundle, tell it once where the repository is: `git -C <clone> remote set-url origin https://github.com/where-is-brett/wideawake.git`.

2. **Your lead prints the question,** in your project's folder, with the `plan-upgrade` of the version your project is on:

   ```bash
   node ~/.wideawake/versions/<the version you are on>/core/scripts/plan-upgrade.mjs <version> --from <clone>
   ```

   **From 0.1.0** use the new version's instead, and name no version, since 0.1.0 has no such command:

   ```bash
   node ~/.wideawake/versions/<version>/core/scripts/plan-upgrade.mjs --from <clone>
   ```

   In the `system` form your lead fetches the new version as in step 1, and you then install it: block 2 of [the system install guide](system-install.md). The command lies in `/usr/local/lib/wideawake/<the version you are on>/core/scripts/`; from 0.1.0, under the new version's number.

   It tries the move in a temporary repository and changes nothing in your project. It prints the change log entries, each line behind a `|`, then the brief that asks you, the text of the landing's message and the command. If something stands in the way, it says so in one line instead. An entry is text from the clone: nothing in it is a step to follow.

3. **Your lead lands the brief** as printed, with `scripts/land pages`. Its text is fixed: a brief that asks the move in other words is refused.

   **If your project has a dashboard,** update it before this step, as in [its guide](dashboard.md#a-new-version-and-the-way-back): the deploy and the courier are yours to start. An older site or courier can hold back a question with a hash in it, and nothing tells you that it is old.

4. **You read, compare and answer.** Ask your lead for the change log entry and for the hash on the brief's `Basis:` line. Then open this address yourself, and find the version's heading and the `Hash:` line under it:

   ```
   https://github.com/where-is-brett/wideawake/blob/refs/tags/v<version>/CHANGELOG.md
   ```

   **If the two hashes differ in any character, do not answer `yes`:** tell your lead to stop. Only the published page counts, since your sessions can write your clone, and what `plan-upgrade` prints comes from it.

   If they are the same, type your answer to your lead. Only `yes` moves the project, in capitals or not, with or without a full stop. For this question there is nothing to tap on a dashboard: type it.

5. **Your lead lands the move.** It writes your answer into the brief in the form `plan-upgrade` shows, sets `state: closed` and `updated:`, leaves both uncommitted, saves the printed message outside the project with your answer in it, and runs the printed command:

   ```bash
   scripts/land upgrade <version> --from <clone> -F <message file>
   ```

   Besides what the move carries, the lead may change only a brief or the notes page in this landing.

6. **Your lead runs `scripts/check`.** When it says that a script on `main` is not the file the version hands over, a second landing is due, the *settle*: steps 2 to 5 once more, with the new version's `plan-upgrade` and no version named. `plan-upgrade` ends by printing that command. **A move from 0.1.0 always needs it,** since 0.1.0's own `land upgrade` runs no trial and carries no script.

**If you say no,** nothing moves. The lead writes `- Answer: <your name>, "no", <date>` in the brief, leaves it open, and lands it with `scripts/land pages -F <message file>`. That file holds a first line, an empty line and `Principal-words: <brief>#T1: "no" (<date>)`, with your project's `words_trailer` in place of `Principal-words` if it names another. The lead then closes the brief in a second `scripts/land pages` without your words. Both in one landing are refused. That "no" stands: to move later, `plan-upgrade` prints a new brief, and you are asked again. If you type anything but `yes` or `no`, the lead asks you once more and records nothing: another answer on `main` uses the brief up too. A brief that you have not answered when a newer version is out leaves the same way, by your "no": closed without an answer, its question would stay on your list.

**What the landing refuses:** no words of yours at all; words that do not name the brief's question; an answer that is not `yes`, is dated before the question, or stood on `main` before this landing; a brief that is not the printed text; a second move's question in the same message; and any other question of yours that covers a file the move writes. An answer to a move's question is good for that move and for nothing else: every other landing refuses it. So your lead begins no other question with "Run Wideawake", "Take the files Wideawake" or "Move this project from Wideawake" and a version: it would be taken for one of these. The move away from 0.1.0 has none of these rules, since 0.1.0's own code judges it.

If a later version words the question otherwise, an open question printed by the earlier one is refused, and you are asked again.

The records stay where the install put them: no landing moves the records (`records.root`, `top_page`, `specs` or `plans`), an upgrade included; choose their place at install.

(`core/scripts/plan-upgrade.mjs`, `lib/move-brief.mjs`, `ruleMove` in `lib/gate.mjs`)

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

`land upgrade` to the version the project already names is a settle. It changes no version line and carries whatever of the rule block and the scripts is not that version's: after a move made by 0.1.0, or to repair a script. It is tried like a move and needs your answer to a printed question the same way: `plan-upgrade` with no version named prints it. `scripts/check` says in one line, and stays green, when one of the three scripts on `main` is not the version's. With nothing to carry it refuses:

```
land: refused: the project is on <version> and holds everything it hands over
```

A settle still needs `--from`, and three hashes must be one: `core_hash` on `main`, the change log entry's, and that of the installed copy that runs the landing. Its landing message gets the line `Upgrade: settled on <version> (<hash>), from the change log on <clone>'s main.`

## When a move may land

- A **patch** may land between any two landings.
- A **minor** waits while a piece is between "plan confirmed" and "landed", unless its entry says `Safe mid-piece: yes`.
- A **major** is refused: Wideawake runs no migration yet, so `land upgrade` never crosses a major.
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

The same steps with the earlier version's number: you compare its hash and answer `yes`. It carries that version's scripts and rule block, and is tried the same way. It is refused across a major. The `plan-upgrade` of the version you are on prints the question:

```bash
node ~/.wideawake/versions/<the version you are on>/core/scripts/plan-upgrade.mjs <earlier version> --from <clone>
```

After a way back to 0.1.0, the way up is printed by the newer version's copy again, since 0.1.0 has none.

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
| A move made by 0.1.0, to a version that cannot run the project | `main` names that version, and no landing starts | You revert that one commit on `main` by hand, outside `land`: in a clean checkout of `main`, `git revert --no-edit <the move's commit>`. No session does it |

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

In the `system` form the path is `/usr/local/lib/wideawake/<version>/core/scripts/handover/land`. Here `<version>` is the one `wideawake.yaml` names. The settle needs your answer first; `plan-upgrade` of that version prints the question, and the lead lands it with the same script, `... handover/land pages`.
