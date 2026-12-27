import "./shell.ts";
import { engineAddress, type Flyby, openFlyby } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { Passage } from "./passage.ts";
import { GATEWAY } from "./pulse.ts";

// The way to the page that this one held before.
if (location.hash === "#flight") location.replace("/fly/");

const box = document.querySelector<HTMLElement>(".passage")!;
const view = new Passage(box.querySelector("canvas")!, "horizon", { session: document.getElementById("session")!, stellar: document.getElementById("stellar")! }, () => parseFloat(getComputedStyle(document.querySelector(".pitch .doors")!.parentElement!).paddingLeft));
const still = matchMedia("(prefers-reduced-motion: reduce)");
let seen = true;
new ResizeObserver(() => view.fit()).observe(box);
new IntersectionObserver(([e]) => (seen = e!.isIntersecting)).observe(box);
requestAnimationFrame(function loop(now) {
  // Who wants no motion sees one moment, with all three steps in it.
  if (seen) view.draw(still.matches ? 128 : now / 1000 + 100);
  requestAnimationFrame(loop);
});

const price = document.getElementById("price")!;

/** The price from the session's feed, while it is on the screen. */
async function watchPrice(quiet: Flyby) {
  const feed = quiet.status.feeds[0];
  if (!feed) return;
  const ask = { client: quiet.client, address: engineAddress(feed.engine) };
  const said = new Intl.NumberFormat("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const prices: number[] = [];
  let visible = false;
  let last = { at: 0n, heard: 0 };
  new IntersectionObserver(([e]) => (visible = e!.isIntersecting)).observe(price);
  for (;;) {
    if (visible && !document.hidden) {
      const value = await FlybyFeed.v0_1.quote.view(ask).then((q) => q.value, () => null);
      if (value && value.at !== last.at) last = { at: value.at, heard: performance.now() };
      // Some clocks are off by seconds, and a price that stopped long ago is new to this page.
      const stopped = performance.now() - last.heard > 5000 || Date.now() - Number(last.at / 1_000_000n) > 60_000;
      const now = value && Number(value.price) / 1e8;
      price.textContent = now ? `${feed.name} ${stopped ? "has stopped. It was " : ""}${said.format(now)}${stopped ? "." : ""}` : `${feed.name}: waiting for a price`;
      if (now) drawLine(prices, now);
    }
    await new Promise((done) => setTimeout(done, 400));
  }
}

function drawLine(prices: number[], price: number) {
  prices.push(price);
  if (prices.length > 61) prices.shift();
  const [low, high] = [Math.min(...prices), Math.max(...prices)];
  const points = prices.map((p, i) => `${240 - (prices.length - 1 - i) * 4},${high > low ? 100 - ((p - low) / (high - low)) * 80 : 60}`);
  document.getElementById("line")!.setAttribute("points", points.join(" "));
}

const start = () =>
  openFlyby(GATEWAY, { background: true }).then(
    (flyby) => {
      document.getElementById("alone")!.hidden = !!flyby.status.council;
      watchPrice(flyby).catch((e) => {
        console.warn("No price:", e);
        price.textContent = "";
      });
    },
    () => {
      price.textContent = "";
      setTimeout(start, 3000);
    },
  );
void start();
