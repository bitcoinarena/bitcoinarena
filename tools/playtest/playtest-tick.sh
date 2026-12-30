#!/bin/bash
# SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
# Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
# kanban #5112: one tick of the daily play test on a test machine (a scheduler calls it every 10 min): daily.mjs decides whether a run is due and
# runs it. What is specific to the machine comes from its environment file (README.md): PLAYTEST_ENV, default ~/.config/arena-playtest/env.
KIT=$(cd "$(dirname "$0")" && pwd) || exit 2
ENVF=${PLAYTEST_ENV:-$HOME/.config/arena-playtest/env}
[ -f "$ENVF" ] && set -a && . "$ENVF" && set +a
export PLAYTEST_DIR=${PLAYTEST_DIR:-$HOME/arena-playtest}
export PATH=${PLAYTEST_PATH:+$PLAYTEST_PATH:}/usr/bin:/bin:/usr/sbin:/sbin
mkdir -p "$PLAYTEST_DIR" && cd "$PLAYTEST_DIR" || exit 2
exec >> "$PLAYTEST_DIR/tick.log" 2>&1
AWAKE=$(command -v caffeinate) && AWAKE="$AWAKE -i"   # the machine stays awake while a run goes on
$AWAKE node "$KIT/daily.mjs" --tick
