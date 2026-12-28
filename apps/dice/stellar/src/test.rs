extern crate std;

use super::*;
use ed25519_dalek::{Signer, SigningKey};
use flyby_hub::testutils::TestHub;
use soroban_sdk::testutils::{Address as _, Ledger as _};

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
        let mut data = Bytes::from_array(&self.chain, &best.to_be_bytes());
        data.append(&key);
        let action = Some((id * 100 + number, data));
        let app = &self.dice.address;
        assert!(self
            .hub
            .commit(app, &key, id, number, &state, release, action));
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
    assert!(w.hub.commit(app, &key, id, 1, &nonsense, false, None));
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
fn a_place_that_was_missed_comes_with_the_score() {
    let w = world();
    let (user, other) = (w.user(), w.user());
    for user in [&user, &other] {
        let id = w.delegate(user);
        let state = encode(&w.chain, &Score { total: 50, best: 20 });
        let key = user.clone().to_xdr(&w.chain);
        // Without the action that offers it.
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
    assert!(w.dice.try_flyby_action(&w.dice.address, &data).is_err());
    w.chain.mock_all_auths();
    // Another app's action goes through the hub too.
    assert!(w.dice.try_flyby_action(&user, &data).is_err());
    assert!(w.table().is_empty());
}
