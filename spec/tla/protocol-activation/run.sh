#!/bin/sh
# usage: TLA_JAR=<tla2tools.jar> JAVA=<java> OUT=<new dir> sh run.sh [scenario ...]
# Every run gets its own -metadir and a cap of 600 s; exit 124 is the cap, not a pass.
cd "$(dirname "$0")" || exit 1
TO=$(command -v gtimeout || command -v timeout)
M=${MODULE:-$(ls *.tla | grep -v _TTrace_ | head -1)}
[ $# -gt 0 ] || set -- $(ls *.cfg | grep -v "^R[0-9]" | sed 's/\.cfg$//')
mkdir -p "$OUT"
for s in "$@"; do
  t0=$(date +%s)
  nice -n 19 "$TO" 600 "${JAVA:-java}" -Xmx3g -XX:+UseParallelGC -XX:ParallelGCThreads=2 -cp "$TLA_JAR" tlc2.TLC -workers 2 -noGenerateSpecTE \
    -metadir "$OUT/states-$s-$(date +%s)" -config "$s.cfg" "$M" > "$OUT/$s.log" 2>&1
  rc=$?
  r=$(grep -E "is violated|No error has been found|Parsing or semantic|^Error" "$OUT/$s.log" | head -1)
  n=$(grep -E "distinct states found" "$OUT/$s.log" | tail -1)
  echo "$s | rc $rc | $(( $(date +%s) - t0 )) s | $r | $n"
done
