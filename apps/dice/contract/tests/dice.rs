use core::cell::Cell;
use dice::*;
use flyby_engine::*;
use thruput_sdk::*;

/// What the player adds to each roll.
const SEED: [u8; 32] = [3; 32];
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
    round: Cell<u64>,
}

impl Table {
    /// A table where alice sits down with a score of 100 and a best pot of 9.
    fn new() -> Self {
        let env = TestEnvironment::no_cost();
        flyby_port::register_mock_contract(&env).deploy_contract_to(&who("port"));
        flyby_random::register_mock_contract(&env).deploy_contract_to(&who("random"));
        dice::register_mock_contract(&env).deploy_contract_to(&who("dice"));
        let t = Table {
            env,
            round: Cell::new(1),
        };
        t.run("operator", || {
            port().initialize(&who("operator"));
            FlybyRandomClient::new(&who("random")).initialize(&who("operator"), [3; 32]);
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
        self.run("alice", || dice().roll(1, SEED))
    }

    /// Starts a round of random values with the secret `secret`.
    fn turn(&self, secret: [u8; 32]) {
        let round = self.round.get() + 1;
        self.round.set(round);
        self.run("operator", move || {
            FlybyRandomClient::new(&who("random")).turn(round, *crypto::sha256(&secret))
        })
        .assert_success();
        self.env.advance_block();
    }

    /// Rolls a die that will land on `side`, and returns the secret that lands it.
    fn aim(&self, side: u32) -> [u8; 32] {
        let secret = self
            .run("operator", move || {
                let lands = |secret: &[u8; 32]| {
                    let (dice, tag) = (who("dice"), 1u64.to_be_bytes());
                    let source = [&secret[..], dice.as_slice(), &tag, &SEED].concat();
                    face(&crypto::sha256(&source)) == side
                };
                (0..=255u8).map(|n| [n; 32]).find(lands).unwrap()
            })
            .assert_return_as();
        self.turn(secret);
        self.roll().assert_success();
        self.env.advance_block();
        secret
    }

    fn land(&self, secret: [u8; 32]) {
        self.turn([0; 32]);
        self.run("operator", move || {
            FlybyRandomClient::new(&who("random")).fulfil(&who("dice"), 1, secret)
        })
        .assert_success();
        self.env.advance_block();
    }

    fn throw(&self, side: u32) {
        self.land(self.aim(side));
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
fn a_smaller_pot_is_banked_without_a_new_best() {
    let t = Table::new();
    t.throw(2);
    let banked = t.bank();
    assert_eq!(committed(&banked), [(102, 9)]);
    assert!(banked.filter_events::<ActionEvent>(&who("port")).is_empty());
}

#[test]
fn a_one_loses_the_pot_but_not_the_score() {
    let t = Table::new();
    t.throw(6);
    t.throw(1);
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
        t.run("mallory", || dice().roll(1, SEED)),
        DiceError::NotAllowed,
    );
    fails(t.run("mallory", || dice().bank(1)), DiceError::NotAllowed);
    let release = || FlybyAppClient::new(&who("dice")).flyby_release(1);
    fails(t.run("mallory", release), DiceError::NotAllowed);
    let land = || FlybyRandomAppClient::new(&who("dice")).flyby_random(1, [5; 32]);
    fails(t.run("mallory", land), DiceError::NotAllowed);
    let elsewhere = t.receive(2, StellarAddress::Contract([9; 32]));
    fails(elsewhere, DiceError::Stranger);
}
