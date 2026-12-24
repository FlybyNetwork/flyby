use flyby_engine::*;
use flyby_testapp::AppClient;
use thruput_sdk::crypto::sha256;
use thruput_sdk::*;

fn who(name: &str) -> ContractAddress {
    ContractAddress::named(name)
}

fn random() -> FlybyRandomClient {
    FlybyRandomClient::new(&who("random"))
}

fn secret(round: u8) -> [u8; 32] {
    [round; 32]
}

struct Chain(TestEnvironmentHandle);

impl Chain {
    fn new() -> Self {
        let env = TestEnvironment::no_cost();
        flyby_random::register_mock_contract(&env).deploy_contract_to(&who("random"));
        flyby_testapp::register_mock_contract(&env).deploy_contract_to(&who("app"));
        let c = Chain(env);
        c.run("operator", || {
            random().initialize(&who("operator"), *sha256(&secret(1)))
        })
        .assert_success();
        c.next_block();
        c
    }

    fn next_block(&self) {
        self.0.advance_block();
    }

    fn run<R: xdr::WriteXDR + 'static>(
        &self,
        caller: &str,
        f: impl FnOnce() -> R + std::panic::UnwindSafe + 'static,
    ) -> TransactResult {
        self.0.transact(|tx| tx.call(&who(caller)).run(f))
    }

    fn ask(&self, seed: u8) -> TransactResult {
        self.run("alice", move || {
            AppClient::new(&who("app")).ask(5, [seed; 32])
        })
    }

    fn turn(&self, caller: &str, to: u8) -> TransactResult {
        self.run(caller, move || {
            random().turn(to as u64, *sha256(&secret(to)))
        })
    }

    fn fulfil(&self, with: u8) -> TransactResult {
        self.run("anyone", move || {
            random().fulfil(&who("app"), 5, secret(with))
        })
    }

    fn value(&self) -> Option<[u8; 32]> {
        self.run("anyone", || AppClient::new(&who("app")).value())
            .assert_return_as()
    }
}

fn fails(result: TransactResult, with: RandomError) {
    assert_eq!(result.assert_abort_as::<RandomError>(), with);
}

#[test]
fn a_value_comes_from_the_secret_fixed_before_the_request_and_the_seed() {
    let c = Chain::new();
    c.ask(7).assert_success();
    c.next_block();
    // While the round is open its secret would let others ask knowing the answer.
    fails(c.fulfil(1), RandomError::RoundOpen);
    c.turn("operator", 2).assert_success();
    c.next_block();
    fails(c.fulfil(2), RandomError::WrongSecret);
    fails(c.ask(8), RandomError::AlreadyAsked);
    c.fulfil(1).assert_success();
    c.next_block();

    let expected = c.run("anyone", || {
        let mut source = secret(1).to_vec();
        source.extend_from_slice(who("app").as_slice());
        source.extend_from_slice(&5u64.to_be_bytes());
        source.extend_from_slice(&[7; 32]);
        *sha256(&source)
    });
    assert_eq!(c.value(), Some(expected.assert_return_as()));
    fails(c.fulfil(1), RandomError::NoRequest);
}

#[test]
fn a_request_beside_a_turn_keeps_the_old_secret() {
    let c = Chain::new();
    c.turn("operator", 2).assert_success();
    c.ask(0).assert_success();
    c.next_block();
    c.fulfil(1).assert_success();
    c.next_block();
    // Asked again, the same tag gives a new value.
    let first = c.value();
    c.ask(0).assert_success();
    c.next_block();
    fails(c.fulfil(1), RandomError::RoundOpen);
    c.turn("operator", 3).assert_success();
    c.next_block();
    c.fulfil(2).assert_success();
    c.next_block();
    assert_ne!(c.value(), first);
}

#[test]
fn only_the_operator_turns_the_round() {
    let c = Chain::new();
    fails(c.turn("mallory", 9), RandomError::NotOperator);
    fails(
        c.run("mallory", || random().initialize(&who("mallory"), [0; 32])),
        RandomError::AlreadyInitialized,
    );
}
