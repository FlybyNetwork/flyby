extern crate std;

use super::*;
use soroban_sdk::testutils::{storage::Instance as _, Address as _, Ledger as _};

struct World {
    chain: Env,
    room: Address,
    game: OutgrowClient<'static>,
}

fn world() -> World {
    let chain = Env::default();
    chain.mock_all_auths();
    let (hub, room) = (Address::generate(&chain), Address::generate(&chain));
    let game = chain.register(Outgrow, (hub, room.clone()));
    World {
        game: OutgrowClient::new(&chain, &game),
        room,
        chain,
    }
}

/// Of `number` rounds that all went the same: 10 staked, 3 given, 12 paid and 1 more left each time.
fn after(number: u32) -> Round {
    let n = number as i128;
    Round {
        number,
        ended: 1000 + number as u64,
        entries: 2,
        staked: 10,
        given: 3,
        paid: 12,
        left: n,
        best: 7,
        totals: Totals {
            staked: 10 * n,
            given: 3 * n,
            paid: 12 * n,
        },
    }
}

impl World {
    fn bytes(&self, r: &Round) -> Bytes {
        let mut data = Bytes::from_array(&self.chain, &r.number.to_be_bytes());
        data.extend_from_array(&r.entries.to_be_bytes());
        data.extend_from_array(&r.ended.to_be_bytes());
        let t = &r.totals;
        for n in [
            r.staked, r.given, r.paid, r.left, r.best, t.staked, t.given, t.paid,
        ] {
            data.extend_from_array(&(n as u64).to_be_bytes());
        }
        data
    }

    fn send(&self, round: &Round) -> Result<(), Error> {
        let sent = self.game.try_flyby_action(&self.room, &self.bytes(round));
        match sent {
            Ok(done) => Ok(done.unwrap()),
            Err(e) => Err(e.unwrap()),
        }
    }

    fn numbers(&self) -> std::vec::Vec<u32> {
        self.game.rounds().iter().map(|r| r.number).collect()
    }
}

#[test]
fn the_last_ten_rounds_are_kept() {
    let w = world();
    assert_eq!((w.numbers().len(), w.game.round(&1)), (0, None));
    for number in 1..=12 {
        assert_eq!(w.send(&after(number)), Ok(()));
    }
    assert_eq!(w.numbers(), [12, 11, 10, 9, 8, 7, 6, 5, 4, 3]);
    for number in [3, 12] {
        assert_eq!(w.game.round(&number), Some(after(number)));
    }
    assert_eq!((w.game.round(&2), w.game.round(&13)), (None, None));
}

#[test]
fn a_record_that_never_came_leaves_a_gap_and_nothing_else() {
    let w = world();
    assert_eq!(w.send(&after(2)), Ok(()));
    assert_eq!(w.send(&after(5)), Ok(()));
    assert_eq!(w.numbers(), [5, 2]);
    // One from in between is too late now.
    assert_eq!(w.send(&after(4)), Err(Error::GoesBack));
}

#[test]
fn what_does_not_add_up_is_refused_and_all_stays_as_it_was() {
    let w = world();
    for number in 1..=6 {
        assert_eq!(w.send(&after(number)), Ok(()));
    }
    let rounds = w.game.rounds();
    let bad = |error: Error, change: &dyn Fn(&mut Round)| {
        let mut next = after(7);
        change(&mut next);
        assert_eq!(w.send(&next), Err(error), "{next:?}");
        assert_eq!(w.game.rounds(), rounds);
    };
    bad(Error::DoesNotAddUp, &|r| r.left += 1);
    bad(Error::DoesNotAddUp, &|r| r.left -= 1);
    bad(Error::DoesNotAddUp, &|r| r.totals.paid += 1);
    bad(Error::DoesNotAddUp, &|r| r.totals.staked -= 1);
    bad(Error::DoesNotAddUp, &|r| r.best = r.paid + 1);
    // The same round again, one before it, and one that ended earlier.
    bad(Error::GoesBack, &|r| *r = after(6));
    bad(Error::GoesBack, &|r| r.number = 6);
    bad(Error::GoesBack, &|r| r.number = 5);
    bad(Error::GoesBack, &|r| r.ended = 1005);
    // More in this round than the totals grew by.
    bad(Error::GoesBack, &|r| r.staked += 1);
    bad(Error::GoesBack, &|r| r.given += 1);
    bad(Error::GoesBack, &|r| r.paid += 1);
    // Totals that add up, and are less than before.
    bad(Error::GoesBack, &|r| {
        (r.staked, r.given, r.paid, r.best) = (0, 0, 0, 0);
        r.totals.staked -= 20;
        r.totals.paid -= 20;
    });
    assert_eq!(w.send(&after(7)), Ok(()));
}

#[test]
fn a_round_whose_own_figures_are_too_low_is_refused() {
    let totals = |staked, given, paid| Totals {
        staked,
        given,
        paid,
    };
    // Less went out than its totals say.
    let low = Round {
        given: 0,
        paid: 0,
        best: 0,
        ..after(2)
    };
    // The totals grew by more than the round, and no number is missing that could explain it.
    let jumps = Round {
        totals: totals(1020, 6, 1024),
        ..after(2)
    };
    let w = world();
    assert_eq!(w.send(&after(1)), Ok(()));
    // Right totals, and a round that says nothing happened in it.
    let empty = Round {
        entries: 0,
        staked: 0,
        ..low.clone()
    };
    for round in [&low, &jumps, &empty] {
        assert_eq!(w.send(round), Err(Error::DoesNotAddUp), "{round:?}");
    }
    assert_eq!(w.send(&after(2)), Ok(()));
    // Nothing can have come before the first round.
    let first = Round {
        entries: 4000,
        staked: 0,
        given: 0,
        ..after(1)
    };
    assert_eq!(world().send(&first), Err(Error::DoesNotAddUp));
}

#[test]
fn after_a_gap_a_round_cannot_begin_with_less_than_nothing() {
    // 16 came in and 12 went out, so at least 4 are left and not 3.
    let minus = |number: u32| {
        let n = number as i128;
        Round {
            staked: 13,
            left: 3,
            totals: Totals {
                staked: 10 * n + 3,
                given: 3 * n,
                paid: 13 * n,
            },
            ..after(number)
        }
    };
    for is_first in [true, false] {
        let w = world();
        if !is_first {
            assert_eq!(w.send(&after(1)), Ok(()));
        }
        assert_eq!(w.send(&minus(3)), Err(Error::DoesNotAddUp));
        assert_eq!(w.send(&after(3)), Ok(()));
    }
}

#[test]
fn the_largest_numbers_do_not_overflow() {
    let w = world();
    let most = u64::MAX as i128;
    let all = Totals {
        staked: most,
        given: 0,
        paid: 0,
    };
    let first = Round {
        staked: most,
        given: 0,
        paid: 0,
        left: most,
        best: 0,
        totals: all,
        ..after(1)
    };
    assert_eq!(w.send(&first), Ok(()));
    assert_eq!(w.game.round(&1), Some(first.clone()));
    let next = Round { number: 2, ..first };
    assert_eq!(w.send(&next), Err(Error::GoesBack));
}

#[test]
fn only_the_rooms_own_session_is_heard() {
    let w = world();
    let data = w.bytes(&after(1));
    let other = Address::generate(&w.chain);
    let refused = w.game.try_flyby_action(&other, &data);
    assert_eq!(refused, Err(Ok(Error::NotAllowed)));
    for wrong in [Bytes::new(&w.chain), data.slice(..79)] {
        let refused = w.game.try_flyby_action(&w.room, &wrong);
        assert_eq!(refused, Err(Ok(Error::BadState)));
    }
    // And by nobody but the hub.
    w.chain.set_auths(&[]);
    assert!(w.game.try_flyby_action(&w.room, &data).is_err());
    assert!(w.numbers().is_empty());
}

#[test]
fn a_look_keeps_it_from_being_archived_and_a_round_does_not_pay_for_that() {
    let w = world();
    let lives = || {
        let read = || w.chain.storage().instance().get_ttl();
        w.chain.as_contract(&w.game.address, read)
    };
    assert_eq!(lives(), 518_400);
    let later = w.chain.ledger().sequence() + 518_400 / 2 + 1;
    w.chain.ledger().set_sequence_number(later);
    assert_eq!(w.send(&after(1)), Ok(()));
    assert!(lives() < 518_400 / 2);
    w.game.rounds();
    assert_eq!(lives(), 518_400);
}
