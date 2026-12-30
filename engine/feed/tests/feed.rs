use flyby_engine::*;
use thruput_sdk::stats::gas_remaining;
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
            .transact(|tx| {
                tx.call(&who("keeper"))
                    .run(move || feed().push(price, at, at))
            })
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
    assert!(
        quote.slow < before.slow && quote.slow > before.slow - before.slow / 32,
        "{quote:?}"
    );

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
fn while_the_time_of_blocks_stands_still_no_price_from_after_the_clock_was_set_back_is_taken() {
    let mut c = Chain::new();
    let at = c.start * SECOND;
    let push = |block: u64, price: u64, seen: u64| {
        c.env.advance_block_at(TimePoint::new(at + block * 1_000_000));
        let [seen, until] = [seen, seen + 500].map(|ms| at + ms * 1_000_000);
        let call = move || feed().push(price, seen, until);
        c.env.transact(|tx| tx.call(&who("keeper")).run(call))
    };
    push(3000, 100, 2800).assert_success();
    // The clock is 2.9 seconds behind the last block, and the blocks keep that one's time.
    for clock in [100, 1000, 2000, 2600] {
        push(3000, 200, clock - 90).fails(FeedError::TooLate);
    }
    push(3010, 300, 2810).assert_success();
    c.env
        .advance_block_at(TimePoint::new(at + 3020 * 1_000_000));
    assert_eq!(c.quote().price, 300);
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

fn first(c: &Chain, at: u64) -> Option<Moment> {
    let call = move || FlybyMomentsClient::new(&who("feed")).first(at);
    c.env
        .transact(|tx| tx.call(&who("anyone")).run(call))
        .assert_return_as()
}

#[test]
fn the_first_price_from_a_time_on_is_found_and_stays_the_same() {
    let c = Chain::new();
    let start = c.start * SECOND;
    let at = |ms: u64| start + ms * 1_000_000;
    c.env.advance_block();
    assert_eq!(first(&c, 0), None);
    c.push(100, 500);
    let quote = c.quote();
    // Two in one block, the second on top of the first.
    c.env.advance_block_at(TimePoint::new(at(200)));
    let post = move || [510, 490].map(|price| feed().push(price, at(200), u64::MAX));
    let both = move || {
        post();
    };
    c.env
        .transact(|tx| tx.call(&who("keeper")).run(both))
        .assert_success();
    c.env.advance_block_at(TimePoint::new(at(210)));
    let look = || {
        [0, at(100), at(100) + 1, at(200), at(200) + 1].map(|from| {
            let found = first(&c, from);
            found.map(|m| (m.quote.price, *m.quote.at, m.low, m.high))
        })
    };
    let seen = look();
    let one = Some((500, at(100), 500, 500));
    let two = Some((510, at(200), 500, 510));
    assert_eq!(seen, [one, one, two, two, None]);
    assert_eq!(first(&c, 0).unwrap().quote, quote);
    c.push(900, 700);
    c.push(90_000, 300);
    let later = look();
    assert_eq!(later[..4], seen[..4]);
    assert_eq!(later[4], Some((700, at(900), 490, 700)));
    // Across a long silence.
    assert_eq!(first(&c, at(901)).unwrap().quote.price, 300);
    assert_eq!(first(&c, at(90_001)), None);
}

/// A price may come long after the offers that it was made from.
#[test]
fn the_first_price_seen_from_a_time_on_is_not_one_that_only_came_after_it() {
    let c = Chain::new();
    let at = |ms: u64| c.start * SECOND + ms * 1_000_000;
    let since = |ms: u64| {
        let ask = at(ms);
        let call = move || FlybyMomentsClient::new(&who("feed")).seen_since(ask);
        let found = c.env.transact(|tx| tx.call(&who("anyone")).run(call));
        let found = found.assert_return_as::<Option<Moment>>();
        found.map(|m| {
            (
                m.quote.price,
                (*m.quote.at - at(0)) / 1_000_000,
                (m.seen - at(0)) / 1_000_000,
            )
        })
    };
    c.env.advance_block();
    assert_eq!(since(0), None);
    // The third and the fourth are made from the same offers, and the last one's clock ran ahead.
    for (ms, price, seen) in [
        (300, 500, 50),
        (400, 510, 220),
        (500, 520, 350),
        (600, 530, 350),
        (700, 540, 900),
    ] {
        c.env.advance_block_at(TimePoint::new(at(ms)));
        let post = move || feed().push(price, at(seen), u64::MAX);
        c.env
            .transact(|tx| tx.call(&who("keeper")).run(post))
            .assert_success();
    }
    c.env.advance_block_at(TimePoint::new(at(1000)));
    assert_eq!(since(0), Some((500, 300, 50)));
    assert_eq!(since(50), Some((500, 300, 50)));
    assert_eq!(since(51), Some((510, 400, 220)));
    assert_eq!(since(221), Some((520, 500, 350)));
    assert_eq!(since(350), Some((520, 500, 350)));
    assert_eq!(since(351), Some((540, 700, 700)));
    assert_eq!(since(701), None);
}

/// The mark is on that price alone, and changes nothing else.
#[test]
fn a_price_of_markets_that_are_apart_has_a_mark() {
    let c = Chain::new();
    let at = |ms: u64| c.start * SECOND + ms * 1_000_000;
    let push = |by: &str, ms: u64, price: u64| {
        c.env.advance_block_at(TimePoint::new(at(ms)));
        let post = move || FlybyMomentsClient::new(&who("feed")).push_apart(price, at(ms), at(ms));
        c.env.transact(|tx| tx.call(&who(by)).run(post))
    };
    c.push(100, 500);
    push("keeper", 200, 520).assert_success();
    push("anyone", 210, 900).fails(FeedError::NotKeeper);
    c.push(300, 510);
    let marks = [100, 200, 300].map(|ms| first(&c, at(ms)).map(|m| (m.quote.price, m.apart)));
    assert_eq!(
        marks,
        [Some((500, false)), Some((520, true)), Some((510, false))]
    );
    let range = c.range(0, 1).unwrap();
    assert_eq!((c.quote().price, range.low, range.high), (510, 500, 520));
}

/// It keeps the last 4,096. Of one before, or as old as the oldest, nobody can tell whether another was the first.
#[test]
fn only_the_last_prices_are_kept_and_none_is_taken_for_an_older_one() {
    const KEPT: u64 = 4096;
    // So many in each block, to have them sooner.
    const EACH: u64 = 16;
    let c = Chain::new();
    let when = |block: u64| c.start * SECOND + (block * 10 + block % 7) * 1_000_000;
    for block in 0..2 * KEPT / EACH + 50 {
        c.env.advance_block_at(TimePoint::new(when(block)));
        let post = move || {
            for n in block * EACH..(block + 1) * EACH {
                feed().push(1000 + n, 0, u64::MAX);
            }
        };
        c.env
            .transact(|tx| tx.call(&who("keeper")).run(post))
            .assert_success();
        let blocks = KEPT / EACH;
        if block % 41 != 40 && block.abs_diff(blocks) > 1 {
            continue;
        }
        c.env.advance_block_at(TimePoint::new(when(block) + 1));
        for back in [0, 1, 2, 40, blocks - 2, blocks - 1, blocks, blocks + 1] {
            let Some(wanted) = block.checked_sub(back) else {
                continue;
            };
            let is_kept = back < blocks - 1 || block < blocks;
            let price = first(&c, when(wanted)).map(|moment| moment.quote.price);
            assert_eq!(
                price,
                is_kept.then_some(1000 + wanted * EACH),
                "{block} {back}"
            );
        }
    }
}

/// Every market pays for each of its prices: one costs the same however many came before.
#[test]
fn a_price_costs_no_more_once_many_came() {
    let chain = TestEnvironment::default();
    flyby_feed::register_mock_contract(&chain).deploy_contract_to(&who("feed"));
    for name in ["feed", "keeper"] {
        chain.setup_grant_storage_tokens(&who(name), 1_000_000_000);
    }
    let run = |f: fn() -> u64| {
        let done = chain.transact(|tx| tx.call(&who("keeper")).run(f));
        done.assert_return_as::<u64>()
    };
    let start = run(|| {
        feed().initialize(&who("keeper"));
        *get_block_timepoint()
    });
    let mut costs = vec![];
    for n in 1..=400 {
        chain.advance_block_at(TimePoint::new(start + n * SECOND / 10));
        if (200..264).contains(&n) {
            run(|| {
                for price in 0..64 {
                    feed().push(1000 + price % 7, 0, u64::MAX);
                }
                0
            });
            continue;
        }
        costs.push(run(|| {
            let before = gas_remaining();
            feed().push(1000 + *get_block_timepoint() % 7, 0, u64::MAX);
            before - gas_remaining()
        }));
    }
    let most = |of: &[u64]| *of.iter().max().unwrap();
    let (early, full) = (most(&costs[50..190]), most(&costs[210..]));
    println!("{early} gas for a price early on, {full} with as many as are kept");
    assert!(full <= early + early / 100, "{early} {full}");
}
