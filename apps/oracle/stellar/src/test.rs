extern crate std;

use super::*;
use ed25519_dalek::{Signer, SigningKey};
use flyby_hub::{Bundle, Commit, FlybyHub, FlybyHubClient, Signature};
use soroban_sdk::{
    symbol_short,
    testutils::{storage::Instance as _, Address as _, Ledger as _},
    vec,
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

    /// A record with the price and second of each asset, and no more.
    fn saved(&self, [btc, at, xlm, xlm_at]: [u64; 4]) -> Bytes {
        self.record(&[btc, at, btc, btc, at], &[xlm, xlm_at, xlm, xlm, xlm_at])
    }

    /// A record with these first numbers of each asset, and zeros after them.
    fn record(&self, btc: &[u64], xlm: &[u64]) -> Bytes {
        let mut state = Bytes::new(&self.chain);
        for asset in [btc, xlm] {
            let numbers = asset.iter().chain(std::iter::repeat(&0));
            for number in numbers.take(NUMBERS as usize) {
                state.extend_from_array(&number.to_be_bytes());
            }
        }
        state
    }

    fn at(&self, second: u64) {
        self.chain.ledger().set_timestamp(second);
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
    w.at(200);

    assert!(w.commit(session, 1, &w.saved([500, 60, 0, 0]), false));
    assert_eq!(w.last("BTC"), Some((500, 60)));
    assert_eq!(w.last("XLM"), None);

    w.oracle.close();
    assert!(w.commit(session, 2, &w.saved([501, 125, 7, 62]), true));
    assert_eq!(w.last("BTC"), Some((501, 120)));
    assert_eq!(w.last("XLM"), Some((7, 60)));
    assert_ne!(w.open(), session);
    assert_eq!(w.last("XLM"), Some((7, 60)));
}

#[test]
fn answers_as_other_oracles_do() {
    let w = world();
    let session = w.open();
    let btc = Asset::Other(symbol_short!("BTC"));
    assert_eq!(w.oracle.base(), Asset::Other(symbol_short!("USD")));
    let xlm = Asset::Other(symbol_short!("XLM"));
    assert_eq!(w.oracle.assets(), vec![&w.chain, btc.clone(), xlm]);
    assert_eq!((w.oracle.decimals(), w.oracle.resolution()), (8, 60));

    let state = w.record(&[500, 659, 480, 510, 600, 490, 595, 470, 421], &[7, 660]);
    assert!(w.commit(session, 1, &state, false));
    w.at(659);
    let minute = |price, timestamp| PriceData { price, timestamp };
    let kept = [minute(500, 600), minute(490, 540), minute(470, 420)];
    assert_eq!(w.oracle.lastprice(&btc), Some(kept[0].clone()));
    assert_eq!(w.oracle.prices(&btc, &0), None);
    assert_eq!(
        w.oracle.prices(&btc, &2),
        Some(vec![&w.chain, kept[0].clone(), kept[1].clone()])
    );
    assert_eq!(
        w.oracle.prices(&btc, &50),
        Some(Vec::from_array(&w.chain, kept.clone()))
    );

    for (second, found) in [(600, 0), (659, 0), (540, 1), (599, 1), (420, 2), (479, 2)] {
        assert_eq!(w.oracle.price(&btc, &second), Some(kept[found].clone()));
    }
    // Yet to come, a minute without a price, and before all that is kept.
    for second in [660, 480, 539, 419, 0, u64::MAX] {
        assert_eq!(w.oracle.price(&btc, &second), None);
    }
    let token = Asset::Stellar(w.hub.address.clone());
    for unknown in [Asset::Other(symbol_short!("ETH")), token] {
        assert_eq!(w.oracle.lastprice(&unknown), None);
        assert_eq!(w.oracle.price(&unknown, &600), None);
        assert_eq!(w.oracle.prices(&unknown, &5), None);
        assert_eq!(w.oracle.last_save(&unknown), None);
    }
}

#[test]
fn tells_the_exact_second_and_the_low_and_high() {
    let w = world();
    let btc = Asset::Other(symbol_short!("BTC"));
    assert_eq!(w.oracle.last_save(&btc), None);
    let session = w.open();
    let state = w.record(&[500, 659, 480, 510, 614], &[]);
    assert!(w.commit(session, 1, &state, false));
    let save = Save {
        price: 500,
        second: 659,
        low: 480,
        high: 510,
        since: 614,
    };
    assert_eq!(w.oracle.last_save(&btc), Some(save));
    assert_eq!(
        w.oracle.last_save(&Asset::Other(symbol_short!("XLM"))),
        None
    );
}

#[test]
fn a_minute_the_ledger_is_not_in_yet_waits() {
    let w = world();
    let session = w.open();
    let state = w.record(&[500, 661, 480, 510, 614, 490, 640], &[7, 661]);
    assert!(w.commit(session, 1, &state, false));
    w.at(658);
    assert_eq!(w.last("BTC"), Some((490, 600)));
    assert_eq!(w.last("XLM"), None);
    w.at(660);
    assert_eq!(w.last("BTC"), Some((500, 660)));
    assert_eq!(w.last("XLM"), Some((7, 660)));
}

#[test]
fn ten_minutes_are_kept() {
    let w = world();
    let session = w.open();
    let mut btc = std::vec![100, 6000, 100, 100, 6000];
    for i in 1..=PAST as u64 {
        btc.extend([100 - i, 6000 - 60 * i]);
    }
    assert!(w.commit(session, 1, &w.record(&btc, &btc), false));
    // Also while the ledger is still in the minute before the last price's.
    for (now, first) in [(5999, 1), (6000, 0), (6059, 0)] {
        w.at(now);
        for name in ["BTC", "XLM"] {
            let asset = Asset::Other(Symbol::new(&w.chain, name));
            let kept = w.oracle.prices(&asset, &100).unwrap();
            let kept: std::vec::Vec<_> = kept.iter().map(|p| (p.price, p.timestamp)).collect();
            let wanted = (first..first + 10).map(|i| (100 - i as i128, 6000 - 60 * i));
            assert_eq!(kept, wanted.collect::<std::vec::Vec<_>>());
            let oldest = 6000 - 60 * (first + 9);
            assert!(w.oracle.price(&asset, &oldest).is_some());
            assert_eq!(w.oracle.price(&asset, &(oldest - 1)), None);
        }
    }
}

#[test]
fn after_a_long_silence_there_is_a_price_before_the_ledger_is_in_the_new_minute() {
    let w = world();
    let session = w.open();
    let btc = [100, 9600, 100, 100, 9600, 90, 6000];
    assert!(w.commit(session, 1, &w.record(&btc, &btc), false));
    let asset = Asset::Other(symbol_short!("BTC"));
    w.at(9598);
    assert_eq!(w.last("BTC"), Some((90, 6000)));
    assert_eq!(w.oracle.prices(&asset, &10), None);
    w.at(9600);
    assert_eq!(w.last("BTC"), Some((100, 9600)));
    assert_eq!(w.oracle.prices(&asset, &10).unwrap().len(), 1);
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
    w.at(1000);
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

    // Nor when the owner takes it back: the next session goes on with the one before.
    assert!(w.commit(session, 1, &short, false));
    assert_eq!(w.last("BTC"), None);
    let ready = w.oracle.close();
    w.chain.ledger().set_sequence_number(ready);
    w.oracle.rollback();
    let next = w.open();
    let record = w.hub.record(&w.oracle.address, &record(&w.chain)).unwrap();
    assert_eq!(
        (record.delegation, record.state),
        (next, w.record(&[], &[]))
    );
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
    assert!(w.oracle.try_upgrade(&id).is_err());
    let state = w.saved([1, 1, 1, 1]);
    let home = w.oracle.try_flyby_undelegate(&record(&w.chain), &state);
    assert!(home.is_err());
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

#[test]
fn the_next_session_goes_on_with_the_same_contract_and_its_prices() {
    let w = world();
    let old = w.open();
    w.at(1000);
    assert!(w.commit(
        old,
        1,
        &w.record(&[500, 660, 480, 510, 614, 490, 640], &[7, 660]),
        false
    ));
    let signers = w.hub.operator(&w.operator).signers;
    let owner = Address::generate(&w.chain);
    let next = World {
        operator: w.hub.register_operator(&owner, &signers, &1),
        ..w
    };
    let engine_app = BytesN::from_array(&next.chain, &[8; 32]);
    assert!(next.oracle.try_open(&next.operator, &engine_app).is_err());
    let ready = next.oracle.close();
    next.chain.ledger().set_sequence_number(ready);
    next.oracle.rollback();
    let session = next.oracle.open(&next.operator, &engine_app);
    assert_eq!(next.last("BTC"), Some((500, 660)));
    let btc = Asset::Other(symbol_short!("BTC"));
    assert_eq!(next.oracle.prices(&btc, &5).unwrap().len(), 2);

    assert!(next.commit(session, 1, &next.saved([505, 900, 7, 900]), false));
    assert_eq!(next.last("BTC"), Some((505, 900)));
}

#[test]
fn prices_go_back_ten_minutes_and_lastprice_as_far_as_it_has_to() {
    let w = world();
    let session = w.open();
    // Saved before and after an outage of six minutes.
    let state = w.record(&[500, 1000, 500, 500, 1000, 490, 640], &[]);
    assert!(w.commit(session, 1, &state, false));
    let btc = Asset::Other(symbol_short!("BTC"));
    let last = PriceData {
        price: 500,
        timestamp: 960,
    };
    w.at(600 + 599);
    assert_eq!(w.oracle.prices(&btc, &10).unwrap().len(), 2);
    assert_eq!(w.oracle.price(&btc, &600).unwrap().price, 490);
    w.at(600 + 600);
    assert_eq!(
        w.oracle.prices(&btc, &10),
        Some(vec![&w.chain, last.clone()])
    );
    assert_eq!(w.oracle.price(&btc, &600), None);
    w.at(960 + 600);
    assert_eq!(w.oracle.prices(&btc, &10), None);
    assert_eq!(w.oracle.price(&btc, &960), None);
    assert_eq!(w.oracle.lastprice(&btc), Some(last));
}

/// With the contract that is shipped, as only a built one can be replaced.
#[test]
fn new_code_keeps_the_address_the_prices_and_the_session() {
    const SHIPPED: &[u8] = include_bytes!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../contracts/stellar/flyby_oracle.wasm"
    ));
    let mut w = world();
    let owner = Address::generate(&w.chain);
    let assets = vec![&w.chain, symbol_short!("BTC"), symbol_short!("XLM")];
    let made = (w.hub.address.clone(), owner, assets);
    w.oracle = OracleClient::new(&w.chain, &w.chain.register(SHIPPED, made));
    let session = w.open();
    w.at(100);
    assert!(w.commit(session, 1, &w.saved([500, 60, 7, 62]), false));

    // A section that nobody reads gives the same code another hash.
    let mut other = Bytes::from_slice(&w.chain, SHIPPED);
    other.extend_from_array(b"\x00\x05\x04test");
    let hash = w.chain.deployer().upload_contract_wasm(other);
    let before = w.oracle.address.executable();
    w.oracle.upgrade(&hash);
    assert_ne!(w.oracle.address.executable(), before);
    assert_eq!(w.last("BTC"), Some((500, 60)));
    assert!(w.commit(session, 2, &w.saved([501, 90, 7, 90]), false));
    assert_eq!(w.last("BTC"), Some((501, 60)));
}

/// An operator pays 1 XLM for a commit at most, and to keep a contract for longer costs more than that.
#[test]
fn what_the_hub_calls_keeps_the_contract_no_longer() {
    let w = world();
    let session = w.open();
    w.at(100);
    let lives = || {
        let read = || w.chain.storage().instance().get_ttl();
        w.chain.as_contract(&w.oracle.address, read)
    };
    w.chain.ledger().with_mut(|l| {
        l.min_persistent_entry_ttl = 518_400;
        l.sequence_number += 400_000;
    });
    let left = lives();
    assert!(left < 518_400 / 2);
    assert!(w.commit(session, 1, &w.saved([500, 60, 7, 62]), true));
    assert_eq!(lives(), left);
}
