----------------------------- MODULE V15Roll -----------------------------
(***************************************************************************)
(* The live roll of Next Block v15 over 14 seats: two at a time get it,    *)
(* each advert is mined in a block of its own time, the day grid of the    *)
(* next day goes out by itself, the upgrade grids when the operator says.  *)
(* One step of `tip` is one block.  L: the seven seats with a large bond,  *)
(* M: the seven with a small one; seats of a group are alike, so the state *)
(* counts them.  Code references: README.md, "V15Roll".                    *)
(***************************************************************************)
EXTENDS Integers, Sequences, FiniteSets, TLC

CONSTANTS
  NL, NM, BondL, BondM,     \* 7, 7 and the bonds per seat
  ListMin, ListPct,         \* 7 nodes, 34 %
  DrawMost, Need,           \* 9 drawn at most, 5 needed
  Depth, OpenLag,           \* census = tip - Depth; a grid's first round opens OpenLag blocks after its posting
  DayAt, MaxTip,            \* the block of 00:00Z
  PostAt,                   \* the operator lets the upgrade grids go once this many seats name v15 (0: at once)
  MinL,                     \* ... and at least this many of L among them
  LFirst,                   \* TRUE: the roll takes L seats while there are any
  Failures,                 \* seats that may be down beside the pair being rolled
  Guard                     \* TRUE: the seats' gridListed (live-42m); FALSE: an old seat posts

VARIABLES tip, instL, instM,   \* installed
          named,               \* what the chain names at tip - Depth .. tip: <<of L, of M>> each
          day23, up22, up23    \* grids: [at, c, v, l, m], l and m: the seats their census names v15 for
vars == <<tip, instL, instM, named, day23, up22, up23>>

None == [at |-> 0, c |-> 0, v |-> 0, l |-> 0, m |-> 0]
Old22 == [at |-> 0, c |-> 1, v |-> 14, l |-> 0, m |-> 0]        \* the rounds of 12-22 that stand: v14, a census in which all 14 name it
Total == NL * BondL + NM * BondM
\* game-listing.js censusListing; an advert update ADDS a version (testnet4-advert-update.mjs appsWith), so v14 stays named by all
Listed(v, l, m) == IF v = 14 THEN TRUE
  ELSE l + m >= ListMin /\ (l * BondL + m * BondM) * 100 >= Total * ListPct
Pool(g) == IF g.v = 14 THEN NL + NM ELSE g.l + g.m
Now    == named[Depth + 1]
Deep   == named[1]                     \* the census of a grid posted now

Init == /\ tip = Depth + 1 /\ instL = 0 /\ instM = 0
        /\ named = [i \in 1..(Depth + 1) |-> <<0, 0>>]
        /\ day23 = None /\ up22 = None /\ up23 = None

Rolled == instL + instM
\* the roll: two seats a block; those that were installed before this block may have their adverts mined in it
Block ==
  /\ tip < MaxTip /\ (tip >= DayAt => day23.v # 0)
  /\ tip' = tip + 1
  /\ \E a \in 0..2 : LET b == IF Rolled < NL + NM THEN 2 - a ELSE 0
                         x == IF Rolled < NL + NM THEN a ELSE 0
                     IN /\ instL + x <= NL /\ instM + b <= NM
                        /\ (LFirst /\ Rolled < NL + NM) => x = (IF NL - instL >= 2 THEN 2 ELSE NL - instL)
                        /\ instL' = instL + x /\ instM' = instM + b
  \* none, one or all of the waiting adverts of a group are in this block
  /\ \E p \in {Now[1], instL} \cup ((Now[1] + 1)..instL \cap {Now[1] + 1}), q \in {Now[2], instM} \cup ((Now[2] + 1)..instM \cap {Now[2] + 1}) :
        named' = [i \in 1..(Depth + 1) |-> IF i <= Depth THEN named[i + 1] ELSE <<p, q>>]
  /\ UNCHANGED <<day23, up22, up23>>

\* duty-guard.js pickTemplateVersion: the newest version LISTED at tip - Depth
Newest == IF Listed(15, Deep[1], Deep[2]) THEN 15 ELSE 14
Grid(v) == [at |-> tip, c |-> tip - Depth, v |-> v, l |-> Deep[1], m |-> Deep[2]]
\* duty-day.js: the day's own grid, by itself; it goes out whatever it is
Day == /\ tip >= DayAt /\ day23.v = 0 /\ day23' = Grid(Newest)
       /\ UNCHANGED <<tip, instL, instM, named, up22, up23>>
\* duty-day.js publish with upgradeIds: v15 or nothing; duty-poster.js gridListed refuses an unlisted one.  An old seat
\* that asks the census of another protocol is Guard = FALSE: it posts what is named at all
MayPost == /\ Deep[1] + Deep[2] >= PostAt /\ Deep[1] >= MinL
           /\ IF Guard THEN Newest = 15 ELSE Deep[1] + Deep[2] > 0
Up22 == /\ up22.v = 0 /\ MayPost /\ up22' = Grid(15) /\ UNCHANGED <<tip, instL, instM, named, day23, up23>>
Up23 == /\ up23.v = 0 /\ day23.v = 14 /\ MayPost /\ up23' = Grid(15) /\ UNCHANGED <<tip, instL, instM, named, day23, up22>>

Next == Block \/ Day \/ Up22 \/ Up23
Spec == Init /\ [][Next]_vars

---------------------------------------------------------------------------
(* THE PAGE.  A page has checked the census of some of the open rounds; it judges every version by the highest one    *)
(* (committee.js newestCheckedCensus), offers a version only if that lists it or if it has checked none               *)
(* (handoff.js versionTakesStake), the newest first; the join checks the round's own census, then asks again.         *)
Up(g)     == g.v # 0 /\ tip >= g.at + OpenLag
Open22    == {Old22} \cup {g \in {up22} : Up(g)}
Open23    == {g \in {day23, up23} : Up(g)}
Days      == {Open22} \cup (IF Open23 = {} THEN {} ELSE {Open23})
NoCensus  == [None EXCEPT !.c = 0]                                 \* no census checked yet
Seen      == Open22 \cup Open23 \cup {NoCensus}                    \* the open round whose census is the page's highest
Lists(v, h) == h.c = 0 \/ Listed(v, h.l, h.m)
Offers(G, h) == {g \in G : Lists(g.v, h)}
Tile(G, h)   == CHOOSE g \in Offers(G, h) : \A o \in Offers(G, h) : o.v < g.v \/ (o.v = g.v /\ o.c <= g.c)
After(h, g)  == IF g.c > h.c THEN g ELSE h
SignsWorst(g) == LET n == Pool(g)
                     d == IF n > DrawMost THEN DrawMost ELSE n
                     pair == IF Rolled < NL + NM /\ g.v = 14 THEN 2 ELSE 0      \* the pair being rolled names v15 only later
                 IN d - pair - Failures

TypeOK == tip \in 1..MaxTip /\ instL \in 0..NL /\ instM \in 0..NM
\* a posted v15 grid is listed in its own census
ListedOwn    == \A g \in {day23, up22, up23} : g.v = 15 => Listed(15, g.l, g.m)
\* no paid line is offered that the page then refuses
NoRefusal    == \A G \in Days, h \in Seen : Offers(G, h) # {} => LET t == Tile(G, h)  a == After(h, t) IN Listed(t.v, a.l, a.m)
\* there is a playable paid version at every moment, for a page that has checked the census of one open round of that day
\* (index.html:13227 does so for the soonest paid row of every lobby answer, offered or not)
Settled(G)     == {h \in Seen : \E g \in G : h.c >= g.c}
AlwaysPlayable == \A G \in Days : \A h \in Settled(G) : Offers(G, h) # {}
\* the same for a page that has only an older census, e.g. one left open over the change of the day
NoGapAtAll     == \A G \in Days, h \in Seen : Offers(G, h) # {}
\* once a page has checked the v15 grid's census, v15 is what the tile offers
Replaces     == \A G \in Days, h \in Seen : \A g \in G : g.v = 15 /\ h.c >= g.c => Tile(G, h).v = 15
\* every open round reaches its signatures with the rolling pair away and Failures more seats down
Signs        == \A G \in Days : \A g \in G : SignsWorst(g) >= Need
\* a v15 round, whose committee comes from the seats its census names, with Failures of just those seats down
SignsV15     == \A g \in {day23, up22, up23} : g.v = 15 => (IF Pool(g) > DrawMost THEN DrawMost ELSE Pool(g)) - Failures >= Need
\* reachability, expected violated
NeverV15Open == ~(up22.v = 15 /\ Up(up22) /\ up23.v = 15 /\ Up(up23))
NeverDayV15  == day23.v # 15
===========================================================================
