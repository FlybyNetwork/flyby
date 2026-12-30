// Taps a square a second on Tapline's page in a real Chrome, and prints what the page said of each: how long it took until the tap
// was in a block and until its odds were fixed, or why it was not taken. It signs in first, with a passkey that this Chrome only pretends to have.
// Usage: node evidence/taps.mjs [page] [taps] [rules] [size]
// Needs Chrome, and `npm install playwright-core` in this folder or one above it. Each run makes an account on Stellar's test
// network and takes test dollars from the faucet.
// `rules` is for a site that is not public yet, as Chrome's --host-resolver-rules takes them: "MAP example.com 127.0.0.1:8443". "" is none.
// `size` is a phone's, such as 390x844: it taps with a finger, and once more with the line cut, and fails if a tap has no end on the page
// within two seconds.
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright-core";

const [url = "http://localhost:5173/", taps = "40", rules, size] = process.argv.slice(2);
const [width, height] = (size ?? "1440x900").split("x").map(Number);
/** An answer after this long is none. */
const MOST_MS = size ? 2000 : 1000;
const args = rules ? [`--host-resolver-rules=${rules}`, "--ignore-certificate-errors", "--proxy-server=direct://", "--disable-features=LocalNetworkAccessChecks"] : [];
const browser = await chromium.launch({ channel: "chrome", args });
const page = await browser.newPage({ viewport: { width, height }, isMobile: !!size, hasTouch: !!size });
const devtools = await page.context().newCDPSession(page);
await devtools.send("WebAuthn.enable");
await devtools.send("WebAuthn.addVirtualAuthenticator", {
  options: { protocol: "ctap2", transport: "internal", hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true },
});
await page.goto(url);
await page.locator("#account").click();
await page.getByText("Create New Passkey Wallet").click();
await page.waitForFunction(() => /^\$1,0/.test(document.querySelector("#balance b").textContent), undefined, { timeout: 90_000 });
// The box closes by itself. Where a page asks for a name first, any will do.
await page.waitForFunction(() => {
  [...document.querySelectorAll("dialog[open] button")].find(({ textContent }) => textContent.startsWith("Keep "))?.click();
  return !document.querySelector("dialog[open]");
}, undefined, { timeout: 30_000 });
// None are sold for a moment after a rest.
await page.waitForFunction(() => !document.getElementById("closed").textContent, undefined, { timeout: 150_000 });
await page.evaluate(() => {
  window.said = [];
  const hear = (id, take) => new MutationObserver(() => take(document.getElementById(id).textContent)).observe(document.getElementById(id), { childList: true, characterData: true, subtree: true });
  hear("speed", (text) => window.said.push({ ms: text.match(/\d+(?= ms)/g)?.map(Number) }));
  hear("notice", (text) => text && window.said.push({ why: text }));
  hear("closed", (text) => text && window.said.push({ why: text }));
  hear("said", (text) => /stake back/.test(text) && window.said.push({ why: text.replace(/[\d.]+ times/, "some times") }));
});
const box = await page.locator("#chart").boundingBox();
const each = [];
const NOTHING = `No answer within ${MOST_MS / 1000} s`;
for (let i = 0; i < Number(taps); i++) {
  const before = await page.evaluate(() => window.said.length);
  await page[size ? "touchscreen" : "mouse"][size ? "tap" : "click"](box.x + box.width * 0.78, box.y + box.height * (0.5 + 0.145 * ((i % 5) - 2)));
  await new Promise((done) => setTimeout(done, MOST_MS));
  const said = await page.evaluate((from) => window.said.slice(from), before);
  each.push(said.find(({ ms }) => ms) ?? said[0] ?? { why: NOTHING });
}
if (size) {
  await page.context().setOffline(true);
  await page.touchscreen.tap(box.x + box.width * 0.78, box.y + box.height * 0.5);
  await new Promise((done) => setTimeout(done, MOST_MS + 200));
  // What a square says stands on the drawn board.
  const picture = join(tmpdir(), "cut.png");
  await page.screenshot({ path: picture });
  console.log(`With the line cut, two seconds after a tap: see ${picture}. The page says:`, await page.evaluate(() => document.getElementById("notice").textContent));
}
await browser.close();
const ms = each.flatMap((one) => (one.ms ? [one.ms] : []));
console.log("each confirmed one, in ms until it was in a block and until its odds were fixed:", ...ms.map((both) => both.join("/")));
const reasons = Map.groupBy(each.filter((one) => !one.ms), ({ why }) => why.replace(/\d+ s\b/, "some seconds"));
for (const [why, clicks] of reasons) console.log(`${clicks.length} not: ${why}`);
console.log(`${taps} clicks, ${ms.length} confirmed`);
for (const [i, what] of ["in a block", "odds fixed"].entries()) {
  const each = ms.map((both) => both[i]).sort((a, b) => a - b);
  console.log(`${what}: median ${each[each.length >> 1]} ms, worst ${each.at(-1)} ms`);
}
if (size && reasons.has(NOTHING)) throw new Error("A tap had no end on the page");
