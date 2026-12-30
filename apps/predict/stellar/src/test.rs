extern crate std;

use super::*;
use flyby_hub::testutils::TestHub;
use soroban_sdk::testutils::{storage::Instance as _, Address as _, Ledger as _};
use soroban_sdk::Symbol;

/// Says what it was told, and without a price fails as the guard does.
#[contract]
struct Told;

#[contractimpl]
impl Told {
    pub fn tell(env: Env, price: Option<i128>) {
        env.storage().instance().set(&0, &price);
    }

    pub fn median(env: Env, asset: Symbol) -> Result<i128, Error> {
        assert_eq!(asset, symbol_short!("BTC"));
        let price: Option<i128> = env.storage().instance().get(&0).unwrap();
        price.ok_or(Error::BadState)
    }
}

/// Asks the hub, as our own oracle does.
#[contract]
struct Nested;

#[contractimpl]
impl Nested {
    pub fn __constructor(env: Env, hub: Address) {
        env.storage().instance().set(&0, &hub);
    }

    pub fn median(env: Env, _asset: Symbol) -> i128 {
        let hub: Address = env.storage().instance().get(&0).unwrap();
        let key = Bytes::new(&env);
        HubClient::new(&env, &hub).record(&env.current_contract_address(), &key);
        PRICE
    }
}

/// The bets of `after` are at 100, which is this with the guard's decimals.
const PRICE: i128 = 100_000_000;
/// Where a bet has these.
const ENDS: usize = 8;
const START: usize = 16;
const END: usize = 24;

struct World {
    chain: Env,
    hub: TestHub,
    game: PredictClient<'static>,
    guard: ToldClient<'static>,
}

fn world_with(is_guarded: bool) -> World {
    let chain = Env::default();
    chain.mock_all_auths();
    let hub = TestHub::new(&chain);
    let owner = Address::generate(&chain);
    let guard = ToldClient::new(&chain, &chain.register(Told, ()));
    guard.tell(&Some(PRICE));
    let asked = is_guarded.then(|| guard.address.clone());
    let game = chain.register(Predict, (hub.hub.address.clone(), owner, asked));
    World {
        game: PredictClient::new(&chain, &game),
        hub,
        guard,
        chain,
    }
}

fn world() -> World {
    world_with(true)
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

    /// As the session sends them: the record, and the same to be checked. One that is released is checked as it comes home.
    fn commit(&self, id: u64, number: u64, state: &Bytes, release: bool) -> bool {
        let (app, key) = (&self.game.address, &market(&self.chain));
        let action = (!release).then(|| (number, state.clone()));
        self.hub
            .commit(app, key, id, number, state, release, action)
    }

    /// The check alone, and why it refuses this.
    fn put(&self, state: &Bytes) -> Option<Error> {
        let put = self.game.try_flyby_action(&self.game.address, state);
        put.err().map(Result::unwrap)
    }

    fn bets(&self) -> (u64, u64) {
        let market = self.game.market().unwrap();
        (market.bets, market.checked.bets)
    }
}

/// With another number `at` bytes into the `i`th bet.
fn with(state: &Bytes, i: usize, at: usize, number: u64) -> Bytes {
    let mut state = state.clone();
    for (n, byte) in number.to_be_bytes().into_iter().enumerate() {
        state.set((HEAD + i * BET + at + n) as u32, byte);
    }
    state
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
    assert_eq!(at_home.checked.bets, 12);
    assert_ne!(w.open(), id);
    assert_eq!(w.game.market(), Some(at_home));
}

/// By the same rule as `pays` in the session's contract.
#[test]
fn a_bet_shows_what_it_paid() {
    let cases = [
        (101u64, 1u8, 5i128),
        (101, 0, 0),
        (99, 1, 0),
        (99, 0, 5),
        (100, 1, 3),
        (100, 0, 3),
        (0, 1, 3),
        (0, 0, 3),
    ];
    for (end, up, paid) in cases {
        let w = world();
        let mut state = with(&w.after(3), 0, END, end);
        state.set(HEAD as u32 + 48, up);
        assert_eq!(w.put(&state), None);
        let bet = w.game.market().unwrap().latest.get(0).unwrap();
        assert_eq!((bet.end, bet.up, bet.paid), (end, up == 1, paid));
    }
}

#[test]
fn what_is_no_market_never_takes_its_place() {
    let w = world();
    let id = w.open();
    let changed = |mut state: Bytes, at: usize, byte: u8| {
        state.set(at as u32, byte);
        state
    };
    let all = [
        // A side that there is not, money below zero, and a stake too large to multiply.
        changed(w.after(6), HEAD + 48, 2),
        changed(w.after(6), 24, 0x80),
        with(&w.after(12), 9, 32, i64::MAX as u64),
        // One that is there twice, and more won and lost than ended.
        with(&w.after(6), 1, 0, 6),
        changed(w.after(6), 15, 3),
        // What the contract with rounds kept, and one cut short.
        Bytes::from_array(&w.chain, &[0; 626]),
        w.after(6).slice(..57),
    ];
    for (n, state) in all.iter().enumerate() {
        let state = match n {
            // It overflows only for a bet that was won.
            2 => with(state, 9, END, 101),
            _ => state.clone(),
        };
        assert_eq!(w.put(&state), Some(Error::BadState), "{n}");
        assert!(!w.commit(id, 1, &state, n % 2 == 1), "{n}");
        assert_eq!(w.game.market(), None);
    }
    let ready = w.game.close();
    w.chain.ledger().set_sequence_number(ready);
    w.game.rollback();
    assert_eq!(w.game.market(), None);
}

/// No bet that is compared stands on Stellar with a price far from the guard's.
#[test]
fn a_price_far_from_the_guards_is_refused_and_the_last_market_stays() {
    let w = world();
    let id = w.open();
    assert!(w.commit(id, 1, &w.after(3), false));
    let before = w.game.market();
    assert_eq!(w.bets(), (3, 3));
    let cases = [(START, 94), (START, 106), (START, 0), (END, 94), (END, 106)];
    for (at, price) in cases {
        let far = with(&w.after(5), 1, at, price);
        assert_eq!(w.put(&far), Some(Error::TooFar), "{at} {price}");
        assert_eq!(w.game.market(), before);
    }
    // The commit itself goes through.
    assert!(w.commit(id, 2, &with(&w.after(5), 1, START, 94), false));
    assert_eq!(w.game.market(), before);
    // At the edge it's near enough, and a bet that ended without a price has only its start.
    let edge = with(&with(&w.after(5), 1, START, 95), 1, END, 105);
    let edge = with(&edge, 0, END, 0);
    assert_eq!(w.put(&edge), None);
    assert_eq!(w.bets(), (5, 5));
}

/// After `number` bets, of which the fourth began at a price that is far off.
fn far(w: &World, number: u64) -> Bytes {
    with(&w.after(number), number as usize - 4, START, 9_999)
}

/// The record with the price that was refused is asked about again with the next one, until the bet is out of it or too old.
#[test]
fn what_was_refused_for_its_price_holds_up_no_later_record() {
    let w = world();
    let id = w.open();
    assert!(w.commit(id, 1, &w.after(3), false));
    assert!(w.commit(id, 2, &far(&w, 4), false));
    assert!(w.commit(id, 3, &far(&w, 5), false));
    assert_eq!(w.bets(), (3, 3));
    // Ten later ones are all that is left in it.
    assert!(w.commit(id, 4, &w.after(14), false));
    assert_eq!(w.bets(), (14, 13));
}

#[test]
fn what_was_refused_for_its_price_is_taken_over_later_and_not_called_checked() {
    let w = world();
    let id = w.open();
    assert!(w.commit(id, 1, &w.after(3), false));
    assert!(w.commit(id, 2, &far(&w, 4), false));
    w.chain.ledger().set_timestamp(11 + RECENT);
    let later = with(&far(&w, 5), 0, ENDS, 11_000);
    assert!(w.commit(id, 3, &later, false));
    assert_eq!(w.bets(), (5, 4));
}

/// Bets go on being told while the guard has no price, and none of them is called checked.
#[test]
fn without_a_price_of_the_guards_nothing_is_held_up_or_called_checked() {
    let w = world();
    w.guard.tell(&None);
    assert_eq!(w.put(&with(&w.after(3), 0, START, 9_999)), None);
    assert_eq!(w.bets(), (3, 0));
    w.guard.tell(&Some(PRICE));
    w.chain.ledger().set_timestamp(5);
    // Two are new. The third was told before, and is not compared later.
    assert_eq!(w.put(&with(&w.after(5), 2, START, 9_999)), None);
    let checked = w.game.market().unwrap().checked;
    assert_eq!((checked.bets, checked.price, checked.at), (2, PRICE, 5));

    let alone = world_with(false);
    assert_eq!(alone.put(&alone.after(3)), None);
    assert_eq!(alone.bets(), (3, 0));
}

/// A guard that fails in any way only leaves bets unchecked. One way is to call the hub, which is running the check.
#[test]
fn a_guard_that_fails_holds_nothing_up() {
    let mut w = world();
    let hub = w.hub.hub.address.clone();
    let owner = Address::generate(&w.chain);
    let nested = w.chain.register(Nested, (hub.clone(),));
    for guard in [nested, Address::generate(&w.chain)] {
        let made = (hub.clone(), owner.clone(), Some(guard));
        w.game = PredictClient::new(&w.chain, &w.chain.register(Predict, made));
        let id = w.open();
        assert!(w.commit(id, 1, &w.after(3), false));
        assert_eq!(w.bets(), (3, 0));
        w.game.close();
        assert!(w.commit(id, 2, &w.after(5), true));
        assert_eq!(w.bets(), (5, 0));
    }
}

/// The guard says what the price is now, so a bet from long before is neither refused nor called checked.
#[test]
fn a_bet_that_ended_long_before_is_not_compared() {
    let w = world();
    w.chain.ledger().set_timestamp(10 + RECENT);
    assert_eq!(w.put(&w.after(3)), None);
    assert_eq!(w.bets(), (3, 3));
    w.chain.ledger().set_timestamp(11 + RECENT);
    assert_eq!(w.put(&with(&w.after(5), 0, START, 9_999)), None);
    assert_eq!(w.bets(), (5, 3));
}

#[test]
fn what_stellar_has_is_never_taken_back() {
    let w = world();
    let id = w.open();
    assert!(w.commit(id, 1, &w.after(6), false));
    // The same again does no harm, and no bet is counted twice.
    assert_eq!(w.put(&w.after(6)), None);
    assert_eq!(w.bets(), (6, 6));
    let before = w.game.market();
    let mut fewer_won = w.after(7);
    fewer_won.set(15, 0);
    let mut uncounted = w.after(8);
    uncounted.set(7, 7);
    let ahead = with(&w.after(7), 0, ENDS, 121_000);
    let all = [
        (w.after(5), Error::GoesBack),
        (fewer_won, Error::GoesBack),
        (uncounted, Error::GoesBack),
        (with(&w.after(7), 1, START, 101), Error::GoesBack),
        (with(&w.after(7), 6, END, 99), Error::GoesBack),
        (ahead, Error::TooNew),
        (Bytes::from_array(&w.chain, &[0; 546]), Error::BadState),
    ];
    let key = market(&w.chain);
    for (state, why) in all {
        assert_eq!(w.put(&state), Some(why));
        let refused = w.game.try_flyby_check(&key, &w.after(6), &state);
        assert_eq!(refused, Err(Ok(why)));
        assert!(!w.commit(id, 2, &state, false));
        assert!(!w.commit(id, 2, &state, true));
        assert_eq!(w.game.market(), before);
    }
    // Commits can be skipped, so all of the ten may be new.
    assert!(w.commit(id, 2, &w.after(20), false));
    assert_eq!(w.bets().0, 20);
}

#[test]
fn a_market_that_owes_more_than_it_holds_is_refused() {
    let w = world();
    let mut state = w.after(6);
    state.set(39, 5);
    assert_eq!(w.put(&state), Some(Error::OwesTooMuch));
    state.set(39, 6);
    assert_eq!(w.put(&state), None);
}

#[test]
fn the_market_comes_home_before_the_first_bet_and_with_a_price_that_is_far_off() {
    let w = world();
    let id = w.open();
    let mut none = Bytes::from_array(&w.chain, &[0; HEAD + KEPT * BET]);
    none.set(39, 8);
    assert!(w.commit(id, 1, &none, true));
    assert_eq!(w.game.market(), None);
    let id = w.open();
    assert!(w.commit(id, 1, &w.after(6), false));
    w.game.close();
    assert!(w.commit(id, 2, &with(&w.after(8), 0, START, 9_999), true));
    assert_eq!(w.bets(), (6, 6));
    w.open();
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
    assert_eq!(w.bets(), (6, 6));
}

#[test]
fn only_the_owner_moves_the_market_and_only_the_hub_writes_it() {
    let w = world();
    w.open();
    let state = w.after(9);
    let of_another = w.game.try_flyby_action(&w.guard.address, &state);
    assert_eq!(of_another, Err(Ok(Error::NotAllowed)));
    w.chain.set_auths(&[]);
    let engine_app = BytesN::from_array(&w.chain, &[9; 32]);
    assert!(w.game.try_open(&w.hub.operator, &engine_app).is_err());
    assert!(w.game.try_close().is_err());
    assert!(w.game.try_rollback().is_err());
    let key = market(&w.chain);
    assert!(w.game.try_flyby_undelegate(&key, &state).is_err());
    let action = w.game.try_flyby_action(&w.game.address, &state);
    assert!(action.is_err());
    assert_eq!(w.game.market(), None);
}

/// An operator pays 1 XLM for a commit at most, and to keep a contract for longer costs more than that.
#[test]
fn what_the_hub_calls_keeps_the_contract_no_longer() {
    let w = world();
    let id = w.open();
    let lives = || {
        let read = || w.chain.storage().instance().get_ttl();
        w.chain.as_contract(&w.game.address, read)
    };
    w.chain.ledger().with_mut(|l| {
        l.min_persistent_entry_ttl = 518_400;
        l.sequence_number += 400_000;
    });
    let left = lives();
    assert!(left < 518_400 / 2);
    assert!(w.commit(id, 1, &w.after(6), false));
    assert_eq!(
        w.chain
            .as_contract(&w.game.address, || last(&w.chain))
            .map(|m| number(&m, 0)),
        Some(6)
    );
    assert!(w.commit(id, 2, &w.after(12), true));
    assert_eq!(lives(), left);
}
