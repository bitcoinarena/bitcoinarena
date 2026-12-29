# A holder signs the fallback its own pass built

Kanban #7530. `node/` = `packages/arena-node/src/`.

A hold's fallback is signed by the holders of the census key. Each holder builds the fallback's table in every pass of its own
(`node/slash-release-run.js` `fallback`), and the holder whose turn it is asks the others for their signatures. A holder that is asked builds
nothing and reads nothing for the asker: it says yes when the table named is the one its own pass built, in this pass or the one before
(`checkFallback`). A table built at the door would join the losses this seat read before with what it reads now of everything else, which is
a table no single moment gives. A table of the own pass was built whole.

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `P1_YesIsItsLastBuild` | A yes is for the table the holder's last build gave: none after a build that failed or waits. | the harmed players: a table the holder can no longer build is signed |
| `P2_YesIsTwoPassesOld` | That build was in this pass or the one before. | the same |
| `P3_BaseCouldGive` | The threshold is met only for a table that every holder reading at one moment would have built. | the same |
| `P4_NextAskSigns` | Once every holder that answers has built since the last change, the filer's next ask meets the threshold. | the harmed players: the fallback is never signed |
| `P5_Signed` | The fallback is signed. | the same |

## Action to code

| In the model | Code | What is mirrored |
|---|---|---|
| `Begins` | `pass`, `passes++` | a pass begins; the table of the pass before stays at the door |
| `Builds` | `fallback`: `fallbackBuild`, `ownFallback.set`, then `gatherCensusSignature` for the filer | the own table is the one just built; the filer asks at once |
| `Fails` | `fallback`, a build that is not ok or throws; `pass`, a hold this seat cannot build again | no own table, and the reason, until a pass builds one |
| `Skips` | `pass`: the proof cannot be judged now, no census is read, the start is not read whole | the table of the pass before ages |
| `Yes` | `checkFallback` | own table, of this pass or the one before, equal to the one asked for |
| `Changes` | the round's seats, the chain, the holders' peg-ins | the losses, what was paid before, or the carriers change |

`Rule`: `code`, or one fault. `keeps_failed` leaves the table of the pass before after a build that failed; `no_stamp` does not look at the
pass that built the table; `clears_first` takes the table from the door when a pass begins.

## Bounds and assumptions

- Every holder reads the same world, so `P3` holds by construction: a holder's table is the world at its build. Holders that read
  DIFFERENT things for a while (one cannot reach a seat another can) are not modelled. For them the code allows what a door that builds at the
  ask allows with sessions that live two passes longer than their 10 minutes: the moments at which the signing holders built lie that far apart.
- The filer asks all holders at one moment. Its commits are taken within one session.
- `Slips` bounds the builds that fail and the passes that do not come to the bond: with no bound no fallback is signed, under any rule.
- Four holders, one silent, three must sign, stand for 24 with 3 silent and 17. `T3_six` is six with one silent and four, without the liveness.
- A holder that has sent the fallback goes on building it in every pass, and so goes on answering. One whose node has dropped it files it again as that pass builds it.
- ONE bond. Which table of an EARLIER bond of the round counts when this one is built (`paidBefore`) is the model `slash-one-after-other`:
  the one a block has, and while the earlier bond is unspent the later one gets no table.

## Run

The first line of each `.cfg` says what to expect. Run on 2026-12-26 with TLC 1.7.4: 7 of 7 as expected, none at a cap. `T1_code` holds with 10,707
states, `T3_six` with 62,592; the three faults are seen within 1,136 states.

| Scenarios | Expected | Meaning |
|---|---|---|
| `T1_code`, `T3_six` | hold | passes out of step, changes and slips: every yes is of the last own build, and the filer signs |
| `T1_reached`, `T1_reached2` | violate `R_...` | a holder is asked in the middle of its next pass; a holder stands at an older table |
| `T2x_keeps_failed`, `T2x_no_stamp`, `T2x_clears_first` | violate `P1`, `P2`, `P4` | each fault is seen |
