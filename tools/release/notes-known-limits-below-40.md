## Known limits of rounds below protocol version 40

Rounds and series whose contracts name a protocol version below 40 keep these accepted limits. Version 40 closes each of them.

- **A copied series publication** (kanban #4284, ruling #4447 (c)): a series publication is a bare payload anyone can copy. A stranger's cheaper copy that confirms first takes the series' first-confirmed place: the creator can lose the fee back (up to 10,000 sat), and a grid's backup/primary role can flip. Players lose nothing. From version 40, a series' publication is the earliest confirmed one its creator signed.
