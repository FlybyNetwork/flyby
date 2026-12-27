use flyby_engine::*;
use thruput_sdk::*;

const SECOND: u64 = 1_000_000_000;

fn who(name: &str) -> ContractAddress {
    ContractAddress::named(name)
}

fn feed() -> FlybyFeedClient {
    FlybyFeedClient::new(&who("feed"))
}

trait Fails {
    fn fails(&self, with: FeedError);
}

impl Fails for TransactResult {
    fn fails(&self, with: FeedError) {
        assert_eq!(self.assert_abort_as::<FeedError>(), with);
    }
}

struct Chain {
    env: TestEnvironmentHandle,
    start: u64,
}

impl Chain {
    fn new() -> Self {
        let env = TestEnvironment::no_cost();
        flyby_feed::register_mock_contract(&env).deploy_contract_to(&who("feed"));
        env.transact(|tx| {
            tx.call(&who("keeper"))
                .run(|| feed().initialize(&who("keeper")))
        })
        .assert_success();
        let now = env
            .transact(|tx| tx.call(&who("keeper")).run(get_block_timepoint))
            .assert_return_as::<TimePoint>();
        let start = *now / SECOND + 10;
        Chain { env, start }
    }

    /// Posts `price` in a block of its own, `ms` milliseconds after the start.
    fn push(&self, ms: u64, price: u64) {
        let at = self.start * SECOND + ms * 1_000_000;
        self.env.advance_block_at(TimePoint::new(at));
        self.env
            .transact(|tx| tx.call(&who("keeper")).run(move || feed().push(price, at, at)))
            .assert_success();
        self.env.advance_block_at(TimePoint::new(at));
    }

    fn range(&self, from: u64, seconds: u32) -> Option<Range> {
        let from = self.start + from;
        self.env
            .transact(|tx| {
                tx.call(&who("anyone"))
                    .run(move || feed().range(from, seconds))
            })
            .assert_return_as()
    }

    fn quote(&self) -> Quote {
        self.env
            .transact(|tx| tx.call(&who("anyone")).run(|| feed().quote()))
            .assert_return_as::<Option<Quote>>()
            .unwrap()
    }
}

#[test]
fn only_the_keeper_posts() {
    let c = Chain::new();
    c.env.advance_block();
    c.env
        .transact(|tx| tx.call(&who("anyone")).run(|| feed().push(5, 0, u64::MAX)))
        .fails(FeedError::NotKeeper);
}

#[test]
fn a_range_covers_every_price_in_force() {
    let c = Chain::new();
    c.push(0, 100);
    c.push(500, 130);
    c.push(900, 110);
    c.push(1500, 105);
    c.push(2100, 90);

    let range = |low, high, complete| {
        Some(Range {
            low,
            high,
            complete,
        })
    };
    assert_eq!(c.range(0, 1), range(100, 130, true));
    // 110 was still the price when second 1 began.
    assert_eq!(c.range(1, 1), range(105, 110, true));
    assert_eq!(c.range(0, 3), range(90, 130, true));
    assert_eq!(c.range(2, 2), range(90, 105, false));
    assert_eq!(c.range(3, 5), None);
}

#[test]
fn a_silent_second_leaves_a_hole() {
    let c = Chain::new();
    c.push(0, 100);
    c.push(2000, 200);
    assert!(!c.range(0, 3).unwrap().complete);
    // Nobody knows when the price left 100, so second 2 starts at 200.
    assert_eq!(c.range(2, 1).unwrap().low, 200);
}

#[test]
fn averages_follow_the_size_of_moves() {
    let c = Chain::new();
    // Ten up each second: every five-second move is fifty.
    for second in 0..60 {
        c.push(second * 1000, 1000 + second * 10);
    }
    let quote = c.quote();
    assert_eq!((quote.fast, quote.slow), (50, 50));
    assert_eq!(quote.since, c.start);

    // A jump moves the fast average more than the slow one.
    c.push(60_000, 26_000);
    c.push(61_000, 26_000);
    let quote = c.quote();
    assert!(quote.fast > quote.slow && quote.slow > 50, "{quote:?}");

    // Nearly quiet again, the averages come down each second by a part of the way to the moves of five.
    for second in 62..70 {
        c.push(second * 1000, 26_000 + second);
    }
    let before = c.quote();
    c.push(70_000, 26_070);
    let quote = c.quote();
    assert_eq!(quote.fast, before.fast - (before.fast - 5) / 32);
    assert!(quote.slow < before.slow && quote.slow > before.slow - before.slow / 32, "{quote:?}");

    // A short silence is forgiven, a long one starts again.
    c.push(73_000, 26_000);
    assert_eq!(c.quote().since, c.start);
    c.push(77_000, 26_000);
    let quote = c.quote();
    assert_eq!((quote.since, quote.fast), (c.start + 77, 0));
}

/// The page's copy gives the same, in `apps/tapline/src/feed.test.ts`.
#[test]
fn averages_follow_a_price_of_few_units() {
    let c = Chain::new();
    for second in 0..60 {
        c.push(second * 1000, 1000 + second * 20);
    }
    assert_eq!((c.quote().fast, c.quote().slow), (100, 100));
    // It rests, and both come down, though each second takes less than one off.
    for second in 60..360 {
        c.push(second * 1000, 2180);
    }
    assert_eq!((c.quote().fast, c.quote().slow), (0, 15));

    // After a silence nothing is left of them, also where the first second that counts has none before it.
    for second in [400, 401, 403, 405, 406, 407, 408] {
        c.push(second * 1000, 2180);
    }
    assert_eq!((c.quote().fast, c.quote().slow), (0, 0));
}

#[test]
fn old_seconds_are_forgotten_not_confused() {
    let c = Chain::new();
    c.push(0, 100);
    c.push(3_600_000, 300);
    assert_eq!(c.range(0, 1).unwrap().low, 100);
    c.push(604_800_000, 500);
    assert_eq!(c.range(0, 1), None);
    assert_eq!(c.range(604_800, 1).unwrap().low, 500);
}

#[test]
fn a_price_that_was_held_up_is_refused() {
    let c = Chain::new();
    let at = c.start * SECOND;
    let push = |ms: u64, price: u64, seen: u64, until: u64| {
        c.env.advance_block_at(TimePoint::new(at + ms * 1_000_000));
        let [seen, until] = [seen, until].map(|ms| at + ms * 1_000_000);
        let call = move || feed().push(price, seen, until);
        c.env.transact(|tx| tx.call(&who("keeper")).run(call))
    };
    push(100, 100, 90, 500).assert_success();
    push(600, 200, 590, 599).fails(FeedError::TooLate);
    push(610, 300, 610, 1000).assert_success();
    push(620, 400, 600, 1000).fails(FeedError::TooLate);
    // The same moment again is a price that stands still.
    push(630, 300, 610, 1000).assert_success();
    // A clock that was ahead for once holds nothing up.
    push(640, 500, 90_000, 91_000).assert_success();
    push(650, 600, 650, 1000).assert_success();
    push(660, 0, 660, 1000).fails(FeedError::BadPrice);
    c.env.advance_block_at(TimePoint::new(at + 670 * 1_000_000));
    assert_eq!(c.quote().price, 600);
}
