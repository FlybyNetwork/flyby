use flyby_engine::*;
use flyby_token::ERC20Client;
use tapline::odds::{Market, height, landing, multiplier};
use tapline::*;
use thruput_sdk::stats::gas_remaining;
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
const MS: u64 = 1_000_000;
const PRICE: u64 = 60_000;
const ROW: u64 = 10;
const ROW_NOW: u64 = PRICE / ROW;
/// The most that the price can move on average with rows as low as these, as they are about twice that high.
const WOBBLE: u64 = 7;
/// Of the price, in millionths.
const WILDEST: u64 = 1_000_000;
/// So many hundredths less while the markets are apart.
const APART: u64 = 10;
const FUND: i128 = 1_000_000;
const PLAYERS: [&str; 3] = ["alice", "bob", "carol"];

/// What `game` gives for each. One takes seconds, so four are played at a time.
fn side_by_side<T: Copy + Sync, R: Send>(all: &[T], game: impl Fn(T) -> R + Sync) -> Vec<R> {
    let play = &|some: &[T]| some.iter().map(|one| game(*one)).collect::<Vec<R>>();
    std::thread::scope(|scope| {
        let hands: Vec<_> = all
            .chunks(all.len().div_ceil(4))
            .map(|some| scope.spawn(move || play(some)))
            .collect();
        let done = hands.into_iter().flat_map(|hand| hand.join().unwrap());
        done.collect()
    })
}

/// The stakes that wait on a box, and what is set aside for them.
fn waiting(tap: &Tap) -> [i128; 2] {
    let sum = |of: fn(&Wait) -> i128| tap.waits.iter().map(of).sum();
    [sum(|wait| wait.stake), sum(|wait| wait.payout)]
}

/// What the pool would lose to a tap, decided or not.
fn could_win(tap: &Tap) -> i128 {
    let [stakes, payouts] = waiting(tap);
    tap.payout + payouts - tap.stake - stakes
}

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
    /// Taps that nobody decided yet, and when they came.
    waiting: std::cell::RefCell<Vec<(u64, Place)>>,
    players: std::cell::Cell<usize>,
}

impl Game {
    /// A funded pool and a price that wobbles a little each second.
    fn new() -> Self {
        Self::asking(0, 1)
    }

    /// One that asks `more` on top of the odds, in thousandths, and ends its sales `lead` seconds ahead.
    fn asking(more: u64, lead: u64) -> Self {
        Self::paying(more, lead, FUND)
    }

    fn paying(more: u64, lead: u64, most_payout: i128) -> Self {
        Self::limited(more, lead, most_payout, [WILDEST, 0, WILDEST])
    }

    fn limited(more: u64, lead: u64, most_payout: i128, [wild, cut, wildest]: [u64; 3]) -> Self {
        let share = Share {
            wild,
            cut,
            apart: APART,
            ..asks(more)
        };
        Self::with(share, wildest, lead, most_payout)
    }

    fn with(share: Share, wildest: u64, lead: u64, most_payout: i128) -> Self {
        let env = TestEnvironment::no_cost();
        if std::env::var("BUILT").is_ok() {
            // What is shipped, with the gas and the memory that it takes.
            for (file, at) in [
                ("flyby_token", "token"),
                ("flyby_feed", "feed"),
                ("flyby_port", "port"),
                ("tapline", "tapline"),
            ] {
                let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../contracts/engine");
                let contract = load_rv32_contract(format!("{folder}/{file}.rv32a"));
                env.setup_create_contract(&contract);
                env.setup_create_deployment(&who(at), &contract);
            }
        } else {
            flyby_token::register_mock_contract(&env).deploy_contract_to(&who("token"));
            flyby_feed::register_mock_contract(&env).deploy_contract_to(&who("feed"));
            flyby_port::register_mock_contract(&env).deploy_contract_to(&who("port"));
            tapline::register_mock_contract(&env).deploy_contract_to(&who("tapline"));
        }
        let now = env
            .transact(|tx| tx.call(&who("owner")).run(get_block_timepoint))
            .assert_return_as::<TimePoint>();
        let g = Game {
            env,
            // Ten past noon and five seconds of the next day like it: neither a minute in which prices often jump, nor a
            // whole one. The odds go by the hour of the week, which must not turn between two games.
            column: (*now / SECOND / WEEK + 1) * WEEK / COLUMN + (12 * 3600 + 605) / COLUMN,
            now: 0.into(),
            said: Holds::default(),
            waiting: Default::default(),
            players: 0.into(),
        };
        g.run("owner", move || {
            feed().initialize(&who("owner"));
            token().initialize(&who("owner"));
            app().initialize(
                &who("owner"),
                &Address::new(who("token")),
                &Address::new(who("feed")),
                ROW,
                share,
                wildest,
                lead,
                10,
                most_payout,
            );
        })
        .assert_success();
        g.wait(g.column * COLUMN * SECOND - 80 * SECOND);
        for name in ["owner"].into_iter().chain(PLAYERS) {
            g.run("owner", move || token().mint(&who(name), FUND))
                .assert_success();
            g.run(name, || token().adjust_allowance(&who("tapline"), FUND))
                .assert_success();
        }
        g.wait(g.column * COLUMN * SECOND - 79 * SECOND);
        g.run("owner", || app().fund(FUND)).assert_success();
        for second in 0..70 {
            g.price(-70_000 + second * 1000, PRICE + second as u64 % 2 * WOBBLE);
        }
        g.price(0, PRICE);
        g
    }

    /// So many new players with money.
    fn crowd(&self, many: usize) -> Vec<&'static str> {
        let had = self.players.get();
        self.players.set(had + many);
        let names = (had..had + many).map(|n| &*format!("player {n}").leak());
        let names: Vec<&'static str> = names.collect();
        for name in names.iter().copied() {
            self.run("owner", move || token().mint(&who(name), FUND))
                .assert_success();
            self.run(name, || token().adjust_allowance(&who("tapline"), FUND))
                .assert_success();
        }
        self.next_block();
        names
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
        self.run("owner", move || feed().push(price, u64::MAX, u64::MAX))
            .assert_success();
        self.next_block();
    }

    /// Has the taps that came decided on the way, as the keeper does. That takes the time it takes.
    fn at(&self, time: u64) {
        let taps = self.waiting.take();
        let due = taps.iter().map(|(came, _)| came + WAIT).max();
        let due = due.map_or(0, |due| due.max(self.now.get()));
        if due > 0 {
            // They wait for a price, which is the same as before here.
            self.wait(due);
            let quote = self.run("anyone", || feed().quote());
            if let Some(quote) = quote.assert_return_as::<Option<Quote>>() {
                self.push(quote.price);
                self.wait(due);
            }
            let places: Vec<_> = taps.into_iter().map(|(_, place)| place).collect();
            self.land(places).assert_success();
        }
        self.wait(time.max(due));
    }

    /// Goes there with nobody deciding.
    fn wait(&self, time: u64) {
        self.now.set(time);
        self.env.advance_block_at(TimePoint::new(time));
    }

    fn next_block(&self) {
        self.at(self.now.get());
    }

    /// A price in this block.
    fn push(&self, price: u64) {
        self.run("owner", move || feed().push(price, u64::MAX, u64::MAX))
            .assert_success();
    }

    /// With nobody deciding what is due.
    fn next_block_alone(&self) {
        self.wait(self.now.get());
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
        let done = self.run(name, move || app().tap(column, row, stake, least));
        if !done.filter_events::<TapEvent>(&who("tapline")).is_empty() {
            let player = who(name);
            let place = Place {
                column,
                row,
                player,
            };
            self.waiting.borrow_mut().push((self.now.get(), place));
        }
        done
    }

    fn land(&self, taps: Vec<Place>) -> TransactResult {
        self.run("anyone", move || app().land(taps))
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

    /// What is left of a column for boxes above the price.
    fn room(&self, ahead: u64) -> Option<i128> {
        self.rooms(ahead).map(|[_, above]| above)
    }

    fn rooms(&self, ahead: u64) -> Option<[i128; 2]> {
        let column = self.column + ahead;
        let rooms = [false, true].map(|is_above| {
            self.run("anyone", move || app().room(column, is_above))
                .assert_return_as::<Option<i128>>()
        });
        Some([rooms[0]?, rooms[1]?])
    }

    fn line(&self, column: u64, middle: u64, rows: u32) -> Line {
        let board = self.run("anyone", move || app().board(column, 1, middle, rows));
        let [line] = board.assert_return_as::<Vec<Line>>().try_into().unwrap();
        line
    }

    /// What the rows from six below the price to six above it pay.
    fn board(&self, ahead: u64) -> Vec<u32> {
        let column = self.column + ahead;
        // The middle is a row below the price, as an odd number of rows has one more below.
        let line = self.line(column, PRICE - ROW, 13);
        assert!(line.height == 0 || (line.height, line.row) == (ROW, ROW_NOW - 6));
        line.pays
    }
}

#[test]
fn a_touch_pays_at_once_and_a_miss_pays_nothing() {
    let g = Game::new();
    g.open(2);
    let above = ROW_NOW + 2;
    let below = ROW_NOW - 3;
    g.tap("alice", 2, above, 101, 0).assert_success();
    g.tap("bob", 2, below, 100, 0).assert_success();
    g.next_block();
    let pays = g.board(2)[8] as i128;
    assert!(pays > 100 && pays * 101 % 100 != 0);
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
    g.tap("alice", 2, ROW_NOW + 2, 100, 0).assert_success();
    // Prices stop before the column and come back after it.
    g.price(16_000, PRICE);
    g.settle("alice", 2, ROW_NOW + 2).assert_success();
    g.close(2).assert_success();
    g.next_block();
    assert_eq!(g.balance("alice"), FUND);
    assert_eq!(g.free(), FUND);
}

#[test]
fn stakes_come_back_as_their_column_ends_while_no_price_comes_at_all() {
    let g = Game::new();
    for ahead in [2, 3] {
        g.open(ahead);
        g.tap("alice", ahead, ROW_NOW + 2, 100, 0).assert_success();
    }
    for ahead in [2, 3] {
        g.at((g.column + ahead + 1) * COLUMN * SECOND);
        g.settle("alice", ahead, ROW_NOW + 2).assert_success();
        g.close(ahead).assert_success();
        g.next_block();
    }
    assert_eq!(g.balance("alice"), FUND);
    assert_eq!(g.free(), FUND);
}

/// Alice's square lies between two prices with a gap in between, Bob's is touched.
fn over_a_gap(prices: &[(i64, u64)]) -> [i128; 3] {
    let g = Game::new();
    g.open(2);
    for (name, row) in [("alice", 1), ("bob", 2)] {
        g.tap(name, 2, ROW_NOW + row, 100, 0).assert_success();
    }
    g.next_block();
    let payout = g.tap_of("bob", 2, ROW_NOW + 2).unwrap().payout;
    for (ms, rows) in prices {
        g.price(*ms, PRICE + rows * ROW);
    }
    g.price(16_000, PRICE);
    g.settle("alice", 2, ROW_NOW + 1).assert_success();
    g.settle("bob", 2, ROW_NOW + 2).assert_success();
    g.close(2).assert_success();
    g.next_block();
    assert_eq!(g.balance("tapline"), g.free());
    [g.balance("alice") - FUND, g.balance("bob") - FUND, payout]
}

#[test]
fn a_second_without_a_price_counts_as_no_touch_for_everyone() {
    let [alice, bob, payout] = over_a_gap(&[(10_000, 0), (11_000, 0), (14_000, 2)]);
    assert_eq!((alice, bob), (-100, payout - 100));
}

#[test]
fn a_column_with_most_prices_missing_pays_what_was_touched_and_returns_the_rest() {
    for prices in [&[(10_000, 0), (14_000, 2)][..], &[(12_000, 2)]] {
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
    let row = ROW_NOW + 2;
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
    g.tap("alice", 2, ROW_NOW + 2, 100, 0).assert_success();
    g.price(16_000, PRICE);
    g.settle("alice", 2, ROW_NOW + 2).assert_success();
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
    g.tap("bob", 6, ROW_NOW + 2, 100, 0);
    g.next_block();
    assert!(g.is_told());
    assert!(told(&g.report()).is_empty());
}

#[test]
fn a_stake_that_goes_back_after_a_report_is_told() {
    let g = Game::kept();
    g.open(2);
    let start = g.now.get();
    g.tap("alice", 2, ROW_NOW + 2, 100, 0).assert_success();
    g.next_block_alone();
    // Nobody decides it before.
    g.waiting.take();
    assert_eq!(told(&g.report()), [[0, 0, 0, FUND + 100]]);
    g.wait(start + PATIENCE);
    assert!(g.is_told());
    let back = events(&g.land(vec![place(&g, "alice", 2, ROW_NOW + 2)])).1;
    assert_eq!(back, [(100, false)]);
    g.next_block_alone();
    assert!(!g.is_told());
    assert_eq!(told(&g.report()), [[0, 0, 0, FUND]]);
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
    g.tap("alice", 2, ROW_NOW + 2, 100, 0).assert_success();
    g.price(16_000, PRICE);
    g.settle("alice", 2, ROW_NOW + 2).assert_success();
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

/// The rules of the contract on Stellar, by what it was told before: a tap that waits, counts at other odds or gives its stake
/// back, and a column whose place a later one takes over, must break none, whichever comes first.
#[test]
fn whatever_becomes_of_taps_stellar_can_take_each_report() {
    for order in [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 2],
        [1, 2, 0],
        [2, 0, 1],
        [2, 1, 0],
    ] {
        let g = Game::kept();
        g.open(2);
        let row = ROW_NOW + 2;
        let last = std::cell::RefCell::new([0; 5]);
        let tell = |of: &str| {
            // Whatever the owner moves is told, so this is too.
            g.run("owner", || app().withdraw(1)).assert_success();
            g.next_block_alone();
            let sent = g.run("anyone", || app().report());
            g.next_block_alone();
            let sent = sent.filter_events::<CommitEvent>(&who("port"));
            let state = sent[0].payload().state.as_slice();
            let now: [i128; 5] = std::array::from_fn(|i| {
                i128::from_be_bytes(state[i * 16..][..16].try_into().unwrap())
            });
            let [taps, staked, paid, held, owed] = now;
            let open = ["alice", "carol"].map(|name| {
                g.tap_of(name, 2, row)
                    .map_or(0, |tap| tap.payout + waiting(&tap)[1])
            });
            let rooms = [2, 66].iter().filter_map(|ahead| g.rooms(*ahead));
            let rooms: i128 = rooms.flatten().sum();
            assert_eq!(owed, open.iter().sum::<i128>(), "{order:?} {of}");
            assert_eq!(held, g.free() + rooms + owed, "{order:?} {of}");
            let before = last.replace(now);
            assert!(
                owed >= 0
                    && [taps, staked, paid]
                        .iter()
                        .zip(before)
                        .all(|(n, had)| *n >= had)
            );
            now
        };
        tell("nothing");
        let start = g.now.get();
        g.tap("alice", 2, row, 100, 0).assert_success();
        g.waiting.take();
        g.next_block_alone();
        let asked = tell("a tap")[4];
        g.wait(start + WAIT);
        g.push(PRICE + ROW / 2);
        g.wait(start + 2 * WAIT);
        let start = g.now.get();
        g.tap("carol", 2, row, 100, 0).assert_success();
        g.waiting.take();
        g.next_block_alone();
        assert!(tell("two taps")[4] > asked);
        g.wait(start + PATIENCE);
        g.push(PRICE);
        g.wait(start + PATIENCE + MS);
        for what in order {
            let had = last.borrow()[4];
            match what {
                0 => {
                    let (landed, _) = events(&g.land(vec![place(&g, "alice", 2, row)]));
                    g.next_block_alone();
                    assert_eq!(tell("it counts")[4], had - asked + landed[0]);
                    assert_ne!(landed[0], asked);
                }
                1 => {
                    let (_, ended) = events(&g.land(vec![place(&g, "carol", 2, row)]));
                    assert_eq!(ended, [(100, false)]);
                    g.next_block_alone();
                    assert!(tell("a stake goes back")[4] < had);
                }
                _ => {
                    for second in 7..64 * COLUMN {
                        g.price(second as i64 * 1000 + 100, PRICE + second % 2 * WOBBLE);
                    }
                    g.open(66);
                    assert_eq!(tell("its place is taken over")[4], had);
                }
            }
        }
        g.settle("alice", 2, row).assert_success();
        g.next_block_alone();
        assert_eq!(tell("it is over"), [1, 100, 0, g.balance("tapline"), 0]);
        g.close(2).assert_success();
        g.next_block_alone();
        tell("its column is closed");
    }
}

#[test]
fn a_report_and_settlements_fit_in_one_block() {
    let g = Game::kept();
    g.open(2);
    let row = ROW_NOW + 2;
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
    let row = ROW_NOW + 2;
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
    g.tap("alice", 2, ROW_NOW + 2, 100, 0).assert_success();
    g.price(16_000, PRICE);
    g.settle("alice", 2, ROW_NOW + 2).assert_success();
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

/// The feed keeps a week, and forgets a column second by second.
#[test]
fn a_late_win_is_paid_until_its_prices_begin_to_go() {
    let g = Game::new();
    g.open(2);
    let hit = ROW_NOW + 2;
    for name in ["alice", "bob"] {
        g.tap(name, 2, hit, 100, 0).assert_success();
    }
    g.next_block();
    let payout = g.tap_of("alice", 2, hit).unwrap().payout;
    g.hold(2, PRICE + 2 * ROW);

    let kept = (KEPT + 2 * COLUMN) as i64 * 1000;
    g.price(kept - 1, PRICE);
    g.settle("alice", 2, hit).assert_success();
    g.price(kept, PRICE);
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

    g.open(4);
    // A long silence means warming up again.
    g.price(15_000, PRICE);
    g.tap("alice", 4, row, 100, 0).fails(TaplineError::Paused);
}

#[test]
fn nothing_is_sold_while_the_price_is_too_wild_and_what_is_open_plays_on() {
    let row = ROW_NOW + 2;
    let slow = |g: &Game| {
        let quote = g.run("anyone", || feed().quote());
        quote.assert_return_as::<Option<Quote>>().unwrap().slow
    };
    let most = 200;
    let g = Game::limited(0, 1, FUND, [most, 0, most]);
    let is_wild = |g: &Game| slow(g) * 1_000_000 > PRICE * most;
    assert!(!is_wild(&g));
    g.open(8);
    g.tap("alice", 8, row, 100, 0).assert_success();
    g.next_block();
    let before = g.tap_of("alice", 8, row).unwrap();
    assert!(before.payout > 100);
    g.tap("bob", 8, row, 100, 0).assert_success();

    // To and fro by three rows each five seconds, which the slow average takes in bit by bit.
    for second in 1..40 {
        g.price(second * 1000, PRICE + second as u64 / 5 % 2 * 3 * ROW);
    }
    assert!(is_wild(&g));
    assert!(g.board(8).iter().all(|pays| *pays == 0));
    g.tap("bob", 8, row, 100, 0).fails(TaplineError::Paused);
    // What counted plays on, and wins.
    assert_eq!(g.tap_of("alice", 8, row), Some(before.clone()));
    g.hold(8, PRICE + 2 * ROW);
    g.settle("alice", 8, row).assert_success();
    g.next_block();
    assert_eq!(g.balance("alice"), FUND - 100 + before.payout);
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
        g.price(12_000 + second * 1000, PRICE + second as u64 % 2 * WOBBLE);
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
            _ => (back < second + 70).then_some(PRICE + WOBBLE / 2),
        };
        let market = Market {
            price,
            fast,
            slow,
            low: if calm == 0 { price - 5 * step } else { price },
            high: price,
            then: [1, 10, 120, 300, 600, 3600].map(middle),
            apart: false,
        };
        let ahead = second / COLUMN + 3;
        g.open(ahead);
        let column = g.column + ahead;
        let Line {
            height,
            row,
            pays: board,
        } = g.line(column, price, 4);
        let wait = (column * COLUMN * SECOND - g.now.get()) / 1_000_000;
        let pays = |market: &Market| {
            [0, 1, 2, 3].map(|up| {
                let low = (row + up) * height;
                multiplier(market, column * COLUMN, wait, low, height, FITTED).unwrap_or(0)
            })
        };
        let expected = pays(&market);
        assert_eq!(board, expected);
        assert_eq!(row, price / height - 1);
        assert!(expected[2] > 0);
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
    let line = g.line(column, price + ROW, 2);
    let (row, height) = (line.row + 1, line.height);
    let pays = |then| {
        let market = Market {
            price,
            fast,
            slow,
            low,
            high,
            then: [middle(1), middle(10), then, None, None, None],
            apart: false,
        };
        let wait = (column * COLUMN * SECOND - g.now.get()) / 1_000_000;
        multiplier(&market, column * COLUMN, wait, row * height, height, FITTED).unwrap_or(0)
    };
    assert_eq!(line.pays[1], pays(Some(then)));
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
        g.tap("alice", 2, ROW_NOW + 2, 100, 0).assert_success();
        g.next_block();
        let pays = g.board(2);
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
    // Bob's could have been one that still waits.
    g.run("anyone", move || app().close(column))
        .fails(TaplineError::TooEarly);
    g.at(g.now.get() + PATIENCE);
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
    for (
        row,
        more,
        thin,
        lean,
        near,
        likely,
        jumpy,
        pays,
        wild,
        cut,
        wildest,
        apart,
        lead,
        least,
        most_payout,
    ) in [
        (0, 0, 0, 100, 0, 0, 0, 10_000, 1, 0, 1, 0, 1, 10, 100),
        (ROW, 0, 0, 100, 0, 0, 0, 10_000, 1, 0, 1, 0, 1, 0, 100),
        (ROW, 1001, 0, 100, 0, 0, 0, 10_000, 1, 0, 1, 0, 1, 10, 100),
        (ROW, 0, 1001, 100, 0, 0, 0, 10_000, 1, 0, 1, 0, 1, 10, 100),
        (ROW, 0, 0, 101, 0, 0, 0, 10_000, 1, 0, 1, 0, 1, 10, 100),
        (ROW, 0, 0, 100, 501, 0, 0, 10_000, 1, 0, 1, 0, 1, 10, 100),
        (ROW, 0, 0, 100, 0, 26, 0, 10_000, 1, 0, 1, 0, 1, 10, 100),
        (ROW, 0, 0, 100, 0, 0, 1001, 10_000, 1, 0, 1, 0, 1, 10, 100),
        (ROW, 0, 0, 100, 0, 0, 0, 10_000, 1, 0, 0, 0, 1, 10, 100),
        (ROW, 0, 0, 100, 0, 0, 0, 104, 1, 0, 1, 0, 1, 10, 100),
        (ROW, 0, 0, 100, 0, 0, 0, 10_001, 1, 0, 1, 0, 1, 10, 100),
        (ROW, 0, 0, 100, 0, 0, 0, 10_000, 0, 0, 1, 0, 1, 10, 100),
        (ROW, 0, 0, 100, 0, 0, 0, 10_000, 1, 100, 2, 0, 1, 10, 100),
        (ROW, 0, 0, 100, 0, 0, 0, 10_000, 1, 0, 1, 0, 0, 10, 100),
        (ROW, 0, 0, 100, 0, 0, 0, 10_000, 1, 0, 1, 0, 40, 10, 100),
        (ROW, 0, 0, 100, 0, 0, 0, 10_000, 1, 0, 1, 0, 1, 10, 10),
        // A cut that never comes, one that nothing says the size of, and a stop before the cut.
        (ROW, 0, 0, 100, 0, 0, 0, 10_000, 1, 5, 1, 0, 1, 10, 100),
        (ROW, 0, 0, 100, 0, 0, 0, 10_000, 1, 0, 2, 0, 1, 10, 100),
        (ROW, 0, 0, 100, 0, 0, 0, 10_000, 2, 5, 1, 0, 1, 10, 100),
        (ROW, 0, 0, 100, 0, 0, 0, 10_000, 1, 5, 2, 95, 1, 10, 100),
        (
            ROW,
            0,
            0,
            100,
            0,
            0,
            0,
            10_000,
            1,
            0,
            1,
            u64::MAX,
            1,
            10,
            100,
        ),
    ] {
        let start = move || {
            let (token, feed) = (Address::new(who("token")), Address::new(who("feed")));
            app().initialize(
                &who("owner"),
                &token,
                &feed,
                row,
                Share {
                    more,
                    thin,
                    lean,
                    near,
                    likely,
                    jumpy,
                    most: pays,
                    wild,
                    cut,
                    apart,
                },
                wildest,
                lead,
                least,
                most_payout,
            )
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
    g.tap("alice", 2, row + 500, 100, 0)
        .fails(TaplineError::NotOnSale);
    g.tap("alice", 2, row, 50_000, 0)
        .fails(TaplineError::BetTooLarge);
    g.tap("alice", 2, row, i128::MAX, 0)
        .fails(TaplineError::StakeTooLarge);
    g.tap("alice", 2, row, 100, pays * KEPT_ODDS / 100 + 1)
        .fails(TaplineError::OddsMoved);
    g.tap("alice", 2, row, 100, pays * KEPT_ODDS / 100)
        .assert_success();
    g.next_block();

    // The last second before a column starts is too late.
    for ms in 1..=9 {
        g.price(ms * 1000 + 100, PRICE);
    }
    g.tap("bob", 2, row, 100, 0)
        .fails(TaplineError::ColumnClosed);
}

#[test]
fn a_column_cannot_lose_more_than_its_room_to_one_side() {
    let g = Game::new();
    g.open(2);
    let room = FUND / 40;
    assert_eq!(g.rooms(2), Some([room; 2]));
    let board = g.board(2);
    // All in one block, so each sees the whole room as it comes. Those that don't fit together are dropped as the block ends.
    let row = ROW_NOW + 2;
    let stake = (room / 4) * 45 / (board[8] as i128 - 100);
    let crowd = g.crowd(12);
    let taken = |names: &[&str], stake| {
        let taps = names.iter().map(|name| g.tap(name, 2, row, stake, 0));
        taps.filter(|done| done.is_success()).count()
    };
    assert_eq!(taken(&crowd, stake), 8);
    g.next_block();
    let landed = crowd.iter().filter_map(|name| g.tap_of(name, 2, row));
    let owed: i128 = landed.map(|tap| tap.payout - tap.stake).sum();
    assert!(owed > room / 2 && owed < room);
    // Nor do more of them take more as they are decided, each in a call of its own in one block.
    let more = g.crowd(12);
    assert!((1..12).contains(&taken(&more, (stake / 8).max(10))));
    g.wait(g.now.get() + WAIT);
    for name in &more {
        g.land(vec![place(&g, name, 2, row)]);
    }
    g.next_block();
    let landed = crowd
        .iter()
        .chain(&more)
        .filter_map(|name| g.tap_of(name, 2, row));
    let owed: i128 = landed.map(|tap| tap.payout - tap.stake).sum();
    assert_eq!(g.rooms(2), Some([room, room - owed]));
    assert_eq!(g.free(), FUND - 2 * room);
    // Boxes on the other side have all of theirs.
    let below = (room / 4) * 95 / (g.board(2)[3] as i128 - 100);
    g.tap("alice", 2, ROW_NOW - 3, below, 0).assert_success();
    g.next_block();
    assert!(g.tap_of("alice", 2, ROW_NOW - 3).is_some());
}

/// A tap's side is where its box was when it came. If the price goes there and back between the taps, one push touches boxes of both.
#[test]
fn one_push_wins_no_more_than_what_both_sides_of_a_column_have() {
    let g = Game::new();
    g.open(3);
    let room = FUND / 40;
    let far = PRICE + 4 * ROW;
    let mut taps = vec![];
    for (ms, price, row, side) in [(1000, PRICE, ROW_NOW + 2, 1), (3000, far, ROW_NOW + 3, 0)] {
        // Nothing is sold after a second without a price.
        g.price(ms - 1000, PRICE);
        g.price(ms, price);
        for name in g.crowd(12) {
            let left = g.rooms(3).unwrap()[side];
            let line = g.line(g.column + 3, PRICE, 13);
            let pays = line.pays[(row - line.row) as usize] as i128;
            let stake = left / 4 * 90 / (pays - 100);
            if stake >= 10 && g.tap(name, 3, row, stake, 0).is_success() {
                taps.push((name, row));
            }
            g.next_block();
        }
        let left = g.rooms(3).unwrap()[side];
        assert!(left < room / 5, "{left} of {room}");
    }
    for second in 4..=14 {
        g.price(second * 1000, PRICE);
    }
    let staked: i128 = {
        let all = taps.iter().map(|(name, row)| g.tap_of(name, 3, *row));
        all.map(|tap| tap.unwrap().stake).sum()
    };
    g.price((3 * COLUMN * 1000) as i64 + 100, PRICE);
    g.hold(3, far);
    let had = g.balance("tapline");
    for (name, row) in &taps {
        g.settle(name, 3, *row).assert_success();
        g.next_block();
    }
    let won = had - g.balance("tapline") - staked;
    assert!(won > room * 3 / 2 && won <= 2 * room, "{won} of {room}");
    g.close(3).assert_success();
    g.next_block();
    // All of it was set aside, and the rest is back in the pool.
    assert_eq!(g.free(), FUND - won);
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
    g.price(4_990, PRICE);
    g.close(1).fails(TaplineError::TooEarly);
    g.price(5_000, PRICE);
    g.close(1).fails(TaplineError::TooEarly);
    g.price(5_001, PRICE);
    let closed = g.close(1);
    let closed = closed.filter_events::<CloseEvent>(&who("tapline"));
    assert_eq!(closed[0].payload().column, column + 1);
    g.next_block();
    g.close(1).fails(TaplineError::ColumnClosed);
    assert_eq!(g.free(), FUND);
    g.run("anyone", move || app().open(column + 1 + COLUMNS))
        .assert_success();
}

#[test]
fn a_win_may_be_a_quarter_of_a_sides_room_and_no_more() {
    let g = Game::new();
    g.open(2);
    let limit = FUND / 160;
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

/// Alice taps whatever she can for as much as she can, twice over, and bob can still win nearly as much as she.
#[test]
fn one_player_cannot_use_up_a_column() {
    let g = Game::new();
    g.open(2);
    g.open(3);
    let rooms = g.rooms(2).unwrap();
    let (mut landed, mut refused) = (0, 0);
    for step in 0..26 {
        let (row, pays) = (ROW_NOW - 6 + step % 13, g.board(2)[step as usize % 13]);
        if pays > 0 && g.tap_of("alice", 2, row).is_none() {
            let limit = g.room(2).unwrap() / 4 / 3;
            let done = g.tap("alice", 2, row, limit * 95 / (pays as i128 - 100), 0);
            if done.is_success() {
                landed += 1;
            } else {
                done.fails(TaplineError::StakeTooLarge);
                refused += 1;
            }
        }
        g.price(60 * (step as i64 + 1), PRICE);
    }
    assert!(landed > 1 && refused > 1, "{landed} {refused}");
    for (room, left) in rooms.into_iter().zip(g.rooms(2).unwrap()) {
        assert!(
            room - left <= left / 4 && room - left > left / 8,
            "{left} of {room}"
        );
    }
    // Her part of the next column is another one, and bob has his of both.
    for (name, ahead) in [("alice", 3), ("bob", 2), ("bob", 3)] {
        let pays = g.board(ahead)[8] as i128;
        g.tap(
            name,
            ahead,
            ROW_NOW + 2,
            g.room(ahead).unwrap() / 5 * 100 / (pays - 100),
            0,
        )
        .assert_success();
        g.next_block();
        assert!(
            g.tap_of(name, ahead, ROW_NOW + 2).is_some(),
            "{name} {ahead}"
        );
    }
}

/// Also with taps that come in one block, where none sees the other. They hold up nobody else's.
#[test]
fn one_player_cannot_win_more_with_taps_in_one_block() {
    let g = Game::new();
    g.open(2);
    let (limit, pays) = (g.room(2).unwrap() / 4, g.board(2));
    let tap = |name, at: usize| {
        let stake = limit * 40 / (pays[at] as i128 - 100);
        g.tap(name, 2, ROW_NOW - 6 + at as u64, stake, 0)
    };
    for name in PLAYERS {
        tap(name, 8).assert_success();
        assert!(!tap(name, 9).is_success(), "{name}");
        // Below the price the limit is another one.
        tap(name, 4).assert_success();
    }
    g.next_block();
    // Sent again it is in, as there is room for both.
    tap("alice", 9).assert_success();
    g.next_block();
    tap("alice", 7).fails(TaplineError::StakeTooLarge);
}

/// Also when both of a player's taps are decided in one block at odds that rose. The second is decided in the next one.
#[test]
fn one_player_cannot_win_more_with_taps_that_are_decided_in_one_block() {
    let g = Game::new();
    g.open(2);
    let (limit, pays) = (g.room(2).unwrap() / 4, g.board(2));
    let boxes = [("alice", 8), ("alice", 9), ("bob", 8)];
    for (name, at) in boxes {
        let stake = limit * 35 / (pays[at] as i128 - 100);
        g.tap(name, 2, ROW_NOW - 6 + at as u64, stake, 0)
            .assert_success();
        g.next_block_alone();
    }
    g.wait(g.now.get() + WAIT);
    g.push(PRICE - ROW);
    g.wait(g.now.get() + 1);
    let limit = g.room(2).unwrap() / 4;
    let [first, second, other] =
        boxes.map(|(name, at)| place(&g, name, 2, ROW_NOW - 6 + at as u64));
    g.land(vec![first]).assert_success();
    assert!(!g.land(vec![second.clone()]).is_success());
    g.land(vec![other]).assert_success();
    g.next_block_alone();
    g.land(vec![second]).assert_success();
    g.next_block_alone();
    g.waiting.take();
    let wins: Vec<_> = [8, 9]
        .iter()
        .map(|at| g.tap_of("alice", 2, ROW_NOW - 6 + at).unwrap())
        .map(|tap| tap.payout - tap.stake)
        .collect();
    assert!(
        wins[0] > 0 && wins.iter().sum::<i128>() <= limit,
        "{wins:?} {limit}"
    );
}

/// Also when a tap is decided at odds that rose in the block of a new one, in either order. One of them comes a block later.
#[test]
fn one_player_cannot_win_more_with_a_tap_in_the_block_that_decides_others() {
    let row = |at: usize| ROW_NOW - 6 + at as u64;
    for is_tap_first in [false, true] {
        for boxes in [vec![8], vec![8, 9]] {
            let g = Game::new();
            g.open(2);
            let (room, pays) = (g.room(2).unwrap(), g.board(2));
            for (name, at) in boxes.iter().map(|at| ("alice", *at)).chain([("bob", 8)]) {
                let stake = room * 8 / (pays[at] as i128 - 100);
                g.tap(name, 2, row(at), stake, 0).assert_success();
                g.next_block_alone();
            }
            g.wait(g.now.get() + WAIT);
            g.push(PRICE - ROW);
            g.wait(g.now.get() + 1);
            let (limit, pays) = (g.room(2).unwrap() / 4, g.board(2)[7] as i128);
            let could = |at| {
                g.tap_of("alice", 2, row(at))
                    .map_or(0, |tap| could_win(&tap))
            };
            let had: i128 = boxes.iter().map(|at| could(*at)).sum();
            // For all that she may still win.
            let tap = || g.tap("alice", 2, row(7), (limit - had) * 95 / (pays - 100), 0);
            let land = |name, at| g.land(vec![place(&g, name, 2, row(at))]).is_success();
            let mut went = 0;
            if is_tap_first {
                went += tap().is_success() as u32;
            }
            for at in &boxes {
                went += land("alice", *at) as u32;
            }
            if !is_tap_first {
                went += tap().is_success() as u32;
            }
            assert_eq!(went, 1, "{is_tap_first} {boxes:?}");
            // Nobody else's wait for hers.
            assert!(land("bob", 8));
            g.tap("carol", 2, row(7), 100, 0).assert_success();
            g.next_block_alone();
            for at in &boxes {
                land("alice", *at);
                g.next_block_alone();
            }
            g.waiting.take();
            let wins = [7, 8, 9].map(could);
            assert!(
                wins.iter().sum::<i128>() <= limit,
                "{is_tap_first} {boxes:?} {wins:?} {limit}"
            );
        }
    }
}

/// Also as a later column takes the place of the one that a tap is still decided for, at lower odds and in the same block.
#[test]
fn a_tap_that_is_decided_as_its_place_is_taken_over_frees_nothing_there() {
    let row = ROW_NOW + 2;
    for is_first in [false, true] {
        let g = Game::new();
        g.open(2);
        let stake = g.room(2).unwrap() * 20 / (g.board(2)[8] as i128 - 100);
        g.tap("alice", 2, row, stake, 0).assert_success();
        g.waiting.take();
        g.wait(g.now.get() + WAIT);
        g.push(PRICE - 2 * ROW);
        for second in 1..=10 {
            g.price(second * 1000 + 100, PRICE);
        }
        g.open(10);
        let (limit, pays) = (g.room(10).unwrap() / 4, g.board(10));
        let land = || g.land(vec![place(&g, "alice", 2, row)]);
        let tap = |at: usize, percent: i128| {
            let stake = limit * percent / (pays[at] as i128 - 100);
            g.tap("alice", 10, ROW_NOW - 6 + at as u64, stake, 0)
        };
        if is_first {
            land();
        }
        tap(8, 90);
        if !is_first {
            land();
        }
        g.next_block_alone();
        land();
        g.next_block_alone();
        if g.tap_of("alice", 10, row).is_none() {
            tap(8, 90).assert_success();
            g.next_block_alone();
        }
        tap(9, 30).fails(TaplineError::StakeTooLarge);
    }
}

/// All players' wins may take a quarter each of what is left, so there is always some left.
#[test]
fn big_wins_leave_room_for_small_ones() {
    let g = Game::new();
    g.open(2);
    let crowd = g.crowd(13);
    for (i, pays) in g
        .board(2)
        .into_iter()
        .enumerate()
        .filter(|(i, pays)| *i > 6 && *pays > 0)
    {
        let limit = g.room(2).unwrap() / 4;
        let stake = limit * 95 / (pays as i128 - 100);
        g.tap(crowd[i], 2, ROW_NOW - 6 + i as u64, stake, 0)
            .assert_success();
        g.price(60 * (i as i64 + 1), PRICE);
        assert!(g.tap_of(crowd[i], 2, ROW_NOW - 6 + i as u64).is_some());
    }
    let room = g.room(2).unwrap();
    assert!(room < FUND / 40 / 2 && room > 0);
    g.tap("bob", 2, ROW_NOW + 2, 10, 0).assert_success();
}

/// Each of them may have won, and the pool does not know yet that it lost.
#[test]
fn no_column_opens_while_taps_on_many_are_not_settled() {
    stops_while_many_are_open(true);
}

/// With nobody to decide them either. Every other column's stakes go back in the end, as no price came for them in time.
#[test]
fn no_column_opens_while_taps_on_many_are_not_decided() {
    stops_while_many_are_open(false);
}

fn stops_while_many_are_open(are_decided: bool) {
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
            let limit = g.room(ahead).unwrap() / 4;
            g.tap(name, ahead, ROW_NOW + 2, limit * 95 / (pays - 100), 0)
                .assert_success();
            if are_decided {
                g.next_block();
            } else {
                g.next_block_alone();
            }
        }
        if !are_decided {
            g.waiting.take();
            if ahead % 2 == 0 {
                g.wait(g.now.get() + WAIT);
                g.push(PRICE);
            }
        }
        let won = |name| {
            g.tap_of(name, ahead, ROW_NOW + 2)
                .map(|tap| could_win(&tap))
        };
        wins.push(PLAYERS.into_iter().filter_map(won).sum());
        for second in ahead * COLUMN - 9..ahead * COLUMN + COLUMN {
            let hit = second == ahead * COLUMN + 1;
            let up = if hit { 2 * ROW } else { second % 2 * WOBBLE };
            g.price(second as i64 * 1000 + 100, PRICE + up);
        }
        if are_decided {
            g.close(ahead).assert_success();
        }
        g.next_block();
        ahead += 3;
    };
    // It is not forgotten when later columns come round to the same places.
    for later in [40, 62, 63, 64, 70, 80, 130] {
        g.price((stopped + later) as i64 * 5000 - 7000, PRICE);
        open(stopped + later).fails(TaplineError::LosingFast);
        g.next_block();
    }
    let mut back = 0;
    for ahead in (2..stopped).step_by(3) {
        for name in PLAYERS {
            while g.tap_of(name, ahead, ROW_NOW + 2).is_some() {
                let (_, ended) = events(&g.settle(name, ahead, ROW_NOW + 2));
                back += ended.iter().filter(|(_, counted)| !counted).count();
                g.next_block();
            }
        }
        if !are_decided {
            g.close(ahead).assert_success();
            g.next_block();
        }
    }
    assert_eq!(back > 0, !are_decided);
    assert_eq!(g.totals().owed, 0);
    // It lost more than a tenth by then or did not, but nothing is in doubt any more.
    let down = FUND - g.free();
    assert_eq!(open(stopped + 131).is_success(), down <= g.free() / 10);
}

/// Whatever is tapped on the column that takes over, not one unit less is late.
#[test]
fn a_late_tap_counts_as_late_after_its_place_is_taken_over() {
    late_after_its_place_is_taken_over(false, false);
}

#[test]
fn a_tap_that_is_decided_after_its_place_is_taken_over_counts_as_late() {
    late_after_its_place_is_taken_over(true, true);
}

#[test]
fn a_tap_that_nobody_decides_counts_as_late_after_its_place_is_taken_over() {
    late_after_its_place_is_taken_over(true, false);
}

fn late_after_its_place_is_taken_over(waits: bool, is_decided_then: bool) {
    let g = Game::new();
    g.open(2);
    let limit = g.room(2).unwrap() / 4;
    let pays = g.board(2)[8] as i128;
    g.tap("alice", 2, ROW_NOW + 2, limit * 95 / (pays - 100), 0)
        .assert_success();
    if waits {
        g.waiting.take();
        g.wait(g.now.get() + WAIT);
        g.push(PRICE);
    }
    g.next_block();
    for second in 7..64 * COLUMN {
        g.price(second as i64 * 1000 + 100, PRICE + second % 2 * WOBBLE);
    }
    g.open(2 + 64);
    if is_decided_then {
        let landed = g.land(vec![place(&g, "alice", 2, ROW_NOW + 2)]);
        assert_eq!(events(&landed).0.len(), 1);
        g.next_block();
    }
    let tap = g.tap_of("alice", 2, ROW_NOW + 2).unwrap();
    let won = could_win(&tap);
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
            let limit = g.room(ahead).unwrap() / 4;
            g.tap(name, ahead, row, limit * 95 / (pays - 100), 0)
                .assert_success();
            g.next_block();
        }
        // The last column taken before the stop is still paid in full.
        for second in ahead * COLUMN - 9..=ahead * COLUMN + COLUMN {
            let hit = ahead >= 2 + won * 3 && second == ahead * COLUMN + 1;
            // In between it moves a little, as squares near a price that stands still are not for sale.
            let up = if hit { 2 * ROW } else { second % 2 * WOBBLE };
            g.price(second as i64 * 1000 + 100, PRICE + up);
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
            let limit = g.room(ahead).unwrap() / 4;
            g.tap(name, ahead, row, limit * 80 / (pays - 100), 0)
                .assert_success();
            g.next_block();
        }
        // The price only ever gets to the row below.
        for second in ahead * COLUMN - 9..=ahead * COLUMN + COLUMN {
            g.price(second as i64 * 1000 + 100, PRICE + second % 2 * WOBBLE);
        }
        for name in PLAYERS {
            g.settle(name, ahead, row).assert_success();
        }
        g.close(ahead).assert_success();
        g.next_block();
        ahead += 3;
    }
}

/// Else a column that somebody opens in between could lose a part of the whole pool.
#[test]
fn a_limit_in_money_can_be_set_before_there_is_a_pool() {
    let g = Game::new();
    let all = g.free();
    g.run("owner", move || app().withdraw(all)).assert_success();
    g.next_block();
    g.run("owner", || app().limit(4000)).assert_success();
    g.next_block();
    g.run("owner", move || {
        token().adjust_allowance(&who("tapline"), all)
    })
    .assert_success();
    g.next_block();
    g.run("owner", move || app().fund(all)).assert_success();
    g.next_block();
    g.open(2);
    assert_eq!(g.rooms(2), Some([4000; 2]));
}

#[test]
fn a_limit_in_money_holds_for_all_boxes_on_a_side_of_the_columns_opened_from_then_on() {
    let g = Game::new();
    g.open(2);
    let limit = 4000;
    g.run("alice", move || app().limit(limit))
        .fails(TaplineError::NotOwner);
    g.run("owner", || app().limit(0))
        .fails(TaplineError::BadAmount);
    g.run("owner", move || app().limit(limit)).assert_success();
    g.next_block();
    g.open(3);
    assert_eq!(g.rooms(2), Some([FUND / 40; 2]));
    assert_eq!(g.rooms(3), Some([limit; 2]));

    // Many players on every row above the price, all in one block.
    let crowd = g.crowd(24);
    let line = g.line(g.column + 3, PRICE, 25);
    let above = (0..25).filter(|i| line.row + i > ROW_NOW && line.pays[*i as usize] > 0);
    let rows: Vec<u64> = above.map(|i| line.row + i).collect();
    assert!(rows.len() > 1);
    for (i, name) in crowd.iter().enumerate() {
        let row = rows[i % rows.len()];
        let pays = line.pays[(row - line.row) as usize] as i128;
        g.tap(name, 3, row, (150 * 100 / (pays - 100)).max(10), 0);
    }
    g.next_block();
    let taps = crowd.iter().enumerate();
    let won = |(i, name): (usize, &&'static str)| {
        let tap = g.tap_of(name, 3, rows[i % rows.len()])?;
        Some(tap.payout - tap.stake)
    };
    let won: i128 = taps.filter_map(won).sum();
    assert!(won > limit / 2 && won <= limit, "{won}");
    assert_eq!(g.rooms(3), Some([limit, limit - won]));

    // One price that goes through all of them costs the pool no more.
    let before = g.free() + g.rooms(2).unwrap().iter().sum::<i128>() + 2 * limit;
    g.price((3 * COLUMN * 1000) as i64 + 100, PRICE);
    g.hold(3, PRICE + 30 * ROW);
    for (i, name) in crowd.iter().enumerate() {
        let row = rows[i % rows.len()];
        if g.tap_of(name, 3, row).is_some() {
            g.settle(name, 3, row).assert_success();
        }
    }
    g.next_block();
    g.close(2).assert_success();
    g.close(3).assert_success();
    g.next_block();
    assert_eq!(g.free(), before - won);
    assert_eq!(g.balance("tapline"), g.free());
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
fn play(mut seed: u64, share: Share) {
    let g = Game::with(share, WILDEST, 1, FUND);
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
        let height = g.line(g.column + ahead, price, 1).height.max(ROW);
        for name in PLAYERS {
            let row = price / height + roll(9) - 4;
            g.tap(name, ahead, row, 10 + roll(3000) as i128, 0);
            open.push((name, ahead, row));
        }
        if step % 20 == 5 && step > 40 {
            g.close(step / 20).assert_success();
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
        let owed: i128 = taps
            .iter()
            .map(|(_, tap)| tap.payout + waiting(tap)[1])
            .sum();
        let rooms: i128 = (step / 20..step / 20 + 7)
            .filter_map(|c| g.rooms(c))
            .flatten()
            .sum();
        assert_eq!(g.balance("tapline"), g.free() + rooms + owed, "step {step}");
        assert_eq!(g.totals().owed, owed, "step {step}");
        for name in PLAYERS {
            let theirs = taps.iter().filter(|(who, _)| *who == name);
            let stakes: i128 = theirs.map(|(_, tap)| tap.stake + waiting(tap)[0]).sum();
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
    play(1, FITTED);
}

#[test]
fn the_books_always_balance_2() {
    play(2, FITTED);
}

#[test]
fn the_books_always_balance_3() {
    play(3, FITTED);
}

/// The least and the most that a market may ask of all that has an end of its own, while the price is wild and while it isn't.
fn extremes() -> [Share; 8] {
    std::array::from_fn(|i| Share {
        lean: [0, 100][i % 2],
        near: [0, 500][i / 2 % 2],
        likely: [0, 25][i / 2 % 2],
        wild: [WILDEST, 1][i / 4],
        cut: [0, 5][i / 4],
        ..FITTED
    })
}

#[test]
fn the_books_balance_when_a_market_asks_the_most() {
    play(4, extremes()[3]);
}

#[test]
fn the_books_balance_when_a_market_asks_the_most_while_the_price_is_wild() {
    play(5, extremes()[6]);
}

const UNIT: u64 = 100_000_000;

/// What the odds ask by themselves, as the backtest has it.
const FITTED: Share = asks(0);

const fn asks(more: u64) -> Share {
    Share {
        more,
        thin: 15,
        lean: 100,
        near: 0,
        jumpy: 0,
        most: 10_000,
        wild: WILDEST,
        cut: 0,
        apart: 0,
        likely: 0,
    }
}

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
        apart: false,
    }
}

/// The backtest never priced a square further away, even when the price races.
#[test]
fn squares_beyond_the_tested_rows_are_not_sold() {
    let row = 5 * UNIT;
    for (away, sold) in [(-13, false), (-12, true), (12, true), (13, false)] {
        let low = (12_000 + away) as u64 * row;
        assert_eq!(
            multiplier(&market(40 * UNIT), 605, 18_900, low, row, FITTED).is_some(),
            sold,
            "{away}"
        );
    }
}

/// The board goes on over the minutes in which prices often jump, and asks more in them.
#[test]
fn every_column_opens_and_restless_minutes_pay_less() {
    let g = Game::new();
    let hour = (g.column * COLUMN).next_multiple_of(3600);
    for starts in (hour - 10..hour + 70).step_by(COLUMN as usize) {
        g.at((starts - 20) * SECOND);
        g.run("anyone", move || app().open(starts / COLUMN))
            .assert_success();
    }
    let row = 5 * UNIT;
    // Unix days 4 and 2 are a Monday and a Saturday.
    let sold = |day: u64, minute: u64, jumpy| {
        let starts = day * 86_400 + minute * 60;
        let share = Share { jumpy, ..FITTED };
        multiplier(&market(7 * UNIT), starts, 7000, 12_006 * row, row, share).unwrap()
    };
    let pays = |day, minute| sold(day, minute, 0);
    for minute in [720, 750, 810, 870, 1199, 1259] {
        assert!(pays(4, minute) < pays(4, 765) * 9 / 10, "{minute}");
    }
    assert!(pays(4, 870) < pays(2, 870) * 8 / 10);
    assert!(sold(4, 720, 200) < pays(4, 720) * 9 / 10);
    assert_eq!(sold(4, 765, 200), pays(4, 765));
}

/// Above the limit every box pays that much less, and at the limit none does.
#[test]
fn all_odds_are_cut_while_the_price_is_wild() {
    let row = 5 * UNIT;
    let wild = market(row / 4);
    let share = Share { cut: 15, ..FITTED };
    // The move of a quarter of a row, in millionths of 12,000 rows and a half.
    let limit = 20;
    let sold = |share: Share, away: u64| {
        multiplier(
            &wild,
            12 * 3600 + 1345,
            12_000,
            (12_000 + away) * row,
            row,
            share,
        )
    };
    let mut seen = 0;
    for away in 0..5 {
        let Some(pays) = sold(share, away) else {
            continue;
        };
        assert_eq!(
            sold(
                Share {
                    wild: limit + 1,
                    ..share
                },
                away
            ),
            Some(pays)
        );
        let Some(less) = sold(
            Share {
                wild: limit,
                ..share
            },
            away,
        ) else {
            continue;
        };
        assert!((pays * 85 / 100).abs_diff(less) <= 1, "{pays} {less}");
        seen += 1;
    }
    assert!(seen > 0);
    // Half a minute of it is enough.
    let calm = Market { slow: 0, ..wild };
    let pays = |wild| {
        multiplier(
            &calm,
            12 * 3600 + 1345,
            12_000,
            12_001 * row,
            row,
            Share { wild, ..share },
        )
    };
    assert!(pays(limit) < pays(limit + 1), "{:?}", pays(limit));
}

/// The payouts of the rows around the price, after a climb of a dollar a second.
fn climbed(prices: impl Iterator<Item = i64>) -> Vec<u32> {
    let g = Game::new();
    let mut last = 0;
    for second in prices {
        g.price(second * 1000, PRICE + second as u64 * ROW / 5);
        last = second as u64;
    }
    g.open(last / COLUMN + 3);
    g.line(g.column + last / COLUMN + 3, PRICE + last * ROW / 5, 5)
        .pays
}

#[test]
fn a_price_that_was_missing_minutes_ago_changes_little() {
    let whole = climbed(1..=370);
    // Around each second that is looked back at: 250 and 70.
    let gaps = |second: &i64| !(249..=251).contains(second) && !(69..=71).contains(second);
    let gapped = climbed((1..=370).filter(gaps));
    for (gapped, whole) in gapped.iter().zip(&whole) {
        assert!(gapped.abs_diff(*whole) <= whole / 15, "{gapped} {whole}");
    }
}

/// A player who sees prices elsewhere knows which way it went in a second that the feed missed.
#[test]
fn nothing_is_sold_right_after_a_gap() {
    let row = 5 * UNIT;
    let rested = market(5 * UNIT);
    let pays = |market: &Market| multiplier(market, 605, 18_900, 12_004 * row, row, FITTED);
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
    let pays =
        |market: &Market| multiplier(market, 605, 18_900, 12_004 * row, row, FITTED).unwrap();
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
            apart: false,
        };
        let got = multiplier(&market, starts, wait, row * 5 * UNIT, 5 * UNIT, FITTED);
        assert_eq!(got, Some(pays as u32), "{line}");
    }
    assert!(squares.lines().count() >= 240);
}

/// Squares of both markets, in rows of the least height or twice that, with several margins, on weekdays and weekends.
/// Written by `backtest/replay.ts`.
#[test]
fn odds_match_the_page_in_other_rows() {
    let squares = concat!(include_str!("btc.txt"), include_str!("xlm.txt"));
    for line in squares.lines() {
        let n: Vec<u64> = line.split(' ').map(|n| n.parse().unwrap()).collect();
        let [price, fast, slow, low, high] = std::array::from_fn(|i| n[i]);
        let then = std::array::from_fn(|i| Some(n[5 + i]));
        let [
            starts,
            wait,
            row,
            height,
            more,
            thin,
            lean,
            near,
            likely,
            jumpy,
            most,
            wild,
            cut,
            pays,
        ] = std::array::from_fn(|i| n[11 + i]);
        let market = Market {
            price,
            fast,
            slow,
            low,
            high,
            then,
            apart: false,
        };
        let ask = |more, likely| {
            let share = Share {
                more,
                thin,
                lean,
                near,
                likely,
                jumpy,
                most,
                wild,
                cut,
                apart: 0,
            };
            multiplier(&market, starts, wait, row * height, height, share)
        };
        assert_eq!(ask(more, likely), Some(pays as u32), "{line}");
        assert!(
            ask(0, likely) >= ask(more, likely) || ask(0, likely).is_none(),
            "{line}"
        );
        let plain = ask(more, 0).unwrap() as u64;
        for likely in [7, 25] {
            let less = plain * (100 - if plain < 200 { likely } else { 0 }) / 100;
            assert_eq!(
                ask(more, likely),
                (less >= 105).then_some(less as u32),
                "{line}"
            );
        }
    }
    assert!(squares.lines().count() >= 240);
}

/// Two rows as far from the price, one ahead of where it just went and one behind.
#[test]
fn what_just_happened_counts_as_much_as_the_market_says() {
    let mut market = market(10 * UNIT);
    let went = 2 * UNIT;
    (market.low, market.then[0]) = (market.price - went, Some(market.price - went));
    let row = 60_000 * UNIT;
    let gap = |lean| {
        let ask = |low| {
            let share = Share { lean, ..FITTED };
            multiplier(&market, 605, 12_000, low, 5 * UNIT, share).unwrap() as i64
        };
        ask(row - 10 * UNIT) - ask(row + 10 * UNIT)
    };
    let [none, half, all] = [0, 50, 100].map(gap);
    assert_eq!(none, 0);
    assert!(0 < half && half < all, "{half} {all}");
}

/// What is asked for boxes that win one time in three never makes one pay more than one further away.
#[test]
fn a_box_further_away_never_pays_less() {
    let row = 5 * UNIT;
    for level in [UNIT, 3 * UNIT, 10 * UNIT] {
        for near in [0, 120, 500] {
            let pays = |away: u64| {
                let share = Share { near, ..asks(140) };
                multiplier(
                    &market(level),
                    605,
                    12_000,
                    (12_000 + away) * row,
                    row,
                    share,
                )
            };
            let all: Vec<_> = (0..=12).filter_map(pays).collect();
            assert!(all.len() > 2 && all.is_sorted(), "{level} {near} {all:?}");
        }
    }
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
                    for (away, share) in
                        (0..25).flat_map(|away| extremes().map(|share| (away, share)))
                    {
                        let low = (11_988 + away) * row;
                        let pays = multiplier(&market, 605, wait, low, row, share);
                        assert!(pays.is_none_or(|pays| (105..=10_000).contains(&pays)));
                        let lands = landing(&market, 605, wait, wait, low, row, share);
                        assert!(lands.is_none_or(|pays| (101..=10_000).contains(&pays)));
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
            ("a tap", |g| g.tap("bob", 6, ROW_NOW, 100, 0)),
            ("taps are decided", |g| {
                g.land(
                    ["alice", "carol"]
                        .map(|name| place(g, name, 5, ROW_NOW + 4))
                        .to_vec(),
                )
            }),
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
            g.open(6);
            g.tap("alice", 2, ROW_NOW + 2, 100, 0).assert_success();
            g.tap("bob", 2, ROW_NOW - 3, 100, 0).assert_success();
            // Never settled: what she may win is there to be lost, should alice be paid twice.
            g.tap("carol", 2, ROW_NOW + 2, 100, 0).assert_success();
            g.next_block();
            for second in 1..=23 {
                g.price(
                    second * 1000 + 100,
                    PRICE + if second >= 10 { 2 * ROW } else { 0 },
                );
            }
            // Of two that wait as their sales end, one asks for odds that are gone by then.
            g.price(23_950, PRICE + 2 * ROW);
            let line = g.line(g.column + 5, PRICE + 3 * ROW, 4);
            let pays = line.pays[(ROW_NOW + 4 - line.row) as usize];
            for (name, least) in [("alice", pays * KEPT_ODDS / 100), ("carol", 0)] {
                g.tap(name, 5, ROW_NOW + 4, 100, least).assert_success();
            }
            g.wait(g.now.get() + WAIT);
            g.push(PRICE + 3 * ROW);
            g.wait(g.now.get() + 1);
            g
        },
        |g| g.next_block(),
        |g| {
            let (totals, rooms) = (
                g.totals(),
                [2, 5, 6]
                    .iter()
                    .filter_map(|column| g.rooms(*column))
                    .flatten()
                    .sum::<i128>(),
            );
            let (won, lost) = (ROW_NOW + 2, ROW_NOW - 3);
            let taps = [
                ("alice", 2, won),
                ("carol", 2, won),
                ("bob", 2, lost),
                ("bob", 6, ROW_NOW),
                ("alice", 5, ROW_NOW + 4),
                ("carol", 5, ROW_NOW + 4),
            ];
            let mut owed = 0;
            for tap in taps
                .iter()
                .filter_map(|(name, column, row)| g.tap_of(name, *column, *row))
            {
                owed += tap.payout + waiting(&tap)[1];
            }
            assert_eq!(totals.owed, owed);
            assert_eq!(totals.held, g.free() + rooms + owed);
        },
    );
}

/// With nothing asked for every box alike, one without a chance is still priced: as a dash.
#[test]
fn a_box_without_a_chance_is_no_trouble() {
    let row = 5 * UNIT;
    let share = Share { thin: 0, ..asks(0) };
    for tenths in 0..200 {
        let market = market(tenths * UNIT / 10);
        for away in 0..12 {
            let low = (12_000 + away) * row;
            multiplier(&market, 605, 35_000, low, row, share);
            landing(&market, 605, 35_000, 35_000, low, row, share);
        }
    }
}

/// Rows are eight tenths of an average move high, in steps, and as high as the last ones until that is a half off.
#[test]
fn rows_grow_and_shrink_with_the_moves_and_hold_still_in_between() {
    let of = |slow, had| height(slow, 10, had);
    for (slow, wanted) in [
        (0, 10),
        (18, 10),
        (19, 20),
        (31, 20),
        (32, 30),
        (48, 30),
        (49, 50),
        (88, 50),
        (89, 100),
        (177, 100),
        (178, 200),
    ] {
        assert_eq!(of(slow, None), wanted, "{slow}");
    }
    assert_eq!((of(38, Some(20)), of(39, Some(20))), (20, 30));
    assert_eq!((of(18, Some(20)), of(17, Some(20))), (20, 10));
    assert_eq!(height(0, 3000, None), 3000);
    assert_eq!(height(5626, 3000, Some(3000)), 3000);
    assert_eq!(height(5700, 3000, Some(3000)), 5000);
    // A least one that is no step itself.
    assert_eq!(height(300, 150, None), 200);
    assert_eq!(height(60, 150, None), 200);
    for had in [None, Some(1), Some(u64::MAX)] {
        for slow in [0, 1, u64::MAX] {
            assert!(height(slow, 1, had) > 0);
        }
    }
}

/// The price goes wild after a tap: new columns get higher rows, and the tap keeps the ones it was made in.
#[test]
fn a_column_keeps_its_rows_and_a_tap_its_prices() {
    let g = Game::new();
    g.open(4);
    let row = ROW_NOW + 2;
    g.tap("alice", 4, row, 100, 0).assert_success();
    g.tap("bob", 4, row + 1, 100, 0);
    g.next_block();
    for second in 1..=19 {
        g.price(second * 1000 + 100, PRICE - second as u64 % 2 * 9 * ROW);
    }
    g.open(6);
    let line = |ahead| g.line(g.column + ahead, PRICE, 4);
    let [old, new] = [4, 6].map(|ahead| line(ahead).height);
    assert!(old == ROW && new > ROW, "{old} {new}");
    assert_eq!(line(6).row, PRICE / new - 1);
    assert_eq!(
        line(5),
        Line {
            height: 0,
            row: 0,
            pays: vec![0; 4]
        }
    );
    let tap = g.tap_of("alice", 4, row).unwrap();
    assert_eq!(tap.height, ROW);
    // The last price that the square does not have, and then its first, once nobody can tap the column any more.
    for (ms, price) in [(20_100, PRICE), (21_100, PRICE + 2 * ROW - 1)] {
        g.price(ms, price);
        g.settle("alice", 4, row).fails(TaplineError::TooEarly);
    }
    g.close(4).assert_success();
    g.price(22_100, PRICE + 2 * ROW);
    let settled = g.settle("alice", 4, row);
    let events = settled.filter_events::<SettleEvent>(&who("tapline"));
    let event = events[0].payload();
    assert_eq!((event.paid, event.height), (tap.payout, ROW));
    assert!(event.counted);
}

/// A tap counts at the odds of the moment it lands, if they are what its player asks at least, or it costs nothing.
#[test]
fn a_tap_counts_at_the_odds_when_it_lands_if_they_are_no_less_than_asked() {
    let g = Game::asking(80, 1);
    let mut seed = 7u64;
    let mut roll = |n: u64| {
        seed = seed
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (seed >> 33) % n
    };
    let (mut better, mut worse, mut back, mut refused) = (0, 0, 0, 0);
    let mut price = PRICE;
    for step in 1..300u64 {
        let ahead = step / 20 + 2;
        g.price((step * 250) as i64, price);
        if g.room(ahead).is_none() {
            g.open(ahead);
        }
        let line = g.line(g.column + ahead, price, 16);
        let sold: Vec<usize> = (0..16)
            .filter(|i| (1..1000).contains(&line.pays[*i]))
            .collect();
        if sold.is_empty() {
            continue;
        }
        let i = sold[roll(sold.len() as u64) as usize];
        let (row, shown, stake) = (line.row + i as u64, line.pays[i], 20 + roll(20) as i128);
        if g.tap_of("alice", ahead, row).is_some() {
            continue;
        }
        let least = [shown * 6 / 10, shown * KEPT_ODDS / 100, 0][step as usize % 3];
        // The price has moved on when the tap arrives.
        price = price + roll(5) - 2;
        g.push(price);
        g.next_block_alone();
        let there = g.line(g.column + ahead, price, 40);
        let there = there.pays[(row - there.row) as usize];
        if there == 0 {
            continue;
        }
        let before = g.balance("alice");
        let most = there * KEPT_ODDS / 100;
        g.tap("alice", ahead, row, stake, most + 1)
            .fails(TaplineError::OddsMoved);
        if least > most {
            g.tap("alice", ahead, row, stake, least)
                .fails(TaplineError::OddsMoved);
            refused += 1;
            continue;
        }
        g.tap("alice", ahead, row, stake, least).assert_success();
        g.next_block_alone();
        assert_eq!(g.balance("alice"), before - stake);
        // The price goes on before it lands, and now and then it jumps.
        price = price + roll(7) * 3 - 9;
        if step % 4 == 0 {
            price = price + roll(3) * ROW - ROW;
        }
        g.push(price);
        g.next_block();

        let now = g.line(g.column + ahead, price, 40);
        let pays = now.pays[(row - now.row) as usize];
        let Some(tap) = g.tap_of("alice", ahead, row) else {
            assert!(pays < least, "step {step}: {least} {pays}");
            assert_eq!(g.balance("alice"), before, "step {step}");
            back += 1;
            continue;
        };
        assert_eq!((waiting(&tap), tap.stake), ([0, 0], stake));
        assert_eq!(g.balance("alice"), before - stake);
        assert!(tap.payout >= stake);
        assert!(
            (tap.payout + 1) * 100 > stake * least as i128,
            "step {step}"
        );
        if pays > 0 {
            assert_eq!(tap.payout, stake * pays as i128 / 100, "step {step}");
            better += (pays > shown) as u32;
            worse += (pays < shown) as u32;
        }
    }
    assert!(
        better > 20 && worse > 20 && back > 5 && refused > 20,
        "{better} {worse} {back} {refused}"
    );
}

/// Odds can fall between a player's look and the tap, and again until it counts. However they do, it counts at what the player
/// asked for or better, or the stake is back.
#[test]
fn no_tap_counts_below_what_its_player_asked_of_the_odds_they_saw() {
    let (mut refused, mut back, mut counted) = (0, 0, 0);
    for (first, second) in [(ROW / 2, ROW), (ROW, ROW + ROW / 2), (ROW, 0), (0, ROW)] {
        let g = Game::new();
        g.open(3);
        let shown = g.board(3);
        g.next_block_alone();
        g.push(PRICE + first);
        g.next_block_alone();
        let there = g.board(3);
        let start = g.now.get();
        let mut asked = vec![];
        for (i, (shown, there)) in shown.into_iter().zip(there).enumerate() {
            let row = ROW_NOW - 6 + i as u64;
            for (name, part) in [("alice", 60), ("bob", 75), ("carol", 80)] {
                let least = shown * part / 100;
                if shown == 0 || there == 0 {
                    continue;
                }
                let had = g.balance(name);
                let done = g.tap(name, 3, row, 20, least);
                if least > there * KEPT_ODDS / 100 {
                    done.fails(TaplineError::OddsMoved);
                    assert_eq!(g.balance(name), had);
                    refused += 1;
                } else {
                    done.assert_success();
                    asked.push((name, row, least));
                }
                g.next_block_alone();
            }
        }
        g.waiting.take();
        g.wait(start + WAIT);
        g.push(PRICE + second);
        g.wait(start + WAIT + MS);
        for (name, row, least) in asked {
            let (landed, ended) = events(&g.land(vec![place(&g, name, 3, row)]));
            assert_eq!(landed.len() + ended.len(), 1);
            for payout in &landed {
                assert!(
                    *payout >= 20 * least as i128 / 100,
                    "{row} {least}: {payout}"
                );
            }
            counted += landed.len();
            back += ended.len();
            g.next_block_alone();
        }
    }
    assert!(
        refused > 5 && back > 5 && counted > 20,
        "{refused} {back} {counted}"
    );
}

/// What has become too likely to be sold still counts if it was sold, for more than the stake, and nothing for more than is sold at most.
#[test]
fn a_tap_that_was_sold_counts_a_little_beyond_what_is_sold() {
    let row = 5 * UNIT;
    let starts = 12 * 3600 + 1345;
    let mut beyond = [0, 0];
    for tenths in 1..600 {
        let market = market(tenths * UNIT / 10);
        for wait in [1000, 3000, 12_000] {
            for away in 0..12 {
                let at = |odds: fn(&Market, u64, u64, u64, u64, Share) -> Option<u32>| {
                    odds(&market, starts, wait, (12_000 + away) * row, row, asks(80))
                };
                let sold = at(multiplier);
                let lands = landing(
                    &market,
                    starts,
                    wait,
                    wait,
                    (12_000 + away) * row,
                    row,
                    asks(80),
                );
                match (sold, lands) {
                    (Some(_), _) => assert_eq!(sold, lands),
                    (None, Some(pays @ 101..=104)) => beyond[0] += (pays > 100) as u32,
                    (None, Some(pays)) => {
                        assert_eq!(pays, if wait < 10_000 { 5_000 } else { 10_000 });
                        beyond[1] += 1;
                    }
                    (None, None) => {}
                }
            }
        }
    }
    assert!(beyond.iter().all(|n| *n > 5), "{beyond:?}");
}

fn place(g: &Game, name: &str, ahead: u64, row: u64) -> Place {
    Place {
        column: g.column + ahead,
        row,
        player: who(name),
    }
}

/// Neither its player nor anyone else can do anything with a tap until it is decided, and it is decided once.
#[test]
fn a_tap_is_decided_once_and_not_before_its_time() {
    let g = Game::new();
    g.open(2);
    let row = ROW_NOW + 2;
    let pays = g.board(2)[8];
    let room = g.room(2).unwrap();
    g.tap("alice", 2, row, 100, 0).assert_success();
    g.tap("bob", 2, row, 100, pays * KEPT_ODDS / 100)
        .assert_success();
    let [alice, bob] = ["alice", "bob"].map(|name| place(&g, name, 2, row));
    let all = [alice, bob, alice, place(&g, "carol", 2, row)];
    let start = g.now.get();
    g.wait(start + WAIT - 1);
    // One that came too soon is no price to go by.
    g.push(PRICE + 2 * ROW);
    assert!(events(&g.land(all.to_vec())).0.is_empty());
    g.wait(start + WAIT);
    assert!(events(&g.land(all.to_vec())).0.is_empty());
    let aside = pays as i128;
    for name in ["alice", "bob"] {
        let tap = g.tap_of(name, 2, row).unwrap();
        assert_eq!((tap.stake, tap.payout, waiting(&tap)), (0, 0, [100, aside]));
    }
    assert_eq!(
        (g.room(2), g.totals().owed),
        (Some(room - 2 * (aside - 100)), 2 * aside)
    );
    g.settle("bob", 2, row).fails(TaplineError::TooEarly);

    // The odds fell, and bob had asked for more.
    g.push(PRICE + ROW);
    g.wait(start + WAIT + 1);
    let (landed, ended) = events(&g.land(all.to_vec()));
    g.next_block_alone();
    let tap = g.tap_of("alice", 2, row).unwrap();
    assert_eq!((landed, ended), (vec![tap.payout], vec![(100, false)]));
    assert_eq!((g.balance("alice"), g.balance("bob")), (FUND - 100, FUND));
    assert_eq!(g.room(2), Some(room - (tap.payout - tap.stake)));

    // Other odds come too late for it.
    g.push(PRICE);
    g.wait(g.now.get() + WAIT);
    assert!(events(&g.land(all.to_vec())).0.is_empty());
    g.next_block_alone();
    assert_eq!(g.tap_of("alice", 2, row), Some(tap));
    // Whoever got a stake back can tap the square again.
    g.tap("bob", 2, row, 100, 0).assert_success();
    g.next_block();
    assert_eq!(g.tap_of("bob", 2, row).unwrap().stake, 100);
    assert_eq!(
        g.balance("tapline"),
        g.free() + g.rooms(2).unwrap().iter().sum::<i128>() + g.totals().owed
    );
}

/// It counts at the first price seen 50 ms after it, or later: also if that came at that very moment, with another in the
/// same block, and whether it is asked for at once, when its column is over, or by a settlement.
#[test]
fn whoever_decides_a_tap_and_whenever_it_counts_the_same() {
    let row = ROW_NOW + 2;
    let mut seen = vec![];
    for after in [0, 1, 200 * MS, PATIENCE - WAIT, 3 * SECOND, 20 * SECOND] {
        let g = Game::new();
        g.open(2);
        g.open(3);
        let start = g.now.get();
        g.tap("alice", 2, row, 100, 0).assert_success();
        g.wait(start + WAIT - 1);
        g.push(PRICE + 3 * ROW);
        g.wait(start + WAIT);
        // Two in one block: the first counts.
        let both =
            || [PRICE + ROW, PRICE - ROW].map(|price| feed().push(price, u64::MAX, u64::MAX));
        g.run("owner", move || {
            both();
        })
        .assert_success();
        g.wait(start + WAIT);
        for ms in (10..=20_000).step_by(700) {
            let at = start + WAIT + ms * MS;
            if at < start + WAIT + after {
                g.wait(at);
                g.push(PRICE + ms % 3 * ROW - ROW);
            }
        }
        g.wait(start + WAIT + after);
        let done = if after < 3 * SECOND {
            g.land(vec![place(&g, "alice", 2, row)])
        } else {
            g.settle("alice", 2, row)
        };
        seen.push(events(&done));
    }
    assert_eq!((seen[0].0.len(), seen[0].1.len()), (1, 0));
    assert!(seen.iter().all(|one| *one == seen[0]), "{seen:?}");
}

/// What rises above the odds that they came at is all that depends on it, as they share what their column has left.
#[test]
fn taps_that_share_little_room_pay_no_less_than_they_came_at_whoever_is_decided_first() {
    let row = ROW_NOW + 2;
    let mut paid = vec![];
    for order in [["alice", "bob"], ["bob", "alice"]] {
        let g = Game::new();
        g.open(2);
        let pays = g.board(2)[8] as i128;
        // Of what is left, each may win a quarter, so it takes some to use it up.
        let stake = g.room(2).unwrap() / 14 * 100 / (pays - 100);
        for name in g.crowd(5) {
            g.tap(name, 2, row, stake, 0).assert_success();
            g.next_block_alone();
        }
        for name in ["alice", "bob"] {
            g.tap(name, 2, row, stake, 0).assert_success();
            g.next_block_alone();
        }
        g.waiting.take();
        g.wait(g.now.get() + WAIT);
        g.push(PRICE - 2 * ROW);
        g.wait(g.now.get() + 1);
        for name in order {
            let landed = events(&g.land(vec![place(&g, name, 2, row)])).0;
            assert!(landed[0] >= stake * pays / 100, "{order:?}: {landed:?}");
            paid.push(landed[0]);
            g.next_block_alone();
        }
    }
    assert!(paid[0] > paid[1], "there was room for both: {paid:?}");
    assert_eq!(paid[..2], paid[2..]);
}

/// What a price raised goes to whichever of a player's taps is decided first, as long as nobody can know which of them wins.
#[test]
fn nobody_can_wait_for_the_touch_and_then_pick_the_tap_that_gets_more() {
    let start = 10_000;
    // When both taps came, and when they are decided, in milliseconds before or after the first of two columns starts.
    let cases = [
        (0, 100, true),
        (0, 1999, true),
        (0, 2000, false),
        (0, start - 1, false),
        (0, start + 1500, false),
        (start - 1001, start - 1, true),
        (start - 1001, start, false),
    ];
    for (came, at, is_raised) in cases {
        let decided = [[1, 2], [2, 1]].map(|order| {
            let g = Game::new();
            g.open(2);
            for ms in (500..came).step_by(500) {
                g.price(ms, PRICE + ms as u64 / 500 % 2 * WOBBLE);
            }
            g.wait((g.column * COLUMN * SECOND) + came as u64 * MS);
            let part = g.room(2).unwrap() / 4;
            let board = g.board(2);
            for ahead in [1, 2] {
                // Each would win two fifths of what one player may win here.
                let stake = part * 40 / (board[6 + ahead] as i128 - 100);
                g.tap("alice", 2, ROW_NOW + ahead as u64, stake, 0)
                    .assert_success();
                g.next_block_alone();
            }
            g.waiting.take();
            let had = [1, 2].map(|ahead| g.tap_of("alice", 2, ROW_NOW + ahead).unwrap());
            g.wait(g.now.get() + WAIT);
            g.push(PRICE - 2 * ROW);
            g.wait((g.column * COLUMN * SECOND) + at as u64 * MS);
            for ahead in order {
                let landed = g.land(vec![place(&g, "alice", 2, ROW_NOW + ahead)]);
                assert_eq!(events(&landed).0.len(), 1);
                g.next_block_alone();
            }
            let held = g.balance("tapline");
            assert_eq!(
                held,
                g.free() + g.rooms(2).unwrap().iter().sum::<i128>() + g.totals().owed
            );
            [1, 2].map(|ahead| {
                let more = g.tap_of("alice", 2, ROW_NOW + ahead).unwrap().payout;
                more - had[ahead as usize - 1].waits[0].payout
            })
        });
        if is_raised {
            assert!(decided[0][0] > decided[1][0], "{came} {at}: {decided:?}");
            assert!(decided[0][1] < decided[1][1], "{came} {at}: {decided:?}");
        } else {
            assert_eq!(decided, [[0, 0]; 2], "{came} {at}");
        }
    }
}

/// Who sees an exchange before the feed does gains nothing by a price that is posted after the tap, but made of offers from before it.
#[test]
fn a_tap_waits_for_a_price_of_offers_that_are_newer_than_it() {
    let g = Game::new();
    g.open(2);
    let row = ROW_NOW + 2;
    let start = g.now.get();
    let at = |ms: u64| start + ms * MS;
    let push = |ms: u64, price: u64, seen: u64| {
        g.wait(at(ms));
        g.run("owner", move || feed().push(price, seen, u64::MAX))
            .assert_success();
    };
    g.tap("alice", 2, row, 100, 0).assert_success();
    g.tap("bob", 2, row, 100, 0).assert_success();
    let both = || {
        ["alice", "bob"]
            .map(|name| place(&g, name, 2, row))
            .to_vec()
    };
    for (ms, seen) in [(100, start), (200, start + 1), (300, start + WAIT - 1)] {
        push(ms, PRICE, seen);
        g.wait(at(ms) + 1);
        assert_eq!(events(&g.land(both())), (vec![], vec![]), "{ms}");
    }
    push(400, PRICE + ROW, start + WAIT);
    push(500, PRICE - 3 * ROW, start + 2 * WAIT);
    g.wait(at(500) + 1);
    let (landed, ended) = events(&g.land(both()));
    assert_eq!((landed.len(), ended.len()), (2, 0));
    // At the odds of the price that came 400 ms after them, not of the last one.
    let other = Game::new();
    other.open(2);
    other.tap("alice", 2, row, 100, 0).assert_success();
    for (ms, price) in [(100, PRICE), (200, PRICE), (300, PRICE)] {
        other.wait(at(ms));
        other
            .run("owner", move || feed().push(price, start, u64::MAX))
            .assert_success();
    }
    other.wait(at(400));
    other.push(PRICE + ROW);
    other.wait(at(400) + 1);
    let (same, _) = events(&other.land(vec![place(&other, "alice", 2, row)]));
    assert_eq!(landed[0], same[0]);

    // With none in a second the stake goes back, however many were posted.
    g.wait(at(1000));
    let from = g.now.get();
    g.tap("carol", 2, row, 100, 0).assert_success();
    g.wait(from + PATIENCE - 1);
    g.run("owner", move || feed().push(PRICE, from, u64::MAX))
        .assert_success();
    g.wait(from + PATIENCE);
    let (landed, ended) = events(&g.land(vec![place(&g, "carol", 2, row)]));
    assert_eq!((landed, ended), (vec![], vec![(100, false)]));
}

/// A computer's clock may be set back. The time of the blocks stands still until it is past the last one again, and what is
/// posted by then has a time from before the tap.
#[test]
fn a_clock_that_is_set_back_makes_no_old_price_count() {
    let row = ROW_NOW + 2;
    for has_new in [true, false] {
        let g = Game::new();
        g.open(2);
        let start = g.now.get();
        g.push(PRICE);
        g.tap("alice", 2, row, 100, 0).assert_success();
        let tap = || vec![place(&g, "alice", 2, row)];
        let post = |seen: u64| g.run("owner", move || feed().push(PRICE + ROW, seen, u64::MAX));
        for block in 0..60 {
            g.next_block_alone();
            assert_eq!(
                post(start - 500 * MS).assert_abort_as::<FeedError>(),
                FeedError::TooLate
            );
            post(start + block).assert_success();
            g.next_block_alone();
            assert_eq!(events(&g.land(tap())), (vec![], vec![]));
        }
        g.wait(start + 700 * MS);
        post(if has_new { u64::MAX } else { start + 60 }).assert_success();
        g.next_block_alone();
        let (landed, ended) = events(&g.land(tap()));
        assert_eq!((landed.len(), ended.len()), (has_new as usize, 0));
        g.wait(start + PATIENCE);
        let (_, ended) = events(&g.land(tap()));
        assert_eq!(ended, if has_new { vec![] } else { vec![(100, false)] });
        g.next_block_alone();
        assert_eq!(g.balance("alice"), if has_new { FUND - 100 } else { FUND });
    }
}

/// The same tap in four games with the same prices. In time it ends the same, whoever decides it and in whatever order. When its
/// player and others also bet meanwhile, only what it pays more than it came at depends on the room that they leave. Decided too
/// late, it never pays more than what it came at.
#[test]
fn nothing_that_anyone_does_changes_a_tap_that_waits() {
    #[derive(Clone, Copy, PartialEq)]
    enum By {
        Keeper,
        Anyone,
        Meddlers,
        TooLate,
    }
    use By::*;
    let ends_with = |seed: u64| {
        let mut came = 0;
        let ends = [Keeper, Anyone, Meddlers, TooLate].map(|by| {
            let mut seed = seed;
            let mut roll = |n: u64| {
                seed = seed
                    .wrapping_mul(6364136223846793005)
                    .wrapping_add(1442695040888963407);
                (seed >> 33) % n
            };
            let g = Game::asking(80, 1);
            g.open(2);
            g.open(3);
            let i = 4 + roll(5);
            let (row, pays) = (ROW_NOW - 6 + i, g.board(2)[i as usize]);
            if pays == 0 {
                return None;
            }
            let first = g.tap("alice", 2, row, 97, pays * (78 + roll(3) as u32) / 100);
            first.assert_success();
            g.next_block_alone();
            came = g.tap_of("alice", 2, row).unwrap().waits[0].payout;
            assert_eq!(came, 97 * pays as i128 / 100, "as the board said");
            let start = g.now.get();
            let mut ended = None;
            let mut hear = |done: TransactResult| {
                if !done.is_success() || ended.is_some() {
                    return;
                }
                let (landed, back) = ends_of(&done, Some((&first, row)));
                // The first of several, which is the only one of 97.
                ended = if back.contains(&(97, false)) {
                    Some((0, false))
                } else {
                    landed.first().map(|payout| (*payout, true))
                };
            };
            let quick = roll(2) == 0;
            for step in 1..=40 {
                g.wait(start + step * 7 * MS + step / 30 * 200 * MS);
                if roll(3) == 0 {
                    g.push(PRICE + roll(9) * 5 - 20);
                }
                let what = [roll(8), roll(3), roll(9), roll(4)];
                if by == Anyone {
                    match what[0] {
                        0..3 => hear(g.settle("alice", 2, row)),
                        3 => hear(g.close(2)),
                        4 => hear(g.land(vec![place(&g, "alice", 3, row); 2])),
                        5 => hear(g.run("owner", || app().withdraw(1000))),
                        _ => hear(g.land(vec![place(&g, "alice", 2, row); 2])),
                    }
                }
                if by == Meddlers {
                    let name = PLAYERS[what[1] as usize];
                    let near = ROW_NOW - 4 + what[2];
                    match what[0] {
                        0 => hear(g.tap("alice", 2, row, 10 + what[2] as i128 * 300, 0)),
                        1 => hear(g.tap("alice", 2, near, 2000, 0)),
                        2 => hear(g.tap(name, 2, near, 1000, 0)),
                        3 => hear(g.settle("alice", 2, row)),
                        4 => hear(g.close(2)),
                        5 => hear(g.land(vec![place(&g, name, 2, near)])),
                        6 => hear(g.run("owner", || app().withdraw(1000))),
                        _ => hear(g.tap("alice", 3, row, 500, 0)),
                    }
                }
                if by != TooLate && (quick || by == Meddlers && what[3] == 0) {
                    hear(g.land(vec![place(&g, "alice", 2, row)]));
                }
            }
            g.wait(start + if by == TooLate { RAISED } else { RAISED - 1 });
            hear(g.land(vec![place(&g, "alice", 2, row)]));
            ended
        });
        (seed, came, ends)
    };
    let (mut rose, mut others, mut back) = (0, 0, 0);
    for (seed, came, ends) in side_by_side(&Vec::from_iter(1..=60), ends_with) {
        assert_eq!(ends[0], ends[1], "{seed}: whoever decides");
        match ends {
            [
                Some((plain, true)),
                _,
                Some((paid, true)),
                Some((late, true)),
            ] => {
                assert!(
                    (plain.min(came)..=plain).contains(&paid),
                    "{seed}: {came} {ends:?}"
                );
                assert_eq!(late, plain.min(came), "{seed}: {ends:?}");
                rose += (plain > came) as u32;
                others += (plain <= came) as u32;
            }
            [Some((_, false)), _, Some((_, false)), Some((_, false))] => back += 1,
            [None, None, None, None] => {}
            _ => panic!("{seed}: {ends:?}"),
        }
    }
    assert!(
        rose > 30 && others > 3 && back > 10,
        "{rose} {others} {back}"
    );
}

/// What a tap may win at its odds is there from the start: whatever its player or others tap next, it counts, and only what is new is refused.
#[test]
fn a_tap_that_was_taken_never_comes_back_for_want_of_room() {
    let g = Game::new();
    g.open(2);
    let row = ROW_NOW + 2;
    let pays = g.board(2)[8] as i128;
    let part = g.room(2).unwrap() / 4;
    let stake = part * 70 / (pays - 100);
    g.tap("alice", 2, row, stake, 0).assert_success();
    g.next_block_alone();
    // On the same box and on another.
    for row in [row, row + 1] {
        g.tap("alice", 2, row, stake, 0)
            .fails(TaplineError::StakeTooLarge);
    }
    for name in ["bob", "carol"] {
        g.tap(name, 2, row, stake * 9 / 10, 0).assert_success();
        g.next_block_alone();
    }
    // The odds rise by more than there is room for, so it pays all that fits.
    g.wait(g.now.get() + WAIT);
    g.push(PRICE - ROW);
    g.wait(g.now.get() + 1);
    let left = g.room(2).unwrap();
    let all = ["alice", "bob", "carol"].map(|name| place(&g, name, 2, row));
    let (landed, back) = events(&g.land(all.to_vec()));
    assert_eq!((landed.len(), back.len()), (3, 0));
    g.next_block_alone();
    let tap = g.tap_of("alice", 2, row).unwrap();
    assert!(tap.payout >= stake * pays / 100);
    assert!(g.room(2).unwrap() >= left / 4);
}

/// So many taps wait on one box at once, and the next is refused with nothing taken.
#[test]
fn a_box_has_an_end_of_taps_that_wait() {
    let g = Game::new();
    g.open(2);
    let row = ROW_NOW + 2;
    for _ in 0..WAITS {
        g.tap("alice", 2, row, 20, 0).assert_success();
        g.next_block_alone();
    }
    g.tap("alice", 2, row, 20, 0).fails(TaplineError::TooMany);
    g.next_block();
    let tap = g.tap_of("alice", 2, row).unwrap();
    assert_eq!((tap.stake, tap.waits.len()), (20 * WAITS as i128, 0));
    g.tap("alice", 2, row, 20, 0).assert_success();
}

/// What the board shows as not on sale isn't sold if it is too likely or too far off. What has become less likely than all that
/// is sold counts for the most that is.
#[test]
fn a_box_with_a_dash_never_brings_more_than_the_most_that_is_sold() {
    let g = Game::new();
    g.open(2);
    // Less than ten seconds ahead a box brings 50 times the stake at most, and until then twice that.
    g.wait(g.now.get() + MS);
    let line = g.line(g.column + 2, PRICE, 28);
    let (mut dashes, mut capped) = (0, 0);
    for (i, pays) in line.pays.iter().enumerate() {
        let row = line.row + i as u64;
        // All of them are more than one player may win.
        let name = PLAYERS[i % 3];
        let done = g.tap(name, 2, row, 10, 0);
        if *pays > 0 {
            done.assert_success();
            g.next_block_alone();
            let came = waiting(&g.tap_of(name, 2, row).unwrap());
            assert_eq!(came, [10, *pays as i128 / 10], "as the board says");
        } else if done.is_success() {
            g.next_block_alone();
            assert_eq!(waiting(&g.tap_of(name, 2, row).unwrap()), [10, 500]);
            capped += 1;
        } else {
            done.fails(TaplineError::NotOnSale);
            dashes += 1;
        }
    }
    assert!(dashes > 0 && capped > 0, "{dashes} {capped}");
}

/// The outermost row that is sold is one too far once the price moves away. It has only become less likely.
#[test]
fn a_tap_on_the_outermost_row_counts_when_the_price_moves_away() {
    let (row, starts) = (10 * UNIT, 12 * 3600 + 1345);
    let low = (6000 + 12) * row;
    let then = market(15 * UNIT);
    let price = then.price - row;
    let now = Market {
        price,
        low: price,
        high: price,
        then: [Some(price); 6],
        ..then
    };
    let sold = multiplier(&then, starts, 35_000, low, row, FITTED).unwrap();
    assert_eq!(multiplier(&now, starts, 34_950, low, row, FITTED), None);
    let lands = landing(&now, starts, 34_950, 35_000, low, row, FITTED).unwrap();
    assert!(lands >= sold && lands <= 10_000, "{sold} {lands}");

    let g = Game::new();
    g.open(2);
    let outermost = ROW_NOW + 12;
    g.tap("alice", 2, outermost, 10, 8000).assert_success();
    g.wait(g.now.get() + WAIT);
    g.push(PRICE - ROW);
    g.wait(g.now.get() + 1);
    g.tap("bob", 2, outermost, 10, 0)
        .fails(TaplineError::NotOnSale);
    let (landed, back) = events(&g.land(vec![place(&g, "alice", 2, outermost)]));
    assert_eq!((landed, back), (vec![1000], vec![]));
}

/// The board sells on while the markets are apart, for less. A tap counts with the mark of its own price, whatever comes after.
#[test]
fn odds_are_cut_while_the_markets_are_apart() {
    let g = Game::new();
    g.open(2);
    g.push(PRICE);
    g.wait(g.now.get() + 1);
    let usual = g.board(2);
    let apart = |price: u64| {
        let post =
            move || FlybyMomentsClient::new(&who("feed")).push_apart(price, u64::MAX, u64::MAX);
        g.run("owner", post).assert_success();
    };
    g.wait(g.now.get() + MS);
    apart(PRICE);
    g.wait(g.now.get() + 1);
    let less = g.board(2);
    let mut seen = 0;
    for (usual, less) in usual.iter().zip(&less) {
        if *usual > 120 && *less > 0 {
            assert!((usual * 90 / 100).abs_diff(*less) <= 2, "{usual} {less}");
            seen += 1;
        }
    }
    assert!(seen > 4, "{usual:?} {less:?}");

    let row = ROW_NOW + 2;
    let ends = [true, false].map(|is_apart| {
        g.wait(g.now.get() + MS);
        g.push(PRICE);
        g.wait(g.now.get() + 1);
        let had = g.tap_of("alice", 2, row).map_or(0, |tap| tap.payout);
        g.tap("alice", 2, row, 50, 0).assert_success();
        g.wait(g.now.get() + WAIT);
        if is_apart {
            apart(PRICE)
        } else {
            g.push(PRICE)
        }
        g.wait(g.now.get() + MS);
        if is_apart {
            g.push(PRICE)
        } else {
            apart(PRICE)
        }
        g.wait(g.now.get() + 1);
        g.land(vec![place(&g, "alice", 2, row)]).assert_success();
        g.wait(g.now.get() + 1);
        g.tap_of("alice", 2, row).unwrap().payout - had
    });
    assert!((ends[1] * 90 / 100).abs_diff(ends[0]) <= 4, "{ends:?}");
}

/// So many prices that the feed forgets all from before.
fn forget(g: &Game, price: u64, seen: u64) {
    for _ in 0..64 {
        let post = move || (0..65).for_each(|_| feed().push(price, seen, u64::MAX));
        g.wait(g.now.get() + 2 * MS);
        g.run("owner", post).assert_success();
    }
    g.wait(g.now.get() + 2 * MS);
}

/// A feed keeps some thousands of prices. Up to the last moment a tap counts at its own, and after that at its stake.
#[test]
fn a_tap_whose_price_is_gone_counts_at_its_stake() {
    let row = ROW_NOW + 2;
    for (more, is_known) in [(4093, true), (4094, false)] {
        let g = Game::new();
        g.open(2);
        let start = g.now.get();
        g.tap("alice", 2, row, 100, 0).assert_success();
        g.wait(start + WAIT);
        g.push(PRICE);
        g.wait(g.now.get() + 2 * MS);
        for from in (0..more).step_by(65) {
            let many = from..(from + 65).min(more);
            let post = move || many.for_each(|_| feed().push(PRICE + 1, u64::MAX, u64::MAX));
            g.wait(g.now.get() + 2 * MS);
            g.run("owner", post).assert_success();
        }
        g.wait(start + PATIENCE + 1);
        g.push(PRICE + 1);
        g.wait(start + PATIENCE + 2);
        let (landed, back) = events(&g.land(vec![place(&g, "alice", 2, row)]));
        assert_eq!((landed.len(), back.len()), (1, 0));
        assert_eq!(landed[0] > 100, is_known, "{landed:?}");
        g.next_block_alone();
        let totals = g.totals();
        assert_eq!((totals.owed, totals.back), (landed[0], 0));
    }
}

/// Whoever decides it and whenever, by when the prices since were posted and seen. Only a price that the feed forgot can't be
/// told from none.
#[test]
fn a_tap_that_no_price_came_for_in_time_gets_its_stake_back_whenever_it_is_decided() {
    let row = ROW_NOW + 2;
    let counts_after = |posted: &[(u64, u64)], many: Option<u64>, settles: bool| {
        let g = Game::new();
        g.open(2);
        let start = g.now.get();
        g.tap("alice", 2, row, 100, 0).assert_success();
        g.waiting.take();
        for (at, seen) in posted {
            let seen = start + seen;
            g.wait(start + at);
            g.run("owner", move || feed().push(PRICE, seen, u64::MAX))
                .assert_success();
        }
        g.wait(g.now.get().max(start + PATIENCE) + 1);
        if let Some(seen) = many {
            forget(&g, PRICE, start.saturating_add(seen));
        }
        let done = if settles {
            g.settle("alice", 2, row)
        } else {
            g.land(vec![place(&g, "alice", 2, row)])
        };
        let (landed, ended) = events(&done);
        assert_eq!(landed.len() + ended.len(), 1);
        if landed.is_empty() {
            assert_eq!(ended, [(100, false)]);
        }
        g.next_block_alone();
        assert_eq!(g.totals().owed, landed.iter().sum::<i128>());
        landed.first().copied()
    };
    let later = (PATIENCE + 100 * MS, PATIENCE + 100 * MS);
    for settles in [false, true] {
        for (at, seen, counts) in [
            // Of offers from before what the tap waits for, posted in time and too late.
            (PATIENCE - 1, WAIT - 1, false),
            (PATIENCE, WAIT - 1, false),
            // Of newer ones, posted in time and too late.
            (WAIT, WAIT, true),
            (PATIENCE - 1, WAIT, true),
            (PATIENCE, WAIT, false),
            (PATIENCE, PATIENCE, false),
        ] {
            let [now, then] = [&[(at, seen)][..], &[(at, seen), later]]
                .map(|posted| counts_after(posted, None, settles));
            assert_eq!(now, then, "{at} {seen}");
            assert_eq!(now.is_some_and(|payout| payout > 100), counts);
            assert_eq!(now.is_some(), counts);
        }
        // However many too old ones came, none is forgotten that would count.
        assert_eq!(counts_after(&[], Some(WAIT - 1), settles), None);
        assert_eq!(
            counts_after(&[(WAIT, WAIT)], Some(u64::MAX), settles),
            Some(100)
        );
        assert_eq!(counts_after(&[], Some(u64::MAX), settles), Some(100));
    }
}

/// Else a player would have the hits decided and wait with the others until the feed forgot them.
#[test]
fn a_tap_that_waits_never_brings_more_than_one_that_is_decided_at_once() {
    let (mut hits, mut misses, mut returned) = (0, 0, 0);
    let boxes: Vec<_> = {
        let g = Game::new();
        g.open(2);
        let rows = (ROW_NOW - 6..).zip(g.board(2));
        rows.filter(|(_, pays)| *pays > 0).collect()
    };
    // The odds after the tap: as before, risen above the price and fallen below it, and with no price in time. Then the line
    // goes up or down, a row each second.
    for (after, is_late, goes) in [(0, false, 1), (-1, false, -1), (0, true, 1)] {
        let by = |rows: i64| PRICE.wrapping_add_signed(rows * ROW as i64);
        let brought = [false, true].map(|waits| {
            let g = Game::new();
            g.open(2);
            let start = g.now.get();
            for (i, (row, pays)) in boxes.iter().enumerate() {
                // Each asks for as much as it can, so that some stakes come back.
                g.tap(PLAYERS[i % 3], 2, *row, 20, pays * KEPT_ODDS / 100)
                    .assert_success();
                g.next_block_alone();
            }
            g.waiting.take();
            let all = boxes.iter().enumerate();
            let all: Vec<_> = all
                .map(|(i, (row, _))| place(&g, PLAYERS[i % 3], 2, *row))
                .collect();
            g.wait(start + if is_late { PATIENCE } else { WAIT });
            g.push(by(after));
            g.wait(start + PATIENCE + MS);
            g.push(by(after));
            g.wait(start + PATIENCE + 2 * MS);
            if !waits {
                g.land(all.clone()).assert_success();
            }
            for second in 0..=COLUMN as i64 {
                g.price(10_200 + second * 1000, by(goes * second));
            }
            g.price(16_000, by(goes * 5));
            if waits {
                forget(&g, by(goes * 5), u64::MAX);
                g.land(all).assert_success();
            }
            g.next_block_alone();
            let ends = boxes.iter().enumerate().map(|(i, (row, _))| {
                let name = PLAYERS[i % 3];
                let had = g.balance(name);
                // One whose stake came back is no longer there.
                if g.tap_of(name, 2, *row).is_none() {
                    return 20;
                }
                g.settle(name, 2, *row).assert_success();
                g.next_block_alone();
                g.balance(name) - had
            });
            ends.collect::<Vec<_>>()
        });
        for (soon, late) in brought[0].iter().zip(&brought[1]) {
            assert!(late <= soon, "{after} {is_late} {goes}: {brought:?}");
            match (soon, late) {
                (0, _) => misses += 1,
                (20, _) => returned += 1,
                _ => hits += 1,
            }
        }
    }
    assert!(
        hits > 3 && misses > 5 && returned > 10,
        "{hits} {misses} {returned}"
    );
}

/// What a player may win in a column is no longer known once they tap in the one that comes eight later. Taps that waited for
/// that count for no more than was set aside for them.
#[test]
fn taps_that_wait_for_a_later_column_bring_no_more() {
    let row = ROW_NOW + 2;
    let brought = [false, true].map(|waits| {
        let g = Game::new();
        g.open(2);
        let (pays, room) = (g.board(2)[8] as i128, g.room(2).unwrap());
        let stake = room * 5 / (pays - 100);
        for _ in 0..3 {
            g.tap("alice", 2, row, stake, 0).assert_success();
            g.next_block_alone();
        }
        g.waiting.take();
        g.wait(g.now.get() + WAIT);
        g.push(PRICE - 2 * ROW);
        g.wait(g.now.get() + MS);
        let land = || {
            let landed = events(&g.land(vec![place(&g, "alice", 2, row)])).0;
            assert_eq!(landed.len(), 3);
            g.next_block_alone();
            landed[2] - 3 * stake
        };
        let soon = (!waits).then(land);
        for second in 1..=10 {
            g.price(second * 1000 + 100, PRICE);
        }
        g.open(10);
        g.tap("alice", 10, row, 100, 0).assert_success();
        g.next_block_alone();
        let won = soon.unwrap_or_else(land);
        assert!(won <= room / 4, "{won} of {room}");
        (3 * (stake * pays / 100 - stake), won)
    });
    let [(came, soon), (_, late)] = brought;
    assert!(came < soon && late == came, "{brought:?}");
}

/// Its odds rose. Decided in time it pays more, as its column has room for that. Decided once its column has started, it pays
/// what it came at.
#[test]
fn a_tap_pays_the_same_in_whatever_order_all_is_called() {
    let row = ROW_NOW + 1;
    let orders = [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 2],
        [1, 2, 0],
        [2, 0, 1],
        [2, 1, 0],
    ];
    let pays = |is_late: bool, shares: bool, order: [u8; 3]| {
        let g = Game::new();
        g.open(2);
        for second in 1..=8 {
            g.price(second * 1000, PRICE);
        }
        g.price(8700, PRICE);
        g.wait(g.now.get() + 200 * MS);
        let start = g.now.get();
        let shown = g.board(2)[7] as i128;
        g.tap("alice", 2, row, 100, 0).assert_success();
        g.waiting.take();
        g.next_block_alone();
        let came = g.tap_of("alice", 2, row).unwrap().waits[0].payout;
        assert_eq!(came, shown);
        g.wait(start + WAIT);
        g.push(PRICE - ROW);
        // Twice, as what comes too early can be called again.
        let call_all = || {
            for call in [order, order].concat() {
                match call {
                    0 => g.land(vec![place(&g, "alice", 2, row)]),
                    1 => g.close(2),
                    _ => g.settle("alice", 2, row),
                };
                if !shares {
                    g.next_block_alone();
                }
            }
        };
        if !is_late {
            g.wait(start + 2 * WAIT);
            call_all();
        }
        g.wait(start + PATIENCE + 200 * MS);
        call_all();
        g.next_block_alone();
        // In one block the close may not see yet that the tap was decided.
        g.close(2);
        g.next_block_alone();
        assert_eq!(
            g.room(2),
            None,
            "{order:?}: it closes once that tap is decided"
        );
        g.hold(2, row * ROW);
        g.next_block_alone();
        g.settle("alice", 2, row);
        g.next_block_alone();
        (came, g.balance("alice") - FUND + 100)
    };
    let [in_time, late] = [false, true].map(|is_late| {
        let all = [false, true].map(|shares| orders.map(|order| (shares, order)));
        let all = side_by_side(&all.concat(), |(shares, order)| {
            pays(is_late, shares, order)
        });
        assert!(all.iter().all(|one| *one == all[0]), "{is_late}: {all:?}");
        all[0]
    });
    assert!(in_time.1 > in_time.0, "{in_time:?}");
    assert_eq!(late, (in_time.0, in_time.0));
}

/// If nobody decides a tap, the pool still has its room back after an hour. The tap counts then as well.
#[test]
fn a_column_is_held_open_for_an_hour_at_most() {
    let row = ROW_NOW + 2;
    let g = Game::new();
    g.open(2);
    g.tap("alice", 2, row, 100, 0).assert_success();
    g.waiting.take();
    let start = g.now.get();
    g.wait(start + WAIT);
    g.push(PRICE);
    let ends = (g.column + 2) * COLUMN * SECOND + 3600 * SECOND;
    g.wait(ends - 1);
    g.close(2).fails(TaplineError::TooEarly);
    g.wait(ends);
    g.close(2).assert_success();
    g.next_block_alone();
    let (landed, back) = events(&g.land(vec![place(&g, "alice", 2, row)]));
    assert_eq!((landed.len(), back.len()), (1, 0));
    g.next_block_alone();
    let owed = g.totals().owed;
    assert_eq!((owed, g.free()), (landed[0], g.balance("tapline") - owed));
}

/// Each tap on a square counts at its own odds, and one that does not count leaves the others as they are.
#[test]
fn a_tap_adds_to_what_its_player_has_there() {
    let g = Game::new();
    g.open(2);
    let row = ROW_NOW + 2;
    let pays = || g.board(2)[8] as i128;
    let mut payout = pays();
    g.tap("alice", 2, row, 100, 0).assert_success();
    g.next_block();
    g.push(PRICE + ROW / 2);
    g.next_block();
    payout += 2 * pays();
    assert!(payout != 3 * pays());
    g.tap("alice", 2, row, 200, 0).assert_success();
    g.next_block();
    let both = g.tap_of("alice", 2, row).unwrap();
    assert_eq!(
        (both.stake, both.payout, waiting(&both)[0]),
        (300, payout, 0)
    );
    let held = || g.said.of(who("token"), who("tapline"), who("alice"));
    assert_eq!(held(), 300);

    // If the odds fall before a third counts, only its own stake comes back.
    let more = place(&g, "alice", 2, row);
    let least = pays() as u32 * KEPT_ODDS / 100;
    g.tap("alice", 2, row, 50, least).assert_success();
    g.next_block_alone();
    let wait = || waiting(&g.tap_of("alice", 2, row).unwrap())[0];
    assert_eq!((wait(), held()), (50, 350));
    // A fourth has its own odds and its own time.
    g.wait(g.now.get() + WAIT / 2);
    g.tap("alice", 2, row, 60, 0).assert_success();
    g.wait(g.now.get() + WAIT / 2);
    g.push(PRICE + ROW + ROW / 2);
    g.next_block_alone();
    assert_eq!(events(&g.land(vec![more])), (vec![], vec![(50, false)]));
    g.next_block_alone();
    assert_eq!((wait(), held()), (60, 360));

    // Nor does the fourth if no price comes in time.
    g.wait(g.now.get() + PATIENCE - WAIT / 2);
    assert_eq!(events(&g.settle("alice", 2, row)).1, vec![(60, false)]);
    g.next_block_alone();
    assert_eq!((g.tap_of("alice", 2, row), held()), (Some(both), 300));
    // They never were bets.
    let totals = g.totals();
    assert_eq!((totals.back, g.balance("alice")), (110, FUND - 300));
    assert_eq!((totals.taps, totals.staked, totals.paid), (0, 0, 0));
    assert_eq!(totals.owed, payout);

    g.hold(2, PRICE + 2 * ROW);
    let paid = g.settle("alice", 2, row);
    assert_eq!(events(&paid).1, vec![(payout, true)]);
    g.next_block();
    assert_eq!((g.balance("alice"), held()), (FUND - 300 + payout, 0));
    assert_eq!(
        g.balance("tapline"),
        g.free() + g.rooms(2).unwrap().iter().sum::<i128>()
    );
}

/// Each of a player's quick taps on a square counts by a price of its own.
#[test]
fn quick_taps_on_a_square_all_count() {
    let g = Game::new();
    g.open(2);
    let row = ROW_NOW + 2;
    let square = vec![place(&g, "alice", 2, row)];
    let start = g.now.get();
    let mut paid = vec![];
    for n in 0..3 {
        g.wait(start + n * 20 * MS);
        g.tap("alice", 2, row, 20, 0).assert_success();
    }
    for n in 0..3 {
        g.wait(start + n * 20 * MS + WAIT);
        g.push(PRICE + n * 2);
        g.wait(g.now.get() + 1);
        let pays = g.board(2)[8] as i128;
        paid.push(pays * 20 / 100 + paid.last().unwrap_or(&0));
        assert_eq!(events(&g.land(square.clone())).0, vec![paid[n as usize]]);
        g.next_block_alone();
    }
    assert!(paid[0] != paid[1] - paid[0]);
}

/// All of a player's taps on a square pay no more than the market's most, also if the odds rise while one waits.
#[test]
fn one_square_pays_no_more_than_the_most() {
    let most = 1000;
    let g = Game::paying(0, 1, most);
    g.open(2);
    let row = ROW_NOW + 2;
    let pays = || g.board(2)[8] as i128;
    let half = 500 * 100 / pays();
    g.tap("alice", 2, row, 2 * half + 10, 0)
        .fails(TaplineError::BetTooLarge);
    g.tap("alice", 2, row, half, 0).assert_success();
    g.next_block();
    g.tap("alice", 2, row, half + 10, 0)
        .fails(TaplineError::BetTooLarge);
    let before = pays();
    g.tap("alice", 2, row, half, before as u32 * KEPT_ODDS / 100)
        .assert_success();
    g.tap("bob", 2, row, 2 * half, 0).assert_success();
    g.next_block_alone();
    g.wait(g.now.get() + WAIT);
    g.push(PRICE - 3);
    g.wait(g.now.get() + 1);
    assert!(pays() > before);
    g.next_block();
    for name in ["alice", "bob"] {
        let tap = g.tap_of(name, 2, row).unwrap();
        assert_eq!((tap.stake, tap.payout), (2 * half, most), "{name}");
    }
    g.tap("alice", 2, row, 10, 0)
        .fails(TaplineError::BetTooLarge);
}

/// What taps that landed may win, and what others got back and whether they counted.
/// What landed pays, and what went back or was settled got.
type Ends = (Vec<i128>, Vec<(i128, bool)>);

fn events(done: &TransactResult) -> Ends {
    done.assert_success();
    ends_of(done, None)
}

/// Of one box and of whoever made `tap` alone, if that is given.
fn ends_of(done: &TransactResult, of: Option<(&TransactResult, u64)>) -> Ends {
    let app = who("tapline");
    let landed = done.filter_events::<LandEvent>(&app);
    let ended = done.filter_events::<SettleEvent>(&app);
    let wanted = of.map(|(tap, row)| {
        let taps = tap.filter_events::<TapEvent>(&app);
        (taps[0].topic(1).copied(), row)
    });
    (
        landed
            .iter()
            .filter(|e| wanted.is_none_or(|w| w == (e.topic(1).copied(), e.payload().row)))
            .map(|e| e.payload().payout)
            .collect(),
        ended
            .iter()
            .filter(|e| wanted.is_none_or(|w| w == (e.topic(1).copied(), e.payload().row)))
            .map(|e| (e.payload().paid, e.payload().counted))
            .collect(),
    )
}

/// Whoever decides it, the stake comes back once a second went by without a price, and not before. Its column stays open as long.
#[test]
fn a_tap_that_no_price_comes_for_gets_its_stake_back() {
    let row = ROW_NOW + 2;
    for settles in [false, true] {
        let g = Game::new();
        g.open(2);
        for second in 1..=9 {
            g.price(second * 1000, PRICE);
        }
        let start = g.now.get();
        let decide = || {
            if settles {
                g.settle("alice", 2, row)
            } else {
                g.land(vec![place(&g, "alice", 2, row)])
            }
        };
        g.tap("alice", 2, row, 20, 0).assert_success();
        g.wait(start + PATIENCE - 1);
        g.settle("alice", 2, row).fails(TaplineError::TooEarly);
        g.close(2).fails(TaplineError::TooEarly);
        assert_eq!(
            events(&g.land(vec![place(&g, "alice", 2, row)])),
            (vec![], vec![])
        );
        // This one comes too late.
        g.wait(start + PATIENCE);
        g.push(PRICE + 2 * ROW);
        g.wait(start + PATIENCE + 1);
        g.close(2).fails(TaplineError::TooEarly);
        assert_eq!(events(&decide()), (vec![], vec![(20, false)]));
        g.next_block_alone();
        g.close(2).assert_success();
        g.next_block_alone();
        assert_eq!(
            (g.tap_of("alice", 2, row), g.balance("alice")),
            (None, FUND)
        );
        assert_eq!((g.totals().owed, g.balance("tapline")), (0, FUND));
        assert_eq!(g.free(), FUND);
    }
}

/// More towards where the price just went and on weekends, nothing on a square that always wins, and never less than without.
#[test]
fn the_margin_is_where_the_danger_is() {
    let row = 5 * UNIT;
    // Noon on a Thursday, and on the Saturday after.
    let [weekday, weekend] = [0, 2].map(|day| day * 86_400 + 12 * 3600 + 1345);
    let rested = market(5 * UNIT);
    let then = |away: i64| {
        let mut then = rested.then;
        then[0] = Some(rested.price.saturating_add_signed(away));
        Market { then, ..rested }
    };
    let cost = |market: &Market, starts, away: u64, extra| {
        let pays = |extra| {
            multiplier(
                market,
                starts,
                9000,
                (12_000 + away) * row,
                row,
                asks(extra),
            )
            .unwrap() as f64
        };
        pays(0) / pays(extra) - 1.0
    };
    let still = cost(&rested, weekday, 3, 80);
    assert!((0.06..0.082).contains(&still), "{still}");
    let up = cost(&then(-(5 * UNIT as i64)), weekday, 3, 80);
    assert!((0.22..0.29).contains(&up), "{up}");
    let half = cost(&then(-(5 * UNIT as i64) / 4), weekday, 3, 80);
    assert!(
        still + 0.05 < half && half + 0.05 < up,
        "{still} {half} {up}"
    );
    let away = cost(&then(5 * UNIT as i64), weekday, 3, 80);
    assert!((away - still).abs() < 0.015, "{away} {still}");
    let saturday = cost(&rested, weekend, 3, 80);
    assert!((0.10..0.132).contains(&saturday), "{saturday}");
    // The nearer to certain, the less.
    assert!(cost(&rested, weekday, 1, 80) < still);
}

/// The most that a call may take here. The gateway gives it 25 million, `CALL_GAS` in `sdk/src/engine.ts`.
const MOST_GAS: u64 = 15_000_000;
/// As many boxes as the keeper has one call decide, `MOST_LANDED` in `keeper/keeper.ts`.
const MOST_LANDED: usize = 12;

fn gas_for<R>(call: impl FnOnce() -> R) -> u64 {
    let before = gas_remaining();
    call();
    before - gas_remaining()
}

/// `BUILT=1 cargo test -p tapline fits_into_its_gas -- --nocapture` measures what was built last.
#[test]
fn each_of_the_largest_calls_fits_into_its_gas() {
    largest_calls_fit(62);
}

#[test]
fn deciding_taps_whose_prices_are_gone_fits_into_its_gas() {
    largest_calls_fit(64);
}

fn largest_calls_fit(many: usize) {
    let g = Game::new();
    // As many taps as may wait on each box, each to count at a price of its own.
    let mut places = vec![];
    for ahead in 2..=5 {
        g.open(ahead);
        for (row, pays) in (ROW_NOW - 6..).zip(g.board(ahead)) {
            if (110..2500).contains(&pays) && places.len() < MOST_LANDED {
                places.push((ahead, row));
            }
        }
    }
    assert_eq!(places.len(), MOST_LANDED);
    let gas = |call: TransactResult| call.assert_return_as::<u64>();
    let mut tap = 0;
    let start = g.now.get();
    for n in 0..WAITS as u64 {
        g.wait(start + n * MS);
        for (i, (ahead, row)) in places.iter().enumerate() {
            let (column, row) = (g.column + ahead, *row);
            let tapped = g.run(PLAYERS[i % 3], move || {
                gas_for(|| app().tap(column, row, 10, 0))
            });
            tap = tap.max(gas(tapped));
            g.next_block_alone();
        }
    }
    for n in 0..WAITS as u64 {
        g.wait(start + WAIT + n * MS);
        g.push(PRICE + n);
    }
    // Their prices are nearly the oldest that the feed still has, or it has forgotten them.
    for _ in 0..many {
        let post = || (0..65).for_each(|n| feed().push(PRICE + n % 2, u64::MAX, u64::MAX));
        g.wait(g.now.get() + MS);
        g.run("owner", post).assert_success();
    }
    g.wait(g.now.get() + MS);

    let at = start + WAIT;
    let first = gas(g.run("anyone", move || {
        gas_for(|| FlybyMomentsClient::new(&who("feed")).first(at))
    }));
    let column = g.column;
    let board = gas(g.run("anyone", move || {
        gas_for(|| app().board(column + 1, COLUMNS as u32, PRICE, 28))
    }));
    let all = places.iter().enumerate();
    let all = all.map(|(i, (ahead, row))| place(&g, PLAYERS[i % 3], *ahead, *row));
    let all: Vec<_> = all.collect();
    g.wait(start + PATIENCE + SECOND / 10);
    let landed = g.run("anyone", move || gas_for(|| app().land(all)));
    let ends = events(&landed);
    assert_eq!(ends.0.len() + ends.1.len(), MOST_LANDED * WAITS);
    let land = gas(landed);

    let (ahead, row) = places[0];
    g.hold(ahead, row * ROW);
    let paid = g.run("anyone", move || {
        gas_for(|| app().settle(column + ahead, row, &who(PLAYERS[0])))
    });
    assert_eq!(events(&paid).1.len(), 1);
    let settle = gas(paid);
    let close = gas(g.run("anyone", move || gas_for(|| app().close(column + ahead))));
    println!(
        "gas: {first} for a price, {board} for a board, {tap} for a tap, {land} to decide, {settle} to pay, {close} to close"
    );
    for gas in [first, board, tap, land, settle, close] {
        assert!(gas < MOST_GAS, "{gas}");
    }
}
