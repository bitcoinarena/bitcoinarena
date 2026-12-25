# Whose signatures count where a table was seated twice

Kanban #6149, review of c718b122d7. `node/` = `packages/arena-node/src/`. What a holder reads once it knows the seats: `../slash-locked`.

A round of a table names no seating: its id hashes the series and the index, and it keeps the seats it had when its entries came. A holder outside
the round learns the seats from a certificate one of the signers hands it, and one signer may be dishonest.

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `NeverStuck` | Whatever a holder was handed before, one honest signer's answer lets it read the claim. | the claimant |
| `NeverRefused` | A holder reads a claim another honest holder shows it, though no signer answers. | every player the hoster owes |
| `NoLaterRead`, `NoOlderHanded` | Must fail: they show E1 is not empty. | |

## Scenarios

| Scenario | Rule | Result expected |
|---|---|---|
| `F1_first_stays_stuck` | before (c718b122d7): the first certificate handed that bears the ticket stays | violates `NeverStuck` |
| `F2_first_stays_refused` | the same | violates `NeverRefused` |
| `N1_newest_stuck` | not built: only the newest certificate known counts | violates `NeverStuck` |
| `E1_each_holds` | built: every seating the draw bears counts, the claim carries its certificates | holds |
| `E1_later_read_reached`, `E1_older_handed_reached` | as E1 | violate their checks |
| `E2_not_carried_refused` | as E1 without the certificates on the claim | violates `NeverRefused` |

## Actions and code

| Action | Code |
|---|---|
| `Fetch`, `Hands` | `node/ticket-seats.js` `fetchSeatings`, `signersOf`; `GET /seating` |
| `Uses`, `Bears`, `Reads` | `node/ticket-seats.js` `seatingsOf`, `judge` |
| `Asks` | `node/served-file-claims.js` `wireOf`, `node/server.js` `judgeSlashClaim` |

## Left out

- A forged certificate: it shows no seating (test/ticket-seats-6149.test.js).
- Signatures that make a threshold only across two seatings: `Bears` counts one seating, a node test shows it on real signatures.
- A round reseated between its ticket and its first entry, with the ticket signed by seats that left: a signer hands only the round's own certificate.
  What the holders do with a claim only some of them can judge is `../slash-disputed`, and an unsigned lock under the other seating `../slash-reseated`.
- The size of a request: past its bound for certificates a claim goes without (`E2`), and the holder needs one signer's answer.
- A claim that travels with the holders' words carries its certificates all the same: a statement is read by its seats' signatures and never
  taken on the words (`../slash-grown`).
