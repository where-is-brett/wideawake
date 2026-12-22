# Upgrading

For Wideawake 0.1.0.

> **Nothing to upgrade to yet.** 0.1.0 is the first release. This page describes how `land upgrade` works in the code, so you know what a move will ask of you. It has not been walked on a project.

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

## Moving a project to a new version

1. Fetch the new version and compare the hash it prints with its change log entry:

   ```bash
   node <clone>/core/scripts/fetch.mjs <version>
   ```

2. The lead lands a brief with a turn that asks you about the move and names the two files the move rewrites, `- Protected: wideawake.yaml; CLAUDE.md`, and reads you the entry and the hash. Use a brief of kind `matter`, a question outside any piece. That kind is read only while `matter_briefs: on` stands under `extras:` in `wideawake.yaml`, and switching it on is itself a protected change. With no extra on, only `piece`, `scope` and `plan` briefs exist, and closing a piece's brief in this landing stops that piece landing later.
3. You answer. On `main`, the lead records your answer in that turn, sets the brief's `state:` to `closed`, leaves both uncommitted, and lands the move with the turn named in the message:

   ```bash
   scripts/land upgrade <version> --from <clone> -F <message file>
   ```

   with `Principal-words: <brief>#T<n>: "<your words>" (<date>)` in the message file. The landing rewrites the two version lines of `wideawake.yaml` and the rule block in `CLAUDE.md` itself. Besides those, the lead may change only a brief (to record your answer) or the notes page.

The records stay where the install put them: no landing moves the records (`records.root`, `top_page`, `specs` or `plans`), an upgrade included; choose their place at install. A landing form that moves the records is later work.

An answer dated before the question's `Asked` line covers no change; quote a fresh answer.

In the `user` form, every upgrade, patches included, needs your dated answer this way. With no trailer the landing refuses (`land upgrade needs the principal's dated words: ...`); with plain dated words that name no turn, or a brief left open, it refuses because the version lines are protected. (`core/scripts/test/upgrade.test.mjs`)

## When a move may land

- A **patch** may land between any two landings.
- A **minor** waits while a piece is between "plan confirmed" and "landed", unless its entry says `Safe mid-piece: yes`.
- A **major** is refused: 0.1.0 runs no migration, so `land upgrade` never crosses a major.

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

`land upgrade` to the earlier version, with your words. It is refused across a major.
