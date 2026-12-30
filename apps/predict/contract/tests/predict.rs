use ::predict::*;
use flyby_engine::*;
use flyby_token::ERC20Client;
use thruput_sdk::stats::gas_remaining;
use thruput_sdk::*;

#[path = "../../../../engine/testapp/holds.rs"]
mod holds;
use holds::Holds;

const HOME: StellarAddress = StellarAddress::Contract([7; 32]);
const XLM: StellarAddress = StellarAddress::Contract([8; 32]);
/// Stakes in these tests count in the smallest one there is, 1 XLM.
const ONE: i128 = 10_000_000;
const FUND: i128 = 1000;
/// Everyone who has `FUND` when a test starts. The house puts all of it into the bank.
const PEOPLE: [&str; 4] = ["alice", "bob", "carol", "house"];
/// Deliveries number everything that arrives, so the market is the fifth.
const ID: u64 = 5;

/// In whole XLM, as a win pays a part of one.
fn xlm(amount: i128) -> f64 {
    amount as f64 / ONE as f64
}

fn who(name: &str) -> ContractAddress {
    ContractAddress::named(name)
}

fn port() -> FlybyPortClient {
    FlybyPortClient::new(&who("port"))
}

fn token() -> ERC20Client {
    ERC20Client::new(&who("token"))
}

fn feed() -> FlybyFeedClient {
    FlybyFeedClient::new(&who("feed"))
}

fn game() -> PredictClient {
    PredictClient::new(&who("predict"))
}

struct Game {
    env: TestEnvironmentHandle,
    start: u64,
    said: Holds,
}

impl Game {
    /// The market is here from 0 ms on, a whole second, with a bank of 1,000 and a price of 500.
    fn new() -> Self {
        Self::funded(TestEnvironment::no_cost(), 0)
    }

    /// The same, with this much for the market's contract to pay its storage from.
    fn funded(env: TestEnvironmentHandle, tokens: i64) -> Self {
        let g = Self::without_bank(env, tokens);
        g.run("house", || game().fund(FUND * ONE)).assert_success();
        g.push(500);
        g.env.advance_block();
        g
    }

    fn without_bank(env: TestEnvironmentHandle, tokens: i64) -> Self {
        if std::env::var("BUILT").is_ok() {
            // What is shipped, with the gas and the memory that it takes.
            for (file, at) in [
                ("flyby_port", "port"),
                ("flyby_token", "token"),
                ("flyby_tasks", "tasks"),
                ("flyby_feed", "feed"),
                ("predict", "predict"),
            ] {
                let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../contracts/engine");
                let contract = load_rv32_contract(format!("{folder}/{file}.rv32a"));
                env.setup_create_contract(&contract);
                env.setup_create_deployment(&who(at), &contract);
            }
        } else {
            flyby_port::register_mock_contract(&env).deploy_contract_to(&who("port"));
            flyby_token::register_mock_contract(&env).deploy_contract_to(&who("token"));
            flyby_tasks::register_mock_contract(&env).deploy_contract_to(&who("tasks"));
            flyby_feed::register_mock_contract(&env).deploy_contract_to(&who("feed"));
            ::predict::register_mock_contract(&env).deploy_contract_to(&who("predict"));
        }
        for name in ["operator", "port", "token", "tasks", "feed"]
            .into_iter()
            .chain(PEOPLE)
        {
            env.setup_grant_storage_tokens(&who(name), 1_000_000_000);
        }
        // Not by the real clock, as a busy machine is slow.
        env.set_block_time_step(Some(TimeSpan::new(1_000_000)));
        env.setup_grant_storage_tokens(&who("predict"), tokens);
        let mut g = Game {
            env,
            start: 0,
            said: Holds::default(),
        };
        g.run("operator", || {
            port().initialize(&who("operator"));
            token().initialize(&who("port"));
            feed().initialize(&who("operator"));
            game().initialize(&config());
        })
        .assert_success();
        g.env.advance_block();
        g.run("operator", || port().add_token(&XLM, &who("token")))
            .assert_success();
        g.env.advance_block();
        for (n, name) in PEOPLE.into_iter().enumerate() {
            g.run("operator", move || {
                port().credit(n as u64 + 1, &XLM, &who(name), FUND * ONE)
            })
            .assert_success();
            g.env.advance_block();
            g.run(name, || {
                token().adjust_allowance(&who("predict"), 100 * FUND * ONE)
            })
            .assert_success();
        }
        let now = g
            .run("operator", get_block_timepoint)
            .assert_return_as::<TimePoint>();
        g.start = (*now / 10_000_000_000 + 1) * 10_000_000_000;
        g.at(0);
        g.receive(ID).assert_success();
        g.env.advance_block();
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

    fn at(&self, ms: u64) {
        self.env
            .advance_block_at(TimePoint::new(self.start + ms * 1_000_000));
    }

    /// What the market says it has for them.
    fn kept_for(&self, name: &str) -> i128 {
        self.said.of(who("token"), who("predict"), who(name)) / ONE
    }

    fn balance(&self, name: &str) -> f64 {
        let name = who(name);
        xlm(self
            .run("operator", move || token().get_balance_of(&name))
            .assert_return_as())
    }

    fn receive(&self, arrival: u64) -> TransactResult {
        self.lend(arrival, HOME, Vec::new())
    }

    fn lend(&self, arrival: u64, app: StellarAddress, state: Vec<u8>) -> TransactResult {
        self.run("operator", move || {
            let empty: [u8; 0] = [];
            port().receive(
                arrival,
                &who("predict"),
                &app,
                b"market".as_slice().try_into().unwrap(),
                state.as_slice().try_into().unwrap(),
                empty.as_slice().try_into().unwrap(),
            )
        })
    }

    fn release(&self, id: u64) -> TransactResult {
        self.run("operator", move || {
            FlybyAppClient::new(&who("predict")).flyby_release(id)
        })
    }

    fn push(&self, price: u64) {
        self.run("operator", move || feed().push(price, 0, u64::MAX))
            .assert_success();
    }

    /// A price at this time, and then the next block, which sees it.
    fn price(&self, ms: u64, price: u64) {
        self.at(ms);
        self.push(price);
        self.env.advance_block();
    }

    fn try_bet(&self, name: &str, up: bool, amount: i128) -> TransactResult {
        self.run(name, move || game().bet(up, amount * ONE))
    }

    /// A bet that has no start price yet.
    fn place(&self, name: &str, up: bool, amount: i128) -> Bet {
        let bet = self.try_bet(name, up, amount).assert_return_as();
        self.env.advance_block();
        bet
    }

    /// Starts these bets at the price there is, posted once more, as soon as the last one can.
    fn begin(&self, bets: &[Bet]) -> Vec<Bet> {
        let quote: Option<Quote> = self.run("operator", || feed().quote()).assert_return_as();
        let last = bets.last().unwrap().since - self.start / 1_000_000;
        self.price(last + START_MS - 1, quote.unwrap().price);
        let begun = bets.iter().map(|bet| {
            let started = self.try_start(bet);
            let events = started.filter_events::<BetEvent>(&who("predict"));
            events[0].payload().bet
        });
        let begun = begun.collect();
        self.env.advance_block();
        begun
    }

    fn bet(&self, name: &str, up: bool, amount: i128) -> Bet {
        self.begin(&[self.place(name, up, amount)])[0]
    }

    /// Anyone can run this timer too.
    fn try_start(&self, bet: &Bet) -> TransactResult {
        let tag = bet.id | 1 << 63;
        self.run("carol", move || {
            FlybyTasksClient::new(&who("tasks")).run(&who("predict"), tag)
        })
    }

    /// When a bet ends, in this test's time.
    fn end_of(&self, bet: &Bet) -> u64 {
        bet.ends - self.start / 1_000_000
    }

    /// The timer comes in the first block that it can, with this as the newest price.
    fn end(&self, bet: &Bet, price: u64) -> TransactResult {
        self.price(self.end_of(bet) - 1, price);
        self.tick(bet)
    }

    /// Anyone can run the timer.
    fn try_tick(&self, bet: &Bet) -> TransactResult {
        let id = bet.id;
        self.run("carol", move || {
            FlybyTasksClient::new(&who("tasks")).run(&who("predict"), id)
        })
    }

    fn tick(&self, bet: &Bet) -> TransactResult {
        let ticked = self.try_tick(bet);
        self.env.advance_block();
        ticked
    }

    fn try_settle(&self, bet: &Bet) -> TransactResult {
        let id = bet.id;
        self.run("carol", move || game().settle(id))
    }

    fn settle(&self, bet: &Bet) -> TransactResult {
        let settled = self.try_settle(bet);
        self.env.advance_block();
        settled
    }

    fn task(&self, bet: &Bet) -> Option<Task> {
        let id = bet.id;
        self.run("operator", move || {
            FlybyTasksClient::new(&who("tasks")).task(&who("predict"), id)
        })
        .assert_return_as()
    }

    fn look(&self, name: &str) -> Look {
        self.look_after(name, 0)
    }

    fn look_after(&self, name: &str, after: u64) -> Look {
        let name = who(name);
        self.run("operator", move || game().look(&name, after))
            .assert_return_as()
    }

    fn bank(&self) -> f64 {
        xlm(self.run("operator", || game().bank()).assert_return_as())
    }
}

fn config() -> Config {
    Config {
        port: Address::new(who("port")),
        home: HOME,
        tasks: Address::new(who("tasks")),
        token: Address::new(who("token")),
        feed: Address::new(who("feed")),
    }
}

fn fails(result: TransactResult, with: PredictError) {
    assert_eq!(result.assert_abort_as::<PredictError>(), with);
}

/// The bets that a call settled, with the price at the end and what was paid.
fn ends_in(result: &TransactResult) -> Vec<(Bet, u64, i128)> {
    let events = result.filter_events::<SettleEvent>(&who("predict"));
    events
        .iter()
        .map(|e| (e.payload().bet, e.payload().end, e.payload().paid))
        .collect()
}

/// Of these, the price and what was paid.
fn settled(result: &TransactResult) -> Vec<(u64, f64)> {
    let ends = ends_in(result).into_iter();
    ends.map(|(_, end, paid)| (end, xlm(paid))).collect()
}

/// What is told to Stellar.
#[derive(Debug, PartialEq)]
struct Told {
    /// How many bets ended, were won and were lost.
    counts: [u64; 3],
    /// What the market holds and has set aside.
    money: [f64; 2],
    /// Newest first: the id, when it ended, both prices, the stake and the side.
    bets: Vec<([u64; 4], i128, u8)>,
}

fn told(result: &TransactResult) -> Vec<Told> {
    let read = |state: &[u8]| {
        assert_eq!(state.len(), STATE);
        let number = |at: usize| u64::from_be_bytes(state[at..at + 8].try_into().unwrap());
        let amount = |at: usize| i128::from_be_bytes(state[at..at + 16].try_into().unwrap());
        let bets = (0..KEPT)
            .map(|i| 56 + i * 49)
            .take_while(|at| number(*at) > 0);
        Told {
            counts: [0, 8, 16].map(number),
            money: [24, 40].map(|at| xlm(amount(at))),
            bets: bets
                .map(|at| {
                    let numbers = [0, 8, 16, 24].map(|i| number(at + i));
                    (numbers, amount(at + 32) / ONE, state[at + 48])
                })
                .collect(),
        }
    };
    let sent = result.filter_events::<CommitEvent>(&who("port"));
    // The contract on Stellar gets the same to check, but for one that goes home, which it checks as it arrives.
    let checks = result.filter_events::<ActionEvent>(&who("port"));
    let to_check = sent.iter().filter(|e| !e.payload().release);
    assert_eq!(checks.len(), to_check.clone().count());
    for (check, sent) in checks.iter().zip(to_check) {
        let (check, sent) = (check.payload(), sent.payload());
        assert_eq!((check.app, check.contract), (sent.app, HOME));
        assert_eq!(check.data.as_slice(), sent.state.as_slice());
    }
    sent.iter()
        .map(|e| read(e.payload().state.as_slice()))
        .collect()
}

#[test]
fn whoever_is_right_gets_nearly_twice_the_stake_at_the_moment_it_ends() {
    for (up, end, paid) in [
        (true, 501, 19.5),
        (true, 499, 0.0),
        (false, 499, 19.5),
        (false, 501, 0.0),
        (true, 500, 10.0),
        (false, 500, 10.0),
    ] {
        let g = Game::new();
        g.price(1234, 500);
        let bet = g.bet("alice", up, 10);
        assert_eq!((bet.player, bet.up), (who("alice"), up));
        assert_eq!((bet.stake, bet.start), (10 * ONE, 500));
        assert_eq!((g.end_of(&bet), bet.ends - bet.since), (11_235, RUN_MS));
        assert_eq!(g.look("alice").bets, [bet]);
        assert_eq!((g.balance("alice"), g.bank()), (990.0, 990.0));
        assert_eq!(g.balance("predict"), 1010.0);
        // What the price does in between decides nothing.
        g.price(6000, 900);
        g.price(8000, 100);
        assert_eq!(settled(&g.end(&bet, end)), [(end, paid)]);
        assert_eq!(g.balance("alice"), 990.0 + paid);
        let left = 1010.0 - paid;
        assert_eq!((g.bank(), g.balance("predict")), (left, left));
        assert_eq!(g.look("alice").bets, []);
    }
}

/// Who saw a price elsewhere before the feed had it gains nothing by a bet on the old one.
#[test]
fn a_bet_starts_at_a_price_that_came_after_it() {
    let g = Game::new();
    g.price(1000, 500);
    let bet = g.place("alice", true, 10);
    let since = g.end_of(&bet) - RUN_MS;
    assert_eq!((bet.start, g.look("alice").bets), (0, vec![bet]));
    g.at(since + START_MS - 1);
    let early = g.try_start(&bet);
    assert_eq!(early.assert_abort_as::<TaskError>(), TaskError::NotDue);
    // There is only the price from before, so the timer comes again.
    g.at(since + START_MS);
    g.try_start(&bet).assert_success();
    assert_eq!(g.look("alice").bets, [bet]);
    g.price(since + 300, 520);
    g.price(since + 2 * START_MS - 1, 510);
    let started = g.try_start(&bet);
    let events = started.filter_events::<BetEvent>(&who("predict"));
    let begun = Bet { start: 510, ..bet };
    assert_eq!((events[0].payload().bet, events.len()), (begun, 1));
    g.env.advance_block();
    assert_eq!(g.look("alice").bets, [begun]);
    // It has a price now, and nobody can give it another one.
    g.price(3000, 400);
    let again = g.try_start(&bet);
    assert_eq!(again.assert_abort_as::<TaskError>(), TaskError::NoTask);
    assert_eq!(settled(&g.end(&begun, 505)), [(505, 0.0)]);
}

/// It was no bet then, so Stellar does not hear of it.
#[test]
fn a_bet_without_a_start_price_gives_the_stake_back() {
    for has_timer in [true, false] {
        let g = Game::new();
        g.price(1000, 500);
        let bet = g.place("alice", true, 10);
        let since = g.end_of(&bet) - RUN_MS;
        let ended = if has_timer {
            // It comes, but too late: else its price would hang on how late it is.
            g.price(since + START_BY_MS, 510);
            g.try_start(&bet)
        } else {
            g.price(since + 3000, 510);
            fails(g.try_settle(&bet), PredictError::NotOver);
            g.price(g.end_of(&bet) - 1, 600);
            g.settle(&bet)
        };
        let end = if has_timer { 0 } else { 600 };
        assert_eq!((settled(&ended), told(&ended)), (vec![(end, 10.0)], vec![]));
        g.env.advance_block();
        assert_eq!((g.balance("alice"), g.bank()), (1000.0, 1000.0));
        assert_eq!((g.look("alice").bets, g.kept_for("alice")), (vec![], 0));
        g.at(60_000);
        assert_eq!(told(&g.release(ID)).remove(0).counts, [0; 3]);
    }
}

#[test]
fn who_bets_on_both_sides_loses_a_little() {
    let g = Game::new();
    let bets = g.begin(&[true, false].map(|up| g.place("alice", up, 50)));
    g.price(g.end_of(&bets[1]) - 1, 501);
    assert_eq!(settled(&g.settle(&bets[1])), [(501, 0.0), (501, 97.5)]);
    assert_eq!((g.balance("alice"), g.bank()), (997.5, 1002.5));
}

#[test]
fn each_bet_runs_from_its_own_price() {
    let g = Game::new();
    let first = g.bet("alice", true, 10);
    g.price(3000, 520);
    let second = g.bet("alice", true, 10);
    g.price(4000, 510);
    let third = g.bet("bob", false, 10);
    assert_eq!([first.start, second.start, third.start], [500, 520, 510]);
    assert!(first.id < second.id && second.id < third.id);
    assert_eq!(g.look("alice").bets, [first, second]);
    assert_eq!(settled(&g.end(&first, 505)), [(505, 19.5)]);
    assert_eq!(g.look("alice").bets, [second]);
    assert_eq!(settled(&g.end(&second, 519)), [(519, 0.0)]);
    assert_eq!(settled(&g.end(&third, 509)), [(509, 19.5)]);
}

#[test]
fn a_bet_starts_only_at_a_price_that_is_not_too_old() {
    let g = Game::without_bank(TestEnvironment::no_cost(), 0);
    g.run("house", || game().fund(FUND * ONE)).assert_success();
    g.env.advance_block();
    fails(g.try_bet("alice", true, 1), PredictError::NoPrice);
    g.price(1000, 500);
    g.at(1701);
    fails(g.try_bet("alice", true, 1), PredictError::NoPrice);
    g.at(4000);
    g.push(501);
    // A block sees the price of the one before it.
    fails(g.try_bet("alice", true, 1), PredictError::NoPrice);
    g.at(4700);
    assert_eq!(g.bet("alice", true, 1).start, 501);
}

/// A bank of 1,000 puts 100 on one bet and on one player, and 250 on one side.
#[test]
fn the_bank_takes_so_much_on_a_bet_and_on_a_side() {
    let g = Game::new();
    let most = |name: &str| {
        let look = g.look(name);
        (look.most_up / ONE, look.most_down / ONE)
    };
    for amount in [LEAST - 1, 0, -5, i128::MIN] {
        fails(
            g.run("alice", move || game().bet(true, amount)),
            PredictError::TooSmall,
        );
    }
    for amount in [100 * ONE + 1, i128::MAX] {
        fails(
            g.run("alice", move || game().bet(true, amount)),
            PredictError::TooLarge,
        );
    }
    assert_eq!(most("alice"), (100, 100));
    g.place("alice", true, 100);
    // So nobody fills a side alone, or both.
    assert_eq!((most("alice"), most("bob")), ((0, 0), (90, 90)));
    fails(g.try_bet("alice", false, 1), PredictError::TooLarge);
    assert_eq!(g.bank(), 900.0);
    g.place("bob", true, 90);
    // It has 250 for a side, whoever bet and whatever the other side has.
    assert_eq!((most("carol"), g.bank()), ((60, 81), 810.0));
    fails(g.try_bet("carol", true, 61), PredictError::SideFull);
    let last = g.bet("carol", true, 60);
    fails(g.try_bet("carol", true, 1), PredictError::SideFull);
    assert_eq!((most("carol"), most("house")), ((0, 40), (0, 75)));
    fails(g.try_bet("carol", false, 41), PredictError::TooLarge);
    g.place("carol", false, 40);
    let stakes = 100.0 + 90.0 + 60.0 + 40.0;
    assert_eq!(g.balance("predict"), 1000.0 + stakes);
    // All that ends makes room again. The bank wins these 60.
    g.end(&last, 400).assert_success();
    assert_eq!((most("house"), g.bank()), ((75, 83), 1060.0 - 230.0));
}

#[test]
fn a_bank_that_runs_low_takes_no_bets_and_owes_nothing_it_lacks() {
    let g = Game::without_bank(TestEnvironment::no_cost(), 0);
    g.price(500, 500);
    fails(g.try_bet("alice", true, 1), PredictError::TooLarge);
    fails(g.run("house", || game().fund(0)), PredictError::TooSmall);
    g.run("house", || game().fund(30 * ONE)).assert_success();
    // Alice is right every time.
    let mut won = 0;
    for n in 0.. {
        g.price(1000 + n * 20_000, 500);
        let result = g.try_bet("alice", true, 1);
        if !result.is_success() {
            fails(result, PredictError::TooLarge);
            break;
        }
        let bet: Bet = result.assert_return_as();
        g.env.advance_block();
        let bet = g.begin(&[bet])[0];
        assert_eq!(settled(&g.end(&bet, 501)), [(501, 1.95)]);
        won += 1;
    }
    assert_eq!((won, g.bank(), g.balance("predict")), (22, 9.1, 9.1));
    assert_eq!(g.balance("alice"), 1020.9);
}

#[test]
fn a_player_has_twenty_open_bets_at_most() {
    let g = Game::new();
    let bets: Vec<Bet> = (0..MOST_OPEN)
        .map(|n| g.place("alice", n % 2 == 0, 1))
        .collect();
    let bets = g.begin(&bets);
    fails(g.try_bet("alice", true, 1), PredictError::TooMany);
    // They come in parts, as a call can't return them all.
    let mut seen: Vec<Bet> = Vec::new();
    loop {
        let more = g
            .look_after("alice", seen.last().map_or(0, |bet| bet.id))
            .bets;
        if more.is_empty() {
            break;
        }
        assert_eq!(more.len(), LISTED);
        seen.extend(more);
    }
    assert_eq!(seen, bets);
    g.bet("bob", true, 1);
    // Another one makes room by itself, once the first is over.
    g.price(g.end_of(&bets[0]) - 2, 500);
    fails(g.try_bet("alice", true, 1), PredictError::TooMany);
    g.env.advance_block();
    g.bet("alice", true, 1);
}

/// For a tenth of a second it is the newest price, and from then on what the feed has of that second, whoever asks.
#[test]
fn an_end_reads_the_newest_price_and_a_late_one_the_history() {
    let g = Game::new();
    g.price(1300, 500);
    let bets = g.begin(&["alice", "bob", "carol"].map(|name| g.place(name, true, 10)));
    let [first, second, third] = bets.try_into().unwrap();
    let ends = g.end_of(&first);
    assert_eq!(ends, 11_301);
    g.at(ends - 1);
    g.push(510);
    let early = g.try_tick(&first);
    assert_eq!(early.assert_abort_as::<TaskError>(), TaskError::NotDue);
    fails(g.try_settle(&first), PredictError::NotOver);
    g.at(ends);
    assert_eq!(settled(&g.settle(&first)), [(510, 19.5)]);
    g.price(ends + 50, 480);
    g.at(g.end_of(&second) + 100);
    assert_eq!(settled(&g.tick(&second)), [(480, 0.0)]);
    g.at(g.end_of(&third) + 101);
    fails(g.try_settle(&third), PredictError::NotOver);
    fails(g.try_tick(&third), PredictError::NotOver);
    g.at(11_999);
    fails(g.try_tick(&third), PredictError::NotOver);
    g.at(12_000);
    assert_eq!(settled(&g.tick(&third)), [(495, 0.0)]);
}

#[test]
fn a_late_end_is_the_same_whoever_asks_and_whenever() {
    let play = |late: u64, by_hand: bool| {
        let g = Game::new();
        g.price(1300, 500);
        let bet = g.bet("alice", true, 10);
        let ends = g.end_of(&bet);
        g.price(ends - 1, 510);
        g.price(ends + 100, 480);
        g.price(ends + 600, 460);
        // This is of the next second.
        g.price(ends + 1000, 900);
        g.at(ends + late);
        settled(&if by_hand {
            g.settle(&bet)
        } else {
            g.tick(&bet)
        })
    };
    for by_hand in [true, false] {
        // The lowest was 460, and the highest 510.
        for late in [1002, 3000, 60_000, 86_400_000, (FORGOTTEN - 12) * 1000] {
            assert_eq!(play(late, by_hand), [(485, 0.0)]);
        }
        // Before the feed forgets that second, there is no result any more.
        for late in [FORGOTTEN * 1000, 2 * FORGOTTEN * 1000] {
            assert_eq!(play(late, by_hand), [(0, 10.0)]);
        }
    }
}

/// Else a player could choose between the newest price and the middle of the second before.
#[test]
fn a_bet_that_ends_as_a_second_turns_has_one_result_at_a_time() {
    let g = Game::new();
    g.price(1998, 500);
    let bet = g.bet("alice", true, 10);
    assert_eq!(g.end_of(&bet), 11_999);
    g.price(11_500, 600);
    g.price(11_997, 400);
    g.at(12_099);
    assert_eq!(settled(&g.settle(&bet)), [(400, 0.0)]);
}

/// A bet, and the timer or a hand on another bet of the same player: each writes the list that the timer needs.
#[test]
fn nobody_holds_off_the_end_of_their_own_bet() {
    for way in 0..3 {
        let g = Game::new();
        let bets = [g.place("alice", false, 1), g.place("alice", true, 90)];
        let [small, large] = g.begin(&bets).try_into().unwrap();
        g.price(g.end_of(&large) - 1, 490);
        let result = match way {
            0 => g.try_bet("alice", true, 1),
            1 => g.try_tick(&small),
            _ => g.try_settle(&small),
        };
        // The timer waits for the next block, but there is nothing left to wait for.
        assert!(!g.try_tick(&large).is_success());
        assert_eq!(settled(&result), [(490, 1.95), (490, 0.0)]);
        g.price(g.end_of(&large) + 40, 510);
        assert_eq!(settled(&g.tick(&large)), []);
        assert_eq!(g.balance("alice"), 910.95 - f64::from(way == 0));
    }
}

/// Bets that wait for the history, and more of them than one call ends, keep no other one waiting for long.
#[test]
fn many_bets_that_are_over_do_not_hide_another() {
    let g = Game::new();
    g.price(1300, 500);
    let mut bets: Vec<Bet> = (0..12).map(|_| g.place("alice", true, 1)).collect();
    g.price(1600, 500);
    bets.push(g.place("alice", true, 50));
    let small = g.begin(&bets);
    let large = small[12];
    // The small ones are too late for the newest price, and their second isn't over.
    g.price(g.end_of(&large) - 1, 490);
    let result = g.try_bet("alice", true, 1);
    assert_eq!(settled(&result), [(490, 0.0)]);
    g.at(12_000);
    let some = settled(&g.settle(&small[5]));
    assert_eq!(some.len(), 1 + AT_ONCE);
    g.bet("alice", true, 1);
    // What is left are the bets that have just begun.
    assert_eq!(g.look("alice").bets.len(), 2);
}

#[test]
fn a_silent_feed_makes_a_bet_wait_and_then_gives_it_back() {
    let start = || {
        let g = Game::new();
        g.price(1000, 500);
        let bet = g.bet("alice", true, 10);
        assert_eq!(g.end_of(&bet), 11_001);
        // Too long before the end to be its price.
        g.price(8_999, 700);
        g.at(11_002);
        fails(g.try_tick(&bet), PredictError::NotOver);
        (g, bet)
    };
    for after in [11_900, 12_500, 15_900] {
        let (g, bet) = start();
        g.price(after, 499);
        let second = after / 1000 * 1000;
        g.at(second + 999);
        fails(g.try_tick(&bet), PredictError::NotOver);
        g.at(second + 1000);
        assert_eq!(settled(&g.tick(&bet)), [(499, 0.0)]);
    }
    let (g, bet) = start();
    g.at(15_999);
    fails(g.try_settle(&bet), PredictError::NotOver);
    g.price(16_000, 499);
    assert_eq!(settled(&g.settle(&bet)), [(0, 10.0)]);
    assert_eq!((g.balance("alice"), g.bank()), (1000.0, 1000.0));
}

#[test]
fn a_bet_is_paid_once() {
    let g = Game::new();
    let bets = ["alice", "bob"].map(|name| g.place(name, true, 10));
    let [bet, other] = g.begin(&bets).try_into().unwrap();
    fails(g.run("alice", || game().settle(12)), PredictError::NoBet);
    g.price(g.end_of(&bet) - 1, 501);
    g.at(g.end_of(&other));
    assert_eq!(settled(&g.try_tick(&bet)), [(501, 19.5)]);
    // The engine lets one end into a block, and the others into later ones.
    assert!(!g.try_tick(&bet).is_success());
    assert!(!g.try_tick(&other).is_success());
    g.env.advance_block();
    assert_eq!(settled(&g.tick(&other)), [(501, 19.5)]);
    g.at(g.end_of(&other) + RUN_MS);
    fails(g.try_settle(&bet), PredictError::NoBet);
    // Its timer comes a second time, to tell Stellar.
    let again = g.tick(&other);
    assert_eq!((settled(&again), told(&again).len()), (vec![], 1));
    assert_eq!((g.balance("alice"), g.balance("bob")), (1009.5, 1009.5));
    assert_eq!((g.bank(), g.balance("predict")), (981.0, 981.0));
}

#[test]
fn a_bet_and_a_gift_to_the_bank_keep_no_end_waiting() {
    let g = Game::new();
    let bet = g.bet("alice", true, 10);
    g.price(g.end_of(&bet) - 1, 501);
    g.run("carol", || game().fund(ONE)).assert_success();
    g.try_bet("bob", true, 5).assert_success();
    g.try_tick(&bet).assert_success();
    // Of two bets, one waits for the next block.
    assert!(!g.try_bet("carol", true, 5).is_success());
    g.env.advance_block();
    g.bet("carol", true, 5);
    assert_eq!((g.bank(), g.balance("predict")), (981.5, 1001.5));
}

/// Many players at random, next to a count of what each of them should have.
#[test]
fn every_token_is_the_banks_or_somebodys_after_every_step() {
    let mut together = 0;
    for seed in 1..=6u64 {
        let mut dice = seed.wrapping_mul(0x9E37_79B9_7F4A_7C15);
        let mut roll = move |sides: u64| {
            dice ^= dice << 13;
            dice ^= dice >> 7;
            dice ^= dice << 17;
            dice % sides
        };
        let g = Game::new();
        let names = ["alice", "bob", "carol"];
        let (mut has, mut bank) = ([FUND * ONE; 3], FUND * ONE);
        let mut open: Vec<(usize, Bet)> = Vec::new();
        let (mut now, mut price) = (100, 500);
        // Refused, and those that ended with a win, a loss and the stake back.
        let (mut refused, mut ends) = (0, [0; 3]);
        for _ in 0..250 {
            now += 2 + roll(900);
            if roll(20) == 0 {
                // The feed is silent for some time.
                now += 4000;
                g.at(now);
            } else {
                price = price + roll(5) - 2;
                g.price(now, price);
                now += 1;
            }
            let mut ended = Vec::new();
            if roll(3) > 0 {
                let (who, up, amount) = (roll(3) as usize, roll(2) == 0, 1 + roll(70) as i128);
                let result = g.try_bet(names[who], up, amount);
                g.env.advance_block();
                now += 1;
                if result.is_success() {
                    ended.extend(ends_in(&result));
                    let mut bet: Bet = result.assert_return_as();
                    // Now and then no timer comes to start one.
                    if roll(8) > 0 {
                        bet = g.begin(&[bet])[0];
                        now += START_MS + 2;
                    }
                    open.push((who, bet));
                    has[who] -= amount * ONE;
                    bank -= amount * ONE;
                } else {
                    refused += 1;
                }
            }
            // Some timers are late, and some never come.
            let over = open
                .iter()
                .position(|(_, bet)| g.end_of(bet) <= now && roll(3) == 0);
            if let Some((_, bet)) = over.map(|i| open[i]) {
                let by_hand = roll(4) == 0;
                let done = if by_hand {
                    g.settle(&bet)
                } else {
                    g.tick(&bet)
                };
                now += 1;
                if done.is_success() {
                    ended.extend(ends_in(&done));
                    assert!(open.iter().any(|(_, one)| one.id == bet.id));
                }
            }
            together += usize::from(ended.len() > 1);
            for (bet, end, paid) in ended {
                // Each is one that was open, and ends once.
                let at = open.iter().position(|(_, one)| *one == bet).unwrap();
                let (who, _) = open.remove(at);
                let stake = bet.stake;
                let (right, kind) = if bet.start == 0 || end == 0 || end == bet.start {
                    (stake, 2)
                } else if (end > bet.start) == bet.up {
                    (stake * 195 / 100, 0)
                } else {
                    (0, 1)
                };
                assert_eq!(paid, right);
                ends[kind] += 1;
                has[who] += paid;
                bank += 2 * stake - paid;
            }
            let stakes: i128 = open.iter().map(|(_, bet)| bet.stake).sum();
            assert_eq!(g.bank(), xlm(bank));
            let owed: i128 = g.run("operator", || game().owed()).assert_return_as();
            assert_eq!(owed, 2 * stakes);
            assert_eq!(g.balance("predict"), xlm(bank + 2 * stakes));
            assert_eq!(names.map(|name| g.balance(name)), has.map(xlm));
            for (n, name) in names.iter().enumerate() {
                let theirs = open.iter().filter(|(who, _)| *who == n);
                let stakes: i128 = theirs.map(|(_, bet)| bet.stake / ONE).sum();
                assert_eq!(g.kept_for(name), stakes);
            }
        }
        assert!(
            refused > 0 && ends.iter().all(|n| *n > 3),
            "{refused} and {ends:?}"
        );
        // Every last one ends.
        g.at(now + 60_000);
        for (_, bet) in open {
            // Another one of the same player may have ended it.
            g.settle(&bet);
        }
        assert_eq!(
            names.map(|name| g.look(name).bets),
            [vec![], vec![], vec![]]
        );
        assert_eq!(g.bank(), g.balance("predict"));
        let all: f64 = names.iter().map(|name| g.balance(name)).sum();
        assert!((all + g.bank() - 4.0 * FUND as f64).abs() < 1e-6);
        assert_eq!(names.map(|name| g.kept_for(name)), [0; 3]);
    }
    assert!(together > 0, "No call ended two bets");
}

/// Stellar hears of every bet, and once in nine seconds at most.
#[test]
fn stellar_is_told_of_the_newest_bets_and_of_all_the_money() {
    let g = Game::new();
    let first = g.bet("alice", true, 10);
    g.price(500, 500);
    let second = g.bet("bob", true, 20);
    g.price(3000, 500);
    let third = g.bet("carol", false, 30);
    let read = |bet: &Bet, end: u64| {
        let numbers = [bet.id, bet.ends, bet.start, end];
        (numbers, bet.stake / ONE, u8::from(bet.up))
    };
    assert_eq!(
        told(&g.end(&first, 501)),
        [Told {
            counts: [1, 1, 0],
            money: [1040.5, 100.0],
            bets: vec![read(&first, 501)],
        }]
    );
    // It has nothing more to tell.
    assert_eq!(g.task(&first), None);
    assert_eq!(told(&g.end(&second, 499)), []);
    assert_eq!(told(&g.end(&third, 500)), []);
    // One timer comes again, and tells of both.
    assert_eq!(g.task(&third), None);
    let task = g.task(&second).unwrap();
    let again = (*task.due - g.start) / 1_000_000;
    assert_eq!(again, g.end_of(&second) + RUN_MS);
    g.at(again);
    assert_eq!(
        told(&g.tick(&second)),
        [Told {
            counts: [3, 1, 1],
            money: [1010.5, 0.0],
            bets: vec![read(&third, 500), read(&second, 499), read(&first, 501)],
        }]
    );
    assert_eq!(g.task(&second), None);
}

/// The timer of a bet that somebody settles by hand may be lost, so it is set anew to tell Stellar.
#[test]
fn an_end_by_hand_is_told_to_stellar_too() {
    let g = Game::new();
    let first = g.bet("alice", true, 1);
    g.price(4000, 500);
    let second = g.bet("bob", true, 1);
    assert_eq!(told(&g.end(&first, 501)).len(), 1);
    let now = g.end_of(&second) + 50;
    g.price(now - 1, 501);
    let ended = g.settle(&second);
    assert_eq!((settled(&ended), told(&ended)), (vec![(501, 1.95)], vec![]));
    let due = (*g.task(&second).unwrap().due - g.start) / 1_000_000;
    assert_eq!(due, now + RUN_MS);
    g.at(due);
    assert_eq!(told(&g.tick(&second))[0].counts[0], 2);
    assert_eq!(g.task(&second), None);
}

/// Of many bets in a row, one timer at a time comes again. Should it get lost, that of a later bet does.
#[test]
fn one_timer_tells_stellar_and_another_takes_over_if_it_is_lost() {
    let g = Game::new();
    let bet = |n: u64| {
        g.price(1000 + n * 4000, 500);
        g.bet(["alice", "bob"][n as usize % 2], true, 1)
    };
    let mut bets = vec![bet(0), bet(1), bet(2)];
    let none: [u64; 0] = [];
    let counted = |told: Vec<Told>| told.iter().map(|one| one.counts[0]).collect::<Vec<_>>();
    // They end four seconds apart, the first at 11 seconds.
    assert_eq!(counted(told(&g.end(&bets[0], 501))), [1]);
    bets.push(bet(3));
    assert_eq!(counted(told(&g.end(&bets[1], 501))), none);
    bets.push(bet(4));
    assert_eq!(counted(told(&g.end(&bets[2], 501))), none);
    assert_eq!([1, 2].map(|i| g.task(&bets[i]).is_some()), [true, false]);
    bets.push(bet(5));
    // It is long enough for this one to send, but another timer is on its way, and is late.
    assert_eq!(counted(told(&g.end(&bets[3], 501))), none);
    assert_eq!(g.task(&bets[3]), None);
    // That one never came, so this one takes over.
    assert_eq!(counted(told(&g.end(&bets[4], 501))), [5]);
    assert_eq!(counted(told(&g.tick(&bets[1]))), none);
    assert_eq!(counted(told(&g.end(&bets[5], 501))), none);
    let last = g.task(&bets[5]).unwrap();
    g.at((*last.due - g.start) / 1_000_000);
    assert_eq!(counted(told(&g.tick(&bets[5]))), [6]);
}

/// A timer that sends leaves out a bet that ends in its block, so one of the two has to run again.
#[test]
fn a_bet_that_ends_as_another_timer_sends_is_told_to_stellar_too() {
    for sends_first in [true, false] {
        let g = Game::new();
        let first = g.bet("alice", true, 1);
        g.price(3000, 500);
        let second = g.bet("bob", true, 1);
        assert_eq!(told(&g.end(&first, 501))[0].counts[0], 1);
        // The second one's timer comes late, and then again when it should.
        let over = g.end_of(&second);
        g.price(over + 9, 501);
        let third = g.place("carol", true, 1);
        g.price(over + 49, 501);
        assert_eq!(told(&g.tick(&second)), []);
        let third = g.begin(&[third])[0];
        g.price(g.end_of(&third) - 1, 502);
        let (one, other) = if sends_first {
            (second, third)
        } else {
            (third, second)
        };
        let ran = g.try_tick(&one);
        assert_eq!(told(&ran).len(), usize::from(sends_first));
        assert!(!g.try_tick(&other).is_success());
        g.env.advance_block();
        let again = told(&g.tick(&other));
        let all = if sends_first {
            assert_eq!(again, []);
            g.at((*g.task(&third).unwrap().due - g.start) / 1_000_000);
            told(&g.tick(&third))
        } else {
            again
        };
        assert_eq!(all[0].counts[0], 3);
        assert_eq!([second, third].map(|bet| g.task(&bet)), [None, None]);
    }
}

/// One call ends all of a player's bets that are over, so their other timers find nothing to do. Those hold up nobody's end,
/// also while another timer is about to send: else Bob's bet would go by the history, and lose.
#[test]
fn timers_with_nothing_left_to_end_hold_up_no_other_bet() {
    for (bets, takes) in [(1, 2), (5, 2), (10, 2), (14, 3), (19, 3)] {
        let g = Game::new();
        let first = g.bet("carol", true, 1);
        g.price(3000, 500);
        let second = g.bet("carol", true, 1);
        assert_eq!(told(&g.end(&first, 501))[0].counts[0], 1);
        let mut all: Vec<Bet> = (0..bets).map(|_| g.place("alice", true, 1)).collect();
        all.push(g.place("bob", true, 1));
        let mut theirs = g.begin(&all);
        let bob = theirs.pop().unwrap();
        // This one's timer comes again to tell Stellar, and is late.
        assert_eq!(told(&g.end(&second, 501)), []);
        assert!(g.task(&second).is_some());

        // Bob wins at the newest price. The middle of the second that he ends in is lower than where he began.
        let over = g.end_of(&bob);
        g.price(over - 5, 400);
        g.price(over - 3, 502);
        for block in 1.. {
            g.at(over + (block - 1) * 10);
            theirs.retain(|bet| !g.try_tick(bet).is_success());
            let ran = g.try_tick(&bob);
            if ran.is_success() {
                assert_eq!((bets, block), (bets, takes));
                assert_eq!(settled(&ran), [(502, 1.95)]);
                break;
            }
        }
        // All that had nothing left to end fit into that last block.
        assert!(theirs.is_empty() || bets > 11);
    }
}

#[test]
fn a_late_bet_takes_its_place_among_the_newest_or_is_only_counted() {
    let g = Game::new();
    let of = |n| match n {
        0 => "bob",
        KEPT => "carol",
        _ => "alice",
    };
    let bets: Vec<Bet> = (0..KEPT + 2)
        .map(|n| g.place(of(n), n % 2 == 0, 1))
        .collect();
    let bets = g.begin(&bets);
    g.price(12_000, 501);
    g.at(30_000);
    // The second to last is settled late, and the very first after all others.
    let late = [KEPT, 0];
    // One call ends all of alice's.
    assert_eq!(settled(&g.settle(&bets[5])).len(), KEPT);
    for i in late {
        g.settle(&bets[i]).assert_success();
    }
    let released = told(&g.release(ID)).remove(0);
    assert_eq!(released.counts, [12, 6, 6]);
    let ids: Vec<u64> = released.bets.iter().map(|bet| bet.0[0]).collect();
    let newest: Vec<u64> = bets.iter().rev().take(KEPT).map(|bet| bet.id).collect();
    assert_eq!(ids, newest);
}

#[test]
fn a_market_that_goes_home_takes_no_bets_and_still_ends_the_open_ones() {
    let g = Game::new();
    let bets = g.begin(&["alice", "bob", "carol"].map(|name| g.place(name, true, 10)));
    let [done, open, late] = bets.try_into().unwrap();
    g.end(&done, 501).assert_success();
    fails(
        g.run("alice", || {
            FlybyAppClient::new(&who("predict")).flyby_release(ID)
        }),
        PredictError::NotAllowed,
    );
    let released = g.release(ID);
    // Else its end could be missing on Stellar, so it waits for the next block.
    assert!(!g.try_tick(&open).is_success());
    let home = told(&released).remove(0);
    assert_eq!((home.counts, home.money), ([1, 1, 0], [1010.5, 40.0]));
    g.env.advance_block();
    let look = g.look("bob");
    assert_eq!((look.is_open, look.bets), (false, vec![open]));
    fails(g.try_bet("alice", true, 1), PredictError::NotHere);
    let ticked = g.tick(&open);
    assert_eq!(
        (settled(&ticked), told(&ticked)),
        (vec![(501, 19.5)], vec![])
    );
    assert_eq!(g.task(&open), None);
    assert_eq!(["bob", "carol"].map(|name| g.kept_for(name)), [0, 10]);
    // It comes back as it left, and counts on.
    let state = released.filter_events::<CommitEvent>(&who("port"));
    let state = state[0].payload().state.as_slice().to_vec();
    g.lend(ID + 1, HOME, state).assert_success();
    g.price(g.end_of(&late) + 5000, 499);
    let now = told(&g.settle(&late)).remove(0);
    assert_eq!((now.counts, now.money), ([2, 2, 0], [971.5, 0.0]));
    assert_eq!(now.bets.len(), 2);
    assert!(g.bet("alice", true, 1).id > late.id);
}

#[test]
fn only_the_timer_contract_ticks_and_only_the_port_delivers() {
    let g = Game::new();
    let id = g.bet("alice", true, 10).id;
    let tick = move || FlybyTickClient::new(&who("predict")).flyby_tick(id);
    fails(g.run("alice", tick), PredictError::NotAllowed);
    let forged = || {
        let empty: [u8; 0] = [];
        let key = b"market".as_slice().try_into().unwrap();
        let state = empty.as_slice().try_into().unwrap();
        let data = empty.as_slice().try_into().unwrap();
        FlybyAppClient::new(&who("predict")).flyby_receive(ID + 1, &HOME, key, state, data)
    };
    fails(g.run("alice", forged), PredictError::NotAllowed);
    fails(
        g.run("alice", || game().initialize(&config())),
        PredictError::AlreadyInitialized,
    );
}

#[test]
fn there_is_one_market_and_it_is_its_own() {
    let g = Game::new();
    fails(g.receive(ID + 1), PredictError::NotHere);
    fails(g.release(ID + 1), PredictError::NotHere);
    g.release(ID).assert_success();
    g.env.advance_block();
    fails(g.release(ID), PredictError::NotHere);
    let stranger = StellarAddress::Contract([9; 32]);
    fails(g.lend(ID + 1, stranger, Vec::new()), PredictError::Stranger);
    // What the contract with rounds kept is no market here.
    fails(g.lend(ID + 1, HOME, vec![0; 626]), PredictError::NotHere);
    g.receive(ID + 1).assert_success();
}

/// A bet that ended leaves nothing, so the market never runs out by being used.
#[test]
fn bets_that_ended_take_no_storage() {
    let g = Game::funded(TestEnvironment::default(), 400_000);
    for n in 0..200 {
        g.price(1000 + n * 11_000, 500);
        let bet = g.bet("alice", true, 1);
        g.end(&bet, 500).assert_success();
    }
}

/// Strangers can use up what the contract has for storage, but not what a bet needs to end.
#[test]
fn an_open_bet_ends_even_if_storage_ran_out() {
    let g = Game::funded(TestEnvironment::default(), 300_000);
    let bet = g.place("alice", true, 10);
    let mut more: Vec<Bet> = Vec::new();
    loop {
        let name = ["bob", "carol"][more.len() % 2];
        let result = g.try_bet(name, more.len() % 4 < 2, 1);
        g.env.advance_block();
        if !result.is_success() {
            break;
        }
        more.push(result.assert_return_as());
        assert!(more.len() < 2 * MOST_OPEN, "It never runs out");
    }
    assert!(!more.is_empty());
    let bet = g.begin(&[bet])[0];
    assert_eq!(settled(&g.end(&bet, 501)), [(501, 19.5)]);
    g.at(60_000);
    for bet in more {
        // Another one of the same player may have ended it.
        g.settle(&bet);
    }
    assert_eq!(
        ["bob", "carol"].map(|name| g.look(name).bets),
        [vec![], vec![]]
    );
    assert_eq!(g.bank(), g.balance("predict"));
}

/// More players than one tenth of a second has blocks of 10 ms. Each block takes one end.
#[test]
fn of_fifteen_players_whose_bets_end_together_the_last_go_by_the_history() {
    let g = Game::new();
    let names: Vec<String> = (0..15).map(|n| format!("player {n}")).collect();
    for name in &names {
        g.env.setup_grant_storage_tokens(&who(name), 1_000_000_000);
        let to = who(name);
        g.run("alice", move || token().transfer(&to, 10 * ONE))
            .assert_success();
        g.env.advance_block();
        g.run(name, || token().adjust_allowance(&who("predict"), 10 * ONE))
            .assert_success();
    }
    g.price(1300, 500);
    let open: Vec<Bet> = names.iter().map(|name| g.place(name, true, 1)).collect();
    let mut open = g.begin(&open);
    // The newest price wins. The middle of the second, with this lowest one, loses.
    g.price(11_100, 480);
    g.price(11_300, 510);
    let mut ended = Vec::new();
    for block in 0..80 {
        g.at(11_315 + block * 10);
        let ticks: Vec<_> = open.iter().map(|bet| g.try_tick(bet)).collect();
        let ends: Vec<_> = ticks
            .iter()
            .filter(|t| t.is_success())
            .flat_map(ends_in)
            .collect();
        assert!(ends.len() <= 1);
        for (bet, end, paid) in ends {
            open.retain(|one| *one != bet);
            ended.push((end, xlm(paid)));
        }
    }
    let prompt = ended.iter().filter(|one| **one == (510, 1.95)).count();
    let late = ended.iter().filter(|one| **one == (495, 0.0)).count();
    // The blocks from 11,315 to 11,415 ms. The last bet's tenth of a second is over at 11,416.
    assert_eq!((prompt, late, open.len()), (11, 4, 0));
}

/// `BUILT=1 cargo test -p predict a_call_that -- --nocapture` measures what was built last.
#[test]
fn a_call_that_starts_a_bet_is_far_from_the_gas_there_is() {
    let g = Game::funded(TestEnvironment::default(), 1_000_000_000);
    let bet = g.place("alice", true, 1);
    g.price(bet.since - g.start / 1_000_000 + START_MS, 501);
    let tag = bet.id | 1 << 63;
    let result = g.run("carol", move || {
        let before = gas_remaining();
        FlybyTasksClient::new(&who("tasks")).run(&who("predict"), tag);
        before - gas_remaining()
    });
    let begun = result.filter_events::<BetEvent>(&who("predict"));
    assert_eq!(begun[0].payload().bet.start, 501);
    let gas = result.assert_return_as::<u64>();
    println!("{gas} gas for a start");
    assert!(gas < 5_000_000, "{gas}");
}

#[test]
fn a_call_that_ends_all_it_can_is_far_from_the_gas_there_is() {
    for another_sends in [false, true] {
        let g = Game::funded(TestEnvironment::default(), 1_000_000_000);
        let place = || (0..=AT_ONCE).map(|_| g.place("alice", true, 1)).collect();
        let mut sender = None;
        let bets: Vec<Bet> = if another_sends {
            let first = g.bet("bob", true, 1);
            g.price(3000, 500);
            let second = g.bet("bob", true, 1);
            g.end(&first, 501);
            // Its timer comes late, so it sends when these end.
            let over = g.end_of(&second);
            g.price(over + 9, 501);
            let bets = place();
            g.price(over + 49, 501);
            assert_eq!(told(&g.tick(&second)), []);
            sender = Some(second);
            bets
        } else {
            place()
        };
        let bets = g.begin(&bets);
        g.price(g.end_of(&bets[AT_ONCE]) - 1, 502);
        let id = bets[0].id;
        let result = g.run("carol", move || {
            let before = gas_remaining();
            FlybyTasksClient::new(&who("tasks")).run(&who("predict"), id);
            before - gas_remaining()
        });
        assert_eq!(settled(&result).len(), 1 + AT_ONCE);
        if let Some(sender) = sender {
            assert_eq!(told(&result), []);
            assert!(!g.try_tick(&sender).is_success());
        }
        let gas = result.assert_return_as::<u64>();
        println!(
            "{gas} gas for {} ends, another sends: {another_sends}",
            1 + AT_ONCE
        );
        // A call has 25 million.
        assert!(gas < 5_000_000, "{gas}");
    }
}

#[test]
fn an_end_costs_little_however_many_bets_are_open() {
    let gas = |others: usize| {
        let g = Game::funded(TestEnvironment::default(), 1_000_000_000);
        let mut bets = vec![g.place("alice", true, 1)];
        bets.extend((0..others).map(|_| g.place("alice", false, 1)));
        let bet = g.begin(&bets)[0];
        g.price(g.end_of(&bet) - 1, 501);
        let id = bet.id;
        g.run("carol", move || {
            let before = gas_remaining();
            FlybyTasksClient::new(&who("tasks")).run(&who("predict"), id);
            before - gas_remaining()
        })
        .assert_return_as::<u64>()
    };
    let (one, many) = (gas(0), gas(MOST_OPEN - 1));
    println!("{one} alone, {many} with {MOST_OPEN} open");
    assert!(many < one * 3 / 2, "{one} and {many}");
}
