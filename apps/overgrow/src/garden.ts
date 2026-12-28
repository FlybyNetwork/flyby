import { engineAddress, type Flyby, gas, run } from "@flyby/sdk";
import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { playAs } from "../../names.ts";
import { fund } from "../../storage.ts";
import { decodeEvent, Overgrow, type overgrow } from "./overgrow.ts";

export type Board = overgrow.v0_1.Board;

// As in the contract.
export const SIDE = 24;
export const SEATS = 8;
export const BEAT_MS = 250;
export const ROUND = 240;
export const REST = 24;
export const SEED_MS = 2000;

/** Who sits where; engine addresses as base58. */
export type Players = (string | null)[];

export interface Watcher {
  grow(board: Board): void;
  seats(players: Players): void;
  seed?(seat: number, cell: number): void;
  round?(winner: string | null, block: number): void;
  /** Events may have been missed before this. */
  connected?(): void;
  /** Now and then, for as long as the session is heard. */
  heard?(): void;
}

/** Follows a game until the returned function is called. */
export function watch(flyby: Flyby, app: ContractAddress, on: Watcher) {
  const at = { client: flyby.client, address: app, args: undefined };
  let players: Players = Array(SEATS).fill(null);
  let moves = 0;
  return flyby.follow({
    contracts: [app],
    heard: () => on.heard?.(),
    connected: async () => {
      on.grow((await Overgrow.v0_1.board.view(at)).value);
      // A seat taken during the read may be missing from it.
      for (let before = -1; before !== moves; ) {
        before = moves;
        const seats = (await Overgrow.v0_1.players.view(at)).value;
        players = seats.map((p) => p && toBase58(p));
      }
      on.seats(players);
      on.connected?.();
    },
    take: (events) => {
      for (const { topics, data, block } of events) {
        const event = decodeEvent({ topics, data });
        if (event?.name === "GrowEvent") on.grow(event.fields.board);
        else if (event?.name === "SeedEvent") {
          on.seed?.(Number(event.fields.seat), Number(event.fields.cell));
        } else if (event?.name === "SeatEvent") {
          const { seat, player } = event.fields;
          moves++;
          players = players.with(Number(seat), player && toBase58(player));
          on.seats(players);
        } else if (event?.name === "RoundEvent") {
          on.round?.(event.fields.winner && toBase58(event.fields.winner), block);
        }
      }
    },
  });
}

/** Someone who plays: a session key and nothing else. */
export class Gardener {
  readonly name: string;
  private wallet: ReturnType<Flyby["wallet"]>;
  private flyby: Flyby;
  private app: ContractAddress;

  constructor(flyby: Flyby, app: string, key: Uint8Array) {
    this.flyby = flyby;
    this.app = engineAddress(app);
    this.wallet = flyby.wallet(key);
    this.name = toBase58(this.wallet.account.address);
    playAs(flyby, this.wallet);
  }

  /** Engine tokens to pay for the storage a player uses. */
  fund() {
    return fund(this.flyby, this.wallet.account.address);
  }

  join(seat: number) {
    const { join } = Overgrow.v0_1;
    return run(this.wallet, join.invocation(this.app, gas(), { seat: BigInt(seat) }), join);
  }

  plant(seat: number, cell: number) {
    const { plant } = Overgrow.v0_1;
    const args = { seat: BigInt(seat), cell: BigInt(cell) };
    return run(this.wallet, plant.invocation(this.app, gas(), args), plant);
  }

  wake() {
    const { wake } = Overgrow.v0_1;
    return run(this.wallet, wake.invocation(this.app, gas()), wake);
  }
}

export function sizes(cells: Uint8Array) {
  const sizes = Array<number>(SEATS).fill(0);
  for (const plant of cells) if (plant) sizes[plant - 1]!++;
  return sizes;
}

/** The seat that holds the most, as in the contract: nobody, if two share the lead. */
export function leader(cells: Uint8Array) {
  const held = sizes(cells), most = Math.max(...held);
  return most && held.indexOf(most) === held.lastIndexOf(most) ? held.indexOf(most) : undefined;
}

/** The cells within `reach` of a cell, itself included. */
export function around(cell: number, reach: number) {
  const [x, y] = [cell % SIDE, Math.floor(cell / SIDE)];
  const cells: number[] = [];
  for (let b = Math.max(0, y - reach); b <= Math.min(SIDE - 1, y + reach); b++) {
    for (let a = Math.max(0, x - reach); a <= Math.min(SIDE - 1, x + reach); a++) {
      cells.push(b * SIDE + a);
    }
  }
  return cells;
}

/** Whether a seed can last. A garden is full after some eight seconds, and from then on whoever has no more
 * than two seeds' worth of it is outnumbered everywhere. */
export function hasRoom(cells: Uint8Array, seat: number) {
  const bare = cells.filter((plant) => !plant).length;
  return bare > cells.length / 20 || sizes(cells)[seat]! > 18;
}

/** The first five of the standings, and `me` wherever they are, with their places. */
export function leaders<T extends { player: Uint8Array }>(winners: T[], me: string) {
  return winners.map((w, i) => ({ ...w, place: i + 1 })).filter(({ place, player }) => place <= 5 || toBase58(player) === me);
}
