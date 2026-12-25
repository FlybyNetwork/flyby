use flyby_engine::*;
use flyby_token::ERC20Client;
use tapline::odds::{Market, multiplier};
use tapline::*;
use thruput_sdk::*;

const SECOND: u64 = 1_000_000_000;
const PRICE: u64 = 60_000;
const ROW: u64 = 10;
const ROW_NOW: u64 = PRICE / ROW;
const FUND: i128 = 1_000_000;
const PLAYERS: [&str; 3] = ["alice", "bob", "carol"];

fn who(name: &str) -> ContractAddress {
    ContractAddress::named(name)
}

fn feed() -> FlybyFeedClient {
    FlybyFeedClient::new(&who("feed"))
}

fn token() -> ERC20Client {
    ERC20Client::new(&who("token"))
}

fn app() -> TaplineClient {
    TaplineClient::new(&who("tapline"))
}

trait Fails {
    fn fails(&self, with: TaplineError);
}

impl Fails for TransactResult {
    fn fails(&self, with: TaplineError) {
        assert_eq!(self.assert_abort_as::<TaplineError>(), with);
    }
}

struct Game {
    env: TestEnvironmentHandle,
    /// The column that starts at time zero of the test.
    column: u64,
    now: std::cell::Cell<u64>,
}

impl Game {
    /// A funded pool and a price that wobbles by a row each second.
    fn new() -> Self {
        let env = TestEnvironment::no_cost();
        flyby_token::register_mock_contract(&env).deploy_contract_to(&who("token"));
        flyby_feed::register_mock_contract(&env).deploy_contract_to(&who("feed"));
        tapline::register_mock_contract(&env).deploy_contract_to(&who("tapline"));
        let now = env
            .transact(|tx| tx.call(&who("owner")).run(get_block_timepoint))
            .assert_return_as::<TimePoint>();
        let g = Game {
            env,
            // Ten past an hour and five seconds: neither a time that nothing is sold at, nor a whole minute.
            column: (*now / SECOND / 3600 + 1) * 3600 / COLUMN + 121,
            now: 0.into(),
        };
        g.run("owner", || {
            feed().initialize(&who("owner"));
            token().initialize(&who("owner"));
            app().initialize(
                &who("owner"),
                &Address::new(who("token")),
                &Address::new(who("feed")),
                ROW,
                10,
            );
        })
        .assert_success();
        g.env.advance_block();
        for name in ["owner"].into_iter().chain(PLAYERS) {
            g.run("owner", move || token().mint(&who(name), FUND))
                .assert_success();
            g.run(name, || token().adjust_allowance(&who("tapline"), FUND))
                .assert_success();
        }
        g.env.advance_block();
        g.run("owner", || app().fund(FUND)).assert_success();
        for second in 0..70 {
            g.price(-70_000 + second * 1000, PRICE + second as u64 % 2 * ROW);
        }
        g.price(0, PRICE);
        g
    }

    fn run<R: xdr::WriteXDR + 'static>(
        &self,
        caller: &str,
        f: impl FnOnce() -> R + std::panic::UnwindSafe + 'static,
    ) -> TransactResult {
        self.env.transact(|tx| tx.call(&who(caller)).run(f))
    }

    /// Posts a price `ms` milliseconds from time zero, then opens a block
    /// that can see it.
    fn price(&self, ms: i64, price: u64) {
        let start = (self.column * COLUMN * SECOND) as i64;
        self.at((start + ms * 1_000_000) as u64);
        self.run("owner", move || feed().push(price, 0, u64::MAX))
            .assert_success();
        self.next_block();
    }

    fn at(&self, time: u64) {
        self.now.set(time);
        self.env.advance_block_at(TimePoint::new(time));
    }

    fn next_block(&self) {
        self.at(self.now.get());
    }

    /// Holds a price for every second of the column `ahead` columns on.
    fn hold(&self, ahead: u64, price: u64) {
        for second in 0..=COLUMN {
            let ms = ((ahead * COLUMN + second) * 1000) as i64;
            self.price(ms + 200, price);
        }
    }

    fn open(&self, ahead: u64) {
        let column = self.column + ahead;
        self.run("anyone", move || app().open(column))
            .assert_success();
        self.next_block();
    }

    fn tap(&self, name: &str, ahead: u64, row: u64, stake: i128, least: u32) -> TransactResult {
        let column = self.column + ahead;
        self.run(name, move || app().tap(column, row, stake, least))
    }

    fn settle(&self, name: &'static str, ahead: u64, row: u64) -> TransactResult {
        let column = self.column + ahead;
        self.run("anyone", move || app().settle(column, row, &who(name)))
    }

    fn close(&self, ahead: u64) -> TransactResult {
        let column = self.column + ahead;
        self.run("anyone", move || app().close(column))
    }

    fn tap_of(&self, name: &'static str, ahead: u64, row: u64) -> Option<Tap> {
        let column = self.column + ahead;
        self.run("anyone", move || app().tap_of(column, row, &who(name)))
            .assert_return_as()
    }

    fn balance(&self, name: &'static str) -> i128 {
        self.run("anyone", move || token().get_balance_of(&who(name)))
            .assert_return_as()
    }

    fn free(&self) -> i128 {
        self.run("anyone", || app().free()).assert_return_as()
    }

    fn room(&self, ahead: u64) -> Option<i128> {
        let column = self.column + ahead;
        self.run("anyone", move || app().room(column))
            .assert_return_as()
    }

    /// What the rows from six below the price to six above it pay.
    fn board(&self, ahead: u64) -> Vec<u32> {
        let column = self.column + ahead;
        self.run("anyone", move || app().board(column, 1, ROW_NOW - 6, 13))
            .assert_return_as()
    }
}

#[test]
fn a_hit_pays_before_its_column_is_over_and_a_miss_pays_nothing() {
    let g = Game::new();
    g.open(2);
    let above = ROW_NOW + 2;
    let below = ROW_NOW - 3;
    let pays = g.board(2)[8] as i128;
    assert!(pays > 100 && pays * 101 % 100 != 0);
    g.tap("alice", 2, above, 101, 0).assert_success();
    g.tap("bob", 2, below, 100, 0).assert_success();
    g.next_block();
    let payout = g.tap_of("alice", 2, above).unwrap().payout;
    assert_eq!(payout, 101 * pays / 100);
    assert_eq!(g.balance("alice"), FUND - 101);

    g.settle("alice", 2, above).fails(TaplineError::TooEarly);
    g.price(9_500, PRICE);
    g.price(10_100, PRICE + 2 * ROW);
    g.price(11_100, PRICE);
    g.settle("alice", 2, above).fails(TaplineError::TooEarly);
    g.price(12_100, PRICE);
    g.settle("bob", 2, below).fails(TaplineError::TooEarly);
    g.settle("alice", 2, above).assert_success();
    g.next_block();
    assert_eq!(g.balance("alice"), FUND - 101 + payout);
    g.settle("alice", 2, above).fails(TaplineError::NoTap);

    for second in 13..=15 {
        g.price(second * 1000 + 100, PRICE);
    }
    g.settle("bob", 2, below).assert_success();
    g.close(2).assert_success();
    g.next_block();
    assert_eq!(g.balance("bob"), FUND - 100);
    assert_eq!(g.free(), FUND + 201 - payout);
    assert_eq!(g.balance("tapline"), g.free());
}

#[test]
fn missing_prices_return_the_stake() {
    let g = Game::new();
    g.open(2);
    g.tap("alice", 2, ROW_NOW + 3, 100, 0).assert_success();
    // Prices stop before the column and come back after it.
    g.price(16_000, PRICE);
    g.settle("alice", 2, ROW_NOW + 3).assert_success();
    g.close(2).assert_success();
    g.next_block();
    assert_eq!(g.balance("alice"), FUND);
    assert_eq!(g.free(), FUND);
}

/// Alice's square lies between two prices with a gap in between, Bob's is touched.
fn over_a_gap(prices: &[(i64, u64)]) -> [i128; 3] {
    let g = Game::new();
    g.open(2);
    for (name, row) in [("alice", 2), ("bob", 3)] {
        g.tap(name, 2, ROW_NOW + row, 100, 0).assert_success();
    }
    g.next_block();
    let payout = g.tap_of("bob", 2, ROW_NOW + 3).unwrap().payout;
    for (ms, rows) in prices {
        g.price(*ms, PRICE + rows * ROW);
    }
    g.price(16_000, PRICE);
    g.settle("alice", 2, ROW_NOW + 2).assert_success();
    g.settle("bob", 2, ROW_NOW + 3).assert_success();
    g.close(2).assert_success();
    g.next_block();
    assert_eq!(g.balance("tapline"), g.free());
    [g.balance("alice") - FUND, g.balance("bob") - FUND, payout]
}

#[test]
fn a_second_without_a_price_counts_as_no_touch_for_everyone() {
    let [alice, bob, payout] = over_a_gap(&[(10_000, 0), (11_000, 0), (14_000, 3)]);
    assert_eq!((alice, bob), (-100, payout - 100));
}

#[test]
fn a_column_with_most_prices_missing_is_void_for_everyone() {
    let [alice, bob, _] = over_a_gap(&[(10_000, 0), (14_000, 3)]);
    assert_eq!((alice, bob), (0, 0));
}

/// The feed keeps a week. A result nobody settled by then cannot be read.
#[test]
fn a_late_win_is_paid_until_the_feed_forgets_it() {
    let g = Game::new();
    g.open(2);
    let hit = ROW_NOW + 3;
    for name in ["alice", "bob"] {
        g.tap(name, 2, hit, 100, 0).assert_success();
    }
    g.next_block();
    let payout = g.tap_of("alice", 2, hit).unwrap().payout;
    g.hold(2, PRICE + 3 * ROW);

    let week = 7 * 24 * 3600 * 1000;
    g.price(week, PRICE);
    g.settle("alice", 2, hit).assert_success();
    for second in 10..15 {
        g.price(week + second * 1000, PRICE);
    }
    g.settle("bob", 2, hit).assert_success();
    g.close(2).assert_success();
    g.next_block();
    assert_eq!(g.balance("alice"), FUND - 100 + payout);
    assert_eq!(g.balance("bob"), FUND);
    assert_eq!(g.balance("tapline"), g.free());
}

#[test]
fn taps_stop_when_the_price_cannot_be_trusted() {
    let g = Game::new();
    g.open(2);
    let row = ROW_NOW + 2;
    g.at(g.now.get() + SECOND * 6 / 10);
    g.tap("alice", 2, row, 100, 0).fails(TaplineError::Paused);
    assert!(g.board(2).iter().all(|pays| *pays == 0));

    // Nor while it races: here, over eight rows in five seconds on average.
    for second in 1..=9 {
        g.price(second * 1000, PRICE + second as u64 * 40 * ROW);
    }
    let far = ROW_NOW + 9 * 40;
    let column = g.column + 4;
    g.open(4);
    g.run("alice", move || app().tap(column, far, 100, 0))
        .fails(TaplineError::Paused);

    // A long silence means warming up again.
    g.price(15_000, PRICE);
    g.tap("alice", 4, row, 100, 0).fails(TaplineError::Paused);
}

#[test]
fn a_price_counts_for_half_a_second_and_warms_up_for_a_minute() {
    let g = Game::new();
    let sells = |g: &Game, ahead| {
        g.open(ahead);
        g.board(ahead)[8] > 0
    };
    g.price(1000, PRICE);
    g.at(g.now.get() + SECOND / 2);
    assert!(sells(&g, 3));
    g.at(g.now.get() + 1);
    assert!(!sells(&g, 4));
    // Away for a while, and back.
    for second in 0..=60 {
        g.price(12_000 + second * 1000, PRICE);
        if second > 58 {
            assert_eq!(
                sells(&g, 17 + second as u64 % 58),
                second == 60,
                "after {second} seconds"
            );
        }
    }
}

#[test]
fn a_column_sells_until_a_second_before_it_starts() {
    let g = Game::new();
    g.open(2);
    for second in 1..=9 {
        g.price(second * 1000, PRICE);
    }
    let row = ROW_NOW + 1;
    g.tap("alice", 2, row, 100, 0).assert_success();
    g.at(g.now.get() + 1);
    g.tap("bob", 2, row, 100, 0)
        .fails(TaplineError::ColumnClosed);
}

/// A climb raises the fast measure first, and the calm after it lowers it first.
#[test]
fn payouts_go_by_the_faster_of_the_two_measures_of_speed() {
    // Two minutes before the calm ends, the price went between two rows.
    for (climb, step, calm, then) in [
        (12, 2 * ROW, 0, None),
        (20, 4 * ROW, 45, Some(PRICE + ROW / 2)),
    ] {
        let g = Game::new();
        let (second, price) = (climb + calm, PRICE + climb * step);
        for s in 1..=second {
            g.price(s as i64 * 1000, PRICE + s.min(climb) * step);
        }
        let quote = g.run("anyone", || feed().quote());
        let Quote { fast, slow, .. } = quote.assert_return_as::<Option<Quote>>().unwrap();
        assert_eq!(fast > slow, calm == 0, "{fast} {slow}");
        let ahead = second / COLUMN + 3;
        g.open(ahead);
        let (column, row) = (g.column + ahead, price / ROW);
        let wait = (column * COLUMN * SECOND - g.now.get()) / 1_000_000;
        let pays = |level| {
            let far = tapline::odds::far(price, level, ROW, [then, None]);
            let low = if calm == 0 { price - 5 * step } else { price };
            let market = Market {
                price,
                level,
                far,
                low,
                high: price,
            };
            [0, 1, 2, 3].map(|up| {
                multiplier(&market, column * COLUMN, wait, (row + up) * ROW, ROW).unwrap_or(0)
            })
        };
        let board = g.run("anyone", move || app().board(column, 1, row, 4));
        assert_eq!(board.assert_return_as::<Vec<u32>>(), pays(fast.max(slow)));
        assert_ne!(pays(fast), pays(slow), "{fast} {slow}");
    }
}

/// The one second known from around then may be five off, and its middle counts.
#[test]
fn far_boxes_go_by_the_middle_of_the_nearest_second_known() {
    let g = Game::new();
    for second in (1..=4).chain(15..=130) {
        if second == 15 {
            g.price(15_000, PRICE + 60 * ROW);
        }
        g.price(second * 1000 + 500, PRICE + second as u64 / 3);
    }
    let (second, column) = (130, g.column + 29);
    g.open(29);
    let quote = g.run("anyone", || feed().quote());
    let Quote {
        price, fast, slow, ..
    } = quote.assert_return_as::<Option<Quote>>().unwrap();
    let from = g.column * COLUMN + second - 4;
    let last = g.run("anyone", move || feed().range(from, 5));
    let Range { low, high, .. } = last.assert_return_as::<Option<Range>>().unwrap();
    let then = PRICE + 5 + (60 * ROW - 5) / 2;
    let row = price / ROW + 4;
    let pays = |then| {
        let far = tapline::odds::far(price, fast.max(slow), ROW, [then, None]);
        let market = Market {
            price,
            level: fast.max(slow),
            far,
            low,
            high,
        };
        let wait = (column * COLUMN * SECOND - g.now.get()) / 1_000_000;
        multiplier(&market, column * COLUMN, wait, row * ROW, ROW).unwrap_or(0)
    };
    let board = g.run("anyone", move || app().board(column, 1, row, 1));
    assert_eq!(board.assert_return_as::<Vec<u32>>(), [pays(Some(then))]);
    assert_ne!(pays(Some(then)), pays(None));
}

#[test]
fn a_column_that_is_not_open_shows_no_prices() {
    let g = Game::new();
    assert!(g.board(3).iter().all(|pays| *pays == 0));
    g.open(3);
    assert!(g.board(3).iter().any(|pays| *pays > 0));
}

#[test]
fn it_does_not_start_without_a_row_or_a_least_stake() {
    let chain = TestEnvironment::no_cost();
    tapline::register_mock_contract(&chain).deploy_contract_to(&who("tapline"));
    for (row, least) in [(0, 10), (ROW, 0), (0, 0)] {
        let start = move || {
            let (token, feed) = (Address::new(who("token")), Address::new(who("feed")));
            app().initialize(&who("owner"), &token, &feed, row, least)
        };
        let done = chain.transact(|tx| tx.call(&who("owner")).run(start));
        done.fails(TaplineError::BadAmount);
    }
}

#[test]
fn a_tap_is_refused_unless_every_limit_allows_it() {
    let g = Game::new();
    let row = ROW_NOW + 2;
    g.tap("alice", 2, row, 100, 0)
        .fails(TaplineError::ColumnClosed);
    g.open(2);
    let pays = g.board(2)[8];
    assert!(pays > 105);
    g.tap("alice", 2, row, 9, 0)
        .fails(TaplineError::StakeTooSmall);
    g.tap("alice", 2, row, 100, pays + 1)
        .fails(TaplineError::OddsMoved);
    g.tap("alice", 2, row + 500, 100, 0)
        .fails(TaplineError::NotOnSale);
    g.tap("alice", 2, row, 50_000, 0)
        .fails(TaplineError::StakeTooLarge);
    g.tap("alice", 2, row, i128::MAX, 0)
        .fails(TaplineError::StakeTooLarge);
    g.tap("alice", 2, row, 100, pays).assert_success();
    g.next_block();
    g.tap("alice", 2, row, 100, 0)
        .fails(TaplineError::AlreadyTapped);

    // The last second before a column starts is too late.
    for ms in 1..=9 {
        g.price(ms * 1000 + 100, PRICE);
    }
    g.tap("bob", 2, row, 100, 0)
        .fails(TaplineError::ColumnClosed);
}

#[test]
fn a_column_cannot_lose_more_than_its_room() {
    let g = Game::new();
    g.open(2);
    let room = FUND / 20;
    assert_eq!(g.room(2), Some(room));
    let board = g.board(2);
    // All in one block, so each tap sees the whole room.
    let mut asked = 0;
    for name in PLAYERS {
        for (i, pays) in board.iter().enumerate().filter(|(_, pays)| **pays > 0) {
            let stake = (room / 8) * 100 / (*pays as i128 - 100);
            g.tap(name, 2, ROW_NOW - 6 + i as u64, stake, 0);
            asked += room / 8;
        }
    }
    assert!(asked > room, "the room was never tested");
    g.next_block();
    let owed: i128 = PLAYERS
        .iter()
        .flat_map(|name| (0..13).map(|i| g.tap_of(name, 2, ROW_NOW - 6 + i)))
        .flatten()
        .map(|tap| tap.payout - tap.stake)
        .sum();
    assert!(owed > room / 2);
    assert_eq!(g.room(2), Some(room - owed));
    assert_eq!(g.free(), FUND - room);
}

#[test]
fn columns_open_and_close_once() {
    let g = Game::new();
    let column = g.column;
    for bad in [column, column + COLUMNS + 1] {
        g.run("anyone", move || app().open(bad))
            .fails(TaplineError::ColumnClosed);
    }
    g.open(1);
    g.run("anyone", move || app().open(column + 1))
        .fails(TaplineError::ColumnAlreadyOpen);
    g.close(1).fails(TaplineError::TooEarly);
    g.price(4_500, PRICE);
    let closed = g.close(1);
    let closed = closed.filter_events::<CloseEvent>(&who("tapline"));
    assert_eq!(closed[0].payload().column, column + 1);
    g.next_block();
    g.close(1).fails(TaplineError::ColumnClosed);
    assert_eq!(g.free(), FUND);
    g.price(5_000, PRICE);
    g.run("anyone", move || app().open(column + 1 + COLUMNS))
        .assert_success();
}

#[test]
fn a_win_may_be_an_eighth_of_a_columns_room_and_no_more() {
    let g = Game::new();
    g.open(2);
    let limit = FUND / 20 / 8;
    let win = |pays: u32, stake: i128| stake * pays as i128 / 100 - stake;
    let (row, most) = (ROW_NOW - 6..)
        .zip(g.board(2))
        .find_map(|(row, pays)| {
            let most = (1..=limit).rfind(|&stake| win(pays, stake) == limit)?;
            (win(pays, most + 1) > limit).then_some((row, most))
        })
        .unwrap();
    g.tap("alice", 2, row, most + 1, 0)
        .fails(TaplineError::StakeTooLarge);
    g.tap("alice", 2, row, most, 0).assert_success();
}

/// Each win may take an eighth of what is left, so there is always some left.
#[test]
fn big_wins_leave_room_for_small_ones() {
    let g = Game::new();
    g.open(2);
    for (i, pays) in g
        .board(2)
        .into_iter()
        .enumerate()
        .filter(|(_, pays)| *pays > 0)
    {
        let limit = g.room(2).unwrap() / 8;
        let stake = limit * 100 / (pays as i128 - 100);
        g.tap("alice", 2, ROW_NOW - 6 + i as u64, stake, 0)
            .assert_success();
        g.next_block();
    }
    let room = g.room(2).unwrap();
    assert!(room < FUND / 20 / 2 && room > 0);
    g.tap("bob", 2, ROW_NOW + 2, 10, 0).assert_success();
}

/// Each of them may have won, and the pool does not know yet that it lost.
#[test]
fn no_column_opens_while_taps_on_many_are_not_settled() {
    let g = Game::new();
    let open = |ahead: u64| {
        let column = g.column + ahead;
        g.run("anyone", move || app().open(column))
    };
    let mut ahead = 2;
    let stopped = loop {
        assert!(ahead < 60, "nothing stopped it");
        let opened = open(ahead);
        if !opened.is_success() {
            opened.fails(TaplineError::LosingFast);
            break ahead;
        }
        g.next_block();
        for name in PLAYERS {
            let pays = g.board(ahead)[8] as i128;
            let limit = g.room(ahead).unwrap() / 8;
            g.tap(name, ahead, ROW_NOW + 2, limit * 100 / (pays - 100), 0)
                .assert_success();
            g.next_block();
        }
        for second in ahead * COLUMN - 9..ahead * COLUMN + COLUMN {
            let up = (second == ahead * COLUMN + 1) as u64 * 2;
            g.price(second as i64 * 1000 + 100, PRICE + up * ROW);
        }
        g.close(ahead).assert_success();
        g.next_block();
        ahead += 3;
    };
    // It is not forgotten when later columns come round to the same places.
    for later in [40, 62, 63, 64, 70, 80, 130] {
        g.price((stopped + later) as i64 * 5000 - 7000, PRICE);
        open(stopped + later).fails(TaplineError::LosingFast);
        g.next_block();
    }
    for ahead in (2..stopped).step_by(3) {
        for name in PLAYERS {
            g.settle(name, ahead, ROW_NOW + 2).assert_success();
            g.next_block();
        }
    }
    // It lost more than a tenth by then or did not, but nothing is in doubt any more.
    let down = FUND - g.free();
    assert_eq!(open(stopped + 131).is_success(), down <= g.free() / 10);
}

/// The pool pays big wins column after column until no new one opens.
#[test]
fn a_pool_that_loses_fast_stops_opening_columns_for_a_while() {
    let g = Game::new();
    let row = ROW_NOW + 2;
    let open = |ahead: u64| {
        let column = g.column + ahead;
        g.run("anyone", move || app().open(column))
    };
    let mut ahead = 2;
    let lost = loop {
        let free = g.free();
        let opened = open(ahead);
        if FUND - free > free / 10 {
            opened.fails(TaplineError::LosingFast);
            break FUND - free;
        }
        opened.assert_success();
        g.next_block();
        for name in PLAYERS {
            let pays = g.board(ahead)[8] as i128;
            let limit = g.room(ahead).unwrap() / 8;
            g.tap(name, ahead, row, limit * 100 / (pays - 100), 0)
                .assert_success();
            g.next_block();
        }
        // The last column taken before the stop is still paid in full.
        for second in ahead * COLUMN - 9..ahead * COLUMN + COLUMN {
            let up = (second == ahead * COLUMN + 1) as u64 * 2;
            g.price(second as i64 * 1000 + 100, PRICE + up * ROW);
        }
        for name in PLAYERS {
            g.settle(name, ahead, row).assert_success();
        }
        g.close(ahead).assert_success();
        g.next_block();
        assert_eq!(g.balance("tapline"), g.free());
        ahead += 3;
    };
    assert!(lost < FUND / 5, "{lost}");

    // An hour or two later it goes on by itself.
    let later = 7200 / COLUMN;
    g.price(7_200_000, PRICE);
    g.run("anyone", {
        let column = g.column + later + 2;
        move || app().open(column)
    })
    .assert_success();
}

#[test]
fn a_pool_that_wins_fast_goes_on() {
    let g = Game::new();
    let row = ROW_NOW + 2;
    let mut ahead = 2;
    while g.free() < FUND * 9 / 8 {
        g.open(ahead);
        for name in PLAYERS {
            let pays = g.board(ahead)[8] as i128;
            let limit = g.room(ahead).unwrap() / 8;
            g.tap(name, ahead, row, limit * 100 / (pays - 100), 0)
                .assert_success();
            g.next_block();
        }
        // The price only ever gets to the row below.
        for second in ahead * COLUMN - 9..=ahead * COLUMN + COLUMN {
            let up = second % 2;
            g.price(second as i64 * 1000 + 100, PRICE + up * ROW);
        }
        for name in PLAYERS {
            g.settle(name, ahead, row).assert_success();
        }
        g.close(ahead).assert_success();
        g.next_block();
        ahead += 3;
    }
}

#[test]
fn the_owner_can_take_only_what_is_free() {
    let g = Game::new();
    g.open(2);
    let free = FUND - FUND / 20;
    g.run("alice", || app().withdraw(1))
        .fails(TaplineError::NotOwner);
    g.run("owner", move || app().withdraw(free + 1))
        .fails(TaplineError::PoolTooSmall);
    g.run("owner", || app().withdraw(-1))
        .fails(TaplineError::BadAmount);
    g.run("owner", move || app().withdraw(free))
        .assert_success();
    g.next_block();
    assert_eq!((g.free(), g.balance("owner")), (0, free));
}

/// Random play: after every step the tokens held equal the free pool plus
/// open rooms plus open payouts, and no token is made or lost.
fn play(mut seed: u64) {
    let g = Game::new();
    let mut roll = |n: u64| {
        seed = seed
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (seed >> 33) % n
    };
    let mut open: Vec<(&'static str, u64, u64)> = vec![];
    let (mut wins, mut losses) = (0, 0);
    let mut price = PRICE;
    for step in 1..140u64 {
        price = price + roll(5) * ROW / 2 - ROW;
        g.price((step * 250) as i64, price);
        let ahead = step / 20 + 2 + roll(2);
        if g.room(ahead).is_none() {
            g.open(ahead);
        }
        for name in PLAYERS {
            let row = price / ROW + roll(9) - 4;
            g.tap(name, ahead, row, 10 + roll(3000) as i128, 0);
            open.push((name, ahead, row));
        }
        if step % 20 == 0 {
            g.close(step / 20);
        }
        g.next_block();

        open.sort();
        open.dedup();
        open.retain(|(name, ahead, row)| g.tap_of(name, *ahead, *row).is_some());
        for (name, ahead, row) in open.clone() {
            let settled = g.settle(name, ahead, row);
            for event in settled.filter_events::<SettleEvent>(&who("tapline")) {
                match event.payload().paid {
                    0 => losses += 1,
                    _ => wins += 1,
                }
            }
        }
        g.next_block();

        let owed: i128 = open
            .iter()
            .filter_map(|(name, ahead, row)| g.tap_of(name, *ahead, *row))
            .map(|tap| tap.payout)
            .sum();
        let rooms: i128 = (step / 20..step / 20 + 7).filter_map(|c| g.room(c)).sum();
        assert_eq!(g.balance("tapline"), g.free() + rooms + owed, "step {step}");
        let players: i128 = PLAYERS.iter().map(|name| g.balance(name)).sum();
        assert_eq!(g.balance("tapline") + players, FUND * 4, "step {step}");
    }
    assert!(wins > 5 && losses > 5, "{wins} wins, {losses} losses");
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

/// The backtest never priced a square further away, even when the price races.
#[test]
fn squares_beyond_the_tested_rows_are_not_sold() {
    let row = 500_000_000;
    let market = Market {
        price: 6_000_250_000_000,
        level: 40 * 100_000_000,
        far: 0,
        low: 6_000_250_000_000,
        high: 6_000_250_000_000,
    };
    for (away, sold) in [(-13, false), (-12, true), (12, true), (13, false)] {
        let low = (12_000 + away) as u64 * row;
        assert_eq!(
            multiplier(&market, 605, 18_900, low, row).is_some(),
            sold,
            "{away}"
        );
    }
}

/// Bitcoin jumps by the clock, which no average can know.
#[test]
fn nothing_is_sold_just_after_an_hour_or_a_half_hour() {
    let g = Game::new();
    let hour = (g.column * COLUMN).next_multiple_of(1800);
    for (starts, sold) in [
        (hour - 5, true),
        (hour, false),
        (hour + 55, false),
        (hour + 60, true),
    ] {
        g.at((starts - 20) * SECOND);
        let opened = g.run("anyone", move || app().open(starts / COLUMN));
        if sold {
            opened.assert_success();
        } else {
            opened.fails(TaplineError::ColumnClosed);
        }
    }
    let row = 500_000_000;
    let price = 12_000 * row;
    let market = Market {
        price,
        level: 700_000_000,
        far: 0,
        low: price,
        high: price,
    };
    let pays = |starts| multiplier(&market, starts, 7000, price + 2 * row, row);
    assert_eq!(pays(1800), None);
    // One that starts with a minute pays less, and with a fifth minute less again.
    assert!(pays(660) < pays(665) && pays(600) < pays(660));
}

/// Someone who follows a price that has gone one way for minutes must not gain by it.
#[test]
fn far_boxes_pay_less_after_the_price_went_far_in_minutes() {
    let g = Game::new();
    let dollar = ROW / 5;
    for second in 1..=130 {
        g.price(second * 1000, PRICE + second as u64 * dollar);
    }
    g.open(29);
    let price = PRICE + 130 * dollar;
    let start = g.column * COLUMN;
    let quote = g
        .run("anyone", || feed().quote())
        .assert_return_as::<Option<Quote>>()
        .unwrap();
    let market = |far| Market {
        price,
        level: quote.fast.max(quote.slow),
        far,
        low: price - 5 * dollar,
        high: price,
    };
    let wait = (g.column + 29) * COLUMN * 1000 - g.now.get() / 1_000_000;
    let at = |far, away| {
        let low = (price / ROW + away) * ROW;
        multiplier(&market(far), start + 145, wait, low, ROW).unwrap_or(0)
    };
    let (column, row) = (g.column + 29, price / ROW);
    let board: Vec<u32> = g
        .run("anyone", move || app().board(column, 1, row, 8))
        .assert_return_as();
    // Two minutes back, halfway through that second's rise of a dollar. Five minutes back is unknown.
    let far = ((120 * dollar + dollar / 2) / 12).max(quote.fast.max(quote.slow) * 5 / 2);
    assert_eq!(board, (0..8).map(|away| at(far, away)).collect::<Vec<_>>());
    assert!(board[4] > 0 && board[4] < at(0, 4) * 3 / 4);
    // The row the price is in pays what it did.
    assert_eq!(board[0], at(0, 0));
}

/// The payouts of the five rows from the price up, after a climb of a dollar a second.
fn climbed(prices: impl Iterator<Item = i64>) -> Vec<u32> {
    let g = Game::new();
    let mut last = 0;
    for second in prices {
        g.price(second * 1000, PRICE + second as u64 * ROW / 5);
        last = second as u64;
    }
    g.open(last / COLUMN + 3);
    let (column, row) = (g.column + last / COLUMN + 3, (PRICE + last * ROW / 5) / ROW);
    g.run("anyone", move || app().board(column, 1, row, 5))
        .assert_return_as()
}

#[test]
fn a_price_that_was_missing_minutes_ago_does_not_raise_what_far_boxes_pay() {
    let whole = climbed(1..=370);
    // Around each second that is looked back at: 250 and 70.
    let gaps = |second: &i64| !(249..=251).contains(second) && !(69..=71).contains(second);
    let gapped = climbed((1..=370).filter(gaps));
    for (gapped, whole) in gapped.iter().zip(&whole) {
        assert!(gapped.abs_diff(*whole) <= whole / 20, "{gapped} {whole}");
    }
    // Nothing is known from before the price was away: it may have gone far.
    let back = climbed((1..=20).chain(300..=370));
    assert!(
        back[4] > 0 && back[4] <= whole[4] * 6 / 5,
        "{back:?} {whole:?}"
    );
}

/// Expected values come from `expected` and `corners` in `backtest/backtest.py`.
#[test]
fn odds_match_the_backtest() {
    let row = 500_000_000;
    for (level, far, wait, away, below, above, expected) in VECTORS {
        let price = 6_000_250_000_000;
        let market = Market {
            price,
            level: level * 1_000_000,
            far: far * 1_000_000,
            low: price - below * 100_000_000,
            high: price + above * 100_000_000,
        };
        let low = (12_000 + away) as u64 * row;
        let pays = multiplier(&market, 605, wait, low, row).unwrap_or(0) as i64;
        assert!(
            (pays - expected).abs() <= 2,
            "{level} {far} {wait} {away} {below} {above}: {pays} {expected}"
        );
    }
}

/// Cents in an average five-second move, milliseconds to wait, rows away,
/// dollars the last five seconds reached below and above the price, hundredths paid.
const VECTORS: [(u64, u64, u64, i64, u64, u64, i64); 67] = [
    (700, 0, 1000, 0, 0, 0, 0),
    (700, 0, 1000, 1, 0, 0, 226),
    (700, 0, 1000, -2, 0, 0, 459),
    (700, 0, 1000, 4, 0, 0, 1826),
    (700, 0, 1000, -7, 0, 0, 0),
    (700, 0, 7300, 0, 0, 0, 188),
    (700, 0, 7300, 1, 0, 0, 261),
    (700, 0, 7300, -2, 0, 0, 343),
    (700, 0, 7300, 4, 0, 0, 860),
    (700, 0, 7300, -7, 0, 0, 0),
    (700, 0, 33000, 0, 0, 0, 422),
    (700, 0, 33000, 1, 0, 0, 467),
    (700, 0, 33000, -2, 0, 0, 501),
    (700, 0, 33000, 4, 0, 0, 652),
    (700, 0, 33000, -7, 0, 0, 1257),
    (200, 0, 1000, 1, 0, 0, 672),
    (200, 0, 7300, -3, 0, 0, 0),
    (200, 0, 18900, 5, 0, 0, 0),
    (400, 0, 1000, 1, 0, 0, 363),
    (400, 0, 7300, -3, 0, 0, 1036),
    (400, 0, 18900, 5, 0, 0, 1391),
    (1700, 0, 1000, 1, 0, 0, 146),
    (1700, 0, 7300, -3, 0, 0, 268),
    (1700, 0, 18900, 5, 0, 0, 410),
    (3400, 0, 1000, 1, 0, 0, 137),
    (3400, 0, 7300, -3, 0, 0, 242),
    (3400, 0, 18900, 5, 0, 0, 352),
    (9000, 0, 1000, 1, 0, 0, 141),
    (9000, 0, 7300, -3, 0, 0, 249),
    (9000, 0, 18900, 5, 0, 0, 363),
    (1, 0, 4000, 0, 0, 0, 0),
    (1, 0, 20000, 0, 0, 0, 0),
    (1, 0, 33000, 0, 0, 0, 0),
    (30, 0, 4000, 0, 0, 0, 0),
    (30, 0, 20000, 0, 0, 0, 0),
    (30, 0, 33000, 0, 0, 0, 0),
    (75, 0, 4000, 0, 0, 0, 0),
    (75, 0, 20000, 0, 0, 0, 106),
    (75, 0, 33000, 0, 0, 0, 122),
    (150, 0, 4000, 0, 0, 0, 0),
    (150, 0, 20000, 0, 0, 0, 134),
    (150, 0, 33000, 0, 0, 0, 168),
    (220, 0, 4000, 0, 0, 0, 105),
    (220, 0, 20000, 0, 0, 0, 170),
    (220, 0, 33000, 0, 0, 0, 248),
    (30, 0, 20000, 1, 0, 0, 485),
    (75, 0, 33000, -1, 0, 0, 504),
    (700, 0, 1000, 0, 40, 2, 0),
    (700, 0, 1000, 4, 40, 2, 441),
    (700, 0, 1000, -4, 40, 2, 480),
    (700, 0, 7300, 8, 40, 2, 1374),
    (700, 0, 7300, -8, 40, 2, 1469),
    (700, 0, 33000, 4, 40, 2, 617),
    (400, 0, 3000, 2, 3, 1, 634),
    (400, 0, 3000, -2, 1, 3, 634),
    (1700, 0, 3000, 6, 20, 90, 264),
    (1700, 0, 3000, -6, 20, 90, 244),
    (300, 700, 1000, 3, 0, 0, 816),
    (300, 700, 7300, 5, 0, 0, 947),
    (300, 700, 7300, -8, 0, 0, 0),
    (300, 700, 18900, 1, 0, 0, 428),
    (300, 700, 33000, 9, 0, 0, 1096),
    (1100, 2600, 1000, 3, 0, 0, 215),
    (1100, 2600, 7300, 5, 0, 0, 327),
    (1100, 2600, 7300, -8, 0, 0, 438),
    (1100, 2600, 18900, 1, 0, 0, 353),
    (1100, 2600, 33000, 9, 0, 0, 599),
];

/// In 43 days of real prices, how often the row the price was in was touched, in
/// thousandths, by cents in an average five-second move and milliseconds to wait.
#[test]
fn a_calm_market_does_not_overpay_the_row_the_price_is_in() {
    for (level, wait, won) in [
        (50, 20_000, 815),
        (50, 33_000, 722),
        (100, 20_000, 722),
        (100, 33_000, 609),
    ] {
        for level in [0, level / 2, level] {
            let price = 6_000_250_000_000;
            let market = Market {
                price,
                level: level * 1_000_000,
                far: 0,
                low: price,
                high: price,
            };
            let row = 500_000_000;
            let pays = multiplier(&market, 605, wait, 12_000 * row, row).unwrap_or(0);
            assert!(pays * won < 100_000, "{level} {wait}: {pays}");
        }
    }
}
