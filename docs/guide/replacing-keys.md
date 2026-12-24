# Replacing keys

There are two cases, and they go in opposite orders.

- **A key may have been seen by someone it was not meant for, or was on a device that is lost.** Revoke the old key at once, before anything else, and accept that the dashboard or the guard stops until the new key works. Nothing is lost by the pause: the work and its records are on `main`, and anything waiting on you waits a little longer. Then replace the key, then check what was done since it may have been seen.
- **A planned change**, such as a person who no longer needs access or a key you simply want to renew. Replace first, then remove the old key, so nothing stops.

Each section below says what "revoke at once" means for that key, and what to look at afterwards.

The core itself has no key. Every key below belongs to the optional dashboard or the optional guard. No step here asks a session to type, print or store a key: you do each one yourself.

| Key | Where it lives | Who can use it |
|---|---|---|
| The Mac's token for the dashboard (a key id and a secret) | Made at the host's sign-in gate; kept in your login keychain | Any process running as you, without a prompt (see [the threat model](../design/threat-model.md)) |
| Your passkey | Your phone, and any password manager it syncs to | You |
| The answer key: the passkey's public half | A setting of the site, and the project's key file on `main` | Public by nature; what matters is which key is listed |
| The guard's signing key | The guard's own folder, readable only by the guard's user | The guard |
| The guard's app key at the forge | Given to the guard when it is installed | The guard, to push its copy of `main` and the ledger |
| Your own sign-in at the host, and its deploy access | The host's account | You |

## The Mac's token for the dashboard

**Revoke at once:** at the host, revoke the token, or remove it from the gate's rule for the Mac. A sign-in the gate has already given stays good at the site until it expires, so to cut the Mac off at once, also deploy the site with the Mac's routes off. The page then stops updating, and answers stop reaching the Mac, until the new token is in place.

To replace it:

1. At the host's sign-in gate, make a new service token for the Mac.
2. Add the new token to the gate's rule for the Mac.
3. At your next deploy of the site, set the Mac's key id setting to the new token's id, and switch the Mac's routes back on if you switched them off. Until step 4 is done, the courier's runs are refused, so do it straight after.
4. On the Mac, run `mac/keychain-prompt` and type the new key id and secret at its two prompts. It deletes the old keychain items before it stores the new ones.

   That is the command where the courier's settings file has a `host=` line, also where the project stands in a machine list for another reason. Where the settings file has a `list=` line, the courier reads two items of each project's own. Run the command with the project's id and the path that the `list=` line names instead, here `shop` and `/usr/local/etc/wideawake/machine`:

   ```bash
   mac/keychain-prompt --project shop --list /usr/local/etc/wideawake/machine
   ```

   **The list decides where the key is sent.** The programs send it to the site the list names. So a list that sessions can write lets a session send the key to another site; a list owned by root, in a folder sessions cannot write, and neither can they write any folder above it, does not. Any program of your user can read the keychain item itself anyway, as [the threat model](../design/threat-model.md) says. Before it asks, the command names the project's page. If that is not your page, type nothing.
5. Check that the courier's next run reaches the site.
6. For a planned change, revoke the old token at the host now.

**Afterwards:** whoever held the token could change what the page showed, read chat, answers and heavy approvals, post chat replies as if from the lead, settle items, and post receipts for chat, answers and heavy approvals, so the page could show something as landed or refused when it was not. Compare what the page shows, and any item marked as landed or answered since, with the record on `main`; the record is what counts.

## Your passkey and the answer key

**If you set the phone up by [answering from your phone](answering.md), your list of keys is not in the repository.** It is a file on your Mac that only the administrator can write: follow [step 12 of that page](answering.md#12-replace-a-key-or-a-lost-phone-account-admin), not the steps below. They are for a project whose key list is a file on its `main`.

**Revoke at once:** switch answers off at the site at a deploy. The site then stores no answer and no heavy approval, under any key. To end the key on the Mac's side as well, in a landing with your words give its entry in the project's key file an end day (`until`) of today. If the key was first used today, that makes the whole key file count as no key, which in a revoke does no harm: every answer is refused until a new entry lands. Heavy approvals follow the same key file.

The end day does not stop everything on the Mac's side. A timed session that began before the end day under the old key can still have its answers counted there for up to twelve hours. An answer from a session switched to stay on does not count today, because answers given with the check off are not counted. If the phone is lost, keep answers off at the site until the site holds the new key: that stops both.

To replace it:

1. At a deploy, switch the site to registration. Answers are off while it is in registration.
2. Register a new passkey from the page on your phone.
3. On the Mac, once the courier has run, `node mac/wideawake.ts answer-key` checks the pending key's fingerprint and prints the new key's one-line setting and its key file entry. Compare the fingerprint with the one the phone shows. The phone also speaks of a code to type in: no installer asks for it here.
4. In a landing with your words, add the new entry to the project's key file and give the old entry an end day (`until`) equal to the new entry's first day (`from`), unless you already ended it. If any two entries overlap, the whole key file counts as no key, and every answer is refused until that is put right.
5. At the next deploy, set the site's answer key to the printed line, switch registration off and switch answers back on. Do this after the landing: the Mac reads the key file from `main`, so an answer given before the landing is refused.
6. Remove the old passkey from the phone or its password manager.

From the new entry's first day, an answer from a session started on or after that day counts only under the new key.

**Afterwards:** look at every landing since the key may have been seen that carries words from a dashboard answer or a heavy approval, and confirm each was yours.

## The guard's signing key

**Revoke at once:** an administrator stops the guard's daemon (`launchctl bootout system/<the guard's label>`, as the installer does), so it signs nothing more. Landings carry on: `scripts/land` does not call the guard yet. When the guard starts again, it sees that `main` has moved past its ledger.

To replace it, an administrator runs the guard's installer with `--recover` (`mac/install/guard-install`). It asks for the reviewed code's hash, which ledger to start from and a floor (the lowest ledger line the recovered ledger must reach), and asks for yes twice; the usage is at the top of the installer. As the guard's user, it makes a new key, moves the old one aside, pins the new public half beside the earlier ones, and adds a key line to the ledger. After that line, the ledger accepts new lines only under the new key. Earlier public keys stay pinned, because the ledger's older lines are checked with them. Recovery fetches the forge's copy with the guard's app key, so if that key must go too, recover first. The dashboard does not check the guard's key yet; keep the fingerprint the installer printed.

**Afterwards:** read the ledger's lines since the key may have been seen, and confirm each landing is one you know.

## The guard's app key at the forge

The forge is the code host where the guard keeps its copy.

**Revoke at once:** delete the key at the forge. The guard's pushes then fail until it has a new key; its own ledger on the Mac carries on. If the signing key must be replaced too, run `--recover` first (above), because recovery needs this key.

There is no command to replace this key yet. The installer takes it only on a first install, will not run over an installed guard, and installing again starts a new signing key and a new ledger.

**Afterwards:** look at what was pushed to the guard's copy at the forge since the key may have been seen, and compare it with the ledger on the Mac.

## Your own sign-in at the host

Change it at the host, by the host's own steps; if it may have been seen, do that first and end its open sessions there. A deploy of the site uses that access; nothing in this repository keeps a copy. **Afterwards:** check the host's record of deploys and setting changes since then.
