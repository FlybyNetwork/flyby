extern crate std;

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

    /// After `number` rounds, all of which ended down.
    fn round(&self, number: u64) -> Bytes {
        let mut state = Bytes::new(&self.chain);
        for count in [number, 0, number] {
            state.extend_from_array(&count.to_be_bytes());
        }
        for amount in [8i128, 7] {
            state.extend_from_array(&amount.to_be_bytes());
        }
        for i in 0..KEPT as u64 {
            if i >= number {
                state.extend_from_array(&[0; ROUND]);
                continue;
            }
            for one in [number - i, 100, 90] {
                state.extend_from_array(&one.to_be_bytes());
            }
            state.extend_from_array(&3i128.to_be_bytes());
            state.extend_from_array(&4i128.to_be_bytes());
            state.push_back(1);
        }
        state
    }

    fn commit(&self, id: u64, number: u64, state: &Bytes, release: bool) -> bool {
        let (app, key) = (&self.game.address, &market(&self.chain));
        self.hub.commit(app, key, id, number, state, release, None)
    }
}

#[test]
fn the_rounds_follow_the_session_and_come_home() {
    let w = world();
    assert_eq!((w.game.market(), w.game.round(&6)), (None, None));
    let id = w.open();
    let engine_app = BytesN::from_array(&w.chain, &[9; 32]);
    assert!(w.game.try_open(&w.hub.operator, &engine_app).is_err());
    assert!(w.commit(id, 1, &w.round(6), false));
    let market = w.game.market().unwrap();
    assert_eq!((market.played, market.ups, market.downs), (6, 0, 6));
    assert_eq!((market.held, market.owed), (8, 7));
    let numbers: std::vec::Vec<_> = market.rounds.iter().map(|r| r.number).collect();
    assert_eq!(numbers, [6, 5, 4, 3, 2, 1]);
    let round = w.game.round(&4).unwrap();
    assert_eq!((round.number, round.start, round.end), (4, 100, 90));
    assert_eq!((round.up, round.down, round.outcome), (3, 4, Outcome::Down));
    assert_eq!((w.game.round(&0), w.game.round(&7)), (None, None));
    w.game.close();
    assert!(w.commit(id, 2, &w.round(12), true));
    let at_home = w.game.market().unwrap();
    assert_eq!((at_home.played, at_home.rounds.len()), (12, KEPT as u32));
    // One that has left the list.
    assert_eq!(w.game.round(&2), None);
    assert_ne!(w.open(), id);
    assert_eq!(w.game.market(), Some(at_home));
}

#[test]
fn what_is_no_market_never_takes_its_place() {
    let w = world();
    let id = w.open();
    let mut wrong = w.round(6);
    // An outcome that there is not, and money below zero.
    let last = HEAD as u32 + ROUND as u32 - 1;
    wrong.set(last, 3);
    let mut below = w.round(6);
    below.set(24, 0x80);
    for (n, state) in [wrong, below, w.round(6).slice(..57)].iter().enumerate() {
        assert!(w.commit(id, n as u64 + 1, state, false));
        assert!(w.game.try_market().is_err());
        assert!(w.game.try_round(&6).is_err());
    }
    let ready = w.game.close();
    w.chain.ledger().set_sequence_number(ready);
    w.game.rollback();
    assert_eq!(w.game.market(), None);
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
    assert_eq!(w.game.market().unwrap().played, 6);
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
