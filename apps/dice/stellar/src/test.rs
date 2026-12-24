extern crate std;

use super::*;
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
