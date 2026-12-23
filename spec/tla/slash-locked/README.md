# What a player locked in a round, as every holder of the claim reads it

Kanban #6149, spec ruling 19517. `node/` = `packages/arena-node/src/`.

A claim on a slashed hoster is worth the ticket less what the player locked in the round. A holder outside the round has none of its entries, so
what it reads must come from the round's seats: five of seven sign one amount X.

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `OneAmount` | With nothing in flight, every holder reads the same X. | every player the hoster owes: nobody is paid |
| `OnlyALock` | X is above nothing only if an honest seat verified the lock with the federation, whatever two dishonest seats sign. | the claimant |
| `NeverRefused` | No sender can make an honest holder refuse an honest asker. | every player the hoster owes |
| `NoneWaitsForGood` | Once every honest seat has spoken and none can still verify, the five of them alone make a statement. | the claimant |
| `NoTwoStatements`, `NoRest`, `NoSignedMeanwhile` | Must fail: they show S1 and W2 are not empty. | |

## Scenarios

| Scenario | Rule | Result |
|---|---|---|
| `B1_own_entries_split` | before: each holder reads its own entries | violates `OneAmount` |
| `B2_own_entries_refused` | the same | violates `NeverRefused` |
| `S1_stated_holds` | the ruling: the statement, the larger X counts, late locks | holds (3,978,144 states) |
| `S1_two_statements_reached`, `S1_signed_meanwhile_reached` | as S1 | violate their checks |
| `L1_newest_refused` | S1, but a holder requires the newest statement it holds | violates `NeverRefused` |
| `W1_split_waits_for_good` | the ruling alone: some seats verified the lock, some did not | violates `NoneWaitsForGood` |
| `W2_shown_holds` | a seat shown the lock asks the federation itself, which still holds it | holds (1,421,918 states) |
| `W2_reached` | as W2 | violates its check |
| `W3_lock_gone_waits` | as W2, but the lock may leave the federation first. THE LIMIT the code has | violates `NoneWaitsForGood` |
| `W4_words_hold` | not built, a question to the ruling: five words, the most that three of them name | holds (295,888 states, one holder) |

## Actions and code

| Action | Code |
|---|---|
| `Sign` | `node/pocket-locked.js` `word`, `verified` |
| `Verify` | `node/round.js` `putStakeLock` (`Late`), `node/pocket-locked.js` `takeShown`, `holds` (`Shown`) |
| `Stands` | `packages/arena-protocol/src/pocket.js` `pocketLockedStands` |
| `Take`, `Deliver` | `node/pocket-locked.js` `gather`, `node/server.js` `takeSlashClaim`, `node/served-file-claims.js` `take`, `passOn` |
| `Tick` | `node/served-file-claims.js` `note`, `settled` |
| `Ask`, `Check` | `node/server.js` `takeAskedClaims`, `node/served-file-claims.js` `claims`, `refusal` |

## Left out

- One claim and one amount: X is nothing or all of one lock. Two locks of different size at different seats are a node test.
- Silent seats: `NoneWaitsForGood` counts the five honest seats and no signature of the other two, so two silent seats are in it. Three are the
  limit the ruling names (node test).
- A hoster that sat on the round: its key never counts, so six seats are left, and two silent ones are enough for the limit.
- What makes the shown lock the player's own (key, round, entry, amount) and that no other signature reads as a statement (node tests).
- The order of two claims for one ticket, the census and the round a holder lacks: `../slash-claims`.
- Which seats are the round's, where its table was seated twice: `../slash-seating`. Here every holder knows them.
- Time: the entry close, the retries and the closing payout are clock rules (node tests).
