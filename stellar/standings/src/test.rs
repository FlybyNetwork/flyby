extern crate std;

use super::*;
use flyby_hub::testutils::TestHub;
use soroban_sdk::testutils::{Address as _, Ledger as _};

struct World {
    chain: Env,
    hub: TestHub,
    game: StandingsClient<'static>,
    operator: u32,
}

fn world() -> World {
    let chain = Env::default();
    chain.mock_all_auths();
    let hub = TestHub::new(&chain);
    let host = Address::generate(&chain);
    let game = chain.register(Standings, (hub.hub.address.clone(), host));
    World {
        operator: hub.operator,
        game: StandingsClient::new(&chain, &game),
        hub,
        chain,
    }
}

impl World {
    fn open(&self) -> u64 {
        let engine_app = BytesN::from_array(&self.chain, &[9; 32]);
        self.game.open(&self.operator, &engine_app)
    }

    fn commit(&self, delegation: u64, number: u64, state: &Bytes, release: bool) -> bool {
        let (app, key) = (&self.game.address, &room(&self.chain));
        self.hub
            .commit(app, key, delegation, number, state, release, None)
    }

    fn won(&self, score: u32) -> Bytes {
        let mut state = Bytes::from_array(&self.chain, &[5; 32]);
        state.extend_from_array(&score.to_be_bytes());
        state
    }

    fn score(&self) -> std::vec::Vec<u32> {
        self.game.standings().iter().map(|w| w.score).collect()
    }
}

#[test]
fn standings_follow_the_session_and_come_home() {
    let w = world();
    assert!(w.score().is_empty());
    let room = w.open();
    assert!(w
        .game
        .try_open(&w.operator, &BytesN::from_array(&w.chain, &[9; 32]))
        .is_err());
    assert!(w.commit(room, 1, &w.won(1), false));
    assert_eq!(w.score(), [1]);
    w.game.close();
    assert!(w.commit(room, 2, &w.won(2), true));
    assert_eq!(w.score(), [2]);
    assert_eq!(
        w.game.standings().first().unwrap().player.to_array(),
        [5; 32]
    );
    assert_ne!(w.open(), room);
    assert_eq!(w.score(), [2]);
}

#[test]
fn a_silent_session_loses_the_room_but_not_what_it_committed() {
    let w = world();
    let room = w.open();
    assert!(w.commit(room, 1, &w.won(4), false));
    let ready = w.game.close();
    assert!(w.game.try_rollback().is_err());
    w.chain.ledger().set_sequence_number(ready);
    w.game.rollback();
    assert_eq!(w.score(), [4]);
    assert!(!w.commit(room, 2, &w.won(9), true));
    assert_eq!(w.score(), [4]);
}

#[test]
fn only_the_host_moves_the_room() {
    let w = world();
    w.open();
    w.chain.set_auths(&[]);
    let id = BytesN::from_array(&w.chain, &[9; 32]);
    assert!(w.game.try_open(&w.operator, &id).is_err());
    assert!(w.game.try_close().is_err());
    assert!(w.game.try_rollback().is_err());
    assert!(w
        .game
        .try_flyby_undelegate(&room(&w.chain), &w.won(9))
        .is_err());
}
