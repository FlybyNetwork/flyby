/** What counts for each owner of a contract's tokens. `has` is what the contract has of one token, and `holds` what it last said it has for
 * each. If that is more than it has, each gets the same part of it, rounded down: nothing is taken from anybody but its own users. */
export function shares(has: bigint, holds: Map<string, bigint>): Map<string, bigint> {
  const said = [...holds.values()].reduce((sum, amount) => sum + amount, 0n);
  if (said <= has) return holds;
  return new Map([...holds].map(([owner, amount]) => [owner, (amount * has) / said]));
}
