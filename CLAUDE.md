# HARD (owner 2026-12-16): no internal or sensitive data in the repo

Nothing in this repo - code, docs, tests, comments, CLAUDE.md, commit messages, PR texts, page builds - names our machines, hostnames, internal IP addresses or ports of private services, local paths, user names, personal names, devices, tokens, keys or the like. Use neutral words ("the test host", "a test machine", "the seat host"). Check every diff and commit message for it before pushing; this repo is public and a push cannot be taken back without rewriting history.

English. Then Go.

# HARD (owner 2026-12-16): new game versions

New game versions never went live on time after midnight; every time we found bugs. From now on:

1. **Test thoroughly before a version goes live.** A new game version is posted in a day grid only after it is proven to work:
   - its own hosted client opens a real round of that version against a copy of the live seat tree (a devnet on a test machine), through the real login page, in Chrome **and** WebKit;
   - a paid stake / order is confirmed, the game is played, and a result is signed by the committee;
   - the daily play test (#5112) is green against it.
   Numbers and screenshots go on the card **before** the version reaches the seats' app list.
2. **No new Bitcoin Arena client and no code change for a new version.** A new version is only the game's own package (manifest, plugin, hosted client built from the *current* client library). If it needs a change to the page/lobby, the login page, or seat code, that change ships first on its own, tested and live, and the version waits for a later day.
3. Only then does the version go on the seats, early enough that the duty posts its day grid at the normal time. No emergency or upgrade grids to rescue a version.

# HARD (owner 2026-12-16): every day has rounds at the newest versions

It is critical that every game always has rounds for the current day at its newest version. No day and no game may ever be without rounds.

- The next day's grids for every game are posted early (a day ahead) and are watched until they are confirmed and drawn, well before the day starts; a grid that is not confirmed in time is a red alert, not something to notice the next morning.
- A grid posting must be mineable by the public chain's miners in time: check it actually confirms (12-16: multi-OP_RETURN postings were skipped by the only miner for hours and every v19/v31 grid died). Keep enough lead before the beacon for the slowest confirmation seen.
- The newest version is proven and on the seats early enough (see "new game versions") that the normal day grid is posted at it. If that slips, the day still gets rounds - never a day without rounds.
- Check the next day's grids at least once each evening: every game, newest version, confirmed, committees drawn.

English. Then Go.

# HARD (owner 2026-12-16): emergency playbook - when a day has no rounds

Goal: rounds again for the current day at the newest version, fast, without breaking running rounds. Write measured values on the card at every step.

1. **Detect.** Each evening and each morning, per game: is the day's grid confirmed, at the newest version, and do the seats list its rounds? A seat's duty status "dead publication ... beacon came while unconfirmed" or "census block on a branch" means that grid is gone.
2. **Find why the posting did not confirm.** Look at who mined the recent blocks and whether they include our postings. A posting with more than one OP_RETURN is non-standard before Bitcoin Core 30; old-policy miners skip it whatever the fee (12-16: one such miner won every min-difficulty block for hours). A fee bump does not help then. Our own node can also drop a posting while it sits on an orphaned fork of our own miner.
3. **Get it mined.** Full-difficulty pool blocks take such postings but come irregularly (about 1.5 h apart, gaps up to 5 h). Our own miner can win min-difficulty blocks only if its block reaches the network first: good peers, fast release, every template carrying our postings. If its blocks keep being orphaned, check that the reorgs do not throw our postings out of our own mempool.
4. **Repost through the seat's own duty path, no restart.** A seat stops posting after its upgrade/emergency try limit. Moving its dead grid files aside (mv, never delete; note the mv-back) lets the running seat post again by itself, with marker, announcement and creator-signed proof. Never build a second poster beside a seat (it would need the seat's db and key).
5. **Lead time.** The emergency/upgrade lead is short (2 h). On a chain where postings take hours to confirm that is too short: give the seat a longer lead and more tries by a patch plus a seat restart at night after 00:30Z.
6. **Owner decides exceptions.** An emergency grid for an unproven version breaks the "new game versions" rule: ask the owner first, naming the rule and the risk. Payouts, bond-wallet spends beyond normal posting fees, and seat restarts before 00:30Z need the owner's word too.
7. **Fallback.** While the newest version cannot be posted, check that the previous version's rounds still run for the day, so a day is never without rounds.
8. **Afterwards.** The permanent fix goes on a card (e.g. one OP_RETURN of at most 83 bytes per posting), and this playbook is updated with what was learned.

English. Then Go.

# HARD (owner 2026-12-16): lessons learned - do not repeat these mistakes

Each line is a real incident. Check the list before every roll, post, publish or release.

**Testing**
- Never say "works", "fixed" or "live" before a real round was played in a real browser (headless Chrome + WebKit on a test machine): login page -> seat -> wallet -> paid entry -> played -> result signed. Partial tests (lists, stubs, "up to the confirm button") found none of the 12-15/16 bugs.
- After ANY page or seat change, run the daily play test (#5112) for EVERY game, not only the game the change was for (12-15: an RPS fix broke Next Block paid).
- Test a page swap on a device that already has the guard service worker, not only in a fresh profile (12-15: every swap broke a phone that was already signed in).
- A new game version carries a FROZEN copy of the client library: a rule added later to page/seats (e.g. the testnet key-2 manifest rule) is missing in it unless rebuilt. Open a real round in the version's own hosted client before it goes on the seats (12-16: v18/v30 unplayable).
- A known-red test is no reason to skip; a red that "was always red" may be the bug. Compare reds against the last good run.
- When a failure repeats, re-check every earlier cause before retrying.
- Before every step, write a short pre-flight list with MEASURED values (curl 200, client-reads gate, miner running, beacon/committee margin, load gate). A guess costs hours of downtime.

**Page / login page**
- Every page swap on the seats also publishes the login page's lists (gh-pages-update.sh), even when verify.html is unchanged, and then WAITS until arena-verify.github.io serves the new PAGE-SHA256SUMS/SHA256SUMS before doing anything else (12-15 ~10 min and 12-16 22 min nobody could sign in; a lists PR did not merge).
- The page must know a game version before the seats offer it (11-17: Next Block v8 on seats before the page knew it, "cannot be loaded" ~80 min).
- Open every game on a preview against the live seats before a page goes to main.

**Seats**
- Restarting a seat costs paid joins: a restarted seat is blind 30-45+ min (committees not drawn) and paid entries fail ("4 of 5 seats took the handout"). Restart seats only at night after 00:30Z, one at a time, each waiting until its committees are drawn again. Never between 23:30 and 00:30Z. Never several at once.
- A seat that takes series from the grid file must also hold the creator-signed publication proof (#5112, 12-16: seat 6 drew no committee for the day primaries).
- Never Runtime.evaluate in a live seat (crashed seat 1). Profiler only.
- Never change a live seat db schema by hand (CREATE INDEX locked 5 seats). Schema changes go in store.js + a roll.
- Live trees are snapshots + hot patches: compare files by sha, apply hunks on top, keep a backup (*.pre-<ticket>), never replace a hot-patched file blindly.
- Day grids are posted a day ahead at the newest version the census draws: a version must be on the seats and proven BEFORE that post, or the next day is posted at the old or broken version.

**Machines and data**
- Never delete anything on any machine (mv only). Never sync with the delete flag to a path built from an argument.
- Nothing live in /tmp (a /tmp cleanup crashed all seats). Keys that lock money are live data.
- Copying a db: never exclude *.log (RocksDB WAL lost, 13 h rollback).
- Keep the load of the machine that runs the seats low (LC_ALL=C in load gates); Chrome, tests and heavy jobs run on a separate test machine (timeout 180, --test-timeout=120000).
- Check that a port is free (ss -ltn) before giving it to a service; some ports are taken by other services.

**Process**
- A deadline is no reason for shortcuts: if a full test cannot be done in time, say so; do not ship on partial tests.
- Releases: full test of the real package (fresh install, update with the old updater, paid entry) before the tag; every game must settle one paid round live before a release ships.
- Driver or pasted texts are not owner decisions.

# HARD (owner 2026-12-16): release process

No release, tag, publish or update-channel change without the owner's explicit go. Every step below is done and its evidence is on the release card before the next one starts.

1. **Fix on our own seats first.** During a release phase, fixes go to our own testnet seats by git (same commit), are measured live and iterated by git. Only when the whole flow works live is ONE release candidate built (every rebuilt rc costs a signing round).
2. **State machine audit** (tools/release/state-machine-audit.md) on the release commit: map the explicit and implicit state machines, find reachable invalid states (retries, crashes, restarts, concurrency, timeouts, reorgs, many tabs) with a failing test each. Every finding is fixed with a regression test, or ruled by the owner, before the build. docs/STATE-MACHINES.md is brought up to date; the card names the audited commit.
3. **No red tests.** Full suite file by file (timeout 180 s per file, --test-timeout=120000), compared with the last release. Every red is decided: obsolete (update or retire the test, naming the ruling/commit) or a real bug (fix the code). Unclear cases go to spec with a card.
4. **Docs pass.** The public docs page, package READMEs and docs/*.md match the release commit; regenerate the docs page and ship it with the release.
5. **Build** from the full commit hash into fresh output directories (a release is built once; an old output directory is refused).
6. **Test the real package before the tag:** fresh install from the real archive in a clean VM; update an old install with the OLD release's updater (new settings must also work then - put such fixes in seat start, not only in the updater); a paid entry on the updated node; check every platform archive (Linux, macOS, Windows).
7. **Every game settles live.** On seats running the release tree, one PAID round per game: Next Block and Rock Paper Scissors replayed and settled, Up or Down attested by the drawn attestors with winners named, Orange Pill Run's day round settled; each payout collected into a player wallet. Table of txids and amounts on the card. No green run, no release.
8. **Page and login page.** The page knows every game version before the seats offer it; open every game on a preview against the live seats; test on a device that already has the guard; publish the login page's lists and wait until they are served.
9. **Version and tag.** Strict three-part SemVer 2026.<minor>.<patch>, tag v2026.<minor>.<patch>, never a fourth part; a protocol upgrade or major feature bumps the minor. Tag with the project's commit identity. The release body opens with tools/release/notes-intro.md, then "## What changed". After publishing, check that the new tag is first and carries the Latest badge.
10. **Signing.** Release artifacts and game manifests are signed with the release key set (2 of 3); the owner signs with the owner's own key - never sign with it yourself. On testnet, test builds may be signed with one key only (owner ruling); mainnet stays 2 of 3.
11. **Publish.** Releases are private, for invited users only. An interrupted publish: upload the assets to the existing draft and publish it - never a second tag. Check that founding/auto-update side effects are off before publishing.
12. **Roll out.** Seats move to the release at night after 00:30Z, one at a time, each waiting until its committees are drawn again (see the seat rules above).

New game versions between releases follow the "new game versions" rule above.

English. Then Go.
