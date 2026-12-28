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
fn a_last_commit_that_cannot_be_read_does_not_keep_the_next_session_out() {
    let w = world();
    let room = w.open();
    assert!(w.commit(room, 1, &w.won(4), true));
    for length in [1, 35, 37] {
        let room = w.open();
        let bad = Bytes::from_slice(&w.chain, &[7; 37][..length]);
        assert!(w.commit(room, 1, &bad, false));
        let ready = w.game.close();
        w.chain.ledger().set_sequence_number(ready);
        w.game.rollback();
        assert_eq!(w.score(), [4]);
        // Both games refuse a room whose state they cannot read, so the next one has to get a good one.
        let next = w.open();
        assert_ne!(next, room);
        let app = &w.game.address;
        let lent = w.hub.hub.record(app, &super::room(&w.chain)).unwrap();
        assert_eq!(lent.state, w.won(4));
        assert!(w.commit(next, 1, &w.won(4), true));
    }
}

#[test]
fn an_empty_state_does_not_wipe_the_standings() {
    let w = world();
    let room = w.open();
    assert!(w.commit(room, 1, &w.won(4), true));
    let room = w.open();
    assert!(w.commit(room, 1, &Bytes::new(&w.chain), false));
    let ready = w.game.close();
    w.chain.ledger().set_sequence_number(ready);
    w.game.rollback();
    assert_eq!(w.score(), [4]);
    // Nor with a release, which still brings the room home.
    let room = w.open();
    assert!(w.commit(room, 1, &Bytes::new(&w.chain), true));
    assert_eq!(w.score(), [4]);
    w.open();
}

#[test]
fn a_release_that_cannot_be_read_is_refused() {
    let w = world();
    let room = w.open();
    let bad = Bytes::from_array(&w.chain, &[7; 35]);
    assert!(!w.commit(room, 1, &bad, true));
    assert!(w.commit(room, 1, &w.won(3), true));
    assert_eq!(w.score(), [3]);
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
