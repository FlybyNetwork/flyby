import { engineAddress, TOKEN } from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import { $, buttons, guesses } from "../../buttons.ts";
import { cashOut } from "../../cash.ts";
import { sessionClock } from "../../clock.ts";
import { pressAgain, signInFirst } from "../../first.ts";
import { join } from "../../join.ts";
import { typed, xlm } from "../../money.ts";
import { ended, unsure } from "../../send.ts";
import { startSignIn } from "../../signin.ts";
import { payable } from "../../trust.ts";
import { WalletError } from "../../wallet.ts";
import { Bidder, LEAST, NAME, type Owner, START } from "./bidder.ts";

const clock = sessionClock();
const { PriceEvent } = flyby_engine.v0_1;

type Lot = Awaited<ReturnType<Bidder["lots"]>>["lots"][number];
let lots: Lot[] = [];
/** How many times twenty lots to list, and whether there are older ones still. */
let pages = 1;
let more = false;
/** The lot in the page's address, which a seller can send to bidders. */
const linked = /^#\d+$/.test(location.hash) ? BigInt(location.hash.slice(1)) : undefined;
let chosen: bigint | undefined;
let seen: Awaited<ReturnType<Bidder["look"]>> = { sale: undefined, bid: undefined };
/** Whether `seen` is of the chosen auction yet. */
let looked = false;
const guess = guesses();
let balance = 0n;
/** The deposit and the approval are both done: a reload can come between them. */
let ready = false;

const joined = join();
/** Before the player's keys are read. */
const signIn = startSignIn({
  app: NAME,
  name: "Sealed bids",
  line: `You get ${START} test XLM to bid with.`,
  network: async () => (await joined).flyby.status.network,
  button: $("account"),
  stays: () => {
    const parts = [balance >= TOKEN / 100n ? `${xlm(balance)} test XLM` : "", seen.bid ? `a deposit of ${xlm(seen.bid.deposit)} XLM` : ""];
    return parts.filter(Boolean).join(" and ") || undefined;
  },
});
const { flyby, contracts } = await joined;
const me = new Bidder(flyby, contracts);

const lot = () => lots.find((l) => l.id === chosen);
/** Whether it went to a session before this one, where its number now is another sale's. */
const elsewhere = () => !!lot() && lot()!.operator !== flyby.status.operator;
/** Where the chosen auction is. A lot reaches the session some seconds after it is put up. */
function phase() {
  const { sale } = seen;
  if (elsewhere()) return "elsewhere";
  if (!sale) return !lot()?.over ? "coming" : looked ? "gone" : "looking";
  if (sale.over) return "over";
  const now = BigInt(Math.floor(clock.now())) * 1_000_000n;
  if (now > sale.ends + 5_000_000_000n) return "late";
  return now < sale.shows ? "bidding" : now < sale.ends ? "showing" : "ending";
}

const { on, say, draw } = buttons(() => {
  const now = lot() && phase();
  const { bid } = seen;
  return [
    ...(ready ? [] : ["start"]),
    "sell",
    ...(balance >= TOKEN ? ["out"] : []),
    ...(more ? ["older"] : []),
    ...(now === "bidding" && !bid ? ["bid"] : []),
    ...(now === "showing" && bid && !bid.shown ? ["show"] : []),
    ...(now === "over" && bid ? ["refund"] : []),
    ...(now === "late" && (ready || bid || me.isSeller(lot()!)) ? ["settle"] : []),
    ...(now && !lot()!.over && ["bidding", "showing"].includes(now) && me.isSeller(lot()!) ? ["cancel"] : []),
  ];
}, () => {
  $("balance").textContent = xlm(balance);
  $("none").hidden = lots.length > 0;
  $("older").hidden = !more;
  $("start").hidden = ready;
  $("out").hidden = balance < TOKEN;
  const open = lot();
  $("lot").hidden = !open;
  if (!open) return;
  $("title").textContent = open.title.toString();
  $("phase").textContent = told();
  announce();
  const { bid } = seen;
  $("mine").textContent = !bid ? "" : `Your deposit is ${xlm(bid.deposit)} XLM. ${bid.shown ? "Your bid is shown." : "Your bid is sealed."}`;
  picture();
});

/** Draws the envelope, and leaves out the buttons that this bid has no use for. */
function picture() {
  const { sale, bid } = seen;
  const now = phase();
  const state = bid && !bid.shown ? "sealed" : bid || sale?.best ? "shown" : now === "bidding" ? "writing" : "empty";
  const slip = (label: string, amount: string) => {
    document.querySelector(".slip span")!.textContent = label;
    document.querySelector(".slip b")!.textContent = amount;
  };
  if (state === "writing") slip("Your bid", `${value("amount") || "?"} XLM`);
  if (state === "shown" && sale?.best) {
    const { best, over } = sale;
    const mine = String(best.bidder) === String(me.address);
    slip(mine ? (over ? "You won with" : "Yours is the highest") : over ? "Sold for" : "Highest shown", `${xlm(best.amount)} XLM`);
  } else if (state === "shown" && sale?.over) slip("Nobody bought it", "Called off");
  else if (state === "shown") slip("Your bid", "On its way");
  const drawn = document.querySelector<HTMLElement>(".envelope")!;
  const was = drawn.dataset.state;
  drawn.dataset.state = state;
  // On a phone the button that closes or opens it is a screen further down.
  if ((was === "writing" && state === "sealed") || (was === "sealed" && state === "shown")) drawn.scrollIntoView({ block: "nearest" });
  for (const step of document.querySelectorAll<HTMLElement>(".steps li")) {
    if (step.dataset.phase === now) step.setAttribute("aria-current", "step");
    else step.removeAttribute("aria-current");
  }
  document.querySelector<HTMLElement>(".past")!.hidden = !!bid || !["over", "gone"].includes(now);
  $("terms").hidden = $("bid").hidden = state !== "writing";
  $("show").hidden = !bid || bid.shown || now === "over";
  $("settle").hidden = now !== "late";
  $("refund").hidden = !bid || !(bid.shown || now === "over");
  $("cancel").hidden = !me.isSeller(lot()!) || lot()!.over || now === "over" || now === "elsewhere";
}

function told() {
  const { sale } = seen;
  const best = sale?.best ? `${xlm(sale.best.amount)} XLM` : undefined;
  const left = (until: bigint) => `${Math.max(0, Math.ceil(Number(until / 1_000_000n - BigInt(Math.floor(clock.now()))) / 1000))} s`;
  switch (phase()) {
    case "looking": return "Looking it up.";
    case "elsewhere": {
      const { over, buyer, price } = lot()!;
      if (!over) return "It was put up on an earlier session, and cannot be bid on here.";
      return buyer ? `Sold for ${xlm(price)} XLM.` : "Nobody bought it.";
    }
    case "gone": return "It never reached the session, so nobody could bid.";
    case "coming": return "On its way to the session.";
    case "bidding": return `Bidding is open for ${left(sale!.shows)}.`;
    case "showing": return `Show your bid within ${left(sale!.ends)}. ${best ? `Highest so far: ${best}.` : "None shown yet."}`;
    case "ending":
    case "late": return "Time is up.";
    default: return best ? `Sold for ${best}.` : "Nobody bought it.";
  }
}

let announced = "";
/** Says each phase once, as the text on the page changes every second. */
function announce() {
  const now = `${chosen} ${phase()}`;
  if (now === announced) return;
  announced = now;
  $("said").textContent = told();
  // What to do next is of no use any more.
  if (phase() === "over") say("");
}

function list() {
  const others = lots.some((l) => !l.over && l.id !== chosen && l.operator === flyby.status.operator);
  $("then").textContent = others ? "Pick an open one from the list, or sell something of your own." : "You can sell something of your own.";
  $("lots").replaceChildren(...lots.map((l) => {
    const pick = document.createElement("button");
    pick.setAttribute("aria-pressed", String(l.id === chosen));
    const state = !l.over ? "open" : l.buyer ? `sold for ${xlm(l.price)} XLM` : "not sold";
    pick.textContent = `${l.title.toString()} (${state})`;
    pick.addEventListener("click", () => choose(l.id));
    const row = document.createElement("li");
    row.append(pick);
    return row;
  }));
}

function choose(id: bigint) {
  if (id !== chosen) [seen, looked] = [{ sale: undefined, bid: undefined }, false];
  chosen = id;
  history.replaceState(null, "", `#${id}`);
  list();
  draw();
  again().catch(console.warn);
}

/** Reads what the session says: the balance and the chosen auction. */
async function read() {
  const auction = elsewhere() ? undefined : lot()?.auction, { mark } = guess;
  const [held, approved, found] = await Promise.all([me.balance(), me.approved(), auction === undefined ? undefined : me.look(auction)]);
  return { mark, auction, held, approved, found };
}

function show({ mark, auction, held, approved, found }: Awaited<ReturnType<typeof read>>) {
  // Of a lot chosen since then nothing is known yet, so an older word on it is better than none.
  const old = guess.isOld(mark);
  if (looked && old) return;
  if (!old) balance = held;
  ready = approved && held >= TOKEN;
  if (found && lot()?.auction === auction) [seen, looked] = [found, true];
  draw();
}

/** Reads what Stellar says. */
async function stellar() {
  const read = await me.lots(pages, chosen ?? linked);
  const changed = JSON.stringify(read.lots, plain) !== JSON.stringify(lots, plain);
  ({ lots, more } = read);
  if (changed) list();
  const first = lots.find((l) => l.id === linked) ?? lots[0];
  if (chosen === undefined && first) choose(first.id);
}
const plain = (_: string, value: unknown) => (typeof value === "bigint" ? String(value) : value);
const value = (id: string) => $<HTMLInputElement>(id).value;

const FORM = ["amount", "deposit", "what", "time"];
const off = (id: string) => say(id === "bid" ? "You are in. This one takes no bid from you now." : "You are in.");
// What concerns a bid that is there already is not pressed again for an account with other keys.
signInFirst(signIn, document, "#start, #sell, #bid, #show, #settle, #refund, #cancel, #out", (id) =>
  ["start", "sell", "bid"].includes(id) ? JSON.stringify({ id, form: FORM.map(value) }) : undefined, off);
/** What was pressed before the page started over for whoever signed in. */
async function goOn(wanted: string) {
  const { id, form }: { id: string; form: string[] } = JSON.parse(wanted);
  FORM.forEach((field, i) => { $<HTMLInputElement>(field).value = form[i]!; });
  await stellar();
  await again();
  pressAgain($(id), off);
}

/** What they have to approve on Stellar themselves. */
async function asSeller<T>(work: (seller: Owner) => Promise<T>) {
  const who = await signIn.need();
  // It is also where the seller is paid.
  await payable(flyby.status.network, who, flyby.status.tokens[0]!.stellar, say);
  const seller = await who.signer();
  say(`${who.how === "passkey" ? "Confirm it on your device" : "Approve it in your wallet"}. Stellar then takes about 10 seconds.`);
  try {
    return await work(seller);
  } catch (e) {
    throw e instanceof WalletError ? new Error("you did not approve it") : e;
  }
}

on("start", "Asking for test money. Stellar takes about 10 seconds.", async () => {
  await me.start(() => {}, () => {});
  await again();
  return "Your test money is here.";
});
on("out", "Cashing out", async () => {
  await payable(flyby.status.network, await signIn.need(), flyby.status.tokens[0]!.stellar, say);
  say("Cashing out");
  return cashOut(me, flyby, again);
});
on("sell", "Putting it up for sale on Stellar", async () => {
  const [title, time] = [value("what").trim(), Number(value("time"))];
  const id = await asSeller((seller) => me.sell(seller, title, time));
  await stellar().catch(unsure);
  choose(id);
  return "It is for sale. You are paid on Stellar if someone buys it. Send bidders this page's address, which now leads to it.";
});
on("older", "Looking further back", async () => {
  pages++;
  await stellar();
  return "Older ones are in the list.";
});
/** Shows a change to this player's bid at once, and puts it back if the session refuses. */
async function hoping(bid: NonNullable<typeof seen.bid>, call: () => Promise<unknown>, cost = 0n) {
  const [was, had] = [seen, balance];
  const hope = seen = { ...seen, bid }, left = balance -= cost;
  draw();
  await guess.until(call, () => {
    if (seen === hope) seen = was;
    if (balance === left) balance = had;
  }, again);
}
on("bid", "Sealing your bid", async () => {
  const [amount, deposit] = [typed(value("amount")), typed(value("deposit"))];
  if (!ready) {
    say("Getting your test money first. Stellar takes about 10 seconds.");
    await me.start(() => {}, () => {});
    await again();
    if (phase() !== "bidding") return "Your test money is here, but bidding on this one is over.";
    say("Sealing your bid");
  }
  const call = () => me.bid(lot()!, amount, deposit);
  // One that cannot go through keeps its form in view.
  if (deposit < amount || deposit > balance || deposit < LEAST) await call().then(again);
  else await hoping({ deposit, shown: false } as NonNullable<typeof seen.bid>, call, deposit);
  return "Sealed. Come back to show it when bidding is over, or it does not count and can cost a tenth of the deposit.";
});
on("show", "Showing your bid", async () => {
  await hoping({ ...seen.bid!, shown: true }, () => me.show(lot()!.auction));
  return "Your bid is shown. The highest one shown buys when the time is up.";
});
on("settle", "Ending the auction", async () => {
  await me.settle(lot()!.auction);
  await again();
  return seen.sale?.over ? "The auction is over." : "The sale's timer had stopped, so the sale goes on for the time it lost.";
});
on("refund", "Taking back your deposit", async () => {
  await me.refund(lot()!.auction);
  await again();
  return "Your deposit is back, less the price if you won, or a tenth if you did not show your bid and someone else won.";
});
on("cancel", "Asking Stellar to call it off", async () => {
  const { id, auction } = lot()!;
  await asSeller((seller) => me.cancel(seller, id));
  say("Stellar has your request. Waiting for the session to act on it.");
  const sale = await ended(async () => (await me.look(auction)).sale);
  if (!sale) return "Stellar has your request, but the session has not acted on it. Until it does, the sale goes on.";
  await again();
  return sale.best
    ? `Too late to call it off: it was sold for ${xlm(sale.best.amount)} XLM first.`
    : "It is over and nobody bought it. Bidders can take back their deposits.";
});

const { again } = flyby.watch({
  contracts: [engineAddress(contracts.app), engineAddress(flyby.status.feeds[0]!.engine)],
  read,
  show,
  take: (events) => {
    let ours = false;
    for (const e of events) {
      const price = PriceEvent.decode(e);
      if (price) clock.heard(price.fields.at);
      else ours = true;
    }
    return ours;
  },
});

addEventListener("hashchange", () => location.reload());
setInterval(draw, 250);
setInterval(() => again().catch(console.warn), 3000);
const often = () => stellar().catch(console.warn).finally(() => setTimeout(often, 4000));
often();
$("notice").textContent = "";
draw();
const wanted = signIn.wanted();
if (wanted) goOn(wanted).catch(console.warn);
