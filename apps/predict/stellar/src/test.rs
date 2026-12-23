use super::*;
use flyby_hub::testutils::TestHub;
use soroban_sdk::testutils::{Address as _, Ledger as _};

struct World {
    chain: Env,
    hub: TestHub,
    game: PredictClient<'static>,
}

fn world() -> World {
    let chain = Env::default();
    chain.mock_all_auths();
    let hub = TestHub::new(&chain);
    let owner = Address::generate(&chain);
    let game = chain.register(Predict, (hub.hub.address.clone(), owner));
    World {
        game: PredictClient::new(&chain, &game),
        hub,
        chain,
    }
}

impl World {
    fn open(&self) -> u64 {
        let engine_app = BytesN::from_array(&self.chain, &[9; 32]);
        self.game.open(&self.hub.operator, &engine_app)
    }

    fn round(&self, number: u64) -> Bytes {
        let mut state = Bytes::from_array(&self.chain, &number.to_be_bytes());
        state.extend_from_array(&100u64.to_be_bytes());
        state.extend_from_array(&90u64.to_be_bytes());
        state.extend_from_array(&3i128.to_be_bytes());
        state.extend_from_array(&4i128.to_be_bytes());
        state.push_back(1);
        state
    }

    fn commit(&self, id: u64, number: u64, state: &Bytes, release: bool) -> bool {
        let (app, key) = (&self.game.address, &market(&self.chain));
        self.hub.commit(app, key, id, number, state, release, None)
    }
}

#[test]
fn the_last_round_follows_the_session_and_comes_home() {
    let w = world();
    assert_eq!(w.game.last(), None);
    let id = w.open();
    let engine_app = BytesN::from_array(&w.chain, &[9; 32]);
    assert!(w.game.try_open(&w.hub.operator, &engine_app).is_err());
    assert!(w.commit(id, 1, &w.round(6), false));
    let last = w.game.last().unwrap();
    assert_eq!((last.number, last.start, last.end), (6, 100, 90));
    assert_eq!((last.up, last.down, last.outcome), (3, 4, Outcome::Down));
    w.game.close();
    assert!(w.commit(id, 2, &w.round(7), true));
    assert_eq!(w.game.last().unwrap().number, 7);
    assert_ne!(w.open(), id);
    assert_eq!(w.game.last().unwrap().number, 7);
}

#[test]
fn a_silent_session_loses_the_market() {
    let w = world();
    let id = w.open();
    assert!(w.commit(id, 1, &w.round(6), false));
    let ready = w.game.close();
    assert!(w.game.try_rollback().is_err());
    w.chain.ledger().set_sequence_number(ready);
    w.game.rollback();
    assert!(!w.commit(id, 2, &w.round(7), true));
    assert_eq!(w.game.last().unwrap().number, 6);
}

#[test]
fn only_the_owner_moves_the_market() {
    let w = world();
    w.open();
    w.chain.set_auths(&[]);
    let engine_app = BytesN::from_array(&w.chain, &[9; 32]);
    assert!(w.game.try_open(&w.hub.operator, &engine_app).is_err());
    assert!(w.game.try_close().is_err());
    assert!(w.game.try_rollback().is_err());
    let state = w.round(9);
    assert!(w
        .game
        .try_flyby_undelegate(&market(&w.chain), &state)
        .is_err());
}
