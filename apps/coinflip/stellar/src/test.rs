use super::*;
use flyby_hub::testutils::TestHub;
use soroban_sdk::testutils::{Address as _, Ledger as _};

struct World {
    chain: Env,
    hub: TestHub,
    game: CoinflipClient<'static>,
}

fn world() -> World {
    let chain = Env::default();
    chain.mock_all_auths();
    let hub = TestHub::new(&chain);
    let owner = Address::generate(&chain);
    let game = chain.register(Coinflip, (hub.hub.address.clone(), owner));
    World {
        game: CoinflipClient::new(&chain, &game),
        hub,
        chain,
    }
}

impl World {
    fn open(&self) -> u64 {
        let engine_app = BytesN::from_array(&self.chain, &[9; 32]);
        self.game.open(&self.hub.operator, &engine_app)
    }

    fn state(&self, flips: u64, heads: u64) -> Bytes {
        let mut state = Bytes::from_array(&self.chain, &flips.to_be_bytes());
        state.extend_from_array(&heads.to_be_bytes());
        state.extend_from_array(&50i128.to_be_bytes());
        state.extend_from_array(&[flips as u8; 32]);
        state
    }

    fn commit(&self, id: u64, number: u64, state: &Bytes, release: bool) -> bool {
        let (app, key) = (&self.game.address, &coin(&self.chain));
        self.hub.commit(app, key, id, number, state, release, None)
    }
}

#[test]
fn the_count_follows_the_session_and_comes_home() {
    let w = world();
    assert_eq!(w.game.count(), None);
    let id = w.open();
    let engine_app = BytesN::from_array(&w.chain, &[9; 32]);
    assert!(w.game.try_open(&w.hub.operator, &engine_app).is_err());
    assert!(w.commit(id, 1, &w.state(5, 2), false));
    let count = w.game.count().unwrap();
    assert_eq!((count.flips, count.heads, count.staked), (5, 2, 50));
    assert_eq!(count.hash.to_array(), [5; 32]);
    w.game.close();
    assert!(w.commit(id, 2, &w.state(6, 3), true));
    assert_eq!(w.game.count().unwrap().flips, 6);
    assert_ne!(w.open(), id);
    assert_eq!(w.game.count().unwrap().heads, 3);
}

#[test]
fn a_silent_session_loses_the_coin() {
    let w = world();
    let id = w.open();
    assert!(w.commit(id, 1, &w.state(6, 1), false));
    let ready = w.game.close();
    assert!(w.game.try_rollback().is_err());
    w.chain.ledger().set_sequence_number(ready);
    w.game.rollback();
    assert!(!w.commit(id, 2, &w.state(7, 1), true));
    assert_eq!(w.game.count().unwrap().flips, 6);
}

#[test]
fn what_is_no_count_is_not_kept() {
    let w = world();
    let id = w.open();
    assert!(w.commit(id, 1, &w.state(6, 6), true));
    let short = Bytes::from_array(&w.chain, &[1, 2, 3]);
    for broken in [short, w.state(1, 2), Bytes::new(&w.chain)] {
        let id = w.open();
        assert!(w.commit(id, 1, &broken, false));
        let ready = w.game.close();
        w.chain.ledger().set_sequence_number(ready);
        w.game.rollback();
        assert_eq!(w.game.count().unwrap().flips, 6);
    }
    let id = w.open();
    assert!(!w.commit(id, 1, &w.state(1, 2), true));
    // One that a session lets go of empty.
    assert!(w.commit(id, 1, &Bytes::new(&w.chain), true));
    assert_eq!(w.game.count().unwrap().flips, 6);
    w.open();
}

#[test]
fn only_the_owner_moves_the_coin() {
    let w = world();
    w.open();
    w.chain.set_auths(&[]);
    let engine_app = BytesN::from_array(&w.chain, &[9; 32]);
    assert!(w.game.try_open(&w.hub.operator, &engine_app).is_err());
    assert!(w.game.try_close().is_err());
    assert!(w.game.try_rollback().is_err());
    let state = w.state(9, 5);
    assert!(w
        .game
        .try_flyby_undelegate(&coin(&w.chain), &state)
        .is_err());
}
