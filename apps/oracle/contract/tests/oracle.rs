use flyby_engine::*;
use oracle::*;
use thruput_sdk::stats::gas_remaining;
use thruput_sdk::*;

const HOME: StellarAddress = StellarAddress::Contract([7; 32]);
const BTC: u64 = 50_000_0000_0000;
const XLM: u64 = 1100_0000;
const BYTES: usize = 2 * NUMBERS * 8;

fn who(name: &str) -> ContractAddress {
    ContractAddress::named(name)
}

fn port() -> FlybyPortClient {
    FlybyPortClient::new(&who("port"))
}

struct Session {
    chain: TestEnvironmentHandle,
    now: std::cell::Cell<u64>,
}

impl Session {
    /// An oracle with its record here and nothing saved yet.
    fn new() -> Self {
        let s = Self::with(&["btc", "xlm"], false);
        s.pass(10);
        s.receive(1, HOME, BYTES).assert_success();
        s.pass(LOOK_MS as u64);
        s
    }

    /// With the contracts that are shipped if `built`, which cost what they cost there.
    fn with(feeds: &'static [&'static str], built: bool) -> Self {
        let chain = TestEnvironment::no_cost();
        let services = [
            ("port", "flyby_port"),
            ("tasks", "flyby_tasks"),
            ("oracle", "oracle"),
        ];
        if built {
            let feeds = feeds.iter().map(|name| (*name, "flyby_feed"));
            for (name, code) in services.into_iter().chain(feeds) {
                let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../contracts/engine");
                let contract = load_rv32_contract(format!("{folder}/{code}.rv32a"));
                chain.setup_create_contract(&contract);
                chain.setup_create_deployment(&who(name), &contract);
            }
        } else {
            flyby_port::register_mock_contract(&chain).deploy_contract_to(&who("port"));
            flyby_tasks::register_mock_contract(&chain).deploy_contract_to(&who("tasks"));
            oracle::register_mock_contract(&chain).deploy_contract_to(&who("oracle"));
            for feed in feeds {
                flyby_feed::register_mock_contract(&chain).deploy_contract_to(&who(feed));
            }
        }
        let now = chain
            .transact(|tx| tx.call(&who("anyone")).run(get_block_timepoint))
            .assert_return_as::<TimePoint>();
        let s = Session {
            chain,
            now: std::cell::Cell::new(*now),
        };
        s.run("operator", move || {
            port().initialize(&who("operator"));
            for feed in feeds {
                FlybyFeedClient::new(&who(feed)).initialize(&who("operator"));
            }
            OracleClient::new(&who("oracle")).initialize(&Config {
                port: Address::new(who("port")),
                home: HOME,
                tasks: Address::new(who("tasks")),
                feeds: feeds.iter().map(|feed| Address::new(who(feed))).collect(),
            });
        })
        .assert_success();
        s
    }

    fn run<R: xdr::WriteXDR + 'static>(
        &self,
        caller: &str,
        f: impl FnOnce() -> R + std::panic::UnwindSafe + 'static,
    ) -> TransactResult {
        self.chain.transact(|tx| tx.call(&who(caller)).run(f))
    }

    fn pass(&self, ms: u64) {
        self.now.set(self.now.get() + ms * 1_000_000);
        self.chain.advance_block_at(TimePoint::new(self.now.get()));
    }

    fn second(&self) -> u64 {
        self.now.get() / 1_000_000_000
    }

    fn receive(&self, arrival: u64, app: StellarAddress, bytes: usize) -> TransactResult {
        self.arrive(arrival, app, vec![0; bytes])
    }

    fn arrive(&self, arrival: u64, app: StellarAddress, state: Vec<u8>) -> TransactResult {
        self.run("operator", move || {
            let key = b"prices".as_slice().try_into().unwrap();
            let state = state.as_slice().try_into().unwrap();
            let none = [].as_slice().try_into().unwrap();
            port().receive(arrival, &who("oracle"), &app, key, state, none)
        })
    }

    /// Posts prices, and returns the second they are from.
    fn post(&self, btc: u64, xlm: u64) -> u64 {
        self.run("operator", move || {
            FlybyFeedClient::new(&who("btc")).push(btc, 0, u64::MAX);
            FlybyFeedClient::new(&who("xlm")).push(xlm, 0, u64::MAX);
        })
        .assert_success();
        let at = self.second();
        self.pass(LOOK_MS as u64);
        at
    }

    /// Posts this price of bitcoin every second for so long. Returns the second it began.
    fn steady(&self, btc: u64, seconds: u64) -> u64 {
        let start = self.second();
        for _ in 0..seconds {
            let push = move || FlybyFeedClient::new(&who("btc")).push(btc, 0, u64::MAX);
            self.run("operator", push).assert_success();
            self.pass(1000);
        }
        start
    }

    /// Lets the timer of the record run once. Returns what it saved, if it did.
    fn tick_of(&self, record: u64) -> Option<Vec<u64>> {
        let saved = self.look(record);
        self.pass(LOOK_MS as u64);
        saved
    }

    fn look(&self, record: u64) -> Option<Vec<u64>> {
        let ran = self.run("anyone", move || {
            FlybyTasksClient::new(&who("tasks")).run(&who("oracle"), record)
        });
        ran.assert_success();
        saved(&ran)
    }

    fn tick(&self) -> Option<Vec<u64>> {
        self.tick_of(1)
    }
}

/// The numbers in what was committed: `NUMBERS` for each asset.
fn saved(result: &TransactResult) -> Option<Vec<u64>> {
    let events = result.filter_events::<CommitEvent>(&who("port"));
    assert!(events.len() <= 1);
    let commit = events.first()?.payload();
    let numbers: Vec<u64> = (commit.state.as_slice().as_chunks().0.iter())
        .map(|n| u64::from_be_bytes(*n))
        .collect();
    assert_eq!(numbers.len(), 2 * NUMBERS);
    Some(numbers)
}

/// Price and time of each asset.
fn last(saved: Option<Vec<u64>>) -> Option<Vec<u64>> {
    saved.map(|n| {
        n.chunks(NUMBERS)
            .flat_map(|asset| [asset[0], asset[1]])
            .collect()
    })
}

/// The earlier minutes of bitcoin: price and time of each.
fn past(saved: &[u64]) -> Vec<(u64, u64)> {
    let pairs = saved[5..NUMBERS].chunks(2).map(|p| (p[0], p[1]));
    pairs.filter(|p| p.0 > 0).collect()
}

#[test]
fn saves_the_first_prices_and_then_only_moves() {
    let s = Session::new();
    assert_eq!(s.tick(), None);

    let at = s.post(BTC, XLM);
    assert_eq!(last(s.tick()), Some(vec![BTC, at, XLM, at]));
    assert_eq!(s.tick(), None);

    s.post(BTC + BTC / 1000 - 1, XLM);
    assert_eq!(s.tick(), None);
    let at = s.post(BTC, XLM - XLM / 1000);
    assert_eq!(last(s.tick()), Some(vec![BTC, at, XLM - XLM / 1000, at]));
}

#[test]
fn a_still_price_is_saved_within_the_minute() {
    let s = Session::new();
    let first = s.post(BTC, XLM);
    s.tick().unwrap();
    loop {
        let at = s.post(BTC, XLM);
        let saved = s.tick();
        assert_eq!(saved.is_some(), at >= first + EVERY_S);
        if saved.is_some() {
            break;
        }
    }
}

#[test]
fn a_feed_that_stopped_keeps_the_time_of_its_last_price() {
    let s = Session::new();
    let old = s.post(BTC, XLM);
    s.tick().unwrap();
    s.pass(EVERY_S * 1000);
    assert_eq!(s.tick(), None);

    s.run("operator", || {
        FlybyFeedClient::new(&who("btc")).push(BTC, 0, u64::MAX)
    })
    .assert_success();
    let at = s.second();
    s.pass(10);
    assert_eq!(last(s.tick()), Some(vec![BTC, at, XLM, old]));
}

#[test]
fn goes_home_with_what_it_last_saved_and_stops() {
    let s = Session::new();
    let at = s.post(BTC, XLM);
    s.tick().unwrap();
    s.post(BTC + 1, XLM + 1);
    let release = || FlybyAppClient::new(&who("oracle")).flyby_release(1);
    assert!(!s.run("anyone", release).is_success());
    let released = s.run("operator", release);
    released.assert_success();
    assert_eq!(last(saved(&released)), Some(vec![BTC, at, XLM, at]));
    s.pass(LOOK_MS as u64);

    assert_eq!(s.tick(), None);
    let task = s.run("anyone", || {
        FlybyTasksClient::new(&who("tasks")).task(&who("oracle"), 1)
    });
    assert_eq!(task.assert_return_as::<Option<Task>>(), None);
}

#[test]
fn takes_records_only_from_its_own_contract_and_of_the_right_size() {
    let s = Session::new();
    let stranger = StellarAddress::Contract([9; 32]);
    let forged = || {
        let key = b"record".as_slice().try_into().unwrap();
        let (state, data) = (
            [].as_slice().try_into().unwrap(),
            [].as_slice().try_into().unwrap(),
        );
        FlybyAppClient::new(&who("oracle")).flyby_receive(2, &HOME, key, state, data)
    };
    let forged = s.run("anyone", forged).assert_abort_as::<OracleError>();
    assert_eq!(forged, OracleError::NotAllowed);
    assert!(!s.receive(2, stranger, BYTES).is_success());
    assert!(!s.receive(2, HOME, BYTES / 2).is_success());
    let tick = || FlybyTickClient::new(&who("oracle")).flyby_tick(1);
    assert!(!s.run("anyone", tick).is_success());
}

#[test]
fn anyone_can_wake_an_oracle_whose_timer_died() {
    let s = Session::new();
    let task = || FlybyTasksClient::new(&who("tasks")).task(&who("oracle"), 1);
    let due = |s: &Session| s.run("anyone", task).assert_return_as::<Option<Task>>();
    let wake = |id| move || OracleClient::new(&who("oracle")).wake(id);
    let first = due(&s);
    s.run("anyone", wake(1)).assert_success();
    s.pass(1);
    assert_eq!(due(&s), first);
    s.pass(LOOK_MS as u64 + GIVEN_UP_MS);
    s.run("anyone", wake(1)).assert_success();
    s.pass(1);
    let second = due(&s);
    assert_ne!(second, first);
    s.run("anyone", wake(1)).assert_success();
    s.pass(1);
    assert_eq!(due(&s), second);
    assert!(!s.run("anyone", wake(2)).is_success());
}

#[test]
fn the_low_and_high_cover_a_save_that_was_dropped_too() {
    let s = Session::new();
    let start = s.steady(BTC, 40);
    let calm = s.tick().unwrap();
    assert_eq!(calm[2..5], [BTC, BTC, start]);
    s.steady(BTC + BTC / 100, 2);
    let spike = s.tick().unwrap();
    assert_eq!(spike[2..5], [BTC, BTC + BTC / 100, start]);
    // This one may take the place of the spike before Stellar saw it.
    s.steady(BTC, 40);
    let after = s.tick().unwrap();
    assert_eq!(after[..5], [BTC, after[1], BTC, BTC + BTC / 100, start]);

    s.steady(BTC, 100);
    let later = s.tick().unwrap();
    assert_eq!(later[2..5], [BTC, BTC, later[1] - (REACH_S - 1)]);
}

#[test]
fn the_low_and_high_do_not_reach_over_a_silence() {
    let s = Session::new();
    s.steady(BTC, 10);
    s.tick().unwrap();
    s.pass(20_000);
    let start = s.steady(BTC * 2, 5);
    let now = s.tick().unwrap();
    assert_eq!(now[2..5], [BTC * 2, BTC * 2, start]);
}

#[test]
fn a_spike_right_after_a_save_is_still_in_the_second_save_after_it() {
    let s = Session::new();
    // As it runs: a price every second and a look every two.
    let next = |spike: u64| {
        for seconds in 1.. {
            s.steady(BTC + if seconds == 1 { spike } else { 0 }, 1);
            if seconds % 2 == 0 {
                if let Some(saved) = s.look(1) {
                    return saved;
                }
            }
        }
        unreachable!()
    };
    next(0);
    next(0);
    let spike = BTC / MOVE - 1;
    assert_eq!(next(spike)[3], BTC + spike);
    assert_eq!(next(0)[3], BTC + spike);
}

/// The gateway runs a timer with 25 million gas.
#[test]
fn a_save_of_the_most_feeds_leaves_gas_to_spare() {
    const NAMES: [&str; 6] = ["a", "b", "c", "d", "e", "f"];
    let s = Session::with(&NAMES[..MOST], true);
    s.pass(10);
    s.receive(1, HOME, MOST * NUMBERS * 8).assert_success();
    for second in 0..REACH_S + 10 {
        let push = move || {
            for name in &NAMES[..MOST] {
                FlybyFeedClient::new(&who(name)).push(BTC + second, 0, u64::MAX);
            }
        };
        s.run("operator", push).assert_success();
        s.pass(1000);
    }
    let ran = s.run("anyone", || {
        let before = gas_remaining();
        FlybyTasksClient::new(&who("tasks")).run(&who("oracle"), 1);
        before - gas_remaining()
    });
    assert_eq!(ran.filter_events::<CommitEvent>(&who("port")).len(), 1);
    let gas = ran.assert_return_as::<u64>();
    println!("{gas} gas");
    assert!(gas < 15_000_000, "{gas}");

    let config = |feeds: usize| Config {
        port: Address::new(who("port")),
        home: HOME,
        tasks: Address::new(who("tasks")),
        feeds: vec![Address::new(who("btc")); feeds],
    };
    let chain = Session::with(&[], false);
    oracle::register_mock_contract(&chain.chain).deploy_contract_to(&who("another"));
    let make = move || OracleClient::new(&who("another")).initialize(&config(MOST + 1));
    let refused = chain.run("operator", make).assert_abort_as::<OracleError>();
    assert_eq!(refused, OracleError::TooManyFeeds);
}

#[test]
fn keeps_the_last_price_of_each_of_ten_earlier_minutes() {
    let s = Session::new();
    let mut minutes: Vec<(u64, u64)> = Vec::new();
    let mut n = 0;
    while minutes.len() < 13 {
        n += 1;
        let price = BTC + n;
        let at = s.post(price, XLM);
        let Some(now) = s.tick() else { continue };
        assert_eq!(now[..2], [price, at]);
        if minutes.last().is_some_and(|last| last.1 / 60 == at / 60) {
            minutes.pop();
        }
        let before: Vec<_> = minutes.iter().rev().take(PAST).copied().collect();
        assert_eq!(past(&now), before);
        minutes.push((price, at));
    }
    // No minute was missed.
    assert!(minutes.windows(2).all(|m| m[1].1 / 60 == m[0].1 / 60 + 1));
}

#[test]
fn a_silent_minute_leaves_a_gap() {
    let s = Session::new();
    let first = s.post(BTC, XLM);
    s.tick().unwrap();
    s.pass(180_000);
    assert_eq!(s.tick(), None);
    s.post(BTC + 1, XLM);
    let now = s.tick().unwrap();
    assert_eq!(past(&now), [(BTC, first)]);
}

#[test]
fn the_next_session_goes_on_with_the_history() {
    let s = Session::new();
    s.post(BTC, XLM);
    let mut state = s.tick().unwrap();
    // This one came from a clock that was a day ahead.
    let ahead = s.second() + 86_400;
    (state[5], state[6]) = (state[0], state[1]);
    (state[0], state[1]) = (1, ahead);
    let earlier = (state[5], state[6]);
    let bytes = state.iter().flat_map(|n| n.to_be_bytes()).collect();
    s.arrive(2, HOME, bytes).assert_success();
    s.pass(60_000);
    let at = s.post(BTC, XLM);
    let now = s.tick_of(2).unwrap();
    assert_eq!(now[..5], [BTC, at, BTC, BTC, at]);
    assert_eq!(past(&now), [earlier]);
}

#[test]
fn a_last_price_ahead_of_the_clock_is_replaced_at_once() {
    let s = Session::new();
    s.post(BTC, XLM);
    let mut state = s.tick().unwrap();
    state[1] = s.second() + 40;
    let bytes = state.iter().flat_map(|n| n.to_be_bytes()).collect();
    s.arrive(2, HOME, bytes).assert_success();
    s.pass(LOOK_MS as u64);
    let at = s.post(BTC, XLM);
    assert_eq!(s.tick_of(2).unwrap()[..2], [BTC, at]);
}

#[test]
fn a_price_older_than_the_last_one_does_not_replace_it() {
    let s = Session::new();
    s.post(BTC, XLM);
    let mut state = s.tick().unwrap();
    s.pass(100_000);
    // Another session had the prices for a while, and this one's feed stopped before.
    (state[0], state[1]) = (BTC * 2, s.second() - 10);
    let bytes = state.iter().flat_map(|n| n.to_be_bytes()).collect();
    s.arrive(2, HOME, bytes).assert_success();
    s.pass(LOOK_MS as u64);
    assert_eq!(s.tick_of(2), None);
}

#[test]
fn a_minute_longer_ago_than_ten_is_dropped() {
    let s = Session::new();
    let first = s.post(BTC, XLM);
    s.tick().unwrap();
    s.pass(60_000 * 5);
    let second = s.post(BTC + 1, XLM);
    let now = s.tick().unwrap();
    assert_eq!(past(&now), [(BTC, first)]);
    s.pass(60_000 * 6);
    s.post(BTC + 2, XLM);
    let now = s.tick().unwrap();
    assert_eq!(past(&now), [(BTC + 1, second)]);
}

#[test]
fn the_minute_before_the_last_one_stays_however_long_ago() {
    let s = Session::new();
    let first = s.post(BTC, XLM);
    s.tick().unwrap();
    s.pass(60_000 * 60);
    let second = s.post(BTC + BTC / 100, XLM);
    let now = s.tick().unwrap();
    assert_eq!(past(&now), [(BTC, first)]);
    s.pass(60_000);
    s.post(BTC, XLM);
    let now = s.tick().unwrap();
    assert_eq!(past(&now), [(BTC + BTC / 100, second)]);
}
