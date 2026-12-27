------------------------ MODULE ProtocolActivation ------------------------
(***************************************************************************)
(* Advert updates, the census of a grid, its posting and confirmation, the *)
(* lobby's tile, the federation new money goes to, and the join path up to *)
(* the refusal.  One step of `tip` is one block.  Every action names the   *)
(* function it mirrors; file:line is given in README.md.                   *)
(* Versions: 1 = the working older one, 2 = the new one.                   *)
(* Protocols: 1 = 41, 2 = 42.  Group L guards federation A, M guards B.    *)
(***************************************************************************)
EXTENDS Integers, FiniteSets, TLC

CONSTANTS
  L, M,            \* the seats, by the federation they guard
  LateL,           \* seats of L whose advert naming version 2 is not on the chain yet
  BondL, BondM,    \* bond per seat
  ListMin,         \* GAME_LISTED_MIN_NODES
  DrawMin,         \* the network's census minimum
  FedNeed,         \* thresholdOf(guardians)
  Depth,           \* censusDepth
  BeaconLead,      \* posting -> beacon block
  BeaconDepth,     \* the beacon's depth before a round is drawn
  MaxTip,
  MSpeaks,         \* TRUE: the M adverts name protocol 42 from the start
  PostRule,        \* "template" (as the code is), "written": also listed in the census of the written protocol
  TileRule,        \* "newest" (as the code is), "listed"
  PrepareRule,     \* what ARENA_PREPARE_FUNDS moves money for: "none", "any" (before #6052), "offered" (v15 page)
  JoinRule,        \* "money" (as the code is: money, then the check), "check"
  FedRule          \* "any" (as the code is), "paying": status read on the paying round's census

Seats == L \cup M
NotYet == 1000
VARIABLES
  tip,
  hL,        \* seat of L -> height of its advert naming version 2
  hM,        \* height of the M adverts naming protocol 42
  grid,      \* the new grid: [at, c, v, p] or none (v = 0)
  pubH,      \* confirmation height of its posting
  pushed,    \* last block in which the duty pushed its lines
  pushes,
  short,     \* the seats' view of its census ends at the census height
  tookFree, tookPaid,
  wallet, join, tapped, moved,
  ahead      \* what money was moved ahead for: "no", "playable", "refused"
gvars == <<grid, pubH, pushed, pushes, short, tookFree, tookPaid>>
pvars == <<wallet, join, tapped, moved, ahead>>
vars  == <<tip, hL, hM, gvars, pvars>>

Bond(s)      == IF s \in L THEN BondL ELSE BondM
SumBond[S \in SUBSET Seats] == IF S = {} THEN 0 ELSE LET s == CHOOSE x \in S : TRUE IN Bond(s) + SumBond[S \ {s}]

\* census.js censusEntries: a node's newest advert at or below the height decides; it is in the census of a
\* protocol only if that advert names it
Speaks(s, h, p) == p = 1 \/ (IF s \in L THEN TRUE ELSE hM <= h)
Hosts(s, h, v)  == v = 1 \/ (IF s \in L THEN hL[s] <= h ELSE TRUE)
Census(h, p)    == {s \in Seats : Speaks(s, h, p)}
\* game-listing.js censusListing
Listed(v, h, p) ==
  LET C == Census(h, p)  H == {s \in C : Hosts(s, h, v)}
  IN Cardinality(H) >= ListMin /\ SumBond[H] * 100 >= SumBond[C] * 34

Old    == [at |-> 0, c |-> 0, v |-> 1, p |-> 1]        \* the day's grid already open, at the older version
NoGrid == [at |-> 0, c |-> 0, v |-> 0, p |-> 0]
Posted == grid.v # 0
Beacon == grid.at + BeaconLead
Dead   == Posted /\ tip >= Beacon /\ pubH > Beacon     \* duty-day.js: "beacon came while unconfirmed"
Open   == Posted /\ ~Dead /\ tookPaid /\ tip >= Beacon + BeaconDepth
Grids  == {Old} \cup (IF Open THEN {grid} ELSE {})

Init ==
  /\ tip = Depth /\ hL = [s \in L |-> IF s \in LateL THEN NotYet ELSE 0]
  /\ hM = (IF MSpeaks THEN 0 ELSE NotYet)
  /\ grid = NoGrid /\ pubH = NotYet /\ pushed = 0 /\ pushes = 0 /\ short = TRUE
  /\ tookFree = FALSE /\ tookPaid = FALSE
  /\ wallet = "none" /\ join = "idle" /\ tapped = 0 /\ moved = FALSE /\ ahead = "no"

\* duty-day.js newestFields -> duty-guard.js pickTemplateVersion: listed in the census read with the HELD template's
\* protocol (duty-poster.js censusEntriesAt = censusFor(contractAt(..))), then duty-poster.js openGrid ->
\* gridProtocolOf: the highest protocol whose census draws the committee and whose nodes hold 80 % of the capital
Fits(v, h, p) ==
  /\ Cardinality({s \in Census(h, p) : Hosts(s, h, v)}) >= DrawMin
  /\ SumBond[{s \in Seats : Speaks(s, h, p)}] * 100 >= SumBond[Seats] * 80
WrittenAt(v, h) == IF v = 2 /\ Fits(v, h, 2) THEN 2 ELSE 1
Takes(v, h)  == /\ Listed(v, h, 1)
                /\ PostRule = "written" => Listed(v, h, WrittenAt(v, h))
Post ==
  /\ ~Posted
  /\ LET h == tip - Depth
         v == IF Takes(2, h) THEN 2 ELSE 1
     IN grid' = [at |-> tip, c |-> h, v |-> v, p |-> WrittenAt(v, h)]
  /\ UNCHANGED <<tip, hL, hM, pubH, pushed, pushes, short, tookFree, tookPaid, pvars>>

\* duty-day.js postKept -> grid-build.js postSeriesLine -> server.js takeGridSeries / publishedHere; main.js chainFor:
\* a view short of its beacon is extended by an ask that comes once the beacon is deep, and answers the old view to it
PushDue == Posted /\ pubH <= tip /\ ~Dead /\ pushed < tip /\ ~(tookFree /\ tookPaid)
Push ==
  /\ PushDue /\ pushed' = tip /\ pushes' = pushes + 1
  /\ tookPaid' = TRUE
  /\ tookFree' = (tookFree \/ ~short \/ pubH <= grid.c)
  /\ short' = (short /\ tip < Beacon + BeaconDepth - 1)
  /\ UNCHANGED <<tip, hL, hM, grid, pubH, pvars>>

\* a miner's block: which of the transactions waiting for it are in it is the miner's choice
Block ==
  /\ tip < MaxTip /\ ~PushDue /\ tip' = tip + 1
  /\ \E K \in SUBSET {s \in L : hL[s] = NotYet} : hL' = [s \in L |-> IF s \in K THEN tip + 1 ELSE hL[s]]
  /\ hM' \in (IF hM = NotYet THEN {NotYet, tip + 1} ELSE {hM})
  /\ pubH' \in (IF Posted /\ pubH = NotYet THEN {NotYet, tip + 1} ELSE {pubH})
  /\ UNCHANGED <<grid, pushed, pushes, short, tookFree, tookPaid, pvars>>

---------------------------------------------------------------------------
(* THE PAGE *)
\* committee.js newestCheckedCensus: the page judges every version by ONE census, the highest it checked
PageH == IF Open THEN grid.c ELSE Old.c
PageP == IF Open THEN grid.p ELSE Old.p
Playable(g) == Listed(g.v, PageH, PageP)
\* games.js oneTilePerGame: the newest version with live rounds
Tile ==
  LET G == IF TileRule = "listed" /\ \E g \in Grids : Playable(g) THEN {g \in Grids : Playable(g)} ELSE Grids
  IN CHOOSE g \in G : \A o \in G : o.v < g.v \/ (o.v = g.v /\ o.c <= g.c)

\* federation-record.js verifyFederationRecord; federations.js pickFederation (B carries the lower load)
Guards(f)      == IF f = "A" THEN L ELSE M
Verified(f, C) == Cardinality(C \cap Guards(f)) >= FedNeed
\* federation-records.js roundBasis: the census of a newest-height round, whichever protocol that round has
Bases == IF FedRule = "paying" THEN {Census(Tile.c, Tile.p)}
         ELSE {Census(Old.c, Old.p)} \cup (IF Open THEN {Census(grid.c, 1), Census(grid.c, grid.p)} ELSE {})
NewMoney(C) == IF Verified("B", C) THEN "B" ELSE "A"

Deposit ==
  /\ wallet = "none" /\ \E C \in Bases : wallet' = NewMoney(C)
  /\ UNCHANGED <<tip, hL, hM, gvars, join, tapped, moved, ahead>>

\* index.html: ARENA_EXCHANGE_INTO moves the stake into the round's federation (A here), and only then stakeFor /
\* entryFor ask known-game.js gameIsKnownGood
Tap == /\ join = "idle" /\ wallet # "none" /\ join' = "tapped" /\ tapped' = Tile.v
       /\ UNCHANGED <<tip, hL, hM, gvars, wallet, moved, ahead>>
Known == Listed(tapped, PageH, PageP)
JoinStep ==
  /\ join = "tapped"
  /\ IF JoinRule = "check" /\ ~Known
     THEN join' = "refused" /\ UNCHANGED <<moved, wallet>>
     ELSE /\ moved' = (wallet # "A") /\ wallet' = "A"
          /\ join' = IF Known THEN "entered" ELSE "refused"
  /\ UNCHANGED <<tip, hL, hM, gvars, tapped, ahead>>
\* index.html ARENA_PREPARE_FUNDS: with no press, the stake is moved ahead into the federation of the soonest paid round it takes
Prepare ==
  /\ PrepareRule # "none" /\ wallet = "B" /\ join = "idle"
  /\ \E g \in Grids : /\ PrepareRule = "offered" => Playable(g)
                      /\ ahead' = IF Playable(g) THEN "playable" ELSE "refused"
  /\ wallet' = "A" /\ UNCHANGED <<tip, hL, hM, gvars, join, tapped, moved>>

Next == Prepare \/ Post \/ Push \/ Block \/ Deposit \/ Tap \/ JoinStep
Spec == Init /\ [][Next]_vars

---------------------------------------------------------------------------
TypeOK == tip \in 0..MaxTip /\ wallet \in {"none", "A", "B"} /\ join \in {"idle", "tapped", "entered", "refused"}
\* (P1) a posted paid line is listed in its own census
P1_ListedInOwnCensus == Posted => Listed(grid.v, grid.c, grid.p)
\* (P2) if any listed version has open paid rounds, the tile offers a playable one
P2_TilePlayable == (\E g \in Grids : Playable(g)) => Playable(Tile)
\* (P3) no money leaves the wallet for an entry the page then refuses
P3_NoMoneyBeforeRefusal == ~(join = "refused" /\ moved)
\* (P3b, #6052) and none leaves without a press for a round the page would refuse
P3b_NothingAheadForRefused == ahead # "refused"
\* (P4, #6048) the federation new money goes to is verified on the census of the round the tile offers
P4_NewMoneyVerified == \A C \in Bases : Verified(NewMoney(C), Census(Tile.c, Tile.p))
\* (P5, #6043) a line pushed after its posting confirmed is taken by the seats
P5_TakenWhenPushed == pushes >= 1 => tookFree /\ tookPaid
\* (P5b) and at the latest by the second push after the beacon is deep
P5b_TakenInTheEnd == Posted /\ ~Dead /\ pubH <= tip /\ ~PushDue /\ tip >= Beacon + BeaconDepth => tookFree /\ tookPaid
\* reachability: a new version's round is entered (expected violated, so the model is not empty)
Witness == ~(join = "entered" /\ tapped = 2)
===========================================================================
