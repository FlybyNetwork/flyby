use flyby_engine::*;
use oracle::*;
use thruput_sdk::*;

const HOME: StellarAddress = StellarAddress::Contract([7; 32]);
const BTC: u64 = 50_000_0000_0000;
const XLM: u64 = 1100_0000;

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
        let chain = TestEnvironment::no_cost();
        flyby_port::register_mock_contract(&chain).deploy_contract_to(&who("port"));
        flyby_tasks::register_mock_contract(&chain).deploy_contract_to(&who("tasks"));
        flyby_feed::register_mock_contract(&chain).deploy_contract_to(&who("btc"));
        flyby_feed::register_mock_contract(&chain).deploy_contract_to(&who("xlm"));
        oracle::register_mock_contract(&chain).deploy_contract_to(&who("oracle"));
        let now = chain
            .transact(|tx| tx.call(&who("anyone")).run(get_block_timepoint))
            .assert_return_as::<TimePoint>();
        let s = Session {
            chain,
            now: std::cell::Cell::new(*now),
        };
        s.run("operator", || {
            port().initialize(&who("operator"));
            for feed in ["btc", "xlm"] {
                FlybyFeedClient::new(&who(feed)).initialize(&who("operator"));
            }
            OracleClient::new(&who("oracle")).initialize(&Config {
                port: Address::new(who("port")),
                home: HOME,
                tasks: Address::new(who("tasks")),
                feeds: vec![Address::new(who("btc")), Address::new(who("xlm"))],
            });
        })
        .assert_success();
        s.pass(10);
        s.receive(1, HOME, 32).assert_success();
        s.pass(LOOK_MS as u64);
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
        self.run("operator", move || {
            let key = b"prices".as_slice().try_into().unwrap();
            let state = vec![0; bytes].as_slice().try_into().unwrap();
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

    /// Lets the timer run once. Returns what it saved, if it did.
    fn tick(&self) -> Option<Vec<u64>> {
        let ran = self.run("anyone", || {
            FlybyTasksClient::new(&who("tasks")).run(&who("oracle"), 1)
        });
        ran.assert_success();
        self.pass(LOOK_MS as u64);
        saved(&ran)
    }
}

/// Price and time of each asset in what was committed.
fn saved(result: &TransactResult) -> Option<Vec<u64>> {
    let events = result.filter_events::<CommitEvent>(&who("port"));
    assert!(events.len() <= 1);
    let commit = events.first()?.payload();
    let numbers = commit.state.as_slice().as_chunks().0;
    Some(numbers.iter().map(|n| u64::from_be_bytes(*n)).collect())
}

#[test]
fn saves_the_first_prices_and_then_only_moves() {
    let s = Session::new();
    assert_eq!(s.tick(), None);

    let at = s.post(BTC, XLM);
    assert_eq!(s.tick(), Some(vec![BTC, at, XLM, at]));
    assert_eq!(s.tick(), None);

    s.post(BTC + BTC / 1000 - 1, XLM);
    assert_eq!(s.tick(), None);
    let at = s.post(BTC, XLM - XLM / 1000);
    assert_eq!(s.tick(), Some(vec![BTC, at, XLM - XLM / 1000, at]));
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

    s.run("operator", || FlybyFeedClient::new(&who("btc")).push(BTC, 0, u64::MAX))
        .assert_success();
    let at = s.second();
    s.pass(10);
    assert_eq!(s.tick(), Some(vec![BTC, at, XLM, old]));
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
    assert_eq!(saved(&released), Some(vec![BTC, at, XLM, at]));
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
        let (state, data) = ([].as_slice().try_into().unwrap(), [].as_slice().try_into().unwrap());
        FlybyAppClient::new(&who("oracle")).flyby_receive(2, &HOME, key, state, data)
    };
    let forged = s.run("anyone", forged).assert_abort_as::<OracleError>();
    assert_eq!(forged, OracleError::NotAllowed);
    assert!(!s.receive(2, stranger, 32).is_success());
    assert!(!s.receive(2, HOME, 16).is_success());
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
