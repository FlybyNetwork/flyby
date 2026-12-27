use super::*;
use flyby_hub::testutils::TestHub;
use soroban_sdk::testutils::{Address as _, Ledger as _};

struct World {
    chain: Env,
    hub: TestHub,
    book: TaplineClient<'static>,
}

fn world() -> World {
    let chain = Env::default();
    chain.mock_all_auths();
    let hub = TestHub::new(&chain);
    let owner = Address::generate(&chain);
    let book = chain.register(Tapline, (hub.hub.address.clone(), owner));
    World {
        book: TaplineClient::new(&chain, &book),
        hub,
        chain,
    }
}

impl World {
    fn open(&self) -> u64 {
        let engine_app = BytesN::from_array(&self.chain, &[9; 32]);
        self.book.open(&self.hub.operator, &engine_app)
    }

    fn after(&self, taps: i128) -> Bytes {
        let mut state = Bytes::new(&self.chain);
        for n in [taps, 200, 190, 5010] {
            state.extend_from_array(&n.to_be_bytes());
        }
        state.extend_from_array(&77u64.to_be_bytes());
        state
    }

    fn commit(&self, id: u64, number: u64, state: &Bytes, release: bool) -> bool {
        let (app, key) = (&self.book.address, &record(&self.chain));
        self.hub.commit(app, key, id, number, state, release, None)
    }

    fn taps(&self) -> i128 {
        self.book.totals().unwrap().taps
    }
}

#[test]
fn the_totals_follow_the_session_and_come_home() {
    let w = world();
    assert_eq!(w.book.totals(), None);
    let id = w.open();
    assert_eq!(w.book.totals(), None);
    let engine_app = BytesN::from_array(&w.chain, &[9; 32]);
    assert!(w.book.try_open(&w.hub.operator, &engine_app).is_err());
    assert!(w.commit(id, 1, &w.after(6), false));
    let written = Totals {
        taps: 6,
        staked: 200,
        paid: 190,
        held: 5010,
        column: 77,
    };
    assert_eq!(w.book.totals(), Some(written));
    w.book.close();
    assert!(w.commit(id, 2, &w.after(7), true));
    assert_eq!(w.taps(), 7);
    assert_ne!(w.open(), id);
    assert_eq!(w.taps(), 7);
}

#[test]
fn a_silent_session_loses_the_record() {
    let w = world();
    let id = w.open();
    assert!(w.commit(id, 1, &w.after(6), false));
    let ready = w.book.close();
    assert!(w.book.try_rollback().is_err());
    w.chain.ledger().set_sequence_number(ready);
    w.book.rollback();
    assert!(!w.commit(id, 2, &w.after(7), true));
    assert_eq!(w.taps(), 6);
}

#[test]
fn nobody_else_writes_the_totals_or_moves_the_record() {
    let w = world();
    w.open();
    w.chain.set_auths(&[]);
    let engine_app = BytesN::from_array(&w.chain, &[9; 32]);
    assert!(w.book.try_open(&w.hub.operator, &engine_app).is_err());
    assert!(w.book.try_close().is_err());
    assert!(w.book.try_rollback().is_err());
    let state = w.after(9);
    assert!(w
        .book
        .try_flyby_undelegate(&record(&w.chain), &state)
        .is_err());
}
