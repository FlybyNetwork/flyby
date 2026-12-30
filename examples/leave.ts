// Takes your money out of a session whose operator has gone silent.
//
//   npm run leave -- <file> --to G… (or C…)
//
// The file is the one that "Your money" saves in an app. Run it once to ask the operator for a sign of life, and again
// about a day later, when it says so. The money goes to the account behind --to. Stellar's fees are paid by the account
// in STELLAR_SECRET, or by a new one of the test network. An address that starts with C has to be the account of a passkey,
// and gets what is yours only with --mine, as only a browser can check whose passkey it is: https://flyby.network/leave/ does.
// What the hub holds for an address itself goes there too, as it can go nowhere else. One that needs a memo gets nothing until its owner takes that entry away.
// One without an account yet is only paid with --new, as it may be mistyped.

import { readFile } from "node:fs/promises";
import { parseArgs } from "node:util";
import { dueTo, friendbot, leave, type Left, NETWORKS, openRpc } from "@flyby/sdk";
import { Keypair, StrKey, xdr } from "@stellar/stellar-sdk";

const { positionals: [file], values } = parseArgs({ allowPositionals: true, options: { to: { type: "string" }, new: { type: "boolean" }, mine: { type: "boolean" } } });
if (!file || !values.to) {
  console.error("Call it like this: npm run leave -- <file> --to G… (or C…)");
  process.exit(1);
}
const { key, refused, partial, ...session } = JSON.parse(await readFile(file, "utf8")) as Left & { key?: string; refused?: string[]; partial?: boolean };
// The server named in the file may have been the operator's own, and gone with it.
session.network = Object.values(NETWORKS).find(({ passphrase }) => passphrase === session.network.passphrase) ?? session.network;
const seed = key === undefined ? undefined : Uint8Array.from(Buffer.from(key, "hex"));
if (seed && seed.length !== 32) throw new Error(`The key in ${file} is not 32 bytes in hex`);
const isRefused = !!refused?.includes(values.to), isUnsure = !!seed && StrKey.isValidContract(values.to) && !values.mine;
if (isRefused || isUnsure) {
  // What the hub holds for the address itself can go nowhere else.
  const isHeld = (await dueTo(session, { to: values.to })).some(({ amount }) => amount > 0n);
  console.error(`${isRefused ? "Somebody else may be able to spend from this passkey account" : "Only a browser can check that this account's passkey is yours"}, so ${isHeld ? "only what the hub holds for it alone" : "nothing"} is sent to it. ${isRefused ? "Name another account of yours" : "Use https://flyby.network/leave/ or name an account that starts with G"}${isHeld ? " for the rest" : ""}.${isRefused ? "" : " If you're sure that it's yours, run this again with --mine: money sent to somebody else's is lost."}`);
  if (!isHeld) process.exit(1);
}
const isTest = [NETWORKS.local, NETWORKS.testnet].some(({ passphrase }) => passphrase === session.network.passphrase);
const secret = process.env.STELLAR_SECRET;
if (!secret && !isTest) throw new Error("Set STELLAR_SECRET to an account that pays Stellar's fees");
if (StrKey.isValidEd25519PublicKey(values.to) && !values.new) {
  const account = xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId: Keypair.fromPublicKey(values.to).xdrAccountId() }));
  if (!(await openRpc(session.network).getLedgerEntries(account)).entries.length) {
    console.error("There's no account at this address yet. Sending this opens it, if it's 1 XLM or more. If it should be there already, the address is wrong. If it's right, run this again with --new.");
    process.exit(1);
  }
}
const payer = secret ? Keypair.fromSecret(secret) : Keypair.random();
if (!secret) await friendbot(session.network, payer.publicKey());

const { waitFor, paid, failed } = await leave(session, { seed: isRefused || isUnsure ? undefined : seed, to: values.to, payer });
if (waitFor) {
  const hours = Math.ceil(waitFor.seconds / 3600);
  console.log(`The operator has until ledger ${waitFor.ledger} to answer, in about ${hours} ${hours === 1 ? "hour" : "hours"}. Run this again then.`);
} else if (!paid.length && !failed.length) console.log("Nothing is due.");
for (const { token, amount } of paid) console.log(`${Number(amount) / 1e7} of ${token} went to ${values.to}`);
for (const { token, why } of failed) console.error(`${token} ${waitFor ? "could not go to" : "did not reach"} ${values.to}${waitFor ? " as it is now" : ""}: ${why}`);
if (partial) console.log("The file doesn't name all of that session's tokens, as the browser didn't know them. There may be more for you.");
// While the wait runs, the first step has worked.
if (failed.length && !waitFor) process.exitCode = 1;
