# Security

Wideawake exists to keep agent sessions inside rules you set. A way around those rules is a security hole, and we want to hear about it privately first.

## What counts

Anything that lets a session, a file, a web page or a tool:

- act as the principal, or make a landing count words the principal did not give;
- move `main` past `scripts/land`'s rules;
- change the rules, settings or hooks it runs under;
- run code other than the hash-checked core a project pins;
- cross from one project into another where the machine's settings say it may not;
- reach a key, a token or a password;
- make the dashboard accept an answer that was not signed on the principal's device.

## How to report

Use GitHub's private vulnerability reporting on this repository: open the **Security and quality** tab (under the three-dot menu if it is not shown), then **Report a vulnerability**. The report goes to the maintainer, not to a public issue.

Please include the version (`VERSION`), what you did, what happened, and what you expected. Do not open a public issue for a hole.

## What happens next

Reports are read as time allows. Replies come from the maintainer in person, in batches, so expect days, not hours. A fix lands as a patch release, with its change log entry crediting you if you wish.

## Which versions get fixes

Before 1.0, only the latest minor version.

| Version | Fixes |
|---|---|
| 0.2.x | Yes |
| 0.1.x | No: move to 0.2.0 |

## Known limits, which are not holes

These are written into the design of this version:

- **The `user` form is a drift check, not a wall.** The core in your home folder can be changed by any process running as you; the hand-over's hash check notices, it does not prevent.
- **A process running as you can change `.git`** and commit to `main` without a landing. The guard never prevents it.
- **The guard records landings; it does not authenticate them.** A process running as you can ask the guard to record a commit of its own, as `land` would, and a `main` moved that way raises no alarm. The guard shows only a `main` that moved without asking it. It is not yet called by `land` either.
- **Signed answers do not hold against a process that runs as you.** Where a project keeps its answer keys on `main`, a process that can commit to `main` can add its own. Where they are in a file that only an administrator can write, it cannot, but it can change the command that reads them and the landing that uses the answer. Answering from the phone is not offered yet.
- **The Mac's token for the dashboard can be read by any process running as you,** without a prompt. With it, that process can do at the site whatever the Mac side does: replace the display, read chat and answers, post chat replies that appear to come from the lead, settle items, and post receipts that are not true. A heavy card's heading and option labels are not covered by the passkey's signature; its signed lines are, and the Mac checks them. Chat that reaches the Mac is not authenticated, and is handled as data. To replace a key, see [replacing keys](docs/guide/replacing-keys.md).
- **A dated-words line in a landing message is a record, not proof** that the principal said it.
- **No wall between projects on one Mac** beyond what the machine's own settings give.
- **A machine compromised before you set it up** is out of reach of anything here.
- **Gated code depending on `outside` code** is caught by review, not by a script.
- **A contributor's code runs with the rights of whoever runs it.** The maintainer runs it only on the forge's CI runner, or under a separate macOS user or in a virtual machine, until a person has read the whole diff, lock file included ([CONTRIBUTING.md](CONTRIBUTING.md)).

A report that one of these can be crossed in a way the list does not describe is welcome.
