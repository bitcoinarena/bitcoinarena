# A seating once entry is closed

Kanban #5211, #5216; ruled in #5206 and, for what this model showed, in #5211 on 2026-12-26. Mirrors commit `e1d577d1c9`: `Rule = "built"` is the code, `"base"` the code before
it, the others are designs it was chosen from. All scenarios run on 2026-12-26. `COVERS` names the mirrored code.

After entry close nobody signs a seating. A seat that holds no certificate takes one only when `needed` of the keys it seats name that seating as their own and list an
entry of a round it covers. The signatures of the certificate are checked before that. While a later round of its table is open a table's certificate is taken without.

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `P1_NoneSignedLate` | No seat on the new rule signs a seating after entry close. | the players: a committee made up when the entries are known |
| `P2_NoneWithoutEntry` | It takes no certificate after the close while no honest seat holds an entry. | nobody's money: a round nobody entered gets a committee |
| `P3_OneStood` | If it takes one, some certificate stood at an honest seat before the close, on a table before that of its last round. | as `P1` |
| `P4_ThatOneStood` | It was the one it takes. | the players: a seat names another committee than the one that holds their entry |
| `P5_EnteredIsServed` | In the end every seat holds a certificate of a round that `needed` honest members of one seating hold an entry of. | the players: their round lacks a seat |
| `P6_NoNewSplit` | Where at most one seating stood before the close, all name one in the end. | as `P4` |
| `P7_StoodIsServed` | In the end every seat holds a certificate that stood before the close, entered or not. | a table that nobody entered yet |
| `P8_NeverEntered` | No `needed` honest members ever hold an entry. Bad where it holds. | the players: the entry is no member, their stake goes back |
| `P10_OpenTableIsServed` | While a later round of the table is open, a certificate that stood is held by every seat. | the players of that round |
| `P9_IdleMeets` | Two seatings that both stood before the close, nobody entered: the seats end on one, on a table while a round of it is open. | the players of the table's later rounds |
| `P11_NoneTurnsLate` | Every certificate held stood before the close (on a table of its last round). | as `P4` |
| `P12_EnteredMeets` | In the end, on a table after the close of its last round, all name the seating under which `needed` honest members hold an entry. | the players: their round lacks a seat |

## Result

- **The rule built** (`K`): it holds with two overlapping seatings (`K1`, `K9` on a table), one (`K2`), on a table while a later round is open (`K3`: three seats that were away take the
  certificate, and all seven hold an entry of a later round) and past the close of its last round (`K4`), and with two old seats beside two dishonest ones (`K5`). An entry
  the seat holds itself is not proof enough (`X6`): it may have come in under the other seating.
- What it costs (the price the ruling took): a certificate that stood in time is refused after the close, for good, by a seat that missed it, in these cases.
  - One round entered at four of seven, the others away across the close: it is never played (`K7`).
  - A certificate that seats only as many as an entry needs, the late seat among them: the seat never takes it, as one fewer than needed are left to name it and list the
    entry. With six seated and one more of them away it is the same.
  - Two seats of seven stay silent: a seat that missed the round's certificate cannot take it after the close, because five other seats must name that seating. The round
    is then not played, its stakes go back, and the seat is back for the table's next round (`K11`). That the seat signed the seating itself before the close does not
    count as one of the five: "I agreed to it" is not "it stood" (`X8`, one dishonest seat of two is enough there).
  - A table past the close of its last round: as one round. While a later round is open nothing is lost (`K3`), but for the next point.
  - A seat that comes back between two check-ins of a table to sign a first round already closed signs nothing: if no certificate stood, the table waits for its next check-in.
- **An entry proves that a certificate stood, not which one** (`L1`, `L2`). The members of two seatings overlap. A dishonest member that held back its signature over one
  of them completes it after the close, and the holders of the other one's entry are counted for it. `S1` holds: a holder counts only while it names that seating as its
  own, and a held certificate is not replaced after the close without an entry. The first part alone is not enough (`X4`).
- The second part must not hold on a table while a round of it is open: there the seats that hold two certificates have to meet before that round is entered (`X5`). After
  the close of its last round it must hold, or the seats that were there turn to the seating completed late, in the 15 s the door still takes an entry, and a late seat
  follows them (`X7`). Two groups that did not meet by then meet if a round was entered under one of them (`K10`). If none was, they stay apart (`K10_reached_apart`): no
  round of that table is played, as with one round.
- Seats on the code before count like dishonest ones: the rule keeps a late certificate out while both together are fewer than `needed` (`M1`, `M2`).
- A seat on the new rule among old ones is served whenever the round was entered (`M3`).
- Three of seven members away across the close is the first of those cases: they never take the certificate, and a round entered at the other four
  is not played (`M4`; before, it could be, if they were back within 15 s, `M4_base`). Without the exception for a table a later round of which is open, a table nobody entered
  yet stayed with four seats (`T1`, `T3`; before, they took it, `T2`).

`L3` and `O1` were shown on the code before, at protocol 40, as well: a seat that took the late seating with an entry held stays on it though the eight others show the other one, and
one that held the first without an entry moves to a seating handed 1 ms after the close.

## Action to code

`node/` = `packages/arena-node/src/`.

| In the model | Code | What is mirrored |
|---|---|---|
| `Sign` | `node/seating-agent.js` `joinLate`, `resign`, `signSeatingOf` | a signature over a seating the others signed; entry close is read right before it (`begun`: a tick that began before the close) |
| `Take` | `certify`, `keepCertOnce` | a certificate made of the signatures held (`certify`, before the close only), or a peer's (`mayTake`) |
| `Prove` | `askEntry`, `entryStands`; `node/server.js` `takeAcceptedEntry` | the entry named by enough witnesses is kept, then the certificate is judged again |
| `Replace` | `weigh`, `keepCertOnce` (`heldPastClose`, `lifts`) | after the close of the last round it seats: only toward the seating proved |
| `TableOpen`, `LastCloses` | `lastRoundOf`, `seriesEndIn` | a later round of the table is open for entries |
| `Evidence` | | the designs: evidence and taking in one step |
| `Move` | `weigh`, `confirmRead`, `seatsEntries` | the seating that stands of two; with an entry held only toward the one most drawn seats hold |
| `Enter`, `EnterLater` | `POST /entry`, `Round.enter` | a seat with a certificate takes an entry until 15 s after the close (`ENTRY_CLOSE_GRACE_MS`), from anyone |
| `DishonestSigns` | | a signature held back until it suits |

## Bounds and assumptions

- Seven seats of nine drawn, five needed; eight drawn in `L`, `S`, `X4`, `X5`, `O1` (a majority is five there too), seven where no reserve matters. One entry a round.
- The answers of an ask are used in one step. That is safe because a holder never loses an entry and an entry counts only once enough hold it.
- No seat restarts. The code keeps a certificate it asks an entry for in the store (`seat_entry_asks`) and asks on after a restart, in the pause it had reached; a test shows it, not the model.
- What an ask costs, how often it is made, which of a table's rounds it reads and that it finds the entry among junk ids are not in the model.
- `Take` allows every lie of the dishonest seats, `Quiet` none of their help.
- `K9`, `K10` and `X7` run at five seats of six drawn, four needed, one dishonest member in both seatings: the seats of `K1` on a table are too many states.
- A table's later round is entered as one, and its door takes entries 15 s after its close too; its certificate counts as having stood when a seat took it while that round was open.
- `S3` and its partner are run for one round: without an entry a table is the same.
- `P6_NoNewSplit` says nothing of two seatings that both stood before the close: which one stands then is `../seating-steps`.

## Not modelled

- The two roles, a legacy draw with game seats of its own, slash_presigs, locks as evidence, attempts, a check-in that seats the table's later rounds anew.
- A round that ends below the threshold (`voidEntry`), the prune, a reorg.

## Scenarios

`K`: the rule built. `B`: the code before ("today" in the table). `F`: the first ruling, one seating. `M`: old and new seats together. `L`: the first ruling, two seatings. `S`: that and the two additions. `X`: a rule not taken.
`O`: before the ruling took the guard. `T`: a table nobody entered. `*_reached`: the partner that shows its scenario reaches the state it is about.

| Scenario | Expected | States | What it is |
|---|---|---|---|
| `B1_base_signs_late` | violates `P1_NoneSignedLate` | 6 | today: a seat that was away signs after entry close |
| `B2_base_takes_without_entry` | violates `P2_NoneWithoutEntry` | 13 | today: a seat that was away takes a certificate of a round nobody entered |
| `B3_base_certificate_made_late` | violates `P3_OneStood` | 20 | today: a certificate completed after entry close, and an entry taken in the 15 s after it |
| `F1_away_unsigned` | holds | 5 | a seat away that had not signed |
| `F1_reached_unsigned` | violates `W_NoneLeftUnsigned` | 5 | F1 reaches a seat that is back, unsigned, with every other signature there |
| `F2_away_signed` | holds | 4,584 | one seat away that had signed, two dishonest members |
| `F2_one_dishonest` | holds | 12,080 | the same with one dishonest member: five others can hold the entry |
| `F2_reached_refused` | violates `W_NoneRefused` | 52 | F2 reaches a complete seating that a seat that was away leaves alone |
| `F2_reached_served` | violates `W_NotServed` | 11,972 | F2 reaches a round entered and served by a seat that came late |
| `F2_reached_taken` | violates `W_NoneTook` | 1,780 | F2 reaches a certificate taken after entry close |
| `F3_reached_served` | violates `W_NotServed` | 7,426 | F3 reaches a round entered and served by a seat that came late |
| `F3_reserve_away` | holds | 7,458 | a seat drawn and not seated, and one that is, both away |
| `F4_reached_taken` | violates `W_NoneTook` | 54,368 | F4 reaches a certificate taken after entry close |
| `F4_table` | holds | 669,082 | as F2 on a table: an entry in a later round counts |
| `K10_idle_two_on_a_table` | holds | 389,198 | both seatings stood, all there: the seats meet on one while a round is open, and on the one a round was entered under |
| `K10_reached_apart` | violates `W_NoneApart` | 8,318 | two groups that did not meet before the last close stay apart when no round was entered under one of them |
| `K11_two_silent` | violates `W_NoneLeftOut` | 3,624 | one round entered at four of seven, one seat away, the two others silent: it is left out for good (the price the ruling takes) |
| `K12_two_seats` | holds | 20 | a round of two seats, both needed, one away that had signed, the other dishonest |
| `K1_reached` | violates `W_NoTwo` | 24,398 | K1 reaches two complete seatings, the round entered and a late seat served |
| `K1_two_seatings` | holds | 25,058 | two seatings signed before the close, one completed after it, two dishonest, one away |
| `K2_one_round` | holds | 14,744 | one seating, one seat away, one dishonest |
| `K2_reached` | violates `W_NotServed` | 13,641 | K2 reaches a round entered and served by a seat that came late |
| `K3_open_table` | holds | 608,397 | a table, three away across the first close: while a later round is open they take its certificate |
| `K3_reached` | violates `W_NotAllHoldLater` | 424,098 | K3 reaches a later round that all seven hold an entry of |
| `K4_reached` | violates `W_NoneRefusedLast` | 928 | K4 reaches a certificate refused after the last close |
| `K4_table` | holds | 101,322 | a table, one away, one dishonest, also past the close of its last round |
| `K5_three_old` | violates `P3_OneStood` | 13,873 | three of them make the five |
| `K5_two_old` | holds | 34,112 | two seats on the code before beside two dishonest |
| `K6_one_new` | holds | 437,885 | one new seat among six old ones, all honest |
| `K7_entered_at_four` | holds | 1,377 | one round, entered at the four that stayed: it is never played (the price the ruling takes) |
| `K8_replaced_by_proof` | violates `W_NoneReplaced` | 35,314 | a held certificate gives way to the one an entry is proved under |
| `K9_reached` | violates `W_NoTwo` | 234,852 | K9 reaches two complete seatings, a round entered and a late seat served |
| `K9_table_two_seatings` | holds | 363,584 | K1 on a table: the other seating is completed after the close of its last round, whose door takes entries 15 s more |
| `L1_entry_of_the_other_seating` | violates `P4_ThatOneStood` | 18,086 | two seatings signed before the close, one completed after it: its entry is the other one's |
| `L2_kept_apart` | violates `P6_NoNewSplit` | 35,302 | the same: the late seat stays on the seating the others do not hold |
| `L3_base_other_seating` | violates `P4_ThatOneStood` | 1,714 | L1 today |
| `M1_two_old_two_dishonest` | holds | 21,464 | two seats of today beside two dishonest: four can lie or err, five are needed |
| `M2_three_old_two_dishonest` | violates `P3_OneStood` | 7,662 | three of today beside two dishonest make the five |
| `M3_one_new_none_dishonest` | holds | 424,813 | one new seat among old ones, all honest: it is served whenever the round was entered |
| `M4_base` | violates `P8_NeverEntered` | 293,780 | M4 today: they take it in the 15 s |
| `M4_reached_one_late_old` | violates `P8_NeverEntered` | 3,473 | M4 with one of the three on today's build: it takes the entry in the 15 s, and that makes five |
| `M4_three_late_all_new` | holds | 1,377 | one round, entered at the four that stayed: three late new seats refuse, five never hold it |
| `O1_moves_after_close` | violates `P6_NoNewSplit` | 32,356 | without the guard, and before this rule: a seat that holds a certificate and no entry moves to a seating completed after the close |
| `S1_reached_two` | violates `W_NoTwo` | 22,092 | S1 reaches two complete seatings, the round entered and a late seat served |
| `S1_same_and_guard` | holds | 22,610 | as L1, one round: a seat counts only while it names that seating as its own, and no held certificate is replaced after the close without an entry |
| `S2_same_table` | holds | 669,082 | as F4 with that rule |
| `S3_idle_two` | holds | 404,252 | both seatings stood before the close, nobody entered: without the guard the seats meet on one |
| `S3_reached` | violates `W_NoIdleTwo` | 3,531 | S3 reaches it |
| `T1_idle_table_three_away` | violates `P7_StoodIsServed` | 656 | a table seated in time and not entered yet, three members away: they refuse its certificate |
| `T2_base_takes_it` | holds | 885,437 | the same seats today, one round: they take it |
| `T3_table_three_away_never_five` | holds | 10,625 | as T1: the later round is never held by five |
| `X1_clock_read_once` | violates `P1_NoneSignedLate` | 5 | entry close read when the tick begins alone |
| `X2_one_seat_is_enough` | violates `P2_NoneWithoutEntry` | 17 | one seat's word: a dishonest one names an entry nobody holds |
| `X3_seated_alone_count` | holds | 690 | the same with the seated alone |
| `X3_unseated_count` | violates `P2_NoneWithoutEntry` | 24 | drawn seats the certificate does not seat count too (four needed here) |
| `X4_same_alone` | violates `P4_ThatOneStood` | 33,561 | S1 without the guard: seats move to the late seating in the 15 s and take the entry there |
| `X5_guard_on_a_table` | violates `P9_IdleMeets` | 2,934 | S3 with the guard: they never meet, and its later rounds are entered at two committees |
| `X6_own_entry_is_proof` | violates `P4_ThatOneStood` | 15,844 | as K1, but an entry the seat holds itself is proof enough: it was pulled under the other seating |
| `X7_table_moves_after_last_close` | violates `P4_ThatOneStood` | 249,987 | K9 when a held certificate gives way on a table after its last close too, as X4 for one round |
| `X7_turns_late` | violates `P11_NoneTurnsLate` | 2,130 | the same: seats that were there turn to the seating completed after the last close |
| `X8_own_signature_counts` | violates `P3_OneStood` | 19 | K12 when the signature the late seat made before the close counts as one of those that name the seating |
