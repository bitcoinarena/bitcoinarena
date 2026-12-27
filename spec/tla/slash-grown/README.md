# A disputed claim whose statement grows, in two versions

Kanban #6149, review of 25280954f3 (round 8). `node/` = `packages/arena-node/src/`. `../slash-disputed` has the words without the amounts.

Seven holders, five sign. Four honest ones can judge the claim, one honest one cannot and takes it only on the holders' words, two are dishonest.
The round's seats first sign a smaller statement of what the player locked and later a larger one. The claim exists in two versions: a census
seat, a dishonest one too, can stamp it again with another time.

RESULT, three rules:

- `held` (25280954f3) and `nothing` (round 8's proposal, "a claim held alone requires nothing, its version neither"): a word is over one
  statement, so a larger statement makes the claim alone again. `nothing` closes the split of round 8 (`N1`). Under both a holder signs the claim
  at a smaller statement than it holds (`H2`, `N2`), and where the larger statement names the whole ticket the holders split for good (`H3`, `N3`).
- `split` (candidate D, the rule of spec ruling 20636, built): two questions with two answers. The words say that the claim is real, once and without an amount. The amount
  is the largest statement: a judge takes it from the statement, a holder that cannot judge takes the largest amount that `Attests` holders attest,
  one more than can be dishonest. Nobody signs a claim below the amount it holds. It holds every property in every setting here (`D1` to `D5`).

## Properties

| Name | What it means | Whom it harms |
|---|---|---|
| `OneList` | Once every claim is passed on and asked for and the dishonest holders are silent, five honest holders sign one honest holder's list. So no list waits past the day either. | every player the hoster owes: nobody is paid |
| `NotOverpaid` | No honest holder signs the claim at a smaller statement than it holds. | the other claimants and the reserves: the difference leaves the escrow |
| `HonestIn` | A claim every honest holder can judge is in the closing list, whoever asks. | the claimant |
| `PlaceKept` | No honest holder signs a later stamp of the claim than it holds. Not one of the four: it is the price round 8 named for its rule. | the claimant, where the escrow does not cover every claim |
| `AdmittedIn` | `split`: a claim with the words at one honest holder ends with the words at every one, at the judges' statement and stamp. A statement that grows loses it nowhere. | the claimant |
| `NoMadeUp` | No honest holder holds an amount the round's seats did not sign. | the claimant: he is paid too little, or nobody is paid |
| `None...` | Must fail: the scenarios that hold are not empty. | |

## Scenarios

Two statements and two stamps unless said otherwise.

| Scenario | Rule | Result expected |
|---|---|---|
| `H1_version_split` | held | violates `OneList`: the split of round 8 |
| `H2_held_overpays` | held | violates `NotOverpaid` |
| `H3_whole_split` | held, the larger statement names the whole ticket | violates `OneList` |
| `H4_place_kept`; `H4_paid_reached` | held | holds; violates its check |
| `N1_one_list`; `N1_apart_reached`, `N1_grown_paid_reached`, `N1_without_reached` | nothing | holds; violate their checks |
| `N2_nothing_overpays` | nothing | violates `NotOverpaid`, as `H2` |
| `N3_whole_split` | nothing, whole ticket | violates `OneList`, as `H3` |
| `N4_place` | nothing | violates `PlaceKept` |
| `A1_all_judge_held`; `A1_held_settled_reached`, `A1_held_paid_reached` | held, all five honest holders judge | holds `HonestIn`, `OneList`, `NotOverpaid`, `PlaceKept`; violate their checks |
| `A1_all_judge_nothing`; `A1_alone_reached`, `A1_settled_reached` | nothing, all five judge | holds `HonestIn`, `OneList`, `NotOverpaid`; violate their checks |
| `A2_nothing_place` | nothing, all five judge | violates `PlaceKept` |
| `D1_split_holds`; `D1_admitted_reached`, `D1_left_out_reached`, `D1_ahead_reached`, `D1_paid_reached`, `D1_without_reached` | split, three statements, one stamp | holds `OneList`, `NotOverpaid`, `AdmittedIn`, `NoMadeUp`; violate their checks |
| `D2_whole_holds`; `D2_admitted_reached` | split, three statements, the third the whole ticket | holds the same four; violates its check |
| `D3_stamps_hold`; `D3_admitted_reached`, `D3_paid_reached` | split, the coalition of `H1` | holds the same four and `PlaceKept`; violate their checks |
| `D4_three_judges`; `D4_admitted_reached`, `D4_left_out_reached`, `D4_paid_reached` | split, three statements, three judges and two that cannot judge | holds the same four; violate their checks |
| `D5_all_judge`; `D5_settled_reached`, `D5_paid_reached` | split, three statements, all five judge | holds `HonestIn` and the same four; violate their checks |
| `D6_two_attest_lie`, `D6_two_attest_split` | split, two attesters are enough | violate `NoMadeUp`, `OneList`: the dishonest two raise the amount by a lie |
| `D7_four_attest_held_down` | split, three judges, four attesters needed | violates `OneList`: the dishonest two hold the amount down by silence |

Run 2026-12-25 with TLC 1.7.4 through `tlc.sh`: all 40 as expected, 55 s the longest and 39,705 states the
largest (`D3_stamps_hold`). The honest holders of a kind are a symmetry set.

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
  an asker names a later stamp to it. Under `held` it refuses, and the three other judges at 1 sign that list with the dishonest two all the same.

## What `split` ends in

- Four judges, one that cannot (`D1` to `D3`): with the word of one dishonest holder, given once at any statement, all five end with the claim at
  the largest statement and sign one list with it. Without it the claim is alone at the four judges: the day's wait, then one list without it.
- Three judges, two that cannot (`D4`): the same two ends. The words need both dishonest holders (three and two make five); the amount needs
  none of them (three judges attest it). So their silence after the words changes nothing, and their silence before them leaves the claim out.
- A holder that cannot judge can be ahead of a judge the larger statement has not reached (`D1_ahead_reached`): one judge and the dishonest two
  attest it. It then refuses the smaller lists until the statement is passed on. It never holds an amount no statement names.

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
| `Attest` | `node/claim-words.js` `attest`, `attested`, `gather`; `node/server.js` `ownWord`, `attestedRefusal`, `bearClaim`, `learnRefusedClaims` |

## `split` as built

- Two signatures of a holder. Its word signs 64 bytes under the tag `ARENA/v1/SlashClaimWord`: slash id and ticket id. Its attestation signs 104
  bytes under `ARENA/v1/SlashClaimLocked`: slash id, ticket id, the statement's hash and its msat. The hash is what the round's seats signed
  (`pocketLockedDigest`). The msat stand beside it, so a holder that cannot compute the hash reads the amount that was attested.
- Shares count, not heads (`node/claim-words.js` `enough`, `attesting`): a node can hold several shares of a census key. "Three of seven" is
  `total - need + 1` shares of one key. Every key's `need` is `floor(2 x total / 3) + 1`, key 0 included, so the judges whose words admit a claim
  always hold that many.
- `take` keeps the words whatever the statement does. `ownWord` gives the word where this holder judged the ticket, and the attestation of the
  statement it read itself, never of one it took on attestations.
- A holder that takes a claim on words holds it without an amount (`lacks`, `apartOf`) until `attested` gives it one. The attestations come with a
  refusal (`attestedRefusal`, read by `learnRefusedClaims`), from the holders it asks when it is asked to sign (`takeAskedClaims`), or from its own
  round of asking (`gather`). A holder that judges the ticket and cannot read the statement takes the amount the same way.
- `claims` names the larger of the two amounts always, so a holder that holds the claim alone refuses a smaller one too.
- A ticket locked whole: `judgeSlashClaim` answers 409 with `stands`, its word and its attestation, and `takeAskedClaims` reads a claim that
  stands with nothing owed. A list that pays it is refused as any list under the amount a holder holds (`takeAskedClaims`, `beyond`).
- No seat runs any of it: the word exists on this branch only, and no round runs the pocket rule yet.

## Left out, and assumed

- AN ASK IS ONE STEP. Each holder's check changes only its own claim, so the checks of one ask are taken at once. A holder that first asks for
  words (`bearInsisted`) does so in `Bear` and answers at the next ask.
- THE DAY (`Calm`): a holder that holds the claim alone signs a closing list without it only once every pass-on has reached it and the honest
  holders, asked again, add nothing. That is the 144 blocks of `SLASH_ALONE_CLOSE_BLOCKS`, taken to be longer than any pass-on and second ask.
  The blocks themselves are counted by node tests. A list inside the window is not modelled: what it leaves out, the next batch can pay.
  Under `split` a holder with the words and no amount yet waits the same way.
- `Attest` takes the attestations of every judge at once, each over the statement it holds then. One that came earlier names no more.
- THE STATEMENT'S HASH (ruling 20636 point 4): an attestation names one statement by the hash its seats signed. For one ticket that hash is fixed
  by the amount (network, round and player are the ticket's, and the seats' signatures are no part of it), so the model has the amount for it.
  What the hash rules out is in `Attested`: it counts the judges that hold exactly that amount. A larger statement attests no smaller one, and
  three holders at three amounts attest nothing.
- `kn`: whether a holder still remembers the smaller statement (`known`, kept in memory for the settle window and lost at a restart). It decides
  only `H3`/`N3`, and "for good" is judged without it.
- Holders that do not answer, a claim without a statement (`../slash-locked`), several disputed claims. The settle window (`../slash-claims`):
  the code keeps it for a claim's version and not for its amount, so `NotOverpaid` is the code's rule from the moment a holder holds a statement.
- A RESHARE OF THE CENSUS KEY. The model has seven holders throughout. In the code the words and attestations of a slash are those of the key's
  holders at the slash's block, counted against the threshold of that same generation (`node/server.js` `bearersOf`), whatever a reshare made
  of the key since; the payout is signed by the holders of now. A holder that left the census can still speak. Where so many are gone for good
  that the threshold of then is out of reach, a claim some holder cannot judge finds no words: it waits the day and is left out.
- HONEST HOLDERS THAT STAY SILENT. Where fewer than `Attests` holders that read the statement answer, a holder that cannot read it keeps no
  amount: it waits the day and then leaves the claim out, as the model's holder without the words does.
- SEVERAL CENSUS KEYS. Where more than one census key holds money of a slash, the code counts words under any one of them and attestations
  under any one of them, not by force the same. An attested amount only raises what a holder counts as locked, so the second key can make a
  holder pay less and never more. The model has one key.
- HOW A LARGER STATEMENT REACHES A HOLDER THAT CANNOT READ IT. Here `Attest` is enabled as soon as the judges hold it. In the code such a holder
  asks when it takes the claim, when it is asked to sign an amount it does not hold, when a refusal hands attestations back, and at the times a
  claim alone is asked for again, the first of them at once after a restart. A pass-on of a larger statement alone does not make it ask: it
  learns of that one when it asks or is refused.
- The order of payment and the escrow's size: `PlaceKept` says who signs a later stamp, not what that costs.
