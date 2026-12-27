#!/bin/sh
# the V15Roll scenarios; same variables as run.sh
cd "$(dirname "$0")" || exit 1
[ $# -gt 0 ] || set -- $(ls R*.cfg | sed "s/\.cfg$//")
MODULE=V15Roll.tla sh run.sh "$@"
