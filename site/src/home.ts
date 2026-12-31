import "./council-now.ts";
import "./shell.ts";
import "./clips.ts";
import { engineAddress, type Flyby, openFlyby } from "@flyby/sdk";
import { FlybyFeed } from "@flyby/sdk/bindings/flyby_feed.ts";
import { lately } from "../../engine/apps/lately.ts";
import { line, SPAN } from "./motion.ts";
import { Passage } from "./passage.ts";
import { GATEWAY } from "./pulse.ts";
import { still } from "./still.ts";

// The way to the page that this one held before.
if (location.hash === "#flight") location.replace("/fly/");

const box = document.querySelector<HTMLElement>(".passage")!;
// The names stand closer in on a low screen, where the horizon is higher, so that both are in sight.
const view = new Passage(box, () => Math.max(parseFloat(getComputedStyle(document.querySelector(".pitch")!).paddingLeft), (innerWidth - 1040) / 2, innerWidth > 832 && innerHeight <= 800 ? innerWidth * 0.19 : 0));
let seen = true;
new ResizeObserver(() => view.fit()).observe(box);
new IntersectionObserver(([e]) => (seen = e!.isIntersecting)).observe(box);
requestAnimationFrame(function loop(now) {
  // Who wants no motion sees one moment, with all three steps in it.
  if (seen) view.draw(still.matches ? 128 : now / 1000 + 100);
  requestAnimationFrame(loop);
});

const pause = document.getElementById("pause")!;
pause.onclick = () => {
  still.isPaused = !still.isPaused;
  pause.textContent = still.isPaused ? "Play" : "Pause";
  pause.className = still.isPaused ? "paused" : "";
};

const price = document.getElementById("price")!;

/** Without a session it says what else is true. */
const noPrice = () => {
  price.className = "";
  price.textContent = "Your contract can read Bitcoin's price and XLM's.";
};

/** The price from the session's feed, while it is on the screen. */
async function watchPrice(quiet: Flyby) {
  const feed = quiet.status.feeds[0];
  if (!feed) return noPrice();
  price.className = "live";
  const ask = { client: quiet.client, address: engineAddress(feed.engine) };
  const said = new Intl.NumberFormat("en", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  let visible = false;
  let last = { value: null as { at: bigint; price: bigint } | null, at: 0n, heard: 0 };
  let [asked, polled] = [-Infinity, -Infinity];
  // A little before it is seen, so that the line is there by then.
  new IntersectionObserver(([e]) => (visible = e!.isIntersecting), { rootMargin: "100% 0px" }).observe(price);
  // Pause stops the figure together with the line above it, once that is there.
  const rests = () => still.isPaused && line.isWhole;
  for (;;) {
    if (visible && !document.hidden && !rests()) {
      if (performance.now() - polled > 5000) [line.marks, line.isWhole, asked] = [[], false, -Infinity];
      polled = performance.now();
      const value = await FlybyFeed.v0_1.quote.view(ask).then((q) => q.value, () => last.value);
      if (rests()) continue;
      if (value && value.at !== last.at) last = { value, at: value.at, heard: performance.now() };
      // Some clocks are off by seconds, and a price that stopped long ago is new to this page.
      const stopped = performance.now() - last.heard > 5000 || Date.now() - Number(last.at / 1_000_000n) > 60_000;
      const now = value && Number(value.price) / 1e8;
      price.textContent = now ? `${feed.name} ${stopped ? "has stopped. It was " : ""}${said.format(now)}${stopped ? "." : ""}` : `${feed.name}: waiting for a price`;
      if (now) {
        const at = Number(value.at / 1_000_000n);
        line.isStopped = stopped;
        line.skew = Math.max(line.skew, at - performance.now());
        if (line.marks.at(-1)?.at !== at) line.marks.push({ at, price: now });
        while (line.marks[1] && line.marks[1].at < at - SPAN - 5000) line.marks.shift();
        if (!line.isWhole && performance.now() - asked > 15_000) {
          asked = performance.now();
          const past = await lately(quiet.client, ask.address, at, SPAN / 1000 + 3, 3).catch(() => []);
          line.marks.unshift(...past.filter((m) => m.at < line.marks[0]!.at));
        }
        // Until it is known all the way across, only the figure is shown.
        line.isWhole ||= line.marks[0]!.at < at - SPAN + 3000;
      }
    }
    await new Promise((done) => setTimeout(done, 400));
  }
}

const start = () =>
  openFlyby(GATEWAY, { background: true }).then(
    (flyby) => {
      watchPrice(flyby).catch((e) => {
        console.warn("No price:", e);
        noPrice();
      });
    },
    () => {
      noPrice();
      setTimeout(start, 3000);
    },
  );
void start();
