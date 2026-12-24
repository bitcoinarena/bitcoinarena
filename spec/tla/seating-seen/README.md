# A seating and a member that holds back its SEEN

Kanban #6174. Mirrors commit `26f34c81e4`; `keepCert`, `confirmRead` and `seatingLater` changed after it (#6477) and the scenarios were not run again yet. The code's step past the grace changed again with #6984: `../seating-past` has it, `Do` here still has the one before. `node/` = `packages/arena-node/src/`. `COVERS` names the mirrored code.

The drawn seats sign one seating S. From protocol 22 its certificate carries every member's signature and every member's SEEN (who it held a PRESENT of).
A member may hand its signature and hold back its SEEN, from every seat or from some. After the silent grace (close + 75 s) a seat leaves the members it
counts as silent and signs S', S less them with the next reserves in.

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `P1_OneCertificate` | Every honest seat ends with the same certificate. | the players: the round takes no entries |
| `P2_Ordered` | Two seatings that can both be certified are a pair of which `keepCert` names one at every seat, without an equivocation: equal, replace-shaped, or one a subset of the other (kanban #6477). | the honest seats: they are named as having signed twice |
| `P3_NotSooner` | Nobody is left before the grace ends. | an honest slow member |
| `P4_HonestKept` | A seat never leaves an honest member whose signature it holds, unless that member never wrote its SEEN. | an honest member 2.0 would have kept |

## Result

The rule in the code (`Rule = "code"`) holds all four, with a reserve to take in or without one. Without one S' is a subset of S: since kanban #6477
(ruled 2026-12-23) that pair names nobody and S', which the silent step led to, stands at every seat (`F4`; `B3` is the same with 2.0's rule for who is
silent). `F4_reached_two_certifiable` shows that `F4` still reaches two certificates.

`X2` is the first draft. A seat dropped the SEEN handed with a signature over another seating than its own, so after moving there it held an honest
member's signature alone, and left that member when a read failed. The code keeps the two together.

## Action to code

| In the model | Code | What is mirrored |
|---|---|---|
| `Reading` | `node/seating-agent.js` `tick`, `mySignature`, `relayOf` | each peer's own signature, those it relays over its seating, its own over others, each with the SEEN it holds |
| `Read`, `Act` / `Tick` | `tick` | the answers are awaited, then used in one step; `Tick` is both at once |
| `Do`: `c0` | `keepCert`, `confirmRead`, `replaces`, `seatingLater` | of two certificates the one that stands |
| `Do`: `s1` | `signMine`, `joinLate` | a member signs S; a reserve signs once every other member did |
| `Do`: `g1`, `n1` | `keepSig`, `keepSeen`, `relayedOverMine` | what is kept |
| `Do`: `elsewhere`, `onward` | `canNeverStand`, `resign` (#738) | a member signed a seating not before this one |
| `Do`: `silent`, `past` | `canNeverStand`, `resignPastSilent` (#1332, #6174); since #6984 `pastGrace`, `stepPast` | the silent step |
| `Do`: the certificate | `certify` | every signature and every SEEN |
| `StopsBetween` | `signSeatingOf` | `seat_sigs` is written, `seat_seen` is not |
| `Posts` | `POST /seating` | a dishonest member completes S from what was handed out and posts it to one seat |

## Bounds and assumptions

- Three or four seats of a seating and one reserve; five seats and one reserve with two dishonest members. A dishonest member signs S and nothing else.
- `InTime`: what the honest members signed has reached every honest member when the grace ends. Without it each seat steps past others (`B5`), in 2.0 too. Until #6477 that broke `P2_Ordered` by subset pairs, which now name nobody.
  **What holds without it is not proven**: `B5` checks no property, only that it reaches such a state. With `P2_Ordered` in its place no violation was found in
  2.5 million states before the 420 s cap, and `P1` did not finish.
- `Stands` takes the smaller of a subset pair. That is the ruling of 2026-12-23 where more than half of the shared members made the silent step, as the honest
  ones do here. Without `InTime` a seat may step alone, and then the code takes the lower list hash: `B5` does not show that.
- `StartsLate`: the scenarios `F2` start at the end of the grace. `Hands`: in `F2_split` the SEEN goes to one seat, alone or in a certificate.
- A certificate is judged on its own content, whatever copy of it was refused before (`keepCert`'s kept refusals are keyed by all that can make one, the draw among it, #7026, #6337:
  `seating-refused-copy-7026.test.js`). The budget on `POST /seating` is not in the model: the batch answer hands the certificate too.
- `P1` asks for the end, not for the time. The start of the round is not in the model: the times are in `seating-withheld-seen-6174.test.js`.

## Not modelled

- What exactly a member hands that no certificate can carry. A seat checks and keeps a SEEN and a justification in the form a certificate carries, so
  whatever does not hold in that form counts as not handed. A member that gives its signature and never its SEEN (`GivesSeen` not taken) stands for a bad
  SEEN, for one that names a drawn seat as left out and for one that lists keys of no node of the round (#6617); a member that gives nothing
  (`GivesSig` not taken) stands for a signature bound to a justification no certificate can carry, one that lists such keys, or one larger than a
  certificate may be (`asCarried`).
- PRESENTs held by some seats only, the leading list (#4891), late first signatures (#5854), check-ins, attempts, slash_presigs, the cap on steps.
- A restart: a tick keeps nothing but what it wrote, so it is a tick not made. `StopsBetween` is the one that loses something.
- Two reserves taken in at once, a dishonest reserve, and a member that signs another seating than the first: `../seating-past`.
- The count of steps by which `seatingLater` finds the later of two seatings, and how seats hand each other the steps they lack: `../seating-steps`.
- The judge of a pair (`seatingEquivocation`) beyond the draw's order: the steps that join two unordered seatings (`seating.test.js`,
  `seating-late-first-6477.test.js`).

## Scenarios

`B`: the 2.0 rule. `F`, `S`: the code. `X`: a rule not taken. `*_reached`: the partner that shows its scenario reaches the state it is about.

| Scenario | Result | States | What it is |
|---|---|---|---|
| `B1_base_seen_withheld_6174` | violates `P1_OneCertificate` | 33 | 2.0: a member hands its signature and never its SEEN |
| `B2_base_silent` | holds, `P1` too | 5,706 | 2.0: a member hands nothing at all, the control |
| `B3_base_silent_then_signs_no_reserve` | holds | 479,157 | 2.0: no reserve to take in, and the silent member completes the seating the others left |
| `B3_reached_two_certifiable` | violates `W_NoTwoCertifiable` | 13,581 | B3 reaches two seatings that can both be certified |
| `B4_base_lost_seen` | violates `P1_OneCertificate` | 193 | 2.0: an honest seat stopped between its signature and its SEEN |
| `B5_base_grace_ends_before_all_heard` | violates `W_NoHonestLeft` | 30 | 2.0: a member hands nothing at all, but the honest signatures are not all there when the grace ends: seats step past honest members |
| `F1_reached` | violates `W_NoSignedLeft` | 34 | F1 reaches a step past a member whose signature is held |
| `F1_seen_withheld` | holds, `P1` too | 2,448 | a member hands its signature and never its SEEN |
| `F1_split` | holds, `P1` too | 20,786 | the same, the other seats moving between a tick's reads and its step |
| `F2_reached_seats_apart` | violates `W_NoneHeldAcross` | 196 | F2 reaches two seats that hold different certificates for a while |
| `F2_reached_two_certifiable` | violates `W_NoTwoCertifiable` | 55 | F2 reaches two seatings that can both be certified |
| `F2_seen_to_some_at_any_time` | holds, `P1` too | 2,193 | the SEEN goes to any seats at any time, and the first seating may be completed and posted late |
| `F2_split` | holds, `P1` too | 298,563 | the same, the other seats moving between a tick's reads and its step |
| `F3_one_silent_one_without_seen` | holds, `P1` too | 2,448 | one member silent, one without its SEEN, one reserve |
| `F3_two_withhold_one_reserve` | holds, `P1` too | 2,448 | two members withhold their SEEN, one reserve |
| `F4_reached_two_certifiable` | violates `W_NoTwoCertifiable` | 1,988 | F4 reaches two seatings that can both be certified |
| `F4_seen_then_given_no_reserve` | holds, `P1` too | 19,538 | as B3 by its SEEN: no reserve to take in |
| `F5_lost_seen` | holds, `P1` too | 1,729 | an honest seat stopped between its signature and its SEEN |
| `F6_all_honest` | holds, `P1` too | 10,047 | all honest, two reads fail |
| `F6_reads_fail` | holds, `P1` too | 24,969 | all honest but one, and two reads fail |
| `S1_silent` | holds, `P1` too | 2,448 | the control: a member hands nothing |
| `X1_eager_leaves_too_soon` | violates `P3_NotSooner` | 36 | without the grace a SEEN one read behind costs a member its seat |
| `X2_seen_kept_over_its_own_seating_only` | violates `P4_HonestKept` | 1,119 | a SEEN handed with a signature over another seating is dropped: an honest member is left by a seat that holds its signature |
