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

    /// After `number` bets, all of them on a higher price: the first was won, the second came back and the others were lost.
    fn after(&self, number: u64) -> Bytes {
        let mut state = Bytes::new(&self.chain);
        for count in [number, 1, number - 2] {
            state.extend_from_array(&count.to_be_bytes());
        }
        for amount in [8i128, 6] {
            state.extend_from_array(&amount.to_be_bytes());
        }
        for i in 0..KEPT as u64 {
            if i >= number {
                state.extend_from_array(&[0; BET]);
                continue;
            }
            let id = number - i;
            let end = match id {
                1 => 101,
                2 => 100,
                _ => 99,
            };
            for one in [id, id + 10_000, 100, end] {
                state.extend_from_array(&one.to_be_bytes());
            }
            state.extend_from_array(&3i128.to_be_bytes());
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
fn the_bets_follow_the_session_and_come_home() {
    let w = world();
    assert_eq!(w.game.market(), None);
    let id = w.open();
    let engine_app = BytesN::from_array(&w.chain, &[9; 32]);
    assert!(w.game.try_open(&w.hub.operator, &engine_app).is_err());
    assert!(w.commit(id, 1, &w.after(6), false));
    let market = w.game.market().unwrap();
    assert_eq!((market.bets, market.won, market.lost), (6, 1, 4));
    assert_eq!((market.held, market.owed), (8, 6));
    let ids: std::vec::Vec<_> = market.latest.iter().map(|bet| bet.id).collect();
    assert_eq!(ids, [6, 5, 4, 3, 2, 1]);
    assert_eq!(
        market.latest.get(3).unwrap(),
        Bet {
            id: 3,
            ends: 10_003,
            up: true,
            stake: 3,
            start: 100,
            end: 99,
            paid: 0
        }
    );
    w.game.close();
    assert!(w.commit(id, 2, &w.after(12), true));
    let at_home = w.game.market().unwrap();
    assert_eq!((at_home.bets, at_home.latest.len()), (12, KEPT as u32));
    assert_ne!(w.open(), id);
    assert_eq!(w.game.market(), Some(at_home));
}

/// By the same rule as `pays` in the session's contract.
#[test]
fn a_bet_shows_what_it_paid() {
    let w = world();
    let id = w.open();
    let place = |at: u32| HEAD as u32 + at;
    let cases = [
        (101u64, 1u8, 6i128),
        (101, 0, 0),
        (99, 1, 0),
        (99, 0, 6),
        (100, 1, 3),
        (100, 0, 3),
        (0, 1, 3),
        (0, 0, 3),
    ];
    for (n, (end, up, paid)) in cases.into_iter().enumerate() {
        let mut state = w.after(3);
        for (i, byte) in end.to_be_bytes().into_iter().enumerate() {
            state.set(place(24 + i as u32), byte);
        }
        state.set(place(48), up);
        assert!(w.commit(id, n as u64 + 1, &state, false));
        let bet = w.game.market().unwrap().latest.get(0).unwrap();
        assert_eq!((bet.end, bet.up, bet.paid), (end, up == 1, paid));
    }
}

#[test]
fn what_is_no_market_never_takes_its_place() {
    let w = world();
    let id = w.open();
    // A side that there is not, money below zero, a stake too large to double, and what the contract with rounds kept.
    let mut side = w.after(6);
    side.set(HEAD as u32 + 48, 2);
    let mut below = w.after(6);
    below.set(24, 0x80);
    let mut large = w.after(12);
    large.set((HEAD + 9 * BET + 32) as u32, 0x7f);
    large.set((HEAD + 9 * BET + 31) as u32, 101);
    let rounds = Bytes::from_array(&w.chain, &[0; 626]);
    let short = w.after(6).slice(..57);
    for (n, state) in [side, below, large, rounds, short].iter().enumerate() {
        assert!(w.commit(id, n as u64 + 1, state, false));
        assert!(w.game.try_market().is_err());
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
    assert!(w.commit(id, 1, &w.after(6), false));
    let ready = w.game.close();
    assert!(w.game.try_rollback().is_err());
    w.chain.ledger().set_sequence_number(ready);
    w.game.rollback();
    assert!(!w.commit(id, 2, &w.after(7), true));
    assert_eq!(w.game.market().unwrap().bets, 6);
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
    let state = w.after(9);
    assert!(w
        .game
        .try_flyby_undelegate(&market(&w.chain), &state)
        .is_err());
}
