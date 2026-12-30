//! What keeps a stolen key, a greedy app or a long absence from costing the players.

use super::*;

const DAY_AND_MORE: u32 = DAY + 1;

impl World {
    fn owner(&self, operator: u32) -> Address {
        self.hub.operator(&operator).owner
    }

    /// The one whose signature the last call took.
    fn asked(&self) -> Address {
        self.env.auths()[0].0.clone()
    }

    /// An operator with 1000 deposited by player 7, who has cashed out nothing.
    fn full(&self) -> u32 {
        let op = self.operator(1, 1);
        self.deposit(op, 7, 1000).unwrap();
        op
    }

    /// Asks for all of `total` as often as the hub pays anything, and returns what came.
    fn take_all(&self, m: &CashOut) -> i128 {
        let mut all = 0;
        while let Ok(paid) = self.pay_signed(m) {
            all += paid;
        }
        all
    }
}

// Pause

#[test]
fn a_pause_stops_deposits_and_payouts_at_once_and_ends_by_itself() {
    let w = world();
    let op = w.operator(1, 1);
    w.deposit(op, 7, 500).unwrap();
    let to = Address::generate(&w.env);
    let out = w.cash_out(op, 7, &to, 200);
    let until = w.hub.pause(&op, &100);
    assert_eq!(w.asked(), w.owner(op));
    assert_eq!(until, w.env.ledger().sequence() + 100);
    assert_eq!(w.pay_signed(&out), Err(Some(Error::Paused)));
    assert_eq!(w.deposit(op, 7, 5), Err(Some(Error::Paused)));
    w.wait(99);
    assert_eq!(w.pay_signed(&out), Err(Some(Error::Paused)));
    w.wait(1);
    // Signed before the pause, and still good for the same money, once.
    assert_eq!(w.pay_signed(&out), Ok(200));
    assert_eq!(w.pay_signed(&out), Err(Some(Error::NothingDue)));
    assert!(w.deposit(op, 7, 5).is_ok());
}

#[test]
fn a_pause_of_one_operator_is_no_other_ones() {
    let w = world();
    let (op, other) = (w.operator(1, 1), w.full());
    w.hub.pause(&op, &100);
    let to = Address::generate(&w.env);
    assert_eq!(w.pay_signed(&w.cash_out(other, 7, &to, 10)), Ok(10));
}

#[test]
fn records_come_home_during_a_pause() {
    let w = world();
    let op = w.operator(1, 1);
    let d = w.delegate(op);
    w.hub.pause(&op, &MOST_PAUSE);
    assert_eq!(w.send_one(op, w.commit(d, 1, 5, true)), Ok(()));
    assert_eq!(w.counter.increment(&w.alice), 6);
    // And without the operator.
    w.delegate(op);
    let from = w.counter.request_undelegation(&w.alice);
    w.env.ledger().set_sequence_number(from);
    assert!(w.hub.paused(&op).unwrap().until > from);
    assert_eq!(w.counter.rollback(&w.alice), 6);
}

/// Whatever the owner does, payouts are open as long as they were shut.
#[test]
fn no_pause_can_lock_money_for_good() {
    let w = world();
    let op = w.full();
    // Not from ledger 0, where a pause's end and its length are the same number.
    w.wait(1000);
    let start = w.env.ledger().sequence();
    assert_eq!(w.hub.try_pause(&op, &0), Err(Ok(Error::BadPause)));
    assert_eq!(
        w.hub.try_pause(&op, &(MOST_PAUSE + 1)),
        Err(Ok(Error::BadPause))
    );
    assert_eq!(w.hub.try_pause(&op, &u32::MAX), Err(Ok(Error::BadPause)));
    w.hub.pause(&op, &100);
    w.wait(50);
    // Longer, though never past three days from its first ledger.
    assert_eq!(w.hub.pause(&op, &60), start + 110);
    assert_eq!(w.hub.pause(&op, &MOST_PAUSE), start + MOST_PAUSE);
    // Nobody ends it early, not even who has the owner's key.
    assert_eq!(w.hub.pause(&op, &1), start + MOST_PAUSE);
    w.env.ledger().set_sequence_number(start + MOST_PAUSE);
    let to = Address::generate(&w.env);
    for ledgers in [0, MOST_PAUSE - 1] {
        w.env
            .ledger()
            .set_sequence_number(start + MOST_PAUSE + ledgers);
        assert_eq!(w.hub.try_pause(&op, &1), Err(Ok(Error::TooEarly)));
    }
    assert_eq!(w.pay_signed(&w.cash_out(op, 7, &to, 1000)), Ok(1000));
    w.wait(1);
    assert!(w.hub.try_pause(&op, &1).is_ok());
}

// Owner

#[test]
fn a_new_owner_takes_over_in_two_steps() {
    let w = world();
    let op = w.operator(1, 1);
    let old = w.owner(op);
    let new = Address::generate(&w.env);
    assert_eq!(w.hub.try_accept_owner(&op), Err(Ok(Error::TooEarly)));
    w.hub.offer_owner(&op, &new);
    assert_eq!(w.asked(), old);
    assert_eq!(w.owner(op), old);
    w.hub.accept_owner(&op);
    assert_eq!(w.asked(), new);
    assert_eq!(w.owner(op), new);
    // Once: the offer is gone.
    assert_eq!(w.hub.try_accept_owner(&op), Err(Ok(Error::TooEarly)));
    w.hub.set_cap(&op, &w.token, &5);
    assert_eq!(w.asked(), new);
    w.hub.pause(&op, &5);
    assert_eq!(w.asked(), new);
}

#[test]
fn a_newer_offer_replaces_the_one_before() {
    let w = world();
    let op = w.operator(1, 1);
    let (typo, new) = (Address::generate(&w.env), Address::generate(&w.env));
    w.hub.offer_owner(&op, &typo);
    w.hub.offer_owner(&op, &new);
    w.hub.accept_owner(&op);
    assert_eq!(w.owner(op), new);
}

/// So the owner's key needs to be nowhere near the server.
#[test]
fn whoever_sent_commits_goes_on_until_the_owner_names_another() {
    let w = world();
    let op = w.operator(1, 1);
    let d = w.delegate(op);
    let old = w.owner(op);
    assert_eq!(w.hub.sender(&op), old);
    w.hub.offer_owner(&op, &Address::generate(&w.env));
    w.hub.accept_owner(&op);
    assert_ne!(w.owner(op), old);
    assert_eq!(w.send_one(op, w.commit(d, 1, 5, false)), Ok(()));
    assert_eq!(w.asked(), old);

    let next = Address::generate(&w.env);
    w.hub.set_sender(&op, &next);
    assert_eq!(w.asked(), w.owner(op));
    assert_eq!(w.send_one(op, w.commit(d, 2, 6, false)), Ok(()));
    assert_eq!(w.asked(), next);
}

// Limit

#[test]
fn a_stolen_key_takes_no_more_than_the_limit_in_a_day() {
    let w = world();
    let op = w.full();
    w.hub.set_limit(&op, &w.token, &300);
    assert_eq!(w.asked(), w.owner(op));
    let thief = Address::generate(&w.env);
    let all = w.cash_out(op, 7, &thief, 1000);
    assert_eq!(w.take_all(&all), 300);
    // Nor by way of other names.
    let other = w.cash_out(op, 8, &Address::generate(&w.env), 500);
    assert_eq!(w.pay_signed(&other), Err(Some(Error::OverLimit)));
    w.wait(DAY - 1);
    assert_eq!(w.take_all(&all), 0);
    w.wait(1);
    assert_eq!(w.take_all(&all), 300);
    assert_eq!(w.balance(&w.hub.address), 400);
}

#[test]
fn a_payout_over_the_limit_comes_in_parts_and_never_twice() {
    let w = world();
    let op = w.full();
    w.hub.set_limit(&op, &w.token, &300);
    let to = Address::generate(&w.env);
    let out = w.cash_out(op, 7, &to, 700);
    let signed = w.sign(&[0], out.clone().to_xdr(&w.env));
    for (part, so_far) in [(300, 300), (300, 600), (100, 700)] {
        assert_eq!(w.pay(&out, &signed), Ok(part));
        assert_eq!(w.hub.paid(&op, &w.token, &w.id(7), &to), so_far);
        assert_eq!(w.balance(&to), so_far);
        w.wait(DAY_AND_MORE);
    }
    assert_eq!(w.pay(&out, &signed), Err(Some(Error::NothingDue)));
    assert_eq!(w.hub.pool(&op, &w.token).paid, 700);
}

#[test]
fn a_lower_limit_counts_at_once_and_a_higher_one_after_a_day() {
    let w = world();
    let op = w.full();
    let all = w.cash_out(op, 7, &Address::generate(&w.env), 1000);
    let now = w.env.ledger().sequence();
    assert_eq!(w.hub.set_limit(&op, &w.token, &300), now);
    assert_eq!(w.hub.set_limit(&op, &w.token, &300), now);
    assert_eq!(w.hub.set_limit(&op, &w.token, &900), now + DAY);
    assert_eq!(w.take_all(&all), 300);
    // Asked for again it starts its day anew, and what counts stays.
    w.wait(DAY - 1);
    w.hub.set_limit(&op, &w.token, &800);
    w.wait(1);
    assert_eq!(w.take_all(&all), 300);
    // A lower one takes back the higher one that waits.
    w.hub.set_limit(&op, &w.token, &200);
    w.wait(DAY);
    assert_eq!(w.take_all(&all), 200);
    w.hub.set_limit(&op, &w.token, &i128::MAX);
    w.wait(DAY);
    assert_eq!(w.take_all(&all), 200);
}

#[test]
fn a_limit_first_set_counts_from_then_on() {
    let w = world();
    let op = w.full();
    let to = Address::generate(&w.env);
    assert_eq!(w.hub.limit(&op, &w.token), None);
    assert_eq!(w.pay_signed(&w.cash_out(op, 7, &to, 400)), Ok(400));
    w.hub.set_limit(&op, &w.token, &100);
    assert_eq!(w.take_all(&w.cash_out(op, 7, &to, 1000)), 100);
}

#[test]
fn a_limit_pays_no_part_of_more_than_the_operator_holds() {
    let w = world();
    let (op, other) = (w.full(), w.full());
    let (to, home) = (Address::generate(&w.env), Address::generate(&w.env));
    assert_eq!(w.pay_signed(&w.cash_out(op, 7, &to, 400)), Ok(400));
    w.hub.set_limit(&op, &w.token, &100);
    let too_much = w.cash_out(op, 7, &to, 1100);
    assert_eq!(w.pay_signed(&too_much), Err(Some(Error::Underfunded)));
    assert_eq!(w.balance(&w.hub.address), 600 + 1000);
    assert_eq!(w.pay_signed(&w.cash_out(op, 7, &to, 1000)), Ok(100));
    assert_eq!(w.pay_signed(&w.cash_out(other, 7, &home, 1000)), Ok(1000));
}

#[test]
fn a_higher_limit_counts_a_day_later_to_the_ledger() {
    let w = world();
    let op = w.full();
    let all = w.cash_out(op, 7, &Address::generate(&w.env), 1000);
    w.hub.set_limit(&op, &w.token, &100);
    w.hub.set_limit(&op, &w.token, &500);
    w.wait(DAY - 1);
    assert_eq!(w.take_all(&all), 100);
    w.wait(1);
    assert_eq!(w.take_all(&all), 500);
}

/// Or whoever has the owner's key could keep everyone's money in the hub.
#[test]
fn no_limit_can_lock_money_for_good() {
    let w = world();
    let op = w.full();
    assert_eq!(
        w.hub.try_set_limit(&op, &w.token, &-1),
        Err(Ok(Error::BadAmount))
    );
    w.hub.set_limit(&op, &w.token, &0);
    let to = Address::generate(&w.env);
    let all = w.cash_out(op, 7, &to, 1000);
    assert_eq!(w.take_all(&all), 100);
    let mut days = 1;
    while w.balance(&to) < 1000 {
        w.wait(DAY);
        assert!(w.take_all(&all) > 0);
        days += 1;
    }
    assert!(days < 60, "{days} days");
}

#[test]
fn a_deposit_of_the_same_day_does_not_raise_what_a_thief_gets_by_more() {
    let w = world();
    let op = w.operator(1, 1);
    w.hub.set_limit(&op, &w.token, &0);
    w.deposit(op, 7, 500).unwrap();
    let all = w.cash_out(op, 7, &Address::generate(&w.env), 500);
    assert_eq!(w.take_all(&all), 50);
    w.deposit(op, 7, 100).unwrap();
    assert_eq!(w.take_all(&all), 10);
}

// Apps

#[test]
fn an_app_brings_no_more_records_in_a_day_than_it_may() {
    let w = world();
    let op = w.operator(1, 1);
    let empty = Bytes::new(&w.env);
    let bring = |app: &Address, n: u64| {
        let key = w.count_bytes(n);
        w.hub
            .try_delegate(app, &key, &empty, &op, &w.id(9), &empty)
            .map(|v| v.unwrap())
            .map_err(|e| e.unwrap())
    };
    let (greedy, other) = (Address::generate(&w.env), Address::generate(&w.env));
    assert_eq!(bring(&greedy, 0), Ok(1));
    w.hub.set_app_records(&op, &2);
    assert_eq!(w.asked(), w.owner(op));
    assert_eq!(bring(&greedy, 1), Ok(2));
    assert_eq!(bring(&greedy, 2), Ok(3));
    assert_eq!(bring(&greedy, 3), Err(Error::TooMany));
    // It takes nothing from the others, and no number is lost.
    assert_eq!(bring(&other, 1), Ok(4));
    w.wait(DAY);
    assert_eq!(bring(&greedy, 3), Ok(5));
    // What is here already still goes home.
    w.hub.set_app_records(&op, &0);
    assert_eq!(bring(&other, 2), Err(Error::TooMany));
    let from = w.hub.request_undelegation(&other, &w.count_bytes(1));
    w.env.ledger().set_sequence_number(from);
    w.hub.rollback(&other, &w.count_bytes(1));
}

// Arrivals

impl World {
    /// What arrived after `last`, read back from the newest in steps of `most`, oldest first.
    fn came_since(&self, op: u32, last: u64, most: u32) -> std::vec::Vec<(u64, Arrival)> {
        let mut all = std::vec::Vec::new();
        let mut next = self.hub.newest(&op);
        while let Some(place) = next.filter(|p| p.number > last) {
            let some = self.hub.arrivals(&op, &place, &most);
            assert_eq!(some.get(0).unwrap().number, place.number);
            assert!(some.len() <= most);
            next = Some(some.last().unwrap().before);
            all.extend(some.iter().map(|n| (n.number, n.brought)));
        }
        all.retain(|(number, _)| *number > last);
        all.reverse();
        all
    }

    fn bob(&self) -> Address {
        let bob = Address::generate(&self.env);
        StellarAssetClient::new(&self.env, &self.token).mint(&bob, &1000);
        bob
    }

    fn give(&self, op: u32, from: &Address, player: u8, amount: i128) -> u64 {
        let player = self.id(player);
        self.hub.deposit(from, &op, &self.token, &player, &amount)
    }
}

fn amounts(all: &[(u64, Arrival)]) -> std::vec::Vec<(u64, i128)> {
    let amount = |a: &Arrival| match a {
        Arrival::Deposit(_, _, amount) => *amount,
        Arrival::Record(..) => 0,
    };
    all.iter().map(|(n, a)| (*n, amount(a))).collect()
}

#[test]
fn the_hub_keeps_what_arrived() {
    let w = world();
    let op = w.operator(1, 1);
    assert_eq!(w.hub.newest(&op), None);
    w.counter.increment(&w.alice);
    assert_eq!(w.deposit(op, 7, 10), Ok(1));
    let d = w.delegate(op);
    let deposit = Arrival::Deposit(w.token.clone(), w.id(7), 10);
    let state = w.env.crypto().sha256(&w.count_bytes(1)).to_bytes();
    let key = w.alice.clone().to_xdr(&w.env);
    let record = Arrival::Record(
        w.counter.address.clone(),
        key,
        w.id(9),
        state,
        w.id(5).into(),
    );
    let all = std::vec![(1, deposit), (d, record)];
    assert_eq!(w.came_since(op, 0, 10), all);
    // Long after Stellar's servers forgot the events, and after the record went home.
    assert_eq!(w.send_one(op, w.commit(d, 1, 5, true)), Ok(()));
    w.env.ledger().with_mut(|l| l.sequence_number += 3 * TTL);
    assert_eq!(w.came_since(op, 0, 1), all);
    let place = Place {
        number: 3,
        ..w.hub.newest(&op).unwrap()
    };
    assert!(w.hub.arrivals(&op, &place, &10).is_empty());
}

#[test]
fn whoever_comes_again_hides_nothing_that_came_before() {
    let w = world();
    let (op, other) = (w.operator(1, 1), w.operator(1, 1));
    let (a, b) = (w.alice.clone(), w.bob());
    for (i, from) in [&a, &b, &a, &b].into_iter().enumerate() {
        assert_eq!(w.give(op, from, 7, 10 + i as i128), 1 + i as u64);
        w.give(other, from, 7, 1);
    }
    let all = w.came_since(op, 0, 3);
    assert_eq!(amounts(&all), [(1, 10), (2, 11), (3, 12), (4, 13)]);
    // Away since the second.
    assert_eq!(amounts(&w.came_since(op, 2, 3)), [(3, 12), (4, 13)]);
    assert_eq!(amounts(&w.came_since(op, 4, 3)), []);
}

#[test]
fn every_arrival_is_found_whoever_brought_it() {
    let w = world();
    let op = w.operator(1, 1);
    let (a, b) = (w.alice.clone(), w.bob());
    let mut expected = std::vec::Vec::new();
    for n in 1..=60 {
        let from = if n % 4 == 0 { &b } else { &a };
        assert_eq!(w.give(op, from, 7, 1 + n as i128 % 5), n);
        expected.push((n, 1 + n as i128 % 5));
    }
    assert_eq!(amounts(&w.came_since(op, 0, 5)), expected);
    assert_eq!(amounts(&w.came_since(op, 0, 1000)), expected);
    let sum = |all: &[(u64, i128)]| all.iter().map(|x| x.1).sum::<i128>();
    assert_eq!(
        sum(&amounts(&w.came_since(op, 21, 7))),
        sum(&expected[21..])
    );
}

#[test]
fn the_hub_tells_a_record_taken_back_from_one_brought_home() {
    let w = world();
    let (op, other) = (w.operator(1, 1), w.operator(1, 1));
    let home = w.delegate(op);
    assert_eq!(w.send_one(op, w.commit(home, 1, 5, true)), Ok(()));
    let back = w.delegate(op);
    let from = w.counter.request_undelegation(&w.alice);
    assert!(!w.hub.taken_back(&op, &back));
    w.env.ledger().set_sequence_number(from);
    w.counter.rollback(&w.alice);
    w.env.ledger().with_mut(|l| l.sequence_number += 3 * TTL);
    assert!(w.hub.taken_back(&op, &back));
    assert!(!w.hub.taken_back(&op, &home));
    assert!(!w.hub.taken_back(&other, &back));
}

// All together

/// Every call that is the owner's, asked by someone who has the session's key and nothing else.
#[test]
fn a_session_key_alone_changes_nothing_of_the_owners() {
    let w = world();
    let op = w.full();
    let d = w.delegate(op);
    w.hub.set_limit(&op, &w.token, &300);
    w.hub.offer_owner(&op, &w.alice);
    w.env.set_auths(&[]);
    assert!(w.hub.try_pause(&op, &1).is_err());
    assert!(w.hub.try_offer_owner(&op, &w.alice).is_err());
    assert!(w.hub.try_accept_owner(&op).is_err());
    assert!(w.hub.try_set_sender(&op, &w.alice).is_err());
    assert!(w.hub.try_set_limit(&op, &w.token, &1000).is_err());
    assert!(w.hub.try_set_app_records(&op, &1000).is_err());
    assert!(w.send_one(op, w.commit(d, 1, 999, true)).is_err());
    // Only a payout needs nobody else, and it stays within the limit.
    assert_eq!(w.take_all(&w.cash_out(op, 7, &w.alice, 1000)), 300);
}

/// The owner's key is kept elsewhere, and everything on the server is stolen.
#[test]
fn an_owner_gets_the_session_back_from_a_thief() {
    let w = world();
    let op = w.full();
    w.hub.set_limit(&op, &w.token, &200);
    let thief = w.cash_out(op, 7, &Address::generate(&w.env), 1000);
    assert_eq!(w.take_all(&thief), 200);
    let stolen = w.sign(&[0], thief.clone().to_xdr(&w.env));

    w.hub.pause(&op, &MOST_PAUSE);
    w.hub.set_sender(&op, &Address::generate(&w.env));
    let m = w.new_signers(op, 1, &[1], 1);
    w.change_signed(&m, &[0]).unwrap();
    w.wait(SIGNERS_WAIT);
    assert_eq!(w.take_all(&thief), 0);
    w.accept(&m, &[1]).unwrap();
    w.wait(MOST_PAUSE);
    assert!(w.pay(&thief, &stolen).is_err());
    // The player has the rest, signed by the new key.
    let out = w.cash_out(op, 7, &w.alice, 800);
    assert_eq!(w.pay_by(&out, &[1]), Ok(200));
}

#[test]
fn nothing_of_this_works_for_an_operator_that_is_not_there() {
    let w = world();
    let none = Err(Ok(Error::NoOperator));
    assert_eq!(w.hub.try_pause(&9, &1), Err(Ok(Error::NoOperator)));
    assert_eq!(w.hub.try_offer_owner(&9, &w.alice), none);
    assert_eq!(w.hub.try_accept_owner(&9), none);
    assert_eq!(w.hub.try_set_sender(&9, &w.alice), none);
    assert_eq!(
        w.hub.try_set_limit(&9, &w.token, &1),
        Err(Ok(Error::NoOperator))
    );
    assert_eq!(w.hub.try_set_app_records(&9, &1), none);
}
