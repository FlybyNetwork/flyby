import { type ContractAddress, toBase58 } from "@thruputchain/client";
import { lumens, once, type Owing, total } from "../owed.ts";
import { coinflip, Coinflip } from "./src/coinflip.ts";

const nobody = new Uint8Array(32) as unknown as ContractAddress;
/** What players have in the contract, for --replace and live/owed.ts. */
export const owes: Owing = async (address, { all }) => {
  const players = once((await all(address, "TossEvent", coinflip.v0_1.TossEvent)).map((e) => e.player as ContractAddress), toBase58);
  const stakes = once((await all(address, "SeatEvent", coinflip.v0_1.SeatEvent)).map((e) => e.stake as bigint));
  return {
    isXlmOnly: true,
    parts: [
      { ask: Coinflip.v0_1.bank.viewRequest({ address, args: undefined }), owes: lumens, stays: true },
      ...stakes.map((stake) => ({
        ask: Coinflip.v0_1.look.viewRequest({ address, args: { player: nobody, stakes: [stake] } }),
        owes: ({ seats }: { seats: { stake: bigint }[] }) => lumens(total(seats.map((seat) => seat.stake))),
      })),
      ...players.map((player) => ({
        ask: Coinflip.v0_1.look.viewRequest({ address, args: { player, stakes: [] } }),
        // Whoever has the other side sees the same coin.
        owes: ({ flip }: { flip: { player: { address: ContractAddress }; stake: bigint } | null }) =>
          lumens(flip && toBase58(flip.player.address) === toBase58(player) ? 2n * flip.stake : 0n),
      })),
    ],
  };
};
