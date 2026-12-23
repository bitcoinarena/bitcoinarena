# How a slash ends

Kanban #6134, version 4, with the rulings up to comment 18753 (2026-12-23). Steps 1 and 2 of "Building" are seat code; nothing writes a version 2 table before step 4. The names in backticks like `B4` are scenarios of the model in this folder; `README.md` says which of them have run.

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
- **Paid**: for each player, the sum of the losses named by the round's confirmed tables and closings. Not the outputs: those may still wait for a carrier.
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
- **Later closings:** the first closing fixes the entries and `settled` for the round. A later one names it, reads the same, and pays only what that reading still owes. A proof that comes later counts for no bond of the round (`E7`). It reads this from the first closing's `entries` and needs no proof, however late its bond's slash starts (19724): a first closing that had enough has paid all it names, so a later one pays no player and the reserves get its rest. One that had too little names each player's part of what there was, not the loss: then the later one still reads the proofs the first one named (see Open).
- **A later table** counts what the first confirmed table counted, and takes its `settled` (`F2`).
- **After the round's first confirmed closing** a table or closing reads that closing's set and no other. Nothing is unsure, and a proof a signer holds beyond the set is no reason to refuse.
- **A loss that cannot be read** (`slashLosses` is not ok, for example with no entry at all): the closing pays nobody and the rest goes to the reserves. A table is not signed if one of its readings cannot be read.
- **`settled`** (are the round's locks gone?) is read by a table's signers from their own federation client. A closing takes it from its table; after a hold-all it is "yes" (`E1`).
- A bond too small for its losses is shared as `slashDistribution` does today. Fee and carrier margin come off the held rest or the reserves' part, never off a player while that part can bear it. A rest below dust makes no escrow: it joins the largest reserves' part, or else the fee.

## One payer at a time

Bonds of one round are ordered by start height, then proof id (a named claim's bonds: node key), as `paidBefore` does today. Decided from spends on the chain, never from signatures seen (`A1`). A hold does not show its round. One that started at or after this round's census height, and whose fraud proof the signer has not read, blocks like a hold of this round, until it is unspent past return + 6, or back with its owner, or spent by a table and its proof read, or spent more than 31 days of median time ago. It is back with its owner when its spend waited for the return height, whatever else the owner wrote into it. A hold known to be of this round and spent by a table the signer lacks is waited for without end: what it paid is not known.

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
| Refuses | a proof missing that it holds; no rest held although it knows an unsure entry | any payment | a proof missing that it held in time; a closing without every proof of each closing it signed before for this escrow; after the round's first closing, any other set than that one's |
| Accepts | a valid proof more; a rest held for a reason it does not know | | a valid proof more (`E3`); a second closing that only adds proofs (`E4`) |
| Reads entries from | signed answers, proofs | nothing | the table on the chain, proofs; after the round's first closing, that one |
| Reads holds, escrows, paid from | the chain | the chain | the chain |

- It takes `proofs` and `unsure` from the proposal, fetches and checks what it lacks, keeps it, builds the spend itself and signs only if the bytes are equal. A proof first seen this way after the close is valid, but was not held in time.
- It keeps every closing it signs before the signature leaves, so the rule about earlier ones holds after a restart. The same proofs at another load height are no new set, so all signers name one height, whenever they build: close + 6, or the block of the escrow if that is later. While the closing waits they move on together, a week (1,008 blocks) at a time: a record of the first height that nobody can read any more must not hold the escrow for ever. A door shows the bytes of the newest closing alone, and of the older ones their ids and signatures. It sends a complete spend at once. All closings of one escrow spend one output, so only one confirms.
- **The offence stands** is judged from bytes and the chain alone. A record this seat lacks is "cannot say", never "false", and is not kept as an answer. A forfeit of a lost entry is filed with five FINALs on that entry's losing run and on another entry's qualifying run. Off-table level 2 is judged from the entries four seats list. If the offence does not stand, no table and no hold-all is signed, and the bond goes back (`G1`).

## Data

- **Payout table, version 2** = version 1 and: `counted` [entry id, run hash, one byte for how the run was read: none, five signatures, five FINALs], `unsure` [entry id], `proofs` [proof id], `settled`, `held_sats`, `hold_all`. All of it is covered by the table's id. `unsure` holds only ids from signed answers, at most as many as the largest honest round has entries (256 today). The rest is held exactly if `unsure` has an id or `proofs` names an entry that is not counted. No amount for a player depends on `unsure`. Version 1 bytes do not change. The byte is in the table so that a closing depends on nothing one signer holds alone: every reader has it from the chain. A table with `held_sats` 0 has no closing; its escrow is spent as one of version 1.
- **Escrow outputs, version 2** = version 1 and `closing`: none, or `first` (the id of the outputs of the round's first closing; zero in that one), `proofs` [proof id] (none if `first` is named) and `entries` [entry id, player, loss]. The lock time and `settled` are not in it: every reader has them from the chain and the table.
- **Fraud rule** (`slashHoldsOnEscrowSpend`): a spend without `closing` that leaves less than `held_sats` (less fee and margins) in the escrow, a closing with a lock time below T − 1, and a closing of a table with `held_sats` 0, are the same offence as paying a wrong player. `held_sats` is read only before the confirmed closing. A spend after it has no `closing`, and is held against the `entries` of that one.
- **Version.** Rounds of the protocol version that carries this (called 44 in the rulings; release planning sets the number). Older rounds keep today's rules.

## What a seat keeps

| What | How long | A new seat gets it from |
|---|---|---|
| Fraud proof; start row, with `spent_txid` and `spent_height` | hold spent + 31 days, and until the round's last escrow is closed and empty | peers; checked by hash and against the block at that height |
| Tables, closings | for good: they are few | peers; checked against the id on the chain (`E2`) |
| Entry proofs, signed answers; contracts and results of the counted entries | until the round has its first closing and its last escrow is closed and empty; a round without any closing keeps them | peers, by signature |
| The transcript of a run that a proof of this slash rests on, and of no other run (the one exception to §34, `transcript-prune.js`) | from the moment the seat has read the fraud proof of a hold of that round, until the round's last escrow is closed. One already deleted is simply not there: the proof must then rest on FINALs or signed answers | peers, by its hash |
| Census key named by the census, from the chain alone, in a census of 44 or later | hold spent + 31 days of median time, and while anything of 330 sat or more that hold's spend, or a later spend of its escrow, left under this key is unspent: an escrow made by the census key has no other key | chain |
| The holders' shares of that key, also through a reshare | until the round's last escrow is closed and empty | reshare |

Holders and threshold are read for the key's generation at the height the spend names, not at the start's height.
What the round has paid is never read from unspent outputs: they are gone once a carrier has moved them.

### In the code (step 2)

| What | Until when | Asked by | Whoever lacks it |
|---|---|---|---|
| Start row, fraud proof | `slash-keep.js` `keptUntil.start` | its `sweep`; `transcript-prune.js` through `slashNeeds` | `slash-starts.js` `readMissed`: named by a peer, then read from the own chain |
| Entry proofs | `keptUntil.entryProofs` | `sweep` | the signers' doors (`slash-held-run.js`) |
| Transcripts | `keptUntil.transcripts` | `transcript-prune.js` | step 3 fetches one by its hash |
| Tables, closings | never dropped; `slash_ended` ties them to their round once the start row has gone | | `confirmedOf`, `findSpend` |
| Census key | `arena-protocol/src/census-key-held.js` `censusKeysHeld`, one of the reads behind `censusNamedAt` | `census-key-chain.js` `planAt` | the chain |
| Shares | with their key: each reshare deals them on | `dropReplacedShares`, as before | the next reshare |

The first three rows are read 6 blocks deep.

- **Key and shares are not the same question.** The key lives longer: it goes on being reshared. The shares a reshare replaced do not: they are dropped once its record is deeper than a reorg the scan follows (288 blocks), as before. They would open every bond and hold under that public key, not this escrow alone, to holders who have left and have nothing at stake. The escrow does not need them: the new holders sign for the same key, and a closing that names a height from before the reshare is signed with the shares of that time while they last, and at the next weekly height with the new ones.
- **Every node must read the same key life**, or two of them plan different reshares. So the census itself says whether it is one of 44 (`censusRunsHeld`): the version in force over its own entries (`version-in-force.js`: the census minimum of nodes in each role and 80 % of the bonded capital list it), as a federation record's body reads 42 off its census. Every node has the same entries, and no height is named. No build lists 44 yet, so on testnet4 and mainnet a key is retired as today, once no bond and no hold output names it. A regtest reads it at every height.
- Only outputs of the protocol's own transactions count: the hold, and what its spend and the spends of its escrow leave. A payment from anybody else to the same script never does, whatever its size, nor does an output below dust (330 sat).
- Version 1 escrows read their holders at the start's height and sign with the newest shares, as before.

### Open, for the spec

1. A first closing that could not pay the whole loss, and a bond of that round that starts after the proofs are gone. `entries` says what a closing pays, not the loss, so nobody can read what is still owed. That bond's closing waits and its rest stays in the escrow. We propose: a closing's `entries` name what each player is still owed, also where the escrow has less. What each gets of it follows from the escrow's value on the chain, and a later closing pays the difference.
2. A later bond for another offence of the same round. The first closing names the losses of its own offence. By 19724 it is the round's one reading, so the later closing pays nothing for the other offence.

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

In 1, 2 and 3 a player can get more than the loss.

## Tests

- **Before the cap:** with six signed answers a slash waits for the cap, with seven that agree it goes out.
- **Cap:** the 18698 round pays A 1,000 at the cap and settles U at the close. Nine made-up entries leave A at 1,000 and the rest held. A proposal without a proof the signer holds gets no signature; one with a valid proof more does. Two seats that sign another run for A do not make A unsure, and a run with one signature counts for nothing, also when four honest answers carry it. A run with three signatures at the cap: B, the next one, is not paid, and the rest is held.
- **Closing:** none confirms before the close, on a regtest node, also with every unsure entry proven. One extra proof shown to one signer: all converge on the largest set and it confirms. The 18628 round pays 102,000 in every order of proofs. A proof one honest signer held at the close is in the closing. One first seen from outside at close + 3 is refused at the door. A closing with no readable loss pays nobody and confirms.
- **Growing:** a second closing without a proof of the first gets no signature, also after a restart of the signer.
- **One reading:** the round of 18728 with two bonds pays 101,000 in all, not 202,000. A proof after the first close is refused for the second bond too.
- **Proofs:** four answers without a run and a run with five signatures at one honest signer: the closing counts the entry with its run. Without such a run it is a stake without a run. A run with five signatures shown at the player's other entry changes nothing there. Four seats list the entry and name different runs: a run among them counts only if it has five signatures and is shown at that entry. If none has, the entry is unsure at the cap where a run has three or four, and at the closing it is an entry without a run only if no run at it reached five. An answer from outside the committee or for another round does not count; a seat's second answer does. After a hold-all A counts by proof 3 and B gets nothing. A forfeit with a counted entry without a run: four listings prove it, A and B get 500 each, also when a dishonest seat has signed a run for it; three prove nothing. A market round: A and B, whose claimed locks the fraud proof shows, get 750 each; a lock not in it proves nothing, nor does a lock alone in a round with runs.
- **One payer:** the round's second payment goes out at return + 6 of an untouched first bond if the second bond started more than 78 / 24 / 12 blocks after it. Otherwise, and for the five bonds of a named claim, it goes out at the closing. No signature for a hold past its return height. A hold with an unread proof blocks until return + 6. Two bonds, each combination of table, hold-all and return, never pay more than the loss.
- **Offence:** with none the bond returns and nothing is signed. A seat without the round's entries says "cannot say".
- **Keys and records:** the census key signs on day 30 after a reshare. A seat with empty tables rebuilds and signs. A reorg of S.
- **Bytes:** version 1 tables and escrow outputs as before. An older seat's proposal without proof ids still gets its signature, and a version 1 escrow a version 1 spend. The largest honest round fits what a reader accepts from a peer.

## Building

Four steps, live together; nothing holds money before step 4: (1) the escrow holds and closes, with proofs 1 and 2; (2) records and keys last; (3) signed answers, proofs 3 and 4; (4) the table before and at the cap, the hold-all, the order of tables, the judge (a true forfeit judged false today is #6777).

Two rules of the order of tables came with step 1, for rounds where a bond holds a part (`paidBefore`), and step 4 keeps them: a bond that started after an earlier escrow's close gets no table before that closing is 6 blocks deep, and a hold past its return height gets none (`D3`). With rule 2 of "One payer at a time" no table pays beside a closing that is only signed or in the mempool. Step 4 also needs a fraud rule for a closing's fee: today nothing but the signers' own bytes limits it.
