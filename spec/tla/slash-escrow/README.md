# The escrow of a slash that paid nobody: held 30 days for a proof that pays

Kanban #6936. Mirrors commit `a977c51f58`. `tool/` = `packages/arena-node/tools/arbiter.mjs`, `node/` = `packages/arena-node/src/arbiter.js`.

**Not run yet.** The model was written while no run was allowed. Every "holds" and "violates" below is a prediction until TLC has printed it.

A signer may be accused by two proofs. N shows an offence that pays no player: it takes the bond at once. P shows the false result A lost by, and may have to
wait for the round's seats, or be listed only days after N. The escrow of N's slash is held for 30 days whether P is known or not, and A is paid from it. Q is a proof against another signer of the same round about the same loss, on its own bond.

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `P1_LossOnce` | A is paid the loss from one of the two escrows at most. | the reserves, and players the escrow then no longer covers |
| `P2_EscrowOnce` | One escrow pays one side. The chain (an output is spent once) and the payout tool (a key pays once) keep this, so it fails only if the state changes whom a spent escrow pays. | the same |
| `P3_NoSlashWaits` | A bond with a proof against it is slashed in the end, whatever P does. | everybody: the accused keeps the bond |
| `P4_HoldEnds` | Every slash's escrow is spent in the end. | the reserves |
| `P5_CompletePaid` | Once a proof that owes A is listed, P within 30 days of the slash that took its bond, A is paid. | A |
| `P7_ReadAfterAll` | P was listed by nobody, and is again while its escrow is unspent: A is paid, or the row says "gone". | A |
| `P6_PaidOrSaid` | The same, or a row says that an escrow is gone and nobody knows for whom. For the scenarios that lose the state. | A, unseen |

## What the model showed before it ran

Writing down what each step reads and what may change before it writes showed seven faults in `9070d4d613`, fixed in `b46c0fde58`. The scenario that has the guard
taken away again is named where there is one.

1. A slash the mempool dropped stayed "posted"; mined by a peer later, it left A unpaid (`C1x_nocheck`).
2. A peer's block in the middle of a pass let the first slash's escrow go to the reserves. The hold without a condition covers it.
3. After a lost state a claim did not wait for the slashes not read again (`D1x_noguard`).
4. After a lost state a slash with its escrow unspent was counted before the gone ones (`D2x_ownfirst`).
5. After a lost state a block in the middle of a pass closed the proofs of its bond for good (`D1x_oldscan`).
6. An old copy was recognised only while its slash was in the last blocks, and only when a proof was listed. The slashes found are now kept in the state.
7. A slash sent before a stop was resumed only in its proof's turn (`A1x_inturn`).

What the model of `b46c0fde58` could not show: its `due` began when P was read with its escrow still there, so a P listed after the pay-out counted as nothing lost. The
reviewers found that by reading. `due` now begins when P is listed, and the old rule has to fail on it (`A1x_onlywaiting`).

What no scenario of `d08733ab45` asked: two lost answers, and a paying slash that is given up and then mined by a peer. A reviewer found by reading that it paid the loss
twice (`F1x_norecord`). A slash found on the chain now waits for a recorded one too. That wait ends: every pass resumes the recorded ones before it reads a proof, and
they wait for nobody. One is kept as posted, or its record is dropped, as soon as the service's own bitcoind answers; without that answer nothing is paid at all.

## Limits: where a player stays unpaid, or is paid twice

- **L1, gone.** The state is lost after the escrow's spend and before the payout. The chain shows a spent escrow and not for whom. The service counts the players as
  paid, so that nobody is paid twice. It asks its own client of each federation what that slash paid, and says once a day that the players of a federation whose
  client shows no payout may be unpaid. A person has to pay them then. A payout that was accepted and is no longer found counts as paid: the player collected it, or it was a share in part.
- **L2, a paying slash every mempool dropped** is not sent again. This is as it was before #6936.
- **L3, gone and unread.** The state is lost, and the proof the escrow paid cannot be read in the very pass that reads another bond's proof. That bond pays the loss again.
  Waiting for the unread proof would let a proof nobody can read hold back every other slash.
- **L4, not found.** After a lost state the service reads 35 days of blocks. A slash older than that is not found again: a proof of its bond is closed as spent, and
  another bond pays that loss again. The same holds for a slash in a block that a pruned node no longer has (the log says which are missing), or in one that a reorg of
  more than 100 blocks brought.
- **L5, a copy with a refused slash.** The copy is from between the record of a slash and the mempool's refusal; since then its players were paid from another bond.
- **L6, unlisted.** The state is lost, and no seat lists the proof of a slash any more. Its escrow, and another proof of the bond that could be paid from it, wait for the
  30 days and then for a whole day in which no pass finds the proof listed and more than half of the seats answer in each. A listing in between starts the day again. So
  do two hours, by the service's own clock, with no pass that read the chain and the hold: a service that was off takes nothing up in its first pass. **A service that
  never runs a day through holds the escrow, and the other proof, for ever.** After that day
  the other proof is paid from the escrow (`G1_unlisted`), or else the reserves. **The players this slash owes itself are then not paid** (`L6_limit_payer_unlisted`). The
  log and GET /status give the date, which moves on when the day starts again, and say to start the seat that holds the proof. The alert of the take-up says it once
  more. Listed again before the escrow is spent or claimed, it is read and paid (`G2_payer`).
  The escrow waits on while half of the seats are silent, or while one lists the proof and none hands it out. Where it is spent already, the other proof stays open.
- **L7, read and unlisted.** The state is lost, the proof of a slash found again was read and could not be finished, and then no seat lists it any more. The round's other
  paying slashes wait for it until the next start, or until L6 ends it. To drop it at once would let one pass without listings pay a loss twice.
- **Not a state's fault, and not modelled:** the first proof of a bond that pays a player takes the whole escrow. A second one, about another loss, gets nothing.

## Action to code

| In the model | Code | What is mirrored |
|---|---|---|
| `Begin`, `List`, `Checked`, `Marked` | `tool/` `pass`, `checkPosted`, `node/` `slashReader` | the slashes on the chain are read; after the recorded ones are resumed, a posted row the chain does not bear out is taken back, and the first time after a start an escrow spent with no stage kept is marked; then the listed proofs not handled, those already on the chain first |
| `Resume...` | `tool/` `resumeKept`, `node/` `resumeSlashIntent`, `resumeIntent` | every recorded slash: landed, sent again, no answer, refused, or its bond taken by another |
| `SlashOn`, `Look`, `Uncounted` | `tool/` `slashOn`, `handle` up to `coreForRound` | what took the bond, read before any seat is asked; `later`, `unsettled` |
| `ActFails` | `tool/` `handle`, `readRound`; `proofOf` | too few seats answer, or no seat hands the proof out |
| `Act` | `tool/` `handle` from the reading on, `payFrom` | what is owed after the earlier rows; `unsettled`; the claim; or the slash recorded |
| `Send`, `Sent` | `node/` `post`, `tool/` `pass` | sent, then kept as posted; refused, and its record dropped; or no answer |
| `EndPass`, `Absent`, `Day` | `tool/` `unreadEscrow`, and the last loop of `pass` | since when no pass has found the proof of a slash on the chain listed; taken up a day later. The service's last look, kept beside it, is not in the model |
| `again` in `List` | `tool/` `pass`, where the listings are read | one taken up is listed again: its row is dropped and the proof is read |
| `Held` | `tool/` `holdOf`, `node/` `slashHold` | every slash that pays nobody holds its escrow, and the end of the hold |
| `Pay` | `node/` `payOutSlash` | the stage recorded, the escrow spent, the stage kept, the payout, the end |
| `Stop`, `Lose`, `Keep` | | the service ends at any step; the state file is lost, or an older copy comes back |

`Rule`: `code` is the code. Every other value takes one guard away: `twowrites`, `inturn`, `nocheck`, `noguard`, `ownfirst`, `oldscan`, `nomark`, `nolater`, `noend`, `norecord`, `nottakenup`, `onepass`, `final`. `onlywaiting` is the
rule before: held only while P waits. `holdslash` is the design that was not taken: the slash itself waits.

## Bounds and assumptions

- Two bonds, three proofs, one player, one loss, and each escrow covers it.
- One failure (`F1`: two, `F2`: three), one stop, one dropped slash, one lost state, each only in the scenarios that name it.
- One action is one write or one transaction sent, and each may be followed by a stop. `checkPosted` is one step here and writes row by row in the code; the rows are of
  different bonds, and what a stop leaves undone the next start does again. `payFrom` reads the escrow and writes the claim in one step: only this service spends it.
- 30 days are longer than the few passes a listed proof needs (`Age`). In `G1` to `G3` they may pass at any time after the loss.
- A failure is not for ever, but for the puppet's proof. A listed proof stays listed, but for the lost slash's own in `G1` to `G3`.

## Not modelled

- More players, pro rata payment, several federations, what does not fit and is kept, the peg-in's claim.
- The service's own clock. In the code the day starts again when two looks are more than two hours apart. The model has no such clock: `Stop` and then `Day` still
  take the escrow up after a stop of any length. The code takes up in fewer cases than the model, so the invariants `P1_LossOnce` and `P2_EscrowOnce` hold for it as
  they do here. `P4_HoldEnds` is another matter: it needs a service that runs a day through. One that is started for an hour each morning, or a laptop that sleeps
  each night, never takes the escrow up, and the escrow and the other proof of that bond wait for ever. `Stops` is 1 here, so no scenario shows that.
- The scan's own stops: it writes how far it read after each step, and nothing is handled before it is through.
- A reorg. An escrow's spend the mempool drops or refuses.
- N waiting for the seats because an earlier proof of the round corrected it. This is as before #6936: a slash then waits for the seats, never for a proof.
- The owner's own spend of the bond, and slashes of older arbiters that name no bond.
- L7, and L6 where the escrow is spent already. How many seats answer: a pass that hears half of them or fewer starts the day again, as a listing does.
- What only looks like a slash. The reader takes a taproot script path through the set's own leaf. A miner can still make one from an output of a witness version that has
  no rules yet. It names no real bond, so it moves no money: it is said as a held escrow, and ends as one.

## Run

`tlc.sh <this folder> [scenario ...]`, or TLC 1.7.4 from this folder: `java -cp tla2tools.jar tlc2.TLC -config A1_stops.cfg SlashEscrow.tla`. The first line of each `.cfg` says what
to expect. Scenarios with the same letter and number have the same constants and differ in `Rule` alone; `_reached` shows that the state the scenario is about occurs.

## Scenarios

The states and steps are added when TLC has run.

| Scenario | Expected | What it is |
|---|---|---|
| `A1_stops` | holds | N's id is the lowest: a stop at any step, a reading or a sending that fails |
| `A1_stops_reached` | violates W_NeverPaidFromHeld | the same constants: the state A1_stops is about is reached |
| `A1_unasked_reached` | violates W_NeverHeldUnasked | the same constants: an escrow is held while no proof that pays from it is listed |
| `A2_stops_P_first` | holds | the same, P read before N |
| `A2_stops_P_first_reached` | violates W_NeverPaidFromHeld | the same constants: the state A2_stops_P_first is about is reached |
| `A3_stops_Q_first` | holds | the same, the other bond's proof read first |
| `A3_stops_Q_first_reached` | violates W_NeverPaidFromHeld | the same constants: the state A3_stops_Q_first is about is reached |
| `A1x_onlywaiting` | violates P5_CompletePaid | the rule before this one (0c5da979f7): an escrow is held only while a proof waits, and the accused is quick |
| `A1x_twowrites` | violates P5_CompletePaid | the claim is not in the same write as P's own row |
| `A1x_inturn` | violates P1_LossOnce | a recorded slash is resumed only when its proof's turn comes |
| `B1_puppet` | holds | P is the accused's own, for a player no seat lists: never complete |
| `B1_puppet_reached` | violates W_NeverHeldToTheEnd | the same constants: the state B1_puppet is about is reached |
| `B1x_holdslash` | violates P3_NoSlashWaits | the slash itself waits for P (the design not taken) |
| `B1x_noend` | violates P4_HoldEnds | the hold has no end |
| `C1_dropped` | holds | our mempool drops N's slash, and a peer may still have it mined |
| `C1_dropped_reached` | violates W_NeverMinedByAPeer | the same constants: the state C1_dropped is about is reached |
| `C1x_nocheck` | violates P5_CompletePaid | a posted slash is not held to the chain |
| `D1_lost` | holds | the state file is lost at any step |
| `D1_lost_reached` | violates W_NeverReadAgain | the same constants: the state D1_lost is about is reached |
| `D1x_noguard` | violates P1_LossOnce | a claim on a held escrow does not wait for a slash not read again |
| `D1x_oldscan` | violates P4_HoldEnds | a bond spent by a block this pass has not read closes the proof |
| `D2_lost_Q_first` | holds | the same, the other bond's proof read first |
| `D2_lost_Q_first_reached` | violates W_NeverReadAgain | the same constants: the state D2_lost_Q_first is about is reached |
| `D2x_ownfirst` | violates P1_LossOnce | a slash found on the chain, its escrow unspent, is counted before the spent ones |
| `E1_copy` | holds | an older copy of the state file is put back |
| `E1_copy_reached` | violates W_NeverReadAgain | the same constants: the state E1_copy is about is reached |
| `E1x_nomark` | violates P1_LossOnce | an escrow spent by a later state is not seen as such |
| `E1x_nolater` | violates P1_LossOnce | no `later`: another bond pays before the proofs of the gone escrow are counted |
| `F1_two_answers` | holds | two answers lost: P is given up and mined by a peer, Q is recorded with no answer, and read before P |
| `F1_two_answers_reached` | violates W_NeverGivenUpAndMined | the same constants: the state F1_two_answers is about is reached |
| `F1x_norecord` | violates P1_LossOnce | the rule of d6731201ce: a slash found on the chain does not wait for a recorded one that got no answer |
| `F2_three_answers` | holds | the same, P read before Q: that takes a third lost answer |
| `F2_three_answers_reached` | violates W_NeverGivenUpAndMined | the same constants: the state F2_three_answers is about is reached |
| `F2x_norecord` | violates P1_LossOnce | the rule of d6731201ce: a slash found on the chain does not wait for a recorded one that got no answer |
| `G1_unlisted` | holds | the state file is lost while N's escrow is held, and no seat lists N any more |
| `G1_unlisted_reached` | violates W_NeverPaidUnlisted | the same constants: the state G1_unlisted is about is reached |
| `G1x_nottakenup` | violates P4_HoldEnds | the rule of d6731201ce: that escrow waits for the proof nobody lists |
| `G2_payer` | holds | the state file is lost while the escrow of P's own slash is unspent, and no seat lists P for a day or for ever |
| `G2_payer_reached` | violates W_NeverBackAfterTakenUp | the same constants: P is listed again after its escrow was taken up, and before that is spent |
| `G2x_final` | violates P7_ReadAfterAll | a proof listed again after its escrow was taken up is not read |
| `G3_back` | holds | the same, and a seat lists P again within the day |
| `G3_back_reached` | violates W_NeverBackInTheDay | the same constants: the state G3_back is about is reached |
| `G3x_onepass` | violates P6_PaidOrSaid | the rule before this one (55dd9c423d), but for the second reading: one pass without a listing decides |
| `L1_limit_gone_unpaid` | violates P5_CompletePaid | LIMIT: the state is lost between the escrow's spend and the payout. The player counts as paid and is not; only the alert says so |
| `L2_limit_paying_slash_dropped` | violates P3_NoSlashWaits | LIMIT, as before #6936: a slash that pays players is dropped by every mempool, and is not sent again |
| `L3_limit_unread_while_gone` | violates P1_LossOnce | LIMIT: the state is lost, and the proof the escrow paid cannot be read in the pass that reads another bond's |
| `L4_limit_late` | violates P1_LossOnce | LIMIT: the state is lost and the slash is older than the 35 days of blocks the service reads |
| `L5_limit_copy_of_a_refused_slash` | violates P1_LossOnce | LIMIT: the copy is from between the record of a slash and its refusal, and its players were paid from another bond since |
| `L6_limit_payer_unlisted` | violates P6_PaidOrSaid | LIMIT: no seat lists P for a day after the hold, so its own escrow goes to the reserves and A is not paid |
