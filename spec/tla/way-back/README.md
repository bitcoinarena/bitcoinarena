# A kept stake lock and the entry sent under it

Kanban #7814. `page` = `src/arena-ui/index.html`, `lock` = `packages/arena-client/src/page-lock.js`, `press` = `packages/arena-client/src/kept-press.js`. `COVERS` names the mirrored code and the commit it was read at.

A player's stake is locked and the page is gone before the entry went out. The round's address is opened again, in the same tab or in a second one.
One round, one player, two tabs over one storage, at most two presses, one lost post and one or two reloads. A tab may be reloaded at every wait.

## The rule

The record of the press is kept with the lock's own record, from the intent on, before any sats move. Opening the address again looks at every kept lock of the round,
makes no new one, and goes on with the kept press. A join that has ended goes on with the next kept lock of the round, whichever press it came from. An entry's bytes are written into the lock's record in one step under a browser lock before the first post.
From then on every tab sends those bytes and no others, and nobody lets go of them, with one exception: a run's bytes in a day round or a late-join round name the tick it joins at, and a seat takes them as a new entry until 10 s after that.
Once that is past, and every seat then asked says that it has none, the run goes in at the round's tick of now with the same lock. There is no choice of the player in a run. An entry is named only on the very lock it was made for: after a refusal the record may hold a newer one,
and a tab may still hold the entry it read with the older one. A refusal by every seat ends the press of the entry they refused, not of a newer lock.
A lock read "not stored" a few times is called refused and a press may lock anew (#1584), but the guardians may accept it later: it still counts when the page is asked whether anything was locked.

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `OneEntryALock` | Two different entries are never sent for one lock, unless no seat has one of them and none can take it any more. | the player: the seats take one, and it may be the wrong one |
| `OneLockAPress` | One press never locks two stakes, and no lock is made without a press. | the player: a second stake |
| `OnlyWhatWasPressed` | No entry goes out whose choice is not the one of a press. | the player: a stake on a choice they never made |
| `NoLie` | "Nothing was locked" is never said while an open lock of the round was not named to the player. | the player: they pay again |
| `OnItsOwnLock` | The entry kept in a lock's record names that very lock. | the player: the newer lock backs nothing |
| `OverIsItsOwn` | A press is called over only when its own lock was refused. | the player: a choice that could still go in is not sent |
| `KnowsItsPress` | Every kept lock knows the press it was made for. | the player: told instead of entered |
| `EnteredOrTold` | Every lock is in the end entered, refused by the guardians, or told to the player. | the player: a stake they do not hear of |

## Scenarios

| Files | What they show |
|---|---|
| `G1` to `G5` | the rule: one press, two presses on one record, two orders with a record each; `_ends` checks `EnteredOrTold` |
| `G6` | the same with a lock the page read as "not stored" while it was on its way |
| `G7` | the same with a run whose entry runs out of time |
| `*_reached_*` | the partner that must fail: two tabs send the same entry, a reload alone brings the entry in, a second order is entered after a reload, a lock called refused is accepted while a newer one is entered, a run made again is entered |
| `B1` to `B3` | the page before #7814: an entry nobody chose, a second lock for a second order, two entries for one lock. Only a run named its entry before the post, the other ways did not: `Naming` is "no" |
| `X1` to `X14` | the rule with one part missing: the browser lock, the bytes, the name, the look at every order, a hand-over nobody can find again counted as none, no new lock on a reload, the check that it is the same lock, the press, the look at the other locks, the entry's own lock compared beside the tab's, the kept bytes held on to, the look at a slow lock, the refusal tied to its entry, the late run told apart before the seats are asked |

Bounds: `G3` has one reload, `G4` one reload and no lost post, `G5` one tab, so that each stays near a minute. Two tabs with two reloads and a lost post are checked by `G1` and `G2`. Two orders in two tabs both end well too: `G5` with `Tabs = {1, 2}`, `MaxReload = 1` and `MaxDrop = 0` holds in 1,265,170 states. It took 441 s, so it is no scenario here.

## Action to code

| In the model | Code | What is mirrored |
|---|---|---|
| `Press`, `Look` | page `joinNamedRound`, `joinPress` | a press takes its own record; what is kept under its key is read |
| `Open`, `Find` | page `joinNamedRound` (`noPress`), press `openLocks`, lock `keptLocks` | no press: the kept locks of the round are looked for |
| `Intent`, `Submit`, `Save` | lock `keptLockStake`, `saveLock` | the intent before the lock client is asked, the submission, the record; one browser lock a record, refused and never waited for |
| `Ask` | lock `keptLockStake` (`pending`), `lockSubmittedBy` | an intent a closed page left: an Arena lock's submission cannot be found again, so nobody can tell whether it holds sats |
| `More` | page `otherKeptLocks`, when a join has ended | the next kept lock of the round, each once a page |
| `Fed` | lock `reconcileKeptLock` | a submitted lock is read in the federation; the record is read again here, later than the press and the entry on it. With `Slow`, a lock on its way is called refused |
| `aside` | lock `keptLocks` (state 'refused' and `arena.lock.orphan.*`), press `stakeWords` | the locks called refused that the guardians may still accept |
| `Build`, `Bind`, `Write` | page `newEntry`, press `takePress`, `entryToSend`, lock `bindLockEntry`, `onLockRecord` | the newest press goes on the record; the entry's bytes are written there in one step, on the very lock they were made for, before the post |
| `Seats`, `Free` | lock `releaseUntakenEntry` (a run played in this page: only its entry's name is kept) | a named entry no seat holds is let go of (#1254, #1839); one whose bytes are kept is only when it is a run out of time |
| `Lapse`, `late` | `runJoinPast` in `packages/arena-client/src/late-join.js`, press `runTooLate`, page `goesOnWith` and `askedAt` | the join tick of a run is past, with the seats' slack and 5 s for clocks that differ |
| `Answer` with `over` | page `seatsSaid`, press `pressRefused` | every seat refused the entry: the press of that very entry is over |
| `Post`, `Answer`, `Arrive`, `Drop` | `submitPick`, `client.join` | a post, its answer, a post that arrives after its tab is gone, a post that is lost |

## Left out, by name

- What the page does with a press that is over: it is told and nothing is sent for its lock again. That takes sends away and adds none.
- With `Slow`, `EnteredOrTold` is not checked: a press that locks anew over a lock called refused does not say so. That lock is refunded after its expiry like any other (#2460), and is told when the round is opened again.
- The payout, the refund after the lock's expiry and the unentered return: `told` stands for "the player reads that the stake is locked and when it comes back".
- An order's own end: it is the `Close` of the entry, seen by the page before a post.
- A player's clock more than 5 s fast against the seats' after the page has set it by theirs: a run could be called late too early. The seats are still asked first, and one that has the entry keeps it named.
- The storage taking no write: the join stops before any sats move (#1162).
- A lock from before this rule has no press on its record. `Build` tells the player; that a run goes on is a test, not a scenario.
- A browser without `navigator.locks`: `X1` is that browser.
- The other writes of a lock's record (accepted, committed) carry on the name they read. Two processes writing within the same millisecond are not modelled.
- Several seats: `held` is what the seats settle on, one entry a lock (#1489).
