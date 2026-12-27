import { engineAddress, TOKEN } from "@flyby/sdk";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import { toBase58 } from "@thruputchain/client";
import { $, buttons, guesses } from "../../buttons.ts";
import { cashOut } from "../../cash.ts";
import { sessionClock } from "../../clock.ts";
import { pressAgain, signInFirst } from "../../first.ts";
import { join } from "../../join.ts";
import { typed, xlm } from "../../money.ts";
import { nameTag } from "../../names.ts";
import { ended, unsure } from "../../send.ts";
import { startSignIn } from "../../signin.ts";
import { payable } from "../../trust.ts";
import { WalletError } from "../../wallet.ts";
import { Bidder, LEAST, NAME, type Owner } from "./bidder.ts";

const clock = sessionClock();
const { PriceEvent } = flyby_engine.v0_1;

const part = (name: string) => document.querySelector<HTMLElement>(name)!;

type Lot = Awaited<ReturnType<Bidder["lots"]>>["lots"][number];
let lots: Lot[] = [];
/** How many times twenty lots to list, and whether there are older ones still. */
let pages = 1;
let more = false;
/** Stellar has said what there is. */
let listed = false;
/** The lot in the page's address, which a seller can send to bidders. */
const linked = /^#\d+$/.test(location.hash) ? BigInt(location.hash.slice(1)) : undefined;
let chosen: bigint | undefined;
type Seen = Awaited<ReturnType<Bidder["look"]>> & {
  bids: Awaited<ReturnType<Bidder["bids"]>>;
  /** What this browser sealed. */
  secret: Awaited<ReturnType<Bidder["secret"]>>;
};
const NOTHING: Seen = { sale: undefined, bid: undefined, secret: undefined, bids: [] };
let seen = NOTHING;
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
  line: "What you win, sell or cash out goes to this account.",
  network: async () => (await joined).flyby.status.network,
  button: $("account"),
  stays: () => {
    const parts = [balance >= TOKEN / 100n ? `${xlm(balance)} test XLM` : "", seen.bid ? `a deposit of ${xlm(seen.bid.deposit)} XLM` : ""];
    return parts.filter(Boolean).join(" and ") || undefined;
  },
});
const { flyby, contracts } = await joined;
/** Our own program that keeps something for sale, and its computers that bid, if it runs. */
const house = await fetch("/house.json", { cache: "no-store" }).then((answer) => answer.json())
  .then((of: { app: string; seller: string; bots: string[] }) => (of.app === contracts.app ? of : undefined), () => undefined);
const me = new Bidder(flyby, contracts);

const lot = () => lots.find((l) => l.id === chosen);
/** Whether it went to a session before this one, where its number now is another sale's. */
const elsewhere = () => !!lot() && lot()!.operator !== flyby.status.operator;
const isOpen = (l: Lot) => !l.over && l.operator === flyby.status.operator;
/** The player asked for the form to sell with. */
let selling = false;
/** Another one to bid on, once the chosen one is over. */
let next: { id: bigint; title: string; shows: bigint } | undefined;
/** Whether there is nothing more for this player to do with the chosen one. */
const isDone = () => listed && (!lot() || (!seen.bid && ["over", "gone", "elsewhere"].includes(phase())));
/** Where the chosen auction is. A lot reaches the session some seconds after it is put up. */
function phase() {
  const { sale } = seen;
  if (elsewhere()) return "elsewhere";
  if (!sale) return !lot()?.over ? "coming" : looked ? "gone" : "looking";
  if (sale.over) return "over";
  const now = time();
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
  $("forfeit").textContent = (Number(value("deposit")) / 10).toLocaleString("en", { maximumFractionDigits: 7 });
  const open = lot();
  const now = open && phase();
  const { bid } = seen;
  $("terms").hidden = $("bid").hidden = now !== "bidding" || !!bid;
  $("show").hidden = !bid || bid.shown || now === "over";
  $("settle").hidden = now !== "late";
  $("refund").hidden = !bid || now !== "over";
  $("cancel").hidden = !open || !me.isSeller(open) || open.over || now === "over" || now === "elsewhere";
  const offers = selling || isDone();
  $("offer").hidden = !offers;
  $("yours").hidden = offers;
  part(".back").hidden = !selling || isDone();
  part(".next").hidden = !next || !isDone();
  if (!open) {
    if (listed) {
      $("title").textContent = "Nothing is open right now";
      $("phase").textContent = house
        ? "Our own program puts something up in about 15 seconds."
        : "Put something up, and bidding opens in about 10 seconds.";
    }
    return;
  }
  $("title").textContent = open.title.toString();
  $("seller").hidden = open.seller !== house?.seller;
  $("refund").textContent = isCut() ? "Take back the rest" : `Take back ${xlm(bid?.deposit ?? 0n)} XLM`;
  $("phase").textContent = told();
  $("mine").textContent = mine();
  document.body.dataset.phase = now;
  for (const step of document.querySelectorAll<HTMLElement>(".steps li")) {
    if (step.dataset.phase === now) step.setAttribute("aria-current", "step");
    else step.removeAttribute("aria-current");
  }
  announce();
  columns();
  tick();
});

/** The time on the session, as its contract counts it. */
const time = () => BigInt(Math.floor(clock.now())) * 1_000_000n;

/** The clock, and how far each half of the sale is. Once it is over, what it was sold for. */
function tick() {
  const now = lot() && phase();
  const { sale } = seen;
  const [bidding, showing] = document.querySelectorAll<HTMLElement>(".steps li");
  const done = (from: bigint, to: bigint) => String(Math.min(1, Math.max(0, Number(time() - from) / Number(to - from))));
  bidding!.style.setProperty("--done", sale ? done(sale.shows - (sale.ends - sale.shows), sale.shows) : "0");
  showing!.style.setProperty("--done", sale ? done(sale.shows, sale.ends) : "0");
  const tenths = !sale ? 0 : Math.max(0, Math.ceil(Number((now === "bidding" ? sale.shows : sale.ends) - time()) / 1e8));
  const price = sale?.over ? sale.best?.amount : lot()?.buyer ? lot()!.price : undefined;
  const isOver = now === "over" || now === "elsewhere" || now === "gone";
  const text = !now || now === "looking" || now === "coming" ? "–:––" : isOver ? (now === "over" && isBest() ? "You won" : price === undefined ? "Not sold" : `${xlm(price)} XLM`)
    : `${Math.floor(tenths / 600)}:${(tenths % 600 / 10).toFixed(1).padStart(4, "0")}`;
  $("clock").textContent = text;
  if (next) part(".next").textContent = `Bid on ${next.title}, ${Math.max(0, Math.ceil(Number(next.shows - time()) / 1e9))} s left`;
  $("clock").classList.toggle("soon", !isOver && !!sale && tenths < 100);
  $("clock").classList.toggle("won", now === "over" && isBest());
  // Whoever looks at another tab has to come back in time.
  document.title = now === "showing" && seen.bid && !seen.bid.shown ? `${text} Show your bid` : "Sealed bids";
}

/** The most columns there is room for. */
const COLUMNS = 10;
/** A column for each bid, as high as its deposit. What is sealed is somewhere in it. */
function columns() {
  const { bids, bid, secret, sale } = seen;
  const all = bid && !bids.some((b) => b.isMine) ? [...bids, { address: toBase58(me.address), name: "You", isMine: true, deposit: bid.deposit, amount: undefined }] : bids;
  const least = [...all].sort((a, b) => Number(b.isMine) - Number(a.isMine) || Number(b.deposit - a.deposit))[COLUMNS - 1]?.deposit ?? 0n;
  const some = all.filter((b) => b.isMine || b.deposit >= least).slice(-COLUMNS);
  const most = Number(some.reduce((high, { deposit }) => (deposit > high ? deposit : high), 1n));
  const best = sale?.best?.amount;
  while ($("bids").children.length > some.length) $("bids").lastChild!.remove();
  while ($("bids").children.length < some.length) $("bids").append(document.createElement("li"));
  some.forEach(({ address, name, isMine, deposit, amount }, i) => {
    const column = $("bids").children[i] as HTMLElement;
    const inside = amount ?? (isMine ? secret?.amount : undefined);
    column.className = [isMine && "mine", amount !== undefined && "shown", amount !== undefined && amount === best && "best"].filter(Boolean).join(" ");
    column.style.setProperty("--deposit", String(Number(deposit) / most));
    column.style.setProperty("--amount", String(inside === undefined ? 1 : Number(inside) / Number(deposit)));
    if (!column.firstChild) column.innerHTML = "<i><b></b></i><span></span>";
    column.querySelector("b")!.textContent = amount === undefined ? `≤${xlm(deposit)}` : xlm(amount);
    const whose = column.lastElementChild!;
    if (name) whose.textContent = name;
    else if (whose.querySelector<HTMLElement>("button")?.dataset.player !== address) whose.replaceChildren(nameTag(address));
  });
}

const isBest = () => String(seen.sale?.best?.bidder) === String(me.address);
/** Whether a part of the deposit is lost, as in `refund` in contract/src/lib.rs. */
const isCut = () => !seen.bid?.shown && !!seen.sale?.best && !seen.sale.stalls;
/** What this player has in it, and what that asks of them. */
function mine() {
  const { sale, bid, secret } = seen;
  if (!bid) return "";
  const amount = secret ? `${xlm(secret.amount)} XLM` : "an amount this browser no longer knows";
  const deposit = xlm(bid.deposit), tenth = xlm(bid.deposit / 10n);
  if (sale?.over) {
    if (isCut()) return `You did not show your bid. That costs ${tenth} of your ${deposit} XLM deposit.`;
    return sale.best && !isBest() ? "Someone bid more." : "";
  }
  if (bid.shown) return isBest() ? "" : sale?.best ? `Someone has shown more than your ${amount}.` : "Your bid is on its way.";
  return phase() === "bidding"
    ? `You sealed ${amount}. Come back to show it when the clock runs out. Unshown it does not count, and can cost ${tenth} XLM.`
    : `Show your ${amount} before the clock runs out. Unshown it does not count, and can cost ${tenth} XLM.`;
}

function told() {
  const { sale, bids } = seen;
  const count = bids.length === 1 ? "1 bid is" : `${bids.length || "No"} bids are`;
  const best = sale?.best ? `${xlm(sale.best.amount)} XLM` : undefined;
  switch (phase()) {
    case "looking": return "Looking it up.";
    case "elsewhere": {
      const { over, buyer } = lot()!;
      if (!over) return "It was put up on an earlier session, and cannot be bid on here.";
      return buyer ? "Sold on an earlier session." : "Nobody bought it.";
    }
    case "gone": return "It never reached the session, so nobody could bid.";
    case "coming": return "On its way to the session.";
    case "bidding": return `Bidding is open.${bids.length ? ` ${count} sealed.` : ""}`;
    case "showing": return `Bidding is closed. ${!best ? `${count} sealed, none shown yet.` : isBest() ? `Yours is the highest shown so far: ${best}.` : `The highest shown so far is ${best}.`}`;
    case "ending": return "Time is up.";
    case "late": return "Time is up, but the timer is late. Anyone can end it.";
    default: return !best ? "Nobody bought it." : !isBest() ? "Sold to the highest bid shown."
      : `${lot()!.title} is yours. ${seen.bid ? `You pay ${best} and get back ${xlm(seen.bid.deposit)} XLM` : `You paid ${best}`}.`;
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
  const open = lots.filter(isOpen).length;
  $("open").textContent = open ? String(open) : "";
  $("lots").replaceChildren(...lots.map((l) => {
    const pick = document.createElement("button");
    pick.setAttribute("aria-pressed", String(l.id === chosen));
    const state = document.createElement("b");
    state.textContent = !l.over ? "open" : l.buyer ? `${xlm(l.price)} XLM` : "not sold";
    pick.append(l.title.toString(), " ", state);
    pick.addEventListener("click", () => {
      $("sales").hidePopover();
      choose(l.id);
    });
    const row = document.createElement("li");
    row.append(pick);
    return row;
  }));
}

function choose(id: bigint, isTyping = false) {
  if (id !== chosen) [seen, looked] = [NOTHING, false];
  chosen = id;
  selling = isTyping;
  history.replaceState(null, "", `#${id}`);
  list();
  draw();
  again().catch(console.warn);
}

/** The first other lot that still takes bids. */
async function another() {
  for (const { id, title, auction } of lots.filter((l) => isOpen(l) && l.id !== chosen).slice(0, 5)) {
    const { sale } = await me.look(auction);
    if (sale && !sale.over && time() < sale.shows) return { id, title: title.toString(), shows: sale.shows };
  }
}

/** The newest one where this player still has a deposit. */
async function unfinished() {
  for (const lot of lots.filter((l) => me.has(l.id) && l.operator === flyby.status.operator).slice(0, 5)) {
    if ((await me.look(lot.auction)).bid?.deposit) return lot;
  }
}

async function look(auction: bigint): Promise<Seen> {
  const [found, bids] = await Promise.all([me.look(auction), me.bids(auction, house?.bots)]);
  // All of it went on the price.
  if (found.sale?.over && !found.bid?.deposit) found.bid = undefined;
  return { ...found, bids, secret: found.bid && await me.secret(auction, found.bid.seal) };
}

/** Reads what the session says: the balance and the chosen auction. */
async function read() {
  const id = chosen, auction = elsewhere() ? undefined : lot()?.auction, { mark } = guess;
  const [held, approved, found] = await Promise.all([me.balance(), me.approved(), auction === undefined ? undefined : look(auction)]);
  next = isDone() ? await another() : undefined;
  return { mark, id, held, approved, found };
}

function show({ mark, id, held, approved, found }: Awaited<ReturnType<typeof read>>) {
  // Of a lot chosen since then nothing is known yet, so an older word on it is better than none.
  const old = guess.isOld(mark);
  if (looked && old) return;
  if (!old) balance = held;
  ready = approved && held >= TOKEN;
  if (found && id === chosen) [seen, looked] = [found, true];
  draw();
}

/** Reads what Stellar says. */
async function stellar() {
  const read = await me.lots(pages, chosen ?? linked);
  const changed = JSON.stringify(read.lots, plain) !== JSON.stringify(lots, plain);
  ({ lots, more } = read);
  listed = true;
  if (changed) list();
  if (chosen !== undefined) return;
  const first = lots.find((l) => l.id === linked) ?? await unfinished() ?? lots.find(isOpen) ?? lots.find(({ id }) => me.has(id));
  // The one it waited for can come while something to sell is typed in.
  if (chosen === undefined && first) choose(first.id, $("offer").contains(document.activeElement));
}
const plain = (_: string, value: unknown) => (typeof value === "bigint" ? String(value) : value);
const value = (id: string) => $<HTMLInputElement>(id).value;

const FORM = ["amount", "deposit", "what", "time"];
const off = (id: string) => say(id === "bid" ? "This one takes no bid from you now." : "");
// What concerns a bid that is there already is not pressed again for an account with other keys.
signInFirst(signIn, document, "#start, #sell, #bid, #show, #settle, #refund, #cancel, #out", (id) =>
  ["start", "sell", "bid"].includes(id) ? JSON.stringify({ id, on: String(chosen), form: FORM.map(value) }) : undefined, off);
/** What was pressed before the page started over for whoever signed in. */
async function goOn(wanted: string) {
  const { id, on, form }: { id: string; on: string; form: string[] } = JSON.parse(wanted);
  await stellar();
  await again();
  FORM.forEach((field, i) => { $<HTMLInputElement>(field).value = form[i]!; });
  // A bid is for the lot it was pressed on.
  if (id === "bid" && String(chosen) !== on) off(id);
  else pressAgain($(id), off);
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

/** For who cannot see it on the screen. */
function heard(text: string) {
  $("said").textContent = text;
  return "";
}
async function fund() {
  await me.start(() => {}, () => {}).catch((e) => {
    throw /faucet|session tokens/i.test(e.message) ? new Error("the faucet is empty for now. Try again in a minute") : e;
  });
  await again();
}
on("start", "Stellar takes about 10 seconds.", async () => {
  await fund();
  return heard("Your XLM is here.");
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
  part(".stage").scrollIntoView();
  return "Send bidders this page's address.";
});
on("older", "Looking further back", async () => {
  pages++;
  await stellar();
  return "";
});
/** Shows a change to this player's bid at once, and puts it back if the session refuses. */
async function hoping(now: Pick<Seen, "bid" | "secret">, call: () => Promise<unknown>, cost = 0n) {
  const [was, had] = [seen, balance];
  const hope = seen = { ...seen, ...now }, left = balance -= cost;
  draw();
  await guess.until(call, () => {
    if (seen === hope) seen = was;
    if (balance === left) balance = had;
  }, again);
}
on("bid", "Sealing your bid", async () => {
  // Another lot can be chosen while the money is on its way.
  const { id, auction, title } = lot()!;
  const [amount, deposit] = [typed(value("amount")), typed(value("deposit"))];
  if (!ready) {
    say("The first bid takes about 10 seconds.");
    await fund();
    const { sale } = await me.look(auction);
    if (!sale || sale.over || time() >= sale.shows) return `Bidding on ${title} has closed. Nothing was bid.`;
    say("Sealing your bid");
  }
  const call = () => me.bid({ id, auction }, amount, deposit);
  // One that cannot go through keeps its form in view, and one on another lot is not in view.
  if (chosen !== id || deposit < amount || deposit > balance || deposit < LEAST) await call().then(again);
  else await hoping({ bid: { deposit, shown: false }, secret: { amount } } as Pick<Seen, "bid" | "secret">, call, deposit);
  return chosen === id ? heard("Your bid is sealed.") : `Your bid on ${title} is sealed.`;
});
on("show", "Showing your bid", async () => {
  await hoping({ bid: { ...seen.bid!, shown: true }, secret: seen.secret }, () => me.show(lot()!.auction));
  return heard("Your bid is shown.");
});
on("settle", "Ending the auction", async () => {
  const { auction } = lot()!;
  await me.settle(auction);
  const [{ sale }] = await Promise.all([me.look(auction), again()]);
  return sale?.over ? "The auction is over." : "The sale's timer had stopped, so the sale goes on for the time it lost.";
});
on("refund", "Taking back your deposit", async () => {
  await me.refund(lot()!.auction);
  await again();
  return heard("Your deposit is back.");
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

part(".offer").onclick = () => {
  selling = true;
  draw();
  $("what").focus();
};
part(".back").onclick = () => {
  selling = false;
  draw();
};
part(".next").onclick = () => choose(next!.id);
addEventListener("hashchange", () => location.reload());
setInterval(draw, 250);
setInterval(tick, 50);
setInterval(() => again().catch(console.warn), 3000);
const often = () => stellar().catch(console.warn).finally(() => setTimeout(often, 4000));
often();
$("notice").textContent = "";
draw();
const wanted = signIn.wanted();
if (wanted) goOn(wanted).catch(console.warn);
