# The play test

`daily.mjs` plays every game as a player does (headless Chrome, live seats, new wallets) and says whether the games work. This folder is the only copy
(kanban #6079); the files in `packages/arena-node/tools/playtest` only point here.

| File | What it does |
|---|---|
| `playtest-tick.sh` | called by a scheduler every 10 min; reads the environment file, starts `daily.mjs --tick` |
| `daily.mjs` | decides whether a run is due, runs the steps, writes `last.json`, looks again at rounds whose money was not in yet |
| `play-one.mjs`, `play-rps2.mjs` | one step: Next Block, Up or Down, Orange Pill Run / Rock Paper Scissors |
| `play-money.mjs` | opens the wallets of an earlier run again and reads their balance |
| `steer.mjs` | the driven Next Block run: AUTO, ROLL OUT, the arrow keys held; what every seat must hold of it; red after 14 driven runs without a win |
| `line.mjs` | a relay that cuts the browser's connections for real; for `NBCASE=cut` (line gone as the truck delivers) beside `NBCASE=late` (the game's files 25 s late), both by hand with `STEER=1`; each stakes a paid entry and `late` loses it |
| `money.mjs`, `money-read.mjs` | the money rules (pure) / the readings of wallets and seats |
| `test-*.mjs` | unit tests, no browser: `node --test tools/playtest/test-*.mjs` |

## When a paid run is green

The round is FINAL at the seats (5 of them agree), they have settled it, and every player's wallet, read before the stake, after it and after the
settlement, holds what the round must pay:

- **Next Block**: the winner gets his stake back (less the fee) and the losers' stakes; a loser nothing; when nobody won, or alone, the stake less the fee.
- **Rock Paper Scissors**: one wins and one loses, and Paper beats Rock; the winner gets his stake back (less the fee) and the loser's. VOID for both is red.
- **Up or Down**: the attested side gets the value of its shares; what an order did not spend comes back with the fee on it; both payouts together are
  the two stakes less the fee on what was spent.

A wallet shows whole sats, so 1 sat of rounding is allowed, and up to 6 sat for a move of the stake between federations (the run says so when it used it).
A stake of the same run that went to a table he did not play must be back whole.

Money that is wrong is red. Money that is not in yet when the step's time is over makes the step `PENDING-MONEY` with round and entry: not green, not red.
`pending-money.json` keeps it, every tick asks the seats again, and once they have settled the round the wallets are opened again (at most every 20 min,
only while no seat rolls and the load allows it). The verdict goes into `last.json`. Not in after `PLAYTEST_MONEY_MAX_MIN` (180) is red, and the game is
run again like any red one. By hand: `daily.mjs --money`.

The recovery words of such wallets are kept in `PLAYTEST_DIR/pending-money` (readable by the user only), afterwards moved to `done` in it.

## What a line says

Every line ends in one word (`judge.mjs`). **PLAYED**: entered, stake locked (a free game has none), really played, result signed. **PLAYED AND PAID**: and
a winner's wallet, read before and after, holds what the round pays. **LOAD ONLY**: anything less. A PASS always carries its word; VOID, FORFEIT or a missing
result is red. The free day run is signed only after its day ends, so it stays `PENDING` until a tick finds it signed on the seats' final boards
(`pending-day.json`). A summary nobody wrote for an hour means the test stopped.

## The environment file

`~/.config/arena-playtest/env`, or the path in `PLAYTEST_ENV`. Shell syntax, mode 600, never in the repo. Everything has a default.

| Name | Meaning | Default |
|---|---|---|
| `PLAYTEST_DIR` | runs, `state.json`, `last.json`, `tick.log` | `~/arena-playtest` |
| `PLAYTEST_PATH` | folders with `node` (22 or newer), put before the system's | none |
| `PLAYWRIGHT_CORE` | path of playwright-core's `index.mjs` | the installed package |
| `PLAYTEST_LOCK` | lock file, one browser at a time; the same file as any other browser job of the machine | `PLAYTEST_DIR/browser.lock` |
| `PLAYTEST_TIMEOUT_PL` | the script that limits a step's time | `packages/arena-node/tools/canary/canary-timeout.pl` |
| `PLAYTEST_PUSH` | `user@test-host:path` for `last.json`, read by the health watcher | not pushed |
| `PLAYTEST_DASH`, `PLAYTEST_DASH_CMD` | `user@test-host` and the command that takes the progress | no dashboard |
| `PLAYTEST_PRIVATE_HOSTS` | regex of host names never shown on the dashboard | `.internal`, `.local`, `.lan` |
| `PLAYTEST_LOAD_MAX` | no run at this 1-min load or more | 19 |
| `PLAYTEST_BW_CAP` | bytes/s per test page | 300000 |
| `PLAYTEST_FRESH` | players that always make a new wallet | all |
| `PLAYTEST_WALLETS` | stored wallets of the others | `~/.config/arena-playtest/wallets.json` |
| `PLAYTEST_MONEY_MAX_MIN` | a payout later than this is red | 180 |

## A test machine takes the kit from the repo

The folder that runs today stays as it is; it is the way back.

1. Roll `packages/arena-node/tools/health-watcher-playable.mjs` to the host of the health watcher first. An older one reports `PENDING-MONEY` as a failed run
   without a name.
2. Clone the repo on the test machine (the whole tree, `KIT` below) and check out the wanted commit. Run `node --test tools/playtest/test-*.mjs` there.
3. Write the environment file: the lines of the old kit's `env`, and what the old kit had built in: `PLAYTEST_DIR` (the old folder, so state, runs and
   results go on), `PLAYTEST_PATH`, `PLAYWRIGHT_CORE`, `PLAYTEST_LOCK` (the lock the machine's other browser jobs use), `PLAYTEST_PRIVATE_HOSTS`.
4. Wait until no run is going on (`runPid` is not in `state.json`).
5. Copy `playtest.plist.example` to a new file, put the paths in for `KIT` and `DIR`, unload the old job and load the new one (same label, so only one runs):
   `launchctl bootout gui/$(id -u)/io.bitcoinarena.playtest5112`, then `launchctl bootstrap gui/$(id -u) <new file>`. Without launchd: call
   `playtest-tick.sh` every 10 min.
6. Read `tick.log`. The switch is done when one run of every paid game has a `MONEY` line in its `run.log`.

A newer version: wait for the end of a run, check out the new commit in `KIT`. Nothing is edited in `KIT` itself.

**Back:** unload the job and `launchctl bootstrap` the old plist; it starts the old folder's own script with its own `env`. Rounds in
`pending-money.json` are then no longer looked at.
