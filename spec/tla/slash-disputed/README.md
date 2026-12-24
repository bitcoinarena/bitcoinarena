# A claim some honest holders can judge and others cannot, beside a good one

Kanban #6149, review of 467dc83975. `node/` = `packages/arena-node/src/`.

A payout needs a threshold of holders that sign one list. A ticket of a round seated by an early reseat stands at a holder that writes the table and
cannot be judged at one that does not. Whoever holds such a ticket brings this about on purpose. Three honest holders and one dishonest one, three sign.

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `GoodPaid` | The good claim is paid within seven honest asks, whoever can judge the other one: each ask that fails changes what one holder knows, twice each at most. | every player the hoster owes |
| `HonestIn` | A claim every honest holder can judge is in every signed list, whoever asks. | the claimant |
| `NotOnFewer` | A claim is paid only where as many holders said it stands as sign a payout. | the escrow |
| `NoneWithout`, `NoneOnWords` | Must fail: they show D1 is not empty. | |

## Scenarios

| Scenario | Rule | Result expected |
|---|---|---|
| `B1_insist_stuck` | before (467dc83975): each holder insists on what it can judge | violates `GoodPaid` |
| `D1_words_hold` | built: the words of a signing threshold of holders decide the claim for everyone, and travel with it | holds |
| `D1_left_out_reached`, `D1_on_words_reached` | as D1 | violate their checks |
| `D2_not_carried_stuck` | as D1, the words stay with who gathered them | violates `GoodPaid` |

## Actions and code

| Action | Code |
|---|---|
| `Enough` | `node/claim-words.js` `ask`, `decisive`; `node/server.js` `ownWord` |
| `Lists`, `Round` | `node/served-file-claims.js` `claims`, `unborne`, `refusal`; `node/server.js` `takeAskedClaims`, `wordsOf`, `bearInsisted` |
| `Ask` | `node/server.js` `learnRefusedClaims`, `bearClaim` |
| `Again` | `node/served-file-claims.js` `aloneDue`, `borne`; `node/server.js` `bearAlone` |
| `PassOn` | `node/served-file-claims.js` `passOn`, `wireOf`, `take` |

## Left out

- Holders that do not answer: a claim can then be alone for a while although all could judge it. It is asked for again, and the closing list waits a day
  for it, once for the slash and in the chain's time (`SLASH_ALONE_CLOSE_BLOCKS`). That is a time rule, checked by node tests.
- A statement of what was locked that grows. NOT MODELLED: here a claim has one amount. A word names the amount, so a larger statement leaves the words
  and the mark alone behind, and a holder asks once for each amount before it refuses. Two node tests check it: a holder asked with the smaller statement
  answers, and a claim that takes the larger one keeps no words. `../slash-locked` has the amounts without the words.
- The settle window: a holder asks for words only on what it held that long (`../slash-claims`).
- Several disputed claims: a refusal names 16 at most, so 1,000 of them take that many more asks. Each costs its sender a ticket.
