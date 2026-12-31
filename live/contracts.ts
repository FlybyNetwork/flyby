// Writes the contracts of our public session into the README's table, as the session and each app name them. Run it after every new version.
// Usage: node live/contracts.ts. live/check.ts compares the two.
import { readFileSync, writeFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { pageOf } from "../apps/explorer.ts";
import { APPS } from "../apps/preview.ts";
import { FILES } from "../site/src/homes.ts";
import { isSession } from "../site/src/last.ts";

const readme = new URL("../README.md", import.meta.url), HEAD = "| Contract | On Stellar | Contract | On Stellar |\n|---|---|---|---|\n";
/** Where our public session and its apps are. */
export const at = Object.fromEntries([...readFileSync(new URL("compose.yaml", import.meta.url), "utf8").matchAll(/^ {2}VITE_(\w+): (https:\S+)/gm)].map(([, name, url]) => [name!.toLowerCase(), url!]));

/** Tapline's second board opens only once its pool is full. Until then its page has no file of it, and the table says so. */
const PENDING = "XLM: not open yet";
async function get(url: string): Promise<Record<string, unknown> | undefined> {
  const answer = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(20_000) });
  const isPending = url === `${at.tapline}/market-xlm.json`;
  if (answer.status === 404 && isPending) return;
  if (!answer.ok) throw new Error(`${url} says ${answer.status}`);
  const says = await answer.json();
  if (!says && !isPending) throw new Error(`${url} says ${says}`);
  return says;
}

/** The table's rows as they should be now. */
export async function now() {
  const session: { hub?: string; operator?: number } = (await get(`${at.gateway}/status`))!, { hub } = session;
  /** What an app has on Stellar beside the hub. During an update it can still be on the session before. */
  const contracts = async (url: string) => {
    const says = await get(url);
    if (!says) return [PENDING];
    if (!isSession(says, session)) throw new Error(`${url} is on another session than ours: operator ${says.operator} of the hub ${says.hub}`);
    const found = Object.values(says).filter((one): one is string => typeof one === "string" && /^C[A-Z2-7]{55}$/.test(one) && one !== hub);
    if (!found.length) throw new Error(`${url} names no contract`);
    return found;
  };
  const cells = (name: string, all: unknown[]) => `| ${name} | ${all.map((one) => one === PENDING ? one : `[${String(one).slice(0, 4)}…${String(one).slice(-4)}](${pageOf(String(one))})`).join(", ")} `;
  const found = await Promise.all([
    cells("The hub", [hub]),
    contracts(`${at.flyby}/counter.json`).then((all) => cells("The counter", all)),
    ...APPS.map(async ([name, title]) => cells(title, (await Promise.all((FILES[name] ?? ["app.json"]).map((file) => contracts(`${at[name]}/${file}`)))).flat())),
  ]);
  // Two beside each other.
  return Array.from({ length: Math.ceil(found.length / 2) }, (_, i) => `${found[2 * i]}${found[2 * i + 1] ?? "| | "}|\n`).join("");
}

/** The README around its rows, and the rows. */
export function written() {
  const [before, rest] = readFileSync(readme, "utf8").split(HEAD);
  if (rest === undefined) throw new Error("README.md has no table of contracts");
  const end = rest.search(/^(?!\|)/m);
  return { before: before + HEAD, rows: rest.slice(0, end), after: rest.slice(end) };
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const rows = await now(), { before, after } = written();
  writeFileSync(readme, before + rows + after);
  process.stdout.write(rows);
}
