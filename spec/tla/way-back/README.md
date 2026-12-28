# A kept stake lock and the entry sent under it

Kanban #7814. `page` = `src/arena-ui/index.html`, `lock` = `packages/arena-client/src/page-lock.js`, `press` = `packages/arena-client/src/kept-press.js`. `COVERS` names the mirrored code and the commit it was read at.

A player's stake is locked and the page is gone before the entry went out. The round's address is opened again, in the same tab or in a second one.
One round, one player, two tabs over one storage, at most two presses, one lost post and one or two reloads. A tab may be reloaded at every wait.

## The rule

The record of the press is kept with the lock's own record, from the intent on, before any sats move. Opening the address again looks at every kept lock of the round,
makes no new one, and goes on with the kept press. A join that has ended goes on with the next kept lock of the round, whichever press it came from. An entry's bytes are written into the lock's record in one step under a browser lock before the first post.
From then on every tab sends those bytes and no others. An entry is named only on the very lock it was made for: after a refusal the record may hold a newer one.

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `OneEntryALock` | Two different entries are never sent for one lock. | the player: the seats take one, and it may be the wrong one |
| `OneLockAPress` | One press never locks two stakes, and no lock is made without a press. | the player: a second stake |
| `OnlyWhatWasPressed` | No entry goes out whose choice is not the one of a press. | the player: a stake on a choice they never made |
| `NoLie` | "Nothing was locked" is never said while an open lock of the round was not named to the player. | the player: they pay again |
| `OnItsOwnLock` | The entry kept in a lock's record names that very lock. | the player: the newer lock backs nothing |
| `KnowsItsPress` | Every kept lock knows the press it was made for. | the player: told instead of entered |
| `EnteredOrTold` | Every lock is in the end entered, refused by the guardians, or told to the player. | the player: a stake they do not hear of |

## Scenarios

| Files | What they show |
|---|---|
| `G1` to `G5` | the rule: one press, two presses on one record, two orders with a record each; `_ends` checks `EnteredOrTold` |
| `*_reached_*` | the partner that must fail: two tabs send the same entry, a reload alone brings the entry in, a second order is entered after a reload |
| `B1` to `B3` | the page before #7814: an entry nobody chose, a second lock for a second order, two entries for one lock. Only a run named its entry before the post, the other ways did not: `Naming` is "no" |
| `X1` to `X9` | the rule with one part missing: the browser lock, the bytes, the name, the look at every order, a hand-over nobody can find again counted as none, no new lock on a reload, the check that it is the same lock, the press, the look at the other locks |

Bounds: `G3` has one reload, `G4` one reload and no lost post, `G5` one tab, so that each stays near a minute. Two tabs with two reloads and a lost post are checked by `G1` and `G2`. Two orders in two tabs both end well too: `G5` with `Tabs = {1, 2}`, `MaxReload = 1` and `MaxDrop = 0` holds in 1,265,170 states. It took 441 s, so it is no scenario here.

## Action to code

| In the model | Code | What is mirrored |
|---|---|---|
| `Press`, `Look` | page `joinNamedRound`, `joinPress` | a press takes its own record; what is kept under its key is read |
| `Open`, `Find` | page `joinNamedRound` (`noPress`), press `openLocks`, lock `keptLocks` | no press: the kept locks of the round are looked for |
| `Intent`, `Submit`, `Save` | lock `keptLockStake`, `saveLock` | the intent before the lock client is asked, the submission, the record; one browser lock a record, refused and never waited for |
| `Ask` | lock `keptLockStake` (`pending`), `lockSubmittedBy` | an intent a closed page left: an Arena lock's submission cannot be found again, so nobody can tell whether it holds sats |
| `More` | page `otherKeptLocks`, when a join has ended | the next kept lock of the round, each once a page |
| `Fed` | lock `reconcileKeptLock` | a submitted lock is read in the federation |
| `Build`, `Bind`, `Write` | page `newEntry`, press `takePress`, `entryToSend`, lock `bindLockEntry`, `onLockRecord` | the newest press goes on the record; the entry's bytes are written there in one step, on the very lock they were made for, before the post |
| `Seats` | lock `releaseUntakenEntry` (a run played in this page: only its entry's name is kept) | a named entry no seat holds is let go of (#1254, #1839) |
| `Post`, `Answer`, `Arrive`, `Drop` | `submitPick`, `client.join` | a post, its answer, a post that arrives after its tab is gone, a post that is lost |

## Left out, by name

- A press the seats refused (`press.over`, page `seatsSaid`): it is told and nothing is sent for its lock again. That takes sends away and adds none.
- The payout, the refund after the lock's expiry and the unentered return: `told` stands for "the player reads that the stake is locked and when it comes back".
- An order's own end and a run's last joining tick: both are the `Close` of the entry, seen by the page before a post.
- The storage taking no write: the join stops before any sats move (#1162).
- A lock from before this rule has no press on its record. `Build` tells the player; that a run goes on is a test, not a scenario.
- A browser without `navigator.locks`: `X1` is that browser.
- The other writes of a lock's record (accepted, committed) carry on the name they read. Two processes writing within the same millisecond are not modelled.
- Several seats: `held` is what the seats settle on, one entry a lock (#1489).
