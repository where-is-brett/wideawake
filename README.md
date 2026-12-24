# Wideawake

**Claude Code sessions that work unattended, and wait for your yes before anything lands.**

[Quick start](#quick-start) · [How it works](docs/guide/concepts.md) · [Threat model](docs/design/threat-model.md) · [Roadmap](ROADMAP.md)

Your decisions are written down in your repository as numbered questions with your dated answers, and work lands on `main` through one landing script that reads them. The landing refuses a change whose design was not agreed or whose questions to you are not yet answered in your dated words. Under that rule the sessions work on their own: you talk to one lead session, which builds nothing; owner sessions and their subagents design, build and review, and hand work over through files, so any session can be cleared or replaced without losing anything. Once you agree what an area covers, the lead may agree designs inside it, unless you keep that decision.

- **Checked, not asked.** The landing reads the rules from `main`, with a hash-checked copy of its own code, not from a prompt a session may forget.
- **A record, not a memory.** Your questions and answers, designs, plans and a status page live in the repository and outlive every session. Sessions restart from them cold.
- **Cheap by design.** Each role on the cheapest model that does it well; owners wake the lead only when done, waiting or blocked.
- **Your phone, optionally.** Questions waiting on you, on a private page; each answer is signed, and the bigger approvals with a passkey. Not yet offered for your own projects.

![A terminal runs the demo on a made-up tea stand. Landing the price list is refused, because its design was never agreed. Sam's answer is written down with its date. The design lands, and then the same landing goes through. The git log shows Sam's dated words under the commit that recorded them.](docs/guide/images/demo.svg)

macOS · Claude Code · 0.2.0, early · one maintainer · [what the landing does not stop](docs/design/threat-model.md#what-the-gate-does-not-stop)

## Why

Claude Code can work for hours without you. What goes wrong is what happens while you are away: a session is cleared and forgets what you decided; four terminals want four pairs of eyes; a session reads "looks good" in another session's output as your approval, or takes a passing test as leave to merge. You either watch every step, which defeats the point, or you trust it, which you should not.

Many methods for agents are prompts: they ask the agent to follow the steps. Wideawake also checks, at the landing. The decisions that are yours (what an area of work covers, the designs you chose to decide yourself, the files you protect, anything that changes the rules) are written down as numbered questions with your dated answers, in the repository. The landing script reads them from `main` and refuses work that does not match. Everything else the sessions do on their own.

**For you if** you run Claude Code on a project of your own, on a Mac, you are the one person who decides, and you are at home with git.
**Not yet for** teams with several deciders, other agent tools, or Linux and Windows. See the [roadmap](ROADMAP.md).

**What it never does:** deploy, spend, push (the optional guard is the one exception: it pushes `main` and its signed ledger to a GitHub repository you set up for it), post or send anything to people, change its own rules or settings without your dated answer, or take text a session reads, in a file, a message or a web page, as your word. Your word counts only when a landing message carries it as a dated line that matches the record, and even that is a record, not proof that you said it.

## How it works

```mermaid
flowchart LR
  you(["You"]) <--> lead["Lead<br/>builds nothing"]
  lead --- owners["Owners<br/>one per area of work"]
  owners --- subs["Subagents<br/>build, and a fresh one reviews"]
  files[("Files in the repository")] <-.-> lead
  files <-.-> owners
  owners --> land{{"Landing"}} --> main[("main")]
```

- **You** talk only to the lead.
- **The lead** writes your questions down, records your answers, agrees designs, confirms plans and runs every landing.
- **Owners** each run one area of work, one change at a time, on their own branch, and tell the lead in one line when they are done, waiting or blocked.
- **Everything passes through files**: questions and answers, a status page, designs, plans, notes on each build. Sessions clear between tasks and restart from them.
- **The landing** is the script the method uses to move `main`. It never pushes.

The other words, and the rest of the detail: [the concepts page](docs/guide/concepts.md). Why it is shaped this way: [how the sessions are organised](docs/design/sessions.md).

## What is enforced, and what is not

```mermaid
flowchart LR
  S["An owner's branch"] --> L["scripts/land"]
  L --> H{"Installed code's hash<br/>matches main?"}
  H -- no --> X1["Refused"]
  H -- yes --> G{"Rules read from main"}
  W["Your dated answer,<br/>named in the landing message"] -.-> G
  G -- a rule fails --> X2["Refused; the repository is put back<br/>(anything left untracked is named)"]
  G -- all pass --> C["Your project's check, if set"]
  C --> M["One commit on main.<br/>Never pushed."]
```

Landings are the method's way onto `main`. In this version that holds by agreement: sessions run as you, so nothing in the core stops one from running `git commit` on `main` by hand. The settings you paste deny sessions, by pattern: pushes; deploys by `wrangler deploy`, `wrangler versions deploy`, `wrangler pages deploy`, `vercel` or `npm run deploy` (add your own deploy command if yours is another); some moves of `main` by name, such as `git branch -f main` or `gh pr merge`; and reads of secrets files: `.env` and `.dev.vars` files and their usual local, development, production, staging and test forms anywhere (not example, sample or template files; other names are not covered), and `~/.ssh`, `~/.aws`, `~/.config/gcloud`, `~/.azure`, `~/.kube` and Wrangler's sign-in folder. With Claude Code's sandbox on, sandboxed commands cannot read those files either, so a dev server or test run that a session starts cannot load `.env`; run those yourself. A commit straight to `main` is not denied: a pattern cannot tell `main` from a branch by the command's text. Other spellings, other deploy commands and tools, and, outside the sandbox, a command or script that reads a file in a way Claude Code does not recognise (such as `grep -r`, or a Node script that opens the file itself) are not covered. On Linux, the sandbox does not apply the `.env` and `.dev.vars` rules. The guard is meant to make a `main` that moved without a landing visible, once landings go through it (not yet); it records landings and does not authenticate them, so it does not show a commit that a process running as you asked it to record. More in [the architecture page](docs/guide/architecture.md) and [the threat model](docs/design/threat-model.md).

| Checked by the landing | Convention, written in the method's rules for the sessions |
|---|---|
| An owner's work lands only once its design is agreed | Only the lead runs landings: the script does not know which session runs it |
| It does not land while a question to you about it is open | The lead builds nothing, and owners never ask you directly |
| An area's scope, a file you protect, or an upgrade changes only with your dated answer to the question that covers it | Building and reviewing are done by subagents, and the reviewer starts fresh |
| An owner's branch may change only its own area's plan of work; the files must parse; each landing rebuilds the status page | Clearing between tasks, notes on each build, waking the lead only when done, waiting or blocked, and which model tier each role uses |

Paths you mark as outside the method land through the same script without these checks.

Nothing limits what a session spends or how long it runs: the core and the settings you paste set no token, cost or time limit on any session. The only limited sessions are the optional dashboard's own: each short model session it starts to tell the lead that something is waiting is stopped after 120 seconds, and one run of that job starts at most ten. Each starts at least a minute after the one before, except one that passes on a chat message, which skips the minute and waits only until more than 30 seconds have passed since the last such one.

## The three parts

1. **The core** (`core/`): the method's rules for the sessions and the scripts a project runs. Node's own modules only.
2. **The home base checker** (`machine/`): reads how your Mac is set up for unattended sessions and says what to fix. It only reads.
3. **The dashboard** (`site/`, `format/`, `mac/`, `heavy/`): the private phone page. Optional.

There is also a **guard** (`guard/`), which keeps a signed ledger of landings. Optional. **Not yet:** the landing does not call it.

## Status

- Version 0.2.0, early. [The set-up guide](docs/guide/set-up.md) puts it on a project of your own.
- Built and tested: the core, the home base checker, the dashboard and the guard.
- A sample project to try it on: `scripts/demo` runs the core on a made-up tea stand, in a throwaway folder (see the quick start).
- The dashboard for your own projects: [a read-only page](docs/guide/dashboard.md), whose online steps nobody has walked yet. Not yet: answering from your phone, and Linux.
- Used so far on one project. One maintainer.
- The whole list, with every gap: [status in full](docs/guide/status.md).

## Quick start

You need macOS with Apple's command-line developer tools (they provide `/usr/bin/git`, 2.45 or later) and Node 26. The demo needs nothing else: no `npm ci`, no account, no network.

Clone this repository (GitHub shows its address under **Code**), then run this in its folder:

```bash
scripts/demo
```

In a minute or two, on a made-up tea stand, it shows a landing refused because its design was never agreed, the principal's answer recorded as a dated, numbered question, the landing going through, and the dated answer in `git log`. It runs the real core scripts, in a throwaway folder it makes under your temporary folder, and touches nothing else. What it shows and what it writes: [the tea stand](examples/tea-stand/README.md).

The core's own tests need nothing more either:

```bash
node --import ./core/scripts/test/isolated-home.mjs --test core/scripts/test/
```

Where your own account can write Node or a folder it sits in, as with Homebrew, or a version manager you installed yourself, the tests that install with that Node are skipped, each naming the folder; that run then does not show that the system form's hand-over scripts and its upgrade work.

[The worked first piece](docs/guide/first-piece.md) shows each step and what it printed, and [the set-up guide](docs/guide/set-up.md) walks putting your own project on the method.

## Tests

Thousands of automated tests, written test first. A few dozen are skipped on purpose: some wait for an extra this version does not have, a few are old placeholders for extras it has, and the rest are timing cases that need a quiet machine, cases the machine running them cannot test, one case that only writes a data file, and one known gap kept as a test. How to run them, and the exact counts at the last run of both suites: [status in full](docs/guide/status.md#running-the-tests).

## More

[Folders](ARCHITECTURE.md) · [Contributing](CONTRIBUTING.md): one maintainer, issues read as time allows, changes land on `main` and come in a version with the next release · [Security](SECURITY.md) · [Code of conduct](CODE_OF_CONDUCT.md)

Licence: [Apache-2.0](LICENSE).
