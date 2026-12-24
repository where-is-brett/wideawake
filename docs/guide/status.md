# Status in full

For Wideawake 0.2.0. The README gives the short version; this page gives the whole list, the dashboard preview and how to run the tests.

## Built and tested

- The core: `fetch`, `init`, `land` with seven forms (`install`, `pages`, `prd`, `design`, `piece`, `outside`, `upgrade`), `check`, `status`, and the hand-over scripts that run only a hash-checked copy of the core; `plan-upgrade`, which prints the question for an upgrade; the trial of an upgrade before `main` moves; and the settle, which brings the rule block and the three scripts to the project's version ([upgrading](upgrade.md)). A move of a project with a check of its own has not been walked. The core works on SHA-1 and SHA-256 repositories.
- Four extras in the core, each on only when the project file's `extras:` switches it on: `approved_tests` (named test files can change only with your words naming them; a helper file such a test imports is not covered unless you list it too, so list the helpers as well), `matter_briefs` (briefs of kind `matter`), `go_live` (briefs of kind `go-live` and the go-live checklist page) and `consult` (`status` compares a rules copy with its source, and the copy can change only with your words naming it).
- The home base checker and its run list (`machine/run-list.md`).
- The dashboard: a Cloudflare Worker with a D1 store, the phone page behind the host's sign-in gate, signed answers, passkey-signed approvals, and the Mac side that carries the list both ways. It comes as a package with a command, `wideawake`.
- The guard daemon and its signed ledger, not yet called by `scripts/land`.

## Not yet

- **A known fault, in 0.1.0 too.** If a session commits to `main` in some other way while `scripts/land` runs, and that landing is refused, the commit is taken off `main` and no line says so. Change `main` only through `scripts/land`. If it has happened, `git reflog main` still lists the commit; [the change log](../../CHANGELOG.md) says how to take its files back.
- **The `system` form of install is optional and for developers only.** From 0.2.0 it has one fixed installer, owned by root, that you put in place once; it takes each version as data and runs nothing of it as root: [the system install guide](system-install.md) has the steps. Nobody has installed with it by hand on a real Mac yet. No landing moves a project onto the form yet, so every project runs on the `user` form, which catches drift and is not a wall. No project should use the `system` form for real before [a first real install has passed](../design/threat-model.md#what-the-gate-does-not-stop). The published repository has three rules on GitHub, read from its public list on 24 December 2026, all active: `branches`, on every branch but `main` and `piece/*`, and `release tags`, on every tag, each of which forbids creating, changing and deleting; and `main`, which forbids deleting `main` and forced pushes to it and asks for a green `check`. Who may bypass them is not shown to an anonymous reader. They protect only if nobody but the owner may bypass them, which a reader cannot check.
- [The records page](records.md) gives the record formats and the refusals met most. There is no page that lists every refusal yet.
- The dashboard has no hosted version for you. From 0.2.0 you can put a read-only page online yourself, with a hosting account and a domain of your own: [a dashboard of your own](dashboard.md). Its steps 5 to 11, which put the page online, have not been walked yet, and a domain costs money. Answering from your phone also needs keys and jobs installed on your Mac at the admin login: the steps are written in [answering from your phone](answering.md), nobody has walked steps 2 to 7 on a real Mac, and it is not offered yet. Without an account there is a local, read-only [preview](#the-dashboard-preview), on made-up data or on your own project.
- The dashboard's [live chat](live-chat.md) cannot be used yet: the site can store and check messages and tell its open lines of them, and the program on the Mac can answer them, both off until switched on. The page has no chat for it, nothing yet writes the file that names the conversation to answer from, and there is no installing.
- **This repository does not yet run under its own method.** It has no `wideawake.yaml`; a change reaches `main` here once the `check` workflow is green on it.
- The guard is not yet called by `scripts/land`, so a landing made with the core today is not in its ledger.
- Two extras are not in this version: `signed_answers` and `guard`. A project file that names either stops with `extra "<name>" is not in this version`.
- Nobody outside its first project has used it.
- Nothing limits what a session spends or how long it runs: the core and the settings you paste set no token, cost or time limit on any session. The only limited sessions are the optional dashboard's own, of two kinds. Each short model session it starts to tell the lead that something is waiting is stopped after 120 seconds, and one run of that job starts at most ten. Each starts at least a minute after the one before, except one that passes on a chat message, which skips the minute and waits only until more than 30 seconds have passed since the last such one. The other kind is the copies of the lead's conversation that answer the [live chat](live-chat.md#the-limits-you-meet), once it is switched on: they are limited in number, in time and by the day, but not in what one reply costs. The dashboard shows the week's use and the share of your weekly allowance you say is used (a number you enter by hand), and acts on neither.

## The dashboard preview

One command shows the dashboard on your own computer. Run it from the top folder of your Wideawake clone, after `npm ci --ignore-scripts`.

On a made-up tea stand:

```bash
scripts/preview
```

On your own project, if it keeps its records the way the core does:

```bash
scripts/preview <your project folder>
```

The last line it prints is `preview on http://127.0.0.1:8788/__harness/`. Open that exact address in a browser: it answers only `127.0.0.1`, not `localhost`. `PORT=8790 scripts/preview` uses another port. Stop it with Ctrl-C.

**What it reads.** Your project's records as they are committed on `main`, once, when it starts. Work on a branch, or not committed, is not shown; after a landing, stop it and start it again. It reads your project and writes nothing in it.

**What it shows.** The decisions waiting on you, each with its question, proposal and options; your streams, with the pieces under way, what each waits on and its latest news; what you decided last; and the plan, if your top page has a Roadmap section with something under Now, Next or Later. The Destination's text is not shown.

**What it cannot do or show:**

- **Nothing can be answered from it.** The page says so at the top. Answer in your sessions.
- The records do not hold token use, a stage for each stream, or a project name other than its id, so the page has none of these. A question's protected paths are not shown.
- **A decision waiting on you can be missing from the page.** A record it cannot show is left out, and the terminal names the record and the reason: for example a name that cannot be an id, a name or number used twice, a text that is too long, or a text holding an email address or a phone number (any eight digits in a row count as one, an order number too). It prints at most 20 lines: first the decisions it read but cannot show, then the other parts left out, then the problems in the records themselves. A question written in a form the core cannot read is among those last ones, so also run your project's `scripts/status --check` with `main` checked out: it lists them all.

**Before you run it on real records:**

- **While it runs, any program on your computer can read the page**, with no sign-in. Stop it when you are done.
- The check for email addresses and phone numbers catches the usual forms, not every form. Of the numbers grouped with dots or slashes only one form is caught, three, three and four digits as in `202.555.0143`; other such groupings, and a number with an invisible character between its digits, get through.
- A text can hold hidden characters that change the order its words are drawn in. The page does not remove them. If a question reads oddly, read it in its file.
- It shows the `main` that git finds from that folder. If the folder's `.git`, or something inside it, points to another repository, you see that repository's records, under that project's id, and nothing says they are not this folder's.

It refuses, in one line, a folder that is not the top folder of a git repository, one with no branch `main` or no `wideawake.yaml` on it, one with a second branch that is `main` in other letters, such as `Main`, a repository with SHA-256 commits, and a partial clone (one made with `--filter`). It also refuses a `wideawake.yaml` that this clone's core does not accept (it reads with the clone's core, not the version your project pins, so an older clone can refuse a newer project), and records that come to more than 1 MiB on the page (`display is too large`).

Use git 2.45 or later, as `git --version` prints it: the preview runs the first `git` on your `PATH`, not always `/usr/bin/git`. An older git does not know the setting that stops it fetching a missing file while the preview reads.

## Running the tests

The tests were written first. At the last count, for version 0.2.0 (both suites on 24 December 2026, in a clean install with `npm ci --ignore-scripts`), 22,934 Vitest tests and 4,175 `node:test` tests passed, none failed, 6 are only titles of tests still to be written, and 45 were skipped, each on purpose:

- Some of the core's tests wait for an extra this version does not have, or are old placeholders for extras it has.
- The dashboard's CPU-timing cases skip themselves when `CPU_TIMING_OFF=1` is set, as `scripts/check` sets it for Vitest, and while a full run holds the run lock: on a busy machine they fail falsely.
- The cases that time the page at twice the length, and the Mac side's cases on the shipped clock, run only when `WIDEAWAKE_QUIET=1` says the machine is quiet.
- The tests of the `system` form's installer that need an administrator's rights change the Mac they run on. They run only on one that GitHub lends.
- One case checks nothing: it writes a data file, and runs only when asked.
- Some cases skip themselves where the machine running them cannot test them: git has a system attributes file (Apple's command-line tools ship one), the run is as root, your own account can write Node or a folder it sits in, there is no terminal to be had, the disk is case-sensitive, or git's system settings set a hooks path.
- One known gap in the dashboard is kept as a skipped test until it is fixed: across a reload, an answer just sent can be missing until a later update lists it.

The core's tests:

```bash
node --import ./core/scripts/test/isolated-home.mjs --test core/scripts/test/
```

The rest (dashboard, Mac side, guard, checker). `CPU_TIMING_OFF=1` switches off the cases that time CPU use, as `scripts/check` does:

```bash
CPU_TIMING_OFF=1 npx vitest run
```

`scripts/check` runs everything: the type check, Vitest, the names scan, the installed-files check, the core's tests, and a dry run of each adapter's deploy, the example's included.
