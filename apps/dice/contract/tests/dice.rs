use ::dice::*;
use core::cell::Cell;
use flyby_engine::*;
use flyby_random::prover::{key, prove, value};
use thruput_sdk::*;

/// The operator's.
const SECRET: u64 = 1234;
const HOME: StellarAddress = StellarAddress::Contract([7; 32]);

fn who(name: &str) -> ContractAddress {
    ContractAddress::named(name)
}

fn port() -> FlybyPortClient {
    FlybyPortClient::new(&who("port"))
}

fn dice() -> DiceClient {
    DiceClient::new(&who("dice"))
}

fn bytes<const N: u32>(bytes: &[u8]) -> types::BytesM<N> {
    bytes.try_into().unwrap()
}

/// `to_xdr` of the player's account on Stellar.
fn user() -> Key {
    bytes(StellarAddress::Account([1; 32]).to_stellar().as_slice())
}

struct Table {
    env: TestEnvironmentHandle,
    rolls: Cell<u64>,
}

impl Table {
    /// A table where alice sits down with a score of 100 and a best round of 9.
    fn new() -> Self {
        let env = TestEnvironment::no_cost();
        flyby_port::register_mock_contract(&env).deploy_contract_to(&who("port"));
        flyby_random::register_mock_contract(&env).deploy_contract_to(&who("random"));
        ::dice::register_mock_contract(&env).deploy_contract_to(&who("dice"));
        let t = Table {
            env,
            rolls: Cell::new(0),
        };
        t.run("operator", || {
            port().initialize(&who("operator"));
            FlybyRandomClient::new(&who("random")).initialize(key(SECRET));
            dice().initialize(&Config {
                port: Address::new(who("port")),
                home: HOME,
                random: Address::new(who("random")),
            });
        })
        .assert_success();
        t.env.advance_block();
        t.receive(1, HOME).assert_success();
        t.env.advance_block();
        t
    }

    fn receive(&self, arrival: u64, app: StellarAddress) -> TransactResult {
        self.run("operator", move || {
            let state = [&100u64.to_be_bytes()[..], &9u32.to_be_bytes()].concat();
            let data = bytes(who("alice").as_slice());
            port().receive(arrival, &who("dice"), &app, user(), bytes(&state), data)
        })
    }

    fn run<R: xdr::WriteXDR + 'static>(
        &self,
        caller: &str,
        f: impl FnOnce() -> R + std::panic::UnwindSafe + 'static,
    ) -> TransactResult {
        self.env.transact(|tx| tx.call(&who(caller)).run(f))
    }

    fn roll(&self) -> TransactResult {
        self.run("alice", || dice().roll(1, [3; 32]))
    }

    /// Rolls a die that will land on `side`, and returns the proof that lands it.
    fn aim(&self, side: u32) -> Proof {
        let count = self.rolls.get() + 1;
        self.rolls.set(count);
        let (seed, proof) = self
            .run("operator", move || {
                let with = |n| ([n; 32], prove(SECRET, &who("dice"), 1, count, &[n; 32]));
                let lands = |(_, proof): &([u8; 32], Proof)| face(&value(proof)) == side;
                (0..=255u8).map(with).find(lands).unwrap()
            })
            .assert_return_as::<([u8; 32], Proof)>();
        self.run("alice", move || dice().roll(1, seed))
            .assert_success();
        self.env.advance_block();
        proof
    }

    fn land(&self, proof: Proof) -> TransactResult {
        let landed = self.run("operator", move || {
            FlybyRandomClient::new(&who("random")).fulfil(&who("dice"), 1, &proof)
        });
        landed.assert_success();
        self.env.advance_block();
        landed
    }

    /// Returns what the page is told that a one took.
    fn throw(&self, side: u32) -> u32 {
        let landed = self.land(self.aim(side));
        landed.filter_events::<RollEvent>(&who("dice"))[0]
            .payload()
            .lost
    }

    fn bank(&self) -> TransactResult {
        let banked = self.run("alice", || dice().bank(1));
        self.env.advance_block();
        banked
    }

    fn game(&self) -> Option<Game> {
        self.run("alice", || dice().play(1)).assert_return_as()
    }

    fn pot(&self) -> u32 {
        self.game().unwrap().pot
    }
}

fn fails(result: TransactResult, with: DiceError) {
    assert_eq!(result.assert_abort_as::<DiceError>(), with);
}

fn committed(result: &TransactResult) -> Vec<(u64, u32)> {
    let commits = result.filter_events::<CommitEvent>(&who("port"));
    let states = commits
        .iter()
        .map(|e| e.payload().state.as_slice().to_vec());
    states
        .map(|s| {
            let (total, best) = s.split_at(8);
            (
                u64::from_be_bytes(total.try_into().unwrap()),
                u32::from_be_bytes(best.try_into().unwrap()),
            )
        })
        .collect()
}

#[test]
fn rolls_add_up_until_they_are_banked() {
    let t = Table::new();
    t.throw(6);
    t.throw(4);
    assert_eq!(t.pot(), 10);
    let banked = t.bank();
    banked.assert_success();
    assert_eq!(committed(&banked), [(110, 10)]);
    let actions = banked.filter_events::<ActionEvent>(&who("port"));
    let action = actions[0].payload();
    assert_eq!(action.contract, HOME);
    let data = [&10u32.to_be_bytes()[..], user().as_slice()].concat();
    assert_eq!(action.data.as_slice(), data);
    fails(t.bank(), DiceError::NothingToBank);
}

#[test]
fn a_lesser_round_is_banked_without_a_new_best() {
    let t = Table::new();
    t.throw(2);
    let banked = t.bank();
    assert_eq!(committed(&banked), [(102, 9)]);
    assert!(banked.filter_events::<ActionEvent>(&who("port")).is_empty());
}

#[test]
fn the_best_round_is_the_sum_of_its_turns() {
    let t = Table::new();
    for (side, sum) in [(6, 6u32), (2, 8), (5, 13)] {
        t.throw(side);
        let banked = t.bank();
        assert_eq!(committed(&banked), [(100 + sum as u64, sum.max(9))]);
        // Only a round that beats the best is offered to the table, with its sum.
        let actions = banked.filter_events::<ActionEvent>(&who("port"));
        let sums: Vec<_> = actions
            .iter()
            .map(|e| e.payload().data.as_slice()[..4].to_vec())
            .collect();
        let expected = (sum > 9).then(|| sum.to_be_bytes().to_vec());
        assert_eq!(sums, Vec::from_iter(expected));
    }
}

#[test]
fn a_round_is_ten_turns_and_a_bank_or_a_one_ends_a_turn() {
    let t = Table::new();
    let state = || {
        let Game { turns, round, .. } = t.game().unwrap();
        (turns, round)
    };
    for turn in 0..TURNS {
        if turn % 2 == 0 {
            // More rolls do not end it.
            t.throw(3);
            t.throw(2);
            assert_eq!(state(), (turn, turn / 2 * 5));
            t.bank().assert_success();
        } else {
            t.throw(1);
        }
    }
    assert_eq!(state(), (TURNS, 25));
    fails(t.bank(), DiceError::NothingToBank);
    // The next roll begins a new round, and the old one stays the best.
    t.throw(4);
    assert_eq!(state(), (0, 0));
    let banked = t.bank();
    assert_eq!(committed(&banked), [(129, 25)]);
    assert!(banked.filter_events::<ActionEvent>(&who("port")).is_empty());
    assert_eq!(state(), (1, 4));
}

#[test]
fn a_round_can_end_with_a_bank() {
    let t = Table::new();
    for _ in 1..TURNS {
        t.throw(1);
    }
    t.throw(6);
    t.throw(6);
    assert_eq!(committed(&t.bank()), [(112, 12)]);
    assert_eq!(t.game().unwrap().turns, TURNS);
}

#[test]
fn a_one_loses_the_pot_but_not_the_score() {
    let t = Table::new();
    assert_eq!(t.throw(6), 0);
    assert_eq!(t.throw(1), 6);
    assert_eq!(t.pot(), 0);
    assert_eq!(t.game().unwrap().score, 100);
    fails(t.bank(), DiceError::NothingToBank);
}

#[test]
fn nothing_moves_while_a_die_is_in_the_air() {
    let t = Table::new();
    t.throw(5);
    let secret = t.aim(1);
    fails(t.bank(), DiceError::StillRolling);
    fails(t.roll(), DiceError::StillRolling);
    t.land(secret);
    assert_eq!(t.pot(), 0);
}

#[test]
fn banking_and_rolling_in_one_block_cannot_both_count() {
    let t = Table::new();
    t.throw(5);
    t.roll().assert_success();
    assert!(!t.run("alice", || dice().bank(1)).is_success());
}

#[test]
fn a_game_goes_home_without_its_pot() {
    let t = Table::new();
    t.throw(5);
    let secret = t.aim(6);
    let home = t.run("operator", || {
        FlybyAppClient::new(&who("dice")).flyby_release(1)
    });
    home.assert_success();
    assert_eq!(committed(&home), [(100, 9)]);
    t.env.advance_block();
    assert_eq!(t.game(), None);
    // The die lands on an empty table.
    t.land(secret);
    fails(t.roll(), DiceError::NotHere);
}

#[test]
fn strangers_get_nowhere() {
    let t = Table::new();
    fails(
        t.run("mallory", || dice().roll(1, [3; 32])),
        DiceError::NotAllowed,
    );
    fails(t.run("mallory", || dice().bank(1)), DiceError::NotAllowed);
    let release = || FlybyAppClient::new(&who("dice")).flyby_release(1);
    fails(t.run("mallory", release), DiceError::NotAllowed);
    let land = || FlybyRandomAppClient::new(&who("dice")).flyby_random(1, [5; 32]);
    fails(t.run("mallory", land), DiceError::NotAllowed);
    let elsewhere = t.receive(2, StellarAddress::Contract([9; 32]));
    fails(elsewhere, DiceError::Stranger);
    let forged = || {
        let key = b"record".as_slice().try_into().unwrap();
        let (state, data) = (
            [].as_slice().try_into().unwrap(),
            [].as_slice().try_into().unwrap(),
        );
        FlybyAppClient::new(&who("dice")).flyby_receive(2, &HOME, key, state, data)
    };
    fails(t.run("mallory", forged), DiceError::NotAllowed);
}
