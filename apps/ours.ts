import type { Flyby } from "@flyby/sdk";
import { Told } from "./money.ts";

/** Money may go only into a record that Stellar gave to this page's own session: another one has its own record under that number. */
export function ours({ status }: Pick<Flyby, "status">, operator: number, what: string) {
  if (operator !== status.operator) throw new Told(`Stellar gave your ${what} to another session, so this page puts no money in. Reload the page to join that session.`);
}
