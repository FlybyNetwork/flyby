# Roulette

One table for everyone, in test dollars. A round starts every 18 seconds: it takes bets for 11 and spins for 7. If nobody
bets, no ball is thrown.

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
  many balls landed, what was bet on the last one and paid for it, a hash of its request and proof, the bank, and what players
  had won or got back and not collected. Bets on balls still in play are in neither sum. The amounts are the operator's word:
  nothing on Stellar checks them. They are from when the session last wrote to Stellar, as of the start of that block. So a
  win that was collected in the same block still counts as owed there until the next ball.

## Check a number

1. Press one of the latest numbers, then "Copy request, key and proof".
2. `checkRandom` in `sdk/src/random.ts` checks a proof. `src/proof.ts` also checks that the request was this
   table's only one for the round and left no choice, and that the value lands on that number.
3. `digestOf` there makes the hash of it. It has to be the one that Stellar holds for the round: the newest is in
   `last()`, and an older one in the transaction that "Look up its commit" finds.

## What you have to trust

- With its key, the operator can work out every number before bets open, and the bank is its own. It could refuse a bet that would
  win, hold the ball back or bet on the number itself. It can't change a number without the proof failing.
- It could also write a wrong result to Stellar or pay dollars out wrongly. Stellar checks only its signature.
- What is put in the bank stays there. Nobody can take it out, not even whoever put it in, and not when the session ends.
- The key to a player's dollars is kept by their browser. If its data is cleared before they withdraw, they are lost.
- If no ball of a table ever landed and it goes back to Stellar, `last()` there gives nothing: neither the bank nor the stakes that
  players got back. They can still collect those on the session.

This is an unaudited prototype on a test network. Use test money only.

## Run it

```sh
npm start -- --apps site,roulette      # http://127.0.0.1:5182
npm test -w @flyby/roulette            # the page and the bots
cd engine && cargo test -p roulette    # the session contract
cd stellar && cargo test -p flyby-roulette
node --test gateway/test/roulette.test.ts   # all of it, on a local Stellar
```
