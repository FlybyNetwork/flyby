extern crate std;

use super::*;
use ed25519_dalek::{Signer, SigningKey};
use flyby_hub::{Bundle, Commit, FlybyHub, FlybyHubClient, Signature};
use soroban_sdk::{
    symbol_short,
    testutils::{storage::Instance as _, Address as _, Ledger as _},
    xdr::ToXdr,
};

struct World {
    chain: Env,
    hub: FlybyHubClient<'static>,
    oracle: OracleClient<'static>,
    key: SigningKey,
    operator: u32,
}

fn world() -> World {
    let chain = Env::default();
    chain.mock_all_auths();
    let hub = FlybyHubClient::new(&chain, &chain.register(FlybyHub, ()));
    let owner = Address::generate(&chain);
    let assets = vec![&chain, symbol_short!("BTC"), symbol_short!("XLM")];
    let oracle = chain.register(Oracle, (hub.address.clone(), owner, assets));
    let key = SigningKey::from_bytes(&[1; 32]);
    let signers = vec![
        &chain,
        BytesN::from_array(&chain, key.verifying_key().as_bytes()),
    ];
    World {
        operator: hub.register_operator(&Address::generate(&chain), &signers, &1),
        oracle: OracleClient::new(&chain, &oracle),
        hub,
        key,
        chain,
    }
}

impl World {
    fn open(&self) -> u64 {
        let engine_app = BytesN::from_array(&self.chain, &[9; 32]);
        self.oracle.open(&self.operator, &engine_app)
    }

    fn commit(&self, delegation: u64, number: u64, state: &Bytes, release: bool) -> bool {
        let commit = Commit {
            key: record(&self.chain),
            delegation,
            after: number - 1,
            number,
            state: state.clone(),
            release,
        };
        let bundle = Bundle {
            domain: Symbol::new(&self.chain, "flyby_bundle_v1"),
            network: self.chain.ledger().network_id(),
            hub: self.hub.address.clone(),
            operator: self.operator,
            app: self.oracle.address.clone(),
            commits: vec![&self.chain, commit],
            actions: vec![&self.chain],
        };
        let bytes: std::vec::Vec<u8> = bundle.clone().to_xdr(&self.chain).iter().collect();
        let signature = Signature {
            signer: 0,
            signature: BytesN::from_array(&self.chain, &self.key.sign(&bytes).to_bytes()),
        };
        self.hub
            .try_commit(
                &bundle.operator,
                &bundle.app,
                &bundle.commits,
                &bundle.actions,
                &vec![&self.chain, signature],
            )
            .is_ok()
    }

    fn saved(&self, numbers: [u64; 4]) -> Bytes {
        let mut state = Bytes::new(&self.chain);
        for number in numbers {
            state.extend_from_array(&number.to_be_bytes());
        }
        state
    }

    fn last(&self, name: &str) -> Option<(i128, u64)> {
        let asset = Asset::Other(Symbol::new(&self.chain, name));
        let last = self.oracle.lastprice(&asset);
        last.map(|p| (p.price, p.timestamp))
    }
}

#[test]
fn prices_follow_the_session_and_come_home() {
    let w = world();
    assert_eq!(w.last("BTC"), None);
    let session = w.open();
    assert_eq!(w.last("BTC"), None);

    assert!(w.commit(session, 1, &w.saved([500, 60, 0, 0]), false));
    assert_eq!(w.last("BTC"), Some((500, 60)));
    assert_eq!(w.last("XLM"), None);

    w.oracle.close();
    assert!(w.commit(session, 2, &w.saved([501, 61, 7, 62]), true));
    assert_eq!(w.last("BTC"), Some((501, 61)));
    assert_eq!(w.last("XLM"), Some((7, 62)));
    assert_ne!(w.open(), session);
    assert_eq!(w.last("XLM"), Some((7, 62)));
}

#[test]
fn answers_as_other_oracles_do() {
    let w = world();
    let session = w.open();
    assert!(w.commit(session, 1, &w.saved([500, 60, 7, 62]), false));
    let btc = Asset::Other(symbol_short!("BTC"));
    let last = PriceData {
        price: 500,
        timestamp: 60,
    };
    assert_eq!(w.oracle.base(), Asset::Other(symbol_short!("USD")));
    assert_eq!(w.oracle.assets().first(), Some(btc.clone()));
    assert_eq!(w.oracle.assets().len(), 2);
    assert_eq!(w.oracle.price(&btc, &59), None);
    w.chain.ledger().set_timestamp(100);
    assert_eq!(w.oracle.price(&btc, &60), Some(last.clone()));
    assert_eq!(w.oracle.price(&btc, &100), Some(last.clone()));
    // Yet to come, and then too long after the price.
    assert_eq!(w.oracle.price(&btc, &101), None);
    w.chain.ledger().set_timestamp(1000);
    assert_eq!(w.oracle.price(&btc, &119), Some(last.clone()));
    assert_eq!(w.oracle.price(&btc, &120), None);
    assert_eq!(w.oracle.prices(&btc, &0), None);
    assert_eq!(w.oracle.prices(&btc, &5), Some(vec![&w.chain, last]));
    assert_eq!(w.last("ETH"), None);
    let token = Asset::Stellar(w.hub.address.clone());
    assert_eq!(w.oracle.lastprice(&token), None);
}

#[test]
fn a_silent_session_leaves_the_last_price_and_its_time() {
    let w = world();
    let session = w.open();
    assert!(w.commit(session, 1, &w.saved([500, 60, 7, 62]), false));
    let ready = w.oracle.close();
    assert!(w.oracle.try_rollback().is_err());
    w.chain.ledger().set_sequence_number(ready);
    w.oracle.rollback();
    assert!(!w.commit(session, 2, &w.saved([1, 99, 1, 99]), true));
    assert_eq!(w.last("BTC"), Some((500, 60)));
}

#[test]
fn a_record_of_the_wrong_size_does_not_come_home() {
    let w = world();
    let session = w.open();
    w.oracle.close();
    let short = Bytes::from_array(&w.chain, &[1; 16]);
    assert!(!w.commit(session, 1, &short, true));
    assert_eq!(w.last("BTC"), None);
}

#[test]
fn only_the_owner_moves_the_prices() {
    let w = world();
    w.open();
    w.chain.set_auths(&[]);
    let id = BytesN::from_array(&w.chain, &[9; 32]);
    assert!(w.oracle.try_open(&w.operator, &id).is_err());
    assert!(w.oracle.try_close().is_err());
    assert!(w.oracle.try_rollback().is_err());
    let state = w.saved([1, 1, 1, 1]);
    let home = w.oracle.try_flyby_undelegate(&record(&w.chain), &state);
    assert!(home.is_err());
}

mod reader {
    use super::super::{Asset, OracleClient};
    use soroban_sdk::{contract, contractimpl, Address, Env};

    #[contract]
    pub struct Reader;

    #[contractimpl]
    impl Reader {
        pub fn worth(env: Env, oracle: Address, asset: Asset, amount: i128) -> i128 {
            let oracle = OracleClient::new(&env, &oracle);
            let last = oracle.lastprice(&asset).unwrap();
            assert!(last.timestamp + 180 >= env.ledger().timestamp());
            amount * last.price / 10i128.pow(oracle.decimals())
        }
    }
}

#[test]
fn another_contract_reads_a_price() {
    let w = world();
    let session = w.open();
    let price = 50_000_0000_0000;
    assert!(w.commit(session, 1, &w.saved([price, 60, 7, 62]), false));
    let reader = reader::ReaderClient::new(&w.chain, &w.chain.register(reader::Reader, ()));
    let btc = Asset::Other(symbol_short!("BTC"));
    w.chain.ledger().set_timestamp(100);
    assert_eq!(reader.worth(&w.oracle.address, &btc, &2), 100_000);
    w.chain.ledger().set_timestamp(300);
    let old = reader.try_worth(&w.oracle.address, &btc, &2);
    assert!(old.is_err());
}

#[test]
fn reading_a_price_keeps_the_oracle_from_being_archived() {
    let w = world();
    let left = || {
        w.chain
            .as_contract(&w.oracle.address, || w.chain.storage().instance().get_ttl())
    };
    let days = left();
    w.chain.ledger().with_mut(|l| l.sequence_number += days);
    assert_eq!(left(), 0);
    w.last("BTC");
    assert_eq!(left(), 518_400);
}
