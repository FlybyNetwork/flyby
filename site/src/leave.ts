// Takes a player's money out of a session whose operator has gone silent.

import { dueTo, friendbot, leave, type Left, NETWORKS, openHub } from "@flyby/sdk";
import { Asset, Keypair, StrKey } from "@stellar/stellar-sdk";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const [file, to, go] = [$<HTMLInputElement>("file"), $<HTMLInputElement>("to"), $<HTMLButtonElement>("go")];
const says = (text: string) => void ($("says").textContent = text);
const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

let mine: { session: Left; seed: Uint8Array } | undefined;

function read(text: string) {
  const { network, hub, operator, tokens, key } = JSON.parse(text);
  const isKnown = Object.values(NETWORKS).some(({ passphrase }) => passphrase === network?.passphrase);
  const good = isKnown && StrKey.isValidContract(hub) && Number.isSafeInteger(operator) && Array.isArray(tokens) && tokens.every((t) => StrKey.isValidContract(t)) && /^[0-9a-f]{64}$/.test(key);
  if (!good) throw new Error("This isn't a file that one of our apps saved");
  return { session: { network, hub, operator, tokens } as Left, seed: Uint8Array.from(key.match(/../g), (byte: string) => parseInt(byte, 16)) };
}

const nameOf = (token: string) => (token === Asset.native().contractId(mine!.session.network.passphrase) ? "XLM" : `of ${token.slice(0, 4)}…${token.slice(-4)}`);
const amount = (sum: bigint) => (Number(sum) / 1e7).toLocaleString("en", { maximumFractionDigits: 7 });

async function look() {
  const { session, seed } = mine!;
  const [due, { result: standing, simulation }] = await Promise.all([dueTo(session, seed), openHub(session.network, session.hub).standing({ operator: session.operator })]);
  const some = due.filter((d) => d.amount > 0n);
  $("due").textContent = some.length ? `The hub counts ${some.map((d) => `${amount(d.amount)} ${nameOf(d.token)}`).join(" and ")} for you.` : "The hub counts nothing for you.";
  const { closed, close_from: from } = standing;
  const isWaiting = !closed && from != null && from > simulation!.latestLedger;
  go.textContent = isWaiting ? "See how long it has left" : closed || from != null ? "Take my money out" : "Ask the operator for a sign of life";
  go.disabled = !some.length;
}

file.onchange = async () => {
  says("");
  go.disabled = true;
  mine = undefined;
  try {
    mine = read(await file.files![0]!.text());
    $("due").textContent = "Asking Stellar";
    await look();
  } catch (e) {
    $("due").textContent = `That didn't work: ${why(e)}`;
  }
};

$("leave").onsubmit = async (event) => {
  event.preventDefault();
  if (!mine || go.disabled) return;
  const account = to.value.trim();
  if (!StrKey.isValidEd25519PublicKey(account)) return says("Enter the address of your account on Stellar. It starts with G and has 56 letters and numbers.");
  go.disabled = true;
  says("Asking Stellar");
  try {
    // It only pays the fees, and all of these are test networks.
    const payer = Keypair.random();
    await friendbot(mine.session.network, payer.publicKey());
    const { waitFor, paid, failed } = await leave(mine.session, { seed: mine.seed, to: account, payer });
    const at = new Date(Date.now() + (waitFor?.seconds ?? 0) * 1000).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" });
    says(
      waitFor ? `The operator has until about ${at} to answer. Come back then with the same file.`
      : [...paid.map((p) => `${amount(p.amount)} ${nameOf(p.token)} went to your account.`), ...failed.map((f) => `The part ${nameOf(f.token)} didn't get there: ${f.why}.`)].join(" ") || "Nothing is due any more.",
    );
    await look();
  } catch (e) {
    says(`That didn't work: ${why(e)}. Try again in a moment.`);
    go.disabled = false;
  }
};
