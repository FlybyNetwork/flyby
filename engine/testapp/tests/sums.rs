//! Each field of a record in `Sums` adds up by itself.
use flyby_engine::{Sums, record};
use std::ops::DerefMut;
use thruput_sdk::storage::{Deletable, Map, Node, contract_state_root};
use thruput_sdk::*;

record! {
    pub struct Score {
        pub points: u64,
        pub rounds: u32,
    }
}

#[thruput_sdk::storage]
#[derive(Debug)]
struct Scores {
    of: Map<u64, Node<Sums<Score>>>,
}

fn scores() -> impl DerefMut<Target = Scores> {
    contract_state_root::<Scores>()
}

/// What records 1 and 2 hold once each call has run, the first two in one block.
fn after(calls: &[fn()]) -> [(u64, u32); 2] {
    let env = TestEnvironment::no_cost();
    let app = ContractAddress::named("app");
    for (n, call) in calls.iter().enumerate() {
        env.transact(|tx| tx.call(&app).run(*call)).assert_success();
        if n > 0 {
            env.advance_block();
        }
    }
    let read = || {
        [1, 2].map(|id| {
            let score = scores().of.at(&id).get();
            (score.points, score.rounds)
        })
    };
    env.transact(|tx| tx.call(&app).run(read))
        .assert_return_as()
}

const WIN: fn() = || {
    scores().of.at_mut(&1).add(|score| {
        score.points += 30;
        score.rounds += 1;
    })
};
const LOSE: fn() = || scores().of.at_mut(&1).add(|score| score.rounds += 1);
const OTHER: fn() = || scores().of.at_mut(&2).add(|score| score.points += 5);
const MOST_ROUNDS: fn() = || scores().of.at_mut(&1).add(|score| score.rounds = u32::MAX);
const DELETE: fn() = || scores().of.at_mut(&1).delete_exclusive();

#[test]
fn fields_and_records_do_not_mix() {
    assert_eq!(after(&[WIN, LOSE, OTHER]), [(30, 2), (5, 0)]);
    assert_eq!(after(&[WIN, WIN]), [(60, 2), (0, 0)]);
}

#[test]
fn a_field_at_its_limit_stays_there_alone() {
    assert_eq!(after(&[MOST_ROUNDS, WIN, WIN]), [(60, u32::MAX), (0, 0)]);
}

#[test]
fn a_deleted_record_has_no_field_left() {
    assert_eq!(after(&[WIN, OTHER, DELETE]), [(0, 0), (5, 0)]);
    assert_eq!(after(&[WIN, OTHER, DELETE, LOSE]), [(0, 1), (5, 0)]);
}
