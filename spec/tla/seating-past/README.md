# Past the silent grace, with two bad members

Kanban #6984, #6985. Mirrors commit `3d8309e559`. Run on 2026-12-24 with TLC 1.7.4, one worker: each scenario
that holds was searched to its end. `COVERS` names the mirrored code.

At close + 75 s a seat may leave a member that did not sign its seating. A dishonest member can sign a seating nobody can go to, and two reserves can wait
for each other. At commit `70bc968ee5` either one leaves the round without a certificate.

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `P1_Certificate` | Some honest seat ends with every signature and SEEN of a seating. | the players: the round takes no entries |
| `P1_NeverStuck` | `P1` as an invariant, for the large scenarios (`SafeSpec`, no fairness): where nothing can change any more there is a certificate. That it says the same as `P1` for the rule "code" is argued at its definition, not checked. | as `P1` |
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
- `Offers`: what a bad member may sign. It gives each to any honest seat at any time after the grace; `AtClose` is held by all from the start. Not to a seat
  that signed nothing, unless the seating has that seat in it: the code reads no other there. Nor, under the code's rule, what another honest seat hands
  that seat already (`Told`): its next tick reads it.
- **Two offers at a time.** With all four of two bad members free (their first signatures and the later ones, or two first ones each) TLC did not finish in
  ten minutes. `F4`, `F4b` and `F4c` take one offer of each member (both first signatures make the certificate), `F11` two of one, `F10` and `F10b` one member at any time and the other as `F9` has it.
  Three or four free at once are not proven.
- `F4b` and `F4c` have the last reserve down, or they do not finish: `P5` is not asked there. `F4`, `F5`, `F10` and `F11` ask it with both reserves.

## Not modelled

- Slash_presigs, which checks a seat pays for (#7440, `seating-checked-once-7440.test.js`), and a post at a seat that cannot draw (#7421).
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

| Scenario | Result | Distinct states | Time | What it is |
|---|---|---|---|---|
| `B1_base_later_seating_dead_seat_6984` | violates `P1_Certificate` | 1 | 2 s | 70bc968ee5: a member signs a seating with a dead seat in it |
| `B2_base_two_reserves_6985` | violates `P1_Certificate` | 312 | 3 s | 70bc968ee5: two members silent, two reserves enter together |
| `F1_later_seating_dead_seat` | holds | 513 | 3 s | as B1, with no wait |
| `F1_reached` | violates `W_OnlyFirst` | 2 | 1 s | F1 reaches a step past the member |
| `F2_two_reserves` | holds | 156 | 1 s | as B2, with no wait |
| `F2_reached` | violates `W_ReserveWaitsForAll` | 23 | 1 s | F2 reaches a reserve that signed before the one below it |
| `F3_silent_first_reserve` | holds | 819 | 6 s | a member and the first reserve silent |
| `F4_two_sign_at_any_time` | holds | 39,936 | 19 s | two members never sign the first seating; each signs the one past the other, at any time |
| `F4_reached` | violates `W_SeatsTogether` | 2 | 1 s | F4 reaches seats on different seatings |
| `F4b_first_signature_late` | holds | 104,715 | 56 s | one member signs the first seating at any time, the other the one past it; the last reserve is down |
| `F4b_reached` | violates `W_NoneKeeps2` | 39 | 1 s | F4b reaches an honest seat that left member 4 and kept member 2, whose first signature came late |
| `F4c_first_signature_late_other_member` | holds | 104,715 | 53 s | as F4b, with the two members changed round |
| `F5_two_sign_without_seen` | holds | 39,936 | 20 s | the same, and no signature over a later seating has a SEEN |
| `F6_two_lure_a_reserve` | holds | 159,744 | 80 s | two members sign a seating with both reserves in and three honest members out |
| `F7_signed_the_next_one_early` | holds | 272 | 2 s | one member silent, and an honest seat signed the seating past it at the close |
| `F8_one_shows_another_first_signature` | holds | 458 | 4 s | one member shows two seats a first signature over itself alone, the other is silent |
| `F9_two_show_another_first_signature` | holds | 2,048 | 4 s | each of two members shows other seats a first signature over itself alone |
| `F10_first_signatures_at_any_time` | holds | 174,472 | 75 s | one member showed the seats different first signatures, the other shows any seat either one at any time |
| `F10b_first_signatures_at_any_time_other_member` | holds | 174,464 | 75 s | as F10, with the two members changed round |
| `F11_reserve_waits_for_a_late_member` | holds | 6,655 | 5 s | one silent, the other signs the seating past it at any time |
| `F12_shown_to_one_seat` | holds | 458 | 1 s | one silent, the other showed its first signature to one seat alone just before the grace ended |
| `X1_handed_on_over_the_current_seating` | violates `P1_NeverStuck` | 46 | 1 s | as F12, but a seat that moved hands on nothing over the seating it left: the seats go past different members and stay there |
| `X2_reserves_wait_for_each_other` | violates `P2_BeforeStart` | 33 | 1 s | as F2 without the ruling: both wait, and the wait passes |
| `X3_reserve_signs_below_the_threshold` | violates `P4_KeepsWhoSigns` | 416 | 2 s | as F6, but a reserve signs on one signature fewer: it signs a seating without three honest members |
| `X4_the_wait_counts_from_its_own_signature` | violates `P4_KeepsWhoSigns` | 19 | 1 s | as F7, but the wait counts from the seat's own signature: the fault of `336c5c9cee` |
| `X5_only_the_first_signature_kept` | violates `P1_Certificate` | 33 | 1 s | as F8 with the rule of `a1c038e4d6` |
| `X6_only_the_first_signature_kept_two` | violates `P4_KeepsWhoSigns` | 8,598 | 47 s | as F9 with that rule |
| `X7_reserve_left_as_the_member_signs` | violates `P5_KeepsReserve` | 691 | 5 s | as F11, but a reserve is left although the last member above it has only just signed |

`X6` breaks `P1_Certificate` too: TLC names the one it comes to first.
