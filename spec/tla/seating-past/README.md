# Past the silent grace, with two bad members

Kanban #6984, #6985. Mirrors commit `ba9cb22e17`. **Not run yet**: no result below is measured; the last column is what each scenario is expected to give. `COVERS` names the mirrored code.

At close + 75 s a seat may leave a member that did not sign its seating. A dishonest member can sign a seating nobody can go to, and two reserves can wait
for each other. At commit `70bc968ee5` either one leaves the round without a certificate.

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `P1_Certificate` | Some honest seat ends with every signature and SEEN of a seating. | the players: the round takes no entries |
| `P2_BeforeStart` | It takes at most `MostWaits` waits of 12 s after the grace. Three fit before the start. | the players, as `P1` |
| `P3_NoneWithoutReason` | A seat leaves a member only of its first seating, or of one that is due. | an honest slow member |
| `P5_KeepsReserve` | No member goes past an honest reserve to one ranked below it. | an honest reserve |
| `P4_KeepsWhoSigns` | No honest seat signs a seating without an honest member of the first one. | an honest member, and the round's seven seats |

## Action to code (`packages/arena-node/src/seating-agent.js`)

| In the model | Code | What is mirrored |
|---|---|---|
| `BaseTo` | `canNeverStand`, `resign` at `70bc968ee5` | a #738 reason hides the silent step, also when no move follows from it |
| `Top`, `Omitted`, `Path` | `pastGrace` | the seating that follows from the signatures held, which reserve is not left, and how many at most |
| `CodeTo`, `Excused` | `stepPast`, `takeUp`, `silentStep` | the seating taken, and that a silent step allows it |
| `HandsOn`, `Reads` | `relayOf`, `relayedOverMine`, `relayedForUnsigned` | which signatures go from seat to seat |
| `Plain`, `Keep` | `keepSig` | of a signer's signatures without a justification a seat keeps one, and each over a seating it signed itself |
| `JoinTo` | `joinLate` | a reserve signs once every other member did, or five did and only reserves ranked below it are missing (#6985, ruled 2026-12-24) |
| `Wait` | `SILENT_STEP_MS` | see below |

## Bounds and assumptions

- Five seats of seven drawn, threshold 3. `Lead` is 3, not threshold - 1 = 2: in the code the four others always count two honest ones, and here two bad ones would do.
- `Quorum` is 3, the threshold, for the code's five. One fewer is two here, and both can be bad; in the code four signers count two honest ones at least. So
  `X3` shows why the threshold is asked, not that four of seven would do the same harm.
- `Wait` passes once no tick changes anything: 12 s are longer than the honest seats need to hear each other. A slower net is not in the model.
- The model starts when the grace ends, every honest member having signed the first seating and heard the others, and stops at the first certificate.
  What follows, also of two certificates, is `../seating-seen` and `../seating-steps`.
- `Early` is a seating a seat signed at the close and left by #738 (#5860's replay). A seating past the first is due one `Wait` after the path came to it.
  The code counts from when the path could have come to it, so a seat on another seating meanwhile waits longer here than there.
- Links are not cut in the model: honest seats hear each other. Cut lines are the last random plans of `seating-bad-members-6984.test.js`.
- A first signature of a bad member is over the first seating or over itself alone. `Shown` is what it showed one seat before the grace ended.
- `Offers`: what a bad member may sign. It gives each to any honest seat at any time after the grace; `AtClose` is held by all from the start.

## Not modelled

- That a second signature without a justification counts for a seating the seat signed only (ruled 2026-12-24, #6985): `Keep` keeps every signature over a
  seating other than the first one or the signer alone at every seat, signed there or not. The test named "c19973" in `seating-bad-members-6984.test.js` covers it.
- A first seating signed late, just before the grace ends: every honest member has signed `S` long enough ago. The same file tests it ("shown at close + 74 s").
- A PRESENT that reached some seats alone (`seating-bad-members-6984.test.js`, "reached half of the seats"): `Held` is the same for all.
- That a seat hands on the others' signatures over four of its seatings at most, and #738's moves when `stepPast` names no step.
- Before the grace: #738's moves, and a seating with a dead seat whose PRESENT is held (`seating-bad-members-6984.test.js`).
- A reserve that signed before the grace ended, without a member only its own line failed to reach (`seating-bad-members-6984.test.js`, "reached by a single seat").
- A seat that followed the leading list (#4891): it makes no silent step, before and after this change.
- Which bytes a silent step carries, its cap of 8, a restart, the start of the round, seats of two versions.

## Scenarios

| Scenario | Expected | What it is |
|---|---|---|
| `B1_base_later_seating_dead_seat_6984` | violates `P1_Certificate` | 70bc968ee5: a member signs a seating with a dead seat in it |
| `B2_base_two_reserves_6985` | violates `P1_Certificate` | 70bc968ee5: two members silent, two reserves enter together |
| `F1_later_seating_dead_seat` | holds | as B1, with no wait |
| `F1_reached` | violates `W_OnlyFirst` | F1 reaches a step past the member |
| `F2_two_reserves` | holds | as B2, with no wait |
| `F2_reached` | violates `W_ReserveWaitsForAll` | F2 reaches a reserve that signed before the one below it |
| `F3_silent_first_reserve` | holds | a member and the first reserve silent |
| `F4_two_sign_at_any_time` | holds | two members sign the first seating and those past the other |
| `F4_reached` | violates `W_SeatsTogether` | F4 reaches seats on different seatings |
| `F5_two_sign_without_seen` | holds | the same, and no signature over a later seating has a SEEN |
| `F6_two_lure_a_reserve` | holds | two members sign a seating with both reserves in and three honest members out |
| `F7_signed_the_next_one_early` | holds | one member silent, and an honest seat signed the seating past it at the close |
| `F8_one_shows_another_first_signature` | holds | one member shows two seats a first signature over itself alone, the other is silent |
| `F9_two_show_another_first_signature` | holds | each of two members shows other seats a first signature over itself alone |
| `F10_first_signatures_at_any_time` | holds | the two show any seat either first signature at any time |
| `F11_reserve_waits_for_a_late_member` | holds | one silent, the other signs the seating past it at any time |
| `X1_handed_on_over_the_current_seating` | violates `P2_BeforeStart` | as F4, but a seat that moved hands on nothing over the seating it left. A guess: if it holds, handing on is not needed for F4 |
| `X2_reserves_wait_for_each_other` | violates `P2_BeforeStart` | as F2 without the ruling: both wait, and the wait passes |
| `X3_reserve_signs_below_the_threshold` | violates `P2_BeforeStart` | as F6, but a reserve signs on one signature fewer and is lost to the seating the others go to |
| `X4_the_wait_counts_from_its_own_signature` | violates `P4_KeepsWhoSigns` | as F7, but the wait counts from the seat's own signature: the fault of `336c5c9cee` |
| `X5_only_the_first_signature_kept` | violates `P1_Certificate` | as F8 with the rule of `a1c038e4d6` |
| `X6_only_the_first_signature_kept_two` | violates `P4_KeepsWhoSigns` | as F9 with that rule |
| `X7_reserve_left_as_the_member_signs` | violates `P5_KeepsReserve` | as F11, but a reserve is left although the last member above it has only just signed |
