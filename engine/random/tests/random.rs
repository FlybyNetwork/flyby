use flyby_engine::*;
use flyby_testapp::AppClient;
use flyby_random::prover::{key, prove, value};
use thruput_sdk::*;

fn who(name: &str) -> ContractAddress {
    ContractAddress::named(name)
}

fn random() -> FlybyRandomClient {
    FlybyRandomClient::new(&who("random"))
}

const SECRET: u64 = 1234;

struct Chain(TestEnvironmentHandle);

impl Chain {
    fn new() -> Self {
        let env = TestEnvironment::no_cost();
        flyby_random::register_mock_contract(&env).deploy_contract_to(&who("random"));
        flyby_testapp::register_mock_contract(&env).deploy_contract_to(&who("app"));
        let c = Chain(env);
        // With this key every value would be the same.
        fails(
            c.run("operator", || random().initialize([0; 32])),
            RandomError::WrongKey,
        );
        c.next_block();
        c.run("operator", || {
            random().initialize(key(SECRET))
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

    fn prove(&self, secret: u64, count: u64, seed: u8) -> Proof {
        self.run("operator", move || {
            prove(secret, &who("app"), 5, count, &[seed; 32])
        })
        .assert_return_as()
    }

    fn fulfil(&self, proof: Proof) -> TransactResult {
        self.run("anyone", move || random().fulfil(&who("app"), 5, &proof))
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
fn a_value_follows_from_the_key_and_the_request() {
    let c = Chain::new();
    fails(c.fulfil(c.prove(SECRET, 1, 7)), RandomError::NoRequest);
    c.ask(7).assert_success();
    c.next_block();
    fails(c.ask(8), RandomError::AlreadyAsked);
    let proof = c.prove(SECRET, 1, 7);
    c.fulfil(proof).assert_success();
    c.next_block();
    let expected = c.run("anyone", move || value(&proof)).assert_return_as();
    assert_eq!(c.value(), Some(expected));
    fails(c.fulfil(proof), RandomError::NoRequest);
}

#[test]
fn the_operator_cannot_pick() {
    let c = Chain::new();
    c.ask(7).assert_success();
    c.next_block();
    let good = c.prove(SECRET, 1, 7);
    let other = c.prove(SECRET, 1, 8);
    for wrong in [
        // Another key, another time asked, another seed.
        c.prove(SECRET + 1, 1, 7),
        c.prove(SECRET, 2, 7),
        other,
        // The value of one request with the rest of a good proof.
        Proof { point: other.point, ..good },
        Proof { challenge: [0; 16], ..good },
        Proof { response: [1; 32], ..good },
        // Neither a scalar nor points.
        Proof { response: [255; 32], ..good },
        Proof { point: [255; 32], ..good },
        Proof { point: [0; 32], ..good },
    ] {
        fails(c.fulfil(wrong), RandomError::WrongProof);
    }
    assert_eq!(c.value(), None);
    c.fulfil(good).assert_success();
}

#[test]
fn a_seed_used_again_gives_another_value() {
    let c = Chain::new();
    c.ask(0).assert_success();
    c.next_block();
    c.fulfil(c.prove(SECRET, 1, 0)).assert_success();
    c.next_block();
    let first = c.value();
    c.ask(0).assert_success();
    c.next_block();
    fails(c.fulfil(c.prove(SECRET, 1, 0)), RandomError::WrongProof);
    c.fulfil(c.prove(SECRET, 2, 0)).assert_success();
    c.next_block();
    assert_ne!(c.value(), first);
}

#[test]
fn the_key_is_set_once() {
    let c = Chain::new();
    fails(
        c.run("mallory", || random().initialize(key(9))),
        RandomError::AlreadyInitialized,
    );
}
