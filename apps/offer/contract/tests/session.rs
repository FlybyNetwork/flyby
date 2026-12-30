//! The port and the offer working together on one session.

use ::offer::{Config, OfferClient, OfferError, record::Prices};
use flyby_engine::*;
use thruput_sdk::stats::gas_remaining;
use thruput_sdk::*;

const HOME: StellarAddress = StellarAddress::Contract([7; 32]);

fn who(name: &str) -> ContractAddress {
    ContractAddress::named(name)
}

fn port() -> FlybyPortClient {
    FlybyPortClient::new(&who("port"))
}

fn offer() -> OfferClient {
    OfferClient::new(&who("offer"))
}

fn at(sell_price: u32, buy_price: u32) -> Prices {
    Prices {
        sell_price,
        buy_price,
    }
}

struct Session(TestEnvironmentHandle);

impl Session {
    fn new() -> Self {
        let env = TestEnvironment::no_cost();
        if std::env::var("BUILT").is_ok() {
            // What is shipped, with the gas and the memory that it takes.
            for (file, at) in [("flyby_port", "port"), ("offer", "offer")] {
                let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../contracts/engine");
                let contract = load_rv32_contract(format!("{folder}/{file}.rv32a"));
                env.setup_create_contract(&contract);
                env.setup_create_deployment(&who(at), &contract);
            }
        } else {
            flyby_port::register_mock_contract(&env).deploy_contract_to(&who("port"));
            ::offer::register_mock_contract(&env).deploy_contract_to(&who("offer"));
        }
        let s = Session(env);
        s.run("operator", || {
            port().initialize(&who("operator"));
            offer().initialize(&Config {
                port: Address::new(who("port")),
                home: HOME,
            });
        })
        .assert_success();
        s.next_block();
        s
    }

    /// Runs `f` as `caller` in the current block.
    fn run<R: xdr::WriteXDR + 'static>(
        &self,
        caller: &str,
        f: impl FnOnce() -> R + std::panic::UnwindSafe + 'static,
    ) -> TransactResult {
        self.0.transact(|tx| tx.call(&who(caller)).run(f))
    }

    fn next_block(&self) {
        self.0.advance_block();
    }

    fn receive(&self, app: StellarAddress, state: State) -> TransactResult {
        self.run("operator", move || {
            let player = who("seller");
            let data = player.as_slice().try_into().unwrap();
            let key = b"prices".as_slice().try_into().unwrap();
            port().receive(1, &who("offer"), &app, key, state, data)
        })
    }

    fn price(&self, caller: &str, prices: Prices) -> TransactResult {
        self.run(caller, move || offer().updt_price(1, &prices))
    }

    fn prices(&self) -> Option<Prices> {
        self.run("anyone", || offer().prices(1)).assert_return_as()
    }
}

/// The state that a call sent to Stellar, and whether that was the last.
fn sent(result: &TransactResult) -> (State, bool) {
    result.assert_success();
    let events = result.filter_events::<CommitEvent>(&who("port"));
    let commit = events[0].payload();
    (commit.state.as_slice().try_into().unwrap(), commit.release)
}

fn refused(result: TransactResult, why: OfferError) {
    assert_eq!(result.assert_abort_as::<OfferError>(), why);
}

fn release(s: &Session, caller: &str) -> TransactResult {
    s.run(caller, || {
        FlybyAppClient::new(&who("offer")).flyby_release(1)
    })
}

#[test]
fn prices_arrive_change_and_go_home() {
    let s = Session::new();
    s.receive(HOME, at(1, 2).to_state()).assert_success();
    s.next_block();
    for buy_price in 3..=50 {
        s.price("seller", at(1, buy_price)).assert_success();
        s.next_block();
    }
    let commit = s.run("seller", || offer().commit(1));
    assert_eq!(sent(&commit), (at(1, 50).to_state(), false));
    s.next_block();
    assert_eq!(sent(&release(&s, "operator")), (at(1, 50).to_state(), true));
    s.next_block();
    assert_eq!(s.prices(), None);
    refused(s.price("seller", at(1, 3)), OfferError::NotHere);
}

#[test]
fn a_price_cannot_be_lost_to_a_release_in_its_block() {
    let s = Session::new();
    s.receive(HOME, at(1, 2).to_state()).assert_success();
    s.next_block();
    s.price("seller", at(1, 3)).assert_success();
    assert!(!release(&s, "operator").is_success());
    s.next_block();
    assert_eq!(sent(&release(&s, "operator")), (at(1, 3).to_state(), true));
    assert!(!s.price("seller", at(1, 4)).is_success());
}

#[test]
fn new_prices_in_the_block_of_a_commit_are_not_left_out_of_it() {
    for prices_first in [true, false] {
        let s = Session::new();
        s.receive(HOME, at(1, 2).to_state()).assert_success();
        s.next_block();
        let change = || s.price("seller", at(1, 9));
        let commit = || s.run("seller", || offer().commit(1));
        if prices_first {
            change().assert_success();
            assert!(!commit().is_success());
            s.next_block();
        } else {
            assert_eq!(sent(&commit()), (at(1, 2).to_state(), false));
            assert!(!change().is_success());
            s.next_block();
            change().assert_success();
            s.next_block();
        }
        assert_eq!(sent(&commit()), (at(1, 9).to_state(), false));
        s.next_block();
        assert_eq!(s.prices(), Some(at(1, 9)));
    }
}

#[test]
fn only_the_seller_changes_them_and_never_to_zero() {
    let s = Session::new();
    s.receive(HOME, at(1, 2).to_state()).assert_success();
    s.next_block();
    refused(s.price("mallory", at(1, 3)), OfferError::NotAllowed);
    refused(s.price("seller", at(0, 3)), OfferError::ZeroPrice);
    refused(s.price("seller", at(1, 0)), OfferError::ZeroPrice);
    refused(
        s.run("mallory", || offer().commit(1)),
        OfferError::NotAllowed,
    );
    refused(release(&s, "mallory"), OfferError::NotAllowed);
    assert_eq!(s.prices(), Some(at(1, 2)));
}

#[test]
fn only_the_offer_on_stellar_lends_here() {
    let s = Session::new();
    let stranger = StellarAddress::Contract([9; 32]);
    refused(
        s.receive(stranger, at(1, 2).to_state()),
        OfferError::Stranger,
    );
    refused(s.receive(HOME, State::default()), OfferError::BadState);
    let forged = s.run("mallory", || {
        let (key, state) = (Key::default(), at(1, 2).to_state());
        FlybyAppClient::new(&who("offer")).flyby_receive(1, &HOME, key, state, Data::default())
    });
    refused(forged, OfferError::NotAllowed);
}

/// `BUILT=1 cargo test -p offer far_from_the_gas -- --nocapture` measures what was built last.
#[test]
fn sending_the_prices_is_far_from_the_gas_there_is() {
    let s = Session::new();
    s.receive(HOME, at(1, 2).to_state()).assert_success();
    s.next_block();
    s.price("seller", at(u32::MAX, u32::MAX)).assert_success();
    s.next_block();
    let result = s.run("seller", || {
        let before = gas_remaining();
        offer().commit(1);
        before - gas_remaining()
    });
    assert_eq!(sent(&result).0, at(u32::MAX, u32::MAX).to_state());
    let gas = result.assert_return_as::<u64>();
    println!("{gas} gas to send the prices");
    // A call has 25 million.
    assert!(gas < 5_000_000, "{gas}");
}
