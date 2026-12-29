use exchange::*;
use flyby_engine::*;
use flyby_token::ERC20Client;
use thruput_sdk::stats::gas_remaining;
use thruput_sdk::*;

#[path = "../../../../engine/testapp/pairs.rs"]
mod pairs;
use pairs::every_two_in_one_block;
#[path = "../../../../engine/testapp/holds.rs"]
mod holds;
use holds::Holds;

const FUND: i128 = 1_000_000_000_000;
const LOT: i128 = 100;
const HOME: StellarAddress = StellarAddress::Contract([7; 32]);
/// The number that the market's record goes by: nothing arrived before it.
const ID: u64 = 1;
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

fn port() -> FlybyPortClient {
    FlybyPortClient::new(&who("port"))
}

fn feed() -> FlybyFeedClient {
    FlybyFeedClient::new(&who("feed"))
}

fn link() -> Link {
    Link {
        port: Address::new(who("port")),
        home: HOME,
    }
}

fn buy(price: u64, lots: u64) -> NewOrder {
    NewOrder {
        buy: true,
        price,
        lots,
        rest: true,
        until: 0,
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
    said: Holds,
    names: Vec<&'static str>,
}

impl Market {
    fn new() -> Self {
        Self::with(&PLAYERS)
    }

    fn with(names: &[&'static str]) -> Self {
        let env = TestEnvironment::no_cost();
        if std::env::var("BUILT").is_ok() {
            // What is shipped, with the gas and the memory that it takes.
            for (file, places) in [
                ("flyby_port", &["port"][..]),
                ("flyby_feed", &["feed"]),
                ("flyby_token", &["base", "quote"]),
                ("exchange", &["exchange"]),
            ] {
                let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../contracts/engine");
                let contract = load_rv32_contract(format!("{folder}/{file}.rv32a"));
                env.setup_create_contract(&contract);
                for at in places {
                    env.setup_create_deployment(&who(at), &contract);
                }
            }
        } else {
            flyby_port::register_mock_contract(&env).deploy_contract_to(&who("port"));
            flyby_feed::register_mock_contract(&env).deploy_contract_to(&who("feed"));
            let token = flyby_token::register_mock_contract(&env);
            token.deploy_contract_to(&who("base"));
            token.deploy_contract_to(&who("quote"));
            exchange::register_mock_contract(&env).deploy_contract_to(&who("exchange"));
        }
        let m = Market {
            env,
            said: Holds::default(),
            names: names.to_vec(),
        };
        m.run("owner", || {
            port().initialize(&who("operator"));
            feed().initialize(&who("operator"));
            base().initialize(&who("owner"));
            quote().initialize(&who("owner"));
            app().initialize(
                &Address::new(who("base")),
                &Address::new(who("quote")),
                LOT as u64,
                5,
                &Address::new(who("feed")),
                &link(),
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
        let result = self.env.transact(|tx| tx.call(&who(caller)).run(f));
        self.said.hear(&result, &[who("base"), who("quote")]);
        result
    }

    /// The feed says that the pair is worth this much, as the book counts it.
    fn worth(&self, price: u64) {
        let price = price * 100_000_000 / LOT as u64;
        let push = move || feed().push(price, 0, u64::MAX);
        self.run("operator", push).assert_success();
        self.env.advance_block();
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

    fn receive(&self, arrival: u64, app: StellarAddress, state: Vec<u8>) -> TransactResult {
        let result = self.run("operator", move || {
            let key = b"market".as_slice().try_into().unwrap();
            let state = state.as_slice().try_into().unwrap();
            let data = [].as_slice().try_into().unwrap();
            port().receive(arrival, &who("exchange"), &app, key, state, data)
        });
        self.env.advance_block();
        result
    }

    fn release(&self, by: &str, id: u64) -> TransactResult {
        let release = move || FlybyAppClient::new(&who("exchange")).flyby_release(id);
        let result = self.run(by, release);
        self.env.advance_block();
        result
    }

    /// Asks for a save this many seconds from now.
    fn save_in(&self, seconds: u32) -> TransactResult {
        self.at(self.now() + seconds);
        let result = self.run("anyone", || app().save());
        self.env.advance_block();
        result
    }

    fn kept(&self) -> Kept {
        self.run("anyone", || app().kept()).assert_return_as()
    }

    /// Starts a block at a second still to come.
    fn at(&self, second: u32) {
        self.env
            .advance_block_at(TimePoint::new(second as u64 * 1_000_000_000));
    }

    fn now(&self) -> u32 {
        let at: TimePoint = self.run("anyone", get_block_timepoint).assert_return_as();
        (*at / 1_000_000_000) as u32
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
        // Everybody's offers are said to be theirs, to the last unit.
        for name in &self.names {
            let sum = |side: &[Order], each: fn(&Order) -> i128| -> i128 {
                let mine = side.iter().filter(|o| o.owner == who(name));
                mine.map(each).sum()
            };
            let theirs = [
                ("base", sum(&book.asks, |o| o.lots as i128 * LOT)),
                (
                    "quote",
                    sum(&book.bids, |o| o.price as i128 * o.lots as i128),
                ),
            ];
            for (token, amount) in theirs {
                let said = self.said.of(who(token), who("exchange"), who(name));
                assert_eq!(said, amount, "{name}, {token}");
            }
        }
        let depth: Depth = self.run("anyone", || app().depth()).assert_return_as();
        let now = self.now();
        let live = |o: &&Order| o.until == 0 || now < o.until;
        for (side, shown) in [(&book.bids, depth.bids), (&book.asks, depth.asks)] {
            assert!(side.len() <= DEPTH && side.iter().all(|o| o.lots > 0));
            let mut levels: Vec<(u64, u64)> = vec![];
            for o in side.iter().filter(live) {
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
        let best = |side: &[Order]| side.iter().find(live).cloned();
        if let (Some(bid), Some(ask)) = (best(&book.bids), best(&book.asks)) {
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
fn a_full_side_of_equal_orders_keeps_the_best_prices() {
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
fn a_side_full_of_small_orders_makes_way_for_larger_ones() {
    let m = Market::new();
    m.worth(999);
    let large: Vec<_> = (0..5)
        .flat_map(|i| [sell(1000 + i, 50), buy(500 - i, 60)])
        .collect();
    m.send("alice", large, false).assert_success();
    for name in ["bob", "carol"] {
        m.send(name, vec![sell(999, 5); MINE], true)
            .assert_success();
    }
    let book = m.check();
    assert_eq!((book.asks.len(), book.bids.len()), (DEPTH, 5));
    assert_eq!(book.asks.iter().filter(|o| o.lots == 50).count(), 5);
    // Among equals the newest went, and one more finds no room.
    let carols: Vec<_> = book
        .asks
        .iter()
        .filter(|o| o.owner == who("carol"))
        .collect();
    assert_eq!(carols.len(), DEPTH - MINE - 5);
    let newest = carols.last().unwrap().id;
    assert_eq!(m.place("dave", sell(999, 5)).open, 0);
    // Asking a high price promises no more tokens, and nobody would take them.
    let before = m.held("dave");
    assert_eq!(m.place("dave", sell(1_000_000, 50)).open, 0);
    assert_eq!(m.held("dave"), before);
    // A thousandth from the feed's price, it has to be twice as large.
    assert_eq!(m.place("dave", sell(1000, 9)).open, 0);
    assert_eq!(m.place("dave", sell(1000, 11)).open, 11);
    assert!(m.check().asks.iter().all(|o| o.id != newest));

    for name in ["bob", "carol"] {
        m.send(name, vec![buy(501, 5); MINE], true).assert_success();
    }
    let bids = m.check().bids;
    assert_eq!(bids.iter().filter(|o| o.lots == 60).count(), 5);
    // A bid promises what it would pay.
    assert_eq!(m.place("dave", buy(500, 5)).open, 0);
    assert_eq!(m.place("dave", buy(499, 30)).open, 30);
    m.check();
    for name in PLAYERS {
        m.send(name, vec![], true).assert_success();
        assert_eq!(m.held(name), (FUND, FUND));
    }
}

#[test]
fn a_call_that_changes_nothing_writes_nothing() {
    let m = Market::new();
    let last = m.place("alice", sell(100, 5)).id;
    let nothing = NewOrder {
        rest: false,
        ..buy(99, 5)
    };
    for (orders, replace) in [(vec![], false), (vec![], true), (vec![nothing], false)] {
        let result = m.send("bob", orders, replace);
        assert_eq!(result.filter_events::<BookEvent>(&who("exchange")).len(), 0);
    }
    assert_eq!(m.place("alice", sell(101, 5)).id, last + 1);
}

#[test]
fn an_order_whose_time_is_over_does_not_trade_and_its_owner_gets_it_back() {
    let m = Market::new();
    let until = m.now() + 100;
    let short = |order| NewOrder { until, ..order };
    let ask = m.place("alice", short(sell(100, 10))).id;
    m.place("alice", short(buy(90, 10)));
    m.place("bob", sell(101, 10));
    m.at(until - 1);
    let result = m.run("carol", || app().place(&vec![buy(100, 5)], false));
    let placed: Vec<Placed> = result.assert_return_as();
    assert_eq!(placed[0].traded, 5);
    m.at(until);
    let placed = m.place("carol", buy(101, 7));
    assert_eq!((placed.traded, placed.quote), (7, 707));
    // It is in nobody's way, and still its owner's.
    assert_eq!(m.place("carol", buy(100, 5)).open, 5);
    // Nor does one that comes too late trade.
    let late = m.place("dave", short(sell(90, 5)));
    assert_eq!((late.traded, late.open), (0, 0));
    let book = m.check();
    assert_eq!(lots(&book.asks), [(100, 5), (101, 3)]);
    assert_eq!(lots(&book.bids), [(100, 5), (90, 10)]);
    m.cancel("alice", ask).assert_success();
    m.send("alice", vec![], true).assert_success();
    assert_eq!(m.held("alice"), (FUND - 5 * LOT, FUND + 500));
    m.check();
}

#[test]
fn large_offers_far_from_the_market_do_not_push_out_those_near_it() {
    let m = Market::with(&["alice", "bob", "carol", "dave", "erin"]);
    m.worth(1005);
    m.send(
        "alice",
        vec![buy(1000, 5), buy(995, 5), sell(1010, 5), sell(1015, 5)],
        false,
    )
    .assert_success();
    for name in ["bob", "carol", "dave", "erin"] {
        // Each holds more of its token than those of alice do.
        let far: Vec<_> = (0..MINE / 2)
            .flat_map(|_| [buy(10, 600), sell(20_000, 50)])
            .collect();
        m.send(name, far, false).assert_success();
    }
    let book = m.check();
    assert_eq!((book.bids.len(), book.asks.len()), (DEPTH, DEPTH));
    let near = |side: &[Order]| {
        side.iter()
            .take(2)
            .map(|o| (o.price, o.lots))
            .collect::<Vec<_>>()
    };
    assert_eq!(near(&book.bids), [(1000, 5), (995, 5)]);
    assert_eq!(near(&book.asks), [(1010, 5), (1015, 5)]);
}

/// With nobody on the other side nothing trades with them, however absurd their price.
#[test]
fn tiny_orders_at_an_absurd_price_push_nobody_out() {
    let crowd = ["bob", "carol", "dave", "erin"];
    // Without a price, with a new one, and with old ones that are a hundredth off.
    for market in [None, Some(11_430), Some(11_300), Some(11_550)] {
        let m = Market::with(&["alice", "bob", "carol", "dave", "erin"]);
        if let Some(price) = market {
            m.worth(price);
            m.at(m.now() + 3_600);
        }
        for (honest, absurd) in [
            (
                sell(11_430, 1_000),
                [1, 1_000, 5_700, 11_400].map(|price| sell(price, 5)),
            ),
            (
                buy(11_400, 1_000),
                [100_000, 50_000, 22_860, 11_430].map(|price| buy(price, 5)),
            ),
        ] {
            m.send("alice", vec![honest; MINE], true).assert_success();
            for tiny in absurd {
                for name in crowd {
                    m.send(name, vec![tiny.clone(); MINE / 2], true)
                        .assert_success();
                }
                let book = m.check();
                let side = [book.asks, book.bids].concat();
                assert_eq!(side.len(), DEPTH);
                let hers = side.iter().filter(|o| o.owner == who("alice")).count();
                assert_eq!(hers, MINE);
            }
            for name in crowd.into_iter().chain(["alice"]) {
                m.send(name, vec![], true).assert_success();
            }
        }
    }
}

/// Or whoever has a little more than the others could have the side to themselves, at a worse price.
#[test]
fn orders_a_little_behind_the_best_price_do_not_push_out_those_at_it() {
    let m = Market::new();
    m.worth(10_000);
    let near: Vec<_> = (0..5).map(|i| sell(10_000 + 10 * i, 10)).collect();
    m.send("alice", near, false).assert_success();
    for name in ["bob", "carol"] {
        m.send(name, vec![sell(10_190, 25); MINE], false)
            .assert_success();
    }
    let asks = m.check().asks;
    assert_eq!(asks.len(), DEPTH);
    assert_eq!(asks.iter().filter(|o| o.owner == who("alice")).count(), 5);
    // Nor do they keep a better one out.
    assert!(m.place("dave", sell(10_050, 10)).open > 0);
}

#[test]
fn a_full_side_gives_up_an_order_whose_time_is_over_first() {
    let m = Market::new();
    let until = m.now() + 100;
    let short = NewOrder {
        until,
        ..sell(100, 1000)
    };
    m.place("alice", short);
    for (name, count) in [("bob", MINE), ("carol", MINE - 1)] {
        m.send(name, vec![sell(99, 60); count], false)
            .assert_success();
    }
    assert_eq!(m.place("dave", sell(98, 5)).open, 0);
    m.at(until);
    assert_eq!(m.place("dave", sell(98, 5)).open, 5);
    assert_eq!(m.held("alice"), (FUND, FUND));
    assert!(m.check().asks.iter().all(|o| o.until == 0));
}

#[test]
fn one_account_takes_no_more_than_its_share_of_a_full_side_from_others() {
    let names: Vec<&'static str> = (0..=DEPTH).map(|i| &*format!("p{i}").leak()).collect();
    let m = Market::with(&names);
    let until = m.now() + 100;
    for (i, name) in names[1..].iter().enumerate() {
        let until = if i == 0 { until } else { 0 };
        let (ask, bid) = (sell(100, 5), buy(90, 5));
        m.send(name, vec![NewOrder { until, ..ask }, bid], false)
            .assert_success();
    }
    let strangers = |side: &[Order]| side.iter().filter(|o| o.owner != who(names[0])).count();
    // Far more than all the others offer together, in one call and again and again.
    let large = [vec![sell(99, 500); MINE / 2], vec![buy(91, 500); MINE / 2]].concat();
    for replace in [false, true, true] {
        m.send(names[0], large.clone(), replace).assert_success();
        let book = m.check();
        assert_eq!((book.asks.len(), book.bids.len()), (DEPTH, DEPTH));
        assert_eq!(strangers(&book.asks), DEPTH - SHARE);
        assert_eq!(strangers(&book.bids), DEPTH - SHARE);
    }
    let one_sided = m.send(names[0], vec![sell(99, 500); MINE], true);
    assert!(
        one_sided
            .filter_events::<PushedOutEvent>(&who("exchange"))
            .is_empty()
    );
    let placed: Vec<Placed> = one_sided.assert_return_as();
    assert_eq!(placed.iter().filter(|p| p.open > 0).count(), SHARE);
    // One that is over still makes way for it.
    m.at(until);
    m.place(names[0], sell(99, 500));
    assert_eq!(strangers(&m.check().asks), DEPTH - SHARE - 1);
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

/// Everybody in a full book is paid by one call, which then fills its caller's places. The gas is measured on what was built last with `BUILT=1`.
#[test]
fn the_largest_call_is_far_from_the_gas_there_is() {
    let names: Vec<&'static str> = (0..=2 * DEPTH).map(|i| &*format!("p{i}").leak()).collect();
    let m = Market::with(&names);
    for (i, name) in names[1..].iter().enumerate() {
        m.place(name, if i < DEPTH { sell(11, 5) } else { buy(10, 5) });
    }
    let all = 5 * DEPTH as u64;
    let rest = (0..MINE as u64 - 2).map(|i| {
        if i % 2 == 0 {
            buy(9 - i / 2, 5)
        } else {
            sell(12 + i / 2, 5)
        }
    });
    let orders: Vec<_> = [buy(11, all), sell(10, all)]
        .into_iter()
        .chain(rest)
        .collect();
    let ran = m.run(names[0], move || {
        let before = gas_remaining();
        app().place(&orders, false);
        before - gas_remaining()
    });
    m.env.advance_block();
    let gas = ran.assert_return_as::<u64>();
    println!("the largest call: {gas} gas");
    assert!(gas < 15_000_000, "{gas}");
    let book = m.check();
    let theirs = |side: &[Order]| side.iter().filter(|o| o.owner != who(names[0])).count();
    assert_eq!((theirs(&book.bids), theirs(&book.asks)), (0, 0));
    assert_eq!(book.bids.len() + book.asks.len(), MINE - 2);
}

#[test]
fn it_is_set_up_once_and_only_soundly() {
    let m = Market::new();
    let set_up = |quote: &'static str, lot| {
        m.run("mallory", move || {
            let (base, quote) = (Address::new(who("base")), Address::new(who(quote)));
            let feed = Address::new(who("feed"));
            app().initialize(&base, &quote, lot, 1, &feed, &link());
        })
    };
    set_up("quote", 1).fails(ExchangeError::AlreadyInitialized);
    let config: Config = m.run("anyone", || app().config()).assert_return_as();
    assert_eq!((config.lot, config.least), (LOT as u64, 5));

    exchange::register_mock_contract(&m.env).deploy_contract_to(&who("another"));
    for (quote, lot) in [("base", 1), ("quote", 0), ("quote", 3)] {
        let result = m.run("mallory", move || {
            ExchangeClient::new(&who("another")).initialize(
                &Address::new(who("base")),
                &Address::new(who(quote)),
                lot,
                1,
                &Address::new(who("feed")),
                &link(),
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
    let (mut trades, mut pushed, mut cancelled, mut expired) = (0, 0, 0, 0);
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
            let now = m.now();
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
                        until: if roll(3) == 0 {
                            now + roll(20) as u32
                        } else {
                            0
                        },
                    }
                })
                .collect();
            let result = m.send(name, orders, roll(25) == 0);
            trades += result.filter_events::<TradeEvent>(&who("exchange")).len();
            pushed += result
                .filter_events::<PushedOutEvent>(&who("exchange"))
                .len();
        }
        let now = m.now();
        let book = m.check();
        let all = book.bids.iter().chain(&book.asks);
        expired += all.filter(|o| o.until != 0 && o.until <= now).count();
        m.at(now + 1 + roll(3) as u32);
        let all = PLAYERS.iter().chain(&["exchange"]).map(|n| m.held(n));
        let sum = all.fold((0, 0), |a, b| (a.0 + b.0, a.1 + b.1));
        assert_eq!(sum, (FUND * 4, FUND * 4));
    }
    println!("{trades} trades, {pushed} pushed out, {cancelled} cancelled, {expired} expired");
    assert!(trades > 40 && pushed > 5 && cancelled > 10 && expired > 10);
    for name in PLAYERS {
        m.send(name, vec![], true).assert_success();
    }
    assert_eq!(m.held("exchange"), (0, 0));
}

/// What Stellar was sent: the times and counts, and then the amounts.
fn sent(result: &TransactResult) -> ([u64; 4], [i128; 10]) {
    let events = result.filter_events::<CommitEvent>(&who("port"));
    assert_eq!(events.len(), 1);
    let state = events[0].payload().state.as_slice();
    assert_eq!(state.len(), 192);
    let part = |i: usize| state[32 + i * 16..][..16].try_into().unwrap();
    (
        std::array::from_fn(|i| u64::from_be_bytes(state[i * 8..][..8].try_into().unwrap())),
        std::array::from_fn(|i| i128::from_be_bytes(part(i))),
    )
}

/// The price of one whole token, for one of a lot.
fn whole(price: i128) -> i128 {
    price * 10_000_000 / LOT
}

#[test]
fn stellar_gets_the_market_once_a_minute() {
    let m = Market::new();
    let began = m.kept().tally.from;
    assert!((1..=m.now() as u64).contains(&began));
    m.save_in(100).fails(ExchangeError::WrongRecord);
    m.place("alice", sell(12, 50));
    m.place("bob", buy(12, 10));
    m.receive(ID, HOME, vec![]).assert_success();
    assert!(m.kept().record.unwrap().saved > began);
    m.save_in(50).fails(ExchangeError::TooSoon);
    m.place("alice", sell(9, 5));
    m.place("bob", buy(9, 5));
    m.place("bob", buy(8, 30));
    // Over by the time it is saved, and still owed to its owner.
    let gone = NewOrder {
        until: m.now() + 5,
        ..buy(10, 7)
    };
    assert_eq!(m.place("carol", gone).open, 7);
    m.run("dave", || base().transfer(&who("exchange"), 1))
        .assert_success();
    m.env.advance_block();
    let (times, amounts) = sent(&m.save_in(60));
    let Kept { tally, record } = m.kept();
    // The trade from before the record came counts too, and `from` is not later than it.
    assert_eq!(times, [record.unwrap().saved, began, 2, tally.at]);
    let (held, owed) = (40 * LOT + 1, 8 * 30 + 10 * 7);
    assert_eq!(amounts[..3], [whole(9), whole(12), whole(9)]);
    assert_eq!(amounts[3..6], [15 * LOT, whole(8), whole(12)]);
    assert_eq!(amounts[6..], [held, 40 * LOT, owed, owed]);
    // The next one counts from there, and the last price stays.
    m.save_in(1).fails(ExchangeError::TooSoon);
    let (after, amounts) = sent(&m.save_in(60));
    assert_eq!(after[1..], [times[0], 2, times[3]]);
    assert_eq!(amounts[..4], [whole(9), 0, 0, 0]);
    assert_eq!(m.held("exchange"), (held, owed));
}

#[test]
fn a_save_changes_no_offer_and_can_share_a_block_with_a_trade() {
    let m = Market::new();
    m.receive(ID, HOME, vec![]).assert_success();
    m.place("alice", sell(12, 50));
    m.place("bob", buy(12, 10));
    let book = m.check();
    let (_, amounts) = sent(&m.save_in(60));
    assert_eq!(m.check(), book);
    assert_eq!(amounts[6..8], [40 * LOT; 2]);
    // With nothing traded since, it leaves the book alone, and both go through.
    m.at(m.now() + 60);
    m.run("bob", || app().place(&vec![buy(12, 10)], false))
        .assert_success();
    let (_, amounts) = sent(&m.run("anyone", || app().save()));
    m.env.advance_block();
    assert_eq!(amounts[6..8], [40 * LOT; 2]);
    assert_eq!(m.kept().tally.trades, 2);
    assert_eq!(lots(&m.check().asks), [(12, 30)]);
}

#[test]
fn the_record_goes_home_and_the_next_one_goes_on_from_it() {
    let m = Market::new();
    m.receive(ID, HOME, vec![]).assert_success();
    m.place("alice", sell(12, 50));
    m.place("bob", buy(12, 10));
    m.release("alice", ID).fails(ExchangeError::NotAllowed);
    m.release("operator", ID + 1)
        .fails(ExchangeError::WrongRecord);
    let (times, amounts) = sent(&m.release("operator", ID));
    assert_eq!((times[2], amounts[0], amounts[3]), (1, whole(12), 10 * LOT));
    m.release("operator", ID).fails(ExchangeError::WrongRecord);
    m.save_in(100).fails(ExchangeError::WrongRecord);
    // The market goes on meanwhile, and offers can leave.
    m.place("bob", buy(12, 5));
    m.send("alice", vec![], true).assert_success();
    assert_eq!(m.held("exchange"), (0, 0));

    let mut state = Vec::new();
    for time in times {
        state.extend(time.to_be_bytes());
    }
    for amount in amounts {
        state.extend(amount.to_be_bytes());
    }
    let elsewhere = StellarAddress::Contract([9; 32]);
    m.receive(ID + 1, elsewhere, state.clone())
        .fails(ExchangeError::WrongRecord);
    m.receive(ID + 1, HOME, vec![1; 5])
        .fails(ExchangeError::WrongRecord);
    m.receive(ID + 1, HOME, state.clone()).assert_success();
    assert_eq!(m.kept().tally.trades, 2);
    m.receive(ID + 2, HOME, state.clone())
        .fails(ExchangeError::WrongRecord);
    // A market of a new session knows the last price before anybody trades there.
    let new = Market::new();
    new.receive(ID, HOME, state).assert_success();
    let tally = new.kept().tally;
    assert_eq!((tally.trades, tally.last, tally.at), (1, 12, times[3]));
}

#[test]
fn only_the_port_brings_the_record() {
    let m = Market::new();
    m.run("operator", || {
        let empty = [].as_slice();
        let key = b"market".as_slice().try_into().unwrap();
        let (state, data) = (empty.try_into().unwrap(), empty.try_into().unwrap());
        FlybyAppClient::new(&who("exchange")).flyby_receive(ID, &HOME, key, state, data)
    })
    .fails(ExchangeError::NotAllowed);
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

/// `BUILT=1 cargo test -p exchange costs -- --ignored --nocapture` measures what was built last.
#[test]
#[ignore = "a measurement"]
fn costs() {
    let m = Market::new();
    let measure = |what: &str, name: &str, orders: Vec<NewOrder>, replace: bool| {
        let ran = m.run(name, move || {
            let before = gas_remaining();
            app().place(&orders, replace);
            before - gas_remaining()
        });
        m.env.advance_block();
        println!("{what}: {} gas", ran.assert_return_as::<u64>());
    };
    let ladder = |by: u64| -> Vec<NewOrder> {
        let buys = (0..8).map(|i| buy(10_000 - by - i, 500));
        buys.chain((0..8).map(|i| sell(10_010 + by + i, 500)))
            .collect()
    };
    let now = |order: NewOrder| {
        vec![NewOrder {
            rest: false,
            ..order
        }]
    };
    measure(
        "an offer in an empty book",
        "bob",
        vec![buy(9_000, 5)],
        false,
    );
    measure("sixteen offers", "alice", ladder(0), true);
    measure("the same moved", "alice", ladder(1), true);
    measure("an offer beside them", "bob", vec![buy(9_001, 5)], false);
    measure("a trade with one", "carol", now(buy(11_000, 100)), false);
    measure("the next", "carol", now(sell(9_500, 100)), false);
    measure("a trade with four", "carol", now(buy(11_000, 2_000)), false);
    let bids = m.book().bids;
    let id = bids.iter().find(|o| o.owner == who("bob")).unwrap().id;
    let ran = m.run("bob", move || {
        let before = gas_remaining();
        app().cancel(id);
        before - gas_remaining()
    });
    m.env.advance_block();
    println!("a cancel: {} gas", ran.assert_return_as::<u64>());
    for (name, by) in [("alice", 1), ("bob", 20), ("carol", 40), ("dave", 60)] {
        m.send(name, ladder(by), true).assert_success();
    }
    let book = m.check();
    assert_eq!((book.bids.len(), book.asks.len()), (DEPTH, DEPTH));
    m.receive(ID, HOME, vec![]).assert_success();
    m.at(m.now() + 60);
    let ran = m.run("anyone", || {
        let before = gas_remaining();
        app().save();
        before - gas_remaining()
    });
    m.env.advance_block();
    println!("a save: {} gas", ran.assert_return_as::<u64>());
    measure("a full book moved", "alice", ladder(2), true);
    measure(
        "a trade in a full book",
        "bob",
        now(buy(11_000, 100)),
        false,
    );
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

#[test]
fn whatever_two_calls_share_a_block_every_order_is_paid_for_once() {
    every_two_in_one_block::<Market>(
        &[
            ("carol buys", |m| {
                m.run("carol", || app().place(&vec![buy(110, 50)], false))
            }),
            ("dave sells", |m| {
                m.run("dave", || app().place(&vec![sell(90, 80)], false))
            }),
            ("bob replaces his order", |m| {
                m.run("bob", || app().place(&vec![sell(105, 70)], true))
            }),
            ("bob cancels it", |m| m.run("bob", || app().cancel(2))),
            ("the record goes home", |m| {
                m.run("operator", || {
                    FlybyAppClient::new(&who("exchange")).flyby_release(ID)
                })
            }),
        ],
        || {
            let m = Market::new();
            m.receive(ID, HOME, vec![]).assert_success();
            m.place("alice", buy(100, 60));
            m.place("bob", sell(105, 60));
            // Whose tokens are there to be lost, should bob be paid twice.
            m.place("alice", sell(120, 200));
            m
        },
        |m| m.env.advance_block(),
        |m| {
            for name in PLAYERS {
                m.send(name, vec![], true).assert_success();
            }
            for token in [base, quote] {
                let left: i128 = m
                    .run("anyone", move || token().get_balance_of(&who("exchange")))
                    .assert_return_as();
                assert_eq!(left, 0, "with every order taken off");
            }
        },
    );
}
