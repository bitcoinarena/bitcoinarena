# The losses of a slash: several signers read one round and must sign one table

Kanban #6109. Mirrors commit `53c5f4ee15` (kanban #6136 moved the reading's decision into `tableReading`, #6134 the losses into `lossesIn`; since #7530 the join, the count, the table and its losses run in pieces between answers already received, over values no one else changes; a long reading is asked again when its turn comes, and counts its answers as one that began then). `node/` = `packages/arena-node/src/`.

When a server is slashed, each signer asks the round's seats how the round settled (GET /audit-run), computes who lost what,
builds the payout table and signs it. A signature given is served for good. A seat may be dishonest: it may list entries that
never were in the round, deny one that was, and tell each signer something else. Honest seats may lack an entry or be down.

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `P1_RightTable` | Every signed table is the one the round's real entry gives. | the harmed player: paid too little, or not at all |
| `P5_NotAsIfAbsent` | A signer that heard of the real entry from an honest seat signs only the right table. | the same |
| `P6_LockWaited` | A signer that heard of the real entry signs only after that entry's stake lock is gone. | the others: a loss is paid that the round may still settle |
| `P4_OneTable` | All signed tables are the same one. | everybody: signatures on two tables may complete neither |
| `P3_AllSignOne` | In the end every signer signs one same table. | the harmed player: paid late or not at all |

## Result

**The rule in the code signs no wrong table in these scenarios, except in L2.** An earlier version of this file said "no signed table is
wrong" of commit `4f509cce4e`. That was not true: the model then had one made-up entry and no amounts, so nothing could cancel. With two made-up
entries, amounts and the lock check, that rule fails in
every scenario named `r1`.

- **L1, a wait one seat can cause.** Where an entry with no run changes the losses (`Matters`: a forfeit of a lost entry), one
  dishonest seat's made-up entry keeps every signer waiting. The answers cannot tell it from an honest entry few seats hold. The same
  holds where the proof's rows name the player.
- **L2, an entry nobody mentions.** Every honest seat that holds the entry is down, and the seats that answer are a majority without
  it. A signer cannot wait for what no one tells it.

## Action and definition to code

| In the model | Code | What is mirrored |
|---|---|---|
| `Ask`, `EndPass` | `node/server.js` `settledRunOf`, `lossesFor` (behind `slashLossesFor`) | one question to each seat, each answered at its own time, then one reading |
| `EndPass` | `node/server.js` `lossesIn` | the reading of the losses itself, which an escrow's closing uses too, over the entries that closing names (`slashLossesOver`, spec/tla/slash-close) |
| `Answered`, `Listing` | `node/arbiter.js` `joinAuditRuns` | who listed what |
| `Majority`, `Counted`, `Heard` | `node/arbiter.js` `settledEntries` | an entry counts by a majority of the round's seats or by its FINAL signatures; too few answers: wait |
| `Unsure`, `HasRun` | `node/arbiter.js` `settledEntries` | every other listed entry, with its run when five signed it and no counted entry accounts for it |
| `OpenWait` | `node/arbiter.js` `tableReading`, `canMove` | an unsure entry that can move money either way makes the table wait, before the lock check |
| `LocksGone`, `kept` | `node/server.js` `namedRoundSettled` | a counted loser's lock must be gone; what is remembered is the lock, not the round |
| `Same` | `node/arbiter.js` `tableReading` | the other unsure entries: the same table with and without them |
| `signed` | `node/slash-release-run.js` `release` | a proposal, once signed, stays served |

`Rule`: `union` is the code before #6109; `answered` counts by a majority of the seats that answered; `round` by a majority of the round's
seats and leaves the rest out; `r1` is `4f509cce4e`; `allornone` is `9e592ed0fe`; `roundmemory` is the code with the round remembered as
settled; `code` is the code.

## Bounds and assumptions

- Three seats, one of them dishonest, two signers, one real entry and two made-up ones. A majority is two.
- An honest seat goes down at most `Outages` times.
- Amounts are small numbers: the harmed player is owed `Gain`, and each made-up entry that weighs takes `Dilute` off. 99 stands for "another
  table" where an entry with no run changes it.
- `Played`: five seats signed the real entry's run, and whoever lists the entry shows them. Dishonest seats cannot make five such
  signatures; they can show these under a made-up entry (`FakeRun`).
- `Hiders`: a made-up entry that gives, beside the real one, the table there is with neither. In the code: a forfeit reads the lost stake off the
  lost player's first entry.

## Not modelled

- The two seats held in reserve. They hold no entries and are not heard, but they may vote: at the real sizes four dishonest keys of
  the nine drawn are enough, not four of the seven that sat.
- The panels' thresholds, the peg-ins, the fallback and the return of the hold. The model asks only what each signer signs.
- What else a FINAL decides. Here it only makes an entry count. In the code it also decides whether a contradicted result cost anything (only a
  run that settled can have), and whether a corrected run replaces the first.
- An entry with no stake. `N3`'s constants with `Played = FALSE` stand for one: no run, no money, and a lock that is asked for. They break
  `P6_LockWaited`. The code asks for no lock of an entry with no stake, and no honest seat holds such an entry in a paid round.
- The offences that pay no player (`canOwe` in `node/arbiter.js`). At a seat their table is empty whatever the entries are, so it waits for no entry.
- The arbitration tool's later proofs of a round. They hand `tableReading` the results the earlier ones corrected (`corrected`). The same test file
  runs them (`SLASH_LATER=8000` for a long run).
- The height from which a held lock counts as gone back to its player.
- The payout rule itself, which entry id a table names, and which entries can hide which. The seeded search in
  `packages/arena-node/test/slash-made-up-entry-6109.test.js` runs the real code over these (`SLASH_SEARCH=20000` for a long run).

## Run

TLC 1.7.4, from this folder: `java -cp tla2tools.jar tlc2.TLC -config F1_code_all_hold.cfg SlashLosses.tla`. The first line of each
`.cfg` says what to expect. `COVERS` lists the code this model mirrors: when a piece changes, the model is checked against it again.

## Results

TLC 1.7.4 with 2 workers, the longest run under 3 minutes. Every "holds" is a complete search. "Steps" is the length of the shown bug path, or
the depth of the complete search. Scenarios with the same letter and number have the same constants and differ in `Rule` alone, so each one that
holds has a partner that fails.

| Scenario | Result | Distinct states | Steps | Meaning |
|---|---|---|---|---|
| `F1_code_all_hold` | holds, `P3` too | 187,200 | 19 | every honest seat holds a settled entry, seats go down and come back |
| `F1x_union` | violates `P1_RightTable` | 2,727 | 5 | the card: one dishonest seat lists a made-up entry |
| `F1x_union_two_tables` | violates `P4_OneTable` | 55,548 | 9 | it tells one signer and not the other |
| `F1x_answered` | violates `P1_RightTable` | 5,261 | 6 | the majority taken of the seats that answered, the honest ones down |
| `F2_code_one_lacks` | holds, `P3` too | 20,800 | 16 | one honest seat lacks a settled entry: its FINAL signatures count it |
| `F2x_round` | violates `P1_RightTable` | 1,313 | 5 | a majority of the seats leaves it out |
| `F3_code_no_run_matters` | holds | 20,800 | 16 | an entry with no run that changes the table, few seats hold it |
| `F3x_round` | violates `P5_NotAsIfAbsent` | 369 | 4 | it is left out |
| `F4_code_matters_all_hold` | holds | 187,200 | 19 | made-up entries that would change the table |
| `F4x_union` | violates `P1_RightTable` | 2,727 | 5 | they do |
| `N1_code_cancelled` | holds | 6,400 | 15 | two made-up entries cancel an honest one few seats hold |
| `N1x_r1` | violates `P5_NotAsIfAbsent` | 188 | 4 | both readings match, and the honest entry is dropped |
| `N1x_r1_two_tables` | violates `P4_OneTable` | 6,058 | 9 | one signer is shown the made-up entries, the other the honest one |
| `N2_code_rows_name_the_player` | holds | 6,400 | 15 | the same where the proof's rows name the player and no run is needed |
| `N2x_r1` | violates `P5_NotAsIfAbsent` | 188 | 4 | the same fault |
| `N3_code_lock` | holds | 26,000 | 17 | the held lock of a loser few seats hold |
| `N3x_r1` | violates `P6_LockWaited` | 576 | 4 | its lock is not looked at |
| `N4_code_lock_memory` | holds | 272,900 | 19 | a signer whose first reading did not have the loser at all |
| `N4x_roundmemory` | violates `P6_LockWaited` | 88,274 | 10 | the round is remembered as settled |
| `N5_code_final_arrives` | holds, `P3` too | 12,800 | 16 | FINAL signatures arrive between two readings, or in the middle of one |
| `N5x_r1` | violates `P4_OneTable` | 10,066 | 9 | one table before them and another after |
| `N6_code_undecided` | holds, `P3` too | 6,400 | 15 | an entry with no run that a silent seat could tip, and that changes nothing |
| `N6x_r1` | violates `P3_AllSignOne` | 6,400 | 15 | the signers wait for the silent seat |
| `N7_code_hidden` | holds | 20,800 | 16 | a made-up entry with no run hides an honest one with no run |
| `N7x_allornone` | violates `P5_NotAsIfAbsent` | 370 | 4 | all of them and none of them give one table, the honest one alone gives another |
| `L1_code_one_seat_holds_it_up` | violates `P3_AllSignOne` | 6,400 | 14 | limit L1 |
| `L2_code_holder_down` | violates `P1_RightTable` | 3,955 | 6 | limit L2 |
| `W1_witness_waits` | violates `W_NeverWaits` | 1,522 | 5 | expected: a pass can end without a table |
