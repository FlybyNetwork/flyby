// Taps a square a second on Tapline's page in a real Chrome, and prints what the page said of each: how long it took to be
// confirmed, or why it was not taken. It signs in first, with a passkey that this Chrome only pretends to have.
// Usage: node evidence/taps.mjs [page] [taps] [rules]
// Needs Chrome, and `npm install playwright-core` in this folder or one above it. Each run makes an account on Stellar's test
// network and takes test dollars from the faucet.
// `rules` is for a site that is not public yet, as Chrome's --host-resolver-rules takes them: "MAP example.com 127.0.0.1:8443".
import { chromium } from "playwright-core";

const [url = "http://localhost:5173/", taps = "40", rules] = process.argv.slice(2);
const args = rules ? [`--host-resolver-rules=${rules}`, "--ignore-certificate-errors", "--proxy-server=direct://", "--disable-features=LocalNetworkAccessChecks"] : [];
const browser = await chromium.launch({ channel: "chrome", args });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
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
// None are sold just after an hour or a half hour, and for a moment after a rest.
await page.waitForFunction(() => !document.getElementById("closed").textContent, undefined, { timeout: 150_000 });
await page.evaluate(() => {
  window.said = [];
  const hear = (id, take) => new MutationObserver(() => take(document.getElementById(id).textContent)).observe(document.getElementById(id), { childList: true, characterData: true, subtree: true });
  hear("speed", (text) => window.said.push({ ms: Number(text.match(/(\d+) ms/)?.[1]) }));
  hear("notice", (text) => text && window.said.push({ why: text }));
  hear("closed", (text) => text && window.said.push({ why: text }));
});
const box = await page.locator("#chart").boundingBox();
const each = [];
for (let i = 0; i < Number(taps); i++) {
  const before = await page.evaluate(() => window.said.length);
  await page.mouse.click(box.x + box.width * 0.78, box.y + box.height * (0.5 + 0.145 * ((i % 5) - 2)));
  await new Promise((done) => setTimeout(done, 1000));
  const said = await page.evaluate((from) => window.said.slice(from), before);
  // With nothing said, the click was on a square that has a bet of its own, which the page takes for no tap.
  each.push(said.find(({ ms }) => ms) ?? said[0] ?? { why: "On a square that was tapped already, or no answer within a second" });
}
await browser.close();
const ms = each.flatMap((one) => one.ms ?? []);
console.log("each confirmed one, in ms:", ...ms);
const reasons = Map.groupBy(each.filter((one) => !one.ms), ({ why }) => why.replace(/\d+ s\b/, "some seconds"));
for (const [why, clicks] of reasons) console.log(`${clicks.length} not: ${why}`);
ms.sort((a, b) => a - b);
console.log(`${taps} clicks, ${ms.length} confirmed, median ${ms[ms.length >> 1]} ms, worst ${ms.at(-1)} ms`);
