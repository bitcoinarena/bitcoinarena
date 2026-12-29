# One bond of a round after the other: three bonds

Kanban #7530. The rule, its properties, its limits and what is taken as given: `../slash-one-after-other/README.md`. This module has three
bonds in one order, and one question: what the end of the wait frees.

| Scenario | Shows | Result |
|---|---|---|
| `T1_quiet` | every bond can be filed | holds |
| `T4x_no_end` | the first bond can never be filed, no end | FAULT: `AllOut`, the second and the third never go out |
| `T2_one_end` | one end for the round: every unspent bond is given up at once | FAULT: `NeverTwice`. The second and the third are freed together, each counts nothing, both pay |
| `T3_each_end` | the end comes bond by bond: the next is given up only when every bond before it is spent, back or given up | holds: the second goes out, and the third counts what the second paid |

`EndEach(b)` is `givenUpAt` in `packages/arena-node/src/slash-release-run.js`: bond `b` of the order is given up `6 * (b + 1)` blocks after its
fallback opened, so the bond after a given-up one has 6 blocks to be in a block before it is given up itself.

`EndEach` gives up only a bond that cannot be filed: one that can is taken to be in a block by then. The code does not enforce that; where it
fails, limit 1 of the rule applies.

## Run

`tlc.sh spec/tla/slash-three-bonds`: 4 scenarios, the largest 174,885 states, 41 s.
