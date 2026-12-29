// Writes the contracts of our public session into the README's table, as the session and each app name them. Run it after every new version.
// Usage: node live/contracts.ts
import { readFileSync, writeFileSync } from "node:fs";
import { APPS } from "../apps/preview.ts";
import { FILES } from "../site/src/homes.ts";

const readme = new URL("../README.md", import.meta.url), HEAD = "| Contract | On Stellar | Contract | On Stellar |\n|---|---|---|---|\n";
const at = Object.fromEntries([...readFileSync(new URL("compose.yaml", import.meta.url), "utf8").matchAll(/^ {2}VITE_(\w+): (https:\S+)/gm)].map(([, name, url]) => [name!.toLowerCase(), url!]));

async function get(url: string): Promise<Record<string, unknown>> {
  const answer = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
  if (!answer.ok) throw new Error(`${url} says ${answer.status}`);
  return answer.json();
}
const { hub } = await get(`${at.gateway}/status`);
/** What an app has on Stellar beside the hub. During an update it can still be on the hub before. */
async function contracts(url: string) {
  const says = await get(url);
  if (says.hub !== hub) throw new Error(`${url} is on another hub than the session: ${says.hub}`);
  const found = Object.values(says).filter((one): one is string => typeof one === "string" && /^C[A-Z2-7]{55}$/.test(one) && one !== hub);
  if (!found.length) throw new Error(`${url} names no contract`);
  return found;
}
const cells = (name: string, all: unknown[]) => `| ${name} | ${all.map((one) => `[${String(one).slice(0, 4)}…${String(one).slice(-4)}](https://testnet.steexp.com/contract/${one})`).join(", ")} `;
const found = await Promise.all([
  cells("The hub", [hub]),
  contracts(`${at.flyby}/counter.json`).then((all) => cells("The counter", all)),
  ...APPS.map(async ([name, title]) => cells(title, (await Promise.all((FILES[name] ?? ["app.json"]).map((file) => contracts(`${at[name]}/${file}`)))).flat())),
]);
// Two beside each other.
const rows = Array.from({ length: Math.ceil(found.length / 2) }, (_, i) => `${found[2 * i]}${found[2 * i + 1] ?? "| | "}|\n`);

const [before, table] = readFileSync(readme, "utf8").split(HEAD);
if (table === undefined) throw new Error("README.md has no table of contracts");
writeFileSync(readme, `${before}${HEAD}${rows.join("")}${table.slice(table.search(/^(?!\|)/m))}`);
console.log(rows.join(""));
