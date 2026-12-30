// Takes a player's money out of a session whose operator has gone silent.

import { type Due, dueTo, friendbot, leave, type Leaving, type Left, NETWORKS, openHub } from "@flyby/sdk";
import { Asset, Keypair, StrKey } from "@stellar/stellar-sdk";
import { Told } from "../../apps/money.ts";
import { onlyTheirs, takesPayment, whoseIs } from "../../apps/passkey.ts";
import { addressIn, OPENS, OPENS_IT, passkeyAt } from "../../apps/recipient.ts";
import { entryOf, inTime, isXlm, NEEDED_MS } from "../../apps/trust.ts";
import { isRefused } from "../../apps/who.ts";
import { WalletError } from "../../apps/wallet.ts";
import { forRest, FROZEN, TOO_SMALL, whyNot } from "../../apps/why.ts";

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const [file, to, go] = [$<HTMLInputElement>("file"), $<HTMLInputElement>("to"), $<HTMLButtonElement>("go")];
const says = (text: string) => void ($("says").textContent = text);
/** Sent without the note, the money would mostly be lost at an exchange, also what the hub holds for that address alone. */
const MEMO = "That account asks for a note with each payment, as an exchange's does, and the hub can't add one. So nothing was sent.";
const KEPT = "What an app's contract kept for it waits in the hub until then.";
const why = (e: unknown) => {
  if (/needs a memo/.test(String(e))) return `${MEMO} ${/waits there/.test(String(e)) ? "What an app's contract kept for it waits in the hub and can go nowhere else. Take the account's entry config.memo_required away, then come back. Your own money can go to another account of yours." : "Enter another account of yours."}`;
  return whyNot(e, {}, "That didn't work. Check your connection and try again: nobody is paid twice.");
};

const DECLINED = "Your passkey didn't confirm it, so nothing was sent. Try again, or enter another account of yours that starts with G.";

/** The same beside something that did go out, or was asked for. */
const whyRest = (e: unknown) => forRest(e instanceof WalletError ? DECLINED : why(e));
type Failed = Leaving["failed"][number];
const TROUBLES: Record<NonNullable<Failed["kind"]>, string> = {
  missing: "Your account can't hold it yet. Add a trustline for it in your wallet, then come back.",
  frozen: FROZEN,
  full: "Your account has a limit for it that is too low. Raise the limit in your wallet, then come back.",
  reserve: TOO_SMALL,
};
const whyFailed = ({ why, kind }: Failed) =>
  kind ? `${TROUBLES[kind]}${/waits there/.test(why) ? ` ${KEPT}` : kind === "frozen" ? " Your own money can go to another account of yours." : ""}` : whyRest(new Error(why));

/** An address without an account that the player was told of: the next press means it. */
let meant = "";
/** Whether a press is under way, and whether there is something to press for. */
let [isBusy, isDue] = [false, false];
/** Stellar didn't answer the last look. */
let isLost = false;
/** The address and the file stay as they were pressed with, until that is over. */
function draw() {
  go.disabled = isBusy || !isDue;
  file.disabled = to.readOnly = isBusy;
}

let mine: { session: Left; seed: Uint8Array; refused: string[]; partial: boolean } | undefined;

function read(text: string) {
  const wrong = new Told("This isn't a file that one of our apps saved.");
  let file;
  try {
    file = JSON.parse(text);
  } catch {
    throw wrong;
  }
  const { network, hub, operator, tokens, key, refused, partial } = file ?? {};
  // Not by the server named in it, which may have been the operator's own.
  const known = Object.values(NETWORKS).find(({ passphrase }) => passphrase === network?.passphrase);
  const good = known && StrKey.isValidContract(hub) && Number.isSafeInteger(operator) && Array.isArray(tokens) && tokens.every((t) => StrKey.isValidContract(t)) && /^[0-9a-f]{64}$/.test(key);
  if (!good) throw wrong;
  return { session: { network: known, hub, operator, tokens } as Left, seed: Uint8Array.from(key.match(/../g), (byte: string) => parseInt(byte, 16)), refused: Array.isArray(refused) ? refused : [], partial: partial === true };
}

const nameOf = (token: string) => (token === Asset.native().contractId(mine!.session.network.passphrase) ? "XLM" : `of ${token.slice(0, 4)}…${token.slice(-4)}`);
const called = (token: string) => nameOf(token).replace(/^of /, "token ");
const amount = (sum: bigint) => (Number(sum) / 1e7).toLocaleString("en", { maximumFractionDigits: 7 });

/** Only the last look counts: another file or address may have come meanwhile. */
let looks = 0;

const isAddress = (text: string) => StrKey.isValidEd25519PublicKey(text) || StrKey.isValidContract(text);

async function look() {
  const { session, seed } = mine!;
  const mineNow = ++looks;
  const account = to.value.trim();
  const read = await Promise.all([dueTo(session, { seed, to: isAddress(account) ? account : undefined }), openHub(session.network, session.hub).standing({ operator: session.operator })])
    .catch((e) => { if (mineNow === looks) throw e; });
  if (!read || mineNow !== looks) return;
  const [due, { result: standing, simulation }] = read;
  const some = due.filter((d) => d.amount > 0n);
  $("due").textContent = (some.length ? `The hub counts ${some.map((d) => `${amount(d.amount)} ${nameOf(d.token)}`).join(" and ")} for you.` : `The hub counts nothing for you${isAddress(account) ? "" : ` so far. ${account ? "What you entered isn't a Stellar address. It starts with G or C and has 56 characters" : "Enter your address, as some may be kept for that"}`}.`) + (mine!.partial ? " The file doesn't name all of that session's tokens, so there may be more." : "");
  const { closed, close_from: from } = standing;
  const isWaiting = !closed && from != null && from > simulation!.latestLedger;
  go.textContent = isWaiting ? "See how long it has left" : closed || from != null ? "Take my money out" : "Ask the operator for a sign of life";
  [isDue, isLost] = [some.length > 0, false];
  draw();
}
/** What is due is there to see before anything can be sent, so a look without an answer is what the next press does again. */
function sees() {
  return look().catch((e) => {
    $("due").textContent = why(e);
    go.textContent = "Try again";
    isDue = isLost = true;
    draw();
  });
}

file.onchange = async () => {
  says("");
  meant = "";
  isDue = isLost = false;
  draw();
  mine = undefined;
  looks++;
  const chosen = file.files![0];
  if (!chosen) return void ($("due").textContent = "The file stays in your browser.");
  const isGone = () => file.files![0] !== chosen;
  try {
    const found = read(await chosen.text());
    if (isGone()) return;
    mine = found;
  } catch (e) {
    if (!isGone()) $("due").textContent = why(e);
    return;
  }
  $("due").textContent = "Asking Stellar";
  await sees();
};

// Contracts of the session may keep something for the address itself.
to.onchange = () => {
  meant = "";
  if (mine) void sees();
};

$("leave").onsubmit = async (event) => {
  event.preventDefault();
  if (!mine || go.disabled) return;
  if (isLost) {
    $("due").textContent = "Asking Stellar";
    return sees();
  }
  const { session, seed, refused } = mine;
  let account: string;
  try {
    account = addressIn(to.value, { hub: session.hub, tokens: session.tokens.map((stellar) => ({ stellar, symbol: nameOf(stellar) })) }, true);
  } catch (e) {
    return says(why(e));
  }
  isBusy = true;
  draw();
  says("Asking Stellar");
  // What the hub holds for an address itself can go nowhere else, so it goes there whosever that is. Only the player's own needs a proof.
  let [sendsOwn, rest, note] = [true, "", ""];
  try {
    if (!StrKey.isValidContract(account) && meant !== account && !(await inTime(entryOf(session.network, account), NEEDED_MS))) {
      const [held, own] = await Promise.all([{ to: account }, { seed }].map((whose) => dueTo(session, whose))) as [Due[], Due[]];
      if (![...held, ...own].some((due) => isXlm(session.network, due.token) && due.amount >= OPENS)) throw new Told(`${TOO_SMALL}${held.some((due) => due.amount > 0n) ? ` ${KEPT}` : ""}`);
      meant = account;
      return says(`${OPENS_IT} If it's right, press again.`);
    }
    if (StrKey.isValidContract(account)) {
      const [isHeld, isOwn] = await Promise.all([{ to: account }, { seed }].map(async (whose) => (await dueTo(session, whose)).some(({ amount }) => amount > 0n)));
      sendsOwn = isOwn || !isHeld;
      try {
        if (isRefused(account) || refused.includes(account)) throw new Told("Somebody else may be able to spend from this passkey account, so nothing is sent to it. Enter another account of yours.");
        const passkey = await passkeyAt(session.network, account);
        // Before anything is sent, as a browser asks for a passkey only soon after the press.
        if (sendsOwn) await takesPayment(session.network, "Flyby", whoseIs(account, passkey), () => says("Confirm it with your passkey, so that nothing goes to an account that isn't yours"));
      } catch (e) {
        if (!isHeld) throw e;
        sendsOwn = false;
        rest = isOwn ? whyRest(e) : "";
        note = isOwn ? "" : e instanceof Told && /no account at that address/.test(e.message) ? "There's no account at that address yet. What goes there waits: use its passkey in the app you made it with, and the account is made."
          : "Stellar doesn't say that one passkey alone can spend from this address. The hub keeps this for it alone, so it can go nowhere else.";
      }
      says("Asking Stellar");
    }
    // It only pays the fees, and all of these are test networks.
    const payer = Keypair.random();
    await friendbot(session.network, payer.publicKey());
    if (sendsOwn) onlyTheirs(account);
    const { waitFor, paid, failed } = await leave(session, { seed: sendsOwn ? seed : undefined, to: account, payer });
    const stays = waitFor && failed.find(({ kind }) => !kind);
    if (stays) rest = whyFailed(stays);
    const at = new Date(Date.now() + (waitFor?.seconds ?? 0) * 1000).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" });
    says([
      waitFor ? `The operator has until about ${at} to answer. Come back then with the same file.`
      : [...paid.map((p) => `${amount(p.amount)} ${nameOf(p.token)} went to your account.`),
        ...failed.map((f) => `${paid.some((p) => p.token === f.token) ? "The rest of your" : "Your"} ${called(f.token)} hasn't arrived. ${whyFailed(f)}`)].join(" ") || "Nothing is due any more.",
      rest && `${waitFor ? "For now only a part of your money could go there." : "The rest is still in the hub."} ${rest}`,
      ...(waitFor ? failed.filter(({ kind }) => kind).map((f) => `As your account is now, your ${called(f.token)} couldn't go there. ${whyFailed(f)}`) : []),
      note,
    ].filter(Boolean).join(" "));
    // What it said stands, whether or not this gets an answer.
    await sees();
  } catch (e) {
    says(e instanceof WalletError ? DECLINED : why(e));
  } finally {
    isBusy = false;
    draw();
  }
};
