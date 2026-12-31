# Roulette

One table for everyone, in test dollars. A round starts every 18 seconds: it takes bets for 11, and then the ball
runs until Stellar closes a ledger. If nobody bets, no ball is thrown.

It runs at [roulette.flyby.network](https://roulette.flyby.network). The addresses of the live table are in
[app.json](https://roulette.flyby.network/app.json): `app` is its contract on the session, `home` the one on Stellar, and `hub`
the hub it was lent through.

## What the session adds

A round takes bets for 11 seconds. Each chip and each Undo is confirmed at once, and everyone sees the others' chips as they land.

## The two contracts

- `contract/` runs on the session. It holds the bank and the bets, throws the ball by its own timer and pays. A round's first bet
  sets aside the most that the bank could lose on one number, so what it holds always covers what it owes: the test
  `the_table_always_holds_what_it_owes` checks that after every step.
- `stellar/` lends the table to the session and gives back what Stellar has of it with `last()`: the latest 20 numbers, how
  many balls landed, what was bet on the last one and paid for it, a hash of its key and random value, the bank, and what players
  had won or got back and not collected. Bets on balls still in play are in neither sum. The amounts are the operator's word:
  Stellar doesn't check them. They are from when the session last wrote to Stellar, as of the start of that block. So a
  win that was collected in the same block still counts as owed there until the next ball. The same goes for money put in the
  bank and for a round called off.

## The number

It has two parts. The operator's follows from its key, the table and the round, and is out right after bets close. The other is the
first ledger that Stellar closes more than a second later. The contract asks for both with `request_ledger`, see
[the guide](https://flyby.network/docs/random/sealed/).

A ledger can take until the next round's bets are open. The ball then runs on, and whoever bet on it is told once it rests.

## Check a number

1. Press one of the latest numbers. "Copy all that a check needs" gives you the parts.
2. `check` in `src/proof.ts` looks whether the operator's part fits the key on Stellar, whether the request was this table's only one
   for the round, whether the ledger was the first one after that part, and whether the value lands on that number.
3. `digestOf` there makes the hash of it. It has to be the one that Stellar holds for the round: the newest is in
   `last()`, and an older one in the transaction that "Look up its commit" finds.

## What you have to trust

- The operator can't know a number while bets are open. It could run the session's clock late and bet after it saw the ledger. And it
  could work together with one of Stellar's validators, which chooses what goes into its ledgers.
- It could hold the ball back, also once it knows the number. Without its part after two minutes, or a ledger after an hour, all bets
  come back. It can't use another ledger: the contract takes only one that closed from one to six seconds after the operator's part,
  and Stellar's are at least five seconds apart.
- It could also write a wrong result to Stellar or pay dollars out wrongly. Stellar checks only that spins and rounds don't go back.
  On our public session three of the four members of its [council](https://flyby.network/docs/council/) have to sign too. Two of the four are ours.
- Nobody can hold a spot for nothing: in the last three seconds before bets close no chip can be taken back.
- What is put in the bank stays there. Nobody can take it out, not even whoever put it in, and not when the session ends.
- The key to a player's dollars is kept by their browser. If its data is cleared before they withdraw, they are lost.
- If no ball of a table ever landed and it goes back to Stellar, `last()` there gives nothing: neither the bank nor the stakes that
  players got back. They can still collect those on the session.
- A player who left has their winnings paid out by our computer, also at a table that was replaced. It finds them by their bets on the
  session. If the session has let go of those by then, or of some, our computer says so, and the winnings wait until the player's own
  page collects them or somebody calls `clear`. If the table refuses that or gives no answer, it stops after about four hours of
  trying and says who is left. A ball that it can't bring to an end it tries again without end.

This is an unaudited prototype on a test network. Use test money only.

## Run it

The first command starts it, on http://127.0.0.1:5182. The others test the page and the bots, the session contract, the Stellar contract, and all
of it on a local Stellar.

```sh
npm start -- --apps site,roulette
npm test -w @flyby/roulette
(cd engine && cargo test -p roulette)
(cd stellar && cargo test -p flyby-roulette)
node --test gateway/test/roulette.test.ts
```
