------------------------ MODULE OrderBatchCounted ------------------------
(***************************************************************************)
(* OrderBatch with its like seats counted, not named: two states that      *)
(* differ only in WHICH of the seats that lead no batch did what are one   *)
(* state.  The same reduction as SYMMETRY Sym, without trying 6! orders of *)
(* seven seats on every state.  Only for LateProps = 0 (a record then      *)
(* names no seat).  No rule is changed.                                    *)
(***************************************************************************)
EXTENDS OrderBatch
Of(s) == <<s = L0, s = L1, up[s], lock[s], can[s], bst[s], rep[s], fate[s]>>
Counted == LET D == {Of(s) : s \in Seats} IN <<now, dead, restarts, rec, [d \in D |-> Cardinality({s \in Seats : Of(s) = d})]>>
\* NoOrderCaught speaks of no later moment
UpToFinal == now <= Fin
ASSUME LateProps = 0
===========================================================================
