# Which of two complete seatings stands

Kanban #6477, ruled 2026-12-23. Mirrors commit `e1d577d1c9`; all scenarios run on 2026-12-26. `COVERS` names the mirrored code.

Two seatings E and L of one round are both complete. Members of both may have signed again, bound to a step from one to the other. The one more than
half of the members both seat stepped to stands; with no such majority, or one each way, the draw's order or the lower list hash decides
(`Undecided`). Two certificates of one seating may carry different steps. So a seat counts every step in the
certificates it holds, and hands those on. A signature it gathered itself counts once it stands in one of them.

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `P1_OneSeating` | In the end every seat names the same seating, and keeps it. | the players: seats of one round name two committees |
| `P2_LoneMovesNobody` | With one step at most each way, every seat that holds both seatings names the undecided one. | the players: one member picks the committee |
| `P3_SameShownSameSeating` | Seats that were shown both seatings and the same steps name the same one, whatever came first. | the players, as `P1` |
| `P4_Settles` | In the end no seat reads or hands on. | the seats' load |

`P3` holds by construction in every `F` scenario: under the code's rule a seat holds exactly what it was shown, and the seating is a function of that. It is
there for `X2`, where a seat drops a step, and `X3`, where one counts a step that is in no certificate, and proves nothing else. `P1` asks whether the
seats come to hold the same. `X2` is the rule of commit `ba370354be`, `X3` that of `e76292aec8`.

## Action to code

| In the model | Code | What is mirrored |
|---|---|---|
| `Ruled`, `Most` | `seatingMoved`, `seatingLater`, `seatingStanding` | more than half and at least two of the shared members, one way only |
| `Takes` | `keepCert`, `seatingBrings`, `weigh` | a new seating or a new step is taken in, though the seating the step leaves is not held yet, and all is weighed again |
| `Read` | `confirmRead` | another seat's answer: the seating it names with every step to it |
| `Hand`, `HandTold` | `handOn` | everything held, once per seat until something new is held |
| `Confirm` | `confirmRead`, `confirm` | most drawn seats name it, and with both held every other seat was handed them |
| `Give` | `POST /seating` | anyone hands a seat any copy that can be made of the signatures |

## Bounds and assumptions

- Three seats, three shared members, at most two copies handed in from outside. The seats are honest; a dishonest seat is a `Give`.
- A step is one signature, checked. `Hand` gives all in one step: in the code the certificates go one after another, the seating the other lacks first.
- `Back` always comes: a seat that never answers again is read for until the round is pruned.

## Not modelled

- Three or more complete seatings, a chain of steps in one signature, and a member that went to and fro.
- A round that took entries keeps its seating (#2083), and most drawn seats' seating taken by `supersede` there.
- The bound of 4 signatures of one member over one seating (`SEATING_SIGNATURES_MOST`): the members here sign a seating once with a step. So no result
  here says that seats still agree once a member passes the bound.
- How a signature that a seat gathered itself gets into a certificate, or does not: under the code's rule it is not there until it does (`seatingCopies`).
- Sizes and costs: what a post costs, the size rule (#6617), and a step that does not fit into the certificate a seat answers and goes beside it.
- A seat that confirms before its hand was taken: `Confirm` waits for a hand taken. The code confirms while the post is under way and reads again when it
  was not taken, and it confirms for good once the 8 tries are used up.
- A seat without a draw, which takes nothing in and reads again once it has one.
- The budget on `POST /seating` (#7026) and the 8 tries of `handOn`: a hand that failed is made again here.
- A restart (`seat_certs` and `seat_copies` are kept, what was handed is handed once more), the prune, a new attempt, a reorg.
- Entry close (kanban #5211): in a round of one a seating a seat learns of only after it does not move that seat, unless the round was entered under it. See `../seating-closed`.
- The page (`packages/arena-client/src/committee.js`): it asks `seatingStanding` over the certificates the seats answer.
- How the members come to sign the two seatings: `../seating-seen`.

## Scenarios

`B`: the rule before the ruling. `F`: the code. `X`: a rule not taken. `*_reached`: the partner that shows its scenario reaches the state it is about.

| Scenario | Expected | States | What it is |
|---|---|---|---|
| `B1_base_lone_step` | violates `P2_LoneMovesNobody` | 30 | before the ruling: one member's step moves a seat that is handed the copy with it |
| `F1_lone_step` | holds | 2,871 | one member steps, its step in some copies and not in others |
| `F2_most_step` | holds | 12,753 | two of three step, no copy need carry both, and the copies may come before the seating they step from |
| `F2_reached_apart` | violates `W_NoneApart` | 1,079 | F2 reaches two seats that hold both seatings and name different ones for a while |
| `F2_reached_steps_decide` | violates `W_NoStepMajority` | 130 | F2 reaches a seat that the steps decide for |
| `F3_both_ways` | holds | 74,499 | two of three step each way |
| `F4_far_seat` | holds | 1,985 | all confirmed L; the steps to E come while a seat is out of reach |
| `X2_drops_steps_from_no_seating` | violates `P3_SameShownSameSeating` | 9,036 | as F2, but a copy shown before the seating its steps leave says nothing, and that step is lost |
| `X3_counts_loose_step` | violates `P3_SameShownSameSeating` | 153 | one step in the certificates, and one seat counts a second step that is in none |
| `X1_stops_at_most` | violates `P1_OneSeating` | 7,614 | as F4, but a seat stops reading once most name its seating: the one out of reach is never handed E |
