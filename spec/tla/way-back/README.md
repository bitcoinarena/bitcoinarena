# A kept stake lock and the entry sent under it

Kanban #7814. `page` = `src/arena-ui/index.html`, `lock` = `packages/arena-client/src/page-lock.js`, `press` = `packages/arena-client/src/kept-press.js`. `COVERS` names the mirrored code and the commit it was read at.

A player's stake is locked and the page is gone before the entry went out. The round's address is opened again, in the same tab or in a second one.
One round, one player, two tabs over one storage, at most two presses, one lost post and one or two reloads. A tab may be reloaded at every wait.

## The rule

The record of the press is kept with the lock's own record, from the intent on, before any sats move. Opening the address again looks at every kept lock of the round,
makes no new one, and goes on with the kept press. A join that has ended goes on with the next kept lock of the round, whichever press it came from. An entry's bytes are written into the lock's record in one step under a browser lock before the first post.
From then on every tab sends those bytes and no others, and nobody lets go of them. An entry is named only on the very lock it was made for: after a refusal the record may hold a newer one,
and a tab may still hold the entry it read with the older one. A refusal by every seat ends the press of the entry they refused, not of a newer lock.
The browser lock is the round's: one for all its order numbers. The guardians' answers are written on the record as it is then, not as it was read before they were asked.

A page may close while its lock is handed over. The next page asks that player's wallet and the guardians without the browser lock, and writes their answer inside it, on that very try:
- held: the join goes on with that lock and the press it was made for;
- refused by the guardians' own word: nothing is locked, and the same key may lock again. A lock read "not stored" is not refused;
- no answer yet: it is asked again another time;
- nobody can tell: that key never pays for the round again.

No stake is made beside one that is not settled. After ten minutes such a stake shuts out no further order, which has its own number and key.
An order that went in shuts out none either, but the player reads so once before a further stake is locked.

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `OneEntryALock` | Two different entries are never sent for one lock. | the player: the seats take one, and it may be the wrong one |
| `OneLockAPress` | One press never locks two stakes, and no lock is made without a press. | the player: a second stake |
| `OneStakeAKey` | A key locks a second time only after the guardians refused its first lock. | the player: two stakes, one of them for nothing |
| `NotBeside` | No stake is made beside one that is not settled and whose time is not over. | the player: a second stake |
| `KeptAsSent` | An entry that was sent stays the one kept in its lock's record. | the player: another entry is sent for the same lock |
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
| `G6` | two presses and a page that closes while its lock is handed over: the next page takes that lock up |
| `G7` | an order that never settles: after its time another order goes in beside it, before that none does |
| `*_reached_*` | the partner that must fail: two tabs send the same entry, a reload alone brings the entry in, a second order is entered after a reload, a lock that was taken up is entered, an order is shut out, an order goes in after the first one's time, a press comes while another order is in |
| `B1` to `B3` | the page before #7814: an entry nobody chose, a second lock for a second order, two entries for one lock. Only a run named its entry before the post, the other ways did not: `Naming` is "no" |
| `X1` to `X18` | the rule with one part missing: the browser lock, the bytes, the name, the look at every order, a hand-over nobody can find again counted as none, no new lock on a reload, the check that it is the same lock, the press, the look at the other locks, the entry's own lock compared beside the tab's, the kept bytes held on to, "not stored" taken for no answer, the refusal tied to its entry, the look at the other orders, the same look inside the browser lock, the guardians' yes on the record as it is, the press of a lock that is taken up, the look at the record before its answer is written |

Bounds: `G3` has one reload, `G4` one reload and no lost post, `G5` one tab, so that each stays near a minute. Two tabs with two reloads and a lost post are checked by `G1` and `G2`. Two orders in two tabs both end well too: `G5` with `Tabs = {1, 2}`, `MaxReload = 1` and `MaxDrop = 0` holds in 153,860 states. It takes a little over a minute, so it is no scenario here.

That a reloaded tab opens its round again is taken as given here (the fairness of `Open`). It was not so for a game that runs in its frame: the address had lost the round, and the page opened at the lobby, where nobody looked. A browser showed it, no run of this model could. The lobby looks for it since then (`window.ARENA_STAKES_ON`), for a round this tab or this browser still has the game's handoff of.

## Action to code

| In the model | Code | What is mirrored |
|---|---|---|
| `Press`, `Look` | page `joinNamedRound`, `joinPress` | a press takes its own record; what is kept under its key is read |
| `Open`, `Find` | page `joinNamedRound` (`noPress`), `window.ARENA_STAKES`, `stakes.js` `stakesOf`, lock `keptLocks`; from the lobby `window.ARENA_STAKES_ON` | no press: the kept locks of the round are looked for |
| `Intent`, `Submit`, `Save` | lock `keptLockStake`, `saveLock` | the intent before the lock client is asked, the submission, the record; one browser lock a round. The other orders are looked at inside it (`stakesOf`, `blocks`, and `second` for one that is in: `SaidFirst`) |
| `Ask`, `Settle` | lock `takeUpStake`, `earlierStakeAt`, `unnamedStake`, `keepHeldLock` | an intent a closed page left: asked without the browser lock, the answer written inside it on the same try |
| `Late` | `stakes.js` `STAKE_FIND_MS` | a stake that is not settled ten minutes after its press shuts out no further order. The model has no clock: it may happen at any moment |
| `Yes` | lock `settleLock` | the guardians' yes, written on the record as it is then |
| `More` | page `otherKeptLocks`, when a join has ended | the next kept lock of the round, each once a page |
| `Fed` | lock `reconcileKeptLock` | a submitted lock is read in the federation; the record is read again here, later than the press and the entry on it. No answer in its time: told, asked again another time |
| `Build`, `Bind`, `Write` | page `newEntry`, press `entryToSend`, lock `bindLockEntry`, `onLockRecord` | the newest press goes on the record; the entry's bytes are written there in one step, on the very lock they were made for, before the post |
| `Seats` | none any more | a named entry no seat holds was let go of (#1254, #1839). The bytes of every entry are kept now, so none is: `Releases` is "FALSE" in the rule |
| `Answer` with `over` | page `seatsSaid`, press `pressRefused` | every seat refused the entry: the press of that very entry is over. One sent again is over only when every seat asked says it does not hold it |
| `Post`, `Answer`, `Arrive`, `Drop` | `submitPick`, `client.join` | a post, its answer, a post that arrives after its tab is gone, a post that is lost |

## Left out, by name

- What the page does with a press that is over: it is told and nothing is sent for its lock again. That takes sends away and adds none.
- The payout, the refund after the lock's expiry and the unentered return: `told` stands for "the player reads that the stake is locked and when it comes back".
- A run made again for the same lock, at a later tick, once every seat asked says it has none. It is not built: a node that was not asked, a device clock or a post on its way can each bring the first entry in after all,
  the wallet frame signs one entry a ticket, and the one round whose runs start all day (a day round) takes no stake. So a kept run goes out as it is, and one the seats no longer take is told.
- The commit of a lock is noted only on the record of that very lock (`markLockCommitted` compares the outpoint, and a page notes it in its turn: `seatCommittedLock`). Tests, not a scenario.
- An order's own end and a run's last joining tick: both are the `Close` of the entry, seen by the page before a post.
- The storage taking no write: the join stops before any sats move (#1162).
- A lock from before this rule has no press on its record. `Build` tells the player; that a run goes on is a test, not a scenario.
- A browser without `navigator.locks`: `X1` is that browser.
- The sweep of old keys (`dropOldPresses`) and the notes of a player's signature on the record: each is one step under the round's browser lock (`onLockRecord`). Tests, not a scenario.
- Whether the player has read of an earlier stake (`told`). The refusal that says it first is mirrored (`SaidFirst`), and any press may get it, so the model has every order of refusals the page has and more.
  A refusal takes a lock away and adds none. That the sentence is said, and once, is a test (`order-word-7814`).
- An order the page gave up as not placed (`givenUp`, `giveUpOrder`). Nobody sends it again, which takes sends away. It shuts out no further order once its cancel has ended: that is `Late`, which may come at any
  moment and leaves the sends in, so `G7` allows more than the page does. The seats' yes to it is not noted (`markLockCommitted`): the model notes it, and its cancel is tested.
- An intent an older page called failed. It counts as one that nobody has settled and is asked like any other (`Ask`, `Settle`); taken for none it would be `X5`. What proves that nothing of it went out is in `askOldFailed`, by tests.
- A record whose amount cannot be read, and one that names another wallet or none: nobody sends for it. Tests, not a scenario.
- Several seats: `held` is what the seats settle on, one entry a lock (#1489).
