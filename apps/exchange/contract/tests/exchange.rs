use exchange::*;
use flyby_token::ERC20Client;
use thruput_sdk::*;

const FUND: i128 = 1_000_000_000_000;
const LOT: i128 = 100;
const PLAYERS: [&str; 4] = ["alice", "bob", "carol", "dave"];

fn who(name: &str) -> ContractAddress {
    ContractAddress::named(name)
}

fn base() -> ERC20Client {
    ERC20Client::new(&who("base"))
}

fn quote() -> ERC20Client {
    ERC20Client::new(&who("quote"))
}

fn app() -> ExchangeClient {
    ExchangeClient::new(&who("exchange"))
}

fn buy(price: u64, lots: u64) -> NewOrder {
    NewOrder {
        buy: true,
        price,
        lots,
        rest: true,
    }
}

fn sell(price: u64, lots: u64) -> NewOrder {
    NewOrder {
        buy: false,
        ..buy(price, lots)
    }
}

trait Fails {
    fn fails(&self, with: ExchangeError);
}

impl Fails for TransactResult {
    fn fails(&self, with: ExchangeError) {
        assert_eq!(self.assert_abort_as::<ExchangeError>(), with);
    }
}

struct Market {
    env: TestEnvironmentHandle,
    names: Vec<&'static str>,
}

impl Market {
    fn new() -> Self {
        Self::with(&PLAYERS)
    }

    fn with(names: &[&'static str]) -> Self {
        let env = TestEnvironment::no_cost();
        let token = flyby_token::register_mock_contract(&env);
        token.deploy_contract_to(&who("base"));
        token.deploy_contract_to(&who("quote"));
        exchange::register_mock_contract(&env).deploy_contract_to(&who("exchange"));
        let m = Market {
            env,
            names: names.to_vec(),
        };
        m.run("owner", || {
            base().initialize(&who("owner"));
            quote().initialize(&who("owner"));
            app().initialize(
                &Address::new(who("base")),
                &Address::new(who("quote")),
                LOT as u64,
                5,
            );
        })
        .assert_success();
        m.env.advance_block();
        for name in names.iter().copied() {
            m.run("owner", move || {
                base().mint(&who(name), FUND);
                quote().mint(&who(name), FUND);
            })
            .assert_success();
            m.run(name, || {
                base().adjust_allowance(&who("exchange"), FUND * 100);
                quote().adjust_allowance(&who("exchange"), FUND * 100);
            })
            .assert_success();
        }
        m.env.advance_block();
        m
    }

    fn run<R: xdr::WriteXDR + 'static>(
        &self,
        caller: &str,
        f: impl FnOnce() -> R + std::panic::UnwindSafe + 'static,
    ) -> TransactResult {
        self.env.transact(|tx| tx.call(&who(caller)).run(f))
    }

    /// Places orders in a block of their own.
    fn send(&self, name: &str, orders: Vec<NewOrder>, replace: bool) -> TransactResult {
        let result = self.run(name, move || app().place(&orders, replace));
        self.env.advance_block();
        result
    }

    fn place(&self, name: &str, order: NewOrder) -> Placed {
        let placed: Vec<Placed> = self.send(name, vec![order], false).assert_return_as();
        placed.into_iter().next().unwrap()
    }

    fn cancel(&self, name: &str, order: u64) -> TransactResult {
        let result = self.run(name, move || app().cancel(order));
        self.env.advance_block();
        result
    }

    /// Everybody's orders, best first.
    fn book(&self) -> Orders {
        let mut all = Orders {
            bids: vec![],
            asks: vec![],
        };
        for name in &self.names {
            let owner = who(name);
            let result = self.run("anyone", move || app().orders(&owner));
            let mine: Orders = result.assert_return_as();
            assert!(mine.bids.len() + mine.asks.len() <= MINE);
            all.bids.extend(mine.bids);
            all.asks.extend(mine.asks);
        }
        all.bids.sort_by_key(|o| (std::cmp::Reverse(o.price), o.id));
        all.asks.sort_by_key(|o| (o.price, o.id));
        all
    }

    /// Base and quote tokens.
    fn held(&self, name: &str) -> (i128, i128) {
        let at = who(name);
        self.run("anyone", move || {
            (base().get_balance_of(&at), quote().get_balance_of(&at))
        })
        .assert_return_as()
    }

    /// The tokens held are exactly what the open orders are worth.
    fn check(&self) -> Orders {
        let book = self.book();
        let bids: i128 = book
            .bids
            .iter()
            .map(|o| o.price as i128 * o.lots as i128)
            .sum();
        let asks: i128 = book.asks.iter().map(|o| o.lots as i128 * LOT).sum();
        assert_eq!(self.held("exchange"), (asks, bids));
        let depth: Depth = self.run("anyone", || app().depth()).assert_return_as();
        for (side, shown) in [(&book.bids, depth.bids), (&book.asks, depth.asks)] {
            assert!(side.len() <= DEPTH && side.iter().all(|o| o.lots > 0));
            let mut levels: Vec<(u64, u64)> = vec![];
            for o in side {
                match levels.last_mut() {
                    Some((price, lots)) if *price == o.price => *lots += o.lots,
                    _ => levels.push((o.price, o.lots)),
                }
            }
            levels.truncate(SHOWN);
            assert_eq!(
                shown.iter().map(|l| (l.price, l.lots)).collect::<Vec<_>>(),
                levels
            );
        }
        if let (Some(bid), Some(ask)) = (book.bids.first(), book.asks.first()) {
            assert!(bid.price < ask.price, "the book is crossed");
        }
        book
    }
}

fn lots(side: &[Order]) -> Vec<(u64, u64)> {
    side.iter().map(|o| (o.price, o.lots)).collect()
}

#[test]
fn a_taker_gets_the_best_price_first_and_the_makers_are_paid_at_once() {
    let m = Market::new();
    m.place("alice", sell(12, 10));
    m.place("bob", sell(11, 10));
    let placed = m.place("carol", buy(12, 15));
    assert_eq!(
        (placed.traded, placed.quote, placed.open),
        (15, 110 + 60, 0)
    );
    assert_eq!(m.held("bob"), (FUND - 10 * LOT, FUND + 110));
    assert_eq!(m.held("alice"), (FUND - 10 * LOT, FUND + 60));
    assert_eq!(m.held("carol"), (FUND + 15 * LOT, FUND - 170));
    assert_eq!(lots(&m.check().asks), [(12, 5)]);
}

#[test]
fn a_seller_gets_the_highest_bid_first() {
    let m = Market::new();
    m.place("alice", buy(9, 10));
    m.place("bob", buy(10, 10));
    let placed = m.place("carol", sell(9, 15));
    assert_eq!((placed.traded, placed.quote), (15, 100 + 45));
    assert_eq!(m.held("carol"), (FUND - 15 * LOT, FUND + 145));
    assert_eq!(m.held("bob"), (FUND + 10 * LOT, FUND - 100));
    assert_eq!(lots(&m.check().bids), [(9, 5)]);
}

#[test]
fn at_one_price_the_older_order_goes_first() {
    let m = Market::new();
    let first = m.place("alice", sell(10, 10));
    let second = m.place("bob", sell(10, 10));
    assert!(first.id < second.id);
    m.place("carol", buy(10, 12));
    let asks = m.check().asks;
    assert_eq!((asks.len(), asks[0].id, asks[0].lots), (1, second.id, 8));
}

#[test]
fn what_does_not_trade_stays_only_if_asked_to() {
    let m = Market::new();
    m.place("alice", sell(10, 10));
    let placed = m.place(
        "bob",
        NewOrder {
            rest: false,
            ..buy(10, 25)
        },
    );
    assert_eq!((placed.traded, placed.open), (10, 0));
    assert_eq!(m.held("bob"), (FUND + 10 * LOT, FUND - 100));
    assert_eq!(m.check().bids, []);
    let placed = m.place("bob", buy(10, 25));
    assert_eq!((placed.traded, placed.open), (0, 25));
    assert_eq!(lots(&m.check().bids), [(10, 25)]);
}

#[test]
fn nobody_trades_with_themselves() {
    let m = Market::new();
    m.place("alice", sell(10, 10));
    m.place("bob", sell(11, 10));
    let result = m.send("alice", vec![buy(11, 15)], false);
    let trades = result.filter_events::<TradeEvent>(&who("exchange"));
    assert_eq!(trades.len(), 1);
    assert_eq!(
        trades[0].topic(1).unwrap().as_ref(),
        who("bob").into_inner()
    );
    let book = m.check();
    assert_eq!((lots(&book.bids), book.asks), (vec![(11, 5)], vec![]));
    assert_eq!(m.held("alice"), (FUND + 10 * LOT, FUND - 11 * 15));
}

#[test]
fn replacing_swaps_all_of_ones_orders_in_one_step() {
    let m = Market::new();
    m.place("bob", buy(8, 10));
    m.send("alice", vec![buy(9, 10), sell(12, 10)], true)
        .assert_success();
    // Needs the tokens of the old orders to pay for the new ones.
    let all = (FUND / 9) as u64;
    m.send("alice", vec![buy(9, all)], true).assert_success();
    m.send("alice", vec![buy(9, all - 1), sell(11, 20)], true)
        .assert_success();
    let book = m.check();
    assert_eq!(lots(&book.bids), [(9, all - 1), (8, 10)]);
    assert_eq!(lots(&book.asks), [(11, 20)]);
    m.send("alice", vec![], true).assert_success();
    assert_eq!(m.held("alice"), (FUND, FUND));
    assert_eq!(lots(&m.check().bids), [(8, 10)]);
}

#[test]
fn only_the_owner_cancels_and_only_once() {
    let m = Market::new();
    let bid = m.place("alice", buy(9, 10)).id;
    let ask = m.place("alice", sell(12, 10)).id;
    m.cancel("bob", bid).fails(ExchangeError::NoOrder);
    m.cancel("alice", bid).assert_success();
    m.cancel("alice", bid).fails(ExchangeError::NoOrder);
    m.cancel("alice", ask).assert_success();
    assert_eq!(m.held("alice"), (FUND, FUND));
    m.check();
}

#[test]
fn orders_outside_the_limits_are_refused() {
    let m = Market::new();
    for (order, error) in [
        (buy(0, 10), ExchangeError::BadPrice),
        (sell(u64::MAX, 10), ExchangeError::BadPrice),
        (buy(10, 4), ExchangeError::OrderTooSmall),
        (sell(10, u64::MAX), ExchangeError::OrderTooLarge),
    ] {
        m.send("alice", vec![order], false).fails(error);
    }
    let sixteen: Vec<_> = (0..MINE as u64).map(|i| buy(10 + i, 5)).collect();
    m.send("alice", sixteen, false).assert_success();
    m.send("alice", vec![buy(9, 5)], false)
        .fails(ExchangeError::TooManyOrders);
    m.send("bob", vec![buy(9, 5); MINE + 1], false)
        .fails(ExchangeError::TooManyOrders);
    // More than the caller has.
    let more = m.send("carol", vec![sell(100, FUND as u64)], false);
    assert!(
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| more.assert_success())).is_err()
    );
    assert_eq!(m.check().bids.len(), MINE);
}

#[test]
fn a_full_side_keeps_the_best_orders_and_returns_the_worst() {
    let m = Market::new();
    for (name, from) in [("alice", 100), ("bob", 200)] {
        let asks: Vec<_> = (0..MINE as u64).map(|i| sell(from + i, 5)).collect();
        m.send(name, asks, false).assert_success();
    }
    for (name, from) in [("carol", 50), ("dave", 30)] {
        let bids: Vec<_> = (0..MINE as u64 - 1).map(|i| buy(from + i, 5)).collect();
        m.send(name, bids, false).assert_success();
    }
    m.send("alice", vec![], false).assert_success();
    let book = m.check();
    assert_eq!((book.bids.len(), book.asks.len()), (DEPTH - 2, DEPTH));
    // One worse than all of them finds no room, and does not hold up what comes with it.
    let before = m.held("carol");
    let together = m.send("carol", vec![sell(215, 5), buy(1, 5)], false);
    let placed: Vec<Placed> = together.assert_return_as();
    assert_eq!((placed[0].open, placed[1].open), (0, 5));
    assert_eq!(m.held("carol"), (before.0, before.1 - 5));

    let before = m.held("bob");
    let result = m.send("dave", vec![sell(99, 5)], false);
    let gone = result.filter_events::<PushedOutEvent>(&who("exchange"));
    assert_eq!(gone.len(), 1);
    assert_eq!(gone[0].topic(1).unwrap().as_ref(), who("bob").into_inner());
    assert_eq!(m.held("bob"), (before.0 + 5 * LOT, before.1));
    let asks = m.check().asks;
    assert_eq!(
        (asks.len(), asks[0].price, asks[DEPTH - 1].price),
        (DEPTH, 99, 214)
    );
}

#[test]
fn one_order_can_clear_a_full_book_of_strangers() {
    let names: Vec<&'static str> = (0..=2 * DEPTH).map(|i| &*format!("p{i}").leak()).collect();
    let m = Market::with(&names);
    for (i, name) in names[1..].iter().enumerate() {
        m.place(name, if i < DEPTH { sell(11, 5) } else { buy(10, 5) });
    }
    let book = m.check();
    assert_eq!((book.bids.len(), book.asks.len()), (DEPTH, DEPTH));
    let all = 5 * DEPTH as u64;
    assert_eq!(m.place(names[0], buy(11, all)).traded, all);
    assert_eq!(m.place(names[0], sell(10, all)).traded, all);
    let book = m.check();
    assert_eq!((book.bids, book.asks), (vec![], vec![]));
}

#[test]
fn it_is_set_up_once_and_only_soundly() {
    let m = Market::new();
    let set_up = |quote: &'static str, lot| {
        m.run("mallory", move || {
            let (base, quote) = (Address::new(who("base")), Address::new(who(quote)));
            app().initialize(&base, &quote, lot, 1);
        })
    };
    set_up("quote", 1).fails(ExchangeError::AlreadyInitialized);
    let config: Config = m.run("anyone", || app().config()).assert_return_as();
    assert_eq!((config.lot, config.least), (LOT as u64, 5));

    exchange::register_mock_contract(&m.env).deploy_contract_to(&who("another"));
    for (quote, lot) in [("base", 1), ("quote", 0)] {
        let result = m.run("mallory", move || {
            ExchangeClient::new(&who("another")).initialize(
                &Address::new(who("base")),
                &Address::new(who(quote)),
                lot,
                1,
            );
        });
        result.fails(ExchangeError::BadConfig);
    }
}

/// Random calls: the tokens held always equal the open orders, the book stays
/// sorted and uncrossed, and no token is made or lost.
fn play(mut seed: u64) {
    let m = Market::new();
    let mut roll = |n: u64| {
        seed = seed
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (seed >> 33) % n
    };
    let (mut trades, mut pushed, mut cancelled) = (0, 0, 0);
    for _ in 0..200 {
        let name = PLAYERS[roll(4) as usize];
        if roll(6) == 0 {
            let book = m.book();
            let all: Vec<_> = book.bids.iter().chain(&book.asks).collect();
            if !all.is_empty() {
                let order = all[roll(all.len() as u64) as usize];
                let name = PLAYERS.into_iter().find(|n| who(n) == order.owner).unwrap();
                m.cancel(name, order.id).assert_success();
                cancelled += 1;
            }
        } else {
            let orders = (0..1 + roll(5))
                .map(|_| {
                    let low = roll(2) == 0;
                    let price = if low { 105 - roll(40) } else { 95 + roll(40) };
                    NewOrder {
                        // Mostly bids below and asks above, now and then the reverse.
                        buy: low != (roll(12) == 0),
                        price,
                        lots: 5 + roll(60),
                        rest: roll(8) > 0,
                    }
                })
                .collect();
            let result = m.send(name, orders, roll(25) == 0);
            trades += result.filter_events::<TradeEvent>(&who("exchange")).len();
            pushed += result
                .filter_events::<PushedOutEvent>(&who("exchange"))
                .len();
        }
        m.check();
        let all = PLAYERS.iter().chain(&["exchange"]).map(|n| m.held(n));
        let sum = all.fold((0, 0), |a, b| (a.0 + b.0, a.1 + b.1));
        assert_eq!(sum, (FUND * 4, FUND * 4));
    }
    assert!(
        trades > 40 && cancelled > 10,
        "{trades} trades, {cancelled} cancelled"
    );
    println!("{trades} trades, {pushed} pushed out, {cancelled} cancelled");
}

#[test]
fn an_order_that_a_later_one_of_its_call_took_off_is_not_reported_as_open() {
    let open = |result: TransactResult| -> Vec<u64> {
        let placed: Vec<Placed> = result.assert_return_as();
        placed.iter().map(|p| p.open).collect()
    };
    let m = Market::new();
    // An older order of the same account gives way.
    assert_eq!(
        open(m.send("alice", vec![sell(100, 5), buy(100, 5)], false)),
        [0, 5]
    );
    m.send("alice", vec![], true).assert_success();
    // A full side drops its worst.
    for (name, count) in [("bob", MINE), ("carol", DEPTH - MINE - 1)] {
        m.send(name, vec![sell(50, 5); count], false)
            .assert_success();
    }
    assert_eq!(
        open(m.send("alice", vec![sell(100, 5), sell(99, 5)], false)),
        [0, 5]
    );
    m.check();
}

#[test]
fn the_books_always_balance_1() {
    play(1);
}

#[test]
fn the_books_always_balance_2() {
    play(2);
}

#[test]
fn the_books_always_balance_3() {
    play(3);
}
