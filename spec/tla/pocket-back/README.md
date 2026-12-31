# The pocket of a closed tab, taken back by a new one

Kanban #7940. `page` = `src/arena-ui/index.html`. `COVERS` names the mirrored code and the commit it was read at.

With the wallet's frame on, every tab over the login page has a pocket phrase of its own, and a locked stake enters only under the phrase that locked it.
A player whose tab is gone presses "Go on here" in a new tab. That tab takes the old phrase and loads itself again.
Two tabs with a wallet on one phrase would spend the same notes twice, so every tab holds a browser lock named after its phrase.

Three tabs of one browser, one old phrase. Each tab may be reloaded, closed, opened anew, or restored with its storage, once.

## The rule

The new tab asks for the browser lock on the old phrase. A "no" changes nothing, and the button stays: another tab has the phrase, or this very page is reading that wallet for a moment (the merge, a collect).
With the lock the tab reloads. Only as the page goes are the phrase and a mark written into the tab's storage, so a player who stays, asked by the browser, has nothing changed.
A page that is still there ten seconds after the press ends it: the lock is given back, the button returns, and no later way out of the page changes the pocket.
As the page goes, the tab asks once more what else it has under way. With a stake of its own locked meanwhile it keeps its pocket. Neither of the two is enough alone (`X5`, `X6`).
The reload lets go of the lock. The page that comes back asks for it as every page does, and drops the phrase when another tab was faster.
The mark stays in the tab's storage, so the tab does not take the same phrase back twice in a row.

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `OneTabAPhrase` | Two tabs never have a wallet on one phrase. | the player: notes spent twice, a stake that fails |
| `Holds` | A wallet is open only under the browser lock on its phrase. | the same |
| `RunsOnItsKey` | A page that is up runs on the phrase its tab keeps. | the player: a page that signs with one phrase and pays with another |
| `OnePress` | Two tabs never leave for the same phrase at once. | the player: one tab reloads for nothing |
| `Once` | A tab that took the phrase reloads for it once. | the player: a page that loads for ever |
| `NothingLeft` | A tab never goes on with the old phrase while a stake of its own is not in yet. | the player: that stake stays behind until its lock ends |
| `PressEnds` | A press is over some time after it, also where the page stays. | the player: the pocket changes at a later moment, and no other tab can take the stake |
| `NothingTaken` | Without browser locks nothing is taken back. | the player: two wallets on one phrase |

## Scenarios

| Scenario | Shows |
|---|---|
| `G1_taken_back` | The rule holds. |
| `G1_reached_back`, `G1_reached_kept_twice`, `G1_reached_lost_the_race`, `G1_reached_lent` | It gets to the states the properties are about: taken back, the phrase kept in two tabs, lost to another tab during the reload, and read by the new tab's own page. |
| `G1_reached_stayed` | A stake of the tab's own is locked while the press is still open and the page has stayed. |
| `G3_the_press_ends` | Every press ends. |
| `G2_no_browser_locks` | A browser without locks takes nothing back. |
| `X1_only_looked_at` | The lock is looked at and let go before the page is gone: two tabs leave for the same phrase, and one comes back without it. |
| `X2_taken_without_locks` | Taken back in a browser without locks: the same. |
| `X3_written_at_the_press` | The phrase is written at the press: a player who then stays has a page that does not run on its phrase. |
| `X4_a_stopped_reload_left_open` | The press never ends and nothing is asked again: a stake is left behind. |
| `X5_only_the_time_ends_it` | The press ends, and nothing is asked as the page goes: a stake locked in the seconds between is left behind. |
| `X6_only_asked_last` | Asked as the page goes, and the press never ends. |

## Action to code

| Action | Code |
|---|---|
| `Press` | page `takeBack`, called by the button of `sayEarlierStake` |
| `Load` | page `arenaSeedKeeper`, as the page loads |
| `Gone` | the `pagehide` of `takeBack`; then the browser ends the page and its locks |
| `Stay` | the browser's question before a page is left, or a reload the player stops |
| `End` | the counted seconds in `takeBack` |
| `Lock`, `In` | a join of this tab: its stake is locked; its entry is in |
| `Borrow`, `Return` | page: the merge, a collect, under the lock of a phrase nobody holds |
| `Close`, `Reload`, `Reopen`, `Restore` | the player, or the browser that opens a closed tab again |

## Left out

- The stake, its entry and the time left: `spec/tla/way-back` has the kept press. The tests have the rest.
- What else this tab has under way: only a stake that is not in yet is modelled (`own`). `busy` in `sayEarlierStake` has more: an open game, a payment. The tests have it.
- A page the browser keeps and brings back (`pagehide` with `persisted`): it is not gone, and nothing is written.
- Whose pocket it is: the page asks `ARENA_POCKET.owns` before it offers the button.
- Without browser locks today's keeper can already give two tabs that load at once the same phrase. `G2` therefore checks `NothingTaken` and not `OneTabAPhrase`.
