# The deals a seat keeps of one dealer, and the claim key

Kanban #7583. `COVERS` says at which commit it was read against the code. `node/` = `packages/arena-node/src/`. `COVERS` names the mirrored code.

Seven seated members, five needed. Each deals once, and the key forms by numbered attempts (#4056) among the members whose deals a proposal names.
One member may be dishonest: it hands any of its deals, signed or unsigned, to any seat. The model asks what a seat keeps of that dealer, and what follows for the key.

## The rule

From version 40 a dealer's signed deal takes the place of the unsigned one kept of it. The unsigned one stays when this seat proposed or signed a set that names it, or
holds its share of the key. Two signed deals are the proof against the dealer, as before (ruling #4353 4).

A deal that is not dealt to exactly the committee, each member at its place, is no deal in any version (#7596). A signed one stays kept and is relayed as the evidence,
and no reader counts it. A whole signed deal beside it makes the pair, in either order.

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `P1_KeyForms` | At the end at least five honest seats hold a share. | the players: the round is VOID |
| `P2_OneKey` | Two honest seats never hold two keys. | the players: stakes under two keys |
| `P3_KeepsWhatItNamed` | A seat still holds the deal of every set it signed or proposed, and of its key. | the seat: it cannot make the share it signed for |
| `P4_SignatureFits` | What a seat keeps as signed is a deal the dealer signed. | the committee: a set names a deal nobody else has |
| `P6_OnlyWholeNamed` | No honest seat signs a set with a short deal or holds a share made with one. | the committee: members without a share of it can sign no such set |
| `P5_OnlySignedNamed` | From version 40 no honest seat signs a set with an unsigned deal. | the committee, as above |

## Action to code

| In the model | Code | What is mirrored |
|---|---|---|
| `GiveSigned`, `Pushed` | `node/dkg.js` `take`, `standing` | a signed deal from anybody: kept, replaced, refused, or the second one of a pair |
| `GiveUnsigned` | `pull`, `take` | the dealer's own GET /dkg |
| `MayReplace`, `Named` | `copyGivesWay` | when the unsigned deal gives way |
| `Whole`, `CannotOpen` | `isWhole`, `dealsOf` | what counts as a deal; before the rule a member without a share refuses it and has nothing to complain with |
| `OneWrite` | `node/round.js` `replaceContribution` | the deal and its signature in one transaction |
| `Opens`, `Writes`, `Forget` | `take`, `standing`, `openKeyEpoch` | the take waits while the deal is opened and decides all of it again before it writes; an earlier clock of a later key epoch forgets the version meanwhile |
| `Relay` | `run` (B1), `attemptsBytes` | signed deals to every peer; both halves of a pair |
| `NextRun`, `Stop` | `run` | the round's version is kept in memory and named again by the next run |
| `Propose` | `finishAttempts` (2) | Q with the dealer if its signed deal is held and it was held at D or the dealer answers; three ABANDONs |
| `Answer`, `ProposerSigned` | `finishAttempts` (3), `answerProposal` | who may sign: `cleanQ`, `fullQ`, the last signed attempt dead, one window waited, the proposer's own SIGN |
| `Form` | `finishAttempts` (4) | a share, with or without an own SIGN (#4106) |
| `Read`, `StaleRuns` | `finishAttempts` `replaced`, `badNow` | a deal replaced while a run waits: the run reads the deals again after its peers answered, and drops a dealer replaced later |

## Bounds and assumptions

- One threshold per epoch: every honest member deals at the same one. The epoch names the members and not the threshold, so this is taken as given.
- Two or three attempts. The honest members' own deals are signed and held by every seat, so only the dishonest dealer's deal differs.
- `Place` is how many honest members propose before the dishonest one. With three attempts, places 3 to 6 are one case. In `R1` and `R2` the key is there after attempt 0
  when an honest member proposes first, which covers places 1 to 6.
- `InTime`: a signed deal some seat holds before D reaches every seat before D. `P1` is shown only with it, with no message between honest seats lost after D, and with
  the proposals `ClaimKeyDeals.tla` has. `P2` to `P5` need none of the three (`G1`, `G2`).
- Three scenarios use a smaller committee (their notes say so): the honest members are one more than needed or exactly enough, as few as `P2` allows.
- `V1`, `V2`: four honest members are up, so a round below version 40 counts unsigned deals (ruling #4433). Then a round of version 40 runs the same committee.

## Not modelled

- Which field of a deal is wrong (`isWhole` lists them): every member judges each alike, so a wrong threshold is a short deal that everybody can open. Its tests are in
  `wf1489-q92-seat-gossip-1.test.js`, as are a deal with a value that is not valid of its kind and a correct deal whose sums are zero.
- A short deal kept by older code and read after the update: a test in `wf1489-q92-seat-gossip-1.test.js`.
- A deal whose share does not open and its complaint (#4681), a seat that signs an attempt and its ABANDON (#4113), key epochs (#4450), the entry close.
- An epoch below version 40 to its end: there `take` refuses as before (`Rule = "refuse"`).
- `X2` is the run's wait in one step. The write after `openMyContribution` waited is in `wf1489-q92-seat-gossip-1.test.js`.

## Scenarios

`B`: the rule before. `R`, `G`, `S`, `V2`: the rule in the code. `V1`, `X`: a rule not taken. `*_reached`: the partner that shows its scenario reaches the state it is about.
`R2_two_signed_place_1_to_6`, its partner and `S2_short_and_whole_place_1_to_6` take one to two minutes, the others under 30 s.

| Scenario | Result | States | What it is |
|---|---|---|---|
| `B1_refuse_place_0` | violates `P1_KeyForms` | 37,492 | today: one deal signed to some seats, another one unsigned to the rest |
| `B1_refuse_place_1` | violates `P1_KeyForms` | 21,995 | today: one deal signed to some seats, another one unsigned to the rest |
| `B1_refuse_place_2` | violates `P1_KeyForms` | 14,560 | today: one deal signed to some seats, another one unsigned to the rest |
| `B1_refuse_place_3_to_6` | violates `P1_KeyForms` | 64,857 | today: one deal signed to some seats, another one unsigned to the rest |
| `G1_reached` | violates `W_NoKeyWithBad` | 4,912 | G1 reaches a key with the dealer in Q |
| `G1_safety_any_order` | holds | 162,300 | safety alone, four seated and three needed: nothing in time, all may be lost, two signed deals at any time, its own proposal to any seat |
| `G2_safety_unsigned_copy` | holds | 18,044 | the same with one deal signed and the other one unsigned, five seated and four needed |
| `R1_reached_key_with_bad` | violates `W_NoKeyWithBad` | 3,022 | R1 reaches a key with the dealer in Q |
| `R1_reached_replace` | violates `W_NoReplace` | 66 | R1 replaces a deal |
| `R1_reached_split` | violates `W_NoSplit` | 1,237 | R1 reaches the split of today |
| `R1_replace_place_0` | holds | 24,904 | the rule: the same dealer, any deal to any seat at any time, signed ones before D |
| `R1_replace_place_1_to_6` | holds | 7,218 | the rule: the same dealer, any deal to any seat at any time, signed ones before D; the key is there after attempt 0 |
| `R2_reached_left_out` | violates `W_NoneLeftOut` | 21,987 | R2 reaches a key among all six with the dealer proven and left out |
| `R2_two_signed_place_0` | holds | 7,950 | the rule: it signs both deals, each to any seat before D; five seated and four needed |
| `R2_two_signed_place_1_to_6` | holds | 36,248 | the rule: it signs both deals, each to any seat before D; the key is there after attempt 0 |
| `R3_a_seat_restarts` | holds | 6,218 | the rule: a seat stops at any time and forgets the version of its round until its next run |
| `R4_signed_after_the_deadline` | holds | 24,684 | the rule: one signed deal, to any seat at any time, after D too |
| `R5_reached` | violates `W_NotForgottenInATake` | 76 | R5 forgets the version inside a take that replaces a deal |
| `R5_version_forgotten_in_a_take` | holds | 25,388 | the rule: the version is forgotten while a signed deal is opened, and other deals land meanwhile; five seated and four needed |
| `V1_version_changes_replace_always` | violates `P3_KeepsWhatItNamed` | 4,586 | below 40 a seat signed a set with the unsigned deal, then a round of 40 runs: replaced all the same |
| `V2_reached` | violates `W_NoUnsignedNamed` | 576 | V2 signs a set with an unsigned deal |
| `V2_version_changes` | holds | 147,152 | the same with the rule: a deal this seat named or signed stays |
| `B2_short_deal_place_0` | violates `P1_KeyForms` | 558 | before the rule: one signed deal without a share for two honest members, to every seat |
| `B2_short_deal_place_3_to_6` | violates `P1_KeyForms` | 345 | the same, three honest members propose first |
| `S1_reached` | violates `W_NoShortKept` | 6,479 | S1 ends with a key among all six, each keeping the short deal |
| `S1_short_deal_place_0` | holds | 6,493 | the rule: one short signed deal, to any seat at any time, after D too |
| `S1_short_deal_place_3_to_6` | holds | 7,288 | the same, three honest members propose first |
| `S2_reached_short_first` | violates `W_NotShortFirst` | 15 | S2 holds the pair at a seat that kept the short deal first |
| `S2_reached_short_second` | violates `W_NotShortSecond` | 19 | S2 holds the pair at a seat that kept the whole deal first |
| `S2_short_and_whole_place_0` | holds | 7,791 | the rule: a short and a whole signed deal of one dealer, each to any seat before D; five seated and four needed |
| `S2_short_and_whole_place_1_to_6` | holds | 36,224 | the same with seven seated; the key is there after attempt 0 |
| `S3_short_safety_any_order` | holds | 74,783 | safety alone with a short and a whole deal: nothing in time, all may be lost; four seated and three needed |
| `X1_two_writes` | violates `P4_SignatureFits` | 34 | not taken: the signature is written before the deal, and the seat stops between the two |
| `X2_run_acts_on_what_it_read` | violates `P5_OnlySignedNamed` | 169 | not taken: a run counts the copy it read as signed, for a signature that came with the deal in its place |
| `X3_reads_again_only_from_40` | violates `P4_SignatureFits` | 245 | not taken: what is kept is read again only while the version is known |
