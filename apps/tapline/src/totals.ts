import { type Flyby, fromEngine } from "@flyby/sdk";
import { type ContractAddress, isThruputError } from "@thruputchain/client";
import { Tapline } from "./tapline.ts";

/** The contract on Stellar that a market writes its totals to. The market says it itself, so a page made before there
 * was one finds it too. A market from before there were totals has none, and does not know the question. */
export async function homeOf({ client }: Pick<Flyby, "client">, app: ContractAddress) {
  const book = await Tapline.v0_1.book.view({ client, address: app, args: undefined }).catch((e) => {
    if (!isThruputError(e, "contractViewFailed")) throw e;
  });
  return book?.value ? fromEngine(book.value.home) : undefined;
}
