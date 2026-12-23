# The escrow of a slash that paid nobody: held for a proof that would pay

Kanban #6936. Mirrors commit `b46c0fde58`. `tool/` = `packages/arena-node/tools/arbiter.mjs`, `node/` = `packages/arena-node/src/arbiter.js`.

**Not run yet.** The model was written while no run was allowed. Every "holds" and "violates" below is a prediction until TLC has printed it.

A signer may be accused by two proofs. N shows an offence that pays no player: it takes the bond at once. P shows the false result A lost by, and may have to
wait for the round's seats. A is then paid from the escrow N's slash left. Q is a proof against another signer of the same round about the same loss, on its own bond.

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `P1_LossOnce` | A is paid the loss from one of the two escrows at most. | the reserves, and players the escrow then no longer covers |
| `P2_EscrowOnce` | One escrow pays one side. The chain (an output is spent once) and the payout tool (a key pays once) keep this, so it fails only if the state changes whom a spent escrow pays. | the same |
| `P3_NoSlashWaits` | A bond with a proof against it is slashed in the end, whatever P does. | everybody: the accused keeps the bond |
| `P4_HoldEnds` | Every slash's escrow is spent in the end. | the reserves |
| `P5_CompletePaid` | Once a proof that owes A was read complete while its escrow was there, A is paid. | A |
| `P6_PaidOrSaid` | The same, or a row says each pass that an escrow is gone and nobody knows for whom. For the scenarios that lose the state. | A, unseen |

## What the model showed before it ran

Writing down what each step reads and what may change before it writes showed seven faults in `9070d4d613`. All are fixed in the mirrored commit. The scenario
that has the guard taken away again is named where there is one.

1. A slash the mempool dropped stayed "posted"; mined by a peer later, it left A unpaid (`C1x_nocheck`).
2. A peer's block in the middle of a pass let the first slash's escrow go to the reserves (`C1x_norival`).
3. After a lost state a claim did not wait for the slashes not read again (`D1x_noguard`).
4. After a lost state a slash with its escrow unspent was counted before the gone ones (`D1x_ownfirst`).
5. After a lost state a block in the middle of a pass closed the proofs of its bond for good (`D1x_oldscan`).
6. An old copy was recognised only while its slash was in the last blocks (`E1x_lookback`), and only when a proof was listed.
7. A slash sent before a stop was resumed only in its proof's turn (`A1x_inturn`).

## Limits: where a player stays unpaid, or is paid twice

- **L1, gone.** The state is lost after the escrow's spend and before the payout. The chain shows a spent escrow and not for whom. The service counts the players as
  paid, so that nobody is paid twice, and says so each pass. If they were not paid, a person has to pay them.
- **L2, a paying slash every mempool dropped** is not sent again. This is as it was before #6936.
- **L3, gone and unread.** The state is lost, and the proof the escrow paid cannot be read in the very pass that reads another bond's proof. That bond pays the loss again.
  Waiting for the unread proof would let a proof nobody can read hold back every other slash.
- **L4, too old.** The service reads the last 2,100 blocks, about two weeks. A slash older than that is not found again after a lost state. The hold is 30 days.
- **L5, a copy with a refused slash.** The copy holds a slash the mempool refused for six blocks; since then its players were paid from another bond.

## Action to code

| In the model | Code | What is mirrored |
|---|---|---|
| `Begin`, `Checked` | `tool/` `pass`, `checkPosted` | the slashes on the chain are read, and a posted row the chain does not bear out is taken back |
| `Resume...` | `tool/` `resumeKept`, `node/` `resumeSlashIntent`, `resumeIntent` | every recorded slash first: landed, sent again, refused, or its bond taken by another |
| `List`, `Marked` | `tool/` `pass`, `markGone` | the listed proofs not handled, those already on the chain first; once after a start: escrows spent with no stage kept |
| `SlashOn`, `Look` | `tool/` `slashOn`, `handle` up to `coreForRound` | what took the bond, read before any seat is asked |
| `ActFails` | `tool/` `handle`, `readRound`; `proofOf` | too few seats answer (P is kept in `state.waiting`), or no seat hands the proof out (`unread`) |
| `Act` | `tool/` `handle` from the reading on, `payFrom` | what is owed after the earlier rows; `later`, `unsettled`; the claim; or the slash recorded |
| `Send`, `Sent` | `node/` `post`, `tool/` `pass` | sent, then kept as posted |
| `Held` | `tool/` `holdOf`, `node/` `slashHold` | what holds an escrow, and the end of the hold |
| `Pay` | `node/` `payOutSlash` | the stage recorded, the escrow spent, the stage kept, the payout, the end |
| `Stop`, `Lose`, `Keep` | | the service ends at any step; the state file is lost, or an older copy comes back |

`Rule`: `code` is the code. Every other value takes one guard away: `twowrites`, `inturn`, `nocheck`, `norival`, `noguard`, `ownfirst`, `oldscan`, `nomark`, `lookback`, `nolater`,
`noend`. `holdslash` is the design that was not taken: the slash itself waits.

## Bounds and assumptions

- Two bonds, three proofs, one player, one loss, and each escrow covers it.
- One failure, one stop, one dropped slash, one lost state, each only in the scenarios that name it.
- One action is one write or one transaction sent, and each may be followed by a stop. Two loops are one step each: `checkPosted` and `markGone` write row by row in the
  code; the rows are of different bonds, and what a stop leaves undone the next start does again. `payFrom` reads the escrow and writes the claim in one step: only this service spends it.
- 30 days are longer than the few passes a complete proof needs (`Age`), and the service runs at least once in the two weeks after a slash is mined (`LateLoss`).
- A failure is not for ever, but for the puppet's proof. A listed proof stays listed.

## Not modelled

- More players, pro rata payment, several federations, what does not fit and is kept, the peg-in's claim.
- A reorg. An escrow's spend the mempool drops or refuses.
- N waiting for the seats because an earlier proof of the round corrected it. This is as before #6936: a slash then waits for the seats, never for a proof.
- The owner's own spend of the bond, and slashes of older arbiters that name no bond.
- A proof no seat serves any more: after a lost state its slash is not read again.

## Run

`tlc.sh <this folder> [scenario ...]`, or TLC 1.7.4 from this folder: `java -cp tla2tools.jar tlc2.TLC -config A1_stops.cfg SlashEscrow.tla`. The first line of each `.cfg` says what
to expect. Scenarios with the same letter and number have the same constants and differ in `Rule` alone; `_reached` shows that the state the scenario is about occurs.

## Scenarios

The states and steps are added when TLC has run.

| Scenario | Expected | What it is |
|---|---|---|
| `A1_stops` | holds | N's id is the lowest: a stop at any step, a reading or a sending that fails |
| `A1_stops_reached` | violates W_NeverPaidFromHeld | the same constants: the state A1_stops is about is reached |
| `A2_stops_P_first` | holds | the same, P read before N |
| `A2_stops_P_first_reached` | violates W_NeverPaidFromHeld | the same constants: the state A2_stops_P_first is about is reached |
| `A3_stops_Q_first` | holds | the same, the other bond's proof read first |
| `A3_stops_Q_first_reached` | violates W_NeverPaidFromHeld | the same constants: the state A3_stops_Q_first is about is reached |
| `A1x_twowrites` | violates P5_CompletePaid | the claim is not in the same write as P's own row |
| `A1x_inturn` | violates P1_LossOnce | a recorded slash is resumed only when its proof's turn comes |
| `B1_puppet` | holds | P is the accused's own, for a player no seat lists: never complete |
| `B1_puppet_reached` | violates W_NeverHeldToTheEnd | the same constants: the state B1_puppet is about is reached |
| `B1x_holdslash` | violates P3_NoSlashWaits | the slash itself waits for P (the design not taken) |
| `B1x_noend` | violates P4_HoldEnds | the hold has no end |
| `C1_dropped` | holds | our mempool drops N's slash, and a peer may still have it mined |
| `C1_dropped_reached` | violates W_NeverMinedByAPeer | the same constants: the state C1_dropped is about is reached |
| `C1x_nocheck` | violates P5_CompletePaid | a posted slash is not held to the chain |
| `C1x_norival` | violates P5_CompletePaid | two slashes of one bond in the state hold nothing back |
| `D1_lost` | holds | the state file is lost at any step |
| `D1_lost_reached` | violates W_NeverReadAgain | the same constants: the state D1_lost is about is reached |
| `D1x_noguard` | violates P1_LossOnce | a claim on a held escrow does not wait for a slash not read again |
| `D1x_ownfirst` | violates P1_LossOnce | a slash found on the chain, its escrow unspent, is counted before the rest |
| `D1x_oldscan` | violates P4_HoldEnds | a bond spent by a block this pass has not read closes the proof |
| `E1_copy` | holds | an older copy of the state file is put back |
| `E1_copy_reached` | violates W_NeverReadAgain | the same constants: the state E1_copy is about is reached |
| `E1x_nomark` | violates P1_LossOnce | no markGone: an escrow spent by a later state is not seen as such |
| `E1x_lookback` | violates P1_LossOnce | markGone reads only the last blocks, and the held slash is older |
| `E1x_nolater` | violates P1_LossOnce | no `later`: another bond pays before the proofs of the gone escrow are counted |
| `L1_limit_gone_unpaid` | violates P5_CompletePaid | LIMIT: the state is lost between the escrow's spend and the payout. The player counts as paid and is not; only the alert says so |
| `L2_limit_paying_slash_dropped` | violates P3_NoSlashWaits | LIMIT, as before #6936: a slash that pays players is dropped by every mempool, and is not sent again |
| `L3_limit_unread_while_gone` | violates P1_LossOnce | LIMIT: the state is lost, and the proof the escrow paid cannot be read in the pass that reads another bond's |
| `L4_limit_late` | violates P1_LossOnce | LIMIT: the state is lost and the slash is older than the blocks the service reads |
| `L5_limit_copy_of_a_refused_slash` | violates P1_LossOnce | LIMIT: the copy holds a slash that was refused for six blocks, and its players were paid from another bond since |
