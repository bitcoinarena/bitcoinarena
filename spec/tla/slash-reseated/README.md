# A ticket under one seating and an unsigned lock under the other

Kanban #6149, review of 467dc83975. `node/` = `packages/arena-node/src/`.

One honest seat never gives both a ticket and a lock its player did not sign for. That was read as "never both in a round", which holds for one seating:
two groups of five of the same seven seats share three. Where a check-in seats the table again between the ticket and the entries, the two groups can
come from two seatings, and share only the two dishonest seats.

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `NeverBoth` | No ticket stands in a round where an unsigned lock of its player stands. | the escrow, and so the players that claim after him: he plays, and claims his whole ticket |
| `NoTicket`, `NoLock`, `NoReseatedTicket` | Must fail: they show T1 and T4 are not empty. | |

## Scenarios

| Scenario | Rule | Result expected |
|---|---|---|
| `T1_one_seating_holds` | built, one seating | holds |
| `T1_ticket_reached`, `T1_lock_reached` | as T1 | violate their checks |
| `T2_two_seatings_both` | built, the table seated again. THE LIMIT the code has | violates `NeverBoth` |
| `T3_named_both` | cure 1, not built: a ticket names its seating, a seat signs only its own row's | violates `NeverBoth` |
| `T4_signed_holds` | cure 2, ruled for the next protocol version (spec ruling 19779, #7234), not built: every paid entry needs its player's signature | holds |
| `T4_reseated_ticket_reached` | as T4 | violates its check |

T2 needs all of it at once: a check-in between the ticket and the first entries, two dishonest seats in both seatings, and three honest seats that take
the entry before any gossip of the ticket reaches them.

## Actions and code

| Action | Code |
|---|---|
| `Sign` | `node/pocket-door.js` `pocketTicketAsk`; `node/round.js` `lockedUnsigned` |
| `Hear` | `node/pocket-door.js` `pocketTicketHeard`; `node/round.js` `pocketTicketNames` |
| `Take` | `node/round.js` `pocketLockRefusal`; `node/stake-lock-signer-node.js` `verifyStakeLock`, `verifyFeeLock` |
| `Reseat` | `node/server.js` `reseatTable` |
| `TicketStands` | `node/ticket-seats.js` `judge` |

## Left out

- The dishonest seats have no state: they sign everything, so three honest ones are counted instead of five seats.
- The entry and its lock are one step.
- Early reseats, which show no certificate: `../slash-disputed` has what they do to a claim.
