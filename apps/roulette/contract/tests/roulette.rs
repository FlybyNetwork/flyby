use core::cell::Cell;
use flyby_engine::*;
use flyby_random::prover::{key, prove, value};
use flyby_token::ERC20Client;
use roulette::*;
use thruput_sdk::*;

/// The operator's.
const SECRET: u64 = 1234;
const HOME: StellarAddress = StellarAddress::Contract([7; 32]);
const DOLLARS: StellarAddress = StellarAddress::Contract([8; 32]);
/// A dollar.
const ONE: i128 = 10_000_000;
const BANK: i128 = 5000;
const PLAYERS: [&str; 3] = ["alice", "bob", "bank"];
/// Deliveries number everything that arrives, so the table is the fourth.
const ID: u64 = 4;
const RED: u32 = 37;
const BLACK: u32 = 38;

fn who(name: &str) -> ContractAddress {
    ContractAddress::named(name)
}

fn port() -> FlybyPortClient {
    FlybyPortClient::new(&who("port"))
}

fn token() -> ERC20Client {
    ERC20Client::new(&who("token"))
}

fn game() -> RouletteClient {
    RouletteClient::new(&who("roulette"))
}

struct Table {
    env: TestEnvironmentHandle,
    /// When round `first` begins, in nanoseconds.
    start: u64,
    first: u64,
    /// The sum of the salts, as the contract counts them.
    salt: Cell<u64>,
}

impl Table {
    /// The table is here, its bank holds 5,000 dollars, and alice and bob have 10,000 each.
    fn new() -> Self {
        let env = TestEnvironment::no_cost();
        flyby_port::register_mock_contract(&env).deploy_contract_to(&who("port"));
        flyby_token::register_mock_contract(&env).deploy_contract_to(&who("token"));
        flyby_tasks::register_mock_contract(&env).deploy_contract_to(&who("tasks"));
        flyby_random::register_mock_contract(&env).deploy_contract_to(&who("random"));
        roulette::register_mock_contract(&env).deploy_contract_to(&who("roulette"));
        let mut t = Table {
            env,
            start: 0,
            first: 0,
            salt: Cell::new(0),
        };
        t.run("operator", || {
            port().initialize(&who("operator"));
            token().initialize(&who("port"));
            FlybyRandomClient::new(&who("random")).initialize(key(SECRET));
            game().initialize(&Config {
                port: Address::new(who("port")),
                home: HOME,
                tasks: Address::new(who("tasks")),
                random: Address::new(who("random")),
                token: Address::new(who("token")),
            });
        })
        .assert_success();
        t.env.advance_block();
        t.run("operator", || port().add_token(&DOLLARS, &who("token")))
            .assert_success();
        t.env.advance_block();
        for (n, name) in PLAYERS.into_iter().enumerate() {
            t.run("operator", move || {
                port().credit(n as u64 + 1, &DOLLARS, &who(name), 10_000 * ONE)
            })
            .assert_success();
            t.env.advance_block();
            t.run(name, || {
                token().adjust_allowance(&who("roulette"), 10_000 * ONE)
            })
            .assert_success();
        }
        let now = t
            .run("operator", get_block_timepoint)
            .assert_return_as::<TimePoint>();
        let round = ROUND_MS * 1_000_000;
        t.first = *now / round + 1;
        t.start = t.first * round;
        t.at(0);
        t.receive(ID, HOME).assert_success();
        t.env.advance_block();
        t.run("bank", || game().fund(BANK * ONE)).assert_success();
        t.env.advance_block();
        t
    }

    fn run<R: xdr::WriteXDR + 'static>(
        &self,
        caller: &str,
        f: impl FnOnce() -> R + std::panic::UnwindSafe + 'static,
    ) -> TransactResult {
        self.env.transact(|tx| tx.call(&who(caller)).run(f))
    }

    /// Goes to this long after the first round began.
    fn at(&self, ms: u64) {
        self.env
            .advance_block_at(TimePoint::new(self.start + ms * 1_000_000));
    }

    fn receive(&self, arrival: u64, app: StellarAddress) -> TransactResult {
        self.receive_with(arrival, app, vec![])
    }

    fn receive_with(&self, arrival: u64, app: StellarAddress, state: Vec<u8>) -> TransactResult {
        self.run("operator", move || {
            let key = b"table".as_slice().try_into().unwrap();
            let state = state.as_slice().try_into().unwrap();
            let data = [].as_slice().try_into().unwrap();
            port().receive(arrival, &who("roulette"), &app, key, state, data)
        })
    }

    /// In the smallest unit.
    fn held(&self, name: &'static str) -> i128 {
        self.run("operator", move || token().get_balance_of(&who(name)))
            .assert_return_as()
    }

    fn bank(&self) -> i128 {
        self.run("operator", || game().bank()).assert_return_as()
    }

    fn try_bet(&self, name: &str, round: u64, spot: u32, amount: i128) -> TransactResult {
        self.run(name, move || game().bet(round, spot, amount, 5))
    }

    /// Bets on the first round.
    fn bet(&self, name: &str, spot: u32, dollars: i128) {
        self.try_bet(name, self.first, spot, dollars * ONE)
            .assert_success();
        self.env.advance_block();
        self.salt.set(self.salt.get() + 5);
    }

    /// Bets the least on red with a salt that makes the ball land on `number`, and closes the bets.
    fn aim(&self, number: u32) -> Proof {
        let proof = self.aim_in(self.first, self.salt.get(), number);
        self.at(BETS_MS + 1);
        self.tick(self.first).assert_success();
        self.env.advance_block();
        proof
    }

    fn aim_in(&self, round: u64, so_far: u64, number: u32) -> Proof {
        let (salt, proof) = self
            .run("operator", move || {
                let with = |more: u64| {
                    let mut seed = [0; 32];
                    seed[..8].copy_from_slice(&round.to_be_bytes());
                    seed[16..].copy_from_slice(&((so_far + more) as i128).to_be_bytes());
                    (more, prove(SECRET, &who("roulette"), round, 1, &seed))
                };
                let lands = |(_, proof): &(u64, Proof)| roulette::number(&value(proof)) == number;
                (0..5000u64).map(with).find(lands).unwrap()
            })
            .assert_return_as::<(u64, Proof)>();
        self.run("bank", move || game().bet(round, RED, LEAST, salt))
            .assert_success();
        proof
    }

    fn tick(&self, round: u64) -> TransactResult {
        self.run("operator", move || {
            FlybyTasksClient::new(&who("tasks")).run(&who("roulette"), round)
        })
    }

    fn land(&self, proof: Proof) -> TransactResult {
        self.land_in(self.first, proof)
    }

    fn land_in(&self, round: u64, proof: Proof) -> TransactResult {
        let landed = self.run("operator", move || {
            FlybyRandomClient::new(&who("random")).fulfil(&who("roulette"), round, &proof)
        });
        self.env.advance_block();
        landed
    }

    fn collect(&self, name: &str, spots: &'static [u32]) -> TransactResult {
        let round = self.first;
        let collected = self.run(name, move || game().collect(round, &spots.to_vec()));
        self.env.advance_block();
        collected
    }

    /// Once everybody has collected, the contract holds the bank and nothing else.
    fn assert_settled(&self) {
        assert_eq!(self.held("roulette"), self.bank());
    }
}

fn fails(result: TransactResult, with: RouletteError) {
    assert_eq!(result.assert_abort_as::<RouletteError>(), with);
}

#[test]
fn the_wheel_is_a_european_one() {
    let on = |spot| (0..37).filter(|n| wins(spot, *n)).count() as i128;
    for spot in 0..SPOTS {
        // Every bet gives back 36 of 37 on average, and zero is what the bank keeps.
        assert_eq!(on(spot) * pays(spot), 36, "{spot}");
        assert_eq!(wins(spot, 0), spot == 0, "{spot}");
    }
    for pair in [[RED, BLACK], [39, 40], [41, 42]] {
        for n in 1..37 {
            assert!(wins(pair[0], n) != wins(pair[1], n), "{pair:?} {n}");
        }
    }
    assert!(wins(RED, 32) && wins(BLACK, 15) && wins(43, 12) && wins(44, 13));
    assert!(wins(46, 34) && wins(47, 35) && wins(48, 36));
}

#[test]
fn a_round_pays_what_won_and_the_bank_keeps_the_rest() {
    let t = Table::new();
    t.bet("alice", 17, 10);
    t.bet("alice", RED, 20);
    t.bet("bob", BLACK, 50);
    let proof = t.aim(17);
    let landed = t.land(proof);
    landed.assert_success();
    let balls = landed.filter_events::<BallEvent>(&who("roulette"));
    assert_eq!(balls[0].payload().ball.number, 17);
    assert_eq!(balls[0].payload().paid, 460 * ONE);
    assert_eq!(t.bank(), (BANK + 80 - 460) * ONE + LEAST);
    t.collect("alice", &[17, RED]).assert_success();
    assert_eq!(t.held("alice"), (10_000 - 30 + 360) * ONE);
    t.collect("bob", &[BLACK]).assert_success();
    assert_eq!(t.held("bob"), (10_000 - 50 + 100) * ONE);
    t.assert_settled();
    fails(
        t.collect("alice", &[17, RED]),
        RouletteError::NothingToCollect,
    );
}

#[test]
fn zero_takes_every_outside_bet() {
    let t = Table::new();
    t.bet("alice", RED, 20);
    t.bet("bob", BLACK, 20);
    t.bet("bob", 0, 1);
    let proof = t.aim(0);
    t.land(proof).assert_success();
    t.collect("alice", &[RED]).assert_success();
    t.collect("bob", &[0, BLACK]).assert_success();
    assert_eq!(t.held("alice"), 9980 * ONE);
    assert_eq!(t.held("bob"), (10_000 - 21 + 36) * ONE);
    t.assert_settled();
}

#[test]
fn a_spot_named_twice_is_paid_once() {
    let t = Table::new();
    t.bet("alice", 17, 10);
    let proof = t.aim(17);
    t.land(proof).assert_success();
    t.collect("alice", &[17, 17, 17]).assert_success();
    assert_eq!(t.held("alice"), (10_000 - 10 + 360) * ONE);
    t.assert_settled();
}

#[test]
fn collecting_twice_in_one_block_pays_once() {
    let t = Table::new();
    t.bet("alice", 17, 10);
    let proof = t.aim(17);
    t.land(proof).assert_success();
    let round = t.first;
    let twice = [(); 2].map(|()| t.run("alice", move || game().collect(round, &vec![17])));
    assert_eq!(twice.iter().filter(|r| r.is_success()).count(), 1);
    t.env.advance_block();
    assert_eq!(t.held("alice"), (10_000 - 10 + 360) * ONE);
    t.assert_settled();
}

#[test]
fn bets_of_one_block_all_count() {
    let t = Table::new();
    let round = t.first;
    t.bet("bob", 3, 1);
    for name in ["alice", "bob", "alice"] {
        t.try_bet(name, round, 17, ONE).assert_success();
    }
    t.env.advance_block();
    let pots: Vec<i128> = t
        .run("operator", move || game().pots(round))
        .assert_return_as();
    assert_eq!(pots[17], 3 * ONE);
    let bets: Vec<i128> = t
        .run("operator", move || game().bets_of(round, &who("alice")))
        .assert_return_as();
    assert_eq!(bets[17], 2 * ONE);
    assert_eq!(t.bank(), (BANK - 4 * 35) * ONE);
}

#[test]
fn the_first_bets_of_a_round_share_a_block() {
    let t = Table::new();
    let proof = t.aim(4);
    t.land(proof).assert_success();
    t.at(ROUND_MS);
    for name in ["alice", "bob", "alice"] {
        t.try_bet(name, t.first + 1, RED, ONE).assert_success();
    }
    t.at(ROUND_MS + BETS_MS + 1);
    t.tick(t.first + 1).assert_success();
}

#[test]
fn the_bank_never_promises_more_than_it_holds() {
    let t = Table::new();
    // Each could win 3,500 of its 5,000, in one block and in the next.
    let round = t.first;
    t.bet("bob", RED, 1);
    let both = ["alice", "bob"].map(|name| t.try_bet(name, round, 17, 100 * ONE));
    assert_eq!(both.iter().filter(|r| r.is_success()).count(), 1);
    t.env.advance_block();
    fails(
        t.try_bet("bob", round, 3, 100 * ONE),
        RouletteError::BankTooSmall,
    );
    assert_eq!(t.bank(), 1499 * ONE);
}

#[test]
fn bets_close_on_the_clock() {
    let t = Table::new();
    let (round, bet) = (t.first, |round| t.try_bet("alice", round, RED, ONE));
    fails(bet(round + 1), RouletteError::Closed);
    fails(bet(round - 1), RouletteError::Closed);
    t.at(BETS_MS - 1);
    bet(round).assert_success();
    fails(
        t.run("bob", move || game().spin(round)),
        RouletteError::TooEarly,
    );
    t.at(BETS_MS);
    fails(bet(round), RouletteError::Closed);
    t.at(ROUND_MS);
    fails(bet(round), RouletteError::Closed);
    bet(round + 1).assert_success();
}

#[test]
fn odd_bets_are_refused() {
    let t = Table::new();
    let bet = |spot, amount| t.try_bet("alice", t.first, spot, amount);
    fails(bet(SPOTS, ONE), RouletteError::NoSuchSpot);
    for amount in [0, -ONE, LEAST - 1, MOST + 1, i128::MAX, i128::MIN] {
        fails(bet(RED, amount), RouletteError::BadAmount);
    }
}

#[test]
fn a_ball_in_the_air_pays_nothing_yet() {
    let t = Table::new();
    t.bet("alice", RED, 1);
    fails(t.collect("alice", &[RED]), RouletteError::TooEarly);
    let proof = t.aim(1);
    fails(t.collect("alice", &[RED]), RouletteError::TooEarly);
    t.land(proof).assert_success();
    t.collect("alice", &[RED]).assert_success();
}

#[test]
fn a_ball_that_never_lands_gives_every_bet_back() {
    let t = Table::new();
    t.bet("alice", 17, 10);
    t.bet("bob", RED, 10);
    let proof = t.aim(17);
    let round = t.first;
    let void = move || game().void(round);
    // It was thrown a millisecond after bets closed.
    t.at(BETS_MS + LOST_MS);
    fails(t.run("bob", void), RouletteError::TooEarly);
    t.at(BETS_MS + LOST_MS + 1);
    t.run("bob", void).assert_success();
    t.env.advance_block();
    fails(t.run("bob", void), RouletteError::TooEarly);
    // The value that comes after all changes nothing.
    t.land(proof).assert_success();
    t.collect("alice", &[17]).assert_success();
    t.collect("bob", &[RED]).assert_success();
    t.collect("bank", &[RED]).assert_success();
    assert_eq!(t.held("alice"), 10_000 * ONE);
    assert_eq!(t.held("bob"), 10_000 * ONE);
    assert_eq!(t.bank(), BANK * ONE);
    t.assert_settled();
}

#[test]
fn a_value_held_back_for_two_minutes_does_not_count_any_more() {
    let t = Table::new();
    t.bet("alice", RED, 10);
    let proof = t.aim(0);
    let round = t.first;
    t.at(BETS_MS + LOST_MS + 1);
    // Whoever holds it back also orders the calls, and puts it before the one that voids the round.
    t.land(proof).assert_success();
    t.run("alice", move || game().void(round)).assert_success();
    t.env.advance_block();
    t.collect("alice", &[RED]).assert_success();
    t.collect("bank", &[RED]).assert_success();
    assert_eq!(t.held("alice"), 10_000 * ONE);
    assert_eq!(t.bank(), BANK * ONE);
    t.assert_settled();
}

#[test]
fn a_value_just_in_time_still_counts() {
    let t = Table::new();
    t.bet("alice", 17, 10);
    let proof = t.aim(17);
    t.at(BETS_MS + LOST_MS);
    t.land(proof).assert_success();
    t.collect("alice", &[17]).assert_success();
    assert_eq!(t.held("alice"), 10_350 * ONE);
}

#[test]
fn a_ball_thrown_late_has_its_two_minutes_too() {
    let t = Table::new();
    t.bet("alice", 17, 10);
    let round = t.first;
    let proof = t.aim_in(round, t.salt.get(), 17);
    let late = BETS_MS + LOST_MS;
    t.at(late);
    t.run("bob", move || game().spin(round)).assert_success();
    let void = move || game().void(round);
    t.at(late + LOST_MS - 1);
    fails(t.run("bob", void), RouletteError::TooEarly);
    t.land(proof).assert_success();
    t.collect("alice", &[17]).assert_success();
    assert_eq!(t.held("alice"), (10_000 - 10 + 360) * ONE);
}

#[test]
fn anyone_can_throw_a_ball_that_the_timer_missed() {
    let t = Table::new();
    t.bet("alice", RED, 1);
    t.at(BETS_MS + 5000);
    let round = t.first;
    t.run("bob", move || game().spin(round)).assert_success();
    t.env.advance_block();
    fails(
        t.run("bob", move || game().spin(round)),
        RouletteError::TooEarly,
    );
    t.tick(round).assert_success();
}

#[test]
fn stellar_gets_the_latest_numbers() {
    let t = Table::new();
    t.bet("alice", 17, 10);
    let proof = t.aim(17);
    let landed = t.land(proof);
    let commits = landed.filter_events::<CommitEvent>(&who("port"));
    let state = commits[0].payload().state.as_slice().to_vec();
    assert_eq!(state.len(), 48 + KEPT);
    assert_eq!(state[..8], 1u64.to_be_bytes());
    assert_eq!(state[8..16], t.first.to_be_bytes());
    assert_eq!(state[16..32], (10 * ONE + LEAST).to_be_bytes());
    assert_eq!(state[32..48], (360 * ONE).to_be_bytes());
    assert_eq!(state[48..51], [17, 255, 255]);
}

/// The state that a landing sent to Stellar.
fn sent(landed: &TransactResult) -> Vec<u8> {
    let commits = landed.filter_events::<CommitEvent>(&who("port"));
    commits[0].payload().state.as_slice().to_vec()
}

#[test]
fn numbers_move_up_until_the_oldest_drops_out() {
    let t = Table::new();
    let mut state = vec![];
    for n in 0..KEPT as u64 + 3 {
        let round = t.first + n;
        t.at(n * ROUND_MS + BETS_MS - 1);
        let proof = t.aim_in(round, 0, n as u32 + 1);
        t.at(n * ROUND_MS + BETS_MS + 60);
        t.tick(round).assert_success();
        t.env.advance_block();
        state = sent(&t.land_in(round, proof));
    }
    let latest: Vec<u8> = (4..=KEPT as u8 + 3).rev().collect();
    assert_eq!(state[..8], (KEPT as u64 + 3).to_be_bytes());
    assert_eq!(state[48..], latest);

    // It goes home and comes back with them.
    let release = || FlybyAppClient::new(&who("roulette")).flyby_release(ID);
    t.run("operator", release).assert_success();
    t.env.advance_block();
    t.receive_with(ID + 1, HOME, state.clone()).assert_success();
    t.env.advance_block();
    let back: Option<Vec<u8>> = t
        .run("bob", || game().table().map(|s| s.as_slice().to_vec()))
        .assert_return_as();
    assert_eq!(back.unwrap(), state);
}

#[test]
fn a_ball_that_lands_after_the_next_one_is_counted_and_not_the_latest() {
    let t = Table::new();
    let (first, next) = (t.first, t.first + 1);
    let one = t.aim_in(first, 0, 9);
    t.at(ROUND_MS + 1);
    t.run("bob", move || game().spin(first)).assert_success();
    let two = t.aim_in(next, 0, 21);
    t.at(ROUND_MS + BETS_MS + 60);
    t.tick(next).assert_success();
    t.env.advance_block();
    assert_eq!(sent(&t.land_in(next, two))[48..50], [21, 255]);
    let state = sent(&t.land_in(first, one));
    assert_eq!(state[..8], 2u64.to_be_bytes());
    assert_eq!(state[8..16], next.to_be_bytes());
    assert_eq!(state[48..50], [21, 255]);
}

#[test]
fn a_table_that_went_home_still_pays_its_bets() {
    let t = Table::new();
    t.bet("alice", 17, 10);
    let proof = t.aim(17);
    let release = || FlybyAppClient::new(&who("roulette")).flyby_release(ID);
    fails(t.run("mallory", release), RouletteError::NotAllowed);
    t.run("operator", release).assert_success();
    t.env.advance_block();
    fails(t.run("operator", release), RouletteError::WrongTable);
    let landed = t.land(proof);
    landed.assert_success();
    assert!(landed.filter_events::<CommitEvent>(&who("port")).is_empty());
    t.collect("alice", &[17]).assert_success();
    assert_eq!(t.held("alice"), (10_000 - 10 + 360) * ONE);
    t.at(ROUND_MS);
    fails(
        t.try_bet("alice", t.first + 1, RED, ONE),
        RouletteError::WrongTable,
    );
}

#[test]
fn strangers_get_nowhere() {
    let t = Table::new();
    t.bet("alice", RED, 1);
    t.env.advance_block();
    let round = t.first;
    let land = move || FlybyRandomAppClient::new(&who("roulette")).flyby_random(round, [5; 32]);
    fails(t.run("mallory", land), RouletteError::NotAllowed);
    let tick = move || FlybyTickClient::new(&who("roulette")).flyby_tick(round);
    fails(t.run("mallory", tick), RouletteError::NotAllowed);
    fails(
        t.receive(ID + 1, StellarAddress::Contract([9; 32])),
        RouletteError::Stranger,
    );
    fails(t.receive(ID + 1, HOME), RouletteError::WrongTable);
    fails(
        t.run("mallory", move || game().collect(round, &vec![RED])),
        RouletteError::NothingToCollect,
    );
}
