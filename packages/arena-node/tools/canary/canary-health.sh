#!/bin/bash
# SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
# Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
# kanban #2905: the canary's one health line (for the hourly check): ssh user@test-laptop '~/arena-canary/canary-health.sh'
export PATH=$HOME/.nvm/versions/node/v24.22.3/bin:/usr/bin:/bin
exec node "${CANARY_DIR:-$HOME/arena-canary}/canary-health.mjs" "$@"
