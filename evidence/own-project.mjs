// Presses the four buttons of a new project's page in a headless Chrome, and times each until the page says that it's done.
// Usage: node evidence/own-project.mjs [page], while `npm run dev` runs in the project
// Needs Chrome, and `npm install playwright-core` in this folder or one above it.
import { chromium } from "playwright-core";

const [url = "http://127.0.0.1:5180/"] = process.argv.slice(2);
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  const faults = [];
  page.on("pageerror", (e) => faults.push(`error: ${e.message}`));
  page.on("console", (m) => m.type() === "error" && faults.push(`console: ${m.text()}`));
  page.on("requestfailed", (r) => faults.push(`failed: ${r.url()} ${r.failure()?.errorText}`));
  const text = (id) => page.locator(`#${id}`).textContent();
  const says = async () => `session ${await text("here")}, Stellar ${await text("there")}, "${await text("notice")}"`;
  const timed = async (what, work) => {
    const from = performance.now();
    await work();
    console.log(`${what.padEnd(26)}${((performance.now() - from) / 1000).toFixed(2).padStart(7)} s   ${await says()}`);
  };
  // A button that works again, or the next one, means that this one is done.
  const press = (id, next) => async () => {
    await page.locator(`#${id}`).click();
    // Not after a failure, which the page tells in other words.
    await page.waitForFunction((next) => /^($|On the session|A counter kept)/.test(document.getElementById("notice").textContent) && document.getElementById(next).ariaDisabled === "false", next, { timeout: 120_000 });
  };
  await timed("Open the page", async () => {
    await page.goto(url);
    await page.waitForFunction(() => document.getElementById("over").ariaDisabled === "false", undefined, { timeout: 60_000 });
  });
  await timed("Hand it over", press("over", "add"));
  for (let i = 1; i <= 5; i++) await timed(`Add one (${i})`, press("add", "add"));
  await timed("Commit", press("commit", "add"));
  await timed("Add one (6)", press("add", "add"));
  await timed("Bring it home", press("home", "over"));
  console.log(faults.length ? faults.join("\n") : "No error on the page");
} catch (e) {
  console.log(String(e).split("\n")[0]);
  process.exitCode = 1;
} finally {
  await browser.close();
}
