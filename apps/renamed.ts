// Usage: node apps/renamed.ts <from> <name>, once files of apps/<from> were taken into apps/<name>

import { existsSync, readdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";

/** A template's file for a new app: the template's name is replaced where it stands for the package, and not for a word in its code. */
export function renamed(text: string, from: string, name: string) {
  const names = [
    `(?<=@flyby/|flyby[-_]|apps/|bindings/stellar/|\\./|\\./src/|extern crate |name = "|name: "|app: "|\\btype )${from}(?=["/]|::|\\.ts"|;)`,
    `\\b${from}(?=\\.rv32a|::|\\.v0_1| = \\{ path)`,
    // What its bindings export, wherever that is in the list.
    `(?<=\\bimport (?:type )?\\{[^}]*\\b)${from}(?=\\b[^}]*\\} from "[^"]*/${from}\\.ts")`,
    `(?<=\\bconst \\{[^}]*\\b)${from}(?=\\b[^}]*\\} = await import\\("[^"]*/${from}\\.ts"\\))`,
    // Where its page keeps the players' keys, which have to be each account's own.
    `(?<=")${from}(?=-test-keys?")`,
  ];
  return text.replace(new RegExp(names.join("|"), "g"), name);
}

/** What apps/why.ts goes without where there are no wallets, which bring some hundred packages. */
export const WITHOUT_WALLET: [from: string, to: string][] = [
  ['import { WalletError } from "./wallet.ts";\n', ""],
  ["  if (e instanceof WalletError) return ALONE;\n", ""],
];

if (process.argv[1] && realpathSync(process.argv[1]) === import.meta.filename) {
  const [from = "", name = ""] = process.argv.slice(2);
  const app = join(import.meta.dirname, name);
  if (![from, name].every((word) => /^[a-z][a-z0-9]*$/.test(word)) || from === name || !existsSync(join(app, "deploy.ts"))) {
    console.error("Usage: node apps/renamed.ts <from> <name>, with your app in apps/<name>");
    process.exit(1);
  }
  for (const file of readdirSync(app, { recursive: true, encoding: "utf8" })) {
    if (!/\.(ts|rs)$/.test(file) || file.includes("node_modules")) continue;
    const text = readFileSync(join(app, file), "utf8"), made = renamed(text, from, name);
    if (made !== text) writeFileSync(join(app, file), made);
  }
}
