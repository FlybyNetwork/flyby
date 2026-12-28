// What new.ts and create.ts both have to know. create.ts is in the packed SDK, without the repository.

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

/** What its app is called until it has a name. */
export const NAME = "yourapp";
export const FILE = "flyby-sdk.tgz";
/** Always the newest. Lock files hold what a file contains, so a project names the one with its commit, which never changes. */
export const SDK = `https://flyby.network/${FILE}`;
export const fileOf = (rev: string) => FILE.replace(".", `-${rev.slice(0, 8)}.`);
export const REPOSITORY = "https://github.com/FlybyNetwork/flyby";

/** Words of Rust, its own crates, folders that cargo builds in, and commands of ours. */
const WORDS = `abstract as async await become box break const continue crate do dyn else enum extern false final fn for gen if impl in let loop
macro match mod move mut override priv pub ref return self static struct super trait true try type typeof union unsafe unsized use virtual
where while yield alloc core std test build deps examples incremental update link add`.split(/\s+/);

/** Why no app in `root` can be called that. Its name goes to a package for npm, to two crates, to a folder and, next to the files of `from`, to a file. */
export function whyNotCalled(name: string, root: string, from = NAME) {
  if (!/^[a-z][a-z0-9]*$/.test(name)) return "Give it a name in small letters and digits, such as garden";
  const read = (file: string) => readFileSync(join(root, file), "utf8");
  const names = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map(([, found]) => found!);
  const taken = [
    ...WORDS,
    ...[".", "stellar", "../dist/bindings/stellar"].flatMap((dir) => (existsSync(join(root, dir)) ? readdirSync(join(root, dir)) : [])),
    ...readdirSync(join(root, "apps", from, "src")).map((file) => file.split(".")[0]),
    ...["package.json", `apps/${from}/package.json`].flatMap((file) => names(read(file), /"(?:@flyby\/)?([a-z]+)": "/g)),
    ...names(read("engine/Cargo.lock"), /^name = "(.+)"\nversion = .+\nsource/gm),
    ...names(read("stellar/Cargo.toml"), /^flyby-(\w+) = /gm),
  ];
  if (taken.includes(name)) return `"${name}" is the name of something in the project already. Choose another one`;
}
