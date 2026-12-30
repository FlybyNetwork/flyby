// Keeps the blocks that the engine has let go, as `GET /blocks` gives them. So a session can still be checked
// from its first block on. In the engine a block takes some 5 KB, and here about a hundredth of that.

import { mkdir, open, readdir, readFile, rename } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { zstdCompress, zstdDecompress } from "node:zlib";
import { type Block, MOST_BLOCKS } from "./journal.ts";

const [squeeze, unsqueeze] = [promisify(zstdCompress), promisify(zstdDecompress)];

/** Blocks in one file, unless their calls are long. */
const PER_PACK = 1000;
const MOST_CHARACTERS = 4_000_000;
/** Blocks whose files are in one folder. */
const PER_FOLDER = 1_000_000;

type Ask = (from: number, count: number, call: number) => Promise<Block[]>;

/** The file is named after its first block and the first call of that. */
const nameOf = (height: number, call: number) => `${String(height).padStart(16, "0")}-${String(call).padStart(8, "0")}.zst`;
const folderOf = (height: number) => String(Math.floor(height / PER_FOLDER)).padStart(10, "0");

export class Packs {
  readonly #dir: string;
  constructor(dir: string) {
    this.#dir = dir;
  }

  /** What there is from call `call` of block `from` on, up to the end of its file. */
  async #find(from: number, call: number) {
    const [folder, wanted] = [join(this.#dir, folderOf(from)), nameOf(from, call)];
    const names = await readdir(folder).catch((e) => {
      if (e.code !== "ENOENT") throw e;
      return [];
    });
    const name = names.filter((n) => n.endsWith(".zst") && n <= wanted).sort().at(-1);
    if (!name) return [];
    const blocks: Block[] = JSON.parse(String(await unsqueeze(await readFile(join(folder, name)))));
    const at = blocks.findIndex(({ height }) => height === from);
    const [first, ...rest] = at < 0 ? [] : blocks.slice(at);
    if (!first) return [];
    const skip = call - (at ? 0 : Number(name.slice(17, 25)));
    // The rest of it is in the next file.
    if (first.more !== undefined && skip >= first.calls.length) return [];
    return [skip ? { ...first, calls: first.calls.slice(skip) } : first, ...rest];
  }

  /** The first block that is here. */
  async oldest() {
    const first = async (dir: string) => (await readdir(dir).catch(() => [])).filter((n) => /^\d+(-\d+\.zst)?$/.test(n)).sort()[0];
    const folder = await first(this.#dir);
    const name = folder && await first(join(this.#dir, folder));
    return name ? Number(name.slice(0, 16)) : undefined;
  }

  /** The same as `Journal.blocks`. None if they aren't here. */
  async blocks(from: number, call = 0) {
    return (await this.#find(from, call)).slice(0, MOST_BLOCKS);
  }

  /** Writes down the blocks from `from` up to and without `to`, which `ask` gives. What a stop left done isn't done again. */
  async add(from: number, to: number, ask: Ask) {
    for (let [height, call] = [from, 0]; height < to; ) {
      let blocks = await this.#find(height, call);
      if (!blocks.length) {
        const end = Math.min(to, height + PER_PACK, (Math.floor(height / PER_FOLDER) + 1) * PER_FOLDER);
        for (let size = 0; size < MOST_CHARACTERS; ) {
          const last = blocks.at(-1);
          const next = last ? last.height + 1 : height;
          if (next >= end || last?.more !== undefined) break;
          const some = await ask(next, end - next, last ? 0 : call);
          if (some[0]?.height !== next) throw new Error(`Block ${next} is not there to be kept`);
          // One that comes in parts comes alone, so it gets files of its own.
          if (last && some[0].more !== undefined) break;
          blocks = [...blocks, ...some];
          size += some.reduce((sum, block) => sum + block.calls.reduce((all, one) => all + one.length, 0), 0);
        }
        await this.#write(nameOf(height, call), folderOf(height), blocks);
      }
      const { height: last, more } = blocks.at(-1)!;
      [height, call] = more === undefined ? [last + 1, 0] : [last, more];
    }
  }

  async #write(name: string, folder: string, blocks: Block[]) {
    const [to, bytes] = [join(this.#dir, folder), await squeeze(JSON.stringify(blocks))];
    await mkdir(to, { recursive: true, mode: 0o700 });
    const file = await open(join(to, `${name}.new`), "w", 0o600);
    await file.writeFile(bytes).then(() => file.sync()).finally(() => file.close());
    await rename(join(to, `${name}.new`), join(to, name));
    // Its blocks are dropped elsewhere next, so its name has to be on the disk too.
    for (const path of [to, this.#dir]) {
      const at = await open(path, "r");
      await at.sync().finally(() => at.close());
    }
  }
}
