use ::predict::*;
use flyby_engine::*;
use flyby_token::ERC20Client;
use thruput_sdk::stats::gas_remaining;
use thruput_sdk::*;

const HOME: StellarAddress = StellarAddress::Contract([7; 32]);
const XLM: StellarAddress = StellarAddress::Contract([8; 32]);
/// Stakes in these tests count in the smallest one there is, 0.1 XLM.
const ONE: i128 = 1_000_000;
const FUND: i128 = 1000;
const ROUND: u64 = ROUND_MS;
const PLAYERS: [&str; 3] = ["alice", "bob", "carol"];
/// Deliveries number everything that arrives, so the market is the fourth.
const ID: u64 = 4;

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
}

impl Game {
    /// The market arrived at 0 ms, when round 1 starts to take stakes, and everyone has 1,000.
    fn new() -> Self {
        Self::funded(TestEnvironment::no_cost(), 0)
    }

    /// The same, with this much for the market's contract to pay its storage from.
    fn funded(env: TestEnvironmentHandle, tokens: i64) -> Self {
        flyby_port::register_mock_contract(&env).deploy_contract_to(&who("port"));
        flyby_token::register_mock_contract(&env).deploy_contract_to(&who("token"));
        flyby_tasks::register_mock_contract(&env).deploy_contract_to(&who("tasks"));
        flyby_feed::register_mock_contract(&env).deploy_contract_to(&who("feed"));
        ::predict::register_mock_contract(&env).deploy_contract_to(&who("predict"));
        for name in [
            "operator", "port", "token", "tasks", "feed", "alice", "bob", "carol",
        ] {
            env.setup_grant_storage_tokens(&who(name), 1_000_000_000);
        }
        // Not by the real clock, as a busy machine is slow.
        env.set_block_time_step(Some(TimeSpan::new(1_000_000)));
        env.setup_grant_storage_tokens(&who("predict"), tokens);
        let mut g = Game { env, start: 0 };
        g.run("operator", || {
            port().initialize(&who("operator"));
            token().initialize(&who("port"));
            feed().initialize(&who("operator"));
            game().initialize(&Config {
                port: Address::new(who("port")),
                home: HOME,
                tasks: Address::new(who("tasks")),
                token: Address::new(who("token")),
                feed: Address::new(who("feed")),
            });
        })
        .assert_success();
        g.env.advance_block();
        g.run("operator", || port().add_token(&XLM, &who("token")))
            .assert_success();
        g.env.advance_block();
        for (n, name) in PLAYERS.into_iter().enumerate() {
            g.run("operator", move || {
                port().credit(n as u64 + 1, &XLM, &who(name), FUND * ONE)
            })
            .assert_success();
            g.env.advance_block();
            g.run(name, || {
                token().adjust_allowance(&who("predict"), FUND * ONE)
            })
            .assert_success();
        }
        let now = g
            .run("operator", get_block_timepoint)
            .assert_return_as::<TimePoint>();
        let round = ROUND * 1_000_000;
        g.start = (*now / round + 1) * round;
        g.at(0);
        g.receive(ID).assert_success();
        g
    }

    fn run<R: xdr::WriteXDR + 'static>(
        &self,
        caller: &str,
        f: impl FnOnce() -> R + std::panic::UnwindSafe + 'static,
    ) -> TransactResult {
        self.env.transact(|tx| tx.call(&who(caller)).run(f))
    }

    fn at(&self, ms: u64) {
        self.env
            .advance_block_at(TimePoint::new(self.start + ms * 1_000_000));
    }

    fn balance(&self, name: &'static str) -> i128 {
        let held: i128 = self
            .run("operator", move || token().get_balance_of(&who(name)))
            .assert_return_as();
        assert_eq!(held % ONE, 0);
        held / ONE
    }

    fn receive(&self, arrival: u64) -> TransactResult {
        self.receive_from(arrival, HOME)
    }

    fn receive_from(&self, arrival: u64, app: StellarAddress) -> TransactResult {
        self.lend(arrival, app, Vec::new())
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

    /// Rounds in these tests count from the one that is open at 0 ms.
    fn number(&self, round: u64) -> u64 {
        self.start / 1_000_000 / ROUND + round - 1
    }

    fn price(&self, ms: u64, price: u64) {
        self.at(ms);
        self.run("operator", move || feed().push(price, 0, u64::MAX))
            .assert_success();
    }

    /// The price when a round starts to run and when it ends, and the timer after that.
    fn play(&self, round: u64, start: u64, end: u64) -> TransactResult {
        self.price(round * ROUND + 10, start);
        self.price((round + 1) * ROUND + 10, end);
        self.at((round + 1) * ROUND + 1000);
        self.tick(round)
    }

    fn tick(&self, round: u64) -> TransactResult {
        let tag = self.number(round);
        let ticked = self.run("operator", move || {
            FlybyTasksClient::new(&who("tasks")).run(&who("predict"), tag)
        });
        self.env.advance_block();
        ticked
    }

    fn stake(&self, name: &str, round: u64, up: bool, amount: i128) -> TransactResult {
        let round = self.number(round);
        self.run(name, move || game().stake(round, up, amount * ONE))
    }

    /// Someone new stakes, with money from Bob.
    fn enter(&self, name: &str, round: u64, up: bool) -> TransactResult {
        let player = who(name);
        self.run("bob", move || token().transfer(&player, ONE))
            .assert_success();
        self.env.advance_block();
        self.run(name, || token().adjust_allowance(&who("predict"), ONE))
            .assert_success();
        self.env.advance_block();
        self.stake(name, round, up, 1)
    }

    fn claim(&self, name: &str, round: u64) -> TransactResult {
        let round = self.number(round);
        let claimed = self.run(name, move || game().claim(round));
        self.env.advance_block();
        claimed
    }

    fn result(&self, round: u64) -> Option<Closed> {
        let round = self.number(round);
        self.run("operator", move || game().result(round))
            .assert_return_as()
    }

    fn outcome(&self, round: u64) -> Option<Outcome> {
        self.result(round).map(|closed| closed.outcome)
    }

    fn market(&self) -> Option<Market> {
        self.run("operator", || game().market()).assert_return_as()
    }

    fn balances(&self) -> [i128; 3] {
        PLAYERS.map(|name| self.balance(name))
    }
}

fn fails(result: TransactResult, with: PredictError) {
    assert_eq!(result.assert_abort_as::<PredictError>(), with);
}

/// What is told to Stellar.
struct Told {
    /// How many had stakes, and how many of them went up and down.
    counts: [u64; 3],
    /// What the market holds and owes, in tenths of an XLM.
    money: [i128; 2],
    /// Newest first, with both prices and the outcome.
    rounds: Vec<(u64, [u64; 2], u8)>,
}

fn told(result: &TransactResult) -> Vec<Told> {
    let read = |state: &[u8]| {
        assert_eq!(state.len(), STATE);
        let number = |at: usize| u64::from_be_bytes(state[at..at + 8].try_into().unwrap());
        let amount = |at: usize| i128::from_be_bytes(state[at..at + 16].try_into().unwrap());
        let rounds = (0..KEPT)
            .map(|i| 56 + i * 57)
            .take_while(|at| number(*at) > 0);
        Told {
            counts: [0, 8, 16].map(number),
            money: [24, 40].map(amount),
            rounds: rounds
                .map(|at| (number(at), [8, 16].map(|i| number(at + i)), state[at + 56]))
                .collect(),
        }
    };
    let sent = result.filter_events::<CommitEvent>(&who("port"));
    sent.iter()
        .map(|e| read(e.payload().state.as_slice()))
        .collect()
}

/// The newest round in each word to Stellar.
fn commits(result: &TransactResult) -> Vec<u64> {
    told(result).iter().map(|told| told.rounds[0].0).collect()
}

#[test]
fn the_side_that_is_right_wins_what_it_matched() {
    let g = Game::new();
    g.at(1000);
    g.stake("alice", 1, true, 100).assert_success();
    g.env.advance_block();
    g.stake("bob", 1, true, 300).assert_success();
    g.stake("carol", 1, false, 100).assert_success();
    g.price(ROUND + 10, 500);
    assert_eq!(
        g.market().unwrap(),
        Market {
            id: ID,
            open: g.number(2),
            start: None
        }
    );
    g.at(ROUND + 1000);
    assert_eq!(g.market().unwrap().start, Some(500));
    g.price(2 * ROUND + 10, 501);
    g.at(2 * ROUND + 500);
    fails(g.claim("alice", 1), PredictError::NotOver);
    g.at(2 * ROUND + 999);
    assert_eq!(g.outcome(1), None);
    g.at(2 * ROUND + 1000);
    assert_eq!(commits(&g.tick(1)), [g.number(1)]);
    assert_eq!(g.outcome(1), Some(Outcome::Up));
    // Carol's stake was matched in full, and is lost. Her claim only deletes it.
    for name in PLAYERS {
        g.claim(name, 1).assert_success();
        fails(g.claim(name, 1), PredictError::NothingToClaim);
    }
    assert_eq!(g.balances(), [1025, 1075, 900]);
    assert_eq!(g.balance("predict"), 0);
}

#[test]
fn a_last_second_stake_on_the_empty_side_can_win_only_as_much_as_it_risks() {
    for (end, balances) in [(499, [999, 1001, 1000]), (501, [1001, 999, 1000])] {
        let g = Game::new();
        g.at(1000);
        g.stake("alice", 1, true, 900).assert_success();
        g.at(ROUND - CLOSED_MS - 1);
        g.stake("bob", 1, false, 1).assert_success();
        g.play(1, 500, end).assert_success();
        g.claim("alice", 1).assert_success();
        g.claim("bob", 1).assert_success();
        assert_eq!(g.balances(), balances);
        assert_eq!(g.balance("predict"), 0);
    }
}

/// Whatever is staked, a round pays out what came in, and nobody risks more than was matched.
#[test]
fn a_round_pays_all_it_holds_and_never_more() {
    let mut seed = 7u64;
    let mut random = |most: i128| {
        seed = seed
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (seed >> 33) as i128 % most + 1
    };
    for n in 0..2000 {
        let most = [3, 1000, MOST][n % 3];
        let ups: Vec<i128> = (0..random(4)).map(|_| random(most)).collect();
        let downs: Vec<i128> = (0..random(4)).map(|_| random(most)).collect();
        let (up, down) = (ups.iter().sum::<i128>(), downs.iter().sum::<i128>());
        let matched = up.min(down);
        for outcome in [Outcome::Up, Outcome::Down, Outcome::Void] {
            let closed = Closed {
                outcome,
                start: 1,
                end: 2,
                up,
                down,
            };
            let paid_up: i128 = ups.iter().map(|&mine| closed.due(mine, 0)).sum();
            let paid_down: i128 = downs.iter().map(|&mine| closed.due(0, mine)).sum();
            let lost = (up + down) - (paid_up + paid_down);
            // Less than one unit for each stake is lost to rounding.
            assert!(
                (0..(ups.len() + downs.len()) as i128).contains(&lost),
                "{lost} of {up} and {down}"
            );
            let (won, risked) = match outcome {
                Outcome::Up => (paid_up - up, down - paid_down),
                Outcome::Down => (paid_down - down, up - paid_up),
                Outcome::Void => (0, 0),
            };
            assert!(won <= matched && risked < matched + 4);
            for &mine in &ups {
                assert!(
                    outcome == Outcome::Down || (mine..=2 * mine).contains(&closed.due(mine, 0))
                );
            }
            for &mine in &downs {
                assert!(outcome == Outcome::Up || (mine..=2 * mine).contains(&closed.due(0, mine)));
            }
        }
    }
}

#[test]
fn a_lower_price_pays_the_other_side() {
    let g = Game::new();
    g.at(1000);
    g.stake("alice", 1, true, 100).assert_success();
    g.env.advance_block();
    g.stake("carol", 1, false, 50).assert_success();
    g.play(1, 500, 499).assert_success();
    g.claim("carol", 1).assert_success();
    assert_eq!(g.balances(), [900, 1000, 1050]);
    assert_eq!(g.balance("predict"), 50);
    g.claim("alice", 1).assert_success();
    assert_eq!(g.balances(), [950, 1000, 1050]);
    assert_eq!(g.balance("predict"), 0);
}

#[test]
fn a_second_with_two_prices_counts_as_the_middle() {
    let g = Game::new();
    g.at(1000);
    g.stake("alice", 1, true, 100).assert_success();
    g.env.advance_block();
    g.stake("carol", 1, false, 100).assert_success();
    g.price(ROUND + 10, 200);
    g.price(ROUND + 500, 100);
    g.price(2 * ROUND + 10, 140);
    g.at(2 * ROUND + 1000);
    g.tick(1).assert_success();
    let closed = g.result(1).unwrap();
    assert_eq!(
        (closed.start, closed.end, closed.outcome),
        (150, 140, Outcome::Down)
    );
}

#[test]
fn a_round_that_decides_nothing_gives_everything_back() {
    // One side only, a price that stood still, and one missing at the start or at the end.
    for (both, start, end) in [
        (false, 500, 600),
        (true, 600, 600),
        (true, 0, 600),
        (true, 500, 0),
    ] {
        let g = Game::new();
        g.at(1000);
        g.stake("alice", 1, true, 100).assert_success();
        g.env.advance_block();
        if both {
            g.stake("bob", 1, false, 300).assert_success();
        }
        for (ms, price) in [(ROUND, start), (2 * ROUND, end)] {
            if price > 0 {
                g.price(ms + 10, price);
            }
        }
        g.at(2 * ROUND + WAIT * 1000);
        g.tick(1).assert_success();
        assert_eq!(g.outcome(1), Some(Outcome::Void));
        g.claim("alice", 1).assert_success();
        assert_eq!(g.claim("bob", 1).is_success(), both);
        assert_eq!(g.balances(), [FUND; 3]);
    }
}

/// Or whoever is losing could hold up the session for that second, and take their stake back.
#[test]
fn a_round_whose_last_second_has_no_price_ends_with_the_next() {
    for gap in [1, 2, 7, WAIT - 1] {
        let g = Game::new();
        g.at(1000);
        g.stake("alice", 1, true, 100).assert_success();
        g.env.advance_block();
        g.stake("bob", 1, false, 100).assert_success();
        g.price(ROUND + 10, 500);
        g.price(2 * ROUND - 2000, 900);
        g.at(2 * ROUND + gap * 1000);
        assert_eq!(g.outcome(1), None);
        fails(g.claim("alice", 1), PredictError::NotOver);
        g.price(2 * ROUND + gap * 1000 + 500, 400);
        g.price(2 * ROUND + (gap + 1) * 1000 + 500, 800);
        g.tick(1).assert_success();
        assert_eq!(
            (g.outcome(1), g.result(1).unwrap().end),
            (Some(Outcome::Down), 400)
        );
        g.claim("bob", 1).assert_success();
        assert_eq!(g.balances(), [900, 1100, 1000]);
    }
}

/// The clock and the feed decide a round, so a session that stalls or a timer that is late
/// or never comes cannot make it longer, or change who won.
#[test]
fn a_late_end_changes_nothing() {
    let play = |late: u64, timer: bool| {
        let g = Game::new();
        g.at(1000);
        g.stake("alice", 1, true, 100).assert_success();
        g.env.advance_block();
        g.stake("bob", 1, false, 100).assert_success();
        g.price(ROUND + 10, 500);
        g.price(2 * ROUND + 10, 501);
        // Whoever waited for this price would have liked the round to last.
        g.price(2 * ROUND + 5000, 400);
        g.at(2 * ROUND + 5000 + late);
        let ends = if late < FORGOTTEN * 1000 - ROUND {
            Outcome::Up
        } else {
            Outcome::Void
        };
        assert_eq!(g.outcome(1), Some(ends));
        if timer {
            g.tick(1).assert_success();
        }
        let first = g.claim("alice", 1);
        assert_eq!(commits(&first).len(), !timer as usize);
        g.claim("bob", 1).assert_success();
        assert_eq!(g.balance("predict"), 0);
        (g.result(1), g.balances())
    };
    let (closed, balances) = play(0, true);
    assert_eq!((closed.unwrap().start, closed.unwrap().end), (500, 501));
    assert_eq!(balances, [1100, 900, 1000]);
    for (late, timer) in [
        (ROUND, true),
        (3 * ROUND, true),
        (0, false),
        (86_400_000, false),
    ] {
        assert_eq!(play(late, timer), (closed, balances));
    }
    // Then the feed forgets the start, and a while later the end. Everyone gets their stake back.
    for late in [FORGOTTEN * 1000 - ROUND, 2 * FORGOTTEN * 1000] {
        let (closed, balances) = play(late, false);
        assert_eq!(closed.unwrap().outcome, Outcome::Void);
        assert_eq!(balances, [1000, 1000, 1000]);
    }
}

#[test]
fn a_round_ended_late_does_not_replace_a_newer_one_on_stellar() {
    let g = Game::new();
    for round in [1, 2] {
        g.at((round - 1) * ROUND + 1000);
        g.stake("alice", round, true, 100).assert_success();
        g.env.advance_block();
        g.stake("bob", round, false, 100).assert_success();
    }
    g.price(ROUND + ROUND * 2 / 3, 500);
    assert_eq!(commits(&g.play(2, 500, 501)), [g.number(2)]);
    let told = told(&g.claim("alice", 1)).remove(0);
    assert_eq!(told.counts, [2, 1, 0]);
    // The older one takes its place below. Its price stood still.
    assert_eq!(
        told.rounds,
        [
            (g.number(2), [500, 501], Outcome::Up as u8),
            (g.number(1), [500, 500], Outcome::Void as u8)
        ]
    );
}

#[test]
fn stellar_is_told_of_the_latest_rounds_and_of_all_the_money() {
    let g = Game::new();
    let rounds = KEPT as u64 + 2;
    let end = |round: u64| {
        g.price((round + 1) * ROUND + 10, 500 + round);
        g.at((round + 1) * ROUND + 1000);
        let tag = g.number(round);
        g.run("operator", move || {
            FlybyTasksClient::new(&who("tasks")).run(&who("predict"), tag)
        })
    };
    let mut staked = 0;
    for round in 1..=rounds {
        // In the block in which the round two before ends, if there is one, and neither waits for the other.
        let ended = (round > 2).then(|| end(round - 2));
        if ended.is_none() {
            g.at((round - 1) * ROUND + 1000);
        }
        g.stake("alice", round, true, 10).assert_success();
        g.env.advance_block();
        g.stake("bob", round, false, 30).assert_success();
        if let Some(ended) = ended {
            let told = told(&ended).remove(0);
            assert_eq!((told.counts[0], told.money), (round - 2, [staked * ONE; 2]));
            let kept: Vec<u64> = (1..round - 1)
                .rev()
                .take(KEPT)
                .map(|n| g.number(n))
                .collect();
            assert_eq!(told.rounds.iter().map(|r| r.0).collect::<Vec<_>>(), kept);
        }
        staked += 40;
    }
    // What was claimed is no longer held or owed.
    g.claim("alice", 1).assert_success();
    g.claim("bob", 1).assert_success();
    let told = told(&end(rounds - 1)).remove(0);
    assert_eq!(told.counts, [rounds - 1, rounds - 2, 0]);
    assert_eq!(told.money, [(staked - 40) * ONE; 2]);
}

#[test]
fn what_three_winners_cannot_share_evenly_stays_held_and_owed() {
    let g = Game::new();
    g.at(1000);
    for (name, up) in [
        ("alice", true),
        ("bob", true),
        ("carol", true),
        ("alice", false),
    ] {
        g.stake(name, 1, up, 1).assert_success();
        g.env.advance_block();
    }
    g.play(1, 500, 501).assert_success();
    for name in PLAYERS {
        g.claim(name, 1).assert_success();
    }
    // It tells of the money when a round ends, and the release ends this one.
    g.stake("bob", 3, true, 1).assert_success();
    g.env.advance_block();
    let released = g.run("operator", || {
        FlybyAppClient::new(&who("predict")).flyby_release(ID)
    });
    // Each winner got 1,000,000 back and a third of as much.
    assert_eq!(told(&released).remove(0).money, [ONE + 1; 2]);
}

#[test]
fn a_round_older_than_all_that_are_kept_is_counted_and_replaces_none() {
    let g = Game::new();
    let newer: Vec<_> = (1..=KEPT as u64).map(|n| 1 + 2 * n).collect();
    let stake = |round: u64| {
        g.at((round - 1) * ROUND + 2000);
        g.stake("alice", round, true, 10).assert_success();
        g.env.advance_block();
        g.stake("bob", round, false, 10).assert_success();
    };
    stake(1);
    g.price(ROUND + 10, 500);
    g.price(2 * ROUND + 10, 501);
    for round in &newer {
        stake(*round);
        g.play(*round, 500 + round, 501 + round).assert_success();
    }
    let late = g.claim("alice", 1);
    late.assert_success();
    let told = told(&late).remove(0);
    let all = newer.len() as u64 + 1;
    assert_eq!(told.counts, [all, all, 0]);
    let kept: Vec<_> = told.rounds.iter().map(|r| r.0).collect();
    let newest: Vec<_> = newer.iter().rev().map(|n| g.number(*n)).collect();
    assert_eq!(kept, newest);
}

/// The money it tells of moves with every bet and claim, and that must not hold up the end of a round.
#[test]
fn a_round_ends_in_a_block_with_bets_and_claims() {
    let g = Game::new();
    for round in [1, 2] {
        g.at((round - 1) * ROUND + 1000);
        g.stake("alice", round, true, 10).assert_success();
        g.env.advance_block();
        g.stake("bob", round, false, 10).assert_success();
        g.price(round * ROUND + 10, 500 + round);
    }
    g.at(2 * ROUND + 1000);
    g.tick(1).assert_success();
    g.price(3 * ROUND + 10, 600);
    g.at(3 * ROUND + 1000);
    let [first, second, open] = [1, 2, 4].map(|n| g.number(n));
    g.run("alice", move || game().claim(first)).assert_success();
    g.run("carol", move || game().stake(open, true, ONE))
        .assert_success();
    let ended = g.run("operator", move || {
        FlybyTasksClient::new(&who("tasks")).run(&who("predict"), second)
    });
    ended.assert_success();
    // The money is what it was as the block began: before alice took 20 and carol staked 1.
    let told = told(&ended).remove(0);
    assert_eq!((told.counts, told.money), ([2, 2, 0], [40 * ONE; 2]));
    g.env.advance_block();
    assert_eq!(g.balance("predict"), 21);
}

#[test]
fn a_market_that_comes_back_counts_on() {
    let g = Game::new();
    for (round, end) in [(1, 501), (4, 400)] {
        g.at((round - 1) * ROUND + 1000);
        g.stake("alice", round, true, 10).assert_success();
        g.env.advance_block();
        g.stake("bob", round, false, 10).assert_success();
        g.play(round, 500, end).assert_success();
        if round == 4 {
            break;
        }
        let released = g.run("operator", || {
            FlybyAppClient::new(&who("predict")).flyby_release(ID)
        });
        let sent = released.filter_events::<CommitEvent>(&who("port"));
        let home = sent[0].payload().state.as_slice().to_vec();
        g.env.advance_block();
        let short = home[..57].to_vec();
        fails(g.lend(ID + 1, HOME, short), PredictError::WrongMarket);
        g.lend(ID + 1, HOME, home).assert_success();
    }
    g.at(6 * ROUND + 1000);
    g.stake("alice", 7, true, 10).assert_success();
    let told = told(&g.play(7, 500, 500)).remove(0);
    assert_eq!(told.counts, [3, 1, 1]);
    let kept: Vec<_> = told.rounds.iter().map(|r| r.0).collect();
    assert_eq!(kept, [7, 4, 1].map(|n| g.number(n)));
}

/// Stellar has to know of every stake that the session took before the market left.
#[test]
fn no_stake_and_release_fit_in_one_block() {
    for (before, up) in [(false, true), (true, true), (true, false)] {
        for is_stake_first in [true, false] {
            let g = Game::new();
            let release = || {
                g.run("operator", || {
                    FlybyAppClient::new(&who("predict")).flyby_release(ID)
                })
            };
            g.at(1000);
            if before {
                g.stake("alice", 1, true, 10).assert_success();
                g.env.advance_block();
            }
            // Stakes fit in one block with each other.
            if is_stake_first {
                g.stake("bob", 1, up, 10).assert_success();
                if before {
                    g.stake("carol", 1, up, 10).assert_success();
                }
                assert!(!release().is_success());
                g.env.advance_block();
            }
            let released = release();
            released.assert_success();
            if !is_stake_first {
                assert!(!g.stake("bob", 1, up, 10).is_success());
            }
            let held = 10 * i128::from(before)
                + if is_stake_first {
                    10 + 10 * i128::from(before)
                } else {
                    0
                };
            if held > 0 {
                let last = told(&released).remove(0);
                assert_eq!((last.counts, last.money), ([1, 0, 0], [held * ONE; 2]));
            }
            g.env.advance_block();
            for name in ["alice", "bob", "carol"] {
                g.claim(name, 1);
            }
            assert_eq!(g.balances(), [1000, 1000, 1000]);
        }
    }
}

/// The session stood still while they ran, so no timer came.
#[test]
fn a_market_that_goes_home_takes_older_rounds_along() {
    let g = Game::new();
    for (round, end) in [(1, 500), (2, 501)] {
        g.at((round - 1) * ROUND + 1000);
        g.stake("alice", round, true, 10).assert_success();
        g.env.advance_block();
        g.stake("bob", round, false, 10).assert_success();
        g.price(round * ROUND + 10, end);
    }
    g.price(3 * ROUND + 10, 400);
    g.at(8 * ROUND + 1000);
    g.stake("carol", 9, true, 5).assert_success();
    g.env.advance_block();
    let released = g.run("operator", || {
        FlybyAppClient::new(&who("predict")).flyby_release(ID)
    });
    released.assert_success();
    let home = released.filter_events::<CommitEvent>(&who("port"));
    let home = home[0].payload().state.as_slice().to_vec();
    let last = told(&released).remove(0);
    assert_eq!(last.counts, [3, 1, 1]);
    let kept: Vec<_> = last.rounds.iter().map(|r| (r.0, r.2)).collect();
    assert_eq!(kept, [(g.number(9), 2), (g.number(2), 1), (g.number(1), 0)]);
    g.env.advance_block();
    // A late claim changes nothing that Stellar has.
    g.lend(ID + 1, HOME, home).assert_success();
    g.env.advance_block();
    for (name, round) in [("alice", 1), ("alice", 2), ("bob", 2), ("carol", 9)] {
        let claimed = g.claim(name, round);
        claimed.assert_success();
        assert!(told(&claimed).is_empty());
    }
    assert_eq!(g.balances(), [1000, 1000, 1000]);
    g.at(10 * ROUND + 1000);
    g.stake("alice", 11, true, 10).assert_success();
    let next = told(&g.play(11, 500, 500)).remove(0);
    assert_eq!(next.counts, [4, 1, 1]);
}

#[test]
fn stakes_are_for_the_round_that_the_clock_has_open() {
    let g = Game::new();
    let last = ROUND - CLOSED_MS;
    g.at(last - 1);
    g.stake("alice", 1, true, 100).assert_success();
    fails(g.stake("alice", 2, true, 100), PredictError::Closed);
    let open = g.number(1);
    for amount in [ONE - 1, 0, -1, MOST + 1] {
        let stake = move || game().stake(open, true, amount);
        fails(g.run("alice", stake), PredictError::BadAmount);
    }
    for ms in [last, ROUND - 1, ROUND] {
        g.at(ms);
        fails(g.stake("bob", 1, true, 100), PredictError::Closed);
    }
    fails(g.claim("alice", 1), PredictError::NotOver);
    g.stake("bob", 2, true, 100).assert_success();
}

#[test]
fn a_bot_that_answers_too_late_leaves_the_stake_uncovered_and_it_comes_back() {
    let g = Game::new();
    let last = ROUND - CLOSED_MS;
    g.at(last - 1);
    g.stake("alice", 1, true, 100).assert_success();
    g.at(last);
    fails(g.stake("bob", 1, false, 100), PredictError::Closed);
    g.play(1, 500, 400).assert_success();
    assert_eq!(g.outcome(1), Some(Outcome::Void));
    g.claim("alice", 1).assert_success();
    assert_eq!(g.balances(), [FUND; 3]);
}

/// Each takes stakes while the one before runs and the one before that ends.
#[test]
fn three_rounds_in_a_row_each_pay_by_their_own_prices() {
    let g = Game::new();
    let prices = [500, 510, 490, 495];
    for round in 1..=4 {
        let from = (round - 1) * ROUND;
        if round > 1 {
            g.price(from + 10, prices[round as usize - 2]);
        }
        g.at(from + 1000);
        if round > 2 {
            let ended = g.tick(round - 2);
            ended.assert_success();
            assert_eq!(commits(&ended), [g.number(round - 2)]);
        }
        g.stake("alice", round, true, 10).assert_success();
        g.env.advance_block();
        g.stake("bob", round, false, 10).assert_success();
        assert_eq!(g.market().unwrap().open, g.number(round));
    }
    g.price(4 * ROUND + 10, prices[3]);
    // Its first stake came within a millisecond, and the timer counts whole ones.
    g.at(4 * ROUND + 1001);
    assert_eq!(commits(&g.tick(3)), [g.number(3)]);
    assert_eq!(
        [1, 2, 3, 4].map(|round| g.outcome(round)),
        [
            Some(Outcome::Up),
            Some(Outcome::Down),
            Some(Outcome::Up),
            None
        ]
    );
    for round in 1..=3 {
        g.claim("alice", round).assert_success();
        g.claim("bob", round).assert_success();
    }
    // Both still have 10 in the fourth.
    assert_eq!(g.balances(), [FUND, FUND - 20, FUND]);
    assert_eq!(g.balance("predict"), 20);
}

/// The feed is silent from before the second round starts until after it ends, but not for `WAIT`.
#[test]
fn a_silence_longer_than_a_round_gives_that_round_back_and_no_other() {
    let g = Game::new();
    for round in 1..=3 {
        g.at((round - 1) * ROUND + 1000);
        g.stake("alice", round, true, 10).assert_success();
        g.env.advance_block();
        g.stake("bob", round, false, 10).assert_success();
        if round == 1 {
            g.price(ROUND + 10, 500);
        }
    }
    g.at(3 * ROUND + 1000);
    assert_eq!([1, 2, 3].map(|round| g.outcome(round)), [None; 3]);
    // The first price after it ends the first round, and both starts and ends the second.
    g.price(3 * ROUND + 2000, 600);
    g.price(4 * ROUND + 10, 700);
    g.at(4 * ROUND + 1000);
    for round in 1..=3 {
        g.tick(round).assert_success();
    }
    assert_eq!(
        [1, 2, 3].map(|round| g.outcome(round).unwrap()),
        [Outcome::Up, Outcome::Void, Outcome::Up]
    );
    let start = g.result(3).unwrap().start;
    assert_eq!(start, 600);
    for round in 1..=3 {
        g.claim("alice", round).assert_success();
        g.claim("bob", round).assert_success();
    }
    assert_eq!(g.balances(), [FUND + 20, FUND - 20, FUND]);
    assert_eq!(g.balance("predict"), 0);
}

/// Even if a silent source's price were posted for two seconds more.
#[test]
fn no_round_starts_at_a_price_from_before_stakes_closed() {
    let g = Game::new();
    let last = ROUND - CLOSED_MS;
    g.at(1000);
    g.stake("alice", 1, true, 100).assert_success();
    g.at(last - 1);
    g.stake("bob", 1, false, 100).assert_success();
    g.price(last - 1 + 2000, 500);
    g.price(ROUND, 600);
    g.price(2 * ROUND, 700);
    g.at(2 * ROUND + 1000);
    assert_eq!(g.result(1).unwrap().start, 600);
}

#[test]
fn only_the_timer_contract_ticks_and_only_the_port_delivers() {
    let g = Game::new();
    let tick = || FlybyTickClient::new(&who("predict")).flyby_tick(1);
    fails(g.run("alice", tick), PredictError::NotAllowed);
    let forged = || {
        let key = b"record".as_slice().try_into().unwrap();
        let (state, data) = (
            [].as_slice().try_into().unwrap(),
            [].as_slice().try_into().unwrap(),
        );
        FlybyAppClient::new(&who("predict")).flyby_receive(ID + 1, &HOME, key, state, data)
    };
    fails(g.run("alice", forged), PredictError::NotAllowed);
}

#[test]
fn there_is_one_market_and_it_is_its_own() {
    let g = Game::new();
    g.env.advance_block();
    let release = |id: u64| move || FlybyAppClient::new(&who("predict")).flyby_release(id);
    fails(g.receive(ID + 1), PredictError::WrongMarket);
    fails(
        g.run("operator", release(ID + 1)),
        PredictError::WrongMarket,
    );
    g.run("operator", release(ID)).assert_success();
    g.env.advance_block();
    fails(
        g.receive_from(ID + 1, StellarAddress::Contract([9; 32])),
        PredictError::Stranger,
    );
    fails(g.run("operator", release(ID)), PredictError::WrongMarket);
    g.receive(ID + 1).assert_success();
}

#[test]
fn the_timer_comes_once_the_second_that_decides_is_over() {
    let g = Game::new();
    g.at(1000);
    g.stake("alice", 1, true, 100).assert_success();
    g.env.advance_block();
    let round = g.number(1);
    let task = move || FlybyTasksClient::new(&who("tasks")).task(&who("predict"), round);
    let task = g
        .run("operator", task)
        .assert_return_as::<Option<Task>>()
        .unwrap();
    assert_eq!(
        (*task.due / 1_000_000, task.left),
        ((round + 2) * ROUND + 1000, 1)
    );
}

#[test]
fn one_claim_in_a_block() {
    let g = Game::new();
    g.at(1000);
    g.stake("alice", 1, true, 100).assert_success();
    g.env.advance_block();
    g.stake("bob", 1, false, 100).assert_success();
    g.price(ROUND, 500);
    g.price(2 * ROUND, 600);
    g.at(2 * ROUND + 1000);
    let round = g.number(1);
    // The first claim ends the round, so another has to wait for the next block.
    g.run("alice", move || game().claim(round)).assert_success();
    assert!(!g.run("alice", move || game().claim(round)).is_success());
    assert!(!g.run("bob", move || game().claim(round)).is_success());
    g.env.advance_block();
    g.claim("bob", 1).assert_success();
    assert_eq!(g.balances(), [1100, 900, 1000]);
}

#[test]
fn a_market_that_goes_home_leaves_every_stake_to_claim() {
    let g = Game::new();
    g.at(1000);
    g.stake("alice", 1, true, 100).assert_success();
    g.env.advance_block();
    g.stake("bob", 1, false, 100).assert_success();
    g.price(ROUND, 500);
    g.at(ROUND + 1000);
    g.stake("alice", 2, true, 100).assert_success();
    g.env.advance_block();
    g.stake("bob", 2, false, 100).assert_success();
    // Round 1 is over, and its timer has not come yet.
    g.price(2 * ROUND, 501);
    g.at(2 * ROUND + 1000);
    g.stake("carol", 3, false, 100).assert_success();
    g.env.advance_block();
    let release = || FlybyAppClient::new(&who("predict")).flyby_release(ID);
    fails(g.run("alice", release), PredictError::NotAllowed);
    let released = g.run("operator", release);
    // Round 3 is the last that anyone had a stake in.
    assert_eq!(commits(&released), [g.number(3)]);
    g.env.advance_block();
    assert_eq!(g.market(), None);
    fails(g.stake("alice", 3, true, 1), PredictError::WrongMarket);
    assert_eq!(
        [1, 2, 3].map(|n| g.outcome(n)),
        [Outcome::Up, Outcome::Void, Outcome::Void].map(Some)
    );
    // The timer of a round ends quietly, and nothing reaches Stellar.
    assert!(commits(&g.tick(1)).is_empty());
    // Back while round 3 would still take stakes: that one is over.
    g.receive(ID + 1).assert_success();
    g.env.advance_block();
    assert_eq!(g.market().unwrap().id, ID + 1);
    fails(g.stake("alice", 3, true, 1), PredictError::Closed);
    for (name, round) in [
        ("alice", 1),
        ("bob", 1),
        ("alice", 2),
        ("bob", 2),
        ("carol", 3),
    ] {
        g.claim(name, round).assert_success();
    }
    assert_eq!(g.balances(), [1100, 900, 1000]);
    g.at(3 * ROUND);
    g.stake("alice", 4, true, 1).assert_success();
}

/// It goes over the rounds that had not ended, and those before are off its list.
#[test]
fn a_release_costs_the_same_however_many_rounds_there_were() {
    let gas = |rounds: u64| {
        let g = Game::funded(TestEnvironment::default(), 1_000_000_000);
        for round in (0..rounds).map(|n| 1 + 2 * n) {
            g.at((round - 1) * ROUND + 2000);
            g.stake("alice", round, true, 1).assert_success();
            g.env.advance_block();
            g.play(round, 500, 501).assert_success();
        }
        g.run("operator", || {
            let before = gas_remaining();
            FlybyAppClient::new(&who("predict")).flyby_release(ID);
            before - gas_remaining()
        })
        .assert_return_as::<u64>()
    };
    assert_eq!(gas(12), gas(KEPT as u64 + 20));
}

/// Its result stays for good, and a new market has 210 tokens of 10,000,000 units: enough for 105,000 rounds at this most.
#[test]
fn a_round_that_everyone_claimed_leaves_little_in_storage() {
    let rounds = |tokens: i64| {
        let g = Game::funded(TestEnvironment::default(), tokens);
        for n in 0.. {
            let round = 1 + 2 * n;
            g.at((round - 1) * ROUND + 2000);
            let first = g.stake("alice", round, true, 1).is_success();
            g.env.advance_block();
            if !first || !g.stake("bob", round, false, 1).is_success() {
                return n as i64;
            }
            g.play(round, 500, 501).assert_success();
            g.claim("alice", round).assert_success();
            g.claim("bob", round).assert_success();
        }
        unreachable!()
    };
    let each = 400_000 / (rounds(800_000) - rounds(400_000));
    assert!(each < 20_000, "{each} units a round");
}

/// Strangers can use up what the contract has for storage, but not what a round needs to end.
#[test]
fn a_round_with_stakes_ends_without_any_new_storage() {
    for release in [false, true] {
        let g = Game::funded(TestEnvironment::default(), 400_000);
        g.at(1000);
        g.stake("alice", 1, true, 10).assert_success();
        g.at(ROUND);
        let mut stakes = 0;
        // Whoever comes last may be too late, but only for the next round.
        loop {
            g.env.advance_block();
            let name = format!("stranger{stakes}");
            if !g.enter(&name, 2, stakes % 2 == 0).is_success() {
                break;
            }
            stakes += 1;
            assert!(stakes < 100, "It never runs out");
        }
        assert!(stakes > 0);
        g.env.advance_block();
        let ended = if release {
            g.run("operator", || {
                FlybyAppClient::new(&who("predict")).flyby_release(ID)
            })
        } else {
            g.at(2 * ROUND + WAIT * 1000);
            g.tick(1)
        };
        ended.assert_success();
        g.env.advance_block();
        assert!(g.outcome(1).is_some());
        g.claim("alice", 1).assert_success();
        assert_eq!(g.balance("alice"), FUND);
    }
}
