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

## Actions and code

| Action | Code |
|---|---|
| `Send`, `Take` | `node/server.js` `takeSlashClaim`, `node/served-file-claims.js` `take` |
| `Better` | `packages/arena-protocol/src/served-file.js` `slashClaimOrder` |
| `Deliver` | `node/served-file-claims.js` `passOn`, then `takeSlashClaim` at the peer |
| `Tick` | `node/served-file-claims.js` `note`, `settled` (`SLASH_CLAIM_SETTLE_MS`) |
| `Ask` | `node/served-file-payout-run.js` `pass`, `node/slash-release-run.js` `fallback` |
| `Check`, `Built` | `check`, `checkFallback`, `node/server.js` `takeAskedClaims`, `node/served-file-claims.js` `claims`, `refusal` |

## Left out

- One ticket. The list's order across tickets is `slashPayoutDue`, the same function at every seat.
- Lost messages and a seat that is down: the signing request carries the claims (node tests).
- The two dishonest seats are one sender: they keep no book and sign nothing.
- A settle window is modeled by its two promises, not by a clock: see `Tick`.
