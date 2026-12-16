// SPDX-License-Identifier: LicenseRef-Bitcoin-Arena-1.0
// Copyright (c) 2026 The Bitcoin Arena authors. See LICENSE.
// POSTING A REAL BOND ON A REAL REGTEST: the harnesses' name for src/bond-wallet-rpc.js (kanban #4984: the owner page's add-bond imports the
// module from src, so no module of src imports from tools/), with Next Block as the game a bond names when a harness names none.
import { regtest as rpc } from '../src/bond-wallet-rpc.js';
import { NEXTBLOCK_GAME_ID } from '../../nextblock/plugin/nextblock.js';

export { regtestOwnerSecret } from '../src/bond-wallet-rpc.js';
export const regtest = (cli, opts = {}) => rpc(cli, { defaultGames: [NEXTBLOCK_GAME_ID], ...opts });
