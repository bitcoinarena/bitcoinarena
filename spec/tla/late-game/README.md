# An installed game asked again while the seat runs

Kanban #7586. `node/` = `packages/arena-node/src/`. `COVERS` names the mirrored code.

A start refuses an installed game that only ran out of time. The seat asks it again in a thread of its own and hosts it when it passes. Between the ask
and the hosting it waits, and meanwhile the automatic update, the owner's install and the owner's removal may touch the same version.

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `P1_NoBadGame` | A version that a check with enough time refuses is never hosted. | every player of the seat's rounds |
| `P2_RefusedStaysRefused` | After such a refusal it is not asked again. | the seat: a hostile version costs it trials for ever |
| `P3_RemovedStaysOff` | What the owner removed is not hosted. | the owner |
| `P4_TakenUp` | A version that was off for time and is hosted now has had its take-up. | the players of rounds the seat judged without the game |
| `P6_NotLostForTime` | A version still being asked again leaves the disk only by the owner's hand. | the owner: the game is gone after the next start too |
| `P7_HostedAtLast` | A good version is hosted at last, or the owner removed it. | the seat's rounds of that game |

## State of the runs

Run on 2026-12-26 with TLC 1.7.4: all eleven as the table says, none at a cap; the largest has 528 states.
The code has changed since only outside the modelled order: `host` is `hostOneMore`, and the walk after a take-up is made once a round of asks.

| Scenario | Expects |
|---|---|
| `G1_good` | the code, a good version: holds |
| `G1_reached_hosted`, `G1_reached_adopted`, `G1_reached_removed` | witnesses fail: it is hosted by the ask, by an install while it is asked again, and removed between check and hosting |
| `B1_bad`, `B1_reached` | the code, a bad version: holds; the witness fails: it is refused |
| `X1_no_recheck` | `P3` fails without the second look at the disk |
| `X2_adopt_without_take_up` | `P4` fails: the code before this change, `adoptPackage` without the take-up |
| `X3_moved_aside` | `P6` fails: the code before this change, a load out of time moved the directory aside |
| `X4_text_decides` | `P2` fails where a refusal's text says that it is one for time |
| `X5_sweep_beside` | holds: the automatic update skips the version only to save the seat's thread a second trial |

## Action to code

| In the model | Code |
|---|---|
| `Ask` | `node/late-games.js` `askAgain`, the start of `fromDisk`'s `ask` |
| `Answer` | `checkApart`, `checkLate`, `node/plugin-package.js` `loadLate` |
| `Host` | the end of `ask`: `removed()`, `host`, `onHosted` |
| `Adopt`, `Adopted` | `node/server.js` `adoptPackage` before and after it awaits `registrationFromPackage`; `sweep` is `autoUpdateSweep`, `owner` is `POST /owner/plugins/install` |
| `Remove` | `removeGame` |

## Bounds and assumptions

- One version, one life of the seat, three times out of time, three acts of the owner. A fair scheduler: a check that is asked often enough has its time.
- `Adopted` finds a removed directory and does not host. In the code only microtasks lie between the write and `hosted.set`, so no request comes between.

## What a start does with a game, and what the late path does

The late path is right when it ends where the start would have ended. In the order of the start; `shared` is one function for both.

| Start | Where | Late path |
|---|---|---|
| read the package and its bodies from disk | `loadInstalled`, `packageAt` | shared, `packageAt` |
| a superseded idle version stays unloaded | `loadInstalled` `keepUnloaded` | not asked: its cores are loaded for the check, and by the seat when a round first needs them |
| check signatures, hashes, the scan; the trial | `loadOne` | shared, in the checking thread. A lingering trial ends the ask, not three waits: the next ask is the retry |
| known parents: the versions checked before it, and the ancestors in the package | `loadInstalled` `parentOf` | the hosted versions, and the ancestors in the package |
| keep the mark of a passed trial | `loadOne` `markTrialPassed` | shared |
| the registration: title, assets, donation set | `registrationFromPackage` | shared, `load: false` |
| a launcher's game before an installed one of the same id | `main.js` | the one hosted first; the other finds it hosted |
| an empty config takes the object of another registration of the same core and config, hosted or not | `hostedPlugins` | shared, `hostOneMore`: donors are the hosted games and all the start was handed (`hosted.handed`) |
| manifest, size, donation set, cores and configs listed, assets, shared world | `hostedPlugins` `hostOne` | shared, `hostOneMore` |
| load each core in its sandbox | `hostOne` `load` | the same `sandboxChecked`, in the checking thread, which ends its core processes before it answers |
| a refusal: the reason in the log, the version left on disk | `main.js`, `hostedPlugins` | the same; for time only it is asked again |
| Next Block's versions named for the practice rule | `noteNextblockGames` | shared |
| the advertisement names what is hosted, or the seat does not start | `advertisedAppsCheck` | a game off for time only is let through and named in the log; an own update keeps naming it for its first asks (`gamesToName`) |
| keep the replay file of each core | `keepReplayCores` | shared |
| round store, order book, ghosts, verifier, settlement, doors | `serve` | they read the live map at each call; `dayKept` is forgotten |
| the price feed's open rounds | `PriceFeed` | `forgetGames` |
| drawn attestors, own sources, the markets' sweep: worked out once | `serve` | an attested game has no core, so it is never off for time |
| the auditors' contracts, the head-to-head rows, the lock-set plan, the listing's kept rounds | `serve` | forgotten, then read as at the start |
| a writer for each configured series | `refuseSeries`, `seriesWriter` | shared, for the series refused at the start |
| the grid file's series; one a day past its last entry only for its settlements | `takeFromGridFile` | shared, for the lines refused at the start |
| installed network packages | `activateInstalledNetworks` | shared |
| the Nostr posts skipped without a game | `nostr` | `forgetSkipped` |
| PRESENT for a round it is seated in | `servesRound` | not signed while the game is off, signed once it is hosted |
| the walk over the ended rounds | `resumeWalk` | shared, once after each round of asks, for its games only |

The owner's install and the automatic update go through `adoptPackage`: `hostOneMore` too, and the same take-up when the version was off for time.

## Not modelled

- The checking thread reading files while an install writes the same bytes again: its hash check may then refuse the version for good. The install
  hosts it, or the next start asks it anew.
- The pauses, and several late games: they are asked one after the other.
- Two starts on one plugins directory: a seat's store is held by one process.
- A checking thread that ends without an answer: it is asked again like one out of time.
- The take-up itself. The walk over the ended rounds (`resumeWalk`, the start's own) runs once after each round of asks, for the games
  hosted in it that are still hosted.
