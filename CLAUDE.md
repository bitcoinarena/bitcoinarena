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
