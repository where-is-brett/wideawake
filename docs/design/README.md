# Wideawake: the design

This folder explains how Wideawake works and why, for a reader who wants to judge the thinking. It covers what is built in this repository today and says plainly what is only designed.

## The problem

Agent sessions build quickly. Left alone, they drift away from what the person wanted in small steps:

- a design that was never agreed;
- a plan that grows past what was asked;
- a decision taken "on the person's behalf" that was theirs to take;
- a safety file edited because it was in the way;
- a claim that tests passed when they were never run.

Each step looks reasonable on its own. Asking the person about everything would stop the drift and make the sessions useless. Wideawake is a method for the space in between. Sessions work unattended, and a small set of things can still only happen with the person's own words, checked by a script at the one place work reaches the trunk.

## The three parts

```mermaid
flowchart LR
  subgraph Project["Each project"]
    M["The method<br/>roles, loop, records, gates"]
    L["scripts/land<br/>the one way onto main"]
  end
  subgraph Machine["One machine"]
    H["Home base<br/>rules page, settings,<br/>installed versions, checker"]
    G["Guard (optional)<br/>watches main"]
  end
  subgraph Phone["Away from the desk"]
    D["Dashboard<br/>what waits on you,<br/>signed answers"]
  end
  M --> L
  H --> M
  D <-->|courier| H
```

- **The method** is installed per project from a pinned, hash-checked version. It holds the roles, the loop, the record formats and the landing gate. Code: `core/`.
- **The home base** is set up once per machine. It covers the machine's rules page, the managed settings, the installed versions, and a checker that reports what is missing and fixes nothing. Code: `machine/`, `mac/install/`.
- **The dashboard** is optional. It is a private page for each project, showing what waits on you and letting you answer by a signed tap. A site with several projects has a front page that lists them. Code: `site/`, `format/`, `heavy/`, `mac/`, `guard/`.

## The words used here

- **The principal**: the person a project answers to. Only their words decide what is theirs.
- **The lead**: one standing agent session per project. It writes the records, agrees designs, confirms plans and lands work. It builds nothing.
- **An owner**: one session per stream of work. It runs the loop on one piece at a time.
- **A piece**: one design doc, one plan, one branch `piece/<name>`, one landing.
- **A turn**: a question to the principal, recorded in a brief, with their answer when it comes.
- **A landing**: a merge onto `main`, made only by `scripts/land`.

## The pages

| Page | What it covers |
|---|---|
| [model.md](model.md) | Levels, roles, the loop, the gates, and whose decision is whose |
| [sessions.md](sessions.md) | How the sessions are organised: one lead, an owner per stream, the loop's subagents, and the files that pass between them |
| [landing-gate.md](landing-gate.md) | The landing command, its forms, what it refuses and why |
| [protected-set.md](protected-set.md) | The files only the principal's words can change, and what the session hooks are not relied on for |
| [versions.md](versions.md) | Versions, the hash, the hand-over scripts, install and upgrade |
| [dashboard.md](dashboard.md) | The display, the site, the walls between projects, and signed answers |
| [threat-model.md](threat-model.md) | What the gate stops, what it does not, the known limits, and what is designed but not built |

## What is built, and what is designed

| Part | State in this repository |
|---|---|
| Core: project file, `init`, `fetch`, hand-over scripts, `land` with its seven forms, `check`, `status`, the protected set | Built and tested. `VERSION` says 0.2.0 and `CHANGELOG.md` holds its hash |
| Core: SHA-256 repositories, attributes and filters, hook commands and cover lines, the principal's words naming each protected path, `check` reporting protected changes, the planning records | Built and tested |
| Core extras `approved_tests`, `matter_briefs`, `go_live` and `consult` | Built; each is off until the project file switches it on |
| Core extras `signed_answers` and `guard` | Designed, not built. A project file that names either is refused |
| The administrator-owned `system` install, its installer and install record | Built, with a fixed installer owned by root; nobody has installed with it by hand on a real Mac yet. No landing moves a project onto it yet, and the guard and signed answers do not read the record |
| Dashboard: many projects on one site, walls between them, signed answers, a passkey session lock | Built; runs behind a hosting provider's sign-in gate |
| The dashboard's own sign-in (replacing the provider's gate) and a second host | Designed, not built |
| Guard: a separate-user daemon that signs a ledger of `main` | Built as a standalone daemon; the core does not call it yet |
| Home base checker | Built; reports only |

## Folder map

| Folder | Holds |
|---|---|
| `core/` | The method: pages, scripts, schema, templates. Imports only Node's own modules |
| `machine/` | The home base checker and its run list |
| `site/` | The dashboard's site: routes, store, page |
| `format/` | The display format and the contract shared by the page, the site and the Mac side |
| `heavy/` | The proof format for approvals checked on the machine |
| `mac/` | The Mac side: build, push, courier, wake, installers |
| `guard/` | The guard daemon and its client |
| `scripts/` | This repository's own checks |
| `deploy/` | A check, run from outside, that the deployed site answers only through its sign-in gate |

The full map, with the files at the root, is in [ARCHITECTURE.md](../../ARCHITECTURE.md).
