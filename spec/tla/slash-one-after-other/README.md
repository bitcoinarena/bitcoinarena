# One bond of a round after the other

Kanban #7530. `node/` = `packages/arena-node/src/`. Ruled 2026-12-26. It replaces the model `slash-earlier-paid` (in the history up to
4067c7dd0c), whose rule is no longer in the code; what that model found is in "The rules before this one" below.

Several bonds are slashed for one round. A later bond's table pays a harmed player the loss less what the earlier bonds have paid
(`node/slash-release-run.js` `paidBefore`). An earlier bond's table is not fixed before it is in a block: a holder builds it again in every
pass, a table built before the round's losses were read pays the player nothing where one built after pays the whole loss, and a table that
has the threshold can be sent by whoever gathered it, at once, late, or never. So a seat cannot say what an unspent hold will pay.

The rule:

1. A later bond gets no table while an earlier bond of the round is unspent: it is not built, not signed and not offered.
2. An earlier bond counts with the table a block has, as the seat's own node reads it at the tip, and with nothing once it is back with its
   owner. A spend that is only on its way counts as unspent.
3. The wait ends bond by bond. An earlier bond still unspent 6 blocks after its fallback opened is given up and counts as nothing; the next in
   the order 6 blocks later; those that do not fit before the return, together at the last step (`givenUpAt`).
4. The order is one for every seat and offence: height, then proof, then the bonded node.

`OneAfterOther.tla` has two bonds and every choice the rule was picked from; `../slash-three-bonds` has three bonds and shows why the end comes
bond by bond.

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `NeverTwice` | No two bonds pay the loss. | the slashed bonds' remainder: the loss is paid twice |
| `NeverNothing` | No bond pays the loss though somebody signed a table that pays nothing with the loss read: it counted a payment that never went out. | the harmed player |
| `AllOut` | Every bond that can be filed goes out. | the harmed players: a bond waits until its return |

A table every signer built before the loss was read can still go out after it; then no bond pays, and `NeverNothing` does not count that. A
signer's table is as old as its last pass, with one bond as with several.

## Scenarios

| Scenario | Shows | Result |
|---|---|---|
| `S1_block` | the rule: both bonds can be filed, a block counts | holds |
| `S2_reversed` | every holder counts bond 2 first | holds |
| `S2_two_orders` | one holder counts the other way round | safe |
| `S2x_two_orders` | two holders count the other way round, neither order has the threshold | FAULT: no bond goes out. So the order is one (rule 4) |
| `S3_two_offences` | each bond for its own offence, read apart | holds |
| `S4_never_filed` | the first bond can never be filed | holds: after the end the later one goes out |
| `S4x_no_end` | the same with no end to the wait | FAULT: `AllOut`. So rule 3 |
| `S6_dropped_block` | the nodes drop a spend that was on its way | holds: only the block counted |
| `S1_quiet` | the other choice: a spend on its way counts, no node drops one | holds |
| `S6_dropped_mempool`, `S6_dropped_mempool_nothing` | that choice with one drop: the spend that was counted is gone and another table of the hold goes out | FAULT: paid twice, and paid nothing. So rule 2 counts the block only |
| `S5_after_end_nothing` | LIMIT 1 of the rule | paid twice |
| `S5_after_end_build` | the other choice after the end: a holder counts its own build of the bond it gave up | FAULT: paid nothing, where that bond goes back |
| `S7_replaced_tip`, `S7_replaced_tip_nothing` | LIMIT 2 of the rule | paid twice, and paid nothing |

## Limits

Each is a scenario here and a test in `packages/arena-node/test/slash-release-run.test.js` or `slash-fallback-run.test.js`.

1. **A bond given up and filed afterwards pays beside the later one** (`S5_after_end_nothing`). The later bond counted nothing for it. The
   tests show the price: 600,000 sat for a loss of 300,000 on the fallback path. This needs no ill will: a fallback that is filed in time and
   is in no block 6 blocks after it opened is enough, and so are losses that can first be read after that height.
2. **A replaced tip that names another table for the earlier bond** (`S7_replaced_tip`). A later table that is not sent yet is built again
   from the block of the new tip. One that is sent stands: a seat sends no second spend of a hold, and its signatures stay good.
3. **Signatures stay on offer.** Whoever gathered a table with the threshold can send it while the hold is unspent, whatever the signers have
   built since (`ready` is never emptied). Every scenario runs with that.

## The rules before this one

Each let a seat say what an unspent hold will pay, and each was broken by a run or by TLC (the scenarios `E*` of that model):

| Rule | What broke it |
|---|---|
| The holder's own build of the earlier table counts, whatever spent the hold. | The table that went out was an older one that pays the player nothing: no bond pays (`E2x_built`). |
| While the hold is unspent the newest own build counts, whatever the holder signed for it. | An older signed table goes out after the later bond (`E2x_newest`). |
| A table the holder built or signed counts once its own node holds the spend; unspent, the newest build counts unless a signed table pays otherwise, then a wait. | The nodes drop the spend and an older signed table goes out in its place (`E4_dropped`, here `S6_dropped_mempool`). A counted build's hold goes back to its owner (`E6_returned`, here `S5_after_end_build`). Run: the bonds of a named claim are built in proof order and counted in node order, paid twice in 6 of 24; a member that signed nothing of the sent table finds the old signatures of the table that pays nothing, paid nothing in 2 of 24. |
| The same, and a pass reads an offence's losses once for all its bonds. | It cured the pass in which the loss comes in between two builds (`E5_reached_twice`: the later bond is filed first, both pay) and nothing after that pass. |

Not modelled, here as there: the two sides of the cap (the start's height + slash_fallback_blocks / 4), which the code reads apart; holders
whose passes are out of step and holders that stay silent, which `slash-own-table` has for one bond; a hold that is gone by no table a holder
can name, which is a wait in the code.

## What the model takes as given

| Given | In the built game |
|---|---|
| A holder signs only the table of its own pass, and none while it waits. | `checkFallback` answers from `ownFallback`; a pass that waits leaves its reason there. Tested: the door's answer in `slash-fallback-run.test.js`. |
| A block's table is the same fact at every holder, also at one that neither built nor signed it. | `confirmedOf`: own tables, signed tables, then the census' doors, each checked against the chain. Tested with a seat that holds no table of the hold. Until that seat has asked, it waits. |
| The hold is unspent, spent by a table, or back. | `txOut` reads the confirmed set only (`gettxout` without the mempool); `holdLeft` reads a return off the blocks. |
| A bond that can be filed is in a block before it is given up (`ThreeBonds` `EndEach`). | NOT ENFORCED. Where it fails, limit 1 applies. |
| The threshold is more than half of the holders. | `floor(2n/3) + 1` shares (`arena-protocol/src/census-key.js`). |
| All holders run this rule. | Seats of an older tree sign a later table early. Fewer than the threshold of them send nothing; tested with three of seven. |

## Action to code

| In the model | Code | What is mirrored |
|---|---|---|
| `Build` | `pass`, `release` or `fallback`, `build` | a pass builds a bond's table; each build reads the losses for itself, after `paidBefore` has said that it does not wait |
| `Counts` | `paidBefore` | the table a block has; nothing for a bond that is back or given up; else a wait |
| `Fact` with `Counted = "block"` | `confirmedOf`, `txOut` | what spent the hold, as the seat's own node reads it at the tip |
| `Sign` | `checkFallback`; the release's proposals | who has the table as its own, and does not wait, signs it |
| `Send`, `Mine`, `Drop` | `send`; the chain; the nodes' mempools | a table with the threshold goes out when its gatherer likes |
| `Replace` | a replaced tip; `confirmedOf` keeps nothing less than 6 blocks deep | the block has another table of the hold |
| `End` | `givenUpAt` | the height from which an unspent earlier bond counts as nothing |
| `Back` | `slash-held-run.js` `holdLeft` | the hold is with its owner again: it paid nobody |

## Run

`tlc.sh spec/tla/slash-one-after-other`: 15 scenarios, the largest 132,888 states, 21 s.
