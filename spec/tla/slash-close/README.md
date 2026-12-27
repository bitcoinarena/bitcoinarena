# The end of a slash: two bonds of one round, their tables, escrows and closings

Kanban #6134. **Steps 1 and 2 of four are written as seat code:** the escrow holds a part and closes, and its records and keys last. The tables, the hold-all and the signed answers are still a design. The design itself is in
`DESIGN.md`; this file says what the model checks and what it leaves out. `COVERS` names the functions of steps 1 and 2 and those the later steps change.

A slashed bond sits in a hold. At the cap signers pay the harmed players by a table and keep the rest in an escrow. If they cannot agree on
a table, from D they put the whole bond into the escrow (the hold-all). After 30 days a closing pays what was proven, and the rest goes
to the reserves. Over all bonds of a round a player gets the largest loss one of their offences caused, once.

## State of the runs

**The module as it stands has not been run.** Rulings 19740 and 19744 changed it on 2026-12-24 (what a closing names and pays, a second offence, one order, missing bytes), and added the 23 scenarios
`H1` to `H6` and `L5`. The results below are the last run's, of 2026-12-23 with the rulings up to comment 18753: 122 of 122 scenarios ended as expected. All 145 are due again. The column "Before" is an earlier module, at `bbd0fedd2f`, for the scenarios
that keep their name.

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `P1_NotMoreThanTheLoss` | Over all spends of the round no player gets more than their loss. | the reserves, or the players the bond no longer covers |
| `P2_NoLossNoPay` | Nobody who lost nothing is paid, made-up entries included. | the same |
| `P3_PaidInTheEnd` | At the end each player has their loss. | the harmed player |
| `P3_InTimeIsPaid` | u is paid if one honest signer held its proof at the close of bond 1. | the harmed player |
| `P3_CountedAtTheCap` | By D each counted player has their part of the majority's reading. Only where no proof disputes it. | the counted player: paid after 30 days |
| `P3_TableAtTheCap`, `P3_TableAtTheCap1` | Both bonds (bond 1) have a table before D. | the same |
| `P4_BondNotBack` | While enough signers judge the offence true, the bond does not return to its owner. | the harmed player |
| `P5_EveryEscrowEnds` | No escrow is open at the end. | everybody the escrow owes |
| `P6_ClosingsOnlyGrow` | Of two closings one signer signs for one escrow, one contains the other. | the player a different set leaves out |
| `P7_InnocentBond` | Where too few signers judge the offence true, the bond is not touched. | the accused owner |
| `P8_NoHoldAllAgainstATable` | No complete hold-all stands beside a complete table for the same hold. | the harmed player: paid after 30 days |
| `P9_OneReading` | What the round has paid fits one reading of it. | the reserves |
| `P10_SameInTime` | Signers that reach each other count the same proofs as held in time. | everybody the escrow owes |
| `P12_NoEarlyTableOnADifference` | No table before the cap where the seats' answers differ. | the player the difference is about |
| `P13_MissingPaysNobody` | A closing that names an entry as missing pays no player. | the reserves |
| `P11_RunDecides` | If one honest signer held the run of a at the close, b, who is owed only without it, gets nothing. | the player of a |

## The rules as switches

| Constant | The design | Fails without it |
|---|---|---|
| `Payer` | `chain` | A1, A2, A4, A5, Z2 |
| `TableRead` | `signed` | A6 |
| `HoldBlocks` | `return6` | D1; what it costs: D2 |
| `Early` | `all` | B1, B3 |
| `SignUntil` | `return` | D3 |
| `KeepsTable` | `TRUE` | D4 |
| `AtCap` | `smaller` | B4, B5 (two ways), B6 |
| `RunDecides` | `TRUE` | N1, N2 |
| `AtThree` | `TRUE` | N3 |
| `Tied` | `TRUE` | N4 |
| `LaterTable` | `first` | F2 |
| `Reads` | `tables` | C1 |
| `Pull` | `others` | E5, E6 |
| `OneReading` | `TRUE` | E7 |
| `Extra`, `Again` | `oneSided`, `grow` | E3, E4 |
| `Settled`, `PaidFrom`, `Votes` | `table`, `chain`, `TRUE` | E1, E2, F1 |
| `TakesOff` | `paid` | H1, H2 (what a closing `named` counted as paid; only what was paid for the `same` offence) |
| `NeedsBytes` | `another` | H1 |
| `LossesOf` | `own` | H2 |
| `Order` | `one` | H3 (two ways) |
| `SignsMissing` | `asked` | H4 (`never`), H5 (`atOnce`, `any`) |
| `Swaps` | `TRUE` | H6 |

`Third` is no rule but a fact of a scenario: the entries whose signed answers can be shown. That is every entry enough seats list, except in C1, where the answers are lost,
and in the failing version of C2, which shows what is lost without that proof. `OffenceOf`, `Money`, `Lacked`, `BytesAt` and `ShowsBytes` are such facts too: which offence each bond is
slashed for, what it holds, which entries' contract and result not every signer has, how many honest ones have them, and whether the dishonest seat may show them.
A3, B2, B7 and G1 have no failing partner: they show an end that must be reached, not a rule. Limits that stay: D2, L1, L2, L3, L4, L5. In the earlier module the
numbers A4, B1 and B2 stood for other scenarios.

## Action and definition to code

| In the model | Code | What it stands for |
|---|---|---|
| `MayPayTable` | `slash-release-run.js` `paidBefore`, `slash-escrow-run.js` `closedEntries` | one payer at a time, for a table |
| `MayPayClose` | `slash-held-run.js` `mayClose`, `holdLeft` | the same for a closing |
| `lost`, `TableRead` | `slash-release-run.js` `confirmedOf`, `signedTables`, `checkFallback`, `tablesServed` | which confirmed tables honest seats can read |
| `paid`, `Unread` | `slash-release-run.js` `paidBefore`, `confirmedOf`; `slash-held-run.js` `mayClose` | what the round paid already |
| `Counted`, `Heard`, `Unsure` | `arbiter.js` `settledEntries` (`settledSteps`) | counted and unsure entries |
| `Tables`, `Owed`, `HoldAlls` | `slash-release-run.js` `release` | the table at the cap, the hold-all from D: new |
| `Fixed`, `first` | `slash-held-run.js` `mayClose` | the round's first closing, which later ones follow; the first table: step 4 |
| `Closes`, `AgainOk` | `slash-held-run.js` `closingOf`, `laterClosing`; `slash-escrow-run.js` `buildAt`, `checkEscrow`; `arena-protocol/src/slash-release.js` `slashEscrowSpend` | the closing |
| `Earlier`, `Order` | `slash-held-run.js` `mayClose` | the one order of a round's bonds |
| `OffenceOf`, `ReadFor` | `slash-held-run.js` `offenceOf`, `closedFor`; `arena-protocol/src/slash.js` `slashOffenceId` | whether two bonds are slashed for one offence |
| `Due`, `Off`, `owes` | `slash-held-run.js` `entriesOwed` | what a closing names |
| `Part`, `pays` | `arena-protocol/src/slash.js` `closingPays`; `slash-release.js` `closingPaid` | what each player gets of it. The model shares in one fixed order, the code in proportion |
| `Lacks`, `Asked`, `Missing` | `slash-held-run.js` `lossOverFixed`, `learnBytes`, `laterClosing` | an entry's bytes, asked for and then named as missing |
| `SwapOk` | `slash-escrow-run.js` `proposedAgain`; `slash-held-run.js` `holdsMissing` | a signer that comes to hold the bytes |
| `Show`, `HandOn` | `slash-held-run.js` `learn`, `handOn` | proofs, passed between signers. Signed answers: step 3 |
| `inTime` | `slash-held-run.js` `heldAtClose`, `proofsOf` | what a signer held at the close itself, and all it shows in the 6 blocks after it |
| `pulled` | `slash-held-run.js` `inTime`, `pullProofs` | that and what the others held at the close |

## Clock

A bond that starts at step n has its cap at n+1, D at n+2, its return height at n+3, 6 blocks later n+4, the close of the 30 days at n+5, and
6 blocks later n+6, when closings are signed. Only the order counts, not the distances. The reading of the loss (`Read`) is small numbers:
a is owed 1, and 2 more if c is there and u is not; b is owed 1 if a is not there; u is owed 2; m, a made-up entry, would be owed 1.
A second offence (`Read2`) costs a 2, b 1 and u nothing.

## Bounds and assumptions

- Three honest signers and one dishonest, three of four signatures needed. Two sets of three share an honest signer, as two sets of five of
  seven do with two dishonest. The dishonest signature is the "+ 1" in `Whole` and in `P7_InnocentBond`: whoever changes the number of signers changes both.
- `Prompt = TRUE`: honest signers finish what they can do before the clock moves on. A proof shown right before a close, or right before the closings are
  built, may still be on its way. What an honest signer held at the close reaches the other honest ones within the 6 blocks,
  except the signers in `Cut` (E3, L4).
- The runs `Z` drop `Prompt`. They check only that nobody is overpaid, and leave out D2.
- A complete spend that honest signers know of confirms before the next clock step.
- A proposal that names one proof more than a signer holds is `Show`, followed by the signer's own table. After the close `Show` is only that:
  the proof is valid, but does not count as held in time.
- Dishonest seats cannot make five FINALs or five signatures for a made-up entry.
- `Most` and `Least`: with unsettled locks at the cap the larger loss is allowed and the smaller one is enough.
- No closing before the close is how `Closes` is written, not a result. On the chain the lock time of the spend sees to it.

## Not modelled

- The load height a closing names. All signers name the same (`closingHeight`); a test covers signers that build hours apart, and the step of a week.
- A seat whose Bitcoin node hands out no old blocks: it waits and says so. A test covers it.
- A replaced block, fees, dust, more than two bonds, the real loss function. So a third bond, for the offence of a closing that named an entry as missing, is not in it: the test `H4` has one.
- That a spend is read 6 blocks deep. A spend that confirms counts at the next step; the tests let two closings meet before either is 6 deep.
- How long a signer asks before it names an entry as missing (6 blocks), and that a complete closing with a missing entry may confirm although the bytes have turned up: a signature that is out cannot be taken back.
- That an off-table claim is read over the fixed entries alone. A test gives two seats different records.
- How signatures are counted, and the choice between two runs of one entry (a counted run carries how its table read it; tests cover `entriesOf`). The model starts where a run has three or five signatures. Two first runs with five
  each need an honest seat to sign both. Tests with the real `joinAuditRuns`, `settledEntries`, `verifiedFinal` and `rerunIsAgreed` cover the counting: the last
  two count a member that signed twice for one run or for none today, so the design needs its own count.
- The list `unsure` of a table. It is taken from the proposal and changes no amount; the model has only whether the rest is held.
- A hold whose fraud proof a signer has not read. Whoever signed a spend of that hold has read it, and two sets of signers that complete a spend share an honest
  one, so the rule makes a signer wait and sets no amount. A test covers it.
- A loss that cannot be read at a closing. `NoTable` has the case for a table.
- The proof by a claimed lock in a round without runs. For the order of events it is one more `Third` entry.
- How long a seat keeps what a slash needs. Of the table "What a seat keeps" the model has the tables and closings (`TableRead`, and `E2` for a seat that has none) and the entry proofs a signer has or lacks (`Show`, `HandOn`, `inTime`, `pulled`).
  It takes as given that the start row, the fraud proof, the transcripts, the census key and its shares are there as long as an escrow is open.
  A seat whose store is new after the round's first bond has ended is not in it: `E2` has a signer that lacks the rows and reads the chain at once. The order "new seat, ended bond, late bond" is decided by the chain since round 6 of step 2: the seat reads the late bond's start off the census at its own tip, which names the slashes still open, then lists the starts of the round's time off its own blocks and signs nothing while it has not, so no peer's knowing or not knowing is a state of it, and it has no scenario. What the model takes as given there is that a seat's own chain shows it every start, whatever the node of the started bond says of itself (DESIGN.md limits 11 and 12). What such a seat must first read (that there was a bond, off its own chain; from its peers its fraud proof and
  the block of its closing) only makes it wait, and tests of `slash-held-run.test.js` and `slash-keeps-6134.test.js` have it. `slash-keeps-6134.test.js` and `slash-held-run.test.js` check the rows and
  proofs, `census-key-held-6134.test.js` and `census-key-run.test.js` the key.
- Different holders for table and closing, a census key that is reshared or lost. The key's life has no order of events of its own: it is a function of the chain at one height, the same at every node.
- A loss with unsettled locks where signers' clients disagree at the cap: then there is no table and the hold-all follows.
- Limits of ruling 18640: a forfeit without FINALs, off-table level 2 with too few readers, too few signers before the return height.
- The claims of a served-file fallback. A signer first takes the claims the asker's table rests on and refuses a table that is not its own, naming the claims (`checkFallback`;
  `../slash-disputed`, `../slash-grown`). Which tables it signed and hands out is as here: a table is kept as given only once it is signed.

## Run

    tlc.sh spec/tla/slash-close [scenario ...]

TLC 1.7.4, one worker. All but one take seconds. `Z4_every_order_all_entries` took 272 seconds.

| Scenario | Expected | Result | Before (`bbd0fedd2f`) | What it shows |
|---|---|---|---|---|
| `A1_held_back` | holds | holds, 2,033 states | holds, 2,026 states | A table of bond 1 lacks one signature for all to see; the dishonest seat has it. Bond 2 waits for the hold, not for what it has seen. It started with bond 1, so it gets no table: its hold-all follows, and its players are paid at the closing |
| `A1_held_back_reached` | violates R_NoHeldBack | violates R_NoHeldBack, 16 states | violates R_NoHeldBack, 16 states | A paying table is complete and only the dishonest seat knows |
| `A1_held_backx_seen` | violates P1_NotMoreThanTheLoss | violates P1_NotMoreThanTheLoss, 2,126 states | violates P1_NotMoreThanTheLoss, 2,126 states | Read as "wait for a complete spend I know": both tables pay |
| `A2_both_tables` | holds | holds, 1,053 states | holds, 1,039 states | Both tables pay at their caps: a made-up entry keeps both escrows open for the month, and bond 2 does not wait for them |
| `A2_both_tables_reached` | violates R_NoSecondTable | violates R_NoSecondTable, 511 states | violates R_NoSecondTable, 508 states | Both tables are on the chain |
| `A2_both_tables_reached2` | violates R_NoBothClosed | violates R_NoBothClosed, 1,051 states | violates R_NoBothClosed, 1,037 states | Both escrows close |
| `A2_both_tablesx_unspent` | violates P3_TableAtTheCap | violates P3_TableAtTheCap, 482 states | violates P3_TableAtTheCap, 482 states | Read as "wait for every output still unspent": the escrow of bond 1 shuts bond 2 out until D |
| `A3_late_bond` | holds | holds, 39 states | holds, 39 states | Bond 1 ends in a hold-all; bond 2 starts after its close and pays what is left, once |
| `A3_late_bond_reached` | violates R_NoSecondPayerLater | violates R_NoSecondPayerLater, 32 states | violates R_NoSecondPayerLater, 32 states | The closing of bond 1 has paid and bond 2 has its table |
| `A4_two_escrows` | holds | holds, 41 states | - | Both tables hold the rest, both escrows have one close: the closing of bond 2 waits until the escrow of bond 1 is closed, and u is paid once |
| `A4_two_escrows_reached` | violates R_NoBothPaid | violates R_NoBothPaid, 39 states | - | Both escrows are closed and u is paid |
| `A4_two_escrowsx_escrows` | violates P1_NotMoreThanTheLoss | violates P1_NotMoreThanTheLoss, 136 states | - | Without that wait two closings are complete at once, and each pays u |
| `A5_hold_before_the_close` | holds | holds, 91 states | holds, 91 states | Bond 1 a hold-all; bond 2 starts before its close and its table is held back: the closing waits for that hold as well |
| `A5_hold_before_the_close_reached` | violates R_NoHeldBack | violates R_NoHeldBack, 17 states | violates R_NoHeldBack, 17 states | A paying table is complete and only the dishonest seat knows |
| `A5_hold_before_the_close_reached2` | violates R_NoPaidClosing | violates R_NoPaidClosing, 55 states | violates R_NoPaidClosing, 55 states | The closing of bond 1 pays |
| `A5_hold_before_the_closex_earlier` | violates P1_NotMoreThanTheLoss | violates P1_NotMoreThanTheLoss, 79 states | violates P1_NotMoreThanTheLoss, 85 states | If a closing waited for earlier bonds only, it and the held-back table would both pay |
| `A6_shown_to_nobody` | holds | holds, 2,086 states | - | A table of bond 1 lacks one signature for all to see; the dishonest seat adds it, sends the table and shows it to nobody. Those that signed it read it, and both escrows close |
| `A6_shown_to_nobody_reached` | violates R_NoTableShownToNobody | violates R_NoTableShownToNobody, 37 states | - | Such a table confirms |
| `A6_shown_to_nobodyx_own` | violates P5_EveryEscrowEnds | violates P5_EveryEscrowEnds, 1,049 states | - | If a seat read only the tables it sent itself and those its peers name as theirs, no honest one would read this one: the round's escrows wait for ever |
| `B1_six_answers` | holds | holds, 26 states | - | Six answers are in before the cap and agree; the seventh lists u. The table waits for the cap, holds the rest, and the closing pays u |
| `B1_six_answers_reached` | violates R_NoPaidClosing | violates R_NoPaidClosing, 24 states | - | The closing pays u |
| `B1_six_answersx_some` | violates P3_PaidInTheEnd | violates P3_PaidInTheEnd, 18 states | - | If six answers were enough before the cap, the rest would go to the reserves at once and u would find nothing |
| `B2_seven_answers` | holds | holds, 360 states | - | All seven answers are in before the cap: the table goes out then, or at the cap where the dishonest seat has told one signer of a made-up entry |
| `B2_seven_answers_reached` | violates R_NoEarlyTable | violates R_NoEarlyTable, 28 states | - | A table is on the chain before the cap |
| `B3_a_difference` | holds | holds, 1,474 states | - | All seven answers are in before the cap and only some list u: enough of them for u to count, but they differ, so the table waits for the cap |
| `B3_a_difference_reached` | violates R_NoVoteInATable | violates R_NoVoteInATable, 231 states | - | The table is out and counts u |
| `B3_a_differencex_counted` | violates P12_NoEarlyTableOnADifference | violates P12_NoEarlyTableOnADifference, 119 states | - | If only unsure entries counted as a difference, the table would go out before the cap |
| `B4_proven_before_the_cap` | holds | holds, 742 states | holds, 488 states | c has five FINALs before the cap, u is still unsure: each player gets the smaller of the two readings, the rest is held |
| `B4_proven_before_the_cap_reached` | violates R_NoLoneProof | violates R_NoLoneProof, 138 states | violates R_NoLoneProof, 2 states | The table is out and names the proof of c, but none of u |
| `B4_proven_before_the_capx_counted` | violates P1_NotMoreThanTheLoss | violates P1_NotMoreThanTheLoss, 138 states | violates P1_NotMoreThanTheLoss, 231 states | c counts at the cap (ruling 18403 before 18705), and a is paid for a round without u |
| `B5_proven_winner` | holds | holds, 26 states | holds, 26 states | a has five FINALs before the cap, but too few seats list it: b, the next one, is not paid at the cap |
| `B5_proven_winner_reached` | violates R_NoPaidEscrow | violates R_NoPaidEscrow, 24 states | violates R_NoPaidEscrow, 21 states | The escrow has paid a |
| `B5_proven_winnerx_lacking` | violates P2_NoLossNoPay | violates P2_NoLossNoPay, 31 states | - | If a signer let a missing proof pass, a proposal without the proof of a would pay b |
| `B5_proven_winnerx_listed` | violates P2_NoLossNoPay | violates P2_NoLossNoPay, 10 states | violates P2_NoLossNoPay, 10 states | If only listed entries were looked at, b would be paid although all signers hold the proof of a |
| `B6_made_up` | holds | holds, 559 states | - | The dishonest seat tells of a made-up u that would take from a: a is paid in full at the cap all the same, and the rest is held |
| `B6_made_up_reached` | violates R_NoMadeUpHeard | violates R_NoMadeUpHeard, 124 states | - | The table is out and a signer has heard of the made-up entry |
| `B6_made_upx_heard` | violates P3_CountedAtTheCap | violates P3_CountedAtTheCap, 599 states | - | If the second reading took unproven entries, a made-up one would shrink the first payment of a |
| `B7_late_player` | holds | holds, 735 states | - | c is proven early; u, whom no seat had listed, comes with a proof before the close and is paid. No closing goes out before |
| `B7_late_player_reached` | violates R_NoPaidClosing | violates R_NoPaidClosing, 437 states | - | The closing pays u |
| `C1_hold_all_and_table` | holds | holds, 896 states | holds, 866 states | Bond 1 a hold-all, bond 2 a table that paid a. The signed answers are lost, b has FINALs, a has none: the closing counts the table of the round |
| `C1_hold_all_and_table_reached` | violates R_NoSplitOfRound | violates R_NoSplitOfRound, 413 states | violates R_NoSplitOfRound, 413 states | The table of bond 2 has paid and the hold-all of bond 1 is closed |
| `C1_hold_all_and_tablex_proven` | violates P2_NoLossNoPay | violates P2_NoLossNoPay, 536 states | violates P2_NoLossNoPay, 968 states | the closing reads proven entries only and pays b, who lost nothing |
| `C2_lone_hold_all` | holds | holds, 201 states | holds, 201 states | One bond, a hold-all, no table in the round: four signed answers prove a (they name a run with five signatures, or no run at all) |
| `C2_lone_hold_all_reached` | violates R_NoPaidClosing | violates R_NoPaidClosing, 159 states | violates R_NoPaidClosing, 144 states | The closing of the hold-all pays |
| `C2_lone_hold_allx_finals` | violates P2_NoLossNoPay | violates P2_NoLossNoPay, 301 states | violates P2_NoLossNoPay, 332 states | Before rulings 18648 and 18729: only FINALs prove, so b is paid |
| `D1_left_hold` | holds | holds, 39 states | holds, 39 states | The offence of bond 2 stands for nobody and its owner leaves it in the hold: bond 1 still closes |
| `D1_left_hold_reached` | violates R_NoClosingPastAHold | violates R_NoClosingPastAHold, 33 states | violates R_NoClosingPastAHold, 29 states | Bond 1 closes while the hold of bond 2 is unspent |
| `D1_left_holdx_spent` | violates P5_EveryEscrowEnds | violates P5_EveryEscrowEnds, 25 states | violates P5_EveryEscrowEnds, 33 states | every closing waits for that hold for ever |
| `D2_limit_held_back_past_return` | violates P1_NotMoreThanTheLoss | violates P1_NotMoreThanTheLoss, 164 states | violates P1_NotMoreThanTheLoss, 160 states | The limit ruling 18648 accepts: a table of bond 1, complete and kept back, confirms after its return height + 6 blocks |
| `D3_past_the_return` | holds | holds, 39 states | - | No honest signer can sign for bond 1 before the closing of bond 2 is due, and its owner leaves it in the hold: it stays there, and bond 2 pays once |
| `D3_past_the_return_reached` | violates R_NoClosingPastHold1 | violates R_NoClosingPastHold1, 33 states | - | The closing of bond 2 has paid while bond 1 is still in its hold |
| `D3_past_the_returnx_spent` | violates P1_NotMoreThanTheLoss | violates P1_NotMoreThanTheLoss, 214 states | - | If a hold-all were still signed, bond 1 would get an escrow next to the complete closing of bond 2, and both would pay |
| `D4_table_or_hold_all` | holds | holds, 189 states | - | A complete table is still unconfirmed at D: a signer that knows it signs no hold-all |
| `D4_table_or_hold_all_reached` | violates R_NoTableWaitingAtD | violates R_NoTableWaitingAtD, 42 states | - | A complete table waits for a block at D |
| `D4_table_or_hold_allx_signs` | violates P8_NoHoldAllAgainstATable | violates P8_NoHoldAllAgainstATable, 181 states | - | If it signed, the hold-all could confirm first and the players would wait 30 days |
| `E1_flag` | holds | holds, 153 states | holds, 153 states | The round had unsettled locks at the cap; one signer has a client that never says they are gone. The closing takes the flag of the table |
| `E1_flag_reached` | violates R_NoClosing | violates R_NoClosing, 137 states | violates R_NoClosing, 131 states | The escrow closes |
| `E1_flagx_own` | violates P5_EveryEscrowEnds | violates P5_EveryEscrowEnds, 150 states | violates P5_EveryEscrowEnds, 154 states | each signer asks its own client, so there is no common closing |
| `E2_new_seat` | holds | holds, 26 states | holds, 26 states | One signer came after the first spends and has no row of them: it reads them from the chain |
| `E2_new_seat_reached` | violates R_NoClosing | violates R_NoClosing, 24 states | violates R_NoClosing, 22 states | The escrow closes |
| `E2_new_seatx_outputs` | violates P5_EveryEscrowEnds | violates P5_EveryEscrowEnds, 23 states | violates P5_EveryEscrowEnds, 25 states | what was paid is read from unspent outputs, so this signer refuses every closing |
| `E3_split_proof` | holds | holds, 564 states | holds, 412 states | A proof reaches one signer right before the close, and another is cut off in the 6 blocks: it takes the proof from the proposal |
| `E3_split_proof_reached` | violates R_NoSplitProof | violates R_NoSplitProof, 36 states | violates R_NoSplitProof, 33 states | For one signer the proof was held in time, for another it was not |
| `E3_split_proofx_exact` | violates P5_EveryEscrowEnds | violates P5_EveryEscrowEnds, 315 states | violates P5_EveryEscrowEnds, 197 states | If each signed just the set it held in time, they would sign different closings for good |
| `E4_two_late_proofs` | holds | holds, 11,026 states | - | Two true proofs come one by one after the close, in proposals of the dishonest signer: the closings grow until all sign the largest |
| `E4_two_late_proofs_reached` | violates R_NoSplitLate | violates R_NoSplitLate, 29 states | - | Closings are due, and one signer has seen a proof that another has not |
| `E4_two_late_proofsx_any` | violates P6_ClosingsOnlyGrow | violates P6_ClosingsOnlyGrow, 427 states | - | If any second closing were signed, one signer would sign two that leave out each other's proof |
| `E4_two_late_proofsx_once` | violates P5_EveryEscrowEnds | violates P5_EveryEscrowEnds, 2,180 states | - | The words of ruling 18640, one signature for one escrow: the signers have signed different closings and none gathers its signatures |
| `E5_in_time` | holds | holds, 479 states | - | A proof reached one honest signer right before the close. The others ask for it before they build, and u is paid |
| `E5_in_time_reached` | violates R_NoSplitAtClose | violates R_NoSplitAtClose, 22 states | - | One signer held the proof at the close, another did not |
| `E5_in_timex_close` | violates P3_InTimeIsPaid | violates P3_InTimeIsPaid, 612 states | - | If each signer went by what it held itself at the close, the others could complete a closing without u |
| `E6_door` | holds | holds, 268 states | - | A proof first comes from outside after the close: no door takes it, so all signers hold the same proofs in time |
| `E6_door_reached` | violates R_NoLateProof | violates R_NoLateProof, 23 states | - | A signer has seen a proof that was not held in time |
| `E6_doorx_open` | violates P10_SameInTime | violates P10_SameInTime, 23 states | - | With an open door the dishonest seat shows it to one signer in the last block, and what was held in time differs |
| `E7_one_reading` | holds | holds, 9,500 states | - | c is proven at the close of bond 1, u only at the close of bond 2: the first closing fixes the entries, the second pays what that reading still owes |
| `E7_one_reading_reached` | violates R_NoProofAfterTheFirst | violates R_NoProofAfterTheFirst, 866 states | - | The first closing is out without u, and then a signer holds the proof of u |
| `E7_one_reading_reached2` | violates R_NoBothClosed | violates R_NoBothClosed, 6,746 states | - | Both escrows close |
| `E7_one_readingx_each` | violates P9_OneReading | violates P9_OneReading, 6,909 states | - | If each closing read the proofs of its own close, a would be paid for a round without u, and then u as well |
| `F1_signed_answers` | holds | holds, 1,112 states | holds, 1,116 states | One seat short of enough list u; the dishonest seat shows its answer to one signer only. Signed answers are handed on |
| `F1_signed_answers_reached` | violates R_NoVoteInATable | violates R_NoVoteInATable, 231 states | violates R_NoVoteShown, 2 states | The table is out and counts u, whose last answer one signer was shown |
| `F1_signed_answersx_unsigned` | violates P3_TableAtTheCap1 | violates P3_TableAtTheCap1, 420 states | violates P3_TableAtTheCap1, 420 states | an answer cannot be handed on, the signers count different entries and bond 1 has no table at its cap |
| `F2_later_table` | holds | holds, 2,650 states | holds, 2,368 states | The answer that lists c is shown after the table of bond 1 is out: bond 2 counts what the first table counted |
| `F2_later_table_reached` | violates R_NoSecondTable | violates R_NoSecondTable, 41 states | violates R_NoSecondTable, 38 states | Both tables are on the chain |
| `F2_later_tablex_own` | violates P1_NotMoreThanTheLoss | violates P1_NotMoreThanTheLoss, 200 states | violates P1_NotMoreThanTheLoss, 410 states | bond 2 counts c as well and pays a the loss without u |
| `G1_innocent` | holds | holds, 340 states | holds, 340 states | One honest signer is wrong about bond 1 and the dishonest seat helps: the bond stays its owner's |
| `G1_innocent_reached` | violates R_NoReturn | violates R_NoReturn, 221 states | violates R_NoReturn, 221 states | The bond goes back to its owner |
| `L1_limit_tip` | violates P2_NoLossNoPay | violates P2_NoLossNoPay, 45 states | violates P2_NoLossNoPay, 45 states | One seat short of enough list a, and the dishonest seat keeps its answer: the majority reads the round without a and pays b at the cap |
| `L2_limit_counted_then_proven` | violates P1_NotMoreThanTheLoss | violates P1_NotMoreThanTheLoss, 10 states | violates P1_NotMoreThanTheLoss, 10 states | The majority lists c but not u, whose entry is proven later: a was paid at the cap for a round without u |
| `L3_limit_proof_never_shown` | violates P1_NotMoreThanTheLoss | violates P1_NotMoreThanTheLoss, 466 states | - | c is proven, u is real but nobody hands in its proof: the closing reads the round without u and pays a too much |
| `L4_limit_cut_off` | violates P3_InTimeIsPaid | violates P3_InTimeIsPaid, 545 states | - | A signer that no honest one reaches in the 6 blocks holds the only proof of u: the others close without it |
| `M0_all_at_once` | holds | holds, 10,248 states | holds, 15,432 states | Two bonds, five entries, everything the dishonest seat can do; bond 2 starts at step 0 |
| `M0_all_at_once_reached` | violates R_NoBothClosed | violates R_NoBothClosed, 7,336 states | - | Both escrows close |
| `M1_all_at_once` | holds | holds, 23,208 states | holds, 32,129 states | Two bonds, five entries, everything the dishonest seat can do; bond 2 starts at step 1 |
| `M1_all_at_once_reached` | violates R_NoBothClosed | violates R_NoBothClosed, 14,630 states | - | Both escrows close |
| `M3_all_at_once` | holds | holds, 15,720 states | holds, 17,040 states | Two bonds, five entries, everything the dishonest seat can do; bond 2 starts at step 3 |
| `M3_all_at_once_reached` | violates R_NoBothClosed | violates R_NoBothClosed, 11,699 states | - | Both escrows close |
| `M6_all_at_once` | holds | holds, 8,128 states | holds, 19,660 states | Two bonds, five entries, everything the dishonest seat can do; bond 2 starts at step 6 |
| `M6_all_at_once_reached` | violates R_NoSecondPayerLater | violates R_NoSecondPayerLater, 5,449 states | - | The closing of bond 1 is out and bond 2 has its table |
| `N1_fifth_signature` | holds | holds, 479 states | - | A hold-all. The fifth signature on the run of a reaches one signer right before the close; four seats have answered without a run: the run decides |
| `N1_fifth_signature_reached` | violates R_NoSplitAtClose | violates R_NoSplitAtClose, 22 states | - | One signer held the run at the close, another did not |
| `N1_fifth_signaturex_answers` | violates P11_RunDecides | violates P11_RunDecides, 196 states | - | If four answers without a run stood against it (18729 before 18745), b would be paid |
| `N2_three_two_two` | holds | holds, 26 states | - | Three honest seats name the run of a, two do not have it yet, the dishonest say none: at the cap nobody is paid for a missing a, the closing pays a |
| `N2_three_two_two_reached` | violates R_NoPaidEscrow | violates R_NoPaidEscrow, 24 states | - | The closing has paid a |
| `N2_three_two_twox_answers` | violates P2_NoLossNoPay | violates P2_NoLossNoPay, 10 states | - | If four answers without a run stood against it, b would be paid at the cap |
| `N3_held_back` | holds | holds, 500 states | - | The run of a has three signatures at the cap, and the dishonest seat may show the others later: b gets nothing at the cap, and the closing pays a or b, not both |
| `N3_held_back_reached` | violates R_NoPaidEscrow | violates R_NoPaidEscrow, 238 states | - | The closing has paid a |
| `N3_held_back_reached2` | violates R_NoPaidB | violates R_NoPaidB, 212 states | - | The closing has paid b |
| `N3_held_backx_two` | violates P9_OneReading | violates P9_OneReading, 238 states | - | If the table did not read that run, b would be paid at the cap and a at the close |
| `N4_other_entry` | holds | holds, 144 states | - | The player of a never played it; the dishonest seat shows there the run of their other entry. Its transcript names that other entry, so b is paid at the cap |
| `N4_other_entry_reached` | violates R_NoHungShown | violates R_NoHungShown, 63 states | - | The table is out and a signer has seen the run at the wrong entry |
| `N4_other_entryx_loose` | violates P2_NoLossNoPay | violates P2_NoLossNoPay, 1,390 states | - | If the run counted wherever it is shown, a would be paid for an entry never played |
| `Z1_every_order` | holds | holds, 3,929 states | holds, 3,929 states | Honest signers may be slow or asleep, nothing is done before the clock moves on. Holds block until spent, so the accepted limit D2 is out: two bonds from one step on |
| `Z1_every_order_reached` | violates R_NoHeldBack | violates R_NoHeldBack, 7 states | - | A paying table is complete and only the dishonest seat knows |
| `Z2_every_order_after_a_hold_all` | holds | holds, 635 states | holds, 635 states | Honest signers may be slow or asleep, nothing is done before the clock moves on. Holds block until spent, so the accepted limit D2 is out: bond 1 a hold-all, bond 2 starts right after its close |
| `Z2_every_order_after_a_hold_all_reached` | violates R_NoSecondPayerLater | violates R_NoSecondPayerLater, 490 states | - | The closing of bond 1 has paid and bond 2 has its table |
| `Z2_every_order_after_a_hold_allx_holds` | violates P1_NotMoreThanTheLoss | violates P1_NotMoreThanTheLoss, 922 states | violates P1_NotMoreThanTheLoss, 922 states | Without the wait for an escrow past its close, a table and a closing pay the same loss |
| `Z3_every_order_proven` | holds | holds, 3,661 states | - | Honest signers may be slow or asleep, nothing is done before the clock moves on. Holds block until spent, so the accepted limit D2 is out: an unsure entry that is proven after D |
| `Z3_every_order_proven_reached` | violates R_NoPaidClosing | violates R_NoPaidClosing, 3,311 states | - | The closing pays u |
| `Z4_every_order_all_entries` | holds | holds, 2,205,824 states | not proven, 1,988,792 states | Honest signers may be slow or asleep, nothing is done before the clock moves on. Holds block until spent, so the accepted limit D2 is out: a, b listed, c and u unsure, m made up |
| `Z4_every_order_all_entries_reached` | violates R_NoPaidClosing | violates R_NoPaidClosing, 618,040 states | - | The closing pays u |
| `Z5_every_order_made_up` | holds | holds, 29,288 states | holds, 190,098 states | Honest signers may be slow or asleep, nothing is done before the clock moves on. Holds block until spent, so the accepted limit D2 is out: a listed, u unsure and proven, m made up |
| `Z5_every_order_made_up_reached` | violates R_NoSecondTable | violates R_NoSecondTable, 3,534 states | - | Both tables are on the chain |
| `H1_too_little_money` | holds | holds, 47 states | - | The escrow of bond 1 has less than the players are owed: its closing names the whole sums, and bond 2, slashed for the same offence after it, pays the difference. Nobody has the bytes of u any more |
| `H1_too_little_money_reached` | violates R_NoShortFirst | violates R_NoShortFirst, 23 states | - | The first closing pays less than it names |
| `H1_too_little_moneyx_named` | violates P3_PaidInTheEnd | violates P3_PaidInTheEnd, 47 states | - | If what a closing names counted as paid, bond 2 would pay u nothing more |
| `H1_too_little_moneyx_bytes` | violates P3_PaidInTheEnd | violates P3_PaidInTheEnd, 47 states | - | If a later closing for the same offence needed the bytes as well, u would not be paid once they are gone |
| `H2_two_offences` | holds | holds, 47 states | - | Bond 2 is slashed later, for an offence that cost a more and b something. Over the entries the first closing fixed it pays a the rest of the larger loss, and b |
| `H2_two_offences_reached` | violates R_NoLargerLater | violates R_NoLargerLater, 45 states | - | a has more than the first closing paid |
| `H2_two_offencesx_first` | violates P3_PaidInTheEnd | violates P3_PaidInTheEnd, 47 states | - | If the losses of the first closing were the only ones of the round (19724 before 19740), b would get nothing |
| `H2_two_offencesx_sum` | violates P1_NotMoreThanTheLoss | violates P1_NotMoreThanTheLoss, 45 states | - | If only what was paid for the same offence came off, a would be paid the sum of two losses for one entry |
| `H3_one_order` | holds | holds, 105 states | - | Two bonds, two offences, one start height, both closings due at once: all signers put the same bond first |
| `H3_one_order_reached` | violates R_NoTwoDue | violates R_NoTwoDue, 87 states | - | Both escrows are open and both closings due |
| `H3_one_orderx_first` | violates P1_NotMoreThanTheLoss | violates P1_NotMoreThanTheLoss, 200 states | - | If the order hung on the offence, each bond's signers could put their own first: both close as the round's first, and a is paid twice |
| `H3_one_orderx_second` | violates P5_EveryEscrowEnds | violates P5_EveryEscrowEnds, 89 states | - | Or each put the other first: both wait for ever |
| `H4_bytes_gone` | holds | holds, 47 states | - | Nobody has the bytes of b when bond 2 closes, for another offence: the closing names b as missing, pays no player and the escrow ends |
| `H4_bytes_gone_reached` | violates R_NoMissingClosed | violates R_NoMissingClosed, 45 states | - | Such a closing confirms |
| `H4_bytes_gonex_never` | violates P5_EveryEscrowEnds | violates P5_EveryEscrowEnds, 39 states | - | If no signer signed it, the escrow would wait for ever |
| `H5_bytes_at_one` | holds | holds, 49 states | - | One honest signer has the bytes of b: the others ask before they sign, and all are paid |
| `H5_bytes_at_one_reached` | violates R_NoLack | violates R_NoLack, 37 states | - | The closing is due and a signer lacks the bytes |
| `H5_bytes_at_onex_atonce` | violates P3_PaidInTheEnd | violates P3_PaidInTheEnd, 83 states | - | If a signer that lacks them signed without asking, two and the dishonest one would close without b |
| `H5_bytes_at_onex_any` | violates P3_PaidInTheEnd | violates P3_PaidInTheEnd, 122 states | - | If a signer that has them signed as well, the players would lose what one seat can still show |
| `H6_bytes_come_late` | holds | holds, 534 states | - | The dishonest seat shows the bytes of b to one signer when others have signed that b is missing: they take them from it and sign the full closing |
| `H6_bytes_come_late_reached` | violates R_NoSwap | violates R_NoSwap, 332 states | - | Both kinds of closing carry a signature |
| `H6_bytes_come_latex_swap` | violates P5_EveryEscrowEnds | violates P5_EveryEscrowEnds, 446 states | - | If a signer stayed with the one it signed first, none of the two would gather its signatures |
| `L5_limit_bytes_gone` | violates P3_PaidInTheEnd | violates P3_PaidInTheEnd, 47 states | - | The limit ruling 19744 accepts: the offence of bond 2 is closed after the bytes of b are lost everywhere, and pays no player |
