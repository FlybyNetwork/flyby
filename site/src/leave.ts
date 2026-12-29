// Takes a player's money out of a session whose operator has gone silent.

import { dueTo, friendbot, leave, type Left, NETWORKS, openHub } from "@flyby/sdk";
import { Asset, Keypair, StrKey } from "@stellar/stellar-sdk";
import { Told } from "../../apps/money.ts";
import { onlyTheirs, takesPayment, whoseIs } from "../../apps/passkey.ts";
import { addressIn, passkeyAt } from "../../apps/recipient.ts";
import { isRefused } from "../../apps/who.ts";
import { WalletError } from "../../apps/wallet.ts";
import { whyNot } from "../../apps/why.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const [file, to, go] = [$<HTMLInputElement>("file"), $<HTMLInputElement>("to"), $<HTMLButtonElement>("go")];
const says = (text: string) => void ($("says").textContent = text);
const why = (e: unknown) => whyNot(e, {}, "That didn't work. Check your connection and try again: nobody is paid twice.");

let mine: { session: Left; seed: Uint8Array; refused: string[] } | undefined;

function read(text: string) {
  const wrong = new Told("This isn't a file that one of our apps saved.");
  let file;
  try {
    file = JSON.parse(text);
  } catch {
    throw wrong;
  }
  const { network, hub, operator, tokens, key, refused } = file ?? {};
  // Not by the server named in it, which may have been the operator's own.
  const known = Object.values(NETWORKS).find(({ passphrase }) => passphrase === network?.passphrase);
  const good = known && StrKey.isValidContract(hub) && Number.isSafeInteger(operator) && Array.isArray(tokens) && tokens.every((t) => StrKey.isValidContract(t)) && /^[0-9a-f]{64}$/.test(key);
  if (!good) throw wrong;
  return { session: { network: known, hub, operator, tokens } as Left, seed: Uint8Array.from(key.match(/../g), (byte: string) => parseInt(byte, 16)), refused: Array.isArray(refused) ? refused : [] };
}

const nameOf = (token: string) => (token === Asset.native().contractId(mine!.session.network.passphrase) ? "XLM" : `of ${token.slice(0, 4)}…${token.slice(-4)}`);
const amount = (sum: bigint) => (Number(sum) / 1e7).toLocaleString("en", { maximumFractionDigits: 7 });

/** Only the last look counts: another file or address may have come meanwhile. */
let looks = 0;

const isAddress = (text: string) => StrKey.isValidEd25519PublicKey(text) || StrKey.isValidContract(text);

async function look() {
  const { session, seed } = mine!;
  const mineNow = ++looks;
  const account = to.value.trim();
  const [due, { result: standing, simulation }] = await Promise.all([dueTo(session, { seed, to: isAddress(account) ? account : undefined }), openHub(session.network, session.hub).standing({ operator: session.operator })]);
  if (mineNow !== looks) return;
  const some = due.filter((d) => d.amount > 0n);
  $("due").textContent = some.length ? `The hub counts ${some.map((d) => `${amount(d.amount)} ${nameOf(d.token)}`).join(" and ")} for you.` : `The hub counts nothing for you${isAddress(account) ? "" : " so far. Enter your address, as some may be kept for that"}.`;
  const { closed, close_from: from } = standing;
  const isWaiting = !closed && from != null && from > simulation!.latestLedger;
  go.textContent = isWaiting ? "See how long it has left" : closed || from != null ? "Take my money out" : "Ask the operator for a sign of life";
  go.disabled = !some.length;
}

file.onchange = async () => {
  says("");
  go.disabled = true;
  mine = undefined;
  const chosen = file.files![0]!;
  const isGone = () => file.files![0] !== chosen;
  try {
    const found = read(await chosen.text());
    if (isGone()) return;
    mine = found;
    $("due").textContent = "Asking Stellar";
    await look();
  } catch (e) {
    if (!isGone()) $("due").textContent = why(e);
  }
};

// Contracts of the session may keep something for the address itself.
to.onchange = () => {
  if (mine) look().catch((e) => ($("due").textContent = why(e)));
};

$("leave").onsubmit = async (event) => {
  event.preventDefault();
  if (!mine || go.disabled) return;
  const { session, seed } = mine;
  let account: string;
  try {
    account = addressIn(to.value, { hub: session.hub, tokens: session.tokens.map((stellar) => ({ stellar, symbol: nameOf(stellar) })) }, true);
  } catch (e) {
    return says(why(e));
  }
  if (isRefused(account) || mine.refused.includes(account)) return says("Somebody else may be able to spend from this passkey account, so nothing is sent to it. Enter another account of yours.");
  go.disabled = true;
  says("Asking Stellar");
  try {
    // Before anything else, as a browser asks for a passkey only soon after the press.
    if (StrKey.isValidContract(account)) {
      const passkey = await passkeyAt(session.network, account);
      await takesPayment(session.network, "Flyby", whoseIs(account, passkey), () => says("Confirm it with your passkey, so that nothing goes to an account that isn't yours"));
      says("Asking Stellar");
    }
    // It only pays the fees, and all of these are test networks.
    const payer = Keypair.random();
    await friendbot(session.network, payer.publicKey());
    onlyTheirs(account);
    const { waitFor, paid, failed } = await leave(session, { seed, to: account, payer });
    const at = new Date(Date.now() + (waitFor?.seconds ?? 0) * 1000).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" });
    says(
      waitFor ? `The operator has until about ${at} to answer. Come back then with the same file.`
      : [...paid.map((p) => `${amount(p.amount)} ${nameOf(p.token)} went to your account.`), ...failed.map((f) => `The part ${nameOf(f.token)} didn't get there. ${/trustline/.test(f.why) ? "Your account can't hold it yet: add a trustline for it in your wallet, then come back." : why(new Error(f.why))}`)].join(" ") || "Nothing is due any more.",
    );
    // What it said stands, whether or not this gets an answer.
    await look().catch(() => (go.disabled = false));
  } catch (e) {
    says(e instanceof WalletError ? "Your passkey didn't confirm it, so nothing was sent. Try again, or enter another account of yours that starts with G." : why(e));
    go.disabled = false;
  }
};
