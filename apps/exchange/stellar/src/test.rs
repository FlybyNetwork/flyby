use super::*;
use flyby_hub::testutils::TestHub;
use soroban_sdk::testutils::{Address as _, Ledger as _};

struct World {
    chain: Env,
    hub: TestHub,
    book: ExchangeClient<'static>,
}

fn world() -> World {
    let chain = Env::default();
    chain.mock_all_auths();
    let hub = TestHub::new(&chain);
    let owner = Address::generate(&chain);
    let book = chain.register(Exchange, (hub.hub.address.clone(), owner));
    World {
        book: ExchangeClient::new(&chain, &book),
        hub,
        chain,
    }
}

impl World {
    fn open(&self) -> u64 {
        let engine_app = BytesN::from_array(&self.chain, &[9; 32]);
        self.book.open(&self.hub.operator, &engine_app)
    }

    /// As the market on a session writes it.
    fn state(&self, trades: u64, last: i128) -> Bytes {
        let mut state = Bytes::new(&self.chain);
        for time in [1_000, 940, trades, 990] {
            state.extend_from_array(&time.to_be_bytes());
        }
        for amount in [last, 13, 11, 500, 10, 14, 71, 70, 61, 60] {
            state.extend_from_array(&amount.to_be_bytes());
        }
        state
    }

    fn commit(&self, id: u64, number: u64, state: &Bytes, release: bool) -> bool {
        let (app, key) = (&self.book.address, &record(&self.chain));
        self.hub.commit(app, key, id, number, state, release, None)
    }

    fn trades(&self) -> u64 {
        self.book.market().unwrap().trades
    }
}

#[test]
fn others_read_the_market_as_the_session_wrote_it() {
    let w = world();
    assert_eq!(w.book.market(), None);
    let id = w.open();
    let engine_app = BytesN::from_array(&w.chain, &[9; 32]);
    assert!(w.book.try_open(&w.hub.operator, &engine_app).is_err());
    assert_eq!(w.book.market(), None);
    assert!(w.commit(id, 1, &w.state(5, 12), false));
    let expected = Market {
        at: 1_000,
        from: 940,
        trades: 5,
        last_at: 990,
        last: 12,
        high: 13,
        low: 11,
        volume: 500,
        bid: 10,
        ask: 14,
        base_held: 71,
        base_owed: 70,
        quote_held: 61,
        quote_owed: 60,
    };
    assert_eq!(w.book.market(), Some(expected));
    w.book.close();
    assert!(w.commit(id, 2, &w.state(6, 12), true));
    assert_eq!(w.trades(), 6);
    assert_ne!(w.open(), id);
    assert_eq!(w.trades(), 6);
}

#[test]
fn a_silent_session_loses_the_record() {
    let w = world();
    let id = w.open();
    assert!(w.commit(id, 1, &w.state(6, 12), false));
    let ready = w.book.close();
    assert!(w.book.try_rollback().is_err());
    w.chain.ledger().set_sequence_number(ready);
    w.book.rollback();
    assert!(!w.commit(id, 2, &w.state(7, 12), true));
    assert_eq!(w.trades(), 6);
}

#[test]
fn what_is_no_market_is_not_kept() {
    let w = world();
    let id = w.open();
    assert!(w.commit(id, 1, &w.state(6, 12), true));
    let short = Bytes::from_array(&w.chain, &[1, 2, 3]);
    for broken in [short, w.state(9, -1), Bytes::new(&w.chain)] {
        let id = w.open();
        assert!(w.commit(id, 1, &broken, false));
        let ready = w.book.close();
        w.chain.ledger().set_sequence_number(ready);
        w.book.rollback();
        assert_eq!(w.trades(), 6);
    }
    let id = w.open();
    assert!(!w.commit(id, 1, &w.state(9, -1), true));
    // One that a session lets go of empty.
    assert!(w.commit(id, 1, &Bytes::new(&w.chain), true));
    assert_eq!(w.trades(), 6);
    w.open();
}

#[test]
fn only_the_owner_moves_the_record() {
    let w = world();
    w.open();
    w.chain.set_auths(&[]);
    let engine_app = BytesN::from_array(&w.chain, &[9; 32]);
    assert!(w.book.try_open(&w.hub.operator, &engine_app).is_err());
    assert!(w.book.try_close().is_err());
    assert!(w.book.try_rollback().is_err());
    let state = w.state(9, 12);
    let undelegate = w.book.try_flyby_undelegate(&record(&w.chain), &state);
    assert!(undelegate.is_err());
}
