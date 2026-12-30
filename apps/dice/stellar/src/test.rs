extern crate std;

use super::*;
use ed25519_dalek::{Signer, SigningKey};
use flyby_hub::{testutils::TestHub, Lent};
use soroban_sdk::{
    testutils::{storage::Instance as _, Address as _, Ledger as _},
    Symbol,
};

struct World {
    chain: Env,
    hub: TestHub,
    dice: DiceClient<'static>,
}

fn world() -> World {
    let chain = Env::default();
    chain.mock_all_auths();
    let hub = TestHub::new(&chain);
    let owner = Address::generate(&chain);
    let dice = chain.register(Dice, (hub.hub.address.clone(), owner));
    let dice = DiceClient::new(&chain, &dice);
    dice.set_session(&hub.operator, &BytesN::from_array(&chain, &[9; 32]));
    World { chain, hub, dice }
}

impl World {
    fn user(&self) -> Address {
        Address::generate(&self.chain)
    }

    fn delegate(&self, user: &Address) -> u64 {
        self.dice
            .delegate(user, &BytesN::from_array(&self.chain, &[5; 32]))
    }

    /// What the session does with a banked pot, and the player's page after it.
    fn commit(
        &self,
        user: &Address,
        id: u64,
        number: u64,
        (total, best): (u64, u32),
        release: bool,
    ) {
        let key = user.clone().to_xdr(&self.chain);
        let state = encode(&self.chain, &Score { total, best });
        let app = &self.dice.address;
        assert!(self
            .hub
            .commit(app, &key, id, number, &state, release, None));
        self.dice.offer(user);
    }

    fn table(&self) -> std::vec::Vec<(Address, u32)> {
        self.dice.table().iter().map(|p| (p.user, p.best)).collect()
    }
}

#[test]
fn a_score_goes_out_and_comes_home() {
    let w = world();
    let user = w.user();
    let id = w.delegate(&user);
    let again = w
        .dice
        .try_delegate(&user, &BytesN::from_array(&w.chain, &[5; 32]));
    assert!(again.is_err());
    w.commit(&user, id, 1, (12, 12), false);
    let score = |total, best| Score { total, best };
    assert_eq!(w.dice.score(&user), score(12, 12));
    w.commit(&user, id, 2, (20, 12), true);
    assert_eq!(w.dice.score(&user), score(20, 12));
    assert_ne!(w.delegate(&user), id);
    assert_eq!(w.dice.score(&user), score(20, 12));
}

#[test]
fn a_silent_session_loses_only_what_was_not_banked() {
    let w = world();
    let user = w.user();
    let id = w.delegate(&user);
    w.commit(&user, id, 1, (7, 7), false);
    let ready = w.dice.request_undelegation(&user);
    assert!(w.dice.try_rollback(&user).is_err());
    w.chain.ledger().set_sequence_number(ready);
    w.dice.rollback(&user);
    assert_eq!(w.dice.score(&user), Score { total: 7, best: 7 });
}

#[test]
fn a_session_that_commits_nonsense_and_goes_silent_locks_nobody_out() {
    let w = world();
    let user = w.user();
    let id = w.delegate(&user);
    w.commit(&user, id, 1, (500, 40), true);
    let id = w.delegate(&user);
    let key = user.clone().to_xdr(&w.chain);
    let nonsense = Bytes::from_array(&w.chain, &[0]);
    let app = &w.dice.address;
    for release in [false, true] {
        assert!(!w.hub.commit(app, &key, id, 1, &nonsense, release, None));
    }
    let lent = Score { total: 500, best: 40 };
    assert_eq!(w.dice.score(&user), lent);
    let ready = w.dice.request_undelegation(&user);
    w.chain.ledger().set_sequence_number(ready);
    w.dice.rollback(&user);
    assert_eq!(w.dice.score(&user), lent);
    w.delegate(&user);
}

#[test]
fn the_table_keeps_the_ten_best_and_each_player_once() {
    let w = world();
    let users: std::vec::Vec<_> = (0..12).map(|_| w.user()).collect();
    for (n, user) in users.iter().enumerate() {
        let id = w.delegate(user);
        w.commit(user, id, 1, (10, 10 + n as u32), true);
    }
    let table = w.table();
    assert_eq!(table.len(), 10);
    assert_eq!(table[0], (users[11].clone(), 21));
    assert_eq!(table[9], (users[2].clone(), 12));
    // One on the table moves up, and leaves no old place behind.
    let id = w.delegate(&users[4]);
    w.commit(&users[4], id, 1, (99, 99), true);
    let table = w.table();
    assert_eq!(table[0], (users[4].clone(), 99));
    assert_eq!(
        table.iter().filter(|(user, _)| *user == users[4]).count(),
        1
    );
    assert_eq!(table.len(), 10);
}

/// A player's key in a browser, and its address on Stellar.
fn browser(w: &World, seed: u8) -> (SigningKey, Address) {
    let key = SigningKey::from_bytes(&[seed; 32]);
    let mut address = Bytes::from_array(&w.chain, &[0, 0, 0, 18, 0, 0, 0, 0, 0, 0, 0, 0]);
    address.extend_from_array(&key.verifying_key().to_bytes());
    let user = Address::from_xdr(&w.chain, &address).unwrap();
    (key, user)
}

fn signature(w: &World, key: &SigningKey, account: &Address) -> BytesN<64> {
    let mut text = w.dice.address.clone().to_xdr(&w.chain);
    text.append(&account.clone().to_xdr(&w.chain));
    let text: std::vec::Vec<u8> = text.iter().collect();
    BytesN::from_array(&w.chain, &key.sign(&text).to_bytes())
}

#[test]
fn a_place_goes_under_an_account_with_all_that_come_later() {
    let w = world();
    let (account, other) = (w.user(), w.user());
    let (key, user) = browser(&w, 1);
    let of = |place: Place| (place.user, place.account, place.best);
    let table = || w.dice.table().iter().map(of).collect::<std::vec::Vec<_>>();
    let id = w.delegate(&user);
    w.commit(&user, id, 1, (30, 30), false);
    let rival = w.delegate(&other);
    w.commit(&other, rival, 1, (30, 30), true);

    w.dice.keep(&user, &account, &signature(&w, &key, &account));
    let theirs = |best| (user.clone(), Some(account.clone()), best);
    assert!(table().contains(&theirs(30)));
    assert_eq!(table().len(), 2);
    w.commit(&user, id, 2, (70, 40), true);
    assert_eq!(table()[0], theirs(40));

    // In another browser the account has another key, and still one place: the better one.
    let (key, second) = browser(&w, 2);
    let id = w.delegate(&second);
    w.commit(&second, id, 1, (35, 35), false);
    assert_eq!(table().len(), 3);
    w.dice.keep(&second, &account, &signature(&w, &key, &account));
    assert_eq!(table(), [theirs(40), (other.clone(), None, 30)]);
    w.commit(&second, id, 2, (90, 55), true);
    let better = (second.clone(), Some(account.clone()), 55);
    assert_eq!(table(), [better, (other.clone(), None, 30)]);
}

#[test]
fn a_place_moves_only_if_both_its_player_and_the_account_agree() {
    let w = world();
    let (account, thief) = (w.user(), w.user());
    let (key, user) = browser(&w, 1);
    let id = w.delegate(&user);
    w.commit(&user, id, 1, (30, 30), true);
    let good = signature(&w, &key, &account);
    // It names the account, so nobody else can use it.
    assert!(w.dice.try_keep(&user, &thief, &good).is_err());
    let (not_theirs, _) = browser(&w, 2);
    let forged = signature(&w, &not_theirs, &account);
    assert!(w.dice.try_keep(&user, &account, &forged).is_err());
    // A contract has no key that could sign.
    assert!(w.dice.try_keep(&w.user(), &account, &good).is_err());
    w.chain.set_auths(&[]);
    assert!(w.dice.try_keep(&user, &account, &good).is_err());
    assert_eq!(w.dice.table().get(0).unwrap().account, None);
}

#[test]
fn whoever_was_pushed_out_moves_up_when_two_places_become_one() {
    let w = world();
    let account = w.user();
    let play = |user: &Address, best: u32| {
        let id = w.delegate(user);
        w.commit(user, id, 1, (best as u64, best), true);
    };
    let (first_key, first) = browser(&w, 1);
    let (second_key, second) = browser(&w, 2);
    play(&first, 90);
    play(&second, 91);
    w.dice
        .keep(&first, &account, &signature(&w, &first_key, &account));
    for best in 50..58 {
        play(&w.user(), best);
    }
    let pushed_out = (w.user(), 45);
    play(&pushed_out.0, pushed_out.1);
    assert!(!w.table().contains(&pushed_out));
    w.dice
        .keep(&second, &account, &signature(&w, &second_key, &account));
    play(&w.user(), 5);
    let table = w.table();
    assert_eq!(table.len(), 10);
    assert_eq!(table[0], (second, 91));
    assert_eq!(table[9], pushed_out);
}

#[test]
fn no_more_rows_are_kept_than_there_should_be() {
    let w = world();
    for best in 1..=ROWS + 2 {
        let user = w.user();
        let id = w.delegate(&user);
        w.commit(&user, id, 1, (1, best), true);
    }
    let kept = w.chain.as_contract(&w.dice.address, || rows(&w.chain));
    assert_eq!(kept.len(), ROWS);
    assert_eq!(kept.last().unwrap().best, 3);
    assert_eq!(w.table().len(), 10);
}

#[test]
fn an_account_has_its_best_round_whatever_its_place() {
    let w = world();
    let (account, nobody) = (w.user(), w.user());
    let play = |user: &Address, best: u32| {
        let id = w.delegate(user);
        w.commit(user, id, 1, (best as u64, best), true);
    };
    let of = |who: &Address| {
        let place = w.dice.best_of(who);
        assert_eq!(place.user, *who);
        (place.account, place.best)
    };
    assert_eq!(of(&nobody), (None, 0));
    for _ in 0..ROWS {
        play(&w.user(), 70);
    }
    let [(first_key, first), (second_key, second)] = [browser(&w, 1), browser(&w, 2)];
    play(&first, 60);
    assert_eq!((of(&first), of(&account)), ((None, 60), (None, 0)));
    w.dice
        .keep(&first, &account, &signature(&w, &first_key, &account));
    assert_eq!(of(&account), (None, 60));

    // It plays on with another key, which did worse.
    play(&second, 40);
    assert_eq!(of(&second), (None, 40));
    w.dice
        .keep(&second, &account, &signature(&w, &second_key, &account));
    let theirs = |best| (Some(account.clone()), best);
    assert_eq!((of(&second), of(&account).1), (theirs(60), 60));
    play(&second, 45);
    assert_eq!((of(&second), of(&account).1), (theirs(60), 60));
    assert!(!w.table().iter().any(|(_, best)| *best < 70));

    // As soon as it is on Stellar, before the session gives the score back.
    let id = w.delegate(&second);
    w.commit(&second, id, 1, (90, 90), false);
    assert_eq!((of(&first), of(&account).1), (theirs(90), 90));
    assert_eq!(w.table()[0], (second, 90));
}

#[test]
fn whoever_was_pushed_out_by_one_with_many_keys_can_come_back() {
    let w = world();
    let play = |user: &Address, best: u32| {
        let id = w.delegate(user);
        w.commit(user, id, 1, (best as u64, best), true);
    };
    let honest: std::vec::Vec<_> = (40..52).map(|best| (w.user(), best)).collect();
    for (user, best) in &honest {
        play(user, *best);
    }
    // One of them has an account, and no longer plays with the key that did it.
    let (key, first) = browser(&w, 100);
    let theirs = w.user();
    play(&first, 55);
    w.dice.keep(&first, &theirs, &signature(&w, &key, &theirs));
    let (key, second) = browser(&w, 101);
    play(&second, 1);
    w.dice.keep(&second, &theirs, &signature(&w, &key, &theirs));

    let account = w.user();
    let keys: std::vec::Vec<_> = (1..=ROWS as u8).map(|seed| browser(&w, seed)).collect();
    for (_, user) in &keys {
        play(user, 60);
    }
    for (key, user) in &keys {
        w.dice.keep(user, &account, &signature(&w, key, &account));
    }
    assert_eq!(w.table().len(), 1);

    w.chain.set_auths(&[]);
    for (user, _) in &honest {
        w.dice.offer(user);
    }
    w.dice.offer(&theirs);
    let mut best = std::vec![w.table()[0].clone(), (first, 55)];
    best.extend(honest.iter().rev().take(8).cloned());
    assert_eq!(w.table(), best);
    assert_eq!(best[0].1, 60);
    assert_eq!(w.dice.table().get(1).unwrap().account, Some(theirs));
    // Nobody gets more than they have, nor a second row, nor one for nothing.
    w.dice.offer(&honest[11].0);
    w.dice.offer(&second);
    w.dice.offer(&w.user());
    assert_eq!(w.table(), best);
}

#[test]
fn an_account_gets_a_row_for_a_round_that_nobody_offered() {
    let w = world();
    let account = w.user();
    let (key, user) = browser(&w, 1);
    let id = w.delegate(&user);
    let state = encode(&w.chain, &Score { total: 50, best: 20 });
    let on = user.clone().to_xdr(&w.chain);
    assert!(w.hub.commit(&w.dice.address, &on, id, 1, &state, false, None));
    assert!(w.table().is_empty());
    w.dice.keep(&user, &account, &signature(&w, &key, &account));
    assert_eq!(w.table(), [(user, 20)]);
    assert_eq!(w.dice.best_of(&account).best, 20);
}

/// Stellar lets a call touch only what it touched when it was simulated.
#[test]
fn a_round_can_be_kept_whatever_arrives_after_the_simulation() {
    // Nothing, a better round, and the score itself.
    for arrives in 0..3 {
        let w = world();
        // A contract that calls needs no nonce, which would differ between the two calls.
        let account = w.chain.register(Dice, (w.user(), w.user()));
        let [(old_key, old), (key, user)] = [browser(&w, 1), browser(&w, 2)];
        for (user, best) in [(&old, 50), (&user, 40)] {
            let id = w.delegate(user);
            w.commit(user, id, 1, (best as u64, best), false);
        }
        w.dice
            .keep(&old, &account, &signature(&w, &old_key, &account));
        let signed = signature(&w, &key, &account);
        let slot = (
            Symbol::new(&w.chain, "Record"),
            w.dice.address.clone(),
            user.clone().to_xdr(&w.chain),
        );
        // One call for all of it, as each starts with no footprint.
        w.chain.as_contract(&account, || {
            w.dice.keep(&user, &account, &signed);
            w.chain.as_contract(&w.hub.hub.address, || {
                let records = w.chain.storage().persistent();
                let mut lent: Lent = records.get(&slot).unwrap();
                if arrives == 1 {
                    let (total, best) = (60, 60);
                    lent.record.state = encode(&w.chain, &Score { total, best });
                    records.set(&slot, &lent);
                } else if arrives == 2 {
                    records.remove(&slot);
                }
            });
            w.chain.host().switch_to_enforcing_storage().unwrap();
            w.dice.keep(&user, &account, &signed);
        });
    }
}

#[test]
fn a_place_under_an_account_cannot_be_moved_or_taken_back() {
    let w = world();
    let (first, second) = (w.user(), w.user());
    let (key, user) = browser(&w, 1);
    let id = w.delegate(&user);
    w.commit(&user, id, 1, (30, 30), true);
    let good = signature(&w, &key, &first);
    w.dice.keep(&user, &first, &good);
    let other = signature(&w, &key, &second);
    let moved = w.dice.try_keep(&user, &second, &other);
    assert_eq!(moved, Err(Ok(Error::Kept)));
    // The same once more, as after an answer that got lost.
    w.dice.keep(&user, &first, &good);
    let table = w.dice.table();
    assert_eq!(table.len(), 1);
    assert_eq!(table.get(0).unwrap().account, Some(first));
}

#[test]
fn a_place_under_an_account_stays_ahead_of_others_with_as_much() {
    let w = world();
    let players: std::vec::Vec<_> = (1..=10).map(|seed| browser(&w, seed)).collect();
    for (_, user) in &players {
        let id = w.delegate(user);
        w.commit(user, id, 1, (20, 20), true);
    }
    let before = w.table();
    // The table is full, so whoever falls back from the middle or the end would be out with the next.
    for (key, user) in [&players[0], &players[4], &players[9]] {
        let account = w.user();
        w.dice.keep(user, &account, &signature(&w, key, &account));
        assert_eq!(w.table(), before);
    }
}

/// What the page signs, as src/game.test.ts has it too.
#[test]
fn the_page_and_the_contract_mean_the_same_bytes() {
    let w = world();
    let mut lines = include_str!("keep.txt").lines();
    let mut next = || lines.next().unwrap();
    let hex = |text: &str| -> std::vec::Vec<u8> {
        let byte = |i| u8::from_str_radix(&text[i..i + 2], 16).unwrap();
        (0..text.len()).step_by(2).map(byte).collect()
    };
    let user = Address::from_str(&w.chain, next());
    let home = Address::from_str(&w.chain, next());
    let account = Address::from_str(&w.chain, next());
    let signature: [u8; 64] = hex(next()).try_into().unwrap();
    let owner = w.user();
    w.chain
        .register_at(&home, Dice, (w.hub.hub.address.clone(), owner));
    let dice = DiceClient::new(&w.chain, &home);
    dice.keep(&user, &account, &BytesN::from_array(&w.chain, &signature));
}

#[test]
fn a_place_that_was_missed_comes_with_the_score() {
    let w = world();
    let (user, other) = (w.user(), w.user());
    for user in [&user, &other] {
        let id = w.delegate(user);
        let state = encode(&w.chain, &Score { total: 50, best: 20 });
        let key = user.clone().to_xdr(&w.chain);
        assert!(w.hub.commit(&w.dice.address, &key, id, 1, &state, true, None));
    }
    let both = [(user.clone(), 20), (other, 20)];
    assert_eq!(w.table(), both);
    // Another game without a better round changes no places, nor does one with nothing.
    let id = w.delegate(&user);
    w.commit(&user, id, 1, (60, 20), true);
    let nobody = w.user();
    let id = w.delegate(&nobody);
    w.commit(&nobody, id, 1, (0, 0), true);
    assert_eq!(w.table(), both);
}

#[test]
fn the_table_takes_only_what_a_players_own_record_says() {
    let w = world();
    let (user, nobody) = (w.user(), w.user());
    let id = w.delegate(&user);
    let key = user.clone().to_xdr(&w.chain);
    let state = encode(&w.chain, &Score { total: 50, best: 20 });
    // The operator signs whatever it likes beside the record.
    for (number, who, best) in [(1, &user, 99u32), (2, &nobody, 98)] {
        let mut data = Bytes::from_array(&w.chain, &best.to_be_bytes());
        data.append(&who.clone().to_xdr(&w.chain));
        let action = Some((number, data));
        w.hub.commit(&w.dice.address, &key, id, number, &state, false, action);
        w.dice.offer(who);
    }
    assert_eq!(w.table(), [(user, 20)]);
}

#[test]
fn only_the_hub_and_the_owner_get_in() {
    let w = world();
    let user = w.user();
    w.chain.set_auths(&[]);
    let id = BytesN::from_array(&w.chain, &[9; 32]);
    let key = user.clone().to_xdr(&w.chain);
    let mut data = Bytes::from_array(&w.chain, &9u32.to_be_bytes());
    data.append(&key);
    assert!(w.dice.try_set_session(&w.hub.operator, &id).is_err());
    assert!(w.dice.try_delegate(&user, &id).is_err());
    assert!(w.dice.try_flyby_undelegate(&key, &data).is_err());
    assert!(w.table().is_empty());
}

#[test]
fn a_score_that_falls_is_refused() {
    let w = world();
    let user = w.user();
    let id = w.delegate(&user);
    w.commit(&user, id, 1, (50, 20), false);
    let key = user.clone().to_xdr(&w.chain);
    for (total, best) in [(49, 20), (50, 19), (60, 19), (49, 21), (0, 0)] {
        let state = encode(&w.chain, &Score { total, best });
        for release in [false, true] {
            let app = &w.dice.address;
            assert!(!w.hub.commit(app, &key, id, 2, &state, release, None));
        }
    }
    let kept = Score {
        total: 50,
        best: 20,
    };
    assert_eq!(w.dice.score(&user), kept);
    w.commit(&user, id, 2, (51, 20), true);
}

#[test]
fn an_honest_score_passes_whatever_happened_before() {
    let w = world();
    let user = w.user();
    // A game that ends with nothing banked, and commits of which some never came.
    let id = w.delegate(&user);
    w.commit(&user, id, 1, (0, 0), true);
    let id = w.delegate(&user);
    w.commit(&user, id, 1, (6, 6), false);
    w.commit(&user, id, 2, (300, 41), false);
    // Taken back, the next session goes on from what Stellar has.
    let ready = w.dice.request_undelegation(&user);
    w.chain.ledger().set_sequence_number(ready);
    w.dice.rollback(&user);
    w.dice.set_session(
        &w.hub.operator,
        &BytesN::from_array(&w.chain, &[8; 32]),
    );
    let id = w.delegate(&user);
    w.commit(&user, id, 1, (302, 41), false);
    w.commit(&user, id, 2, (302, 41), true);
    // The most that fits stays.
    let id = w.delegate(&user);
    w.commit(&user, id, 1, (u64::MAX, u32::MAX), false);
    w.commit(&user, id, 2, (u64::MAX, u32::MAX), true);
}

/// An operator pays 1 XLM for a commit at most, and to keep a contract for longer costs more than that.
#[test]
fn what_the_hub_calls_keeps_the_contract_no_longer() {
    keeps_no_longer(world());
}

/// With the contract that is shipped, as most of what it costs to keep one is for its code.
#[test]
fn a_commit_costs_less_than_an_operator_pays_however_old_the_contract_is() {
    const SHIPPED: &[u8] = include_bytes!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../../contracts/stellar/flyby_dice.wasm"
    ));
    let mut w = world();
    let made = (w.hub.hub.address.clone(), Address::generate(&w.chain));
    w.dice = DiceClient::new(&w.chain, &w.chain.register(SHIPPED, made));
    w.dice.set_session(
        &w.hub.operator,
        &BytesN::from_array(&w.chain, &[9; 32]),
    );
    keeps_no_longer(w);
}

fn keeps_no_longer(w: World) {
    let user = w.user();
    let id = w.delegate(&user);
    let key = user.clone().to_xdr(&w.chain);
    let commit = |number, total, release| {
        let state = encode(&w.chain, &Score { total, best: 9 });
        let app = &w.dice.address;
        w.hub.commit(app, &key, id, number, &state, release, None)
    };
    let lives = || {
        let read = || w.chain.storage().instance().get_ttl();
        w.chain.as_contract(&w.dice.address, read)
    };
    w.chain.ledger().with_mut(|l| {
        l.min_persistent_entry_ttl = 518_400;
        l.sequence_number += 400_000;
    });
    let left = lives();
    assert!(left < 518_400 / 2);
    // The operator keeps the hub itself, long before then.
    w.chain.as_contract(&w.hub.hub.address, || {
        w.chain.storage().instance().extend_ttl(518_400, 518_400)
    });
    let is_cheap = || w.chain.cost_estimate().fee().total < 10_000_000;
    assert!(commit(1, 12, false));
    assert!(is_cheap());
    assert!(commit(2, 20, true));
    assert!(is_cheap());
    assert_eq!(lives(), left);
}
