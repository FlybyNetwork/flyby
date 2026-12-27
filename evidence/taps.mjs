// Taps a square a second on Tapline's page in a real Chrome, and prints what the page said of each: "Last tap confirmed in ... ms".
// Usage: node evidence/taps.mjs [page] [taps] [rules]
// Needs Chrome, and `npm install playwright-core` in this folder or one above it.
// `rules` is for a site that is not public yet, as Chrome's --host-resolver-rules takes them: "MAP example.com 127.0.0.1:8443".
import { chromium } from "playwright-core";

const [url = "http://localhost:5173/", taps = "40", rules] = process.argv.slice(2);
const args = rules ? [`--host-resolver-rules=${rules}`, "--ignore-certificate-errors", "--proxy-server=direct://", "--disable-features=LocalNetworkAccessChecks"] : [];
const browser = await chromium.launch({ channel: "chrome", args });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(url);
// The page makes an account once someone moves.
const moving = setInterval(() => page.mouse.move(600 + Math.random() * 9, 300).catch(() => {}), 300);
await page.waitForFunction(() => /\$/.test(document.querySelector("#balance b").textContent), undefined, { timeout: 20000 });
clearInterval(moving);
await page.evaluate(() => {
  window.ms = [];
  const speed = document.getElementById("speed");
  new MutationObserver(() => window.ms.push(Number(speed.textContent.match(/(\d+) ms/)?.[1]))).observe(speed, { childList: true });
});
const box = await page.locator("#chart").boundingBox();
for (let i = 0; i < Number(taps); i++) {
  await page.mouse.click(box.x + box.width * 0.78, box.y + box.height * (0.5 + 0.145 * ((i % 5) - 2)));
  await new Promise((done) => setTimeout(done, 1000));
}
const ms = await page.evaluate(() => window.ms);
console.log("each, in ms:", ...ms);
ms.sort((a, b) => a - b);
console.log(`${taps} taps, ${ms.length} confirmed, median ${ms[ms.length >> 1]} ms, worst ${ms.at(-1)} ms`);
await browser.close();
