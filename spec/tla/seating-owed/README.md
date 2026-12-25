# A seating certificate and what a start still owes it

Kanban #5530. `node/` = `packages/arena-node/src/`. `COVERS` names the mirrored code.

A seat keeps a seating certificate and then writes its seated into the round. A crash, a throw or a round not held yet leaves the second write out, and
the next start repairs it (#1940). Before #5530 a start read every certificate it ever kept to find such a one. Now a row of `seat_owed` stands for each
certificate until its write-in is read back; the store's own triggers write the row inside the certificate's statement.

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `P1_WrittenInAtLast` | Every certificate kept of a round held is written in at last. | the round's players: this seat names another committee than the others |
| `P2_OwedWhileMissing` | A certificate that is not written in has its row at every moment. | the same: a start that reads the rows alone would miss it |

## State of the runs

Run on 2026-12-25 with TLC 1.7.4: all eight as the table says, none at a cap; the largest is `O2_owed_old_store_and_old_lives` with 39,016 states.

| Scenario | Rule | Expects |
|---|---|---|
| `B1_base_full_walk` | `full`, the code before #5530 | holds |
| `O1_owed`, `O1_reached` | `owed`, the code | holds; the witness fails: a start does repair |
| `O2_owed_old_store_and_old_lives`, `O2_reached` | `owed`, on a store from before it, the older version back for a while | holds; the witness fails: what the older version left is repaired |
| `X1_mark` | `mark`: walk on from the last certificate seen | `P1` fails: one replaced in place, or one whose round comes later, is behind the mark |
| `X2_rows_in_code` | `incode`: the code writes the row, no trigger | `P1` fails: the older version writes none |
| `X3_row_ends_first` | `early`: the row ends before the write-in | `P1` fails: a crash between the two |

## Action to code

| In the model | Code | What is mirrored |
|---|---|---|
| `Start` | `node/seating-agent.js` `seatingAgent`, the `seat_owed` transaction | the table, its triggers and a row for every certificate, once |
| `Keep` | `keepCertOnce`, `replaceCert` | the certificate and, by the trigger, its row in one transaction |
| `WriteIn`, `EndRow` | `writeIn`, `writtenIn`, `owedNoMore` | the write-in, then the row, only if the signer nodes are the seated |
| `Walk` | `settleOwed`, `replayOne` | one page a turn; read, written in and ended without letting the loop go |
| `Arrive` | `round.js` `open`, `roster.js` `assignSignerNodes` | a round held after its certificate, with the certificate's seated or not yet |
| `Prune` | `transcript-prune.js` | the round and certificate go, the row stays until a walk |
| `Crash`, `Restart` | the process | at any step; a walk is made once a life, so what it could not repair waits for the next start |

`keepCert` is one turn of the loop: between its steps only a crash can come (`busy`).

## Bounds and assumptions

- Two rounds, one page of one certificate, one replacement in place. No clock and no rowid is in the rule, so neither is in the model.
- Once written in, a round's signer nodes stay the certificate's: `assignSignerNodes` runs only for a round without signer nodes and asks `seatedFor`
  first; `seatTable` and `reseatTable` write what `seatedFor` answers. One exception: an early reseat (#4455) gives a table's first round other signer
  nodes. The walk before #5530 put the certificate's back at the next start; now the reseat's stay.
- A crash loses the newest commits at most, in order (the WAL): that is a crash a little earlier.

## Not modelled

- A store that lost the table or a trigger: the start makes what is missing again and owes every certificate once, as for a store from before it.
- The reseat row (`seat_reseats`): it is written in the certificate's transaction, so only certificates from before that lack one. The walk ends a
  certificate's row when both are there (`reseatSettled`).
- An equivocated certificate: it seats nothing and stays owed; when it stands again `replaceCert` owes it once more.
- A page whose rows cannot be ended (the store refuses the write): they stay owed and the next start walks them again. In the model the walk ends
  every row it may.
- A write-in that can never take (a check-in with entries, a round that names its nodes) stays owed and is tried at each start, as before.
