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

## Not modelled

- The checking thread reading files while an install writes the same bytes again: its hash check may then refuse the version for good. The install
  hosts it, or the next start asks it anew.
- The pauses, and several late games: they are asked one after the other.
- Two starts on one plugins directory: a seat's store is held by one process.
- A checking thread that ends without an answer: it is asked again like one out of time.
- The take-up itself. The walk over the ended rounds (`resumeWalk`, the start's own) runs once after each round of asks, for the games
  hosted in it that are still hosted.
