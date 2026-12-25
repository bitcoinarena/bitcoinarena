# The claims against a slashed hoster: one pocket ticket's claim at every seat, and a signing round

Kanban #6149, #6156. `node/` = `packages/arena-node/src/`.

Each seat keeps one claim per pocket ticket and builds the payout list from its own claims. A holder signs only the list it builds itself. So
books that differ for good mean no payout.

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `Converged` | With nothing in flight, every honest seat keeps the same claim. | every player the hoster owes: nobody is paid |
| `NeverRefused` | No sender can make an honest holder refuse an honest asker, while a pass-on arrives within the settle window. | the same |
| `ReachedSignedMeanwhile` | Must fail: a list is signed although a claim arrived while the round was open. | (shows S1 is not empty) |

## Scenarios

| Scenario | Rule | Result |
|---|---|---|
| `B1_base_books_stay_split` | today: time only, passed on once, `relayed` obeyed | violates `Converged` |
| `L1_literal_refused_just_before` | total order, passed on at every change, a holder requires all it holds | violates `NeverRefused` |
| `S1_settled_holds` | the same, a holder requires only what it held a settle window ago | holds (1,374,250 states) |
| `S1_reached` | as S1 | violates `ReachedSignedMeanwhile` |
| `C1_lists_differ_books_split` | S1's rule, each seat takes stamps by the census it read last | violates `Converged` |
| `C2_one_list_holds` | S1's rule, every seat takes stamps by the census at the marker | holds |
| `R1_round_missing_books_split` | S1's rule, one seat does not hold the ticket's round | violates `Converged` |
| `R2_round_fetched_holds` | the same seat asks a signer for the round | holds |

## Actions and code

| Action | Code |
|---|---|
| `Send`, `Take` | `node/server.js` `takeSlashClaim`, `node/served-file-claims.js` `take` |
| `Better` | `packages/arena-protocol/src/served-file.js` `slashClaimOrder` |
| `Deliver` | `node/served-file-claims.js` `passOn`, then `takeSlashClaim` at the peer |
| `Tick` | `node/served-file-claims.js` `note`, `settled` (`SLASH_CLAIM_SETTLE_MS`) |
| `CanTake` | `node/served-file-census.js`, `node/server.js` `takeSlashClaim`, `roundOfTicket` |
| `Ask` | `node/served-file-payout-run.js` `pass`, `node/slash-release-run.js` `fallback` |
| `Check`, `Built` | `check`, `checkFallback`, `node/server.js` `takeAskedClaims`, `node/served-file-claims.js` `claims`, `refusal` |

## Left out

- A claim one honest holder can judge and another cannot: `../slash-disputed`. Here every seat that holds the round judges alike.
- A holder that took a claim on the holders' words and reads no statement: it has no amount until holders attest one, and the claim is in no
  list of its own until then (`../slash-grown`). Here every holder reads the statement.
- What the player locked: the claim carries it, and the larger of two statements is kept whichever claim wins (`../slash-locked`). A holder
  requires that amount of an asker at once: the settle window of `S1` is for a claim's version alone (spec ruling 20636 c).
- A reorg that moves the marker: the claims are judged again by the new census (node test).
- One ticket. The list's order across tickets is `slashPayoutDue`, the same function at every seat.
- Lost messages and a seat that is down: the signing request carries the claims (node tests).
- The two dishonest seats are one sender: they keep no book and sign nothing.
- A settle window is modeled by its two promises, not by a clock: see `Tick`.
- Taken as given: the census at the marker reads the same at every seat (`node/served-file-census.js`: the census key's read, a function of the
  chain), and a seat that signed a ticket holds its round (`pocket_tickets` marks it for good) and answers.
- A census not yet readable only delays a seat. The closing payout's wait by the holder's clock is a clock rule (node tests).
