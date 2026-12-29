// As many results as go in one transaction, on a real hub with its real fee.
// Needs a local Stellar network; see NETWORKS.local in the SDK.

import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { test } from "node:test";
import { Keypair } from "@stellar/stellar-sdk";
import { Client as Hub } from "@flyby/sdk/bindings/stellar/hub/index.js";
import { clientOptions, friendbot, NETWORKS, openRpc } from "@flyby/sdk";
import { MOST } from "../src/results.ts";
import { deployHub } from "../src/session.ts";
import { assetContract, hubCalls } from "../src/stellar.ts";

const net = NETWORKS.local;

test("a full transaction of new players lands within its limit, and what the hub has is found again", async (t) => {
  const [owner, signer] = [Keypair.random(), Keypair.random()];
  await friendbot(net, owner.publicKey());
  const contractId = await deployHub(net, owner);
  const hub = new Hub({ ...clientOptions(net, owner), contractId });
  const operator = (await (await hub.register_operator({ owner: owner.publicKey(), signers: [signer.rawPublicKey() as Buffer], threshold: 1 })).signAndSend()).result.unwrap();
  const token = await assetContract(net, owner);
  await (await hub.set_cap({ operator, token, cap: 10n ** 9n })).signAndSend();
  const players = Array.from({ length: MOST }, () => randomBytes(32));
  await (await hub.deposit({ from: owner.publicKey(), operator, token, player: players[0]!, amount: 10_000n })).signAndSend();
  const { results } = hubCalls({ stellar: openRpc(net), hub, operator, owner, payer: owner, signer, hasResults: true });
  const post = async (number: bigint, each: bigint) => {
    const all = players.map((player, i) => ({ player, result: i ? each : -each * BigInt(MOST - 1) }));
    const { fee, hash } = await results!.post({ number, block: number, state: randomBytes(32), tokens: [{ token, players: all }] });
    t.diagnostic(`${MOST} players for ${Number(fee) / 1e7} XLM, ${hash}`);
    return fee;
  };
  // It would be refused above 4 XLM.
  const first = await post(1n, 10n);
  assert(await post(2n, 20n) < first / 10n);

  // Every other one is not on the hub.
  const { ledger, number } = await results!.standing();
  assert.equal(number, 2n);
  const asked = players.flatMap((player) => [{ token, player }, { token, player: randomBytes(32) }]);
  const found = await results!.accounts(asked, ledger);
  assert.deepEqual(found.map((a) => a?.result), players.flatMap((_, i) => [i ? 20n : -1980n, undefined]));
  assert.equal(found[0]!.deposited, 10_000n);
  await assert.rejects(results!.accounts(asked.slice(0, 1), ledger + 1_000_000), /behind/);

  await (await hub.request_closing({ operator })).signAndSend();
  assert.notEqual((await results!.standing()).close_from, undefined);
  await results!.post({ number: 3n, block: 3n, tokens: [] });
  assert.equal((await results!.standing()).close_from, undefined);
});
