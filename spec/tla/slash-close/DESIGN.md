# How a slash ends

Kanban #6134, version 5, with the rulings up to comment 19744 (2026-12-24). Steps 1 and 2 of "Building" are written as seat code; nothing writes a version 2 table before step 4. The names in backticks like `B4` are scenarios of the model in this folder; `README.md` says which of them have run.

**Goal.** A slash always ends. Harmed players are paid at the cap what nobody can dispute by a proof, and the rest after 30 days. Nothing goes back to the offender because signers could not agree. A bond is taken only on proof that every signer can check.

## Words

- **Hold**: the output a slashed bond sits in, from the block of the slash's start, S. **Escrow**: the output a table leaves for later.
- **Signers**: panels A and B, t of n in each, at once; or the census key by FROST, `slash_fallback_blocks` later. The rules are the same for both.
- **Table**: the spend of the hold that pays players. **Hold-all**: a table that pays nobody and puts everything into the escrow. **Closing**: the spend of the escrow that settles it. An escrow is closed once its closing is confirmed; later spends only carry out that closing, where a carrier was missing.
- **Signed answer**: a seat's signed `/audit-run` answer. For each entry it lists, it names every run it holds a signature for, with those signatures. A seat that is handed an entry or a signature it lacked signs a new answer.
- **Signatures on a run** are counted per run over all answers and proofs a signer holds: committee members that signed it as a result or as a re-run. A member that also signed another run still counts, so nobody can cancel a run by signing twice. A run with one or two counts for nothing, whoever names it: two dishonest seats can make it. With three an honest seat has signed it.
- **Shown at an entry**: a run with at least three signatures, tied to the entry: the transcript it names is there and names the entry, or five FINALs name both, or four seats name it at this entry. A result names only its player, so without a tie it could be the run of the player's other entry. A signer asks its peers for the transcript of a run with three signatures or more that nothing else ties to an entry; signers hand transcripts on with the answers, and a proof that rests on one carries it.
- **The run of an entry**: the run with five signatures (or five FINALs) shown at it. Of several: the one with FINALs (of two such, the one with the lower run hash), else the agreed re-run, else the lower run hash.
- **Counted**: the signed answers of at least 4 of the round's 7 seats list the entry, and either four of them name its run (five FINALs need no naming), or no run is shown at it. **Proven**: see "Proofs". **Unsure**: any other entry of a signed answer, a proven one that is not counted, and one whose run has a re-run with three or four signatures.
- **L(X)**: what each player lost when the round is read with the entries X (`slashLosses`). A loss depends on all entries, so no entry is ever paid by itself. In "counted + proven" the run of a proof replaces the counted one.
- **Paid**: for each player, the sum of what the round's confirmed tables and closings gave them. For a table that is what it names, for a closing the player's part of the money its escrow had (`closingPays`). Not the outputs: those may still wait for a carrier. It is one sum over all offences of the round.
- **Which height**: cap, D, return and return + 6 are compared with the signer's tip. The start, spends ("confirmed") and the close are read 6 blocks deep. A table less deep is read again from the chain each time, and only its carriers act on it.

## Heights

| Point | mainnet / testnet4 / regtest | What may happen |
|---|---|---|
| Before the cap | from S | The table, only if all 7 seats gave signed answers that list the same entries with the same runs, and no entry is unsure. Otherwise signers wait (`B1`, `B2`) |
| Cap | S + 72 / 18 / 6 | The table, also with unsure entries, from 4 signed answers on |
| D | S + 360 / 90 / 30 | No table any more; the hold-all, for whatever reason there is no table |
| Return | S + 432 / 108 / 36 | The owner may take the bond back. No signature for this hold any more (`D3`) |
| Return + 6 | S + 438 / 114 / 42 | A hold still unspent no longer blocks the round's other bonds |
| Close | first block with median time ≥ T = median time of block S + 30 days | After the close of the round's first bond with an escrow, no door takes a proof of that round (`E6`) |
| Close + 6 | | Closings are built. Their lock time is T − 1, so no block can take one earlier |

There is no payment between the cap and the close, also when every unsure entry is proven: a player nobody had listed yet may still come (`B7`).

## Amounts

- **Table:** each player gets the smaller of L(counted) and L(counted + proven), less what is paid (`B4`, `B5`, `N2`). Where a run with three or four signatures is shown, the last ones may be held back until later, so L(counted + proven) with all such runs applied together is a third reading, and the smallest counts (`N3`). Other unproven entries change nothing in it (`B6`).
- **The rest at the cap** stays in the escrow, all of it, if any entry is unsure. The reserves then get nothing yet. With no unsure entry it goes to the reserves, as today.
- **Hold-all:** no player, no reserves. The filer's fee money and the fee go off, everything else is held.
- **The round's first closing:** L(base + proven), less what is paid. The rest goes to the reserves. The base is the entries its table counted and the proofs it named; after a hold-all, those of the round's first confirmed table; without one, nothing (`C1`, `C2`). A counted run is read as its table read it: by five FINALs it stands beside a proven run, and of the two the lower hash counts; by five signatures a proven run replaces it.
- **What a closing names** is what each player is **owed** at it: the loss by its offence, less what the chain shows was paid them before. It names the whole of that also where the escrow holds less (`H1`). What each gets follows from the escrow's value on the chain, by the same share rule for every reader (`closingPays`).
- **Which offence** a closing pays for stands in it as 32 bytes: a hash of the offence's kind, the player it is about, and the run it contradicts (for a named claim: its transaction). Two closings are for one offence exactly if these are equal.
- **Later closings:** the first closing fixes the round's entries, each with its run, and `settled`. A proof that comes later counts for no bond of the round (`E7`). A later closing names the first one.
  - **For an offence that has a closing already** it starts from the sums that one named and takes off all the chain shows as paid since. It needs no proof and no entry, however late its bond's slash starts (`H1`).
  - **For another offence** it reads that offence's own losses over the fixed entries, less all that was paid (`H2`). Losses are per offence, and over all offences of a round a player gets the largest loss, not the sum. For this it needs each fixed entry's contract and result. The first closing's two hashes check them, so they may come from the round's seats, from a signer or from anybody (`H5`). An off-table claim is read over those entries alone, never over others a signer may know.
  - **What nobody shows** in that escrow's 30 days the closing names in `missing`. It then pays no player, and the rest goes to the reserves (`H4`, `L5`). Only a signer that lacks the bytes and has asked for them in vain at 6 blocks signs that. One that holds them refuses and shows them, and whoever had signed takes them and signs the full closing (`H6`). The closing counts as none for its offence.
- **A later table** counts what the first confirmed table counted, and takes its `settled` (`F2`).
- **After the round's first confirmed closing** a table or closing reads that closing's set and no other. Nothing is unsure, and a proof a signer holds beyond the set is no reason to refuse.
- **A loss that cannot be read** (`slashLosses` is not ok, for example with no entry at all): the closing pays nobody and the rest goes to the reserves. A table is not signed if one of its readings cannot be read.
- **`settled`** (are the round's locks gone?) is read by a table's signers from their own federation client. A closing takes it from its table; after a hold-all it is "yes" (`E1`).
- A bond too small for its losses is shared as `slashDistribution` does today. Fee and carrier margin come off the held rest or the reserves' part, never off a player while that part can bear it. A rest below dust makes no escrow: it joins the largest reserves' part, or else the fee.

## One payer at a time

Bonds of one round have one order, whatever each was slashed for: start height, then node key, then proof id (`H3`). By two rules, one for each kind of offence, two bonds of one height could each wait for the other, or for neither. `mayClose` has this order; `paidBefore`, for the tables, still goes by proof id for a contradicted run, which step 4 changes. Decided from spends on the chain, never from signatures seen (`A1`). A hold does not show its round. One that started at or after this round's census height, and whose fraud proof the signer has not read, blocks like a hold of this round, until it is unspent past return + 6, or back with its owner, or its round is read: from the table that spent it, which every seat keeps for good, or from the fraud proof. It is back with its owner when its spend waited for the return height, whatever else the owner wrote into it. A hold spent by a table the signer lacks is waited for without end, whether it is known to be of this round or could be: what it paid is not known. Such a table was signed by a panel or by the census key, so nobody can make one up to stop a closing.

A seat can also lack the start itself: its store is new, or it was away. It finds it on its own chain (`slash-starts.js`). A start spends a bond through the start leaf, which only the census key's threshold signs, into a taproot output, and it stays in its block for good, also once its hold is spent. A hold can live a single block, and then no census but that block's shows it. So the seat lists the transactions of that shape in the blocks from the round's census height on, and holds each one it has neither a row nor a line in `slash_ended` of against its own census of that block: the census shows whose bond it started, or that it started none. The bond counts, not what its node says of itself. A census is about who serves: it leaves out a node that stepped out (`serving = false`), declares no role, speaks another version or is below the floor. It still carries that node's bond among what it left out, with its hold, its advertisement and the script it checked. `startedIn` reads the started bonds from both lists, at the tip in every pass and at a start's own block. So a seat that was up and one that comes later read the same bonds, and a node that steps out after its start is released, or taken by the fallback, as one that stayed. Peers, carriers and addresses are still the counted entries alone. No peer is asked which starts there are, and no list of a peer decides, delays or refuses anything. No table and no closing is signed (`lacksStart`):
- while those blocks are not listed to their end. Blocks 6 deep are listed once, beside the passes, and remembered: from 6 below the tip down to the lowest census height a round asked about, and up with each new block. A block less deep is never remembered, whichever round asks first. The last blocks, at most 12, are listed at each asking, because a reorg can still change them. A round waits only for its own blocks: an old block the seat cannot read holds back the rounds that reach into it and no newer one;
- while a start found there has no row: the census of its block has not been read yet. A transaction of a start's shape that started no bond blocks nothing once that census has said so;
- while the seat cannot read: the blocks (a pruned Bitcoin node), its census of a found start's block (its scan of the census keys has not come that far, or the census does not derive), or the start's bytes. What it could not look for it never takes for none. It says so in its log, once, in what it answers a signer that asks, and in `waits` of `GET /slash-release`, and reads again at each pass. The other seats sign (limit 11).

A start's fee rate is read from what its fee inputs spent: from their transactions where the seat's Bitcoin node has them (its transaction index, or the 12 blocks below the start), else from the start's own block, which records what each of its inputs spent (`getrawtransaction` with previous outputs, Bitcoin Core 25 and later: no index, a coin of any age). Whoever files a start picks that coin, so its age must stop nothing. A seat that can read neither writes the row without the rate. The start then counts for its round as every other. That seat builds no table for it and no spend of its escrow, says so once in its log, and tries again at each pass (limit 11).

A found start gets its row also when no seat has its fraud proof. Its round is then unknown, and it blocks as the hold of unknown round above does. Only the census key's threshold could sign it, so nobody outside that threshold can put one there. The fraud proof is the one thing a peer is asked for: first the holders of the census key at the start's height, who signed the start and so judged the proof, or the signers of the escrow that waits for it, then the census, 32 seats at a time. Bytes that do not hash to the proof's id cost that one request.

What listing costs. Nothing is listed before a round that holds back asks, so nothing on a network that has none. Then the blocks from 6 below the tip down to that round's census height, once, 288 at a read: 2 reads for 432 blocks, 42 for 12,000. A read that fails is tried again with half the blocks, down to one, so the remembered blocks come to stand at the very block the node does not hand out; the minute of rest after a failed read is for those very blocks alone. With the arena index a read is one query, because the index keeps every spend of a bond. Without it a read is the whole blocks, out of the seat's block cache where a census has read them, else from its Bitcoin node. After that one block for each new block, and at most 12 at an asking. One census for each block that has a found start without a row, eight blocks a pass: a thousand transactions of a start's shape in one block cost one census, and whoever mines them pays their fees. Only the witness item before the control block is read as the leaf, as the census reads it. With the arena index a made-up one costs nothing, because it spends no bond and the index does not keep it. Each pass reads the kept census of the tip once more, for the bonds it left out.

So nobody may be able to keep a confirmed table from the signers. A signer keeps every table it signed, also for others, before its signature leaves, and tries them all against the transaction on the chain; then those its peers show: the one they read as confirmed, their own, and those they signed. No table confirms without an honest signature, so one honest signer that is up is enough, whatever the senders hide (`A6`).

Reading what spent a hold needs a person in one case. A returned bond, or a table no seat has, is seen only in the block that spent it. A Bitcoin node without old blocks (pruned, or the installer's Electrum connection) does not hand that out. The seat then says so in its log and in `GET /slash-release`, and goes on by itself once it is connected to a full node.
1. A **table** waits until the hold of every earlier bond is spent or past return + 6. It waits for an earlier bond's escrow only if its own bond started after that escrow's close (`A2`, `Z2`).
2. A **closing** waits until the hold of every bond of the round that started by this close is spent or past return + 6, and until every earlier escrow is closed (`A4`, `A5`, `D1`).

## Proofs

An entry is proven by any one of these, checked by each signer itself:
1. Five FINAL signatures of committee members on its run, with its contract and the run's result.
2. The round's lock-set certificate naming it, where there is one (paying head-to-head rounds).
3. Signed answers of four different committee seats that list it. If a run with five signatures is shown at it, they prove it with that run, however many of them name it (`N1`). If none is, they prove it as a stake without a run (`C2`).
4. Only in a round without runs (attested): a claimed lock in the fraud proof itself. It proves the entry, with its contract, whose player's refund key is the lock's, and the stake on the lock. A lock not in the fraud proof proves nothing, and in a round with runs a lock proves nothing.

- **Signed answers.** Each seat signs its whole answer, with the round id. An answer for another round is refused. If a seat signed several, any of them counts. Signers hand answers on, so all count alike (`F1`).
- **A proof's id** is a hash of round, entry and run, not of its bytes: two sets of signatures for one run are one proof. Where a proof names no run (2, 4, and the second kind of 3) the run is 32 zero bytes. If an entry has proofs with and without a run, the run is read.
- **Handing in.** A seat that sees a hold-all or a table that holds the rest hands in, unasked, every proof of that round it has. It passes each new proof on at once. Players may hand in too.
- **In time.** Between the close and close + 6 each signer asks the others for their proofs. They hand each other only what they held at the close themselves, not what they took in the window, and each checks it. A door lists ids; the bytes are asked for one by one. What a signer then holds counts as held in time (`E5`).

## What a signer signs

| | Table | Hold-all | Closing |
|---|---|---|---|
| When | cap (or earlier, see Heights) to before D | D to before the return height | from close + 6 |
| Signs if | the offence stands; its turn; same counted entries, same `settled`, same amounts; every `unsure` id is in a signed answer | the offence stands; the hold is unspent; it knows no complete table (`D4`) | its turn; base and amounts as it computes them from the proofs named |
| Refuses | a proof missing that it holds; no rest held although it knows an unsure entry | any payment | an entry named as missing whose bytes it holds; a proof missing that it held in time; a closing without every proof of each closing it signed before for this escrow; after the round's first closing, any other set than that one's |
| Accepts | a valid proof more; a rest held for a reason it does not know | | a valid proof more (`E3`); a second closing that only adds proofs (`E4`) |
| Reads entries from | signed answers, proofs | nothing | the table on the chain, proofs; after the round's first closing, that one, and for another offence the contracts and results it names by hash |
| Reads holds, escrows, paid from | the chain | the chain | the chain |

- It takes `proofs` and `unsure` from the proposal, fetches and checks what it lacks, keeps it, builds the spend itself and signs only if the bytes are equal. A proof first seen this way after the close is valid, but was not held in time.
- It keeps every closing it signs before the signature leaves, so the rule about earlier ones holds after a restart. The same proofs at another load height are no new set, so all signers name one height, whenever they build: close + 6, or the block of the escrow if that is later. While the closing waits they move on together, a week (1,008 blocks) at a time: a record of the first height that nobody can read any more must not hold the escrow for ever. A door shows the bytes of the newest closing alone, and of the older ones their ids and signatures. It sends a complete spend at once. All closings of one escrow spend one output, so only one confirms.
- **The offence stands** is judged from bytes and the chain alone. A record this seat lacks is "cannot say", never "false", and is not kept as an answer. A forfeit of a lost entry is filed with five FINALs on that entry's losing run and on another entry's qualifying run. Off-table level 2 is judged from the entries four seats list. If the offence does not stand, no table and no hold-all is signed, and the bond goes back (`G1`).

## Data

- **Payout table, version 2** = version 1 and: `counted` [entry id, run hash, one byte for how the run was read: none, five signatures, five FINALs], `unsure` [entry id], `proofs` [proof id], `settled`, `held_sats`, `hold_all`. All of it is covered by the table's id. `unsure` holds only ids from signed answers, at most as many as the largest honest round has entries (256 today). The rest is held exactly if `unsure` has an id or `proofs` names an entry that is not counted. No amount for a player depends on `unsure`. Version 1 bytes do not change. The byte is in the table so that a closing depends on nothing one signer holds alone: every reader has it from the chain. A table with `held_sats` 0 has no closing; its escrow is spent as one of version 1.
- **Escrow outputs, version 2** = version 1 and `closing`: none, or
  - `first`: the id of the outputs of the round's first closing; zero in that one,
  - `offence`: 32 bytes (see "Amounts"),
  - `proofs` [proof id] and `proven` [entry id, run hash, how the run was read]: what the first closing read beside its base. Together with the base they fix the round's entries. None if `first` is named,
  - `missing` [entry id]: only in a later closing, and then `entries` is empty,
  - `entries` [entry id, player, what the player is owed].

  The lock time and `settled` are not in it: every reader has them from the chain and the table.
- **Fraud rule** (`slashHoldsOnEscrowSpend`): a spend without `closing` that leaves less than `held_sats` (less fee and margins) in the escrow, a closing with a lock time below T − 1, and a closing of a table with `held_sats` 0, are the same offence as paying a wrong player. `held_sats` is read only before the confirmed closing. A spend after it has no `closing`, and is held against the `entries` of that one, as far as its escrow's money went.
- **Version.** Rounds of the protocol version that carries this (called 44 in the rulings; release planning sets the number). Older rounds keep today's rules.

## What a seat keeps

| What | How long | A new seat gets it from |
|---|---|---|
| Start row, with `spent_txid` and `spent_height` | hold spent by a version 2 table: spent + 31 days, and until the round's last escrow is closed and empty; then its line in `slash_ended`. Any other: for good, as on 2.0 | listed and read off the own chain, counted by the census of its block or left out by it |
| Fraud proof | of a bond with a version 2 table: for good. Of any other: spent + 31 days as above | peers; checked by hash |
| Tables, closings, each with its block | for good: they are few | peers; checked against the id on the chain, or, once all they paid is spent, against the block that holds them (`E2`) |
| Entry proofs, signed answers | until the round's first closing: it names what they proved. A round without any closing keeps them | peers, by signature |
| Contract and result of every entry of a round | for good: a bond of that round can be slashed for as long as it stands, and no height ends that. Any later slash for another offence reads them | peers, or anybody, by the first closing's two hashes |
| The transcript of a run that a proof of this slash rests on, and of no other run (the one exception to §34, `transcript-prune.js`) | from the moment the seat has read the fraud proof of a hold of that round, until the round's last escrow is closed. One already deleted is simply not there: the proof must then rest on FINALs or signed answers | peers, by its hash |
| Census key named by the census, from the chain alone, in a census of 44 or later | hold spent + 31 days of median time, and while anything of 330 sat or more that hold's spend, or a later spend of its escrow, left under this key is unspent: an escrow made by the census key has no other key | chain |
| The holders' shares of that key, also through a reshare | until the round's last escrow is closed and empty | reshare |

**Why the fraud proof stays.** A late bond's closing takes its entries and what was paid from the closing before it. To read that one a seat rebuilds the escrow it spent, and only the fraud proof names the round's contract, and with it the panels. An old seat has done so and kept the result; a new store has not. Without the proof it would wait for good, and with too few old signers left nobody would be paid. The cost is one row of `relayed` for each bond: about half a kilobyte for a false run, with its contract. Beside the contracts and results of the same round, some 100 KB for 256 entries, that is little (`tools/slash-keep-size.mjs`). A proof kept so counts in the room a seat has for proofs about one node (1 MiB).

Who reads what of a bond that is over:

| Reader | Old seat | Seat with a new store |
|---|---|---|
| `mayClose`, `doorOf`, `fixedOf`, `paidBefore` (`roundBonds`) | `slash_ended`, table, closing | start from its own chain, round from proof or table, table and closing from peers |
| `contextOf` (the escrow a closing spent) | not asked: the closing is kept | fraud proof |
| `heldOf` (what a bond was slashed for) | only of the bond that closes | the same |
| A carrier that pays on later, its reserve row | start row or `slash_ended` | carried nothing |
| `/slash-pegin`, `/slash-releases`, liquidation and served-file payouts | start row: of a version 1 table or of no round it stays | start row |

Holders and threshold are read for the key's generation at the height the spend names, not at the start's height.
What the round has paid is never read from unspent outputs: they are gone once a carrier has moved them.

### In the code (step 2)

| What | Until when | Asked by | Whoever lacks it |
|---|---|---|---|
| Start row | `slash-keep.js` `keptUntil.start`: then `slash_ended`, or `over` where the row stays | its `sweep` | `slash-starts.js` `readMissed`: listed off its own chain (`main.js` `slashStartsIn`: the arena index, else whole blocks) and held against the started bonds of its own census of that block (`startedIn`: counted or left out; `whereScanned`: not before the scan of the census keys is there), beside the pass |
| Fraud proof | as long as a row that is not `over` or a line of `slash_ended` names it | `transcript-prune.js` through `slashNeeds` | `proofBytesFetched`: the holders of the census key that signed the start first, then 32 seats of the census at a time |
| Entry proofs | `keptUntil.entryProofs` | `sweep`, which first keeps the contract and result each one carries | the signers' doors (`slash-held-run.js`) |
| Contracts and results | `KEPT_FOR_GOOD`: the tables `entries`, `results`, `reruns` and `slash_entry_bytes`. No prune deletes from them; a test runs every prune and reads the source | | `gatherBytes`: during a later escrow's 30 days its signers ask each other's doors, and `POST /slash-entry-proofs` takes them from anybody |
| Transcripts | `keptUntil.transcripts` | `transcript-prune.js` | step 3 fetches one by its hash |
| Tables, closings | never dropped; `slash_ended` ties them to their round once the start row has gone | | `confirmedOf`, `findSpend`: the signers, then 32 seats of the census at a time |
| Census key | `arena-protocol/src/census-key-held.js` `censusKeysHeld`, one of the reads behind `censusNamedAt` | `census-key-chain.js` `planAt` | the chain |
| Shares | with their key: each reshare deals them on | `dropReplacedShares`, as before | the next reshare |

The start row, the entry proofs and the transcripts are read 6 blocks deep.

`slash_entry_bytes` is for a seat that was not drawn for the round or has lost its rows. It fills when a seat reads a loss for a closing, drops a proof, or is handed the bytes. `tools/slash-keep-size.mjs` measures it.

- **Key and shares are not the same question.** The key lives longer: it goes on being reshared. The shares a reshare replaced do not: they are dropped once its record is deeper than a reorg the scan follows (288 blocks), as before. They would open every bond and hold under that public key, not this escrow alone, to holders who have left and have nothing at stake. The escrow does not need them: the new holders sign for the same key, and a closing that names a height from before the reshare is signed with the shares of that time while they last, and at the next weekly height with the new ones.
- **Every node must read the same key life**, or two of them plan different reshares. So the census itself says whether it is one of 44 (`censusRunsHeld`): the version in force over its own entries (`version-in-force.js`: the census minimum of nodes in each role and 80 % of the bonded capital list it), as a federation record's body reads 42 off its census. Every node has the same entries, and no height is named. No build lists 44 yet, so on testnet4 and mainnet a key is retired as today, once no bond and no hold output names it. A regtest reads it at every height.
- Only outputs of the protocol's own transactions count: the hold, and what its spend and the spends of its escrow leave. A payment from anybody else to the same script never does, whatever its size, nor does an output below dust (330 sat).
- Version 1 escrows read their holders at the start's height and sign with the newest shares, as before.

## Limits

1. A complete table held back on purpose can confirm after return + 6, and those players get their loss twice, at the cost of that bond's rest (`D2`, accepted in 18648). A hold-all held back the same way pays no player.
2. An entry that none of the four proofs covers stays unproven. A loss is then read without it (18640; `L3`).
3. The counted entries can be wrong: a true entry that fewer than four seats list, with no proof by the cap, lets another be paid (`L1`, `L2`). A proof only some signers hold does not stop the others from completing a table without it.
4. Off-table level 2 with too few signers able to read the entries, and too few signers up between D and the return: the bond goes back (18640).
5. A signer that cannot reach any honest signer between close and close + 6 may miss a proof, or hold the only one (`L4`).
6. If signers' clients disagree on `settled` until D, there is no table, and the players wait for the closing.
7. Where no entry was unsure at the cap, the rest goes to the reserves at once. A player no seat had listed, whose proof comes later, finds nothing (accepted in 18729).
8. A run that never gets five signatures is read as no run. Two seats that hold their signatures back past the close decide between the two readings.
9. A later bond that started at most 78 / 24 / 12 blocks after an earlier one whose hold stays unspent gets no table: its hold-all follows at D, and its players are paid at the closing (`A1`). Started later, its table goes out at return + 6 of the earlier bond. The five bonds of a named claim start at one height: while the first one's hold stays unspent, none of the other four gets a table.

10. An offence closed after an entry's bytes are lost everywhere, or while no seat that has them answers at 6 blocks in a row, pays no player: its rest goes to the reserves (19744 C; `L5`). A signature already given for such a closing cannot be taken back. If the bytes turn up while enough of them are out, that closing can still confirm. A third bond, slashed for the same offence, pays the players if the bytes are there by then.

11. A seat that cannot read its own chain for the starts of a round's time (its Bitcoin node is pruned below the round's census height, its scan of the census keys is behind, or its census of a found start's block does not derive) signs no table and no closing of that round, and says so. A round whose blocks it can read is not held up by an older one. That depends on the seat's own node alone: no peer can bring it about, and neither can whoever files a start, because the age of a start's fee coin stops no round. A seat that can read what a fee input spent neither from the coin's transaction nor from the start's block (no transaction index and a Bitcoin node before 25) builds no table for that one start, and signs no closing of that start's round while that start's escrow is open. It signs every other round. The other seats sign.
12. Blocks 6 deep are listed once. A reorg deeper than that which puts a start and the spend of its hold into blocks a seat has listed is not seen by a seat that lacked that start, until it restarts; 6 blocks is what the rest of the slash code takes as final. And a start counts where the census of its own block carries its bond, counted or left out for what its node says. The seats that were up read a start at the tip of that or a later block, so a bond that the census carries only after it was started would be read by them and not by a seat that comes later. That leaves a bond started before it is as deep as the census asks, and a census that derives at one height and not at another. Neither is proven impossible. A transaction of a start's shape that names a key which never stood costs a seat without the arena index one census, as any made-up one does: its key is not held against the keys that stood before that census, because the list of them grows while the scan is behind and a remembered listing filtered by it would lose a start.

In 1, 2 and 3 a player can get more than the loss.

## Tests

- **Before the cap:** with six signed answers a slash waits for the cap, with seven that agree it goes out.
- **Cap:** the 18698 round pays A 1,000 at the cap and settles U at the close. Nine made-up entries leave A at 1,000 and the rest held. A proposal without a proof the signer holds gets no signature; one with a valid proof more does. Two seats that sign another run for A do not make A unsure, and a run with one signature counts for nothing, also when four honest answers carry it. A run with three signatures at the cap: B, the next one, is not paid, and the rest is held.
- **Closing:** none confirms before the close, on a regtest node, also with every unsure entry proven. One extra proof shown to one signer: all converge on the largest set and it confirms. The 18628 round pays 102,000 in every order of proofs. A proof one honest signer held at the close is in the closing. One first seen from outside at close + 3 is refused at the door. A closing with no readable loss pays nobody and confirms.
- **Growing:** a second closing without a proof of the first gets no signature, also after a restart of the signer.
- **One reading:** the round of 18728 with two bonds pays 101,000 in all, not 202,000. A proof after the first close is refused for the second bond too.
- **Later bonds:** a first closing with half the money names the full sums, and a bond slashed after all proofs are gone pays the other half. A small first offence and a larger later one pay each player the largest loss. Two offences that cost one entry 500 and 800 pay 800. Two bonds that started in one block for two offences close one after the other, in one order at every seat, and no signature leaves for the second before the first is 6 blocks deep. Two seats with different records build the same bytes for an offence. A wrong result is refused at the door. With one entry's bytes missing everywhere the closing waits, then pays nobody; with one seat holding them the others fetch them; a seat that holds them signs no closing that names them as missing.
- **Kept:** every prune a seat runs leaves the contracts and results of a slashed round.
- **New store:** after the first bond is over and all it paid has moved on, a seat with an empty store reads the round and signs the late bond's closing, for the same offence, for another, and after a version 1 table. While its Bitcoin node does not hand out the blocks of the round's time it signs nothing, says why, and asks no peer. A version 1 row stays, its fraud proof goes. A node that stepped out after its start and stayed out: all eight signers build the table of a node that stayed, byte for byte, and the release goes out.
- **A missed start:** a seat with a new store lists its chain once a round asks, and reads a start whose hold lived one block. What peers say (true starts at wrong heights, made-up starts, 3 of 8, all of them, nothing) changes no answer, no row and no read. A scan of the census keys that is behind, a pruned node: the seat waits, says so once, and goes on when it can read. A start a reorg took off stops nothing, and mined again it is read at its new height. A thousand transactions of a start's shape in one block cost one census, and a leaf anywhere but before the control block is no start. A node that says `serving = false` in the very block of its start and is back in the next: the seat that was up and the one that comes later keep the same row, field for field; on a real census a started bond left out for `serving = false`, no role, another version or the floor keeps hold, advertisement and script, and one under another key or too early in maturity has none. A fee coin 13 blocks below its start on a node without transaction index: the rate off the start's own block is the rate off the coin's transaction, and with neither the row is there without it and no round of that time waits. A node pruned below block 105: a round from 105 on lacks nothing while one from 90 waits. A block less than 6 deep is listed at each asking and not remembered, also when a lower round asked first. The gate of the scan answers no census above it.
- **Proofs:** four answers without a run and a run with five signatures at one honest signer: the closing counts the entry with its run. Without such a run it is a stake without a run. A run with five signatures shown at the player's other entry changes nothing there. Four seats list the entry and name different runs: a run among them counts only if it has five signatures and is shown at that entry. If none has, the entry is unsure at the cap where a run has three or four, and at the closing it is an entry without a run only if no run at it reached five. An answer from outside the committee or for another round does not count; a seat's second answer does. After a hold-all A counts by proof 3 and B gets nothing. A forfeit with a counted entry without a run: four listings prove it, A and B get 500 each, also when a dishonest seat has signed a run for it; three prove nothing. A market round: A and B, whose claimed locks the fraud proof shows, get 750 each; a lock not in it proves nothing, nor does a lock alone in a round with runs.
- **One payer:** the round's second payment goes out at return + 6 of an untouched first bond if the second bond started more than 78 / 24 / 12 blocks after it. Otherwise, and for the five bonds of a named claim, it goes out at the closing. No signature for a hold past its return height. A hold with an unread proof blocks until return + 6. Two bonds, each combination of table, hold-all and return, never pay more than the loss.
- **Offence:** with none the bond returns and nothing is signed. A seat without the round's entries says "cannot say".
- **Keys and records:** the census key signs on day 30 after a reshare. A seat with empty tables rebuilds and signs. A reorg of S.
- **Bytes:** version 1 tables and escrow outputs as before. An older seat's proposal without proof ids still gets its signature, and a version 1 escrow a version 1 spend. The largest honest round fits what a reader accepts from a peer.

## Building

Four steps, live together; nothing holds money before step 4: (1) the escrow holds and closes, with proofs 1 and 2; (2) records and keys last; (3) signed answers, proofs 3 and 4; (4) the table before and at the cap, the hold-all, the order of tables, the judge (a true forfeit judged false today is #6777).

Two rules of the order of tables came with step 1, for rounds where a bond holds a part (`paidBefore`), and step 4 keeps them: a bond that started after an earlier escrow's close gets no table before that closing is 6 blocks deep, and a hold past its return height gets none (`D3`). With rule 2 of "One payer at a time" no table pays beside a closing that is only signed or in the mempool. Step 4 also needs a fraud rule for a closing's fee: today nothing but the signers' own bytes limits it.
