------------------------------ MODULE WayBack ------------------------------
(* One round, one player, two tabs over one storage: a stake lock kept from before a reload, the entry sent under it, and a further order beside it (kanban #7814).
   A step is what the page does between two waits. A reload takes a tab's memory and the browser locks it held; storage, wallet and posts stay. *)
EXTENDS Naturals, FiniteSets, TLC
CONSTANTS Tabs, MaxPress, MaxReload, MaxDrop,
  Orders,       \* TRUE: every press has its own order number, so its own lock record; FALSE: the round's one record
  PressIn,      \* "intent": the press is kept with the intent, before any sats move, so its room is known; "none": not kept
  LooksAll,     \* a reload looks at every record of the round; FALSE: at order number 0 only
  ReloadLocks,  \* a reload that finds no lock makes one
  SaysUnclear,  \* a lock being handed over when its page closed: the player is told that nobody can tell, and nothing is locked over it; FALSE: it counts as not made
  Naming,       \* "bytes": the entry's bytes are written into the lock's record before the post, and only they are sent; "id": its id alone; "no": nothing
  BrowserLock,  \* reading and writing that name is one step (navigator.locks)
  GoesOn,       \* a join that has ended goes on with the next kept lock of the round
  SameLock,     \* an entry is named only on the very lock it was made for: the record may hold a newer one, after a refusal. "entry": the entry's own lock is compared;
                \* "lock": only the lock the tab holds; "no": nothing
  Releases,     \* a named entry no seat holds is let go of (#1254)
  Slow,         \* the rule before: a lock on its way, read "not stored" a few times, is called refused, though the guardians may accept it later. FALSE: only their own refusal is one
  TakeUp,       \* what a page finds out of a lock being handed over when an earlier page closed. "same": asked without the browser lock, written in it on that very try, with its press;
                \* "noPress": the press is left out; "blind": written without looking at the record again
  OthersFirst,  \* no stake beside one of the round that is not settled (rule 4). "inside": asked under the browser lock the new one is made in; "before": asked only when the press begins; "no": not asked
  MaxLate,      \* how many kept stakes may outlast the time in which the page can still find out: they shut out no new press any more
  LooksAgain,   \* the guardians' yes is written on the record as it is then (rule 6); FALSE: the record as it was read before is written back
  OwnRefusal    \* a refusal by every seat ends the press of the entry they refused; FALSE: of whatever record the player has by then
VARIABLES rec, nav, wallet, fed, sent, net, held, tab, npress, nentry, nre, ndrop, open, told, lie, taken, late, beside
vars == <<rec, nav, wallet, fed, sent, net, held, tab, npress, nentry, nre, ndrop, open, told, lie, taken, late, beside>>

Slots == 1..MaxPress
None == [p |-> 0, n |-> 0, l |-> 0]                                       \* no entry; an entry is [the press it was made of, its number, its lock]
Empty == [st |-> "none", lock |-> 0, press |-> 0, entry |-> None, over |-> FALSE, in |-> FALSE]       \* in: the seats' yes is noted
Idle == [pc |-> "idle", slot |-> 1, press |-> 0, lock |-> 0, ent |-> None, back |-> FALSE, read |-> Empty]
Locks == DOMAIN wallet                                                     \* locks that hold sats: number -> [press, slot]
Mine(s) == {l \in Locks : wallet[l].slot = s}
Go(t, pc) == tab' = [tab EXCEPT ![t].pc = pc]
With(t, l) == tab' = [tab EXCEPT ![t].pc = "fed", ![t].lock = l, ![t].ent = rec[tab[t].slot].entry]   \* the join goes on with that lock: its own copy of it, and of the entry named on it
Found(t) == wallet[tab[t].lock].press # tab[t].press                       \* kept from before, not made by this very join
Tell(t, ls) == told' = told \cup ls /\ Go(t, "told")
Unsettled(s) == rec[s].st \in {"intent", "kept"} /\ (IF rec[s].lock = 0 THEN TRUE ELSE rec[s].lock \notin told /\ ~rec[s].in)
Blocks(s) == open /\ rec[s].st \in {"intent", "unclear", "kept"} /\ ~rec[s].in /\ ~rec[s].over /\ s \notin late   \* stakes.js: rows 2 to 5 before the close
Others(t) == \E s \in Slots \ {tab[t].slot} : Blocks(s)
SaidFirst(t) == \E s \in Slots \ {tab[t].slot} : rec[s].in                 \* stakes.js `second`: another order is in, and the player reads so before a further stake
Free == \A s \in Slots : nav[s] = 0                                         \* the browser lock is the round's: one for all its order numbers

Init == /\ rec = [s \in Slots |-> Empty] /\ nav = [s \in Slots |-> 0] /\ wallet = <<>> /\ fed = <<>> /\ sent = {} /\ net = {} /\ held = <<>>
        /\ tab = [t \in Tabs |-> Idle] /\ npress = 0 /\ nentry = 0 /\ nre = 0 /\ ndrop = 0 /\ open = TRUE /\ told = {} /\ lie = FALSE /\ taken = {} /\ late = {} /\ beside = FALSE

(* ---- the player and the world *)
Press(t) == /\ tab[t].pc \in {"idle", "told", "done"} /\ npress < MaxPress /\ open /\ npress' = npress + 1
            /\ tab' = [tab EXCEPT ![t] = [Idle EXCEPT !.pc = "look", !.press = npress + 1, !.slot = IF Orders THEN npress + 1 ELSE 1]]
            /\ UNCHANGED <<rec, nav, wallet, fed, sent, net, held, nentry, nre, ndrop, open, told, lie, taken, late, beside>>
Reload(t) == /\ tab[t].pc # "idle" /\ nre < MaxReload /\ nre' = nre + 1
             /\ tab' = [tab EXCEPT ![t] = [Idle EXCEPT !.back = TRUE]] /\ nav' = [s \in Slots |-> IF nav[s] = t THEN 0 ELSE nav[s]]
             /\ UNCHANGED <<rec, wallet, fed, sent, net, held, npress, nentry, ndrop, open, told, lie, taken, late, beside>>
Open(t) == /\ tab[t].pc = "idle" /\ npress > 0 /\ (tab[t].back \/ nre < MaxReload) /\ Go(t, "find")   \* the round's address, with no press; also in a tab that was never there
           /\ nre' = (IF tab[t].back THEN nre ELSE nre + 1) /\ UNCHANGED <<rec, nav, wallet, fed, sent, net, held, npress, nentry, ndrop, open, told, lie, taken, late, beside>>
Close == open /\ open' = FALSE /\ UNCHANGED <<rec, nav, wallet, fed, sent, net, held, tab, npress, nentry, nre, ndrop, told, lie, taken, late, beside>>
Decide == \E l \in Locks, d \in {"yes", "no"} : fed[l] = "open" /\ (d = "no" => held[l] = None) /\ fed' = [fed EXCEPT ![l] = d]
          /\ UNCHANGED <<rec, nav, wallet, sent, net, held, tab, npress, nentry, nre, ndrop, open, told, lie, taken, late, beside>>
Arrive == \E x \in net : /\ net' = net \ {x} /\ held' = [held EXCEPT ![x.l] = IF open /\ @ = None /\ fed[x.l] # "no" THEN x.e ELSE @]   \* one lock is one entry, at the seats too
          /\ UNCHANGED <<rec, nav, wallet, fed, sent, tab, npress, nentry, nre, ndrop, open, told, lie, taken, late, beside>>
Drop == \E x \in net : ndrop < MaxDrop /\ ndrop' = ndrop + 1 /\ net' = net \ {x} /\ UNCHANGED <<rec, nav, wallet, fed, sent, held, tab, npress, nentry, nre, open, told, lie, taken, late, beside>>
Late == \E s \in Slots : /\ Orders /\ Cardinality(late) < MaxLate /\ s \notin late /\ Blocks(s) /\ late' = late \cup {s}
                         /\ UNCHANGED <<rec, nav, wallet, fed, sent, net, held, tab, npress, nentry, nre, ndrop, open, told, lie, taken, beside>>

(* ---- the join *)
Look(t) == LET s == tab[t].slot IN
  /\ tab[t].pc = "look"                 \* a press: what is kept under its own key
  /\ CASE OthersFirst = "before" /\ Others(t) -> Tell(t, {}) /\ UNCHANGED <<rec, taken>>
       [] rec[s].st \in {"none", "refused"} -> Go(t, "intent") /\ UNCHANGED <<rec, told, taken>>
       [] rec[s].st = "unclear" -> Tell(t, Mine(s)) /\ UNCHANGED rec
       [] rec[s].st = "intent" -> Go(t, "ask") /\ UNCHANGED <<rec, told, taken>>
       [] rec[s].st = "kept" -> /\ rec' = IF rec[s].entry = None THEN [rec EXCEPT ![s].press = IF PressIn = "none" THEN 0 ELSE tab[t].press] ELSE rec
                                /\ With(t, rec[s].lock) /\ UNCHANGED told   \* the newest press goes in with the lock that is out
  /\ UNCHANGED <<nav, wallet, fed, sent, net, held, npress, nentry, nre, ndrop, open, lie, taken, late, beside>>
Find(t) ==
  /\ tab[t].pc = "find"                                         \* no press: the round's kept records
  /\ LET at == {s \in (IF LooksAll THEN Slots ELSE {1}) : Unsettled(s)} IN
     IF at # {} THEN \E s \in at : /\ tab' = [tab EXCEPT ![t].slot = s, ![t].lock = rec[s].lock, ![t].ent = rec[s].entry, ![t].pc = IF rec[s].st = "intent" THEN "ask" ELSE "fed"] /\ UNCHANGED <<told, lie, taken>>
     ELSE IF ReloadLocks THEN Go(t, "intent") /\ UNCHANGED <<told, lie, taken>>
     ELSE IF \E s \in Slots : rec[s].st = "unclear" THEN Tell(t, UNION {Mine(s) : s \in {x \in Slots : rec[x].st = "unclear"}}) /\ UNCHANGED lie
     ELSE /\ Go(t, "told") /\ told' = told                               \* "nothing was locked" may be said only when no lock of the round is open
          /\ lie' = (lie \/ \E l \in Locks : fed[l] # "no" /\ held[l] = None /\ l \notin told)
  /\ UNCHANGED <<rec, nav, wallet, fed, sent, net, held, npress, nentry, nre, ndrop, open, taken, late, beside>>
Intent(t) == LET s == tab[t].slot IN
  /\ tab[t].pc = "intent"             \* keptLockStake: one browser lock a round, never waited for; its records read again inside it
  /\ \/ OthersFirst = "inside" /\ SaidFirst(t) /\ Tell(t, {}) /\ UNCHANGED <<rec, nav>>     \* one more refusal, and any press may get it: whether the player has read is not kept here
     \/ IF ~Free \/ rec[s].st \in {"intent", "unclear", "kept"} \/ ~open \/ (OthersFirst = "inside" /\ Others(t)) THEN Tell(t, {}) /\ UNCHANGED <<rec, nav>>
        ELSE /\ nav' = [nav EXCEPT ![s] = t] /\ rec' = [rec EXCEPT ![s] = [Empty EXCEPT !.st = "intent", !.press = IF PressIn = "intent" THEN tab[t].press ELSE 0]]
             /\ Go(t, "submit") /\ UNCHANGED told
  /\ UNCHANGED <<wallet, fed, sent, net, held, npress, nentry, nre, ndrop, open, lie, taken, late, beside>>
Submit(t) == LET l == Cardinality(Locks) + 1 IN
  /\ tab[t].pc = "submit"  \* the wallet hands the transaction on and logs it
  /\ wallet' = wallet @@ (l :> [press |-> tab[t].press, slot |-> tab[t].slot]) /\ fed' = fed @@ (l :> "open") /\ held' = held @@ (l :> None) /\ Go(t, "save")
  /\ beside' = (beside \/ \E m \in Locks : wallet[m].slot # tab[t].slot /\ wallet[m].slot \notin late /\ ~rec[wallet[m].slot].over /\ fed[m] # "no" /\ held[m] = None)
  /\ UNCHANGED <<rec, nav, sent, net, npress, nentry, nre, ndrop, open, told, lie, taken, late>>
Newest(s) == CHOOSE l \in Mine(s) : \A m \in Mine(s) : m <= l
Save(t) == LET s == tab[t].slot IN
  /\ tab[t].pc = "save" /\ nav' = [nav EXCEPT ![s] = 0]
  /\ rec' = [rec EXCEPT ![s] = [@ EXCEPT !.st = "kept", !.lock = Newest(s), !.press = IF PressIn = "none" THEN 0 ELSE tab[t].press]] /\ With(t, Newest(s))
  /\ UNCHANGED <<wallet, fed, sent, net, held, npress, nentry, nre, ndrop, open, told, lie, taken, late, beside>>
Ask(t) == LET s == tab[t].slot IN
  /\ tab[t].pc = "ask"                    \* an intent: another tab is at it (it holds the browser lock), or its page closed while the lock was handed over
  /\ IF nav[s] # 0 THEN Tell(t, {}) /\ UNCHANGED rec
     ELSE IF rec[s].st # "intent" THEN (IF rec[s].st = "kept" THEN With(t, rec[s].lock) ELSE Go(t, "find")) /\ UNCHANGED <<rec, told, taken>>
     ELSE IF SaysUnclear THEN tab' = [tab EXCEPT ![t].pc = "asked", ![t].read = rec[s]] /\ UNCHANGED <<rec, told>>   \* its wallet and the guardians are asked
     ELSE rec' = [rec EXCEPT ![s] = Empty] /\ Go(t, IF tab[t].press = 0 /\ ~ReloadLocks THEN "find" ELSE "intent") /\ UNCHANGED told
  /\ UNCHANGED <<nav, wallet, fed, sent, net, held, npress, nentry, nre, ndrop, open, lie, taken, late, beside>>
Settle(t) == LET s == tab[t].slot IN LET was == tab[t].read IN LET l == IF Mine(s) = {} THEN 0 ELSE Newest(s) IN
  /\ tab[t].pc = "asked" /\ (BrowserLock => Free)                        \* takeUpStake: the answer is written in its turn, on the try that was asked for
  /\ IF TakeUp # "blind" /\ (rec[s].st # "intent" \/ rec[s].press # was.press) THEN (IF rec[s].st = "kept" THEN With(t, rec[s].lock) /\ UNCHANGED told ELSE Tell(t, {})) /\ UNCHANGED <<rec, taken>>
     ELSE \/ /\ l # 0 /\ wallet[l].press = was.press /\ fed[l] = "yes" /\ taken' = taken \cup {l} /\ UNCHANGED told      \* held: the join goes on with it
             /\ rec' = [rec EXCEPT ![s] = [Empty EXCEPT !.st = "kept", !.lock = l, !.press = IF TakeUp = "noPress" THEN 0 ELSE IF tab[t].press # 0 THEN tab[t].press ELSE was.press]]
             /\ tab' = [tab EXCEPT ![t].pc = "fed", ![t].lock = l, ![t].ent = None]
          \/ /\ l # 0 /\ wallet[l].press = was.press /\ fed[l] = "no" /\ rec' = [rec EXCEPT ![s].st = "refused"] /\ UNCHANGED taken
             /\ IF tab[t].press # 0 THEN Go(t, "look") /\ UNCHANGED told ELSE Tell(t, {l})
          \/ l # 0 /\ fed[l] = "open" /\ Tell(t, Mine(s)) /\ UNCHANGED <<rec, taken>>                                  \* still being checked: asked again another time
          \/ rec' = [rec EXCEPT ![s].st = "unclear"] /\ Tell(t, Mine(s)) /\ UNCHANGED taken                          \* nobody can tell: its key never pays for the round again
  /\ UNCHANGED <<nav, wallet, fed, sent, net, held, npress, nentry, nre, ndrop, open, lie, late, beside>>
Fed(t) == LET s == tab[t].slot IN LET l == IF Found(t) /\ rec[s].st = "kept" THEN rec[s].lock ELSE tab[t].lock IN
  /\ tab[t].pc = "fed"                    \* refused by the guardians: no stake. A run waits for their yes, the other ways do not: both orders are here
  /\ \/ /\ fed[l] # "no" /\ tab' = [tab EXCEPT ![t].pc = "build", ![t].lock = l] /\ UNCHANGED <<rec, told, taken>>   \* the lock is read again: what was named on it was read before
     \/ Found(t) /\ fed[l] = "open" /\ Tell(t, {l}) /\ UNCHANGED <<rec, taken>>                      \* reconcileKeptLock: no answer in its time, still being checked
     \/ /\ fed[l] = "no" \/ (Slow /\ Found(t) /\ fed[l] = "open" /\ rec[s].st = "kept" /\ rec[s].lock = l)
        /\ rec' = (IF rec[s].lock = l THEN [rec EXCEPT ![s].st = "refused"] ELSE rec) /\ UNCHANGED taken
        /\ IF Found(t) /\ tab[t].press # 0 THEN Go(t, "look") /\ UNCHANGED told ELSE Tell(t, {l})      \* the press goes on to a lock of its own
  /\ UNCHANGED <<nav, wallet, fed, sent, net, held, npress, nentry, nre, ndrop, open, lie, late, beside>>
Gone(t) == LET s == tab[t].slot IN                                          \* the record holds another lock now, or was called refused
  rec[s].st = "refused" \/ (SameLock # "no" /\ rec[s].lock # tab[t].lock) \/ (SameLock = "entry" /\ tab[t].ent # None /\ tab[t].ent.l # rec[s].lock)
Build(t) == LET s == tab[t].slot IN LET p == IF tab[t].press # 0 THEN tab[t].press ELSE rec[s].press IN
  /\ tab[t].pc = "build"
  /\ IF ~open \/ Gone(t) THEN Tell(t, {tab[t].lock}) /\ UNCHANGED nentry
     ELSE IF rec[s].entry # None THEN /\ UNCHANGED nentry
        /\ IF (Naming = "bytes" /\ ~Releases) \/ tab[t].ent = rec[s].entry THEN tab' = [tab EXCEPT ![t].ent = rec[s].entry, ![t].pc = "post"] /\ UNCHANGED told
           ELSE IF Releases THEN Go(t, "seats") /\ UNCHANGED told ELSE Tell(t, {tab[t].lock})
     ELSE IF Naming = "bytes" /\ tab[t].ent # None /\ ~Releases THEN Go(t, "bind") /\ UNCHANGED <<nentry, told, taken>>   \* the entry read with the record goes out as it was
     ELSE IF p = 0 /\ PressIn # "none" THEN Tell(t, {tab[t].lock}) /\ UNCHANGED nentry        \* a lock of an older version: its choice is not known
     ELSE nentry' = nentry + 1 /\ tab' = [tab EXCEPT ![t].ent = [p |-> p, n |-> nentry + 1, l |-> tab[t].lock], ![t].pc = "bind"] /\ UNCHANGED told
  /\ UNCHANGED <<rec, nav, wallet, fed, sent, net, held, npress, nre, ndrop, open, lie, taken, late, beside>>
Seats(t) == LET s == tab[t].slot IN
  /\ tab[t].pc = "seats"                                                  \* releaseUntakenEntry: every seat answered
  /\ IF held[tab[t].lock] = None THEN rec' = [rec EXCEPT ![s].entry = None] /\ tab' = [tab EXCEPT ![t].pc = "build", ![t].ent = None] /\ UNCHANGED told ELSE Tell(t, {tab[t].lock}) /\ UNCHANGED rec
  /\ UNCHANGED <<nav, wallet, fed, sent, net, held, npress, nentry, nre, ndrop, open, lie, taken, late, beside>>
Bind(t) == LET s == tab[t].slot IN
  /\ tab[t].pc = "bind" /\ (BrowserLock => Free)                         \* it waits its turn
  /\ IF Naming # "no" /\ (rec[s].entry # None \/ Gone(t)) THEN Go(t, "build") /\ UNCHANGED rec
     ELSE IF Naming # "no" /\ BrowserLock THEN rec' = [rec EXCEPT ![s].entry = tab[t].ent] /\ Go(t, "post")
     ELSE Go(t, IF Naming = "no" THEN "post" ELSE "write") /\ UNCHANGED rec
  /\ UNCHANGED <<nav, wallet, fed, sent, net, held, npress, nentry, nre, ndrop, open, told, lie, taken, late, beside>>
Write(t) ==
  /\ tab[t].pc = "write" /\ Go(t, "post") /\ rec' = [rec EXCEPT ![tab[t].slot].entry = tab[t].ent]
  /\ UNCHANGED <<nav, wallet, fed, sent, net, held, npress, nentry, nre, ndrop, open, told, lie, taken, late, beside>>
Post(t) == LET x == [l |-> tab[t].ent.l, e |-> tab[t].ent] IN
  /\ tab[t].pc = "post"
  /\ IF open THEN sent' = sent \cup {x} /\ net' = net \cup {x} /\ Go(t, "wait") /\ UNCHANGED told ELSE Tell(t, {x.l}) /\ UNCHANGED <<sent, net>>
  /\ UNCHANGED <<rec, nav, wallet, fed, held, npress, nentry, nre, ndrop, open, lie, taken, late, beside>>
Answer(t) == LET x == [l |-> tab[t].ent.l, e |-> tab[t].ent] IN LET s == tab[t].slot IN
  /\ tab[t].pc = "wait" /\ x \notin net
  /\ IF held[x.l] = x.e THEN Go(t, "done") /\ UNCHANGED told ELSE IF held[x.l] # None \/ fed[x.l] = "no" \/ ~open THEN Tell(t, {x.l}) ELSE Go(t, "post") /\ UNCHANGED told
  /\ rec' = IF held[x.l] = x.e /\ rec[s].st = "kept" /\ rec[s].lock = x.l THEN [rec EXCEPT ![s].in = TRUE]   \* noted on that very lock
            ELSE IF held[x.l] = None /\ fed[x.l] = "no" /\ rec[s].st = "kept" /\ (OwnRefusal => rec[s].entry = x.e) THEN [rec EXCEPT ![s].over = TRUE] ELSE rec   \* every seat refuses it
  /\ UNCHANGED <<nav, wallet, fed, sent, net, held, npress, nentry, nre, ndrop, open, lie, taken, late, beside>>
Yes(t) == LET s == tab[t].slot IN                                         \* the guardians' yes comes while the join goes on. With LooksAgain it changes nothing but the record's state, which is `fed` here
  /\ ~LooksAgain /\ tab[t].lock # 0 /\ fed[tab[t].lock] = "yes"
  /\ IF tab[t].read.lock = 0 THEN rec[s].st = "kept" /\ rec[s].lock = tab[t].lock /\ tab' = [tab EXCEPT ![t].read = rec[s]] /\ UNCHANGED rec
     ELSE rec' = [rec EXCEPT ![s] = tab[t].read] /\ tab' = [tab EXCEPT ![t].read = Empty]
  /\ UNCHANGED <<nav, wallet, fed, sent, net, held, npress, nentry, nre, ndrop, open, told, lie, taken, late, beside>>

More(t) ==
  /\ GoesOn /\ tab[t].pc \in {"told", "done"} /\ \E s \in Slots : Unsettled(s) /\ Free /\ \A u \in Tabs : tab[u].slot = s => tab[u].pc \in {"idle", "told", "done"}
  /\ tab' = [tab EXCEPT ![t] = [Idle EXCEPT !.pc = "find", !.back = TRUE]]
  /\ UNCHANGED <<rec, nav, wallet, fed, sent, net, held, npress, nentry, nre, ndrop, open, told, lie, taken, late, beside>>
Page(t) == More(t) \/ Look(t) \/ Find(t) \/ Intent(t) \/ Submit(t) \/ Save(t) \/ Ask(t) \/ Settle(t) \/ Fed(t) \/ Build(t) \/ Seats(t) \/ Bind(t) \/ Write(t) \/ Post(t) \/ Answer(t) \/ Yes(t)
Next == Close \/ Late \/ Decide \/ Arrive \/ Drop \/ \E t \in Tabs : Press(t) \/ Reload(t) \/ Open(t) \/ Page(t)
Spec == Init /\ [][Next]_vars /\ WF_vars(Arrive) /\ WF_vars(Decide) /\ \A t \in Tabs : WF_vars(Page(t)) /\ WF_vars(tab[t].back /\ Open(t))

(* ---- what must hold *)
OneEntryALock == \A x, y \in sent : x.l = y.l => x.e = y.e
OneLockAPress == \A l \in Locks : wallet[l].press # 0 /\ \A m \in Locks : wallet[l].press = wallet[m].press => l = m
OneStakeAKey == \A l, m \in Locks : l < m /\ wallet[l].slot = wallet[m].slot => fed[l] = "no"
OnlyWhatWasPressed == \A x \in sent : x.e.p # 0
NoLie == ~lie
NotBeside == ~beside
KeptAsSent == \A x \in sent : \A s \in Slots : rec[s].st = "kept" /\ rec[s].lock = x.l => rec[s].entry = x.e
KnowsItsPress == \A s \in Slots : rec[s].st = "kept" => rec[s].press # 0
OverIsItsOwn == \A s \in Slots : rec[s].over => fed[rec[s].lock] = "no"
OnItsOwnLock == \A s \in Slots : rec[s].entry = None \/ rec[s].entry.l = rec[s].lock
EnteredOrTold == \A l \in 1..MaxPress : (l \in Locks) ~> (l \in Locks /\ (held[l] # None \/ l \in told \/ fed[l] = "no"))
(* reached: each must fail *)
NeverTakenUp == ~(\E l \in taken : held[l] # None)
NeverResentByAnother == ~(\E x \in sent : \E t, u \in Tabs : t # u /\ tab[t].pc = "wait" /\ tab[u].pc = "wait" /\ tab[t].ent = x.e /\ tab[u].ent = x.e)
NeverInAfterReload == ~(\E l \in Locks : held[l] # None /\ nre > 0 /\ npress = 1 /\ \A t \in Tabs : tab[t].press = 0 /\ tab[t].pc = "done")
NeverShutOut == ~(\E t \in Tabs : tab[t].pc = "intent" /\ Free /\ Others(t))
NeverSaidFirst == ~(\E t \in Tabs : tab[t].pc = "intent" /\ Free /\ open /\ ~Others(t) /\ SaidFirst(t))
NeverAfterLate == ~(\E l, m \in Locks : l # m /\ wallet[l].slot \in late /\ held[l] = None /\ fed[l] = "yes" /\ held[m] # None)
NeverSecondOrderIn == ~(\E l \in Locks : wallet[l].slot = 2 /\ held[l] # None /\ \A t \in Tabs : tab[t].press = 0)
=============================================================================
