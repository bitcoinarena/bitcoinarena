## Known limits of the 1.9 line (accepted, fixed in 2.0)

These need at least one colluding node and are accepted on 1.9 by spec ruling; 2.0 (protocol version 40) closes them.

- **A market cancel sent in its last 800 ms** (kanban #4181, ruling #4422 C): one colluding node together with the player can leave a cancel at some nodes and not at others, so a market's settlement may not reach its threshold. Locks then wait for their expiry at worst; nothing is paid wrongly.
- **An order-book batch whose leader signed two sets** (kanban #4184, ruling #4426 c): a leading node plus one more can hold a batch open and complete it after the market's close, so the settlement may include fills chosen after the fact.
