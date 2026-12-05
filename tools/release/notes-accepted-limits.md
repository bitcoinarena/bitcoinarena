## Known limits of the 1.9 line (accepted, fixed in 2.0)

These need at least one colluding node and are accepted on 1.9 by spec ruling; 2.0 (protocol version 40) closes them.

- **A market cancel sent in its last 800 ms** (kanban #4181, ruling #4422 C): one colluding node together with the player can leave a cancel at some nodes and not at others, so a market's settlement may not reach its threshold. Locks then wait for their expiry at worst; nothing is paid wrongly.
- **An order-book batch whose leader signed two sets** (kanban #4184, ruling #4426 c): a leading node plus one more can hold a batch open and complete it after the market's close, so the settlement may include fills chosen after the fact.
- **A paid head-to-head round where one entry was seen by one node fewer than the threshold** (kanban #4201, ruling #4428 c): one node that sends its view of the lock set and then signs no set splits the honest nodes' sets, and the round is VOID. Every stake comes back; nothing is paid wrongly.
- **A second lock-set certificate posted after a head-to-head round was decided** (kanban #4224, ruling #4429 d): one colluding committee node together with the losing player can turn a decided paid head-to-head round into a contest after seeing the result, and every lock goes back. The node's two set signatures are slash evidence.
- **Which identity a head-to-head round is booked to** (kanban #4281, ruling #4434 d): two colluding nodes together with the player can choose, after the result is known, whether the round goes to the player's leaderboard identity or to a throwaway one, so wins and losses can be booked apart. No stake moves; the leaderboard payout and badges can be steered that way. 2.0 fixes the identity in the entry itself.
