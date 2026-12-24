use flyby_engine::*;
use flyby_token::ERC20Client;
use predict::*;
use thruput_sdk::*;

const HOME: StellarAddress = StellarAddress::Contract([7; 32]);
const XLM: StellarAddress = StellarAddress::Contract([8; 32]);
/// Stakes in these tests count in the smallest one there is, 0.1 XLM.
const ONE: i128 = 1_000_000;
const FUND: i128 = 1000;
const ROUND: u64 = ROUND_MS as u64;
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
    /// The market arrived at 0 ms, and everyone has 1,000.
    fn new() -> Self {
        Self::funded(TestEnvironment::no_cost(), 0)
    }

    /// The same, with this much for the market's contract to pay its storage from.
    fn funded(env: TestEnvironmentHandle, tokens: i64) -> Self {
        flyby_port::register_mock_contract(&env).deploy_contract_to(&who("port"));
        flyby_token::register_mock_contract(&env).deploy_contract_to(&who("token"));
        flyby_tasks::register_mock_contract(&env).deploy_contract_to(&who("tasks"));
        flyby_feed::register_mock_contract(&env).deploy_contract_to(&who("feed"));
        predict::register_mock_contract(&env).deploy_contract_to(&who("predict"));
        for name in ["operator", "port", "token", "tasks", "feed", "alice", "bob", "carol"] {
            env.setup_grant_storage_tokens(&who(name), 1_000_000_000);
        }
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
            g.run(name, || token().adjust_allowance(&who("predict"), FUND * ONE))
                .assert_success();
        }
        let now = g
            .run("operator", get_block_timepoint)
            .assert_return_as::<TimePoint>();
        g.start = *now + 1_000_000_000;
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
        self.run("operator", move || {
            let empty: [u8; 0] = [];
            port().receive(
                arrival,
                &who("predict"),
                &HOME,
                b"market".as_slice().try_into().unwrap(),
                empty.as_slice().try_into().unwrap(),
                empty.as_slice().try_into().unwrap(),
            )
        })
    }

    /// The timer ticks at `ms`, with a price from just before.
    fn turn(&self, ms: u64, price: u64) -> TransactResult {
        self.at(ms - 10);
        self.run("operator", move || feed().push(price, 0, u64::MAX))
            .assert_success();
        self.at(ms);
        self.tick()
    }

    fn tick(&self) -> TransactResult {
        let ticked = self.run("operator", || {
            FlybyTasksClient::new(&who("tasks")).run(&who("predict"), ID)
        });
        self.env.advance_block();
        ticked
    }

    fn stake(&self, name: &str, round: u64, up: bool, amount: i128) -> TransactResult {
        self.run(name, move || game().stake(round, up, amount * ONE))
    }

    /// Someone new stakes, with money from Bob.
    fn enter(&self, name: &str, round: u64, up: bool) -> TransactResult {
        let player = who(name);
        self.run("bob", move || token().transfer(&player, ONE)).assert_success();
        self.env.advance_block();
        self.run(name, || token().adjust_allowance(&who("predict"), ONE)).assert_success();
        self.env.advance_block();
        self.stake(name, round, up, 1)
    }

    fn claim(&self, name: &str, round: u64) -> TransactResult {
        let claimed = self.run(name, move || game().claim(round));
        self.env.advance_block();
        claimed
    }

    fn outcome(&self, round: u64) -> Option<Outcome> {
        self.run("operator", move || game().result(round))
            .assert_return_as::<Option<Closed>>()
            .map(|closed| closed.outcome)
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

fn commits(result: &TransactResult) -> usize {
    result.filter_events::<CommitEvent>(&who("port")).len()
}

#[test]
fn the_side_that_is_right_wins_what_it_matched() {
    let g = Game::new();
    g.at(1000);
    g.stake("alice", 1, true, 100).assert_success();
    g.stake("bob", 1, true, 300).assert_success();
    g.stake("carol", 1, false, 100).assert_success();
    assert_eq!(commits(&g.turn(ROUND, 500)), 0);
    assert_eq!(g.market().unwrap().start, Some(500));
    assert_eq!(g.outcome(1), None);
    let ended = g.turn(2 * ROUND, 501);
    assert_eq!(commits(&ended), 1);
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
        g.at(ROUND - CLOSED_MS as u64 - 1);
        g.stake("bob", 1, false, 1).assert_success();
        g.turn(ROUND, 500).assert_success();
        g.turn(2 * ROUND, end).assert_success();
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
        seed = seed.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
        (seed >> 33) as i128 % most + 1
    };
    for n in 0..2000 {
        let most = [3, 1000, MOST][n % 3];
        let ups: Vec<i128> = (0..random(4)).map(|_| random(most)).collect();
        let downs: Vec<i128> = (0..random(4)).map(|_| random(most)).collect();
        let (up, down) = (ups.iter().sum::<i128>(), downs.iter().sum::<i128>());
        let matched = up.min(down);
        for outcome in [Outcome::Up, Outcome::Down, Outcome::Void] {
            let closed = Closed { outcome, start: 1, end: 2, up, down };
            let paid_up: i128 = ups.iter().map(|&mine| closed.due(mine, 0)).sum();
            let paid_down: i128 = downs.iter().map(|&mine| closed.due(0, mine)).sum();
            let lost = (up + down) - (paid_up + paid_down);
            // Less than one unit for each stake is lost to rounding.
            assert!((0..(ups.len() + downs.len()) as i128).contains(&lost), "{lost} of {up} and {down}");
            let (won, risked) = match outcome {
                Outcome::Up => (paid_up - up, down - paid_down),
                Outcome::Down => (paid_down - down, up - paid_up),
                Outcome::Void => (0, 0),
            };
            assert!(won <= matched && risked < matched + 4);
            for &mine in &ups {
                assert!(outcome == Outcome::Down || (mine..=2 * mine).contains(&closed.due(mine, 0)));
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
    g.stake("carol", 1, false, 50).assert_success();
    g.turn(ROUND, 500).assert_success();
    g.turn(2 * ROUND, 499).assert_success();
    g.claim("carol", 1).assert_success();
    assert_eq!(g.balances(), [900, 1000, 1050]);
    assert_eq!(g.balance("predict"), 50);
    g.claim("alice", 1).assert_success();
    assert_eq!(g.balances(), [950, 1000, 1050]);
    assert_eq!(g.balance("predict"), 0);
}

#[test]
fn a_round_that_decides_nothing_gives_everything_back() {
    let g = Game::new();
    // One side only, in round 1. The price stands still in round 2.
    g.at(1000);
    g.stake("alice", 1, true, 100).assert_success();
    g.turn(ROUND, 500).assert_success();
    g.stake("alice", 2, true, 100).assert_success();
    g.stake("bob", 2, false, 300).assert_success();
    g.turn(2 * ROUND, 600).assert_success();
    g.turn(3 * ROUND, 600).assert_success();
    assert_eq!(g.outcome(1), Some(Outcome::Void));
    assert_eq!(g.outcome(2), Some(Outcome::Void));
    g.claim("alice", 1).assert_success();
    g.claim("alice", 2).assert_success();
    g.claim("bob", 2).assert_success();
    assert_eq!(g.balances(), [FUND; 3]);
}

#[test]
fn an_old_price_or_a_late_timer_makes_a_round_void() {
    let g = Game::new();
    g.at(1000);
    g.stake("alice", 1, true, 100).assert_success();
    g.stake("bob", 1, false, 100).assert_success();
    g.turn(ROUND, 500).assert_success();
    g.stake("alice", 2, true, 100).assert_success();
    g.stake("bob", 2, false, 100).assert_success();
    // The feed has stopped.
    g.at(2 * ROUND);
    g.tick().assert_success();
    assert_eq!(g.outcome(1), Some(Outcome::Void));
    // It is back at the end of round 2, which had no start price.
    g.turn(3 * ROUND, 700).assert_success();
    assert_eq!(g.outcome(2), Some(Outcome::Void));
    g.stake("alice", 4, true, 100).assert_success();
    g.stake("bob", 4, false, 100).assert_success();
    g.turn(4 * ROUND, 700).assert_success();
    // Round 4 ran for more than two rounds.
    g.turn(6 * ROUND + 100, 900).assert_success();
    assert_eq!(g.outcome(4), Some(Outcome::Void));
}

#[test]
fn stakes_close_before_the_price_is_read() {
    let g = Game::new();
    let last = ROUND - CLOSED_MS as u64;
    g.at(last - 1);
    g.stake("alice", 1, true, 100).assert_success();
    fails(g.stake("alice", 2, true, 100), PredictError::Closed);
    for amount in [ONE - 1, 0, -1, MOST + 1] {
        let stake = move || game().stake(1, true, amount);
        fails(g.run("alice", stake), PredictError::BadAmount);
    }
    g.at(last);
    fails(g.stake("bob", 1, true, 100), PredictError::Closed);
    fails(g.claim("alice", 1), PredictError::NotOver);
}

/// Even if a silent source's price were posted for two seconds more.
#[test]
fn no_round_starts_at_a_price_from_before_stakes_closed() {
    let g = Game::new();
    let last = ROUND - CLOSED_MS as u64;
    g.at(last - 1);
    g.stake("alice", 1, true, 100).assert_success();
    g.stake("bob", 1, false, 100).assert_success();
    g.at(last - 1 + 2000);
    g.run("operator", || feed().push(500, 0, u64::MAX)).assert_success();
    g.at(ROUND);
    g.tick().assert_success();
    g.turn(2 * ROUND, 700).assert_success();
    assert_eq!(g.outcome(1), Some(Outcome::Void));
}

#[test]
fn after_a_late_turn_stakes_still_close_before_the_price_is_read() {
    for late in [1, 3000, ROUND / 2 - 1, ROUND / 2, ROUND + 7000] {
        let g = Game::new();
        g.turn(ROUND + late, 500).assert_success();
        let mut last = 0;
        let open = g.market().unwrap().open;
        // Everyone who runs the timer does so as soon as it is due.
        for ms in (ROUND + late + 1000..5 * ROUND).step_by(1000) {
            g.at(ms);
            g.run("operator", || FlybyTasksClient::new(&who("tasks")).run(&who("predict"), ID));
            g.at(ms + 1);
            if g.market().unwrap().open > open {
                assert!(ms - last >= 3000, "late by {late}: staked at {last}, turned at {ms}");
                break;
            }
            if g.stake("alice", open, true, 1).is_success() {
                last = ms;
            }
        }
        assert_eq!(g.market().unwrap().open, open + 1);
        assert!(last > 0, "late by {late}: nobody could stake");
    }
}

/// The timer keeps its beat after a late tick, so the market has to find it again.
#[test]
fn a_late_turn_shortens_no_round() {
    for late in [3000, ROUND / 2 + 1000, ROUND - 1000, ROUND + 1000] {
        let g = Game::new();
        g.turn(ROUND + late, 500).assert_success();
        let (mut open, mut stakes) = (g.market().unwrap().open, 0);
        let mut took = vec![];
        let mut began = ROUND + late;
        for ms in (ROUND + late + 1000..5 * ROUND).step_by(1000) {
            g.at(ms);
            g.run("operator", || FlybyTasksClient::new(&who("tasks")).run(&who("predict"), ID));
            g.at(ms + 1);
            let now = g.market().unwrap().open;
            if now > open {
                assert!(ms - began >= ROUND - 1000, "late by {late}: ran {}", ms - began);
                began = ms;
                took.push(stakes);
                (open, stakes) = (now, 0);
            }
            stakes += g.stake("alice", now, true, 1).is_success() as u64;
        }
        let full = (ROUND - CLOSED_MS as u64) / 1000;
        assert!(took.len() >= 2 && took[1..].iter().all(|&s| s + 1 >= full), "late by {late}: {took:?}");
    }
}

#[test]
fn one_claim_in_a_block() {
    let g = Game::new();
    g.at(1000);
    g.stake("alice", 1, true, 100).assert_success();
    g.turn(ROUND, 500).assert_success();
    g.turn(2 * ROUND, 600).assert_success();
    g.run("alice", || game().claim(1)).assert_success();
    assert!(!g.run("alice", || game().claim(1)).is_success());
}

#[test]
fn a_market_that_goes_home_leaves_every_stake_to_claim() {
    let g = Game::new();
    g.at(1000);
    g.stake("alice", 1, true, 100).assert_success();
    g.stake("bob", 1, false, 100).assert_success();
    g.turn(ROUND, 500).assert_success();
    g.stake("carol", 2, false, 100).assert_success();
    g.env.advance_block();
    let release = || FlybyAppClient::new(&who("predict")).flyby_release(ID);
    fails(g.run("alice", release), PredictError::NotAllowed);
    let released = g.run("operator", release);
    released.assert_success();
    let home = released.filter_events::<CommitEvent>(&who("port"));
    // Round 2 is the last that anyone had a stake in.
    assert_eq!(home[0].payload().state.as_slice()[..8], 2u64.to_be_bytes());
    g.env.advance_block();
    assert_eq!(g.market(), None);
    fails(g.stake("alice", 2, true, 1), PredictError::WrongMarket);
    for (name, round) in [("alice", 1), ("bob", 1), ("carol", 2)] {
        g.claim(name, round).assert_success();
    }
    assert_eq!(g.balances(), [FUND; 3]);
    // The timer of the old market ends quietly, and a new one starts afresh.
    g.at(2 * ROUND);
    g.tick().assert_success();
    g.receive(ID + 1).assert_success();
    g.env.advance_block();
    assert_eq!(g.market().unwrap().open, 4);
    assert_eq!(g.outcome(3), None);
}

#[test]
fn anyone_can_wake_a_market_whose_timer_died() {
    let g = Game::new();
    g.at(ROUND);
    let task = || FlybyTasksClient::new(&who("tasks")).task(&who("predict"), ID);
    let due = |g: &Game| g.run("bob", task).assert_return_as::<Option<Task>>();
    let first = due(&g);
    g.run("bob", || game().wake()).assert_success();
    g.at(ROUND + 1);
    assert_eq!(due(&g), first);
    g.at(ROUND + GIVEN_UP_MS + 1);
    g.run("bob", || game().wake()).assert_success();
    g.env.advance_block();
    let second = due(&g);
    assert_ne!(second, first);
    // Calling it again does not put the turn off.
    g.at(ROUND + GIVEN_UP_MS + 5000);
    g.run("bob", || game().wake()).assert_success();
    g.env.advance_block();
    assert_eq!(due(&g), second);
}

/// Strangers can use up what the contract has for storage, but not what a round needs to end.
#[test]
fn a_round_with_stakes_ends_without_any_new_storage() {
    for release in [false, true] {
        let g = Game::funded(TestEnvironment::default(), 400_000);
        g.at(1000);
        g.stake("alice", 1, true, 10).assert_success();
        g.turn(ROUND, 500).assert_success();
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
            g.run("operator", || FlybyAppClient::new(&who("predict")).flyby_release(ID))
        } else {
            g.turn(2 * ROUND, 501)
        };
        ended.assert_success();
        g.env.advance_block();
        assert!(g.outcome(1).is_some());
        g.claim("alice", 1).assert_success();
        assert_eq!(g.balance("alice"), FUND);
    }
}
