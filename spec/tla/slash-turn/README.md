# One long reading of a slash at a time, and who waits for it

Kanban #7530. `node/` = `packages/arena-node/src/`.

To say what a slash pays, a seat asks the round's seats how the round settled (GET /audit-run). Dishonest seats can make their answers so long
that one reading fills most of the seat's heap, so only one such reading is held at a time. Every reading starts as a small one, bounded for
all its answers together: 6 MiB, and 131,072 of `[ { , :`, counted before any answer is parsed. One that passes the bound lets go of what it
has, and its ROUND takes a place at the end of the line. A turn runs with or without its asker.

There are two askers, and this seat does not tell a losses answer that is final from one that can change:

- **The seat's own pass** asks for the losses of a table (the release it proposes or signs, the fallback it builds) and of the closing of
  an escrow it builds itself (`node/slash-escrow-run.js` `pass`). It waits in line for its turn and builds on what that reading gave.
  Nothing is kept for it: its next ask reads again. Where its own round has a place already, its job is the first behind that place, in
  front of every job of the door.
- **The door** asks for the losses of an escrow's closing, for a holder that was asked for its signature (`checkEscrow`, which says
  `atDoor`), and for this seat's gathering of the bytes a later escrow's closing will read, which runs beside the pass
  (`node/slash-held-run.js` `gatherBytes`). Nobody stands at the door for a place: the asker is told at once to ask again. What its turn gave waits for the next ask of the same job, which takes it away. A refusal
  is so handed out once, and nothing goes by time. The losses of a closing are a function of what the job names (entries with their runs),
  and the closing keeps a good answer itself (`node/slash-held-run.js` `readLosses`).

Until 4067c7dd0c the pass's own closing asked as the door does. Told to ask again, it found no room where the door's jobs filled what is
remembered behind its round's place: `D2_same_round_many` is that, with the honest closing at the door. `D3_own_closing` is the same world
with the closing in the pass. A pass that builds closings now waits for each as it does for a table (`P10`), where it went on before.

A holder asked for its signature under a FALLBACK reads nothing here: it answers from the table its own pass built. That is
`spec/tla/slash-own-table`.

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `P1_OneInMemory` | At most one long reading is held at a time. | everybody: the seat's process ends |
| `P2_PlaceNotLost` | While a round waits, another is being read. | the harmed players: no slash is read again until a restart |
| `P3_OnePlacePerRound` | A round has one place while it waits or is read, whatever its askers name. | the rounds behind it: one slashed bond fills the line |
| `P4_DoorNeverWaits` | Only the seat's own pass waits in line. | every other asker: the door's 16 checks are held by those who wait |
| `P5_HonestAnswered` | Every honest ask is answered, beside asks that never stop. | the harmed players |
| `P6_SmallNeverWaits` | A small reading ends, even beside a long one that never does. | the players of every other round |
| `P7_KeptInBounds` | One answer for a job, no more answers than there is room for, no more of the door's jobs than fit behind a place. | everybody: kept answers fill the heap |
| `P8_PassReadsAnew` | The pass never builds on an answer that was kept. | the harmed players: a table of losses the seats no longer show is proposed and signed |
| `P9_GetsWhatIsThere` | Once the seats show the losses, who goes on asking is handed them. | the harmed players: a refusal handed out for ever |
| `P10_PassWaitBounded` | The pass waits for the rounds in line when it came, once more where its own round had a place. | every bond behind it in the pass |
| `P11_PassGoesOn` | Each ask of the pass is answered, again and again. | the harmed players |

## Action to code

| In the model | Code | What is mirrored |
|---|---|---|
| `Ask` | `node/slash-turn.js` `inItsTurn`, `onePlace` `answer` | the door's job takes its turn's answer away; a round that has its place is not read beside it |
| `Pass` | `node/server.js` `slashLossesFor`, and `slashLossesOver` without `atDoor` | `asked` is null: the job is the pass's own function, which no ask of the door can name |
| `SmallEnds`, `Over` | `inItsTurn`, `smallRead` | the first reading within its bound, or ended by it and its round put at the end |
| `Behind` | `onePlace` `take` on a round that has a place | the pass's job first, the door's last and once, while there is room |
| `Start` | `onePlace` `next` | the first in line is read in the step that frees the place |
| `Ends` | `onePlace` `next`, the end of a turn | the pass is given what was read; the door's answer is kept; the first job behind takes a new place at the end |
| `Room` | `onePlace` `keep` | the oldest answer of a round with more than 16 goes, then the oldest of all past 64 |
| `Settles` | the round's seats, not this one | a record comes in, a lock settles: the seats show other losses than before |
| `Again` | the asker's next pass | a filer asks again after "ask again", after a refusal, and for a table whose losses have changed |

`Rule`: `code`, or one fault. `by_job` keys the place by all that is asked; `keeps_read` waits with its first reading still held; `no_keep`
keeps no answer of the door; `no_order` remembers no job behind a place; `keeps_handed` leaves an answer when it is handed out; `pass_told`
tells the pass to ask again and hands it the kept answer; `pass_last` puts the pass's job behind the door's.

## Bounds and assumptions

- No time is in the model, and none in the code: nothing is kept or let go by a clock.
- `Keep` and `KeepRound` stand for 64 and 16, `Remember` for the 15 jobs of the door behind a place. `Wait` is the bound of `P10` for the
  scenario: 2 in E (two rounds in line), 3 in Q (two rounds, and the pass's own round had a place), 1 in D3 (one round, which had a place).
- Only the pass asks for a table's losses, and a pass asks for one reading at a time: its tables one after the other, then its escrows'
  closings (`node/slash-release-run.js` `pass`, `passing`, which waits for `escrow.pass`). What runs beside the pass asks as the door.
- The model is one seat. What several holders sign together is `spec/tla/slash-own-table`.
- NOT cured, as before, and now only of what is asked at the door (another holder's closing, this seat's gathering of bytes): `D2_same_round_many` (more proofs of a round named than are remembered) and
  `G2_room_for_one` (as many hostile long rounds as there is room for answers). Both go with the limit for each asker.
- A full reading ends (`A2_hung` drops that): each question to a seat ends after 15 s.
- Not modelled: how much one reading holds (measured on the ticket), and what is read. That is `slash-losses`.

## Run

`COVERS` lists the code this model mirrors: when a piece changes, the model is checked against it again. The first line of each `.cfg` says
what to expect. Run on 2026-12-26 with TLC 1.7.4: 31 of 31 as expected, none at a cap. The largest: `E3_pass_changes` holds with 82,135 states
(85 s), `E2_pass_same_round` with 45,933, `D3_own_closing` with 41,619, `E4_gathering` with 23,803, `E1_pass_waits` with 7,161,
`A1_code` with 5,853.

| Scenarios | Expected | Meaning |
|---|---|---|
| `A1_code`, `B1_code`, `D1_same_round` | hold | hostile and honest asks at the door: other rounds, one escrow with two proof sets, one round |
| `A2_hung` | holds | a full reading that never ends |
| `E1_pass_waits`, `E2_pass_same_round`, `E3_pass_changes` | hold | the pass behind hostile rounds, behind the door's jobs of its own round, and while the seats change |
| `D3_own_closing`, `E4_gathering` | hold | the pass's own closing where the door's jobs fill what is remembered, and beside this seat's gathering at the door |
| `H1_door_changes` | holds | a record comes in while the door asks |
| `G1_keep_small` | holds | room for one answer: the bounds |
| `A1_reached` to `3`, `D3_reached`, `2`, `E1_reached`, `E2_reached`, `2`, `G1_reached`, `H1_reached` | violate `R_...` | the states the properties are about are reached, and `Wait` is tight |
| `D1x_no_order`, `D3x_pass_last`, `E2x_pass_last`, `F1x_by_job`, `F1x_keeps_read`, `F2x_no_keep`, `F3x_keeps_handed`, `F4x_pass_told` | violate the property named | each fault is seen |
| `D2_same_round_many`, `G2_room_for_one` | violate `P5_HonestAnswered` | not cured, see above |
