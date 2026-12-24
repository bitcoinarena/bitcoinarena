# The escrow of a slash that paid nobody: held 30 days for a proof that pays

Kanban #6936. Mirrors commit `403812ff88`. `tool/` = `packages/arena-node/tools/arbiter.mjs`, `node/` = `packages/arena-node/src/arbiter.js`.

Run with TLC 1.7.4 on one worker at that commit: all 42 scenarios end as their first line expects, and none hit its time cap. The table at the end has the states of each.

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

What the first run showed, at `2b211b8400`: `F1_two_answers` and `F2_three_answers` did not hold. P is recorded and sent with no answer, and dropped. N of the same
bond is recorded and sent, and the service stops before it keeps N as posted. The next start resumes P first: N has the bond and is only recorded, so P rests and
its players are no longer counted. Q pays A, a peer mines P in N's place, P is kept with its players, and A is paid twice (`F1x_lostforgot`). P now stays counted
for the pass while another slash recorded here holds its bond. That wait ends too (`P3_NoSlashWaits` in both scenarios): the same pass keeps N as posted, and the
next one drops P's record.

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
- **L6, unlisted.** The state is lost, and no seat lists the proof of a slash any more. Its escrow stays held, with no end, until that proof is listed and read.
  **Without that proof the escrow is never paid out**, neither to the players that slash owes nor to the reserves, and another proof of that bond that would pay
  players waits as long: A is not paid (`L6_limit_unlisted`). No length of time ends it, and while the proof is missing no silence of the seats does: a rule that
  takes such an escrow up after a while lets a guess decide over the money of the players that slash owes. When the missing proof is listed at last after the 30
  days, the waiting proof of that bond gets the one pass in which it is read: if its round's seats do not answer then, the reserves get the escrow (kanban #7425).
  The log says the escrow once a day and GET /status lists it, with how much it holds and what it waits for: start the seat that holds the proof.
- **L7, read and unlisted.** The state is lost, the proof of a slash found again was read and could not be finished, and then no seat lists it any more. The round's other
  paying slashes wait for it until it is listed and finished, or until the next start. To drop it at once would let one pass without listings pay a loss twice.
- **Not a state's fault, and not modelled:** the first proof of a bond that pays a player takes the whole escrow. A second one, about another loss, gets nothing.

## Action to code

| In the model | Code | What is mirrored |
|---|---|---|
| `Begin`, `List`, `Checked`, `Marked` | `tool/` `pass`, `checkPosted`, `node/` `slashReader` | the slashes on the chain are read; after the recorded ones are resumed, a posted row the chain does not bear out is taken back, and the first time after a start an escrow spent with no stage kept is marked; then the listed proofs not handled, those already on the chain first |
| `Resume...` | `tool/` `resumeKept`, `node/` `resumeSlashIntent`, `resumeIntent` | every recorded slash: landed, sent again, no answer, refused, or its bond taken by another; taken by one recorded here and not kept as posted yet, its players stay counted for the pass |
| `SlashOn`, `Look`, `Uncounted` | `tool/` `slashOn`, `handle` up to `coreForRound` | what took the bond, read before any seat is asked; `later`, `unsettled` |
| `ActFails` | `tool/` `handle`, `readRound`; `proofOf` | too few seats answer, or no seat hands the proof out |
| `Act` | `tool/` `handle` from the reading on, `payFrom` | what is owed after the earlier rows; `unsettled`; the claim; or the slash recorded |
| `Send`, `Sent` | `node/` `post`, `tool/` `pass` | sent, then kept as posted; refused, and its record dropped; or no answer |
| `EndPass` | `tool/` the last loop of `pass` | a slash on the chain that this state does not hold, its proof listed by no seat, is left as it is |
| `Held` | `tool/` `holdOf`, `node/` `slashHold` | every slash that pays nobody holds its escrow, and the end of the hold |
| `Pay` | `node/` `payOutSlash` | the stage recorded, the escrow spent, the stage kept, the payout, the end |
| `Stop`, `Lose`, `Keep` | | the service ends at any step; the state file is lost, or an older copy comes back |

`Rule`: `code` is the code. Every other value takes one guard away: `twowrites`, `inturn`, `nocheck`, `noguard`, `ownfirst`, `oldscan`, `nomark`, `nolater`, `noend`, `norecord`, `lostforgot`. `onlywaiting` is the
rule before: held only while P waits. `holdslash` is the design that was not taken: the slash itself waits.

## Bounds and assumptions

- Two bonds, three proofs, one player, one loss, and each escrow covers it.
- One failure (`F1`: two, `F2`: three), one stop, one dropped slash, one lost state, each only in the scenarios that name it.
- One action is one write or one transaction sent, and each may be followed by a stop. `checkPosted` is one step here and writes row by row in the code; the rows are of
  different bonds, and what a stop leaves undone the next start does again. `payFrom` reads the escrow and writes the claim in one step: only this service spends it.
- 30 days are longer than the few passes a listed proof needs (`Age`). In `L6_limit_unlisted` they may pass at any time after the loss.
- A failure is not for ever, but for the puppet's proof. A listed proof stays listed, but for N in `L6_limit_unlisted`.

## Not modelled

- More players, pro rata payment, several federations, what does not fit and is kept, the peg-in's claim.
- The scan's own stops: it writes how far it read after each step, and nothing is handled before it is through.
- A reorg. An escrow's spend the mempool drops or refuses.
- N waiting for the seats because an earlier proof of the round corrected it. This is as before #6936: a slash then waits for the seats, never for a proof.
- The owner's own spend of the bond, and slashes of older arbiters that name no bond. A recorded slash whose bond went to such a stranger's transaction is not
  waited for: a test of the tool shows that (`arbiter-held-escrow-recorded-6936`), no scenario does.
- L7. A slash that pays its own players and is listed by nobody after the loss: it is held as N is in `L6_limit_unlisted`, and read as in `D1_lost` once it is listed.
- What only looks like a slash. The reader takes a taproot script path through the set's own leaf. A miner can still make one from an output of a witness version that has
  no rules yet. It names no real bond, so it moves no money: it is said as a held escrow, and ends as one.

## Run

`tlc.sh <this folder> [scenario ...]`, or TLC 1.7.4 from this folder: `java -cp tla2tools.jar tlc2.TLC -config A1_stops.cfg SlashEscrow.tla`. The first line of each `.cfg` says what
to expect. Scenarios with the same letter and number have the same constants and differ in `Rule` alone; `_reached` shows that the state the scenario is about occurs.

## Scenarios

States: the distinct states TLC found, at the commit named at the top. A scenario that violates stops at its first counterexample.

| Scenario | Expected | States | What it is |
|---|---|---|---|
| `A1_stops` | holds | 21129 | N's id is the lowest: a stop at any step, a reading or a sending that fails |
| `A1_stops_reached` | violates W_NeverPaidFromHeld | 4145 | the same constants: the state A1_stops is about is reached |
| `A1_unasked_reached` | violates W_NeverHeldUnasked | 927 | the same constants: an escrow is held while no proof that pays from it is listed |
| `A2_stops_P_first` | holds | 22122 | the same, P read before N |
| `A2_stops_P_first_reached` | violates W_NeverPaidFromHeld | 6743 | the same constants: the state A2_stops_P_first is about is reached |
| `A3_stops_Q_first` | holds | 22110 | the same, the other bond's proof read first |
| `A3_stops_Q_first_reached` | violates W_NeverPaidFromHeld | 4386 | the same constants: the state A3_stops_Q_first is about is reached |
| `A1x_onlywaiting` | violates P5_CompletePaid | 15536 | the rule before this one (0c5da979f7): an escrow is held only while a proof waits, and the accused is quick |
| `A1x_twowrites` | violates P5_CompletePaid | 15291 | the claim is not in the same write as P's own row |
| `A1x_inturn` | violates P1_LossOnce | 18624 | a recorded slash is resumed only when its proof's turn comes |
| `B1_puppet` | holds | 3385 | P is the accused's own, for a player no seat lists: never complete |
| `B1_puppet_reached` | violates W_NeverHeldToTheEnd | 3073 | the same constants: the state B1_puppet is about is reached |
| `B1x_holdslash` | violates P3_NoSlashWaits | 3312 | the slash itself waits for P (the design not taken) |
| `B1x_noend` | violates P4_HoldEnds | 2549 | the hold has no end |
| `C1_dropped` | holds | 25545 | our mempool drops N's slash, and a peer may still have it mined |
| `C1_dropped_reached` | violates W_NeverMinedByAPeer | 3186 | the same constants: the state C1_dropped is about is reached |
| `C1x_nocheck` | violates P5_CompletePaid | 14574 | a posted slash is not held to the chain |
| `D1_lost` | holds | 31526 | the state file is lost at any step |
| `D1_lost_reached` | violates W_NeverReadAgain | 24010 | the same constants: the state D1_lost is about is reached |
| `D1x_noguard` | violates P1_LossOnce | 26975 | a claim on a held escrow does not wait for a slash not read again |
| `D1x_oldscan` | violates P4_HoldEnds | 8608 | a bond spent by a block this pass has not read closes the proof |
| `D2_lost_Q_first` | holds | 33730 | the same, the other bond's proof read first |
| `D2_lost_Q_first_reached` | violates W_NeverReadAgain | 25129 | the same constants: the state D2_lost_Q_first is about is reached |
| `D2x_ownfirst` | violates P1_LossOnce | 26178 | a slash found on the chain, its escrow unspent, is counted before the spent ones |
| `E1_copy` | holds | 47252 | an older copy of the state file is put back |
| `E1_copy_reached` | violates W_NeverReadAgain | 22125 | the same constants: the state E1_copy is about is reached |
| `E1x_nomark` | violates P1_LossOnce | 37657 | an escrow spent by a later state is not seen as such |
| `E1x_nolater` | violates P1_LossOnce | 38042 | no `later`: another bond pays before the proofs of the gone escrow are counted |
| `F1_two_answers` | holds | 110772 | two answers lost: P is given up and mined by a peer, Q is recorded with no answer, and read before P. And no slash waits for ever for a recorded one |
| `F1_two_answers_reached` | violates W_NeverGivenUpAndMined | 43560 | the same constants: the state F1_two_answers is about is reached |
| `F1x_norecord` | violates P1_LossOnce | 97633 | the rule of d6731201ce: a slash found on the chain does not wait for a recorded one that got no answer |
| `F1x_lostforgot` | violates P1_LossOnce | 110188 | the rule of 2b211b8400: a recorded paying slash whose bond another recorded slash holds is not counted |
| `F2_three_answers` | holds | 156263 | the same, P read before Q: that takes a third lost answer |
| `F2_three_answers_reached` | violates W_NeverGivenUpAndMined | 61458 | the same constants: the state F2_three_answers is about is reached |
| `F2x_norecord` | violates P1_LossOnce | 153854 | the rule of d6731201ce: a slash found on the chain does not wait for a recorded one that got no answer |
| `F2x_lostforgot` | violates P1_LossOnce | 150456 | the rule of 2b211b8400: a recorded paying slash whose bond another recorded slash holds is not counted |
| `L1_limit_gone_unpaid` | violates P5_CompletePaid | 14619 | LIMIT: the state is lost between the escrow's spend and the payout. The player counts as paid and is not; only the alert says so |
| `L2_limit_paying_slash_dropped` | violates P3_NoSlashWaits | 4987 | LIMIT, as before #6936: a slash that pays players is dropped by every mempool, and is not sent again |
| `L3_limit_unread_while_gone` | violates P1_LossOnce | 25000 | LIMIT: the state is lost, and the proof the escrow paid cannot be read in the pass that reads another bond's |
| `L4_limit_late` | violates P1_LossOnce | 11055 | LIMIT: the state is lost and the slash is older than the 35 days of blocks the service reads |
| `L5_limit_copy_of_a_refused_slash` | violates P1_LossOnce | 68530 | LIMIT: the copy is from between the record of a slash and its refusal, and its players were paid from another bond since |
| `L6_limit_unlisted` | violates P5_CompletePaid | 10976 | LIMIT: the state is lost while N's escrow is held, and no seat lists N any more. The escrow is never paid out, and P, which waits for N, never pays A |
