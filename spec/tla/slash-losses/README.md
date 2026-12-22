# The losses of a slash: several signers read one round and must sign one table

Kanban #6109. Mirrors commit `3b95ef965c`. `node/` = `packages/arena-node/src/`.

When a server is slashed, each signer asks the round's seats how the round settled (GET /audit-run), computes who lost what,
builds the payout table and signs it. A signature given is served for good. A seat may be dishonest: it may list an entry that
never was in the round, deny one that was, and tell each signer something else. Honest seats may lack an entry or be down.

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `P1_NoMadeUpEntry` | No signed table counts an entry only dishonest seats list. | the harmed player: part of the payout goes elsewhere |
| `P1_NoEntryLeftOut` | No signed table lacks the real entry. | its player: owed money and not paid |
| `P5_NotAsIfAbsent` | A signer that heard of the real entry from an honest seat never signs a table that depends on it without it. | the same |
| `P4_OneTable` | All signed tables are the same one. | everybody: signatures on two tables may complete neither |
| `P3_AllSignOne` | In the end every signer signs one same table. | the harmed player: paid late or not at all |

## Result

**With the rule in the code no signed table is wrong**, as long as each entry has a holder that answers (L2). Two limits remain:

- **L1, a wait one seat can cause.** Where the losses depend on an entry with no settled run (`Matters`: a forfeit of a lost entry, an
  off-table claim whose proof carries the FINAL rows), one dishonest seat's made-up entry keeps every signer waiting. The seats'
  answers cannot tell it from an honest entry few seats hold.
- **L2, an entry nobody mentions.** Every honest seat that holds the entry is down, and the seats that answer are a majority without
  it. A signer cannot wait for what no one tells it. Two signers asking at different times can then sign different tables.

`F5` was a fault of this change's first draft: an unsure entry was compared without its run, so a run five seats had signed was
passed over. The scenario holds since the run goes with the entry.

## Action and definition to code

| In the model | Code | What is mirrored |
|---|---|---|
| `Ask`, `EndPass` | `node/server.js` `settledRunOf`, `slashLossesFor` | one question to each seat, each answered at its own time, then one reading |
| `Answered`, `Listing` | `node/arbiter.js` `joinAuditRuns` | who listed what |
| `Majority`, `Counts`, `Heard` | `node/arbiter.js` `settledEntries` | an entry counts by a majority of the round's seats or by its FINAL signatures; too few answers: wait |
| `Unsure`, `Decided` | `node/arbiter.js` `settledEntries`; `node/server.js` `slashLossesFor` | the losses with and without an unsure entry must be the same |
| `signed` | `node/slash-release-run.js` `release` | a proposal, once signed, stays served |

`Rule`: `union` is the code before #6109, `answered` a majority of the seats that answered, `round` a majority of the round's seats
that leaves out what most seats lack, `code` the merged rule.

## Bounds and assumptions

- Three seats, one of them dishonest, two signers, one real and one made-up entry. A majority is two.
- An honest seat goes down at most `Outages` times.
- `Played`: five seats signed the real entry's run, and whoever lists the entry shows them. Dishonest seats cannot make five such
  signatures. A run of the player's real entry shown under a made-up one is not modelled: the code sees that the real entry
  accounts for it, and the tests hold that.
- An entry with neither `Played` nor `Matters` changes no amount, so no scenario has it.

## Not modelled

- The two seats held in reserve. They hold no entries and are not heard, but they may vote: at the real sizes four dishonest keys of
  the nine drawn are enough, not four of the seven that sat.
- The panels' thresholds, the peg-ins, the fallback and the return of the hold. The model asks only what each signer signs.
- Amounts. Two tables with the same entries count as the same.

## Run

TLC 1.7.4, from this folder: `java -cp tla2tools.jar tlc2.TLC -config F1_code_all_hold.cfg SlashLosses.tla`. The first line of each
`.cfg` says what to expect. `COVERS` lists the code this model mirrors: when a piece changes, the model is checked against it again.

## Results

TLC 1.7.4 with 2 workers, each run under 10 s. Every "holds" is a complete search. "Steps" is the length of the shown bug path, or the
depth of the complete search.

| Scenario | Result | Distinct states | Steps | Meaning |
|---|---|---|---|---|
| `B1_union_made_up_entry` | violates `P1_NoMadeUpEntry` | 248 | 5 | the card: one dishonest seat lists a made-up entry |
| `B2_union_two_tables` | violates `P4_OneTable` | 1,628 | 9 | it tells one signer and not the other |
| `A1_majority_of_the_answers` | violates `P1_NoMadeUpEntry` | 4,188 | 7 | the majority taken of the seats that answered, the honest ones down |
| `R1_round_all_hold` | holds | 67,392 | 19 | a majority of the round's seats, every honest seat holds the entry |
| `R2_round_one_lacks` | violates `P1_NoEntryLeftOut` | 668 | 5 | one honest seat lacks a settled entry, the dishonest one denies it |
| `R3_round_few_hold` | violates `P5_NotAsIfAbsent` | 92 | 4 | an honest entry few seats hold is left out of a table that depends on it |
| `F1_code_all_hold` | holds | 67,392 | 19 | the code; in the end every signer signs the one table |
| `F2_code_one_lacks` | holds | 7,488 | 16 | the code on `R2`: the FINAL signatures count the entry |
| `F3_code_few_hold` | holds | 7,488 | 16 | the code on `R3`: nobody signs until a majority lists it |
| `F4_code_matters_all_hold` | holds | 67,392 | 19 | the code where the loss depends on an unsettled entry: no wrong table |
| `F5_code_no_final_one_lacks` | holds | 2,304 | 15 | a signed run and no FINAL, one honest holder: one table or none |
| `L1_code_one_seat_holds_it_up` | violates `P3_AllSignOne` | 2,304 | 14 | limit L1 |
| `L2_code_holder_down` | violates `P4_OneTable` | 9,441 | 10 | limit L2 |
| `W1_witness_waits` | violates `W_NeverWaits` | 594 | 5 | expected: a pass can end without a table |
