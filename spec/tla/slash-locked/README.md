# What a player locked in a round, as every holder of the claim reads it

Kanban #6149, spec rulings 19517, 19753 and 19760. `node/` = `packages/arena-node/src/`.

A claim on a slashed hoster is worth the ticket less what the player locked in the round. A holder outside the round has none of its entries, so
what it reads must come from the round's seats: five of seven sign one amount X. Anybody can lock money that refunds to a player's key, so who made the lock is part of the model: a seat counts it
only where the player signed its entry.

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `OneAmount` | With nothing in flight, every holder reads the same X. | every player the hoster owes: nobody is paid |
| `OnlyALock` | X is above nothing only if the player himself made the lock and an honest seat verified it, whatever two dishonest seats sign and a stranger locks. | the claimant |
| `NeverRefused` | No sender can make an honest holder refuse an honest asker. | every player the hoster owes |
| `NoneWaitsForGood` | Once every honest seat has spoken and none can still verify, the five of them alone make a statement. | the claimant |
| `NoTwoStatements`, `NoRest`, `NoSignedMeanwhile` | Must fail: they show S1 and W2 are not empty. | |

## Scenarios

| Scenario | Rule | Result |
|---|---|---|
| `B1_own_entries_split` | before: each holder reads its own entries | violates `OneAmount` |
| `B2_own_entries_refused` | the same | violates `NeverRefused` |
| `P1_strangers_lock_counts` | before 19753: every verified lock counts | violates `OnlyALock` |
| `S1_stated_holds` | the ruling: the statement, the larger X counts, late locks | holds (3,978,144 states before a lock had a maker; to be measured again) |
| `S1_two_statements_reached`, `S1_signed_meanwhile_reached` | as S1 | violate their checks |
| `L1_newest_refused` | S1, but a holder requires the newest statement it holds | violates `NeverRefused` |
| `L2_newest_one_amount` | as L1: BUILT since ruling 20636 (c), nobody signs below the amount it holds | holds `OneAmount`, `OnlyALock` (4,882,448 states, 100 s, 2026-12-25) |
| `W1_split_waits_for_good` | the ruling alone: some seats verified the lock, some did not | violates `NoneWaitsForGood` |
| `W2_shown_holds` | a seat shown the lock asks the federation itself, which still holds it | holds (1,421,918 states, the same) |
| `W2_reached` | as W2 | violates its check |
| `W3_lock_gone_waits` | as W2, but the lock may leave the federation first. THE LIMIT the code has | violates `NoneWaitsForGood` |
| `W4_words_hold` | not built, a question to the ruling: five words, the most that three of them name | holds (295,888 states, the same, one holder) |

## Actions and code

| Action | Code |
|---|---|
| `Sign` | `node/pocket-locked.js` `word`, `verified` |
| `Verify` | `node/round.js` `putStakeLock` (`Late`), `node/pocket-locked.js` `takeShown`, `holds` (`Shown`) |
| `Own`, `by` | `node/round.js` `entrySignedByPlayer`, `packages/arena-protocol/src/entry-proof.js` `pocketEntryHolds` |
| `Stands` | `packages/arena-protocol/src/pocket.js` `pocketLockedStands` |
| `Take`, `Deliver` | `node/pocket-locked.js` `gather`, `node/server.js` `takeSlashClaim`, `node/served-file-claims.js` `take`, `passOn` |
| `Tick` | `node/served-file-claims.js` `note`, `settled` |
| `Ask`, `Check` | `node/server.js` `takeAskedClaims`, `node/served-file-claims.js` `claims`, `refusal` |

## Left out

- WHICH RULE IS BUILT. Until spec ruling 20636 it was S1: a holder required the amount it had held a settle window ago, and so signed a list at a
  smaller statement for that long. Since 20636 (c) it is L1 and L2: the amount held now. So `NeverRefused` no longer holds for the amount. A larger
  statement that reaches a holder just before it signs makes it refuse once per statement; its refusal hands the statement back, the asker takes it and asks
  again. The round's seats sign few statements, so that ends. That every holder then signs one list is `OneList` in `../slash-grown`, which has
  no settle window. The settle window stays for a claim's version (`../slash-claims`).
- One claim and one amount: X is nothing or all of one lock. Two locks of different size at different seats are a node test.
- Silent seats: `NoneWaitsForGood` counts the five honest seats and no signature of the other two, so two silent seats are in it. Three are the
  limit the ruling names (node test).
- A hoster that sat on the round: its key never counts, so six seats are left, and two silent ones are enough for the limit.
- That the player's signature cannot be made by another, and that the shown lock is of this key, round, entry and amount (node tests).
- The doors that keep a player from a ticket and a lock he did not sign for. One honest seat never gives both (`node/round.js` `pocketLockRefusal`,
  `lockedUnsigned`: read and write in one step, node test). A ticket and a lock each need five of seven seats, so under one seating three seats would
  have to give both, and at most two are dishonest. A table seated again between the two breaks that: `../slash-reseated`.
- The order of two claims for one ticket, the census and the round a holder lacks: `../slash-claims`.
- Which seats are the round's, where its table was seated twice: `../slash-seating`. Here every holder knows them. What the holders do with a claim only
  some of them can judge: `../slash-disputed`. A holder that cannot read the statement takes the largest amount that three of seven holders
  attest, each over the hash the round's seats signed, and a ticket locked whole leaves the list with its claim standing: `../slash-grown`.
- That a seat's word cannot be shown with a lock that seat did not show (node test).
- Time: the entry close, the retries and the closing payout are clock rules (node tests).
