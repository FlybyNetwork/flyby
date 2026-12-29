use flyby_engine::*;
use flyby_random::prover::{key, ledger, prove, stellar, value};
use flyby_random::{closed, seal};
use flyby_token::ERC20Client;
use roulette::*;
use thruput_sdk::crypto::sha256;
use thruput_sdk::stats::gas_remaining;
use thruput_sdk::*;

#[path = "../../../../engine/testapp/holds.rs"]
mod holds;
use holds::Holds;

const HOME: StellarAddress = StellarAddress::Contract([7; 32]);
const DOLLARS: StellarAddress = StellarAddress::Contract([8; 32]);
/// A dollar.
const ONE: i128 = 10_000_000;
const BANK: i128 = 20_000;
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

fn random() -> FlybyRandomClient {
    FlybyRandomClient::new(&who("random"))
}

const SECRET: u64 = 1234;
const VALIDATOR: u8 = 7;

/// What lands the ball of a round: the operator's part, and the number that the ledger is to give.
type Fall = (Proof, u32);

/// A ledger that closes then and lands the ball on this number.
fn ledger_for(proof: &Proof, wanted: u32, closed_ms: u64) -> Ledger {
    let ledgers = (0..5000u16).map(|n| {
        let mut transactions = [0; 32];
        transactions[..2].copy_from_slice(&n.to_be_bytes());
        ledger(VALIDATOR, transactions, closed_ms)
    });
    let lands = |ledger: &Ledger| number(&closed(&value(proof), ledger)) == wanted;
    ledgers.into_iter().find(lands).unwrap()
}

struct Table {
    env: TestEnvironmentHandle,
    /// When round `first` begins, in nanoseconds.
    start: u64,
    first: u64,
    /// What the first round's ledger gives.
    number: u32,
    said: Holds,
}

impl Table {
    /// The table is here, its bank holds 20,000 dollars, and alice and bob have 10,000 each.
    fn new() -> Self {
        Self::with_bank(BANK)
    }

    fn with_bank(bank: i128) -> Self {
        Self::landing(17, bank)
    }

    /// With ledgers that give this number for the first round.
    fn landing(number: u32, bank: i128) -> Self {
        let env = TestEnvironment::no_cost();
        if std::env::var("BUILT").is_ok() {
            // What is shipped, with the gas and the memory that it takes.
            for (file, at) in [
                ("flyby_port", "port"),
                ("flyby_token", "token"),
                ("flyby_tasks", "tasks"),
                ("flyby_random", "random"),
                ("roulette", "roulette"),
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
            flyby_random::register_mock_contract(&env).deploy_contract_to(&who("random"));
            roulette::register_mock_contract(&env).deploy_contract_to(&who("roulette"));
        }
        let mut t = Table {
            env,
            start: 0,
            first: 0,
            number,
            said: Holds::default(),
        };
        t.run("operator", || {
            port().initialize(&who("operator"));
            token().initialize(&who("port"));
            random().initialize(key(SECRET), &stellar(VALIDATOR));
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
            let more = if name == "bank" { bank } else { 0 };
            t.gift(n as u64 + 1, name, 10_000 + more);
        }
        let now = t
            .run("operator", get_block_timepoint)
            .assert_return_as::<TimePoint>();
        let round = ROUND_MS * 1_000_000;
        t.first = *now / round + 1;
        t.start = t.first * round;
        t.at(0);
        t.env.set_block_time_step(Some(TimeSpan::new(1_000_000)));
        t.receive(ID, HOME).assert_success();
        t.env.advance_block();
        t.run("bank", move || game().fund(bank * ONE))
            .assert_success();
        t.env.advance_block();
        t
    }

    /// Dollars from Stellar, that the table may take. `arrival` numbers them.
    fn gift(&self, arrival: u64, name: &str, dollars: i128) {
        let to = who(name);
        self.run("operator", move || {
            port().credit(arrival, &DOLLARS, &to, dollars * ONE)
        })
        .assert_success();
        self.env.advance_block();
        self.run(name, move || {
            token().adjust_allowance(&who("roulette"), dollars * ONE)
        })
        .assert_success();
        self.env.advance_block();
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
        self.try_bets(name, round, vec![Bet { spot, amount }])
    }

    fn try_bets(&self, name: &str, round: u64, bets: Vec<Bet>) -> TransactResult {
        self.run(name, move || game().bet(round, &bets))
    }

    /// In the smallest unit, from the first round.
    fn take_back(&self, name: &str, spot: u32, amount: i128) -> TransactResult {
        let round = self.first;
        let back = self.run(name, move || game().take_back(round, spot, amount));
        self.env.advance_block();
        back
    }

    fn bets_of(&self, name: &str, round: u64) -> Vec<i128> {
        let who = who(name);
        self.run("operator", move || game().bets_of(round, &who))
            .assert_return_as()
    }

    fn laid(&self, round: u64) -> Laid {
        self.run("operator", move || game().laid(round))
            .assert_return_as()
    }

    fn pots(&self, round: u64) -> Vec<i128> {
        self.laid(round).pots
    }

    /// What the bank has set aside for the first round, if that is the only one that is not over.
    fn aside(&self) -> i128 {
        BANK * ONE - self.bank()
    }

    /// Bets on the first round.
    fn bet(&self, name: &str, spot: u32, dollars: i128) {
        self.try_bet(name, self.first, spot, dollars * ONE)
            .assert_success();
        self.env.advance_block();
    }

    /// What lands the ball of a round, and the number that this gives: any for the later ones.
    fn draw(&self, round: u64) -> (Fall, u32) {
        let first = (round == self.first).then_some(self.number);
        self.run("operator", move || {
            let proof = prove(SECRET, &who("roulette"), round, 1, &seal(&[0; 32], &[]));
            let wanted = first.unwrap_or_else(|| number(&value(&proof)));
            ((proof, wanted), wanted)
        })
        .assert_return_as()
    }

    /// Closes the bets of the first round, and has the ball thrown.
    fn close(&self) -> Fall {
        self.at(BETS_MS + 1);
        self.tick(self.first).assert_success();
        self.env.advance_block();
        self.draw(self.first).0
    }

    fn tick(&self, round: u64) -> TransactResult {
        self.run("operator", move || {
            FlybyTasksClient::new(&who("tasks")).run(&who("roulette"), round)
        })
    }

    fn land(&self, fall: Fall) -> TransactResult {
        self.land_in(self.first, fall)
    }

    fn answer(&self, round: u64, proof: Proof) -> TransactResult {
        let answered = self.run("operator", move || {
            random().fulfil(&who("roulette"), round, &proof)
        });
        self.env.advance_block();
        answered
    }

    /// Brings the first ledger after an answer that came just now.
    fn bring(&self, round: u64, (proof, wanted): Fall) -> TransactResult {
        let landed = self.run("anyone", move || {
            let now = *get_block_timepoint() / 1_000_000;
            let ledger = ledger_for(&proof, wanted, now + 3000);
            random().bring(&who("roulette"), round, &ledger)
        });
        self.env.advance_block();
        landed
    }

    fn land_in(&self, round: u64, fall: Fall) -> TransactResult {
        self.answer(round, fall.0).assert_success();
        self.bring(round, fall)
    }

    fn void(&self, round: u64) -> TransactResult {
        let ended = self.run("bob", move || game().void(round));
        self.env.advance_block();
        ended
    }

    fn collect(&self, name: &str, spots: &'static [u32]) -> TransactResult {
        let round = self.first;
        let collected = self.run(name, move || game().collect(round, &spots.to_vec()));
        self.env.advance_block();
        collected
    }

    /// What the table says it has for all players, in the smallest unit.
    fn kept(&self) -> i128 {
        let of = |name| self.said.of(who("token"), who("roulette"), who(name));
        PLAYERS.into_iter().map(of).sum()
    }

    /// Once everybody has collected, the contract holds the bank and nothing else.
    fn assert_settled(&self) {
        assert_eq!(self.kept(), 0);
        assert_eq!(self.held("roulette"), self.bank());
        assert_eq!(self.owed(), 0);
    }

    /// In the smallest unit.
    fn owed(&self) -> i128 {
        self.run("operator", || game().owed()).assert_return_as()
    }

    /// Has what Stellar gets of the bank and of what players are owed fit what the contract holds, beside the bets of the rounds
    /// that are not over.
    fn assert_counts(&self, state: &[u8], in_play: i128) -> (i128, i128) {
        let (bank, owed) = amounts(state);
        assert_eq!(self.owed(), owed);
        assert_eq!(self.held("roulette"), bank + owed + in_play);
        (bank, owed)
    }
}

/// The bank and what players are owed, as the state on Stellar has them.
fn amounts(state: &[u8]) -> (i128, i128) {
    let amount = |at: usize| i128::from_be_bytes(state[at..at + 16].try_into().unwrap());
    (amount(80 + KEPT), amount(96 + KEPT))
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
    let proof = t.close();
    let landed = t.land(proof);
    landed.assert_success();
    let balls = landed.filter_events::<BallEvent>(&who("roulette"));
    assert_eq!(balls[0].payload().ball.number, 17);
    assert_eq!(balls[0].payload().paid, 460 * ONE);
    assert_eq!(t.bank(), (BANK + 80 - 460) * ONE);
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
    let t = Table::landing(0, BANK);
    t.bet("alice", RED, 20);
    t.bet("bob", BLACK, 20);
    t.bet("bob", 0, 1);
    let proof = t.close();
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
    let proof = t.close();
    t.land(proof).assert_success();
    t.collect("alice", &[17, 17, 17]).assert_success();
    assert_eq!(t.held("alice"), (10_000 - 10 + 360) * ONE);
    t.assert_settled();
}

#[test]
fn collecting_twice_in_one_block_pays_once() {
    let t = Table::new();
    t.bet("alice", 17, 10);
    let proof = t.close();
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
    for name in ["alice", "bob", "bank"] {
        t.try_bet(name, round, 17, ONE).assert_success();
    }
    t.env.advance_block();
    assert_eq!(t.pots(round)[17], 3 * ONE);
    for (name, bet) in [("alice", 1), ("bob", 1), ("bank", 1)] {
        let bets: Vec<i128> = t
            .run("operator", move || game().bets_of(round, &who(name)))
            .assert_return_as();
        assert_eq!(bets[17], bet * ONE);
    }
    // The first bet opened the round, and the others take nothing more from the bank.
    assert_eq!(t.aside(), 4 * SEAT);
}

#[test]
fn of_first_bets_in_one_block_one_opens_the_round() {
    let t = Table::new();
    let bet = |name| t.try_bet(name, t.first, 17, ONE).is_success();
    assert_eq!(PLAYERS.map(bet), [true, false, false]);
    t.env.advance_block();
    // The bank paid for it once, and the others get in now.
    assert_eq!(t.aside(), 4 * SEAT);
    assert_eq!(["bob", "bank"].map(bet), [true, true]);
    t.at(BETS_MS + 1);
    t.tick(t.first).assert_success();
}

/// What the first round has to pay if the ball lands on `number`.
fn to_pay(pots: &[i128], number: u32) -> i128 {
    let won = (0..SPOTS).filter(|spot| wins(*spot, number));
    won.map(|spot| pots[spot as usize] * pays(spot)).sum()
}

#[test]
fn one_player_cannot_shut_the_numbers_to_others() {
    let bank = 20_279;
    let t = Table::with_bank(bank);
    // A thousand dollars, all there is in a gift, on as many numbers as they go.
    for spot in 1..=20 {
        t.bet("alice", spot, 50);
    }
    // More bets take no more of the bank than the first one did.
    assert_eq!(t.bank(), bank * ONE - 4 * SEAT);
    for spot in 0..SPOTS {
        t.bet("bob", spot, most(spot) / ONE);
    }
}

#[test]
fn a_full_table_can_all_bet_the_most_on_the_same_number() {
    let t = Table::landing(1, 100_000);
    let round = t.first;
    let names: Vec<String> = (0..SEATS).map(|n| format!("newcomer {n}")).collect();
    for (n, name) in names.iter().enumerate() {
        t.gift(n as u64 + ID + 1, name, 1000);
    }
    // The six spots that 1 wins on: 550 dollars for each player, all in one block.
    let spots = [1, RED, 39, 41, 43, 46];
    let all = || {
        spots
            .map(|spot| Bet {
                spot,
                amount: most(spot),
            })
            .to_vec()
    };
    t.bet("bob", RED, 1);
    for name in &names[1..] {
        t.try_bets(name, round, all()).assert_success();
    }
    t.env.advance_block();
    // Red has a dollar less left, and the number is still open to the last of them.
    fails(t.try_bets(&names[0], round, all()), RouletteError::SpotFull);
    t.try_bet(&names[0], round, 1, most(1)).assert_success();
    t.env.advance_block();
    fails(t.try_bet("bob", round, 1, LEAST), RouletteError::SpotFull);
    t.try_bet("bob", round, 2, most(2)).assert_success();
    t.env.advance_block();
    let before = t.bank();
    let pots = t.pots(round);
    let proof = t.close();
    t.land(proof).assert_success();
    let staked: i128 = pots.iter().sum();
    let back = t.bank() - before;
    assert_eq!(back, SEATS * SEAT + staked - to_pay(&pots, 1));
    assert!(back >= 0);
}

#[test]
fn a_spot_takes_no_more_in_one_block_than_the_bank_covers() {
    let t = Table::with_bank(5000);
    let round = t.first;
    t.bet("bank", RED, 1);
    // There is room for one of them.
    let both = ["alice", "bob"].map(|name| t.try_bet(name, round, 17, most(17)));
    assert_eq!(both.iter().filter(|r| r.is_success()).count(), 1);
    t.env.advance_block();
    assert_eq!(t.pots(round)[17], most(17));
    for name in ["alice", "bob"] {
        let more = t.try_bet(name, round, 17, LEAST);
        assert!(!more.is_success());
    }
    // Nobody else's bet on 17 takes anything from 18.
    t.bet("bob", 18, 50);
}

#[test]
fn a_player_has_no_more_than_the_most_on_a_spot() {
    let t = Table::with_bank(100_000);
    let round = t.first;
    t.bet("bob", RED, 1);
    // In one block, neither sees the other.
    let both = [(); 2].map(|()| t.try_bet("alice", round, 17, 30 * ONE));
    assert_eq!(both.iter().filter(|r| r.is_success()).count(), 1);
    t.env.advance_block();
    fails(
        t.try_bet("alice", round, 17, 30 * ONE),
        RouletteError::TooMuch,
    );
    let twice = vec![
        Bet {
            spot: 17,
            amount: 11 * ONE
        };
        2
    ];
    fails(t.try_bets("alice", round, twice), RouletteError::TooMuch);
    t.bet("alice", 17, 20);
    fails(t.try_bet("alice", round, 17, LEAST), RouletteError::TooMuch);
    t.bet("bob", 17, 50);
}

#[test]
fn bets_of_one_call_all_count_or_none_does() {
    let t = Table::new();
    let round = t.first;
    let bets = |last| {
        vec![
            Bet {
                spot: 17,
                amount: ONE,
            },
            Bet {
                spot: RED,
                amount: 2 * ONE,
            },
            last,
        ]
    };
    let before = t.held("alice");
    fails(
        t.try_bets(
            "alice",
            round,
            bets(Bet {
                spot: SPOTS,
                amount: ONE,
            }),
        ),
        RouletteError::NoSuchSpot,
    );
    fails(t.try_bets("alice", round, vec![]), RouletteError::BadAmount);
    assert_eq!((t.held("alice"), t.aside()), (before, 0));
    let taken = t.try_bets(
        "alice",
        round,
        bets(Bet {
            spot: 17,
            amount: ONE,
        }),
    );
    taken.assert_success();
    assert_eq!(taken.filter_events::<BetEvent>(&who("roulette")).len(), 3);
    t.env.advance_block();
    assert_eq!(t.held("alice"), before - 4 * ONE);
    let pots = t.pots(round);
    assert_eq!((pots[17], pots[RED as usize]), (2 * ONE, 2 * ONE));
}

#[test]
fn a_ball_that_is_stuck_leaves_half_of_the_bank_for_the_next_round() {
    let t = Table::with_bank(100_000);
    t.bet("alice", 17, 50);
    assert_eq!(t.bank(), 100_000 * ONE - 20 * SEAT);
    t.at(ROUND_MS);
    t.try_bet("alice", t.first + 1, 17, most(17))
        .assert_success();
    t.env.advance_block();
    assert_eq!(t.bank(), 100_000 * ONE - (20 + 10) * SEAT);
}

#[test]
fn a_bank_with_too_little_for_one_player_opens_no_round() {
    let t = Table::with_bank(4899);
    fails(
        t.try_bet("alice", t.first, RED, LEAST),
        RouletteError::BankTooSmall,
    );
    t.run("bank", || game().fund(ONE)).assert_success();
    t.env.advance_block();
    t.bet("alice", RED, 1);
}

/// The bank can always pay the worst number: whatever is bet, none wins more than what lies on the table and what the bank
/// set aside for it.
#[test]
fn the_table_always_holds_what_it_owes() {
    for (seed, bank) in [(7, 30_000), (8, 9000), (9, 20_279), (10, 100_000)] {
        plays_at_random(seed, bank);
    }
}

fn plays_at_random(seed: u64, bank: i128) {
    let t = Table::landing(7, bank);
    const ROUNDS: u64 = 12;
    // Not random, so that a failure can be had again.
    let mut state = seed;
    let mut any = move |below: u64| {
        state = state
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (state >> 33) % below
    };
    // What they leave uncollected, from round to round.
    let mut left = 0;
    for n in 0..ROUNDS {
        let round = t.first + n;
        t.at(n * ROUND_MS + 50);
        let bank = t.bank();
        assert_eq!(t.held("roulette"), bank + left, "round {n}");
        assert_eq!(t.owed(), left, "round {n}");
        for step in 0..7 {
            for name in PLAYERS {
                if step == 6 {
                    // Last they bet all that still fits on what one number wins on.
                    let own = t.bets_of(name, round);
                    let (pots, seats) = (t.pots(round), (bank - t.bank()) / SEAT);
                    for spot in [7, RED, 39, 41, 43, 46] {
                        let i = spot as usize;
                        let room = seats * most(spot) - pots[i];
                        t.try_bet(name, round, spot, room.min(most(spot) - own[i]));
                    }
                    t.env.advance_block();
                    continue;
                }
                let bets: Vec<Bet> = (0..1 + any(6))
                    .map(|_| {
                        let spot = if any(3) == 0 {
                            7
                        } else {
                            any(SPOTS as u64) as u32
                        };
                        Bet {
                            spot,
                            amount: LEAST * (1 + any(600) as i128),
                        }
                    })
                    .collect();
                t.try_bets(name, round, bets);
            }
            if step < 6 {
                t.env.advance_block();
                let name = PLAYERS[any(3) as usize];
                let own = t.bets_of(name, round);
                let on: Vec<usize> = (0..own.len()).filter(|spot| own[*spot] > 0).collect();
                if !on.is_empty() {
                    let spot = on[any(on.len() as u64) as usize];
                    let part = LEAST * (1 + any((own[spot] / LEAST) as u64) as i128);
                    let had = t.held(name);
                    t.run(name, move || game().take_back(round, spot as u32, part))
                        .assert_success();
                    t.env.advance_block();
                    assert_eq!(t.held(name), had + part);
                }
            }
            t.env.advance_block();
            let pots = t.pots(round);
            let staked: i128 = pots.iter().sum();
            let aside = bank - t.bank();
            assert_eq!(t.held("roulette"), t.bank() + aside + staked + left);
            assert_eq!(t.owed(), left);
            assert_eq!(t.kept(), staked + left);
            let own = PLAYERS.map(|name| t.bets_of(name, round));
            // With nothing left of the rounds before, each has their own open bets and no more.
            if left == 0 {
                let kept = PLAYERS.map(|name| t.said.of(who("token"), who("roulette"), who(name)));
                assert_eq!(kept, own.clone().map(|bets| bets.iter().sum::<i128>()));
            }
            for (spot, pot) in pots.iter().enumerate() {
                assert_eq!(*pot, own.iter().map(|bets| bets[spot]).sum::<i128>());
            }
            let players = own.iter().filter(|bets| bets.iter().any(|bet| *bet > 0));
            assert_eq!(t.laid(round).players, players.count() as u32);
            for number in 0..37 {
                assert!(
                    to_pay(&pots, number) <= aside + staked,
                    "round {n}, {number}"
                );
            }
        }
        if t.pots(round).iter().sum::<i128>() == 0 {
            // It lost so much that it takes no bets it could not pay.
            assert!(bank < 2 * SEAT, "round {n}");
            break;
        }
        let laid = t.laid(round);
        // The last ball never lands.
        if n == ROUNDS - 1 {
            t.at(n * ROUND_MS + BETS_MS + LOST_MS);
            t.run("bob", move || game().void(round)).assert_success();
            t.env.advance_block();
            assert_eq!(t.bank(), bank);
            let staked: i128 = laid.pots.iter().sum();
            assert_eq!(t.owed(), left + staked);
        } else {
            let (proof, number) = t.draw(round);
            t.at(n * ROUND_MS + BETS_MS + 60);
            t.run("bob", move || game().spin(round)).assert_success();
            t.env.advance_block();
            let landed = t.land_in(round, proof);
            assert_eq!(
                landed.filter_events::<BallEvent>(&who("roulette"))[0]
                    .payload()
                    .ball
                    .number,
                number
            );
            let due = to_pay(&laid.pots, number);
            assert_eq!(
                t.assert_counts(&sent(&landed), 0),
                (t.bank(), left + due),
                "round {n}"
            );
        }
        // What won counts before anybody collects it, and what lost no longer does.
        assert_eq!(t.kept(), t.owed());
        let last = n == ROUNDS - 1;
        for name in PLAYERS {
            // One of them stays away for some rounds, and all come in the end.
            for round in t.first..=round {
                // Some of what is left is cleared by others.
                if last && any(2) == 0 {
                    let left = Left {
                        player: who(name),
                        spots: (0..SPOTS).collect(),
                    };
                    t.run("bob", move || game().clear(round, &vec![left]));
                }
                if last || (round == t.first + n && name != PLAYERS[n as usize % 3]) {
                    t.run(name, move || game().collect(round, &(0..SPOTS).collect()));
                }
            }
        }
        t.env.advance_block();
        left = t.held("roulette") - t.bank();
        assert_eq!((t.owed(), t.kept()), (left, left));
        if last {
            t.assert_settled();
        }
        assert_eq!(t.laid(round), laid);
    }
}

#[test]
fn a_bet_that_is_taken_back_is_back_to_the_last_unit() {
    let t = Table::new();
    t.bet("alice", 17, 10);
    t.try_bet("alice", t.first, 17, 5 * ONE + 1)
        .assert_success();
    t.env.advance_block();
    t.bet("bob", 17, 3);
    let aside = t.aside();
    let back = t.take_back("alice", 17, 5 * ONE + 1);
    back.assert_success();
    let told = back.filter_events::<BackEvent>(&who("roulette"));
    let told = told[0].payload();
    assert_eq!((told.spot, told.amount), (17, 5 * ONE + 1));
    assert_eq!(t.held("alice"), 9990 * ONE);
    assert_eq!(t.bets_of("alice", t.first)[17], 10 * ONE);
    assert_eq!(t.pots(t.first)[17], 13 * ONE);
    t.take_back("alice", 17, 10 * ONE).assert_success();
    assert_eq!(t.held("alice"), 10_000 * ONE);
    assert_eq!(t.aside(), aside);
    fails(t.take_back("alice", 17, LEAST), RouletteError::BadAmount);
    // The ball lands on it, and only what still lies there is paid.
    let proof = t.close();
    t.land(proof).assert_success();
    fails(t.collect("alice", &[17]), RouletteError::NothingToCollect);
    t.collect("bob", &[17]).assert_success();
    assert_eq!(t.held("bob"), (10_000 - 3 + 108) * ONE);
    assert_eq!(t.bank(), (BANK + 3 - 108) * ONE);
    t.assert_settled();
}

#[test]
fn nobody_takes_back_more_than_their_own_bet() {
    let t = Table::new();
    fails(t.take_back("alice", 17, ONE), RouletteError::Closed);
    t.bet("alice", 17, 10);
    t.bet("alice", 18, 10);
    fails(t.take_back("bob", 17, ONE), RouletteError::BadAmount);
    // The last would leave less than a bet.
    for amount in [0, -ONE, 10 * ONE + 1, i128::MAX, 10 * ONE - LEAST + 1] {
        fails(t.take_back("alice", 17, amount), RouletteError::BadAmount);
    }
    fails(t.take_back("alice", SPOTS, ONE), RouletteError::NoSuchSpot);
    // Twice in one block.
    let round = t.first;
    let twice = [0, 1].map(|_| t.run("alice", move || game().take_back(round, 17, 10 * ONE)));
    assert_eq!(twice.iter().filter(|one| one.is_success()).count(), 1);
    t.env.advance_block();
    assert_eq!(t.held("alice"), 9990 * ONE);
    assert_eq!(t.pots(round)[17..19], [0, 10 * ONE]);
}

/// What was on its way as bets closed stays on the table, and wins or loses.
#[test]
fn nothing_is_taken_back_once_bets_are_closed() {
    let t = Table::new();
    let closed = |spot| fails(t.take_back("alice", spot, ONE), RouletteError::Closed);
    t.bet("alice", 17, 10);
    t.bet("alice", RED, 10);
    t.at(BETS_MS - FIRM_MS - 10);
    t.take_back("alice", 17, ONE).assert_success();
    t.at(BETS_MS - FIRM_MS);
    closed(17);
    // While others can still bet.
    t.bet("bob", 17, 1);
    t.at(BETS_MS);
    closed(17);
    let proof = t.close();
    closed(17);
    closed(RED);
    t.land(proof).assert_success();
    closed(17);
    closed(RED);
    t.at(ROUND_MS + 50);
    closed(17);
    t.collect("alice", &[17, RED]).assert_success();
    assert_eq!(t.held("alice"), (10_000 - 19 + 9 * 36) * ONE);
    t.collect("bob", &[17]).assert_success();
    t.assert_settled();
}

#[test]
fn whoever_fills_a_spot_to_keep_others_off_leaves_them_time_or_plays() {
    // With room for one player with the most.
    let t = Table::with_bank(5000);
    let full = || {
        fails(
            t.try_bet("alice", t.first, 17, ONE),
            RouletteError::SpotFull,
        )
    };
    t.bet("bob", 17, 50);
    full();
    t.at(BETS_MS - FIRM_MS - 5);
    t.take_back("bob", 17, 50 * ONE).assert_success();
    t.bet("alice", 17, 20);
    t.bet("bob", 17, 30);
    t.at(BETS_MS - FIRM_MS);
    full();
    fails(t.take_back("bob", 17, 30 * ONE), RouletteError::Closed);
}

/// The table pays for the storage of bets, and whoever lost has no reason to come back.
#[test]
fn anyone_can_clear_a_round_that_is_over_and_its_players_are_paid() {
    let t = Table::new();
    let round = t.first;
    t.bet("alice", 17, 10);
    t.bet("alice", 3, 5);
    t.bet("bob", RED, 7);
    let clear = |t: &Table, left: &[(&str, &[u32])]| {
        let left: Vec<Left> = left
            .iter()
            .map(|(name, spots)| Left {
                player: who(name),
                spots: spots.to_vec(),
            })
            .collect();
        let cleared = t.run("mallory", move || game().clear(round, &left));
        t.env.advance_block();
        cleared
    };
    let all: &[(&str, &[u32])] = &[("alice", &[3, 17]), ("bob", &[RED, 0])];
    let fall = t.close();
    t.land(fall).assert_success();
    // Their own pages come first.
    t.at(BETS_MS + CLEAR_MS - 5);
    fails(clear(&t, all), RouletteError::NotNow);
    t.at(BETS_MS + CLEAR_MS);
    // Nobody is paid twice for a spot that is named twice, or for a player who is.
    clear(&t, &[("alice", &[3, 3]), ("bob", &[RED]), ("bob", &[RED])]).assert_success();
    assert_eq!(t.held("alice"), (10_000 - 15) * ONE);
    clear(&t, all).assert_success();
    assert_eq!(t.held("alice"), (10_000 - 15 + 360) * ONE);
    assert_eq!(t.held("bob"), (10_000 - 7) * ONE);
    assert_eq!(t.held("mallory"), 0);
    for name in ["alice", "bob"] {
        assert_eq!(t.bets_of(name, round), [0; SPOTS as usize]);
        fails(
            t.collect(name, &[3, 17, RED]),
            RouletteError::NothingToCollect,
        );
    }
    fails(clear(&t, all), RouletteError::NothingToCollect);
    t.assert_settled();
}

#[test]
fn a_round_whose_ball_can_still_land_is_not_cleared() {
    let t = Table::new();
    let round = t.first;
    t.bet("alice", 17, 10);
    let clear = move || {
        let left = Left {
            player: who("alice"),
            spots: vec![17],
        };
        game().clear(round, &vec![left])
    };
    let fall = t.close();
    t.at(BETS_MS + CLEAR_MS + 5);
    fails(t.run("bob", clear), RouletteError::NotNow);
    t.answer(round, fall.0).assert_success();
    fails(t.run("bob", clear), RouletteError::NotNow);
    // If it never does, the bets go back.
    t.at(BETS_MS + CLEAR_MS + LAND_MS + LOST_MS);
    t.void(round).assert_success();
    t.run("bob", clear).assert_success();
    t.env.advance_block();
    assert_eq!(t.held("alice"), 10_000 * ONE);
    t.assert_settled();
}

#[test]
fn a_round_that_never_lands_gives_back_only_what_was_left_on_it() {
    let t = Table::new();
    t.bet("alice", 17, 10);
    t.take_back("alice", 17, 4 * ONE).assert_success();
    t.at(BETS_MS + LOST_MS);
    let round = t.first;
    t.run("bob", move || game().void(round)).assert_success();
    t.env.advance_block();
    fails(t.take_back("alice", 17, ONE), RouletteError::Closed);
    t.collect("alice", &[17]).assert_success();
    assert_eq!(t.held("alice"), 10_000 * ONE);
    assert_eq!(t.bank(), BANK * ONE);
    t.assert_settled();
}

#[test]
fn players_are_counted_once_until_they_take_back_their_last_bet() {
    let t = Table::new();
    let round = t.first;
    let players = || t.laid(round).players;
    assert_eq!(players(), 0);
    // A hundred bets of each.
    for n in 0..100 {
        for name in PLAYERS {
            t.try_bet(name, round, 1 + n % 7, LEAST).assert_success();
            if n == 0 {
                // Of first bets in one block, one opens the round.
                t.env.advance_block();
            }
        }
        t.env.advance_block();
        assert_eq!(players(), 3);
    }
    assert_eq!(t.pots(round).iter().sum::<i128>(), 300 * LEAST);
    let back = |spot| t.take_back("alice", spot, t.bets_of("alice", round)[spot as usize]);
    t.take_back("alice", 1, LEAST).assert_success();
    for spot in 1..7 {
        back(spot).assert_success();
        assert_eq!(players(), 3);
    }
    back(7).assert_success();
    assert_eq!(players(), 2);
    // Two first bets in one block, and one bet that names a spot twice, are of one player.
    let bet = |spot| t.try_bet("alice", round, spot, ONE).is_success();
    assert_eq!([9, 10].map(bet), [true, false]);
    t.env.advance_block();
    assert_eq!(players(), 3);
    back(9).assert_success();
    let twice = [9, 9].map(|spot| Bet { spot, amount: ONE });
    t.try_bets("alice", round, twice.to_vec()).assert_success();
    t.env.advance_block();
    assert_eq!(players(), 3);
    back(9).assert_success();
    assert_eq!(players(), 2);
}

#[test]
fn what_lay_there_can_be_read_until_a_newer_ball_lands() {
    let t = Table::new();
    let (first, next) = (t.first, t.first + 1);
    t.bet("alice", 17, 10);
    t.bet("bob", RED, 5);
    t.bet("bob", 18, 1);
    t.take_back("bob", 18, ONE).assert_success();
    let laid = t.laid(first);
    assert_eq!(
        (laid.pots[17], laid.pots[RED as usize]),
        (10 * ONE, 5 * ONE)
    );
    assert_eq!((laid.pots[18], laid.players), (0, 2));
    // While the ball is in the air, once it landed, and after everyone collected.
    let proof = t.close();
    assert_eq!(t.laid(first), laid);
    t.land(proof).assert_success();
    assert_eq!(t.laid(first), laid);
    t.run("alice", move || game().collect(first, &vec![17]))
        .assert_success();
    t.env.advance_block();
    assert_eq!(t.laid(first), laid);
    // The next round has its own.
    t.at(ROUND_MS + 1);
    assert_eq!(t.laid(next).players, 0);
    t.try_bet("alice", next, 3, ONE).assert_success();
    t.env.advance_block();
    assert_eq!((t.laid(first), t.laid(next).players), (laid, 1));
    t.at(ROUND_MS + BETS_MS + 1);
    t.tick(next).assert_success();
    t.env.advance_block();
    let (proof, _) = t.draw(next);
    t.land_in(next, proof).assert_success();
    assert_eq!((t.laid(first).players, t.laid(next).players), (0, 1));
    assert_eq!(t.laid(next).pots[3], ONE);
}

#[test]
fn a_round_whose_bets_were_all_taken_back_throws_no_ball() {
    for by_a_player in [false, true] {
        let t = Table::new();
        let round = t.first;
        t.bet("alice", 17, 10);
        t.bet("bob", RED, 5);
        t.take_back("alice", 17, 10 * ONE).assert_success();
        t.take_back("bob", RED, 5 * ONE).assert_success();
        assert_ne!(t.bank(), BANK * ONE);
        t.at(BETS_MS + 1);
        let thrown = if by_a_player {
            t.run("bob", move || game().spin(round))
        } else {
            t.tick(round)
        };
        thrown.assert_success();
        t.env.advance_block();
        let asked = thrown.filter_events::<RandomRequestEvent>(&who("random"));
        assert_eq!(asked.len(), 0);
        let ball = t.run("bob", move || game().ball(round));
        assert_eq!(ball.assert_return_as::<Option<Ball>>(), None);
        // The whole bank is there again, and nothing is left to end or to land.
        assert_eq!(t.bank(), BANK * ONE);
        assert_eq!(t.pots(round).iter().sum::<i128>(), 0);
        t.assert_settled();
        fails(
            t.run("bob", move || game().spin(round)),
            RouletteError::NotNow,
        );
        t.at(BETS_MS + LOST_MS);
        fails(
            t.run("bob", move || game().void(round)),
            RouletteError::NotNow,
        );
        assert_eq!(t.bank(), BANK * ONE);
    }
    // One bet that is left is enough for a ball.
    let t = Table::new();
    t.bet("alice", 48, 10);
    t.take_back("alice", 48, 10 * ONE - LEAST).assert_success();
    let proof = t.close();
    t.land(proof).assert_success();
    assert_eq!(t.bank(), BANK * ONE + LEAST);
}

/// The bank set aside enough for one player here, and what goes back makes room for as much again, not more.
#[test]
fn what_is_taken_back_makes_room_for_as_much_and_no_more() {
    let t = Table::with_bank(5000);
    let round = t.first;
    let aside = 5000 * ONE - {
        t.bet("alice", 17, 50);
        t.bank()
    };
    assert_eq!(aside, SEAT);
    fails(t.try_bet("bob", round, 17, LEAST), RouletteError::SpotFull);
    t.take_back("alice", 17, 20 * ONE).assert_success();
    fails(
        t.try_bet("bob", round, 17, 20 * ONE + 1),
        RouletteError::SpotFull,
    );
    t.bet("bob", 17, 20);
    fails(t.try_bet("bob", round, 17, LEAST), RouletteError::SpotFull);
    assert_eq!(t.bank(), 5000 * ONE - aside);
    assert_eq!(t.held("roulette"), 5050 * ONE);
    let proof = t.close();
    t.land(proof).assert_success();
    t.collect("alice", &[17]).assert_success();
    t.collect("bob", &[17]).assert_success();
    assert_eq!(t.bank(), (5000 + 50 - 50 * 36) * ONE);
    t.assert_settled();
}

#[test]
fn nothing_that_is_bet_moves_the_number() {
    // The operator's own last bet, on any spot and of any size, is one of these.
    let landed = [(RED, 1), (17, 50), (0, 3)].map(|(spot, dollars)| {
        let t = Table::new();
        t.bet("alice", 17, 10);
        t.at(BETS_MS - 1);
        t.bet("bob", spot, dollars);
        t.at(BETS_MS + 1);
        let thrown = t.tick(t.first);
        let asked = thrown.filter_events::<RandomRequestEvent>(&who("random"));
        let asked = asked[0].payload();
        let seed: [u8; 32] = t.run("operator", || seal(&[0; 32], &[])).assert_return_as();
        assert_eq!((asked.count, asked.seed), (1, seed));
        t.env.advance_block();
        let landed = t.land(t.draw(t.first).0);
        let balls = landed.filter_events::<BallEvent>(&who("roulette"));
        balls[0].payload().ball.number
    });
    assert_eq!(landed, [17; 3]);
}

/// The gateway runs a timer with 25 million gas.
const MOST_GAS: u64 = 15_000_000;

#[test]
fn the_timer_of_a_round_with_bets_on_every_spot_leaves_gas_to_spare() {
    // In time it throws the ball, and too late it gives every bet back.
    for (ms, is_late) in [(BETS_MS + 1, false), (BETS_MS + LOST_MS, true)] {
        let t = Table::with_bank(100_000);
        let round = t.first;
        for name in ["alice", "bob"] {
            for spots in [0..10, 10..20, 20..30, 30..40, 40..SPOTS] {
                let bets: Vec<Bet> = spots.map(|spot| Bet { spot, amount: ONE }).collect();
                t.run(name, move || game().bet(round, &bets))
                    .assert_success();
                t.env.advance_block();
            }
        }
        t.at(ms);
        let ran = t.run("operator", move || {
            let before = gas_remaining();
            FlybyTasksClient::new(&who("tasks")).run(&who("roulette"), round);
            before - gas_remaining()
        });
        let gas = ran.assert_return_as::<u64>();
        println!("{gas} gas");
        assert!(gas < MOST_GAS, "{gas}");
        t.env.advance_block();
        let ball = t.run("operator", move || game().ball(round));
        let stage = ball.assert_return_as::<Option<Ball>>().unwrap().stage;
        assert_eq!(
            stage as u8,
            if is_late { Stage::Void } else { Stage::Rolling } as u8
        );
    }
}

/// `BUILT=1 cargo test -p roulette -- --ignored --nocapture` prints them.
#[test]
#[ignore = "a measurement"]
fn costs() {
    let t = Table::with_bank(100_000);
    let round = t.first;
    let measure = |what: &str, by: &str, call: Box<dyn FnOnce() + std::panic::UnwindSafe>| {
        let ran = t.run(by, move || {
            let before = gas_remaining();
            call();
            before - gas_remaining()
        });
        println!("{what}: {} gas", ran.assert_return_as::<u64>());
        t.env.advance_block();
    };
    let on = |spots: std::ops::Range<u32>| -> Vec<Bet> {
        spots.map(|spot| Bet { spot, amount: ONE }).collect()
    };
    let (one, two, ten) = (on(17..18), on(17..18), on(1..11));
    let bet = |bets: Vec<Bet>| Box::new(move || game().bet(round, &bets));
    measure("the first bet of a round", "alice", bet(one));
    measure("a bet", "bob", bet(two));
    measure("bets on ten spots in a call", "bob", bet(ten));
    let back = move || game().take_back(round, 10, ONE);
    measure("taking a bet back", "bob", Box::new(back));
    t.at(BETS_MS + 1);
    let throw = move || FlybyTasksClient::new(&who("tasks")).run(&who("roulette"), round);
    measure("throwing the ball", "operator", Box::new(throw));
    let ((proof, wanted), _) = t.draw(round);
    let answer = move || random().fulfil(&who("roulette"), round, &proof);
    measure("the operator's part", "operator", Box::new(answer));
    let ledger = t.run("operator", move || {
        ledger_for(&proof, wanted, *get_block_timepoint() / 1_000_000 + 3000)
    });
    let ledger: Ledger = ledger.assert_return_as();
    let bring = move || random().bring(&who("roulette"), round, &ledger);
    measure("the ledger, which lands it", "anyone", Box::new(bring));
    let collect = move || game().collect(round, &vec![17]);
    measure("collecting", "alice", Box::new(collect));
    let next = round + 1;
    t.at(ROUND_MS + 1);
    let bet = move || {
        game().bet(
            next,
            &vec![Bet {
                spot: 17,
                amount: ONE,
            }],
        )
    };
    measure("the first bet of the next round", "alice", Box::new(bet));
    let back = move || game().take_back(next, 17, ONE);
    measure("taking the only bet back", "alice", Box::new(back));
    t.at(ROUND_MS + BETS_MS + 1);
    let end = move || FlybyTasksClient::new(&who("tasks")).run(&who("roulette"), next);
    measure("ending a round without bets", "operator", Box::new(end));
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
        RouletteError::NotNow,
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
    for amount in [0, -ONE, LEAST - 1, i128::MIN] {
        fails(bet(RED, amount), RouletteError::BadAmount);
    }
    for amount in [most(RED) + 1, i128::MAX] {
        fails(bet(RED, amount), RouletteError::TooMuch);
    }
}

#[test]
fn a_ball_in_the_air_pays_nothing_yet() {
    let t = Table::new();
    t.bet("alice", RED, 1);
    fails(t.collect("alice", &[RED]), RouletteError::NotNow);
    let proof = t.close();
    fails(t.collect("alice", &[RED]), RouletteError::NotNow);
    t.land(proof).assert_success();
    t.collect("alice", &[RED]).assert_success();
}

/// Alice gets back what she bet, and nobody won or lost.
fn gave_all_back(t: &Table) {
    t.collect("alice", &[17]).assert_success();
    assert_eq!(t.held("alice"), 10_000 * ONE);
    assert_eq!(t.bank(), BANK * ONE);
    t.assert_settled();
}

#[test]
fn a_round_without_the_operators_part_gives_every_bet_back() {
    let t = Table::new();
    t.bet("alice", 17, 10);
    let fall = t.close();
    let round = t.first;
    t.at(BETS_MS + LOST_MS - 1);
    fails(t.void(round), RouletteError::NotNow);
    t.at(BETS_MS + LOST_MS);
    t.void(round).assert_success();
    fails(t.void(round), RouletteError::NotNow);
    // What comes after all changes nothing.
    assert!(!t.answer(round, fall.0).is_success());
    assert!(!t.bring(round, fall).is_success());
    gave_all_back(&t);
}

#[test]
fn a_round_with_the_operators_part_can_land_for_an_hour() {
    let t = Table::new();
    t.bet("alice", 17, 10);
    let fall = t.close();
    let round = t.first;
    assert!(!t.bring(round, fall).is_success());
    // It may come late, as nobody can know the number yet.
    t.at(BETS_MS + LOST_MS);
    t.answer(round, fall.0).assert_success();
    t.at(BETS_MS + LOST_MS + LAND_MS - 2);
    fails(t.void(round), RouletteError::NotNow);
    fails(t.collect("alice", &[17]), RouletteError::NotNow);
    t.at(BETS_MS + LOST_MS + LAND_MS);
    t.void(round).assert_success();
    fails(t.void(round), RouletteError::NotNow);
    assert!(!t.bring(round, fall).is_success());
    gave_all_back(&t);
}

#[test]
fn a_ball_lands_once() {
    let t = Table::new();
    t.bet("alice", 17, 10);
    let round = t.first;
    let fall = t.close();
    t.land(fall).assert_success();
    let after = (t.bank(), t.owed());
    t.at(BETS_MS + LOST_MS + LAND_MS);
    assert!(!t.answer(round, fall.0).is_success());
    assert!(!t.bring(round, fall).is_success());
    fails(t.void(round), RouletteError::NotNow);
    assert_eq!((t.bank(), t.owed()), after);
    t.collect("alice", &[17]).assert_success();
    t.assert_settled();
}

#[test]
fn a_ball_that_was_not_thrown_in_time_gives_every_bet_back() {
    let t = Table::new();
    t.bet("alice", 17, 10);
    let round = t.first;
    t.at(BETS_MS + LOST_MS);
    let spin = move || game().spin(round);
    fails(t.run("bob", spin), RouletteError::NotNow);
    // As after a stop of the session that the timer outlived.
    t.tick(round).assert_success();
    t.env.advance_block();
    fails(t.run("bob", spin), RouletteError::NotNow);
    gave_all_back(&t);
}

#[test]
fn a_ball_just_in_time_still_counts() {
    let t = Table::new();
    t.bet("alice", 17, 10);
    let round = t.first;
    let (proof, _) = t.draw(round);
    t.at(BETS_MS + LOST_MS - 2);
    t.run("bob", move || game().spin(round)).assert_success();
    t.at(BETS_MS + LOST_MS - 1);
    t.land(proof).assert_success();
    t.collect("alice", &[17]).assert_success();
    assert_eq!(t.held("alice"), 10_350 * ONE);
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
        RouletteError::NotNow,
    );
    t.tick(round).assert_success();
}

#[test]
fn stellar_gets_the_latest_numbers() {
    let t = Table::new();
    t.bet("alice", 17, 10);
    let proof = t.close();
    let landed = t.land(proof);
    let commits = landed.filter_events::<CommitEvent>(&who("port"));
    let state = commits[0].payload().state.as_slice().to_vec();
    let ledger = landed.filter_events::<RandomLedgerEvent>(&who("random"))[0]
        .payload()
        .ledger;
    assert_eq!(state.len(), 48 + KEPT + 32 + 32);
    assert_eq!(state[..8], 1u64.to_be_bytes());
    assert_eq!(state[8..16], t.first.to_be_bytes());
    assert_eq!(state[16..32], (10 * ONE).to_be_bytes());
    assert_eq!(state[32..48], (360 * ONE).to_be_bytes());
    assert_eq!(state[48..51], [17, 255, 255]);
    let round = t.first;
    let digest: [u8; 32] = t
        .run("operator", move || {
            let whole = [
                b"flyby_roulette/2".as_slice(),
                who("roulette").as_slice(),
                &round.to_be_bytes(),
                &key(SECRET),
                &closed(&value(&proof.0), &ledger),
            ]
            .concat();
            *sha256(&whole)
        })
        .assert_return_as();
    assert_eq!(state[48 + KEPT..80 + KEPT], digest);
    assert_eq!(amounts(&state), ((BANK - 350) * ONE, 360 * ONE));
}

#[test]
fn stellar_gets_the_bank_and_what_is_owed_whatever_goes_on() {
    let t = Table::new();
    let (first, next) = (t.first, t.first + 1);
    // Of the first round one bet is taken back, and its ball stays away.
    t.bet("alice", 17, 10);
    t.bet("bob", BLACK, 100);
    t.take_back("bob", BLACK, 40 * ONE).assert_success();
    let one = t.close();
    // Before the next one lands, somebody plays a third.
    t.at(ROUND_MS + 1);
    let (two, number) = t.draw(next);
    t.try_bet("bob", next, number, 50 * ONE).assert_success();
    t.env.advance_block();
    let won = 50 * 36 * ONE;
    t.at(2 * ROUND_MS + 1);
    t.run("bob", move || game().spin(next)).assert_success();
    t.env.advance_block();
    t.try_bet("bank", next + 1, 0, ONE).assert_success();
    t.env.advance_block();
    // The bank is all there, though it has set much of it aside.
    let state = sent(&t.land_in(next, two));
    let bank = (BANK + 50) * ONE - won;
    assert_eq!(t.assert_counts(&state, 71 * ONE), (bank, won));
    assert!(t.bank() < bank);
    t.answer(first, one.0).assert_success();
    // The stuck ball lands in the block in which what the other one paid is collected. Both calls see what was before the block, so
    // the amounts are those of a ball that came first.
    t.run("bob", move || game().collect(next, &vec![number]))
        .assert_success();
    let state = sent(&t.bring(first, one));
    let bank = bank + 70 * ONE - 480 * ONE;
    assert_eq!(amounts(&state), (bank, won + 480 * ONE));
    assert_eq!(t.owed(), 480 * ONE);
    t.collect("alice", &[17]).assert_success();
    // The third round ends without a bet, and nothing is set aside any more.
    t.run("bank", move || game().take_back(next + 1, 0, ONE))
        .assert_success();
    t.at(2 * ROUND_MS + BETS_MS + 1);
    t.run("bob", move || game().spin(next + 1)).assert_success();
    t.env.advance_block();
    assert_eq!(t.bank(), bank);
    // It goes home with what is owed by then.
    let release = || FlybyAppClient::new(&who("roulette")).flyby_release(ID);
    let home = t.run("operator", release);
    t.env.advance_block();
    let state = sent(&home);
    assert_eq!(t.assert_counts(&state, 0), (bank, 120 * ONE));
}

#[test]
fn a_table_that_nobody_played_goes_home_as_it_came() {
    let t = Table::new();
    let release = || FlybyAppClient::new(&who("roulette")).flyby_release(ID);
    assert!(sent(&t.run("operator", release)).is_empty());
}

/// The state that a landing sent to Stellar.
fn sent(landed: &TransactResult) -> Vec<u8> {
    let commits = landed.filter_events::<CommitEvent>(&who("port"));
    commits[0].payload().state.as_slice().to_vec()
}

#[test]
fn numbers_move_up_until_the_oldest_drops_out() {
    let t = Table::new();
    let (mut state, mut latest) = (vec![], vec![]);
    for n in 0..KEPT as u64 + 3 {
        let round = t.first + n;
        t.at(n * ROUND_MS + BETS_MS - 1);
        t.try_bet("bank", round, RED, LEAST).assert_success();
        let (proof, number) = t.draw(round);
        latest.insert(0, number as u8);
        t.at(n * ROUND_MS + BETS_MS + 60);
        t.tick(round).assert_success();
        t.env.advance_block();
        state = sent(&t.land_in(round, proof));
    }
    latest.truncate(KEPT);
    assert_eq!(state[..8], (KEPT as u64 + 3).to_be_bytes());
    assert_eq!(state[48..48 + KEPT], latest);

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
    let small = |round| t.try_bet("bank", round, RED, LEAST).assert_success();
    small(first);
    let (one, _) = t.draw(first);
    t.at(ROUND_MS + 1);
    t.run("bob", move || game().spin(first)).assert_success();
    small(next);
    let (two, number) = t.draw(next);
    t.at(ROUND_MS + BETS_MS + 60);
    t.tick(next).assert_success();
    t.env.advance_block();
    assert_eq!(sent(&t.land_in(next, two))[48..50], [number as u8, 255]);
    let laid = t.laid(next);
    assert_eq!(laid.pots[RED as usize], LEAST);
    let state = sent(&t.land_in(first, one));
    // What everyone sees is the newer round.
    assert_eq!(t.laid(next), laid);
    assert_eq!(state[..8], 2u64.to_be_bytes());
    assert_eq!(state[8..16], next.to_be_bytes());
    assert_eq!(state[48..50], [number as u8, 255]);
}

#[test]
fn a_table_that_went_home_still_pays_its_bets() {
    let t = Table::new();
    t.bet("alice", 17, 10);
    let proof = t.close();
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
