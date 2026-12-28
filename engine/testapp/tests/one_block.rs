//! What two calls in one block may do to one slot. Every contract here counts on this, so a new engine must keep to it.
use std::ops::DerefMut;
use thruput_sdk::storage::{Balance, Deletable, Value, contract_state_root};
use thruput_sdk::*;

#[thruput_sdk::storage]
#[derive(Debug)]
struct Slots {
    value: Value<u64>,
    sum: Balance,
    copy: Value<u64>,
}

fn slots() -> impl DerefMut<Target = Slots> {
    contract_state_root::<Slots>()
}

type Call = fn();

/// Which of the two got into the block, and what the slots hold after it.
fn in_one_block(filled: bool, first: Call, second: Call) -> ([bool; 2], Option<u64>, i128) {
    let env = TestEnvironment::no_cost();
    let app = ContractAddress::named("app");
    if filled {
        let fill = || {
            slots().value.set(&4);
            slots().sum.increase(4);
        };
        env.transact(|tx| tx.call(&app).run(fill)).assert_success();
    }
    env.advance_block();
    let ran = [first, second].map(|call| env.transact(|tx| tx.call(&app).run(call)).is_success());
    env.advance_block();
    let read = || (slots().value.try_get().none_if_missing(), slots().sum.get());
    let (value, sum) = env
        .transact(|tx| tx.call(&app).run(read))
        .assert_return_as();
    (ran, value, sum)
}

const COPY: Call = || {
    let value = slots().value.try_get().none_if_missing().unwrap_or(0);
    slots().copy.set(&value);
};
const SET_5: Call = || slots().value.set(&5);
const SET_6: Call = || slots().value.set(&6);
const SET_EXCLUSIVE: Call = || slots().value.set_exclusive(&9);
const DELETE: Call = || slots().value.delete();
const DELETE_EXCLUSIVE: Call = || slots().value.delete_exclusive();
const ADD: Call = || slots().sum.increase(1);
const ADD_LAZILY: Call = || slots().sum.lazy_increase(1);
const ADD_NOTHING: Call = || slots().sum.increase(0);
const TAKE_3: Call = || slots().sum.decrease(3);
const EMPTY_SUM: Call = || slots().sum.delete_exclusive();

const BOTH: [bool; 2] = [true, true];
const ONE: [bool; 2] = [true, false];

#[test]
fn an_exclusive_write_shares_a_slot_with_reads_alone() {
    for filled in [true, false] {
        for write in [SET_EXCLUSIVE, DELETE_EXCLUSIVE] {
            assert_eq!(in_one_block(filled, COPY, write).0, BOTH);
            assert_eq!(in_one_block(filled, write, write).0, ONE);
            for other in [SET_5, SET_EXCLUSIVE, DELETE_EXCLUSIVE] {
                assert_eq!(in_one_block(filled, write, other).0, ONE);
                assert_eq!(in_one_block(filled, other, write).0, ONE);
            }
        }
    }
}

/// So a value counted up with `set` loses one: both calls write the same.
#[test]
fn plain_sets_of_the_same_value_both_get_in_and_others_do_not() {
    for filled in [true, false] {
        assert_eq!(
            in_one_block(filled, SET_5, SET_5),
            (BOTH, Some(5), if filled { 4 } else { 0 })
        );
        assert_eq!(in_one_block(filled, SET_5, SET_6).0, ONE);
        assert_eq!(in_one_block(filled, SET_5, DELETE).0, ONE);
    }
}

#[test]
fn a_balance_adds_up_and_is_never_overdrawn() {
    for (filled, before) in [(true, 4), (false, 0)] {
        for add in [ADD, ADD_LAZILY] {
            let (ran, _, sum) = in_one_block(filled, ADD, add);
            assert_eq!((ran, sum), (BOTH, before + 2));
            assert_eq!(in_one_block(filled, EMPTY_SUM, add).0, ONE);
            assert_eq!(in_one_block(filled, add, EMPTY_SUM).0, ONE);
        }
        // An amount of nothing writes nothing, so it keeps nobody out.
        assert_eq!(in_one_block(filled, ADD_NOTHING, EMPTY_SUM).0, BOTH);
    }
    assert_eq!(in_one_block(true, TAKE_3, TAKE_3), (ONE, Some(4), 1));
    assert_eq!(in_one_block(false, TAKE_3, TAKE_3).0, [false, false]);
}
