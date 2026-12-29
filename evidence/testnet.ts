// What the scripts here share that run an operator of their own on Stellar testnet.

import { execFileSync } from "node:child_process";
import { delimiter, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import {
  Address,
  Keypair,
  Operation,
  rpc,
  scValToNative,
  SorobanDataBuilder,
  type Transaction,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";
import { clientOptions, deploy, engineAddress, gas, NETWORKS, type openFlyby, type openHub, openRpc, toEngine, TOKEN, type Wallet } from "@flyby/sdk";
import { Counter as EngineCounter } from "@flyby/sdk/bindings/flyby_counter.ts";
import { Client as StellarCounter } from "@flyby/sdk/bindings/stellar/counter/index.js";
import { Error as HUB_ERRORS } from "@flyby/sdk/bindings/stellar/hub/index.js";
import { engineCode } from "../gateway/src/artifacts.ts";
import { uploadCode } from "../gateway/src/stellar.ts";

export const net = NETWORKS.testnet;
export const server = openRpc(net);
/** What the hub says of a signature that is not by the key it names. */
export const BAD_SIGNATURE = "Crypto InvalidInput";
export const link = (hash: string) => `  https://testnet.steexp.com/tx/${hash}`;
export const say = (text = "") => console.log(text);
export const check = (is: boolean, what: string) => {
  if (!is) throw new Error(`Not so: ${what}`);
};

/** Which engine a gateway, member or witness that a script starts here runs. */
export const engine = () => {
  const folder = process.env.FLYBY_ENGINE ? resolve(process.env.FLYBY_ENGINE) : join(import.meta.dirname, "../.tools/bin");
  return `Engine: ${execFileSync("thruput", ["--version"], { encoding: "utf8", env: { ...process.env, PATH: [folder, process.env.PATH].join(delimiter) } }).trim()}`;
};

/** Asks again when Stellar or the session does not answer, as these run for long. */
export async function until<T>(what: string, read: () => Promise<T>, seconds = 120, every = 1000) {
  let why: unknown;
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await sleep(every)) {
    try {
      const value = await read();
      if (value) return value;
    } catch (e) {
      why = e;
    }
  }
  throw new Error(`Timed out waiting for ${what}`, { cause: why });
}

/** A process and all that it started. */
export const family = (pid: number): number[] => {
  let children: number[] = [];
  try {
    children = execFileSync("pgrep", ["-P", String(pid)], { encoding: "utf8" }).trim().split("\n").map(Number);
  } catch {}
  return [pid, ...children.flatMap(family)];
};

/** The counter's two halves, new, on Stellar and on this session. */
export async function newCounter(flyby: Awaited<ReturnType<typeof openFlyby>>, owner: Keypair, player: Wallet) {
  const { hub, operator, port, tasks, random } = flyby.status;
  const wasmHash = await uploadCode(net, owner, "flyby_counter");
  const made = await StellarCounter.deploy({ hub, owner: owner.publicKey() }, { ...clientOptions(net, owner), wasmHash });
  const app = (await made.signAndSend()).result.options.contractId;
  // The client that comes back bids the least, which doesn't get in when Stellar is busy.
  const counter = new StellarCounter({ ...clientOptions(net, owner), contractId: app });
  const game = await deploy(player, engineCode("flyby_counter"), 10n * TOKEN, (at) =>
    EngineCounter.v0_1.initialize.invocation(at, gas(), {
      config: { port: engineAddress(port), home: toEngine(app), tasks: engineAddress(tasks), random: engineAddress(random) },
    }),
  );
  await (await counter.set_session({ operator, engine_app: Buffer.from(game) })).signAndSend();
  return { counter, app, game, key: Buffer.from(new Address(owner.publicKey()).toScVal().toXdr()) };
}

/** The newest transaction since a ledger in which the hub said this about an app or a player. */
export const txOf = (name: string, hub: string, startLedger: number, app: string, player: Uint8Array) =>
  until(name, async () => {
    const { events } = await server.getEvents({ startLedger, filters: [{ type: "contract", contractIds: [hub] }], limit: 10_000 });
    return events.findLast(({ topic, value }) => {
      const [is, , of] = topic.map((t) => scValToNative(t));
      return is === name && (of === app || Buffer.from(player).equals(scValToNative(value).player ?? Buffer.alloc(0)));
    })?.txHash;
  });

/** A call that landed, with what Stellar was told it touches. */
export async function landed(hash: string) {
  const { envelopeXdr } = (await server.getTransaction(hash)) as rpc.Api.GetSuccessfulTransactionResponse;
  const { func } = (TransactionBuilder.fromXdr(envelopeXdr.toXdr("base64"), net.passphrase) as Transaction).operations[0] as Operation.InvokeHostFunction;
  if (envelopeXdr.type !== "envelopeTypeTx" || envelopeXdr.v1.tx.ext.type !== "sorobanData" || func.type !== "hostFunctionTypeInvokeContract") {
    throw new Error(`${hash} is no call`);
  }
  return { call: func.invokeContract, touches: envelopeXdr.v1.tx.ext.value };
}

export const callOf = (client: Pick<ReturnType<typeof openHub>, "spec"> & { options: { contractId: string } }, name: string, args: object) =>
  new xdr.InvokeContractArgs({
    contractAddress: new Address(client.options.contractId).toScAddress(),
    functionName: name,
    args: client.spec.funcArgsToScVals(name, args),
  });
export const operationOf = (call: xdr.InvokeContractArgs) =>
  Operation.invokeHostFunction({
    func: xdr.HostFunction.hostFunctionTypeInvokeContract(call),
    // Whoever sends it agrees to it.
    auth: [new xdr.SorobanAuthorizationEntry({
      credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
      rootInvocation: new xdr.SorobanAuthorizedInvocation({
        function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(call),
        subInvocations: [],
      }),
    })],
  });

/** Sends a call without a dry run, which would keep it off the ledger, and shows why it failed there. */
export async function refused(what: string, why: string, sender: Keypair, call: xdr.InvokeContractArgs, touches: xdr.SorobanTransactionData, more: xdr.LedgerKey[] = []) {
  const data = new SorobanDataBuilder(touches).appendFootprint(more, []).setResourceFee(5_000_000).build();
  const tx = new TransactionBuilder(await server.getAccount(sender.publicKey()), { fee: "100000", networkPassphrase: net.passphrase })
    .addOperation(operationOf(call)).setSorobanData(data).setTimeout(120).build();
  tx.sign(sender);
  const hash = Buffer.from(tx.hash()).toString("hex");
  const sent = await server.sendTransaction(tx);
  check(sent.status === "PENDING", `Stellar takes ${hash} in: ${sent.status}`);
  const done = await until(hash, async () => {
    const answer = await server.getTransaction(hash);
    return answer.status === "NOT_FOUND" ? undefined : answer;
  }, 150);
  const event = done.diagnosticEventsXdr?.find(({ event }) => event.body.v0.topics[0] && scValToNative(event.body.v0.topics[0]) === "error");
  const error = event?.event.body.v0.topics[1];
  const { value } = error?.type === "scvError" ? error : {};
  const said = value?.type === "sceContract"
    ? HUB_ERRORS[value.value as keyof typeof HUB_ERRORS]?.message
    : value && `${value.type.slice(3)} ${value.value.name.slice(4)}`;
  check(done.status === "FAILED" && said === why, `${what} fails with ${why}: ${done.status}, ${said}, ${hash}`);
  say(`${what}\n  refused: ${said}\n${link(hash)}`);
}
