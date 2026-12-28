use super::*;
use flyby_hub::testutils::TestHub;
use soroban_sdk::testutils::{Address as _, Ledger as _};

struct World {
    chain: Env,
    hub: TestHub,
    game: RouletteClient<'static>,
}

fn world() -> World {
    let chain = Env::default();
    chain.mock_all_auths();
    let hub = TestHub::new(&chain);
    let owner = Address::generate(&chain);
    let game = chain.register(Roulette, (hub.hub.address.clone(), owner));
    World {
        game: RouletteClient::new(&chain, &game),
        hub,
        chain,
    }
}

impl World {
    fn open(&self) -> u64 {
        let engine_app = BytesN::from_array(&self.chain, &[9; 32]);
        self.game.open(&self.hub.operator, &engine_app)
    }

    fn table(&self, spins: u64, latest: &[u8]) -> Bytes {
        let mut numbers = [255; KEPT];
        numbers[..latest.len()].copy_from_slice(latest);
        let mut state = Bytes::from_array(&self.chain, &spins.to_be_bytes());
        state.extend_from_array(&100u64.to_be_bytes());
        state.extend_from_array(&3i128.to_be_bytes());
        state.extend_from_array(&4i128.to_be_bytes());
        state.extend_from_array(&numbers);
        state.extend_from_array(&[spins as u8; 32]);
        state.extend_from_array(&5i128.to_be_bytes());
        state.extend_from_array(&6i128.to_be_bytes());
        state
    }

    fn commit(&self, id: u64, number: u64, state: &Bytes, release: bool) -> bool {
        let (app, key) = (&self.game.address, &table(&self.chain));
        self.hub.commit(app, key, id, number, state, release, None)
    }
}

#[test]
fn the_latest_numbers_follow_the_session_and_come_home() {
    let w = world();
    assert_eq!(w.game.last(), None);
    let id = w.open();
    let engine_app = BytesN::from_array(&w.chain, &[9; 32]);
    assert!(w.game.try_open(&w.hub.operator, &engine_app).is_err());
    assert!(w.commit(id, 1, &w.table(2, &[36, 0]), false));
    let last = w.game.last().unwrap();
    assert_eq!((last.spins, last.round), (2, 100));
    assert_eq!((last.staked, last.paid), (3, 4));
    assert_eq!(last.numbers, soroban_sdk::vec![&w.chain, 36, 0]);
    assert_eq!(last.digest.to_array(), [2; 32]);
    assert_eq!((last.bank, last.owed), (5, 6));
    w.game.close();
    assert!(w.commit(id, 2, &w.table(3, &[7, 36, 0]), true));
    assert_eq!(w.game.last().unwrap().spins, 3);
    assert_ne!(w.open(), id);
    assert_eq!(w.game.last().unwrap().numbers.len(), 3);
}

#[test]
fn a_silent_session_loses_the_table() {
    let w = world();
    let id = w.open();
    assert!(w.commit(id, 1, &w.table(6, &[1]), false));
    let ready = w.game.close();
    assert!(w.game.try_rollback().is_err());
    w.chain.ledger().set_sequence_number(ready);
    w.game.rollback();
    assert!(!w.commit(id, 2, &w.table(7, &[2, 1]), true));
    assert_eq!(w.game.last().unwrap().spins, 6);
}

#[test]
fn a_state_that_is_no_table_is_not_kept_when_it_is_taken_back() {
    let w = world();
    let id = w.open();
    assert!(w.commit(id, 1, &w.table(6, &[1]), true));
    // The last but one is as long as a table was that had no amounts.
    for broken in [
        Bytes::from_array(&w.chain, &[1, 2, 3]),
        w.table(9, &[5]).slice(..100),
        Bytes::new(&w.chain),
    ] {
        let id = w.open();
        assert!(w.commit(id, 1, &broken, false));
        let ready = w.game.close();
        w.chain.ledger().set_sequence_number(ready);
        w.game.rollback();
        assert_eq!(w.game.last().unwrap().spins, 6);
    }
    // One that a session lets go of empty.
    let id = w.open();
    assert!(w.commit(id, 1, &Bytes::new(&w.chain), true));
    assert_eq!(w.game.last().unwrap().spins, 6);
    w.open();
}

#[test]
fn a_number_that_is_not_on_the_wheel_does_not_come_home() {
    let w = world();
    let id = w.open();
    w.game.close();
    assert!(!w.commit(id, 1, &w.table(1, &[37]), true));
}

#[test]
fn only_the_owner_moves_the_table() {
    let w = world();
    w.open();
    w.chain.set_auths(&[]);
    let engine_app = BytesN::from_array(&w.chain, &[9; 32]);
    assert!(w.game.try_open(&w.hub.operator, &engine_app).is_err());
    assert!(w.game.try_close().is_err());
    assert!(w.game.try_rollback().is_err());
    let state = w.table(9, &[5]);
    assert!(w
        .game
        .try_flyby_undelegate(&table(&w.chain), &state)
        .is_err());
}
