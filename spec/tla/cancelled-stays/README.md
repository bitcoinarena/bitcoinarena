# An order that was given up stays cancelled

Kanban #7814 and #6086. `page` = `src/arena-ui/index.html`, `press` = `packages/arena-client/src/kept-press.js`, `lock` = `packages/arena-client/src/page-lock.js`, `market` = `packages/arena-client/src/market.js`. `COVERS` names the mirrored code and the commit it was read at.

An order gets no answer, or a yes of too few seats. The page says "not placed" and cancels it. Any tab of the browser can send a kept order, so the cancel must be known to all of them.
One order, two tabs over one storage, up to two reloads or closed tabs.

## The rule

The page that gives the order up writes its word on the lock's record, and takes the press away in the same write. Every tab reads the record right before each post, and a yes does nothing for an order with that word.
A page opened again goes on with the cancel, with the order's key from the record. The cancel is finished, and the next order let go, only once no other tab has anything left to send. A press gives up only what it made itself.

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `NeverSentAgain` | No page posts an order once its word stands on the record. | the player: an order they were told is not placed goes in |
| `NeverPlacedDead` | No yes makes such an order "in" unless it bought. | the player: they are told a bet stands that is cancelled |
| `OnlyItsMaker` | No press gives up an order it did not make. | the player: a good order is cancelled by the next one |
| `EndsKnown` | An order with the word is noted as in only when it bought. | the player: as above |
| `NeverLiveAfterEnd` | Once the next order was let go, the first one does not go live. | the player: two bets instead of one |
| `CancelArrives` | An order with the word that is at the seats ends cancelled or bought while the round is open. | the player: a bet stays live that nobody cancels |

## Scenarios

| Files | What they show |
|---|---|
| `G1`, `G2` | the rule: `G1` everything but `CancelArrives`, `G2` that one |
| `B1` to `B4` | the page before the rule: sent again, called placed, not cancelled after a reload, cancelled by the second press |
| `C1` to `C4` | the word in the tab's own session storage only: a second tab, or a tab closed and opened again, does not know it |
| `X1` to `X5` | the rule with one part missing: the look at the post, the look at a yes, the cancel taken up again, the key, the wait for the word before the cancel is finished |
| `L1` | a limit of the rule, see below |
| `R_reached_*` | the partner that must fail: the states the properties speak of do occur |

`L1`: between "given up" and the write there is a wait for the round's browser lock. In that time another tab may send the order, which `NeverLiveAfterEnd` makes harmless. A tab that is closed in that time takes the word with it, and nobody cancels.
The page keeps that time short: the game hears "not placed" only once the word stands, or after 2 s, and the browser asks before the tab is closed.

## Action to code

| In the model | Code | What is mirrored |
|---|---|---|
| `Press`, `made` | page `made.entries` and `made.met`, press `entryToSend` | an entry the press made itself, or one it met on the lock and sends again |
| `Self` | page `nextKept`, `if (l.dead) continue` | a kept order is sent without a press; one with the word is passed over |
| `Post`, `Again` | market `submitPick`, page `stopped`, press `orderGivenUp` | the record is read right before each post of the entry, with nothing awaited in between, and before each round of handing out its locks |
| `Yes` | lock `markLockCommitted` | the seats' yes, on the record as it is then |
| `Ends` | page, after `submitPick` | placed, or an order this press did not make: nothing is given up |
| `GivesUp` | page `if (!r.ok)` of the order's confirmation, `mark`, `keepMade`, `late` | "not placed", kept in the tab; the cancel starts at once; an entry the join makes after that is given up too |
| `Note` | page `keep`, `noted`, press `giveUpOrder`, lock `orderKeyLeft`, `onLockRecord`, `stakes.js` `rowOf` | the word on the record, the press gone, the key kept; an order noted as in is not in any more |
| `CancelOut`, `CancelIn`, `Batch` | page `takeBack`, `ARENA_ORDER_ACTS.cancel` | the cancel goes out again until the books show it; one that comes before its entry is kept by nobody |
| `Settled` | page `takeBack`, `settled`, `wentIn`, `lastLook`, press `orderTraded` | the books show the cancel, or that it bought first, or no book has the order for longer than a post is under way |
| `Reload`, `Shut` | page `resume`, press `ordersGivenUp`, `orderKeyOn` | the word is found in the tab's session storage or on the record, and the cancel goes on |

## Taken as given

- A post is under way for at most `ENTRY_WAIT_MS`. `takeBack` waits a second longer before "in no book" counts.
- The word always fits: the record gets smaller by the press. A lock noted as in has no press left, and there a full browser may refuse the word. Nobody can send that order, so its cancel ends without it; until then its line can still say that it went in.
- The browser runs the writes that wait for one lock in the order they were asked for: the word of a trade comes after the word it replaces.
- A tab opened again finds seats to send the cancel to. It knows them from the game's handoff of the round; without one it sends no cancel.

## Left out, by name

- The next order itself: `ended` stands for "it is let go". Ten minutes after its press a given-up order holds another tab's order back no longer, finished or not; the player reads first that a new one is a second stake (`way-back`, `Late`).
- The seats as single ones. They act as one here, so books that differ, and an order let go without proof ("let go"), are tests.
- An order refused before its entry had a name (`dropPress`): nothing of it was sent, and its press alone goes. Tests.
- The player's own Cancel, an order that fills in parts, the return of the stake, and a wallet or a storage that fails.
