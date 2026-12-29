use flyby_engine::*;
use flyby_random::prover::{key, ledger, prove, stellar, value};
use flyby_random::{AFTER_MS, WITHIN_MS, closed, seal, signed};
use flyby_testapp::AppClient;
use thruput_sdk::crypto::{sha256, verify_signature_ed25519};
use thruput_sdk::*;

fn who(name: &str) -> ContractAddress {
    ContractAddress::named(name)
}

fn random() -> FlybyRandomClient {
    FlybyRandomClient::new(&who("random"))
}

const SECRET: u64 = 1234;
const TERMS: [u8; 32] = [3; 32];

/// The hash of "Test SDF Network ; September 2015".
const NETWORK: &str = "cee0302d59844d32bdca915c8203dd44b33fbb7edc19051ea37abedf28ecd472";
/// One of the three validators of the Stellar Development Foundation there.
const VALIDATOR: &str = "a824cd18bc9d75064d299a5b5baca43bc3aa2f326938153d8c2f9bb5cb6df033";

fn bytes<const N: usize>(hex: &str) -> [u8; N] {
    core::array::from_fn(|i| u8::from_str_radix(&hex[2 * i..2 * i + 2], 16).unwrap())
}

/// Ledger 6503549 of Stellar's testnet.
fn real() -> Ledger {
    Ledger {
        transactions: bytes("a71d19249f33f38d634a27c92b310e45c8109cefc0e3afd3ec227891ae2e0854"),
        closed: 1_798_541_406,
        closed_ms: 1_798_541_406_740,
        validator: bytes(VALIDATOR),
        signature: bytes(
            "fdf5b548e6b7739a6afb28d11e6467f8cbafd5ee8ddd61164f44c3d5be4c26030425fb1e8d1eeb81b36ea39f1ca464fe435b38bc63e99d2ca0455ad3db59c409",
        ),
    }
}

struct Chain(TestEnvironmentHandle);

impl Chain {
    fn new() -> Self {
        let env = TestEnvironment::no_cost();
        flyby_random::register_mock_contract(&env).deploy_contract_to(&who("random"));
        flyby_testapp::register_mock_contract(&env).deploy_contract_to(&who("app"));
        let c = Chain(env);
        // With this key every value would be the same.
        fails(
            c.run("operator", || random().initialize([0; 32], &stellar(7))),
            RandomError::WrongKey,
        );
        c.next_block();
        c.run("operator", || random().initialize(key(SECRET), &stellar(7)))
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
        self.prove_for(secret, count, [seed; 32])
    }

    fn prove_for(&self, secret: u64, count: u64, seed: [u8; 32]) -> Proof {
        self.run("operator", move || {
            prove(secret, &who("app"), 5, count, &seed)
        })
        .assert_return_as()
    }

    fn ask_sealed(&self, hashes: Vec<[u8; 32]>, is_ledger: bool) -> TransactResult {
        self.run("alice", move || {
            AppClient::new(&who("app")).ask_sealed(5, TERMS, &hashes, is_ledger)
        })
    }

    /// Gives the operator's part of a sealed request.
    fn answer(&self, count: u64, hashes: &[[u8; 32]]) -> [u8; 32] {
        let hashes = hashes.to_vec();
        let seed = self
            .run("anyone", move || seal(&TERMS, &hashes))
            .assert_return_as();
        let proof = self.prove_for(SECRET, count, seed);
        self.fulfil(proof).assert_success();
        self.next_block();
        self.run("anyone", move || value(&proof)).assert_return_as()
    }

    fn open(&self, place: u32, secret: [u8; 32]) -> TransactResult {
        self.run("anyone", move || {
            random().open(&who("app"), 5, place, secret)
        })
    }

    fn put(&self, place: u32, secret: [u8; 32]) -> TransactResult {
        self.run("anyone", move || {
            random().put(&who("app"), 5, place, secret)
        })
    }

    fn bring(&self, ledger: Ledger) -> TransactResult {
        self.run("anyone", move || random().bring(&who("app"), 5, &ledger))
    }

    fn take_back(&self) -> TransactResult {
        self.run("alice", || AppClient::new(&who("app")).take_back(5))
    }

    fn sealed(&self) -> Option<Sealed> {
        self.run("anyone", || random().sealed(&who("app"), 5))
            .assert_return_as()
    }

    fn hash(&self, secret: [u8; 32]) -> [u8; 32] {
        self.run("anyone", move || *sha256(&secret))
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
        Proof {
            point: other.point,
            ..good
        },
        Proof {
            challenge: [0; 16],
            ..good
        },
        Proof {
            response: [1; 32],
            ..good
        },
        // Neither a scalar nor points.
        Proof {
            response: [255; 32],
            ..good
        },
        Proof {
            point: [255; 32],
            ..good
        },
        Proof {
            point: [0; 32],
            ..good
        },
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
        c.run("mallory", || random().initialize(key(9), &stellar(7))),
        RandomError::AlreadyInitialized,
    );
}

#[test]
fn a_sealed_number_takes_the_operators_part_and_every_secret() {
    let c = Chain::new();
    let secrets = [[1; 32], [2; 32]];
    let hashes = secrets.map(|secret| c.hash(secret));
    c.ask_sealed(hashes.to_vec(), false).assert_success();
    c.next_block();
    fails(
        c.ask_sealed(hashes.to_vec(), false),
        RandomError::AlreadyAsked,
    );
    fails(c.ask(7), RandomError::AlreadyAsked);
    // A secret that is out before the operator's part would let it choose whether to answer.
    fails(c.open(0, secrets[0]), RandomError::NotAnswered);

    let part = c.answer(1, &hashes);
    assert_eq!(c.value(), None);
    assert_eq!(c.sealed().unwrap().answer.unwrap().value, part);
    for (place, secret) in [(0, secrets[1]), (1, secrets[0]), (2, secrets[0])] {
        fails(c.open(place, secret), RandomError::WrongSecret);
    }
    fails(
        c.bring(ledger(7, [5; 32], u64::MAX)),
        RandomError::WrongSecret,
    );

    c.open(1, secrets[1]).assert_success();
    c.next_block();
    fails(c.open(1, secrets[1]), RandomError::WrongSecret);
    assert_eq!(c.value(), None);
    c.open(0, secrets[0]).assert_success();
    c.next_block();
    let number = c
        .run("anyone", move || opened(&part, &secrets))
        .assert_return_as();
    assert_eq!(c.value(), Some(number));
    assert_ne!(number, part);
    fails(c.open(0, secrets[0]), RandomError::NoRequest);
    assert_eq!(c.sealed(), None);

    // The next one is counted on, whatever kind it is.
    c.ask(7).assert_success();
    c.next_block();
    c.fulfil(c.prove(SECRET, 2, 7)).assert_success();
}

#[test]
fn the_operator_answers_a_sealed_request_once_and_for_these_terms() {
    let c = Chain::new();
    let hashes = vec![c.hash([1; 32])];
    c.ask_sealed(hashes.clone(), false).assert_success();
    c.next_block();
    let others = hashes.clone();
    let seed = c
        .run("anyone", move || seal(&[4; 32], &others))
        .assert_return_as();
    fails(
        c.fulfil(c.prove_for(SECRET, 1, seed)),
        RandomError::WrongProof,
    );
    c.answer(1, &hashes);
    let seed = c
        .run("anyone", move || seal(&TERMS, &hashes))
        .assert_return_as();
    fails(
        c.fulfil(c.prove_for(SECRET, 1, seed)),
        RandomError::NoRequest,
    );
}

#[test]
fn a_sealed_request_has_one_to_four_hashes() {
    let c = Chain::new();
    fails(c.ask_sealed(vec![], false), RandomError::BadSeal);
    fails(c.ask_sealed(vec![[1; 32]; 5], false), RandomError::BadSeal);
    let secrets = [[1; 32], [2; 32], [3; 32], [4; 32]];
    let hashes = secrets.map(|secret| c.hash(secret));
    c.ask_sealed(hashes.to_vec(), false).assert_success();
    c.next_block();
    c.answer(1, &hashes);
    for (place, secret) in (0..).zip(secrets) {
        c.open(place, secret).assert_success();
        c.next_block();
    }
    assert!(c.value().is_some());
}

/// Stellar's ledgers are five seconds apart at least, wherever the operator's part falls between two.
#[test]
fn only_one_ledger_can_count() {
    for into in [0, 1, 999, 1000, 1001, 2500, 4999] {
        let mut taken = Vec::new();
        for nth in 0..4 {
            let c = Chain::new();
            c.ask_sealed(vec![], true).assert_success();
            c.next_block();
            c.answer(1, &[]);
            let at = c.sealed().unwrap().answer.unwrap().at;
            let closed = at - into + nth * 5000;
            if c.bring(ledger(7, [5; 32], closed)).is_success() {
                taken.push(closed - at);
            }
        }
        assert_eq!(taken.len(), 1, "{into} ms into a ledger: {taken:?}");
        assert!(taken[0] > AFTER_MS && taken[0] <= AFTER_MS + WITHIN_MS);
    }
}

#[test]
fn a_ledger_has_to_be_signed_and_later_than_the_operators_part() {
    let c = Chain::new();
    c.ask_sealed(vec![], true).assert_success();
    c.next_block();
    fails(
        c.bring(ledger(7, [5; 32], u64::MAX)),
        RandomError::NotAnswered,
    );
    let part = c.answer(1, &[]);
    let at = c.sealed().unwrap().answer.unwrap().at;
    let good = ledger(7, [5; 32], at + AFTER_MS + 1);
    for wrong in [
        ledger(7, [5; 32], at + AFTER_MS),
        // By then an earlier one has closed.
        ledger(7, [5; 32], at + AFTER_MS + WITHIN_MS + 1),
        // Nobody that the session knows.
        ledger(8, [5; 32], good.closed_ms),
        Ledger {
            closed_ms: good.closed_ms + 1,
            ..good
        },
        Ledger {
            closed: good.closed + 1,
            ..good
        },
        Ledger {
            transactions: [6; 32],
            ..good
        },
        Ledger {
            validator: bytes(VALIDATOR),
            ..good
        },
        Ledger {
            signature: [0; 64],
            ..good
        },
    ] {
        fails(c.bring(wrong), RandomError::WrongLedger);
    }
    fails(c.open(0, [1; 32]), RandomError::WrongSecret);
    c.bring(good).assert_success();
    c.next_block();
    let number = c
        .run("anyone", move || closed(&part, &good))
        .assert_return_as();
    assert_eq!(c.value(), Some(number));
    fails(c.bring(good), RandomError::NoRequest);
}

#[test]
fn the_signature_of_a_testnet_ledger_fits() {
    let c = Chain::new();
    c.ask_sealed(vec![], true).assert_success();
    c.next_block();
    c.answer(1, &[]);
    let is_signed = || {
        let Ledger {
            validator,
            signature,
            ..
        } = real();
        let bytes = signed(&bytes(NETWORK), &real());
        verify_signature_ed25519(&validator.into(), &signature.into(), &bytes)
    };
    assert!(c.run("anyone", is_signed).assert_return_as::<bool>());
}

#[test]
fn a_secret_counts_as_given_also_without_a_call_to_the_app() {
    let c = Chain::new();
    let secrets = [[1; 32], [2; 32]];
    let hashes = secrets.map(|secret| c.hash(secret));
    c.ask_sealed(hashes.to_vec(), false).assert_success();
    c.next_block();
    fails(c.put(0, secrets[0]), RandomError::NotAnswered);
    let part = c.answer(1, &hashes);
    fails(c.put(0, secrets[1]), RandomError::WrongSecret);
    fails(c.put(2, secrets[0]), RandomError::WrongSecret);
    c.put(0, secrets[0]).assert_success();
    c.next_block();
    // The other one is missing, so there is nothing to give the app.
    for again in [c.put(0, secrets[0]), c.open(0, secrets[0])] {
        fails(again, RandomError::WrongSecret);
    }
    let number = c
        .run("anyone", move || opened(&part, &secrets))
        .assert_return_as();
    let last = c.put(1, secrets[1]);
    let said = last.filter_events::<RandomOpenEvent>(&who("random"));
    assert_eq!(said[0].payload().value, Some(number));
    c.next_block();
    assert_eq!(c.value(), None);
    let there = c
        .run("anyone", || random().sealed(&who("app"), 5)?.number())
        .assert_return_as::<Option<[u8; 32]>>();
    assert_eq!(there, Some(number));
    fails(c.open(1, secrets[0]), RandomError::WrongSecret);
    c.open(1, secrets[1]).assert_success();
    c.next_block();
    assert_eq!((c.value(), c.sealed()), (Some(number), None));
    fails(c.open(1, secrets[1]), RandomError::NoRequest);
}

#[test]
fn an_app_can_give_up_a_sealed_request() {
    let c = Chain::new();
    fails(c.take_back(), RandomError::NoRequest);
    let secrets = [[1; 32], [2; 32]];
    let hashes = secrets.map(|secret| c.hash(secret));
    c.ask_sealed(hashes.to_vec(), false).assert_success();
    c.next_block();
    let taken: Sealed = c.take_back().assert_return_as();
    assert_eq!((taken.answer, taken.terms), (None, TERMS));
    c.next_block();

    c.ask_sealed(hashes.to_vec(), false).assert_success();
    c.next_block();
    // The answer to the one that was given up does not fit this one.
    let other = hashes;
    let seed = c
        .run("anyone", move || seal(&TERMS, &other))
        .assert_return_as();
    fails(
        c.fulfil(c.prove_for(SECRET, 1, seed)),
        RandomError::WrongProof,
    );
    c.answer(2, &hashes);
    c.open(1, secrets[1]).assert_success();
    c.next_block();
    let taken: Sealed = c.take_back().assert_return_as();
    assert!(taken.answer.is_some());
    assert_eq!(taken.secrets, vec![None, Some(secrets[1])]);
    c.next_block();
    fails(c.open(0, secrets[0]), RandomError::NoRequest);
    assert_eq!(c.value(), None);
    // One without a seal is not the app's to give up.
    c.ask(7).assert_success();
    c.next_block();
    fails(c.take_back(), RandomError::NoRequest);
}
