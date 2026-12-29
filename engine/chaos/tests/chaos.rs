use flyby_chaos::*;
use flyby_engine::*;
use flyby_random::prover::{ledger, stellar};
use thruput_sdk::crypto::sha256;
use thruput_sdk::*;

const MS: u64 = 1_000_000;
const VALIDATOR: u8 = 7;
/// Of the chain in these tests.
const LONG: u64 = 2 * LAST;

fn who(name: &str) -> ContractAddress {
    ContractAddress::named(name)
}

fn app() -> ChaosClient {
    ChaosClient::new(&who("chaos"))
}

fn feed() -> FlybyFeedClient {
    FlybyFeedClient::new(&who("chaos"))
}

/// The end of a chain, and then its secrets in the order they are shown.
fn chain(env: &TestEnvironmentHandle, steps: u64) -> Vec<[u8; 32]> {
    let mut all = vec![[1; 32]];
    // No call gives back more than a kilobyte.
    while (all.len() as u64) < steps + 1 {
        let mut last = *all.last().unwrap();
        let hashes = move || {
            let next = (0..30).map(|_| {
                last = *sha256(&last);
                last
            });
            next.collect::<Vec<_>>()
        };
        let some = env.transact(|tx| tx.call(&who("anyone")).run(hashes));
        all.extend(some.assert_return_as::<Vec<[u8; 32]>>());
    }
    all.truncate(steps as usize + 1);
    all.reverse();
    all
}

/// In milliseconds since 1970. By the clock every run would have other prices, and two tables could differ.
const ZERO: u64 = 1_900_000_000_000;

struct Table {
    env: TestEnvironmentHandle,
    /// Milliseconds since 1970 at a whole ten seconds.
    zero: u64,
    now: std::cell::Cell<u64>,
    chain: Vec<[u8; 32]>,
}

impl Table {
    /// With a chain given at zero.
    fn new() -> Self {
        let env = TestEnvironment::no_cost();
        flyby_chaos::register_mock_contract(&env).deploy_contract_to(&who("chaos"));
        let chain = chain(&env, LONG);
        let table = Table {
            env,
            zero: ZERO,
            now: ZERO.into(),
            chain,
        };
        table.at(0);
        table.run("keeper", || {
            feed().initialize(&who("keeper"));
            app().trust(&stellar(VALIDATOR));
        });
        table.start(table.chain[0]);
        table
    }

    fn at(&self, ms: u64) {
        self.now.set(self.zero + ms);
        self.next_block();
    }

    fn next_block(&self) {
        let now = TimePoint::new(self.now.get() * MS);
        self.env.advance_block_at(now);
    }

    fn call(
        &self,
        name: &str,
        f: impl FnOnce() + std::panic::UnwindSafe + 'static,
    ) -> TransactResult {
        let result = self.env.transact(|tx| tx.call(&who(name)).run(f));
        self.next_block();
        result
    }

    fn run(&self, name: &str, f: impl FnOnce() + std::panic::UnwindSafe + 'static) {
        self.call(name, f).assert_success();
    }

    fn start(&self, end: [u8; 32]) {
        self.run("keeper", move || app().start(end, LONG));
    }

    /// A ledger that closes `ms` after zero.
    fn ledger(&self, ms: u64) -> Ledger {
        ledger(VALIDATOR, [(ms / 100) as u8; 32], self.zero + ms)
    }

    fn try_bring(&self, ledger: Ledger) -> TransactResult {
        self.call("keeper", move || app().bring(&ledger))
    }

    fn bring(&self, ms: u64) {
        self.try_bring(self.ledger(ms)).assert_success();
    }

    fn try_show(&self, shown: u64) -> TransactResult {
        let (started, secret) = (self.walk().started, self.chain[shown as usize]);
        self.call("keeper", move || app().show(started, shown, secret))
    }

    fn show(&self, shown: u64) {
        self.try_show(shown).assert_success();
    }

    fn walk(&self) -> Walk {
        self.env
            .transact(|tx| tx.call(&who("anyone")).run(|| app().walk()))
            .assert_return_as::<Option<Walk>>()
            .unwrap()
    }

    fn gaps(&self) -> Gaps {
        self.env
            .transact(|tx| tx.call(&who("anyone")).run(|| app().gaps()))
            .assert_return_as()
    }

    fn second(&self, ms: u64) -> Option<Second> {
        let second = (self.zero + ms) / 1000;
        self.env
            .transact(|tx| tx.call(&who("anyone")).run(move || app().second(second)))
            .assert_return_as()
    }

    fn range(&self, ms: u64, seconds: u32) -> Option<Range> {
        let second = (self.zero + ms) / 1000;
        self.env
            .transact(|tx| {
                tx.call(&who("anyone"))
                    .run(move || feed().range(second, seconds))
            })
            .assert_return_as()
    }

    fn quote(&self) -> Option<Quote> {
        self.env
            .transact(|tx| tx.call(&who("anyone")).run(|| feed().quote()))
            .assert_return_as()
    }

    /// The slot this long after zero.
    fn slot(&self, ms: u64) -> u64 {
        (self.zero + ms) / STEP_MS
    }

    /// The first ledger closes at 2 s and counts from 4 s on, where the walk begins.
    fn begin(&self) {
        self.at(2500);
        self.bring(2000);
        self.at(4000);
        self.show(1);
    }

    /// Shows the steps up to this one, with a ledger every five seconds. Says when the next one closes.
    fn walk_to(&self, last: u64) -> u64 {
        let (mut closed, mut shown) = (7000, self.walk().shown);
        while shown < last {
            self.at(closed + 5000);
            self.bring(closed);
            shown = (shown + 50).min(last);
            self.show(shown);
            closed += 5000;
        }
        closed
    }
}

trait Fails {
    fn fails(&self, with: ChaosError);
}

impl Fails for TransactResult {
    fn fails(&self, with: ChaosError) {
        assert_eq!(self.assert_abort_as::<ChaosError>(), with);
    }
}

#[test]
fn a_step_is_shown_when_it_is_due_and_not_before() {
    let t = Table::new();
    assert_eq!(t.quote(), None);
    t.begin();
    assert_eq!(t.walk().slot, t.slot(4000));
    t.try_show(2).fails(ChaosError::TooEarly);
    t.at(4099);
    t.try_show(2).fails(ChaosError::TooEarly);
    t.at(4100);
    t.show(2);
    let quote = t.quote().unwrap();
    assert_eq!(*quote.at, (t.zero + 4100) * MS);
    assert_eq!(quote.price, t.walk().price);
}

#[test]
fn a_call_that_lands_late_or_twice_changes_nothing() {
    let t = Table::new();
    t.begin();
    t.at(4300);
    t.show(4);
    let walk = t.walk();
    t.show(4);
    t.show(2);
    assert_eq!(t.walk(), walk);
    // Meant for a chain that is gone.
    let secret = t.chain[5];
    t.at(4400);
    t.run("keeper", move || app().show(1, 5, secret));
    assert_eq!(t.walk(), walk);
}

#[test]
fn steps_shown_late_and_at_once_are_the_same_steps() {
    let [one, late] = [Table::new(), Table::new()];
    one.begin();
    late.begin();
    for ms in (4100..=11_000).step_by(100) {
        one.at(ms);
        if ms == 7500 {
            one.bring(7000);
        }
        one.show((ms - 4000) / 100 + 1);
    }
    late.at(20_000);
    late.bring(7000);
    late.show(71);
    let (one_walk, late_walk) = (one.walk(), late.walk());
    assert_eq!(one_walk.price, late_walk.price);
    assert_eq!(one_walk.slot - one.slot(0), late_walk.slot - late.slot(0));
    for ms in (4000..=11_000).step_by(1000) {
        let ends = |t: &Table| t.second(ms).map(|s| (s.low, s.high, s.close, s.steps));
        assert_eq!(ends(&one), ends(&late));
    }
    assert_eq!(late.gaps(), Gaps::default());
}

#[test]
fn anybody_can_work_the_price_out_again() {
    let t = Table::new();
    t.begin();
    t.at(12_000);
    t.bring(7000);
    t.show(80);
    let (mut price, mut low, mut high) = (START, vec![], vec![]);
    for i in 0..80 {
        // The second ledger closed at 7 s, so it counts from 9 s on.
        let ledger = t.ledger(if i < 50 { 2000 } else { 7000 });
        if i % 10 == 0 {
            low.push(price);
            high.push(price);
        }
        let secret = t.chain[i + 1];
        let bits = t
            .env
            .transact(|tx| tx.call(&who("anyone")).run(move || bits(&secret, &ledger)))
            .assert_return_as::<[u8; 32]>();
        price = after(price, &bits);
        *low.last_mut().unwrap() = price.min(*low.last().unwrap());
        *high.last_mut().unwrap() = price.max(*high.last().unwrap());
    }
    assert_eq!(t.walk().price, price);
    for i in 0..8 {
        let kept = t.second(4000 + i as u64 * 1000).unwrap();
        assert_eq!((kept.low, kept.high, kept.steps), (low[i], high[i], 10));
        assert_eq!(kept.shown, i as u64 * 10 + 10);
        assert_eq!(kept.taken, if i < 5 { 1 } else { 2 });
    }
    let taken = t
        .env
        .transact(|tx| tx.call(&who("anyone")).run(|| app().ledger(2)))
        .assert_return_as::<Option<Taken>>()
        .unwrap();
    let from = t.slot(9000);
    let ledger = t.ledger(7000);
    assert_eq!(taken, Taken { ledger, from });
}

#[test]
fn a_secret_off_the_chain_is_refused() {
    let t = Table::new();
    t.begin();
    t.at(4200);
    let started = t.walk().started;
    for (shown, secret) in [(2, t.chain[3]), (3, t.chain[2]), (2, [9; 32])] {
        t.call("keeper", move || app().show(started, shown, secret))
            .fails(ChaosError::WrongSecret);
    }
    let secret = t.chain[2];
    t.call("mallory", move || app().show(started, 2, secret))
        .fails(ChaosError::NotKeeper);
}

#[test]
fn a_ledger_has_to_be_signed_by_a_validator_and_close_after_the_chain_was_given() {
    let t = Table::new();
    t.at(3000);
    t.try_bring(t.ledger(BEFORE_MS))
        .fails(ChaosError::WrongLedger);
    t.try_bring(ledger(8, [1; 32], t.zero + 2000))
        .fails(ChaosError::WrongLedger);
    let mut other = t.ledger(2000);
    other.transactions = [3; 32];
    t.try_bring(other).fails(ChaosError::WrongLedger);
    let good = t.ledger(2000);
    t.call("mallory", move || app().bring(&good))
        .fails(ChaosError::NotKeeper);
    t.bring(2000);
}

#[test]
fn no_ledger_can_be_left_out() {
    let t = Table::new();
    t.begin();
    t.at(13_000);
    // One that closed at 7 s is missing.
    t.try_bring(t.ledger(12_000)).fails(ChaosError::WrongLedger);
    t.try_bring(t.ledger(2000)).fails(ChaosError::WrongLedger);
    // The steps wait for it from the first one that it counts for.
    t.try_show(51).fails(ChaosError::NoLedger);
    t.show(50);
    t.bring(7000);
    // One after the other.
    t.try_bring(t.ledger(12_000)).fails(ChaosError::WrongLedger);
    t.show(51);
    t.bring(12_000);
}

/// The keeper knows every secret, so with a choice of ledger it could take the price that it likes.
#[test]
fn it_makes_no_difference_when_a_ledger_is_brought() {
    // The time between two is five seconds. Another one must not open a choice either.
    for apart in [5000, 5030, 6300, 8900, 4700, 1000] {
        let next = 2000 + apart;
        // The first step that the next one counts for, from 4 s on.
        let from = (next + AFTER_MS).max(9000).div_ceil(STEP_MS) * STEP_MS;
        let last = (from - 4000) / STEP_MS + 5;
        let [soon, late, bit_by_bit] = [Table::new(), Table::new(), Table::new()];
        for t in [&soon, &late, &bit_by_bit] {
            t.begin();
            t.at(from + 1000);
        }
        soon.bring(next);
        soon.show(last);
        // As far as it gets without.
        late.try_show(51).fails(ChaosError::NoLedger);
        late.show(50);
        late.try_show(51).fails(ChaosError::NoLedger);
        late.bring(next);
        late.show(last);
        bit_by_bit.show(30);
        bit_by_bit.bring(next);
        for shown in 31..=last {
            bit_by_bit.show(shown);
        }
        let taken = |t: &Table| {
            let ledger = t
                .env
                .transact(|tx| tx.call(&who("anyone")).run(|| app().ledger(2)));
            ledger.assert_return_as::<Option<Taken>>().unwrap()
        };
        assert_eq!(taken(&soon).from, soon.slot(from), "{apart}");
        for t in [&late, &bit_by_bit] {
            assert_eq!(t.walk(), soon.walk(), "{apart}");
            assert_eq!(taken(t), taken(&soon), "{apart}");
            for ms in (4000..from + 1000).step_by(1000) {
                let ends = |t: &Table| t.second(ms).map(|s| (s.low, s.high, s.close, s.taken));
                assert_eq!(ends(t), ends(&soon), "{apart}");
            }
        }
    }
}

#[test]
fn after_a_minute_of_silence_the_steps_go_on_at_a_new_time_and_the_gap_is_counted() {
    let t = Table::new();
    t.begin();
    t.at(5000);
    t.show(8);
    let last = 4700;
    // The next one is a minute late, and still made for its own time.
    t.at(last + 60_000);
    t.show(9);
    assert_eq!(t.gaps(), Gaps::default());
    let gone = t.walk().slot + 1;
    let now = last + 100 + 60_100;
    t.at(now);
    t.try_show(10).fails(ChaosError::NoLedger);
    t.bring(now - 4000);
    t.show(10);
    let walk = t.walk();
    assert_eq!(walk.shown, 10);
    let from = walk.since;
    assert_eq!(from % STEPS, 0);
    assert!(from <= t.slot(now) && from + STEPS > t.slot(now));
    let steps = from - gone;
    assert_eq!(t.gaps(), Gaps { count: 1, steps });
    assert_eq!(t.quote().unwrap().since, from / STEPS);
    // The second in which it stopped never gets complete.
    assert!(!t.range(4000, 1).unwrap().complete);
    assert_eq!(t.range(5000, 59), None);
}

#[test]
fn a_chain_can_be_left_only_after_a_silence_and_its_seconds_stay() {
    let t = Table::new();
    t.begin();
    t.at(10_000);
    t.bring(7000);
    t.show(60);
    let kept = t.second(9000);
    let left = t.walk();
    let end = [5; 32];
    let leave = || t.call("keeper", move || app().start(end, LONG));
    leave().fails(ChaosError::TooEarly);
    t.at(9900 + 60_000);
    leave().fails(ChaosError::TooEarly);
    t.at(9900 + 60_100);
    let result = leave();
    result.assert_success();
    // Its last secret is still to be found, and all before it follow.
    assert_eq!((left.shown, left.secret), (60, t.chain[60]));
    let told = result.filter_events::<StartEvent>(&who("chaos"));
    let told = told[0].payload();
    assert_eq!((told.end, told.steps), (end, LONG));
    assert_eq!(told.before.as_ref(), Some(&left));
    let started = left.started;
    let kept_of = |started: u64| {
        t.env
            .transact(|tx| tx.call(&who("anyone")).run(move || app().left(started)))
            .assert_return_as::<Option<Walk>>()
    };
    assert_eq!(kept_of(started), Some(left));
    // The one that goes on is not over.
    let next = t.walk().started;
    assert_eq!(kept_of(next), None);
    assert_eq!(t.quote(), None);
    assert_eq!(t.second(9000), kept);
    t.call("mallory", move || app().start(end, LONG))
        .fails(ChaosError::NotKeeper);
    // Another one before the first step. The gap lasts until that, and is one.
    t.at(100_000);
    t.start(t.chain[0]);
    assert_eq!(kept_of(next), None);
    assert_eq!(t.gaps(), Gaps::default());
    t.at(200_000);
    t.bring(197_000);
    t.show(1);
    let steps = t.slot(200_000) - t.slot(9900) - 1;
    assert_eq!(t.gaps(), Gaps { count: 1, steps });
}

#[test]
fn a_new_chain_never_writes_over_the_seconds_of_the_old_one() {
    let t = Table::new();
    t.begin();
    let closed = t.walk_to(LONG) + 5000;
    let end = t.walk().slot;
    let kept = t.second(end * STEP_MS - t.zero);
    t.start(t.chain[0]);
    let now = closed + 2500;
    t.at(now);
    t.bring(closed);
    // So many steps would begin before the old ones ended.
    let count = t.slot(now) - end + STEPS;
    t.try_show(count).fails(ChaosError::TooEarly);
    t.show(1);
    assert_eq!(t.second(end * STEP_MS - t.zero), kept);
    let steps = t.walk().since - end - 1;
    assert!(steps > 0);
    assert_eq!(t.gaps(), Gaps { count: 1, steps });
}

#[test]
fn a_price_ends_a_minute_before_its_chain() {
    let t = Table::new();
    t.begin();
    let closed = t.walk_to(LONG - LAST);
    assert!(t.quote().is_some());
    t.at(closed);
    t.show(LONG - LAST + 1);
    assert_eq!(t.quote(), None);
}

#[test]
fn nobody_posts_this_price() {
    let t = Table::new();
    let posted = t.call("keeper", || feed().push(1, 0, u64::MAX));
    assert_eq!(posted.assert_abort_as::<FeedError>(), FeedError::NotKeeper);
}

#[test]
fn what_a_validator_signs_is_what_the_other_contract_takes() {
    let ledger = ledger(VALIDATOR, [4; 32], 1_798_556_976_840);
    assert_eq!(
        signed(&[1; 32], &ledger),
        flyby_random::signed(&[1; 32], &ledger)
    );
}

#[test]
fn a_step_is_as_long_as_there_are_more_heads_than_half() {
    let with = |coins: u64, last: u8| {
        let mut bits = [0; 32];
        bits[..8].copy_from_slice(&coins.to_be_bytes());
        bits[8] = last;
        step(&bits)
    };
    assert_eq!(with(0, LEAPS), -32);
    assert_eq!(with(u64::MAX, u8::MAX), 32);
    assert_eq!(with(u64::MAX, LEAPS - 1), 320);
    assert_eq!(with(u32::MAX as u64, 0), 0);
    assert_eq!(after(5 * UNIT, &[0; 32]), UNIT);
}

/// For whoever works a price out without this code.
#[test]
fn the_bits_of_a_step_are_known() {
    let known = [
        (
            7,
            "2a56d7748853d266ae86d2ea4e43188e454cca981b49f352a8163667119c0c07",
            -1,
        ),
        (
            157,
            "beb45e8dbf16050700cf86c2f4f652e5930e2c8e1a4fe3ea119684f9f45ed838",
            20,
        ),
    ];
    let env = TestEnvironment::no_cost();
    for (secret, text, size) in known {
        let mut ledger = ledger(VALIDATOR, [9; 32], 0);
        ledger.closed_ms = 1_798_556_976_840;
        let made = env
            .transact(|tx| {
                tx.call(&who("anyone"))
                    .run(move || bits(&[secret; 32], &ledger))
            })
            .assert_return_as::<[u8; 32]>();
        let hex: String = made.iter().map(|byte| format!("{byte:02x}")).collect();
        assert_eq!((hex.as_str(), step(&made)), (text, size));
    }
}
