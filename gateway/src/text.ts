import { closeSync, existsSync, fsyncSync, openSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { open, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

/** JSON that keeps big numbers and bytes. */
export const toText = (value: unknown) =>
  JSON.stringify(value, function (this: Record<string, unknown>, key, plain) {
    const raw = this[key];
    if (typeof raw === "bigint") return { $n: String(raw) };
    return raw instanceof Uint8Array ? { $b: Buffer.from(raw).toString("base64") } : plain;
  });

export const fromText = (text: string) =>
  JSON.parse(text, (_, v) => {
    if (typeof v?.$n === "string") {
      // No number here is longer, and a very long one takes seconds to read.
      if (v.$n.length > 100) throw new RangeError("Not a number of ours");
      return BigInt(v.$n);
    }
    return typeof v?.$b === "string" ? Buffer.from(v.$b, "base64") : v;
  });

export function load(file: string) {
  try {
    return fromText(readFileSync(file, "utf8"));
  } catch (e) {
    throw e instanceof SyntaxError ? new SyntaxError(`${file} is not complete: ${e.message}`, { cause: e }) : e;
  }
}

/** What a file holds, or nothing if it is missing or was cut short. */
export function kept(file: string) {
  try {
    return existsSync(file) ? load(file) : undefined;
  } catch (e) {
    if (!(e instanceof SyntaxError)) throw e;
  }
}

export const save = (file: string, value: unknown) => replace(file, toText(value));

/** Replaces the file in one step, so a crash leaves the old one or the new one. */
function replace(file: string, text: string) {
  writeFileSync(`${file}.new`, text, { mode: 0o600, flush: true });
  renameSync(`${file}.new`, file);
  // Or a power cut could still bring the old one back.
  const folder = openSync(dirname(file), "r");
  fsyncSync(folder);
  closeSync(folder);
}

/** The same, while other work goes on. Not to be called again for a file before it is done. */
export async function replaceAside(file: string, text: string) {
  await writeFile(`${file}.new`, text, { mode: 0o600, flush: true });
  await rename(`${file}.new`, file);
  const folder = await open(dirname(file), "r");
  await folder.sync().finally(() => folder.close());
}

/** What `--keep-hours` says. Nothing, or an empty text as from a compose file, keeps all blocks. */
export function hours(given = "") {
  const all = Number(given);
  if (!(all >= 0 && all < 100_000)) throw new Error(`Give --keep-hours a number of hours, not ${given}`);
  return all || undefined;
}
