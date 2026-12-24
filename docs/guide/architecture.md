# Architecture

For Wideawake 0.2.0. What runs where, and what each part trusts.

```mermaid
flowchart TB
  subgraph mac["Your Mac"]
    subgraph project["Your project's repository"]
      sessions["Claude Code sessions<br/>lead, owners, builders"]
      records["Records<br/>top page, PRDs, briefs"]
      handover["scripts/land, check, status<br/>(hand-over scripts)"]
      main[("main")]
    end
    core["The core, in your home folder<br/>~/.wideawake/versions/X"]
    macside["Mac side<br/>builds the display, courier"]
    guard["Guard daemon<br/>signed ledger"]
    checker["Home base checker<br/>reads only"]
  end
  site["Dashboard site<br/>Worker and D1, behind a sign-in gate"]
  phone["Your phone<br/>the page"]

  sessions -- "ask to land" --> handover
  handover -- "runs only a copy<br/>whose hash matches main" --> core
  core -- "one commit, never pushed" --> main
  records -- "through a project adapter" --> macside
  macside -- "the display" --> site
  site --> phone
  phone -- "signed answers" --> site
  site -- "answers" --> macside
  guard -. "judges main against its ledger<br/>(not yet called by scripts/land)" .-> main
  checker -. "reads the set-up" .-> mac
```

## The parts

**The core** (`core/`). The method as files and scripts. Plain Node, with Node's own modules only, tested with `node:test`. Once installed, a project never runs the core from a clone: its three hand-over scripts (`core/scripts/handover/`) read the version and hash from `main`, copy the installed folder to a private temporary folder, hash the copy with `/sbin/sha256`, and run it only on a match, with a bare environment. Every landing rule is a pure function over git trees (`core/scripts/lib/gate.mjs`); the landing itself (`core/scripts/lib/landing.mjs`) takes a lock, builds the tree that would land, asks the rules, runs the project's check, and commits. An upgrade is first tried in a private temporary repository, with the new version (`core/scripts/lib/trial.mjs`). On any refusal or error a landing puts the repository back as it was. One known fault: a commit that something else makes on `main` while the landing runs is taken off if the landing is refused, and no line says so ([status in full](status.md#not-yet)).

**The home base checker** (`machine/`). `node machine/check.ts` reads the machine list (a file you write, default `/usr/local/etc/wideawake/machine`), the managed settings, the rules page and the launch jobs, and prints one row per thing checked. It never writes, installs, loads, uses the network or opens a key. Its run list is `machine/run-list.md`.

**The dashboard.** Optional. Four parts share one data contract, `format/contract.js`, plain JavaScript with no imports so the same text runs in the browser, the Worker and Node:

- `site/`: a Cloudflare Worker with a D1 store. It serves the phone page (`site/public/`), keeps the display and the answers, and admits only requests that carry the host's sign-in token; a passkey registered from the page signs heavy approvals.
- `mac/`: the Mac side. It builds the display from a project's records through that project's adapter, writes it to a spool, and a courier (`mac/courier/courier`) carries the spool to the site and answers back.
- `format/`: the display format and the rules for fields, ids and hashes.
- `heavy/`: the proof format for approving a heavy action with the passkey, copied byte for byte by projects that check such approvals.

They come as one package, `wideawake` (`package/`), with a command of that name: `build` makes the list, `push` sends it by hand and `keeper` keeps it built. A page that only shows the list needs no courier. [A dashboard of your own](dashboard.md) has the steps.

**The guard** (`guard/`). Optional. A daemon that handles landing requests in its own repository, checks each against an append-only signed ledger, signs and appends a line or writes a signed refusal, and pushes a signed copy of `main` and the ledger to a forge with its own app credentials. It is meant to make a `main` that moved without a landing visible. It records landings; it does not authenticate them: a request carries nothing that shows it came through `scripts/land`, so anything running as you can have a commit of its own recorded, and a `main` moved that way raises no alarm. **Not yet:** `scripts/land` does not send it landing requests, so today it would treat a core landing like any other move of `main`.

**Adapters** (`adapters/`). An adapter reads one project's records and turns them into the neutral display format. Nothing else in the repository knows any project. Today there is one: `adapters/records/` reads any project that keeps the core's records, through the core's own readers, and knows none by name; the local preview, `scripts/preview <folder>`, uses it, and so can a dashboard of your own, through `wideawake/records`: [step 8 of answering from your phone](answering.md#8-say-which-questions-the-phone-may-answer) has the few lines. Its part for answers is built, not walked on a real Mac and not offered yet. `examples/adapters/tea-stand/` is a made-up example of an adapter for one project.

## What each part trusts

| Part | Trusts | Does not trust |
|---|---|---|
| The landing | `main`'s project file and records; the installed core whose hash `main` pins | The branch's own copy of the rules; any trailer on a branch's commits; the environment |
| The hand-over | `/usr/bin/git`, `/sbin/sha256`, the Node path `fetch` recorded | `PATH`, git configuration, the installed folder until its copy hashes right |
| The site | The sign-in gate's signed token; signatures by keys the page registered | Anything in a request body until the contract's checks pass |
| The project's adapter, on the Mac | An answer's signature, checked by the shared contract against the project's list of keys: a file on the Mac that only the administrator writes, or, in a project with a key file of its own, one on `main` | An answer the site holds, until its signature checks |
| The guard | Its own key and ledger; any well-formed landing request that starts from the ledger's head | `main` until it matches the ledger |

## Known limits

These are by design in this version, not holes:

- The core in your home folder (`core_from: user`) can be changed by any process running as you. The hash check catches drift; it does not stop it.
- A process running as you can change `.git` and commit to `main` without a landing. The guard never prevents it, and does not show it either if that process asked the guard to record the commit: the guard records landings, it does not authenticate them.
- Where a project keeps its answer keys on `main`, a process that can commit to `main` can add its own key. Where they are in the administrator's file it cannot, but it can change the command that reads them and the landing that uses the answer ([what that leaves open](answering.md#11-what-it-does-not-hold-against)).
- The Mac's token for the dashboard sits in your login keychain, readable without a prompt by any process running as you. With it, that process can do at the site whatever the Mac side does. Chat that reaches the Mac is not authenticated; it is handled as data. [Replacing keys](replacing-keys.md) says how to change it.
- A words trailer is a record, not proof that you said it.
- There is no wall between projects on one Mac beyond what the machine's own settings give.
- Whether gated code depends on `outside` code is caught by review, not by a script.
- A contributor's code runs with your rights if you run it. Run it only on the CI runner, or under a separate user or in a virtual machine, until you have read the whole diff (see [CONTRIBUTING.md](../../CONTRIBUTING.md)).

## Built, and designed only

| Built | Designed, not built |
|---|---|
| The core's seven landing forms, `check`, `status`, `fetch`, `init`, `plan-upgrade`; the [`system` form](system-install.md) of the core, installed at the admin login by a fixed, root-owned installer (from 0.2.0; nobody has installed with it by hand on a real Mac yet), for developers only | A landing that moves a project onto the `system` form |
| The home base checker | One command for the method itself (`init`, `fetch`, `land`); the dashboard's package has a command `wideawake` |
| The dashboard: [a read-only page of your own](dashboard.md), whose online steps nobody has walked yet; several projects on one site, with no steps for you yet; a records adapter for any project, which the local read-only preview uses too; answering from the phone on your own project, not walked on a real Mac and not offered yet | A hosted dashboard for others |
| The guard, not yet called by `scripts/land` | Linux or Windows |
