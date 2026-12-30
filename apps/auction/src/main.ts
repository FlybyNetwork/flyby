import { engineAddress, TOKEN } from "@flyby/sdk";
import { toBase58 } from "@thruputchain/client";
import { flyby_engine } from "@flyby/sdk/bindings/flyby_feed.ts";
import { $, buttons, guesses, whyNot } from "../../buttons.ts";
import { onlyCloses } from "../../keypad.ts";
import { sessionClock } from "../../clock.ts";
import { pressAgain, signInFirst } from "../../first.ts";
import { join } from "../../join.ts";
import { Told, typed, xlm } from "../../money.ts";
import { nameTag } from "../../names.ts";
import { startMoney } from "../../panel.ts";
import { notRefused } from "../../passkey.ts";
import { ended, unsure } from "../../send.ts";
import { pageOf, startSignIn } from "../../signin.ts";
import { CONFIRM, payable } from "../../trust.ts";
import { Bidder, FORFEIT, LEAST, MOST_BIDS, NAME, opensAlone, type Owner } from "./bidder.ts";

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
/** Whether the linked lot was looked for in vain. */
let isLost = false;
type Seen = Awaited<ReturnType<Bidder["look"]>> & {
  bids: Awaited<ReturnType<Bidder["bids"]>>;
  /** What this browser sealed. */
  secret: Awaited<ReturnType<Bidder["secret"]>>;
};
const NOTHING: Seen = { sale: undefined, bid: undefined, reader: undefined, secret: undefined, bids: [] };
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
  line: "What you win or sell goes to this account.",
  arrival: async () => (await joined, me.arrival(part(".money"))),
  network: async () => (await joined).flyby.status.network,
  button: $("account"),
  keeps: "Your test XLM and your bids are kept by this browser. Withdraw before you clear its data.",
  stays: () => (seen.bid ? "a sealed bid" : undefined),
});
const { flyby, contracts } = await joined;
/** Our own program that keeps something for sale, and its bots, if it runs. */
const house = await fetch("/house.json", { cache: "no-store" }).then((answer) => answer.json())
  .then((of: { app: string; seller: string; bots: string[] }) => (of.app === contracts.app ? of : undefined), () => undefined);
const me = new Bidder(flyby, contracts);

/** Where Stellar shows the contract with every lot and who bought it, if this is the testnet. */
const record = flyby.status.network.passphrase.startsWith("Test") ? pageOf(contracts.home) : "";
for (const id of ["contract", "record"]) $<HTMLAnchorElement>(id).href = record;
$("contract").hidden = !record;

const lot = () => lots.find((l) => l.id === chosen);
/** Whether it went to a session before this one, where its number now is another sale's. */
const elsewhere = () => !!lot() && lot()!.operator !== flyby.status.operator;
const isOpen = (l: Lot) => !l.over && l.operator === flyby.status.operator;
/** The player asked for the form to sell with. */
let selling = false;
/** Another one to bid on, once the chosen one is over. */
let next: { id: bigint; auction: bigint; title: string; least: bigint; top: bigint; ends: bigint } | undefined;
/** What was typed for a lot that closed before the bid was in. The next lot can have it. */
let missed: bigint | undefined;
/** Whether there is nothing more for this player to do with the chosen one. */
const isDone = () => listed && (!lot() || ["over", "gone", "elsewhere"].includes(phase()));
/** Whether a lot takes no bid of this player's any more, though bidding is open. */
const isFull = ({ sale, bid, bids }: Seen) => !!sale && !sale.over && !bid && bids.length >= MOST_BIDS;
/** Where the chosen auction is. A lot reaches the session some seconds after it is put up. */
function phase() {
  const { sale } = seen;
  if (elsewhere()) return "elsewhere";
  if (!sale) return !lot()?.over ? "coming" : looked ? "gone" : "looking";
  if (!sale.over) return time() < sale.ends ? "bidding" : "opening";
  return turned() < opened().length ? "opening" : "over";
}

/** The opened bids, lowest first. */
const opened = () => seen.bids.flatMap(({ amount }) => amount ?? []).sort((a, b) => Number(a - b));
/** When the bids of a lot began to open before this player's eyes. */
let opening: { id: bigint; at: number } | undefined;
/** How many of them have been turned over by now: one after the other, though the session opens them all at once. */
function turned() {
  const all = opened().length;
  if (!opening || opening.id !== chosen) return all;
  const passed = performance.now() - opening.at - 400;
  return passed < 0 ? 0 : Math.min(all, 1 + Math.floor(passed / Math.min(600, 1600 / Math.max(1, seen.bids.length - 1))));
}

const { on, say, draw } = buttons(() => {
  const now = lot() && phase();
  return [
    ...(ready ? [] : ["start"]),
    "sell",
    ...(signIn.who ? ["out"] : []),
    ...(more ? ["older"] : []),
    ...(now === "bidding" && !seen.bid && !isFull(seen) ? ["bid"] : []),
    ...(next ? ["next"] : []),
    ...(now === "bidding" && me.isSeller(lot()!) ? ["cancel"] : []),
  ];
}, () => {
  $("balance").textContent = xlm(balance);
  part(".money").hidden = !signIn.who;
  $("none").hidden = lots.length > 0;
  $("older").hidden = !more;
  $("start").hidden = ready || !signIn.who || !!coming;
  $("out").hidden = !signIn.who;
  const open = lot();
  const now = open && phase();
  if (now === "over" && !document.hidden) me.see(open!.id);
  $("terms").hidden = $("bid").hidden = now !== "bidding" || !!seen.bid || isFull(seen);
  $("cancel").hidden = !open || !me.isSeller(open) || now !== "bidding";
  // Without our program there may be nothing else to bid on for long.
  const offers = selling || (isDone() && !next && !house);
  $("offer").hidden = !offers;
  $("yours").hidden = offers;
  part(".back").hidden = !selling;
  $("next").hidden = selling || !(next || (house && lot() && (isDone() || missed)));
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
  $("lowest").textContent = xlm(open.least);
  $("top").textContent = $("aside").textContent = xlm(open.top);
  $("forfeit").textContent = xlm(open.least / FORFEIT);
  // Less than a hundredth is not worth a word.
  $("false").hidden = open.least / FORFEIT < TOKEN / 100n;
  $("phase").textContent = told();
  $("mine").textContent = mine();
  // Stellar has it some seconds after the session.
  $("record").textContent = `Lot ${open.id} in the contract on Stellar`;
  $("record").hidden = !record || !open.over || !["over", "elsewhere"].includes(now!);
  document.body.dataset.phase = now;
  for (const step of document.querySelectorAll<HTMLElement>(".steps li")) {
    if (step.dataset.phase === now) step.setAttribute("aria-current", "step");
    else step.removeAttribute("aria-current");
  }
  columns();
  tick();
}, {
  AlreadyBid: "You have a bid on this one already.",
  NotHere: "This sale isn't on the session any more. Pick another one.",
  WrongTime: "Bidding on this one has closed. Pick another one.",
});

/** The time on the session, as its contract counts it. */
const time = () => BigInt(Math.floor(clock.now())) * 1_000_000n;
const seconds = (until: bigint) => Math.max(0, Math.ceil(Number(until - time()) / 1e9));

/** How many bids were turned over when the page was last drawn. */
let drawn = 0;
/** The clock. Then the highest bid opened so far, and in the end what it was sold for. */
function tick() {
  if (turned() !== drawn) {
    drawn = turned();
    return draw();
  }
  const now = lot() && phase();
  if (now) announce();
  const { sale } = seen;
  const tenths = !sale ? 0 : Math.max(0, Math.ceil(Number(sale.ends - time()) / 1e8));
  part(".steps li").style.setProperty("--done", sale ? String(1 - Math.min(1, tenths / 600)) : "0");
  const price = now === "opening" ? opened()[drawn - 1] : sale?.over ? sale.best?.amount : lot()?.buyer ? lot()!.price : undefined;
  $("clock").textContent = !now || now === "looking" || now === "coming" ? "–:––"
    : now === "bidding" ? `${Math.floor(tenths / 600)}:${(tenths % 600 / 10).toFixed(1).padStart(4, "0")}`
    : now === "over" && isBest() ? "You won"
    : price !== undefined ? `${xlm(price)} XLM` : now === "opening" ? "0:00.0" : "Not sold";
  $("next").textContent = !next ? "Something else is up in a few seconds" : `${missed ? `Seal ${xlm(fitting(next))} XLM on` : "Bid on"} ${next.title}, ${seconds(next.ends)} s left`;
  $("clock").classList.toggle("soon", now === "bidding" && tenths < 100);
  $("clock").classList.toggle("won", now === "over" && isBest());
}
/** What was typed for the lot before, or else the least or the most that this one takes, to the last place that is shown. */
const fitting = ({ least, top }: Pick<Lot, "least" | "top">) => (missed! < least ? least : missed! < top ? missed! : top - (top % (TOKEN / 100n)));

/** The most columns there is room for. */
const COLUMNS = 10;
/** A column for each bid, all alike while they are sealed. An opened one drops to its amount. */
function columns() {
  const { bids, bid, secret, sale } = seen;
  const all: Pick<typeof bids[number], "address" | "name" | "isMine" | "amount">[] = bids.filter((b) => b.isMine || !b.isBack);
  if (bid && !all.some((b) => b.isMine)) all.push({ address: "", name: "You", isMine: true, amount: undefined });
  const [turns, count] = [opened(), turned()];
  const best = sale?.best && toBase58(sale.best.bidder);
  /** Of two alike, the first to be sealed counts as the higher. */
  const rank = (amount: bigint) => turns.lastIndexOf(amount);
  const some = all.length <= COLUMNS ? all : all.filter((b) => b.isMine || (!!best && b.address === best))
    .concat(all.filter((b) => !b.isMine && (!best || b.address !== best))).slice(0, COLUMNS);
  while ($("bids").children.length > some.length) $("bids").lastChild!.remove();
  while ($("bids").children.length < some.length) $("bids").append(document.createElement("li"));
  some.forEach(({ address, name, isMine, amount }, i) => {
    const column = $("bids").children[i] as HTMLElement;
    const isShown = amount !== undefined && rank(amount) < count;
    const inside = isShown ? amount : isMine ? secret?.amount : undefined;
    column.className = [isMine && "mine", isShown && "shown", isShown && phase() === "over" && address === best && "best"].filter(Boolean).join(" ");
    column.style.setProperty("--amount", inside === undefined ? "1" : String(Number(inside) / Number(lot()!.top)));
    if (!column.firstChild) column.innerHTML = "<i><b></b></i><span></span>";
    column.querySelector("b")!.textContent = inside === undefined ? "?" : xlm(inside);
    const whose = column.lastChild as HTMLElement;
    if (name) whose.textContent = name;
    else if (whose.querySelector<HTMLElement>("button")?.dataset.player !== address) whose.replaceChildren(nameTag(address));
  });
}

const isBest = () => String(seen.sale?.best?.bidder) === String(me.address);
/** What this player has in it. */
function mine() {
  const { bid, secret, bids, reader } = seen;
  const own = bids.find(({ isMine }) => isMine);
  if (!bid && !own) return "";
  const top = xlm(lot()!.top);
  if (phase() === "over") {
    if (isBest()) return "";
    if (own?.amount !== undefined) return `You bid ${xlm(own.amount)} XLM. The ${top} XLM you set aside is back.`;
    // Of a sale from long ago, what became of it may be too far back to look up.
    if (own?.kept) return `Our program found no real bid in yours, so the seller keeps ${xlm(own.kept)} XLM. The other ${xlm(lot()!.top - own.kept)} XLM you set aside are back.`;
    return `${own?.isBack ? "Your bid wasn't opened. " : ""}The ${top} XLM you set aside is back.`;
  }
  // Once it is open the session has it no more.
  if (!bid || !["bidding", "opening"].includes(phase()) || (phase() === "opening" && opensAlone(reader, secret, time()))) return "";
  // The session does not have it yet.
  if (bid.at === 0n) return "Sealing your bid. Stay a moment.";
  if (opensAlone(reader, secret, time())) return `You sealed ${secret ? `${xlm(secret.amount)} XLM` : "a bid"}. It opens by itself, even if you leave.`;
  return secret ? `You sealed ${xlm(secret.amount)} XLM. Keep this page open and in front: it has to open your bid.`
    : "You sealed a bid in another browser, and only that one can open it now. Open this page there and keep it in front.";
}

function told() {
  const { sale, bids } = seen;
  const best = sale?.best?.amount ?? 0n, back = lot()!.top - best;
  switch (phase()) {
    case "looking": return "Looking it up.";
    case "elsewhere": {
      const { over, buyer } = lot()!;
      if (!over) return "This sale was on an earlier session, so you can't bid on it here.";
      return buyer ? "Sold on an earlier session." : "Nobody bought it.";
    }
    case "gone": return "It never reached the session, so nobody could bid.";
    case "coming": return "On its way to the session.";
    case "bidding": return isFull(seen) ? "It has as many bids as it can take." : `Other bidders can't see your bid until the clock runs out. ${seen.reader ? "Our program can. " : ""}Then all bids open, and the highest buys.`;
    case "opening":
      return time() < sale!.ends + 7_000_000_000n || sale!.over ? "The bids open, the lowest first."
        : `${opened().length} of ${bids.length} bids are open. The others have ${seconds(sale!.closes)} s left.`;
    default:
      if (sale?.is_off) return "It was called off.";
      if (!sale?.best && !bids.length) return "Nobody bid on it.";
      // Each was sealed long before it could be opened, so its seal goes first.
      const old = bids.some(({ seal, amount, isBack }) => !seal && amount === undefined && !isBack) ? " The bids are from too long ago for this session to show." : "";
      if (!sale?.best) return `No bid was opened.${old}`;
      return !isBest() ? `Sold to the highest bid.${old}` : `${lot()!.title} is yours. You pay ${xlm(best)} XLM${back ? `, and ${xlm(back)} came back` : ""}.${old}`;
  }
}

let announced = "";
/** Seconds before the end at which a listener hears once more how long is left. */
const LAST = 15;
/** Says each phase once, as the text on the page changes every second. The clock is for the eye only, so this also says how long is left. */
function announce() {
  // By the device's own clock it could be more than is left.
  if (phase() === "bidding" && !clock.isSet) return void clock.told();
  const left = phase() === "bidding" ? seconds(seen.sale!.ends) : 0;
  const now = `${chosen} ${phase()}${left && left <= LAST ? " last" : ""}`;
  if (now === announced) return;
  const isSaid = announced === `${chosen} bidding`;
  announced = now;
  const time = !left ? "" : left < 120 ? `${left} seconds left to bid.` : `${Math.floor(left / 60)} minutes left to bid.`;
  $("said").textContent = isSaid && time ? time : `${time} ${told()} ${phase() === "over" ? mine() : ""}`.trim();
  // What to do next is of no use any more.
  if (phase() === "over" && !missed && !isLost) say("");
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
  if (id !== chosen) [seen, looked, next, missed] = [NOTHING, false, undefined, undefined];
  chosen = id;
  clearWrong();
  selling = isTyping;
  history.replaceState(null, "", `#${id}`);
  list();
  draw();
  again().catch(console.warn);
}

/** The first other lot that still takes bids. */
async function another() {
  for (const { id, title, auction, least, top } of lots.filter((l) => isOpen(l) && l.id !== chosen).slice(0, 5)) {
    const { sale, bid } = await me.look(auction);
    if (sale && !sale.over && !bid && seconds(sale.ends) > 2 && !(await me.isFull(auction))) return { id, auction, least, top, title: title.toString(), ends: sale.ends };
  }
}

/** The newest one this player is still in, or that ended lately, or whose end they have not seen. */
async function unfinished() {
  for (const lot of lots.filter((l) => me.has(l.id) && l.operator === flyby.status.operator).slice(0, 5)) {
    const { sale, bid } = await me.look(lot.auction);
    if (bid || (sale && (!me.hasSeen(lot.id) || time() < sale.ends + 600_000_000_000n))) return lot;
  }
}

async function look(auction: bigint): Promise<Seen> {
  const sale = me.look(auction);
  // The bids of a sale that is known to be over are read once and kept.
  if (lot()?.over) await sale;
  const [found, bids] = await Promise.all([sale, me.bids(auction, house?.bots)]);
  return { ...found, bids, secret: await me.secret(auction, found.bid?.seal ?? bids.find(({ isMine }) => isMine)?.seal) };
}

/** Reads what the session says: the balance and the chosen auction. */
async function read() {
  const id = chosen, auction = elsewhere() ? undefined : lot()?.auction, { mark } = guess;
  const [held, approved, found] = await Promise.all([me.balance(), me.approved(), auction === undefined ? undefined : look(auction)]);
  next = isDone() || missed || (found && isFull(found)) ? await another() : undefined;
  return { mark, id, held, approved, found };
}

let suggested = "";
const fill = (amount: bigint) => { $<HTMLInputElement>("amount").value = suggested = xlm(amount).replaceAll(",", ""); };
/** Fills in a bid, unless the player typed one. */
function suggest(amount: bigint) {
  if (!value("amount") || value("amount") === suggested) fill(amount);
}
/** The bid that is on its way, and the lot it is for. */
let sealing: { id: bigint; amount: bigint } | undefined;
/** What is signed is what they pressed, so these fields can't be changed until that has ended. */
async function locked<T>(fields: string[], work: () => Promise<T>) {
  for (const id of fields) $(id).inert = true;
  try {
    return await work();
  } finally {
    for (const id of fields) $(id).inert = false;
  }
}

function show({ mark, id, held, approved, found }: Awaited<ReturnType<typeof read>>) {
  // Of a lot chosen since then nothing is known yet, so an older word on it is better than none.
  const old = guess.isOld(mark);
  if (looked && old) return;
  if (!old) balance = held;
  ready = approved && held >= TOKEN;
  if (found && id === chosen) {
    // Whoever comes later sees what came of it at once.
    if (looked && !seen.sale?.over && !opened().length && found.bids.some(({ amount }) => amount !== undefined)) opening = { id: id!, at: performance.now() };
    else if (!looked) suggest(sealing?.id === id ? sealing!.amount : lot()!.top / 2n > lot()!.least ? lot()!.top / 2n : lot()!.least);
    [seen, looked] = [found, true];
  }
  draw();
}

/** Reads what Stellar says. */
async function stellar() {
  const read = await me.lots(pages, chosen ?? linked);
  const isFound = read.lots.some((l) => l.id === linked);
  const isThere = linked === undefined || chosen !== undefined || isFound;
  // One that was just put up can take a moment to be there.
  if (!isThere && !isLost) return void (isLost = true);
  if (isFound) isLost = false;
  const changed = JSON.stringify(read.lots, plain) !== JSON.stringify(lots, plain);
  ({ lots, more } = read);
  listed = true;
  if (changed) list();
  if (chosen !== undefined) return;
  const first = lots.find((l) => l.id === linked) ?? await unfinished() ?? lots.find(isOpen) ?? lots.find(({ id }) => me.has(id));
  // The one it waited for can come while something to sell is typed in.
  if (chosen !== undefined) return;
  if (!isThere) say(`There's no lot ${linked}.${first && isOpen(first) ? " This one is open now." : ""}`);
  if (first) choose(first.id, $("offer").contains(document.activeElement));
}
const plain = (_: string, value: unknown) => (typeof value === "bigint" ? String(value) : value);
const value = (id: string) => $<HTMLInputElement>(id).value;

/** How many wait for the first money. */
let coming = 0;
const here = async (money: Promise<void>) => {
  coming++;
  try {
    await money;
    await again();
  } finally {
    coming--;
  }
};

const FORM = ["amount", "what", "lowest-price", "price", "time"];
/** Offers what was typed for a lot that takes it no more to the next one, if it is an amount. */
function miss(amount: bigint | undefined, title: string, hasRoom = true) {
  missed = amount;
  again().catch(console.warn);
  return hasRoom ? `Bidding on ${title} closed before your bid was in.` : `${title} has as many bids as it can take.`;
}
/** What the page says is wrong with what was typed, until that changes. */
let wrong = "";
function checked<T>(typed: () => T) {
  try {
    return typed();
  } catch (e) {
    wrong = whyNot(e);
    throw e;
  }
}
function clearWrong() {
  if (wrong && $("notice").textContent === wrong) say("");
  wrong = "";
}
/** What was typed as a bid on a lot, if it can be one. */
const bidOn = ({ least, top }: Pick<Lot, "least" | "top">) => checked(() => {
  const amount = amountIn("amount");
  if (amount < least) throw new Told(`Bids here start at ${xlm(least)} XLM.`);
  if (amount > top) throw new Told(`Bids here go up to ${xlm(top)} XLM.`);
  return amount;
});
/** What was typed to sell, if it can be sold. */
const offer = () => checked(() => {
  const [title, length] = [value("what").trim(), Number(value("time"))];
  if (!title) throw new Told("Say what it is first.");
  if (new TextEncoder().encode(title).length > 80) throw new Told("That name is too long.");
  const [least, top] = [amountIn("lowest-price"), amountIn("price")];
  if (top < LEAST) throw new Told("The top price has to be 1 XLM or more.");
  if (least > top) throw new Told("The lowest price can't be above the top price.");
  return { title, least, top, length };
});
/** Says what is wrong with what was typed. */
function isRight(id: string) {
  try {
    if (id === "bid" && lot()) bidOn(lot()!);
    if (id === "sell") offer();
    return true;
  } catch (e) {
    say(whyNot(e));
    return false;
  }
}
const off = (id: string) => say(id !== "bid" || !lot() ? "" : seen.bid ? "You have a bid on this one already." : miss(offered(), lot()!.title.toString(), phase() !== "bidding" || !isFull(seen)));
signInFirst(signIn, document, "#sell, #bid, #next, #cancel", (id) =>
  ["sell", "bid"].includes(id) ? JSON.stringify({ id, on: String(chosen), form: FORM.map(value) }) : undefined, off, isRight);
/** Whoever is signed in finds the money there before the first bid. */
const prepare = () => signIn.who && again().then(() => (ready ? undefined : here(signIn.money(say)))).catch(console.warn);
signIn.onChange(prepare);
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
  return work(seller);
}

/** For who cannot see it on the screen. */
function heard(text: string) {
  $("said").textContent = text;
  return "";
}
on("start", "Getting you 100 XLM", async () => {
  await here(signIn.moneyAgain(say));
  return heard("Your XLM is here.");
});
const { open, sure: isTheirs } = startMoney({ flyby, me, signIn, name: "auction", coins: ["XLM"], say, changed: () => void again().catch(console.warn), inPlay: () => (seen.bid ? "What you set aside for your sealed bid isn't counted here." : "") });
$("out").onclick = () => void open();
/** An amount somebody typed. */
const amountIn = (id: string) => typed(value(id), 2);
/** The same, or nothing if it is none. */
function offered() {
  try {
    return amountIn("amount");
  } catch {}
}
on("sell", "Putting it up for sale on Stellar", async () => {
  const what = offer();
  const id = await locked(FORM.slice(1), () => asSeller((seller) => me.sell(seller, what)));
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
const sealBid = (to: Parameters<typeof place>[0], amount: bigint) => {
  sealing = { id: to.id, amount };
  return locked(["amount"], () => place(to, amount)).finally(() => { sealing = undefined; });
};
/** Seals a bid on a lot, whichever is chosen by the time that the money is there. */
async function place({ id, auction, title, top }: Pick<Lot, "id" | "auction" | "title" | "top">, amount: bigint) {
  // What they win is this account's on Stellar.
  notRefused(signIn.who?.address);
  if (!ready) {
    await here(signIn.moneyAgain(say));
    say("Sealing your bid");
  }
  // Another app of ours may have said who is signed in, and no wallet or passkey is asked for a bid. The rest is read after it.
  if (signIn.who) await isTheirs("If you win, the lot goes to this account on Stellar.");
  await signIn.who?.seenLately?.(() => say(`${CONFIRM}.`));
  const { sale } = await me.look(auction);
  if (!sale || sale.over || time() >= sale.ends) return miss(amount, title.toString());
  if (balance < top) return `Every bidder sets the top price of ${xlm(top)} XLM aside, and you have ${xlm(balance)}. Pick one with a lower top price.`;
  // An app may have refused the account while the money came.
  notRefused(signIn.who?.address);
  const call = () => me.bid({ id, auction }, amount);
  try {
    if (chosen === id && looked) {
      // Shown at once, and put back if the session refuses.
      const [was, had] = [seen, balance];
      const hope = seen = { ...seen, bid: { at: 0n }, secret: { amount, key: seen.reader?.key ?? new Uint8Array() } } as unknown as Seen, left = balance -= top;
      // The line about the bid says it now.
      say("");
      draw();
      await guess.until(call, () => {
        if (seen === hope) seen = was;
        if (balance === left) balance = had;
      }, again);
    } else await call().then(again);
  } catch (e) {
    // By the session's clock, which can be a little ahead of this one.
    if (/WrongTime|NotHere/.test((e as Error).message)) return miss(amount, title.toString());
    if (/Full/.test((e as Error).message)) return miss(amount, title.toString(), false);
    throw e;
  }
  missed = undefined;
  return chosen === id ? heard("Your bid is sealed.") : `Your bid on ${title} is sealed.`;
}
on("bid", "Sealing your bid", () => sealBid(lot()!, bidOn(lot()!)));
on("next", "", async () => {
  const [to, amount] = [next!, missed && fitting(next!)];
  choose(to.id);
  if (!amount) return "";
  // The one on the button, and no longer what was typed for the lot before.
  fill(amount);
  say("Sealing your bid");
  return sealBid(to, amount);
});
on("cancel", "Asking Stellar to call it off", async () => {
  const { id, auction } = lot()!;
  await asSeller((seller) => me.cancel(seller, id));
  say("Stellar has your request. Waiting for the session to act on it.");
  const sale = await ended(async () => (await me.look(auction)).sale);
  if (!sale) return "Stellar has your request, but the session hasn't acted on it. Until it does, the sale goes on.";
  await again();
  if (sale.is_off) return "It's called off, and every bidder gets their money back, less a tenth of the lowest price for a bid that was empty.";
  return `Too late to call it off: ${sale.best ? `it was sold for ${xlm(sale.best.amount)} XLM` : "bidding ended"} first.`;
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
    // Also while the page is hidden, where a browser holds up its timers.
    tend();
    return ours;
  },
});

/** When this player's lots need another look, by the session's clock, or nothing if they need none now. */
const looks = new Map<bigint, bigint | undefined>();
const TICK_MS = 250;
/** Opens this player's bids and ends their sales, if nobody else does. No lot waits for another. */
function tend() {
  if (!signIn.who) return;
  for (const { id, auction } of lots.filter((l) => me.has(l.id) && isOpen(l))) {
    if (looks.has(id) && (looks.get(id) ?? Infinity) > time()) continue;
    // Nothing until it is done.
    looks.set(id, undefined);
    void me.tend(auction).catch((e) => (console.warn(e), time() + 1_000_000_000n)).then((next) => {
      looks.set(id, next);
      if (next !== undefined) setTimeout(tend, Math.max(TICK_MS, Number(next - time()) / 1e6));
    });
  }
}
document.addEventListener("visibilitychange", tend);

part(".offer").onclick = () => {
  selling = true;
  draw();
  $("what").focus();
};
part(".back").onclick = () => {
  selling = false;
  draw();
  part(".offer").focus();
};
for (const id of FORM) $(id).addEventListener("input", clearWrong);
onlyCloses($("amount"), $("what"), $("lowest-price"), $("price"));
addEventListener("hashchange", () => location.reload());
setInterval(draw, 250);
setInterval(tick, 50);
setInterval(tend, TICK_MS);
setInterval(() => again().catch(console.warn), 3000);
const often = () => stellar().catch(console.warn).finally(() => setTimeout(often, 4000));
often();
$("notice").textContent = "";
draw();
const wanted = signIn.wanted();
if (wanted) goOn(wanted).catch(console.warn);
else prepare();
