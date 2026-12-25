# A disputed claim whose statement grows, in two versions

Kanban #6149, review of 25280954f3 (round 8). `node/` = `packages/arena-node/src/`. `../slash-disputed` has the words without the amounts.

Seven holders, five sign. Four honest ones can judge the claim, one honest one cannot and takes it only on the holders' words, two are dishonest.
The round's seats first sign a smaller statement of what the player locked and later a larger one. A word is over one statement, so the words of
the smaller one do not carry the larger. The claim exists in two versions: a census seat, a dishonest one too, can stamp it again with another time.

RESULT: the rule proposed in round 8 ("a claim held alone requires nothing, its version neither") closes the split of round 8 (`N1`). It does not
hold all four properties: a holder signs the claim at a smaller statement than it holds (`N2`, at 25280954f3 already: `H2`), and where the larger
statement names the whole ticket the holders split for good under both rules (`H3`, `N3`).

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `OneList` | Once every claim is passed on and asked for and the dishonest holders are silent, five honest holders sign one honest holder's list. So no list waits past the day either. | every player the hoster owes: nobody is paid |
| `NotOverpaid` | No honest holder signs the claim at a smaller statement than it holds. | the other claimants and the reserves: the difference leaves the escrow |
| `HonestIn` | A claim every honest holder can judge is in the closing list, whoever asks. | the claimant |
| `PlaceKept` | No honest holder signs a later stamp of the claim than it holds. Not one of the four: it is the price round 8 named for its rule. | the claimant, where the escrow does not cover every claim |
| `NoneApart`, `NoneGrownPaid`, `NoneWithout`, `NoneAlone`, `NoneSettled` | Must fail: the scenarios that hold are not empty. | |

## Scenarios

| Scenario | Rule | Result expected |
|---|---|---|
| `H1_version_split` | 25280954f3 | violates `OneList`: the split of round 8 |
| `H2_held_overpays` | 25280954f3 | violates `NotOverpaid` |
| `H3_whole_split` | 25280954f3, the larger statement names the whole ticket | violates `OneList` |
| `H4_place_kept`; `H4_paid_reached` | 25280954f3 | holds; violates its check |
| `N1_one_list`; `N1_apart_reached`, `N1_grown_paid_reached`, `N1_without_reached` | proposed | holds; violate their checks |
| `N2_nothing_overpays` | proposed | violates `NotOverpaid`, as `H2` |
| `N3_whole_split` | proposed, whole ticket | violates `OneList`, as `H3` |
| `N4_place` | proposed | violates `PlaceKept` |
| `A1_all_judge_held`; `A1_held_settled_reached`, `A1_held_paid_reached` | 25280954f3, all five honest holders judge | holds `HonestIn`, `OneList`, `NotOverpaid`, `PlaceKept`; violate their checks |
| `A1_all_judge_nothing`; `A1_alone_reached`, `A1_settled_reached` | proposed, all five judge | holds `HonestIn`, `OneList`, `NotOverpaid`; violate their checks |
| `A2_nothing_place` | proposed, all five judge | violates `PlaceKept` |

Run 2026-12-25 with TLC 1.7.4 through `tlc.sh`: all 19 as expected, 16 s the longest (`H4_place_kept`, 14,112 states), 15,810 states the largest
(`N1_one_list`). The judges are a symmetry set.

Shown on the code at 25280954f3 by two probes (not kept as tests): a holder that holds 5,000 sats as locked alone, asked with the claim at 0, builds
its list with the whole 20,000 sats due and names nothing to refuse; a holder that holds the whole ticket as locked answers the claim at 5,000 sats
with "nothing was lost to the node" and names it as one it cannot judge. The dishonest holders' part of the traces is by reading.

## The shortest traces

`j` a judge, `n` the holder that cannot judge. early/late: the stamp; 1/2: the statement.

- `H1` (8 steps): the statement grows. The dishonest holders gather the judges' words over 1 and add theirs. They post the claim with an earlier stamp
  at 2 to `j1`. `j1` asks for words over 2 and gets four: alone, and its ask carried the claim to `j2`..`j4`, who ask and are alone too. They post the
  late claim at 1 with the words to `n`. Now `n` refuses every list without the claim, and each judge builds `n`'s list with its own earlier stamp.
- `H2`, `N2` (6 steps): as `H1` until two judges hold the claim alone at 2. The dishonest holders ask with the claim at 1 and the words. The two
  judges, `n` and the two dishonest holders sign: the claim is paid `ticket - 1` although two signers hold 2.
- `H3`, `N3` (8 steps): as `H1` with one stamp. A judge that holds the whole ticket as locked answers the claim at 1 with "nothing was lost" and
  refuses `n`'s list, and `n` refuses every list without the claim.
- `N4` (3 steps): a judge alone holds the earlier stamp; an asker names the later one, and it signs.
- `A2` (5 steps): the larger statement has reached one judge. Before it is passed on, a second judge asks for words over 1, gets four and is alone;
  an asker names a later stamp to it. Under 25280954f3 it refuses, and the three other judges at 1 sign that list with the dishonest two all the same.

## Actions and code

| Action | Code |
|---|---|
| `Door` | `node/served-file-claims.js` `take`; `node/server.js` `judgeSlashClaim`, `wordsOf` |
| `Grow` | `node/server.js` `seekStatement`; `node/pocket-locked.js` `gather` |
| `Collect` | `node/server.js` `ownWord`, `keptSlashClaim`: a judge gives its word to whoever asks |
| `Post`, `Tell` | POST /slash-claim; `node/served-file-claims.js` `passOn`, `wireOf`, `refusal` |
| `Bear` | `node/claim-words.js` `ask`; `node/served-file-claims.js` `borne`, `aloneDue`; `node/server.js` `bearClaim`, `bearInsisted`, `bearAlone`, `learnRefusedClaims` |
| `Agrees` | `node/server.js` `takeAskedClaims`, `slashList`; `node/served-file-claims.js` `known`, `claims`, `beyond`, `unborne`, `closingWait`; `check`, `checkFallback` |
| `AskHonest`, `AskLiars` | `node/served-file-payout-run.js` `pass`; `node/slash-release-run.js` the fallback |

## Left out, and assumed

- AN ASK IS ONE STEP. Each holder's check changes only its own claim, so the checks of one ask are taken at once. A holder that first asks for
  words (`bearInsisted`) does so in `Bear` and answers at the next ask.
- THE DAY (`Calm`): a holder that holds the claim alone signs a closing list without it only once every pass-on has reached it and the honest
  holders, asked again, do not decide it. That is the 144 blocks of `SLASH_ALONE_CLOSE_BLOCKS`, taken to be longer than any pass-on and second ask.
  The blocks themselves are counted by node tests. A list inside the window is not modelled: what it leaves out, the next batch can pay.
- `kn`: whether a holder still remembers the smaller statement (`known`, kept in memory for the settle window and lost at a restart). It decides
  only `H3`/`N3`, and "for good" is judged without it.
- Holders that do not answer, the settle window (`../slash-claims`), a claim without a statement (`../slash-locked`), several disputed claims.
- At the whole ticket a judge that holds another stamp answers a word-ask with "nothing was lost" and no word; here it gives the word.
- The order of payment and the escrow's size: `PlaceKept` says who signs a later stamp, not what that costs.
