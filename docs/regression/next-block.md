# Tick Tock Next Block: regression list (kanban #5994, #6025)

Every fault seen on Tick Tock Next Block that has a card on the board, one line each: the card, what the player
(or the play test, a devnet proof or a seat) saw, the cause, the commit on the 2.0 line that names the
card, and ONE small repeatable check. Rule: CLAUDE.md, "A game version is tested bug by bug" - before a
version of this game is built, every check below is green against the candidate source, and every
MISSING line gets its own check first.

- "Fixed in" lists at most two commits of the 2.0 line (base `abf853f795`) whose message names the card.
  "open" means the card is not done; "- (no commit on this line names the card)" means the fix landed
  elsewhere (the game's own app package, the 1.9 line, operations) or under another card.
- "Check" is a test file in this repo that names the card (in its file name or a comment), or that the
  fix commit added. Checks were mapped, not run: green or red is measured when the list is run against a
  candidate (one file at a time, `timeout 180`, `--test-timeout=120000`, on the test machine).
- **MISSING** means no repeatable check was found in this repo; the note says why when known.
- "v14 candidate" (kanban #6025): passed/total of each check, run against the Next Block v14 candidate source (branch
  nb-v14-6025: #6023 on the #6018 page line, #6014, the bundle rebuilt) on the test machine, one file at a time, `gtimeout 180`,
  `--test-timeout=120000`, Node 24.22.3 (a signing runtime: on another Node the replay checks refuse to sign, kanban #4221), the
  Next Block app placed with v14. "-" means no check in this repo.
- Open cards of this game that are not fixed by v14: #5971 (hoster failover after the start lands past the start door: seat and
  failover timing, no ruling yet), #5982 (merged into #5970, seat address announcement), #5957 (seat door CORS), #2945, #2979,
  #3035, #5173 - none of them is in the game package; each keeps its card.

Faults: 71. With a check: 44. MISSING: 27. (Counted for v14; the lines added since are not in these numbers.)

| Card | What the player saw | Cause | Fixed in | Check | v14 candidate |
|---|---|---|---|---|---|
| #435 | Lobby: 'Signer nodes did not answer in 10 s' over PLAY | Lobby reads of some seats took 7-23 s (no gzip) | 811d4b359a, 82fae74cf2 | **MISSING** | - |
| #446 | Backup warning overflowed the header on a phone | Two-line warning taller than the header row | 4a4067fc6f | **MISSING** | - |
| #515 | Header missing balance, deposit and withdraw | Game page header built without the wallet bar | - (no commit on this line names the card) | **MISSING** | - |
| #516 | Shop: second click did not return; title twice; footer missing | Shop screen layout | - (no commit on this line names the card) | **MISSING** | - |
| #607 | Footer missing on the launch page (PLAY / SPECTATE) | Footer shown only while the page's own loading screen was up | 285166bac0 | `packages/arena-client/test/lobby-row-at-read.test.js` | 6/6 |
| #757 | Games listed 0 open rounds although adverts were posted | Rounds posted but not seated/listed (see card) | 647f68e8a3, a18356d2ef | `packages/arena-node/test/announced-endpoints-757.test.js` | 3/3 |
| #789 | Backup notice wider than the frame; header cut the frame | Layout of the loading screen and Unity lobby | 2a192d1f63, d97b0b5099 | **MISSING** | - |
| #806 | Install failed: app pins do not read | Release pinned Next Block at two commits | e0f60f7f1a, 21d053874d | `packages/arena-node/test/app-pins-agree-806.test.js` | 2/2 |
| #827 | Lock return shown as a block height; no join countdown; small result text | Lobby texts | e645d4881a, 6084a0a798 | `packages/arena-client/test/page-lock.test.js` | 80/80 |
| #828 | Two trucks of one round started in the same bay | spawnBay ignored the player slot | 7743e56132, 583a1baf32 | `packages/arena-client/test/world-slot.test.js` | 5/5 |
| #915 | Tile showed 0 rounds after the seats hosted a new version | Tile counted only the old version | e67f525cb6 | **MISSING** | - |
| #962 | Truck drove through grey tanks | Wrecks are drawn with the tank model but are not solid | - (no commit on this line names the card) | **MISSING** (open) | - |
| #968 | Spectator zoom-out showed only grey | No background behind the world | b2d0c1127b | **MISSING** | - |
| #977 | Paid run: 'socket did not open', run not reaching the signer nodes | Seat host overloaded during a roll | - (no commit on this line names the card) | **MISSING** | - |
| #1123 | Release test tool could not play a version; a stop after the deposit lost it | Tool lacked the version's core; keys written too late | fd61d54e4e | **MISSING** | - |
| #1461 | Feedback link outside the game opened Next Block behind the dialog | ?feedback= read as a lobby link | b6463c3306, 2afa72f234 | **MISSING** | - |
| #1467 | Any unknown address parameter opened Next Block | Every non-view parameter read as a lobby link | 2afa72f234 | **MISSING** | - |
| #1483 | After Join the countdown sometimes did not appear, only lock messages | Join wait line not shown during the stake exchange | 707be38b49, 04b8074822 | `packages/arena-client/test/exchange-offers-1483.test.js`<br>`packages/arena-client/test/join-wait-line-1483.test.js` | 2/2<br>5/5 |
| #2764 | Without WebGL only 'Your browser does not support WebGL.' | No help text | e54bb38632 | `packages/arena-client/test/no-webgl-help-2764.test.js` | 1/1 |
| #2887 | No exit during PLAY | Unity app had no leave control | fa03581f30 | **MISSING** (Unity app; no check in this repo) | - |
| #2896 | Tooltips used decimal commas while tiles used points | Locale number format in the app | fa03581f30 | **MISSING** (Unity app; no check in this repo) | - |
| #2897 | Bottom bar said '1 parcels' | No singular | fa03581f30 | **MISSING** (Unity app; no check in this repo) | - |
| #2898 | No result screen after a paid round; balance changed silently | App showed no result | fa03581f30 | **MISSING** (Unity app; no check in this repo) | - |
| #2911 | 17 of 24 spawn bays earned exposure from the start | Score apron measured from one fixed bay for every truck | 143e0dc453, e64b71c5cb | **MISSING** (core score test lives with the game package, not in this repo) | - |
| #2940 | Next paid rounds joined without saying each one costs the stake again | Auto-next-round text | c5e0acca53 | `packages/arena-client/test/next-round.test.js` | 6/6 |
| #2943 | Cargo never counted while the run did not reach the signer nodes | Run delivery failed silently; some seats silent | ae39dcb91e | **MISSING** | - |
| #2945 | Seats held different end states for one round (FAILED vs VOID) | A short transcript at one seat | open | **MISSING** | - |
| #2974 | Some seats served one game fewer (a version missing) | Seats not restarted onto the new version | - (no commit on this line names the card) | **MISSING** | - |
| #2979 | First PLAY refused 'no proven endpoint / not on this round committee' | PLAY joined a stale pick (see #3035) | open | **MISSING** | - |
| #3035 | PLAY joined a closing round, not the one shown: 'too late for this round' | App joined the last polled pick, not the shown one | open | **MISSING** (Unity app fix; no check in this repo) | - |
| #3085 | A version never reached outside nodes | Plugin store packed a tree core as one file | caff57c6e3 | `packages/arena-node/test/plugin-tree-core-3085.test.js` | 4/5 (the red part imports the RPS app, not placed in the test tree; the Next Block tree-core parts green) |
| #3380 | No Next Block rounds on testnet | Duty poster fell back to a built-in template (config zero); seats refused every series | 81a0b34abd, 3ad461601e | `packages/arena-node/test/duty-nextblock-config-3380.test.js` | 6/6 |
| #3535 | The page refused its own Next Block core | Template cores differ from the app's bytes in comments | 36a9f7b529, 390f30fa8b | `packages/arena-client/test/page-core-v5.test.js` | 3/3 |
| #3669 | Paid joins refused (census mismatch) | Posted census counted a bond template the client refuses | 95ace187f7, 35e56ce845 | `packages/arena-node/test/census-v1-rule-from-3669.test.js` | 1/1 |
| #3699 | Shop Buy active while no paid round was listed; the buy could only fail | Buy not tied to a listed paid round | cd5ada7799 | `packages/arena-client/test/shop-paid-round-3699.test.js` | 2/2 |
| #3702 | Leaderboard: 'No node answered'; windows contradicted | Season digests differed per seat | 22c5c3ae42, 8cc0fb2b60 | `packages/arena-node/test/season-many-versions-3702.test.js`<br>`packages/arena-node/test/season-page-again-3702.test.js` | 1/1<br>1/1 |
| #3703 | Load stall said '(0%)' while the bar showed ~60 % | Message read Unity's percent, bar drew the boot step | 15a99ddddf | `packages/arena-client/test/page-load-stall.test.js` | 5/5 |
| #3790 | 'Withdrawal open in another tab' with no other tab; buttons stuck | Stale other-tab round claim never expired | bf9de03d19 | `packages/arena-client/test/page-round-claim-3790.test.js` | 5/5 |
| #3805 | 100 sat stake came back as 94 sat with no word before PLAY | Fees not disclosed | 1dd4d769ce | `packages/arena-client/test/page-stake-fees-3805.test.js` | 5/5 |
| #3903 | Devnet: auditors objected to every honest price round | Replay judged the price front wrongly | f7faa708a0, 29e1081d9e | `packages/arena-node/test/wf1489-price-front-cutover-3903.test.js`<br>`packages/arena-node/test/wf1489-price-front-objection-3903.test.js` | 3/3<br>1/1 |
| #4030 | Every result signed with front SIM/FLAT | frontOfRun read transcript.batches, which the canonical transcript does not carry | - (no commit on this line names the card) | `packages/arena-node/test/wf1489-price-front-cutover-3903.test.js` | 3/3 |
| #4476 | A day posted at an old version was refused by every seat (no rounds 00:00-02:57Z) | Written-version check asked inForce on a contract with no round id | db6aade781 | `packages/arena-node/test/duty-inforce-built-4189.test.js` | 2/2 |
| #4503 | Hosted version loaded a page missing from the bundle (404) | Legacy page path for a non-in-game version | fd5e4e2eaa, 07621706c4 | `packages/arena-client/test/hosted-lobby-4503.test.js` | 1/1 |
| #4593 | Rounds not seated under load | Members signed different seatings | 39cc90bf2b, 7f0c77a33c | `packages/arena-node/test/seating-checkin-resign-4593.test.js`<br>`packages/arena-node/test/seating-split-4593.test.js` | 2/2<br>1/1 |
| #4708 | Play refused: 'this page carries no such core' | Page looked for an in-page core for a hosted round | 1c78ad319d, 7f0c77a33c | `packages/arena-client/test/frame-node-hint-4708.test.js`<br>`packages/arena-client/test/header-sources-4708.test.js` | 3/3<br>5/5 |
| #4892 | Play test 12-14, free round: 'a hosted client asks nobody outside the round (<seat host>)' | Hosted shell refused the committee member's proven door (found there, fixed as #4902) | see #4902 | `packages/arena-node/test/hosted-nextblock-proven-door-4902.test.js` | 2/2 |
| #4902 | Free round: seats refused the session; client call blocked | Hosted shell blocked the seat door; door not proven | d436390d88, 8e319c36eb | `packages/arena-client/test/handoff-doors-4902.test.js`<br>`packages/arena-node/test/hosted-nextblock-proven-door-4902.test.js` | 2/2<br>2/2 |
| #5119 | Paid: the play page never opened | Paid join path of the hosted client (see card) | 61ca2a88db, fc2baf3380 | `packages/arena-client/test/nb-paid-join-5119.test.js` | 4/4 |
| #5150 | Perfect runs of hosted versions earn no badge | The badge counts only game ids in KNOWN_GOOD_GAMES; the 2.0 hosted versions (v10-v14) are not listed | open on this line (v10/v11 ids added on the wave-3 line, PR #291); a page/seat change, not part of a game package | `packages/arena-protocol/test/badges.test.js`<br>`packages/arena-client/test/every-hosted-game-known.test.js` | 6/6<br>0/1 RED before and after (base: v10 first) - see #5150 |
| #5173 | Paid: the stake arrived after the entry closed | Move took 69 s | open | **MISSING** (open) | - |
| #5204 | Paid rounds open but no seated game node | Seating relay split under load | 4c30cefeaf | `packages/arena-node/test/seating-reach-split-5204.test.js` | 5/5 |
| #5366 | Daily play test: deposit after entry close | Fresh wallet's first lock slower than the round's time left (see #5369) | open | `packages/arena-client/test/nb-first-play-retry-5369.test.js` | 6/6 |
| #5369 | First PLAY of a fresh wallet refused (entry closed before the deposit) | Page picked a round with too little time for a first lock | f2ec7d6963, 0cc44fe97a | `packages/arena-client/test/nb-first-play-retry-5369.test.js` | 6/6 |
| #5373 | Daily play test 12-17: 'only 0 of 4 providers gave a chain' | One timer for the whole /headers read, no re-arm while bytes arrive | library (page n8 line) | `packages/arena-client/test/agreed-chain-5373.test.js` | 4/4 |
| #5378 | Every round read ~1 MB of /headers per seat | No delta read past a kept chain | library + seats (GET /headers?from=) | `packages/arena-client/test/headers-delta-5378.test.js`<br>`packages/arena-node/test/headers-from-5378.test.js` | 5/5<br>1/1 |
| #5538 | Devnet: 'an http:// node from an https:// page' | Session door dialled the endpoint of the bond's creation, not its advert update | 6782f8a246, 488a6a86d7 | `packages/arena-client/test/native-bond-update-endpoint-5538.test.js` | 3/3 |
| #5933 | Session blocked by the play page CSP | Same as #5538 (duplicate) | 488a6a86d7 | `packages/arena-client/test/native-bond-update-endpoint-5538.test.js` | 3/3 |
| #5945 | Protocol-42 version: 'the seats refused the session: Failed to fetch' | v13's signed client carries the library from before #5538 (asset 03464721) | v14 (this list's candidate): library rebuilt from the tree | `packages/arena-node/test/hosted-nextblock-library-6025.test.js` (+ `NB_HOSTED_DIR`) | 3/3; package 4/4 (v13 package red: stale client) |
| #5947 | Play test passed on 'client loaded' while the browser had no WebGL | Test checked load, not play | play test harness (test machine): Unity ticks > 0 and keys pressed (#6013) | the play test's NB line (outside this repo) | - |
| #5956 | Paid: entry refused 'publish the handout first'; player could not start | Entry sent to a drawn-but-unseated seat | 77b5d1cc30, c3fc401077 | `packages/arena-client/test/entry-seated-home-5956.test.js` | 4/4 |
| #5957 | Stake return reads failed in the browser (CORS) | GET /refused-lock has no CORS header | open | **MISSING** (open) | - |
| #5968 | Hosted entry shortly before the start was FORFEIT | Join tick 0 while the hosted game loads ~35 s | ec61d7e6ad | `packages/arena-client/test/hosted-join-lead-5968.test.js` | 3/3 |
| #5970 | Client requests to one committee seat failed CORS | Seat offered under a private address | open | **MISSING** (open) | - |
| #5971 | Hoster failover after the start lost the run (FORFEIT) | Failover lands past the start door | open | **MISSING** (open) | - |
| #5982 | Paid FORFEIT with the entry on every seat | Client delivered no batch to any seat (see card) | open | **MISSING** (open) | - |
| #6011 | Paid: 'a hosted client asks nobody outside the round (<private host>)' - Not played | Handoff did not hand each drawn member's advertised door | a1b0f9ec24 (page n8l) | `packages/arena-client/test/handoff-advert-doors-6011.test.js` | 3/3 |
| #6013 | Paid: run played to 4920, '0 of 5 nodes hold all of it', signed FAILED | Play test bot never pressed a key (MISSED is the right verdict); player-side part split to #6014 | play test harness (judgePlayed) | `packages/arena-node/test/hosted-nextblock-6013.test.js` | 3/3 |
| #6014 | A late joiner sees '0 of 5 nodes hold all of it' / 'not secured' | Shell handed secureTranscript nextTick, the seats count from the join tick | 7d4ade8d3c (shell, v14) | `packages/arena-node/test/hosted-nextblock-6013.test.js` | 3/3 |
| #6023 | Cannot start below ~860 KB/s: 'only 0 of 4 providers gave a chain (no answer in 10000 ms)' | Frozen library c644a5ed: one 10 s timer, no re-arm, no delta, committee and door read whole at once (8 reads) | 78d373702b (library) + v14 (frozen copy rebuilt) | `packages/arena-client/test/agreed-chain-one-read-6023.test.js`<br>`packages/arena-node/test/hosted-nextblock-library-6025.test.js` | 3/3<br>3/3 |
| #6025 | Devnet v14 proof: 'the session proved a seat of the committee at http://...' then 'Not played: the seats refused the session: Failed to fetch' | The shell made bond providers from the census (#4708) but dropped each entry's advert update, so #5538's library fix never saw the update and the door was the bond's first endpoint | v14 (shell `bondBodyOf`) | `packages/arena-node/test/hosted-nextblock-bond-update-6025.test.js` | 4/4 |
| #6025 | Devnet v14 proof: 'no proven endpoint: the advertisement's endpoint "wss://127.0.0.1:..." is not a secure socket address' | The page passes Client.at `localOk` when served from a local host (#3125); the hosted shell passed nothing, so no hosted round could be proved on a devnet | v14 (shell `servedLocally`) | `packages/arena-node/test/hosted-nextblock-bond-update-6025.test.js` | 4/4 |
| #6027 | Devnet v14 proof on a protocol-42 round: signed FORFEIT 0; every seat refused tick 0 'a player-assembled protocol 5 reading set: a round that certifies its prices (protocol 39, or 42 and on) requires a committee-certified sample' | tools/hosted-nextblock/prices.js is a one-time copy of the page's price script (#4009) and never got the page's certified-sample path (ad2f1b38d7, #5109): no certSigs to submitAttestedSample/submitAttestedTape | prices.js (v14) | `packages/arena-client/test/hosted-prices-certified-6027.test.js` | 2/2 |
| #6029 | At 300 KB/s the round is seated ~65 s before its start but the game needs ~108 s to load: FORFEIT 0; each new hoster seat is a new ~29 MB download | Every seat is another URL for the browser cache; the start files are fetched only after seating | v15 candidate (nb-v15-6029): lobby prefetch on the tile tap (arena-client game-prefetch.js), the shell asks the lobby's seat first (lobbyOriginOf), the seat's /asset/ answers CORS (59c5ce34f4) | packages/arena-node/test/hosted-nextblock-lobby-origin-6029.test.js, packages/arena-client/test/game-prefetch-6029.test.js, packages/arena-node/test/asset-cors-6029.test.js; devnet: a second open on another seat downloads 0 bytes of the build |
| #6048 | New wallet: welcome money cannot pay a protocol-42 round ('Paid rounds there are paused') | The federation new money went to had none of its guardians in the round's census (their adverts lacked protocol 42) | page candidate (not live) | `packages/arena-client/test/deposit-not-b-6048.test.js`<br>`packages/arena-client/test/page-copies-6048.test.js` | page, not package |
| #6051 | 'Could not start: ... is not listed by the census' on every paid entry of v14, the tile hiding the playable v12 | The grid's own protocol-42 census held 7 nodes, 6 naming v14 (7 needed); the seat judged the listing on the whole census, the tile not at all | page + seat candidate (not live) | `packages/arena-node/test/duty-grid-listed-6051.test.js`<br>`packages/arena-client/test/unlisted-version-not-offered-6051.test.js` | page and seats, not package |
| #6052 | About 105 sat leave the wallet on each refused Play | The stake is moved between federations before the entry is refused (see card) | open | **MISSING** (open) | - |
| #6050 | Hoster of rank 1 gone during a run: the next hoster began the run again, FORFEIT for two marks at one tick | The shell asked one seat, the one that was gone, whether the run had begun | 3cb5dfb646, ad18a6ffd2 (v15) | `packages/arena-node/test/hosted-nextblock-resume-6050.test.js`<br>`packages/arena-client/test/run-begun-again-6050.test.js` | 8/8<br>2/2 (v15) |
| #6050 | Reload of the game tab: 'Not played: this address carries no handoff' | The first load took the handoff out of the address and nothing kept it | 3cb5dfb646 (v15) | `packages/arena-node/test/hosted-nextblock-resume-6050.test.js` | 8/8 (v15) |
| #6050 | First devnet round of v15: '0 of 5 answered' for ever, no session, FORFEIT | The resume check read GET /transcript unsigned; a seat answers it in a running shared-world round only to the entry's session key (#4093), and the tests' seats answered everybody | ad18a6ffd2 (v15) | `packages/arena-node/test/hosted-nextblock-resume-6050.test.js` (its seats hold the real door's rule) | 8/8 (v15) |
| #6029 | The big files (~24 MB) loaded again after the stake, from the hoster | The shell cleared its address before it read `?files=` | 0c3d329648 (v15) | `packages/arena-node/test/hosted-nextblock-files-seat-6050.test.js` | 2/2 (v15) |
| #6050 | Stake lock accepted 26-46 s after the entry: too little time left before the start door, FORFEIT | The join tick was fixed before the guardians' acceptance was waited for | 4261c0f151 (page) | `packages/arena-client/test/lock-before-entry-6050.test.js` | 5/5 (v15) |
| #6050 | KNOWN LIMIT: at 100 KB/s, handed to another hoster than the one the scripts came from: FORFEIT | ~5.2 MB of scripts (~52 s) are loaded after the stake; from the entry to the first mark there are 50 s | open | no check yet (model: `V04_other_hoster_100`) | - |
| #5971 | KNOWN LIMIT: failover or reload before the first mark: FORFEIT | An entry made early joins at tick 0 and has 20 s after the start, whatever the second load takes | open | no check yet (model: `V14_failover_before_first_mark`, `V18_reload_before_first_mark`) | - |
| #5971 | KNOWN LIMIT: the hoster fails while the game loads after the stake: FORFEIT when its seat is back in time to sign, or when only its web door is silent; returned when it stays gone | Before the game is up the shell asks its hoster without a failover, and the lobby does not send the player on | open | no check yet (model: `V08`, `V09`, `V10`) | - |
| #6050 | KNOWN LIMIT: a run resumed more than 25 s behind the round's clock ends FAILED | No mark more than 1,500 ticks behind the clock is receipted (#3680, a rule against copied and delayed runs); 17 s of scripts at 300 KB/s are enough with the game's own start | open (ruled behaviour) | the rule: `packages/arena-node/test/wf3680-round-clock.test.js`; the lost run: no check yet (model: `V12`, `V16`) | - |
| #6050 | For the version after v15: signing fails in the browser and the player reads '0 of 5 answered' until the round is over | The shell's catch turns a failed signature into an unsigned read, which every seat refuses; it should say that this browser cannot sign | open | no check yet | - |
