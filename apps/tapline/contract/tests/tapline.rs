use flyby_engine::*;
use flyby_token::ERC20Client;
use tapline::odds::{Market, multiplier};
use tapline::*;
use thruput_sdk::*;

#[path = "../../../../engine/testapp/pairs.rs"]
mod pairs;
use pairs::every_two_in_one_block;
#[path = "../../../../engine/testapp/holds.rs"]
mod holds;
use holds::Holds;

/// Seconds.
const WEEK: u64 = 7 * 86_400;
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
    said: Holds,
}

impl Game {
    /// A funded pool and a price that wobbles by a row each second.
    fn new() -> Self {
        Self::asking(0, 1)
    }

    /// One that asks `more` on top of the odds, in thousandths, and ends its sales `lead` seconds ahead.
    fn asking(more: u64, lead: u64) -> Self {
        let env = TestEnvironment::no_cost();
        flyby_token::register_mock_contract(&env).deploy_contract_to(&who("token"));
        flyby_feed::register_mock_contract(&env).deploy_contract_to(&who("feed"));
        flyby_port::register_mock_contract(&env).deploy_contract_to(&who("port"));
        tapline::register_mock_contract(&env).deploy_contract_to(&who("tapline"));
        let now = env
            .transact(|tx| tx.call(&who("owner")).run(get_block_timepoint))
            .assert_return_as::<TimePoint>();
        let g = Game {
            env,
            // Ten past noon and five seconds of the next day like it: neither a time that nothing is sold at, nor a
            // whole minute. The odds go by the hour of the week, which must not turn between two games.
            column: (*now / SECOND / WEEK + 1) * WEEK / COLUMN + (12 * 3600 + 605) / COLUMN,
            now: 0.into(),
            said: Holds::default(),
        };
        g.run("owner", move || {
            feed().initialize(&who("owner"));
            token().initialize(&who("owner"));
            app().initialize(
                &who("owner"),
                &Address::new(who("token")),
                &Address::new(who("feed")),
                ROW,
                more,
                lead,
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
        let result = self.env.transact(|tx| tx.call(&who(caller)).run(f));
        self.said.hear(&result, &[who("token")]);
        result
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
fn a_touch_pays_at_once_and_a_miss_pays_nothing() {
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
    g.settle("alice", 2, above).fails(TaplineError::TooEarly);
    g.price(10_100, PRICE + 2 * ROW);
    g.settle("bob", 2, below).fails(TaplineError::TooEarly);
    g.settle("alice", 2, above).assert_success();
    g.next_block();
    assert_eq!(g.balance("alice"), FUND - 101 + payout);
    g.settle("alice", 2, above).fails(TaplineError::NoTap);

    for second in 11..=15 {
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
fn a_column_with_most_prices_missing_pays_what_was_touched_and_returns_the_rest() {
    for prices in [&[(10_000, 0), (14_000, 3)][..], &[(12_000, 3)]] {
        let [alice, bob, payout] = over_a_gap(prices);
        assert_eq!((alice, bob), (0, payout - 100));
    }
}

const HOME: StellarAddress = StellarAddress::Contract([7; 32]);

fn port() -> FlybyPortClient {
    FlybyPortClient::new(&who("port"))
}

/// What a call told Stellar: taps, staked, paid and held. Since when is the same each time.
fn told(result: &TransactResult) -> Vec<[i128; 4]> {
    let sent = result.filter_events::<CommitEvent>(&who("port"));
    let read = |state: &[u8]| {
        assert_eq!(state.len(), 152);
        std::array::from_fn(|i| i128::from_be_bytes(state[i * 16..][..16].try_into().unwrap()))
    };
    sent.iter()
        .map(|e| read(e.payload().state.as_slice()))
        .collect()
}

impl Game {
    /// One whose port runs and whose record is still on Stellar.
    fn apart() -> Self {
        let g = Self::new();
        g.run("owner", || port().initialize(&who("owner")))
            .assert_success();
        g.next_block();
        g
    }

    /// One whose record is on the session, as number 1.
    fn kept() -> Self {
        let g = Self::apart();
        g.keep("owner").assert_success();
        g.next_block();
        g.receive(1, HOME).assert_success();
        g.next_block();
        g
    }

    fn keep(&self, caller: &str) -> TransactResult {
        self.run(caller, || {
            app().keep(&Book {
                port: Address::new(who("port")),
                home: HOME,
            })
        })
    }

    fn receive(&self, arrival: u64, from: StellarAddress) -> TransactResult {
        self.run("owner", move || {
            let empty: [u8; 0] = [];
            port().receive(
                arrival,
                &who("tapline"),
                &from,
                b"totals".as_slice().try_into().unwrap(),
                empty.as_slice().try_into().unwrap(),
                empty.as_slice().try_into().unwrap(),
            )
        })
    }

    fn release(&self, caller: &str, record: u64) -> TransactResult {
        self.run(caller, move || {
            FlybyAppClient::new(&who("tapline")).flyby_release(record)
        })
    }

    fn report(&self) -> TransactResult {
        let told = self.run("anyone", || app().report());
        self.next_block();
        told
    }

    /// Whether a report would send nothing.
    fn is_told(&self) -> bool {
        self.run("anyone", || app().is_told()).assert_return_as()
    }

    fn totals(&self) -> Totals {
        self.run("anyone", || app().totals()).assert_return_as()
    }
}

#[test]
fn stellar_is_told_what_was_staked_and_paid_once_there_is_something_new() {
    let g = Game::kept();
    // It starts with its pool.
    assert_eq!(told(&g.report()), [[0, 0, 0, FUND]]);
    g.open(2);
    g.open(4);
    let hit = ROW_NOW + 2;
    g.tap("alice", 2, hit, 101, 0).assert_success();
    g.tap("bob", 2, ROW_NOW - 3, 100, 0).assert_success();
    g.tap("carol", 4, hit, 50, 0).assert_success();
    g.next_block();
    let payout = g.tap_of("alice", 2, hit).unwrap().payout;
    let open = g.report();
    assert!(told(&open).is_empty(), "a tap that is open does not count");
    g.price(9_500, PRICE);
    g.price(10_100, PRICE + 2 * ROW);
    for second in 11..=15 {
        g.price(second * 1000 + 100, PRICE);
    }
    // A win and a loss, in one block.
    g.settle("alice", 2, hit).assert_success();
    g.settle("bob", 2, ROW_NOW - 3).assert_success();
    g.next_block();
    g.settle("alice", 2, hit).fails(TaplineError::NoTap);
    let held = FUND + 251 - payout;
    assert_eq!(told(&g.report()), [[2, 201, payout, held]]);
    assert!(told(&g.report()).is_empty(), "nothing is new");

    // Carol's column has no prices, so the stake comes back.
    g.price(26_000, PRICE);
    g.settle("carol", 4, hit).assert_success();
    g.next_block();
    let all = [3, 251, payout + 50, held - 50];
    assert_eq!(told(&g.report()), [all]);
    for ahead in [2, 4] {
        g.close(ahead).assert_success();
    }
    g.next_block();
    // What the players lost is what the pool won.
    assert_eq!(g.free(), FUND + 251 - (payout + 50));
    assert_eq!(g.totals().held, g.free());
}

#[test]
fn taps_of_two_columns_settle_in_one_block() {
    let g = Game::kept();
    g.open(2);
    g.open(3);
    let row = ROW_NOW + 3;
    g.tap("alice", 2, row, 100, 0).assert_success();
    g.tap("bob", 3, row, 100, 0).assert_success();
    // Neither column has prices, so both stakes come back.
    g.price(21_000, PRICE);
    g.settle("alice", 2, row).assert_success();
    g.settle("bob", 3, row).assert_success();
    g.next_block();
    assert_eq!([g.balance("alice"), g.balance("bob")], [FUND, FUND]);
    assert_eq!(told(&g.report())[0], [2, 200, 200, FUND]);
}

#[test]
fn money_that_the_owner_moves_is_told_without_another_tap() {
    let g = Game::kept();
    g.open(2);
    g.tap("alice", 2, ROW_NOW + 3, 100, 0).assert_success();
    g.price(16_000, PRICE);
    g.settle("alice", 2, ROW_NOW + 3).assert_success();
    g.close(2).assert_success();
    g.next_block();
    assert_eq!(told(&g.report()), [[1, 100, 100, FUND]]);
    assert!(g.is_told());
    g.run("owner", || app().withdraw(FUND / 2)).assert_success();
    g.next_block();
    assert!(!g.is_told());
    assert_eq!(told(&g.report()), [[1, 100, 100, FUND / 2]]);
    assert!(told(&g.report()).is_empty());
    let more = || {
        token().adjust_allowance(&who("tapline"), 7);
        app().fund(7)
    };
    g.run("owner", more).assert_success();
    g.next_block();
    assert!(!g.is_told());
    assert_eq!(told(&g.report()), [[1, 100, 100, FUND / 2 + 7]]);
    // What others can move is not worth a commit.
    g.run("alice", || token().transfer(&who("tapline"), 1))
        .assert_success();
    g.open(6);
    g.tap("bob", 6, ROW_NOW + 3, 100, 0);
    g.next_block();
    assert!(g.is_told());
    assert!(told(&g.report()).is_empty());
}

#[test]
fn a_withdrawal_beside_the_first_report_is_told_by_the_next() {
    let g = Game::kept();
    let first = g.run("anyone", || app().report());
    let withdrawn = g.run("owner", || app().withdraw(FUND / 2));
    g.next_block();
    // The two wait for each other, or the next report says what the first could not see.
    if !withdrawn.is_success() {
        g.run("owner", || app().withdraw(FUND / 2)).assert_success();
        g.next_block();
    }
    assert_eq!(told(&first), [[0, 0, 0, FUND]]);
    assert_eq!(told(&g.report()), [[0, 0, 0, FUND / 2]]);
}

#[test]
fn a_record_that_was_taken_back_is_told_again() {
    let g = Game::kept();
    g.open(2);
    g.tap("alice", 2, ROW_NOW + 3, 100, 0).assert_success();
    g.price(16_000, PRICE);
    g.settle("alice", 2, ROW_NOW + 3).assert_success();
    g.next_block();
    assert_eq!(told(&g.report()).len(), 1);
    // That commit may never have reached Stellar.
    g.release("owner", 1).assert_success();
    g.next_block();
    g.receive(2, HOME).assert_success();
    g.next_block();
    let again = g.report();
    assert_eq!(told(&again), [[1, 100, 100, FUND]]);
    let (from, until, _) = proof(&again);
    assert_eq!(from, until - PROVEN);
    assert!(told(&g.report()).is_empty());
}

#[test]
fn the_totals_say_since_when_they_count() {
    let g = Game::kept();
    let made = g.totals().since;
    // The game begins with a pool, 70 seconds before time zero of its first column or more.
    assert!(made > 0 && made < g.column * COLUMN);
    let first = g.report();
    let sent = first.filter_events::<CommitEvent>(&who("port"));
    let state = &sent[0].payload().state;
    assert_eq!(state.as_slice()[80..88], made.to_be_bytes());
    assert_eq!(g.totals().since, made);
}

/// From which second up to which one a report has prices, and their hash.
fn proof(result: &TransactResult) -> (u64, u64, [u8; 32]) {
    let sent = result.filter_events::<CommitEvent>(&who("port"));
    let state = sent[0].payload().state.as_slice().to_vec();
    let second = |at: usize| u64::from_be_bytes(state[at..at + 8].try_into().unwrap());
    (second(88), second(96), state[104..136].try_into().unwrap())
}

impl Game {
    /// The hash as anyone can make it from what the feed says of each second.
    fn hash(&self, from: u64, until: u64) -> [u8; 32] {
        let bars = (from..until).map(|second| {
            self.run("anyone", move || feed().range(second, 1))
                .assert_return_as::<Option<Range>>()
        });
        let ends = bars.map(|bar| bar.map_or([0, 0], |bar| [bar.low, bar.high]));
        let bytes: Vec<u8> = ends.flatten().flat_map(u64::to_be_bytes).collect();
        self.run("anyone", move || *crypto::sha256(&bytes))
            .assert_return_as()
    }
}

/// The lowest and the highest price that a report names.
fn ends(result: &TransactResult) -> [u64; 2] {
    let sent = result.filter_events::<CommitEvent>(&who("port"));
    let state = sent[0].payload().state.as_slice().to_vec();
    [136, 144].map(|at| u64::from_be_bytes(state[at..at + 8].try_into().unwrap()))
}

#[test]
fn each_report_has_a_hash_of_the_prices_since_the_last() {
    let g = Game::kept();
    let start = g.column * COLUMN;
    let (from, until, hash) = proof(&g.report());
    // It is made in second zero, which is not over.
    assert_eq!((from, until), (start - PROVEN, start));
    assert_eq!(hash, g.hash(from, until));

    g.open(2);
    let hit = ROW_NOW + 2;
    g.tap("alice", 2, hit, 100, 0).assert_success();
    g.price(9_500, PRICE);
    g.price(10_100, PRICE + 2 * ROW);
    g.price(11_100, PRICE);
    g.settle("alice", 2, hit).assert_success();
    g.next_block();
    let second = g.report();
    let (from, until, hash) = proof(&second);
    assert_eq!((from, until), (start, start + 11));
    assert_eq!(hash, g.hash(from, until));
    assert_eq!(ends(&second), [PRICE, PRICE + 2 * ROW]);
    // Another price in the second that touched her square gives another hash.
    assert_ne!(hash, g.hash(from, until - 1));

    // After a long silence, only the latest seconds.
    g.run("owner", || app().withdraw(1)).assert_success();
    g.price(1_000_000, PRICE);
    let (from, until, _) = proof(&g.report());
    assert_eq!((from, until), (start + 1000 - PROVEN, start + 1000));
}

#[test]
fn a_column_that_paid_early_is_hashed_to_its_end() {
    let g = Game::kept();
    g.open(2);
    let start = (g.column + 2) * COLUMN;
    let hit = ROW_NOW + 2;
    for name in ["alice", "bob"] {
        g.tap(name, 2, hit, 100, 0).assert_success();
    }
    g.price(9_500, PRICE);
    g.price(12_100, PRICE + 2 * ROW);
    // Both in one block.
    g.settle("alice", 2, hit).assert_success();
    g.settle("bob", 2, hit).assert_success();
    g.next_block();
    // The second that decided it is not over yet, so its price is not in this one.
    let (_, until, _) = proof(&g.report());
    assert_eq!(until, start + 2);
    assert!(!g.is_told());
    g.price(13_000, PRICE);
    assert!(told(&g.report()).is_empty(), "the column still runs");
    assert!(!g.is_told());
    g.price(15_000, PRICE);
    let (from, until, hash) = proof(&g.report());
    assert_eq!((from, until), (start + 2, start + COLUMN));
    assert_eq!(hash, g.hash(from, until));
    assert!(g.is_told());
    assert!(told(&g.report()).is_empty());
}

#[test]
fn a_release_hashes_again_what_a_report_beside_it_had() {
    let g = Game::kept();
    let (_, until, _) = proof(&g.report());
    let (from, last, hash) = proof(&g.release("owner", 1));
    assert_eq!((from, last), (until - PROVEN, until));
    g.next_block();
    assert_eq!(hash, g.hash(from, last));
}

#[test]
fn the_same_goes_to_the_contract_on_stellar_to_be_checked() {
    let g = Game::kept();
    let sent = g.report();
    let commit = &sent.filter_events::<CommitEvent>(&who("port"))[0];
    let action = &sent.filter_events::<ActionEvent>(&who("port"))[0];
    assert_eq!(action.payload().contract, HOME);
    let (state, data) = (&commit.payload().state, &action.payload().data);
    assert_eq!(state.as_slice(), data.as_slice());
}

#[test]
fn what_open_taps_could_win_is_owed() {
    let g = Game::kept();
    assert_eq!(g.totals().owed, 0);
    g.open(2);
    let (hit, miss) = (ROW_NOW + 2, ROW_NOW - 3);
    g.tap("alice", 2, hit, 101, 0).assert_success();
    g.tap("bob", 2, miss, 100, 0).assert_success();
    g.next_block();
    let [alice, bob] =
        [("alice", hit), ("bob", miss)].map(|(name, row)| g.tap_of(name, 2, row).unwrap().payout);
    let first = g.report();
    let sent = first.filter_events::<CommitEvent>(&who("port"));
    let owed: [u8; 16] = sent[0].payload().state.as_slice()[64..80]
        .try_into()
        .unwrap();
    assert_eq!(i128::from_be_bytes(owed), alice + bob);
    g.price(9_500, PRICE);
    g.price(10_100, PRICE + 2 * ROW);
    g.settle("alice", 2, hit).assert_success();
    g.next_block();
    assert_eq!(g.totals().owed, bob);
}

#[test]
fn a_report_and_settlements_fit_in_one_block() {
    let g = Game::kept();
    g.open(2);
    let row = ROW_NOW + 3;
    for name in PLAYERS {
        g.tap(name, 2, row, 100, 0).assert_success();
    }
    g.price(16_000, PRICE);
    g.settle("alice", 2, row).assert_success();
    g.next_block();
    // It sees the block before, and the next one tells the rest.
    g.settle("bob", 2, row).assert_success();
    let first = g.run("anyone", || app().report());
    let second = g.run("anyone", || app().report());
    g.settle("carol", 2, row).assert_success();
    g.next_block();
    assert_eq!(told(&first)[0][0], 1);
    assert!(!second.is_success(), "one commit in a block");
    assert_eq!(told(&g.report())[0], [3, 300, 300, FUND]);
}

#[test]
fn a_market_goes_on_without_its_record() {
    let g = Game::kept();
    g.open(2);
    let row = ROW_NOW + 3;
    for name in PLAYERS {
        g.tap(name, 2, row, 100, 0).assert_success();
    }
    g.price(16_000, PRICE);
    g.settle("alice", 2, row).assert_success();
    g.next_block();
    let totals = |taps: i128, open: i128| [taps, taps * 100, taps * 100, FUND + open * 100];
    let released = g.release("owner", 1);
    assert_eq!(told(&released), [totals(1, 2)]);
    g.next_block();
    g.settle("bob", 2, row).assert_success();
    g.next_block();
    g.report().fails(TaplineError::WrongRecord);
    // Handed over again, it is told what was settled meanwhile.
    g.receive(2, HOME).assert_success();
    g.next_block();
    assert_eq!(told(&g.report()), [totals(2, 1)]);
}

#[test]
fn a_market_that_never_had_a_record_takes_and_settles_taps() {
    let g = Game::new();
    g.open(2);
    g.tap("alice", 2, ROW_NOW + 3, 100, 0).assert_success();
    g.price(16_000, PRICE);
    g.settle("alice", 2, ROW_NOW + 3).assert_success();
    g.next_block();
    assert_eq!(g.balance("alice"), FUND);
    assert_eq!(g.totals().taps, 1);
    g.report().fails(TaplineError::WrongRecord);
}

#[test]
fn strangers_cannot_touch_the_record() {
    let g = Game::apart();
    g.receive(1, HOME).fails(TaplineError::NotAllowed);
    g.release("owner", 1).fails(TaplineError::NotAllowed);
    g.keep("alice").fails(TaplineError::NotOwner);
    g.keep("owner").assert_success();
    g.next_block();
    g.receive(1, StellarAddress::Contract([9; 32]))
        .fails(TaplineError::Stranger);
    let forged = || {
        let empty: [u8; 0] = [];
        FlybyAppClient::new(&who("tapline")).flyby_receive(
            1,
            &HOME,
            b"totals".as_slice().try_into().unwrap(),
            empty.as_slice().try_into().unwrap(),
            empty.as_slice().try_into().unwrap(),
        )
    };
    g.run("alice", forged).fails(TaplineError::NotAllowed);
    g.receive(1, HOME).assert_success();
    g.next_block();
    g.receive(2, HOME).fails(TaplineError::WrongRecord);
    g.release("alice", 1).fails(TaplineError::NotAllowed);
    g.release("owner", 2).fails(TaplineError::WrongRecord);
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
        g.board(ahead).iter().any(|pays| *pays > 0)
    };
    g.price(1000, PRICE);
    g.at(g.now.get() + SECOND / 2);
    assert!(sells(&g, 3));
    g.at(g.now.get() + 1);
    assert!(!sells(&g, 4));
    // Away for a while, and back.
    for second in 0..=60 {
        g.price(12_000 + second * 1000, PRICE + second as u64 % 2 * ROW);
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

/// What the feed knows is what the odds go by: both averages, the last five
/// seconds, and the middle of the second at each time that is looked back to.
#[test]
fn payouts_go_by_what_the_feed_knows() {
    for (climb, step, calm) in [(310, ROW / 5, 0), (20, 4 * ROW, 45)] {
        let g = Game::new();
        let second = climb + calm;
        for s in 1..=second {
            g.price(s as i64 * 1000, PRICE + s.min(climb) * step);
        }
        let quote = g.run("anyone", || feed().quote());
        let Quote { fast, slow, .. } = quote.assert_return_as::<Option<Quote>>().unwrap();
        assert_eq!(fast < slow, calm > 0, "{fast} {slow}");
        let price = PRICE + climb * step;
        // Halfway through the rise of that second, or between the two rows it went to and fro before.
        let middle = |back: u64| match second.checked_sub(back) {
            Some(s) if s > climb => Some(price),
            Some(s) if s > 0 => Some(PRICE + s * step - step / 2),
            _ => (back < second + 70).then_some(PRICE + ROW / 2),
        };
        let market = Market {
            price,
            fast,
            slow,
            low: if calm == 0 { price - 5 * step } else { price },
            high: price,
            then: [1, 10, 120, 300, 600, 3600].map(middle),
        };
        let ahead = second / COLUMN + 3;
        g.open(ahead);
        let (column, row) = (g.column + ahead, price / ROW);
        let wait = (column * COLUMN * SECOND - g.now.get()) / 1_000_000;
        let pays = |market: &Market| {
            [0, 1, 2, 3].map(|up| {
                multiplier(market, column * COLUMN, wait, (row + up) * ROW, ROW, 0).unwrap_or(0)
            })
        };
        let board = g.run("anyone", move || app().board(column, 1, row, 4));
        let expected = pays(&market);
        assert_eq!(board.assert_return_as::<Vec<u32>>(), expected);
        assert!(expected[1] > 0);
        // Each of them counts.
        let mut other = [market; 6];
        other[0].fast = slow + fast;
        other[1].slow = fast / 2;
        other[2].low -= 20 * step;
        other[3].then[0] = Some(price + 2 * ROW);
        other[4].then[2] = Some(price + 400 * ROW);
        other[5].then[3] = Some(price + 400 * ROW);
        for (i, other) in other.iter().enumerate() {
            assert_ne!(pays(other), expected, "{i}");
        }
    }
}

/// The one second known from around then may be five off, and its middle counts. With one known on either side, it is the
/// middle of both.
#[test]
fn far_boxes_go_by_the_middle_of_what_is_known_around_then() {
    let high = PRICE + 60 * ROW;
    far_boxes_go_by(None, u64::midpoint(PRICE + 5, high));
    let low = PRICE - 30 * ROW;
    far_boxes_go_by(Some(low), u64::midpoint(low, high));
}

fn far_boxes_go_by(before: Option<u64>, then: u64) {
    let g = Game::new();
    for second in 1..=4 {
        g.price(second * 1000 + 500, PRICE + second as u64 / 3);
    }
    if let Some(price) = before {
        g.price(5500, price);
    }
    for second in 15..=130 {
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
    let from = g.column * COLUMN + second;
    let range = |back: u64, seconds| {
        let range = g.run("anyone", move || feed().range(from - back, seconds));
        range.assert_return_as::<Option<Range>>().unwrap()
    };
    let Range { low, high, .. } = range(4, 5);
    let middle = |back| {
        let Range { low, high, .. } = range(back, 1);
        Some(low + (high - low) / 2)
    };
    let row = price / ROW + 1;
    let pays = |then| {
        let market = Market {
            price,
            fast,
            slow,
            low,
            high,
            then: [middle(1), middle(10), then, None, None, None],
        };
        let wait = (column * COLUMN * SECOND - g.now.get()) / 1_000_000;
        multiplier(&market, column * COLUMN, wait, row * ROW, ROW, 0).unwrap_or(0)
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
fn a_market_that_asks_more_pays_less_for_the_same_square() {
    let [plain, asking] = [0, 100].map(|more| {
        let g = Game::asking(more, 1);
        g.open(2);
        let pays = g.board(2);
        g.tap("alice", 2, ROW_NOW + 2, 100, 0).assert_success();
        g.next_block();
        let sold = g.tap_of("alice", 2, ROW_NOW + 2).unwrap();
        assert_eq!(sold.payout, i128::from(pays[8]));
        f64::from(pays[8])
    });
    // The chance counts for a tenth more, on what little the odds keep anyway.
    assert!((1.08..1.12).contains(&(plain / asking)), "{plain} {asking}");
}

#[test]
fn the_next_column_is_closed_when_sales_end_five_seconds_ahead() {
    let g = Game::asking(0, COLUMN);
    g.open(2);
    for second in 1..=5 {
        g.price(second * 1000, PRICE);
    }
    let row = ROW_NOW + 1;
    assert!(g.board(2).iter().any(|pays| *pays > 0));
    g.tap("alice", 2, row, 100, 0).assert_success();
    let [column, next] = [g.column + 2, g.column + 3];
    g.run("anyone", move || app().close(column))
        .fails(TaplineError::TooEarly);
    g.at(g.now.get() + 1);
    assert!(g.board(2).iter().all(|pays| *pays == 0));
    g.tap("bob", 2, row, 100, 0)
        .fails(TaplineError::ColumnClosed);
    g.run("anyone", move || app().close(column))
        .assert_success();
    g.at(g.now.get() + COLUMN * SECOND);
    g.run("anyone", move || app().open(next))
        .fails(TaplineError::ColumnClosed);
}

#[test]
fn it_does_not_start_without_a_row_or_a_least_stake() {
    let chain = TestEnvironment::no_cost();
    tapline::register_mock_contract(&chain).deploy_contract_to(&who("tapline"));
    for (row, more, lead, least) in [
        (0, 0, 1, 10),
        (ROW, 0, 1, 0),
        (ROW, 1001, 1, 10),
        (ROW, 0, 0, 10),
        (ROW, 0, 40, 10),
    ] {
        let start = move || {
            let (token, feed) = (Address::new(who("token")), Address::new(who("feed")));
            app().initialize(&who("owner"), &token, &feed, row, more, lead, least)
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
    let mut wins: Vec<i128> = vec![];
    let stopped = loop {
        assert!(ahead < 60, "nothing stopped it");
        // The newest is over only now, and may yet be settled in time.
        let (late, free) = (wins.iter().rev().skip(1).sum::<i128>(), g.free());
        let opened = open(ahead);
        assert_eq!(opened.is_success(), late <= free / 10);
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
        let won = |name| {
            g.tap_of(name, ahead, ROW_NOW + 2)
                .map(|tap| tap.payout - tap.stake)
        };
        wins.push(PLAYERS.into_iter().filter_map(won).sum());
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

/// Whatever is tapped on the column that takes over, not one unit less is late.
#[test]
fn a_late_tap_counts_as_late_after_its_place_is_taken_over() {
    let g = Game::new();
    g.open(2);
    let limit = g.room(2).unwrap() / 8;
    let pays = g.board(2)[8] as i128;
    g.tap("alice", 2, ROW_NOW + 2, limit * 100 / (pays - 100), 0)
        .assert_success();
    g.next_block();
    let tap = g.tap_of("alice", 2, ROW_NOW + 2).unwrap();
    let won = tap.payout - tap.stake;
    for second in 7..64 * COLUMN {
        g.price(second as i64 * 1000 + 100, PRICE + second % 2 * ROW);
    }
    g.open(2 + 64);
    // This one is not late, and changes nothing.
    g.tap("bob", 2 + 64, ROW_NOW + 2, 100, 0).assert_success();
    g.next_block();
    let more = g.free() - (won * 10 - 1);
    g.run("owner", move || app().withdraw(more))
        .assert_success();
    g.next_block();
    let column = g.column + 65;
    g.run("anyone", move || app().open(column))
        .fails(TaplineError::LosingFast);
    g.run("owner", || token().adjust_allowance(&who("tapline"), 1))
        .assert_success();
    g.next_block();
    g.run("owner", || app().fund(1)).assert_success();
    g.next_block();
    g.open(65);
}

/// The pool pays big wins column after column until no new one opens.
#[test]
fn a_pool_that_loses_fast_stops_opening_columns_for_a_while() {
    loses_fast_after(0);
}

/// What it won just before makes up for as much.
#[test]
fn a_pool_that_won_can_lose_as_much_more() {
    loses_fast_after(5);
}

fn loses_fast_after(won: u64) {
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
        for second in ahead * COLUMN - 9..=ahead * COLUMN + COLUMN {
            let hit = ahead >= 2 + won * 3 && second == ahead * COLUMN + 1;
            // In between it moves a little, as squares near a price that stands still are not for sale.
            let up = if hit { 2 } else { second % 2 };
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
    assert!(ahead > 2 + won * 3 && lost < FUND / 5, "{lost}");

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
fn a_pool_opens_columns_down_to_its_least() {
    for (left, opens) in [(160, true), (159, false)] {
        let g = Game::new();
        g.run("owner", move || app().withdraw(FUND - left))
            .assert_success();
        g.next_block();
        let column = g.column + 2;
        let opened = g.run("anyone", move || app().open(column));
        if opens {
            opened.assert_success();
        } else {
            opened.fails(TaplineError::PoolTooSmall);
        }
    }
}

#[test]
fn the_owner_can_put_in_only_what_is_more_than_nothing() {
    let g = Game::new();
    for amount in [0, -1] {
        g.run("owner", move || app().fund(amount))
            .fails(TaplineError::BadAmount);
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
    for amount in [0, -1] {
        g.run("owner", move || app().withdraw(amount))
            .fails(TaplineError::BadAmount);
    }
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

        let taps: Vec<(&str, Tap)> = open
            .iter()
            .filter_map(|(name, ahead, row)| Some((*name, g.tap_of(name, *ahead, *row)?)))
            .collect();
        let owed: i128 = taps.iter().map(|(_, tap)| tap.payout).sum();
        let rooms: i128 = (step / 20..step / 20 + 7).filter_map(|c| g.room(c)).sum();
        assert_eq!(g.balance("tapline"), g.free() + rooms + owed, "step {step}");
        assert_eq!(g.totals().owed, owed, "step {step}");
        for name in PLAYERS {
            let theirs = taps.iter().filter(|(who, _)| *who == name);
            let stakes: i128 = theirs.map(|(_, tap)| tap.stake).sum();
            let said = g.said.of(who("token"), who("tapline"), who(name));
            assert_eq!(said, stakes, "step {step}");
        }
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

const UNIT: u64 = 100_000_000;

/// A price in the middle of a five-dollar row that moves so much on average, and went nowhere.
fn market(level: u64) -> Market {
    let price = 60_002 * UNIT + UNIT / 2;
    Market {
        price,
        fast: level,
        slow: level,
        low: price,
        high: price,
        then: [Some(price); 6],
    }
}

/// The backtest never priced a square further away, even when the price races.
#[test]
fn squares_beyond_the_tested_rows_are_not_sold() {
    let row = 5 * UNIT;
    for (away, sold) in [(-13, false), (-12, true), (12, true), (13, false)] {
        let low = (12_000 + away) as u64 * row;
        assert_eq!(
            multiplier(&market(40 * UNIT), 605, 18_900, low, row, 0).is_some(),
            sold,
            "{away}"
        );
    }
    let fast = Market {
        slow: UNIT,
        ..market(40 * UNIT + 1)
    };
    assert_eq!(multiplier(&fast, 605, 18_900, 12_000 * row, row, 0), None);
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
}

/// Unix days 4 and 2 are a Monday and a Saturday.
#[test]
fn nothing_is_sold_as_us_shares_start_and_stop_trading() {
    let row = 5 * UNIT;
    let pays = |day: u64, minute: u64, second: u64| {
        let starts = day * 86_400 + minute * 60 + second;
        multiplier(&market(7 * UNIT), starts, 7000, 12_002 * row, row, 0)
    };
    for minute in [811, 812, 871, 872, 1199, 1259] {
        assert_eq!(pays(4, minute, 0), None, "{minute}");
        assert_eq!(pays(4, minute, 55), None, "{minute}");
        assert!(pays(2, minute, 55).is_some(), "{minute}");
    }
    assert!(pays(4, 813, 5).is_some() && pays(4, 1198, 55).is_some());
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
fn a_price_that_was_missing_minutes_ago_changes_little() {
    let whole = climbed(1..=370);
    // Around each second that is looked back at: 250 and 70.
    let gaps = |second: &i64| !(249..=251).contains(second) && !(69..=71).contains(second);
    let gapped = climbed((1..=370).filter(gaps));
    for (gapped, whole) in gapped.iter().zip(&whole) {
        assert!(gapped.abs_diff(*whole) <= whole / 20, "{gapped} {whole}");
    }
}

/// A player who sees prices elsewhere knows which way it went in a second that the feed missed.
#[test]
fn nothing_is_sold_right_after_a_gap() {
    let row = 5 * UNIT;
    let rested = market(5 * UNIT);
    let pays = |market: &Market| multiplier(market, 605, 18_900, 12_004 * row, row, 0);
    assert!(pays(&rested).is_some());
    for look in 0..2 {
        let mut then = rested.then;
        then[look] = None;
        assert_eq!(pays(&Market { then, ..rested }), None, "{look}");
    }
}

/// It may have gone far in a time that nobody knows, so a square further off pays less than after a rest.
#[test]
fn a_far_square_pays_less_when_minutes_are_unknown() {
    let row = 5 * UNIT;
    let pays = |market: &Market| multiplier(market, 605, 18_900, 12_004 * row, row, 0).unwrap();
    let rested = market(5 * UNIT);
    for look in 2..6 {
        let mut then = rested.then;
        then[look] = None;
        assert!(pays(&Market { then, ..rested }) < pays(&rested), "{look}");
    }
}

/// The page gives the same for each. The first are written with the tables, by `backtest/backtest.py`, and the others then
/// by `backtest/unknown.ts`, from the page's own odds; a dash is a price that is not known.
#[test]
fn odds_match_the_backtest() {
    let squares = concat!(include_str!("squares.txt"), include_str!("unknown.txt"));
    for line in squares.lines() {
        let n: Vec<Option<u64>> = line.split(' ').map(|n| n.parse().ok()).collect();
        let known = |i: usize| n[i].unwrap();
        let [price, fast, slow, low, high] = std::array::from_fn(known);
        let [starts, wait, row, pays] = std::array::from_fn(|i| known(11 + i));
        let then = std::array::from_fn(|i| n[5 + i]);
        let market = Market {
            price,
            fast,
            slow,
            low,
            high,
            then,
        };
        let got = multiplier(&market, starts, wait, row * 5 * UNIT, 5 * UNIT, 0);
        assert_eq!(got, Some(pays as u32), "{line}");
    }
    assert!(squares.lines().count() >= 240);
}

/// Squares of both markets, in rows of the height they are sold in, each with a margin of its own. Written by
/// `backtest/replay.ts`.
#[test]
fn odds_match_the_page_in_other_rows() {
    let squares = concat!(include_str!("btc.txt"), include_str!("xlm.txt"));
    for line in squares.lines() {
        let n: Vec<u64> = line.split(' ').map(|n| n.parse().unwrap()).collect();
        let [price, fast, slow, low, high] = std::array::from_fn(|i| n[i]);
        let then = std::array::from_fn(|i| Some(n[5 + i]));
        let [starts, wait, row, height, more, pays] = std::array::from_fn(|i| n[11 + i]);
        let market = Market {
            price,
            fast,
            slow,
            low,
            high,
            then,
        };
        let ask = |more| multiplier(&market, starts, wait, row * height, height, more);
        assert_eq!(ask(more), Some(pays as u32), "{line}");
        assert!(ask(0) >= ask(more) || ask(0).is_none(), "{line}");
    }
    assert!(squares.lines().count() >= 240);
}

/// A row that is a dollar away in a calm hour, or a wild price: nothing overflows, and no payout is out of bounds.
#[test]
fn odds_hold_at_the_edges() {
    let row = 5 * UNIT;
    for level in [0, 1, UNIT / 100, UNIT, 40 * UNIT] {
        for then in [
            [None; 6],
            [Some(0); 6],
            [Some(12_000 * row); 6],
            [Some(1_000_000 * UNIT); 6],
        ] {
            for wait in [0, 1, 1000, 40_000] {
                for reach in [0, UNIT, 60_000 * UNIT] {
                    let calm = market(level);
                    let market = Market {
                        low: calm.price - reach,
                        high: calm.price + reach,
                        then,
                        ..calm
                    };
                    for away in 0..25 {
                        let pays = multiplier(&market, 605, wait, (11_988 + away) * row, row, 0);
                        assert!(pays.is_none_or(|pays| (105..=2500).contains(&pays)));
                    }
                }
            }
        }
    }
}

#[test]
fn whatever_two_calls_share_a_block_the_pool_holds_what_it_owes() {
    every_two_in_one_block::<Game>(
        &[
            ("a tap", |g| g.tap("bob", 5, ROW_NOW, 100, 0)),
            ("a tap that won is paid", |g| {
                g.settle("alice", 2, ROW_NOW + 2)
            }),
            ("a tap that lost is closed", |g| {
                g.settle("bob", 2, ROW_NOW - 3)
            }),
            ("a column closes", |g| g.close(2)),
            ("the owner withdraws", |g| {
                g.run("owner", || app().withdraw(FUND / 2))
            }),
        ],
        || {
            let g = Game::kept();
            g.open(2);
            g.open(5);
            g.tap("alice", 2, ROW_NOW + 2, 100, 0).assert_success();
            g.tap("bob", 2, ROW_NOW - 3, 100, 0).assert_success();
            // Never settled: what she may win is there to be lost, should alice be paid twice.
            g.tap("carol", 2, ROW_NOW + 2, 100, 0).assert_success();
            g.next_block();
            for second in 1..=15 {
                g.price(
                    second * 1000 + 100,
                    PRICE + if second >= 10 { 2 * ROW } else { 0 },
                );
            }
            g
        },
        |g| g.next_block(),
        |g| {
            let (totals, rooms) = (
                g.totals(),
                [2, 5]
                    .iter()
                    .filter_map(|column| g.room(*column))
                    .sum::<i128>(),
            );
            assert_eq!(totals.held, g.free() + rooms + totals.owed);
            let (won, lost) = (ROW_NOW + 2, ROW_NOW - 3);
            let taps = [
                ("alice", 2, won),
                ("carol", 2, won),
                ("bob", 2, lost),
                ("bob", 5, ROW_NOW),
            ];
            let open = taps
                .iter()
                .filter_map(|(name, column, row)| g.tap_of(name, *column, *row));
            assert_eq!(totals.owed, open.map(|tap| tap.payout).sum::<i128>());
        },
    );
}
