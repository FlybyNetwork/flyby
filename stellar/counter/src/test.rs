extern crate std;

use super::*;
use flyby_hub::testutils::TestHub;
use soroban_sdk::testutils::{Address as _, Ledger as _};

fn world() -> (Env, TestHub, CounterClient<'static>) {
    let chain = Env::default();
    chain.mock_all_auths();
    let hub = TestHub::new(&chain);
    let owner = Address::generate(&chain);
    let counter = chain.register(Counter, (hub.hub.address.clone(), owner));
    let counter = CounterClient::new(&chain, &counter);
    counter.set_session(&hub.operator, &BytesN::from_array(&chain, &[9; 32]));
    (chain, hub, counter)
}

fn counted(chain: &Env, total: u64) -> Bytes {
    let mut count = Count::new();
    count.add(total);
    count.to_state(chain)
}

#[test]
fn a_count_goes_out_and_comes_home() {
    let (chain, hub, counter) = world();
    let user = Address::generate(&chain);
    counter.increment(&user);
    let id = counter.delegate(&user, &BytesN::from_array(&chain, &[5; 32]));
    assert_eq!(counter.try_increment(&user), Err(Ok(Error::Delegated)));
    // What the operator signs once the session has committed, and again to send the record home.
    let commit = |number, count: u64, home| {
        let state = counted(&chain, count);
        let key = user.clone().to_xdr(&chain);
        hub.commit(&counter.address, &key, id, number, &state, home, None)
    };
    assert!(commit(1, 7, false));
    assert_eq!(counter.count(&user), 7);
    assert!(commit(2, 8, true));
    assert_eq!(counter.increment(&user), 9);
}

#[test]
fn a_count_that_goes_down_is_refused() {
    let (chain, hub, counter) = world();
    let user = Address::generate(&chain);
    counter.increment(&user);
    let id = counter.delegate(&user, &BytesN::from_array(&chain, &[5; 32]));
    let key = user.clone().to_xdr(&chain);
    let commit = |number, state: &[u8], home| {
        let state = Bytes::from_slice(&chain, state);
        let score = Some((number, state.clone()));
        hub.commit(&counter.address, &key, id, number, &state, home, score)
    };
    assert!(commit(1, &7u64.to_be_bytes(), false));
    for home in [false, true] {
        assert!(!commit(2, &6u64.to_be_bytes(), home));
        assert!(!commit(2, &[0; 7], home));
    }
    assert_eq!((counter.count(&user), counter.high_score()), (7, 7));
    // The user still gets the last good one back without the session.
    let ready = counter.request_undelegation(&user);
    chain.ledger().set_sequence_number(ready);
    assert_eq!(counter.rollback(&user), 7);
}

#[test]
fn only_the_hub_brings_a_count_home() {
    let (chain, _, counter) = world();
    let user = Address::generate(&chain);
    // From here on, nobody has signed anything.
    chain.set_auths(&[]);
    let state = counted(&chain, 9);
    let forged = counter.try_flyby_undelegate(&user.clone().to_xdr(&chain), &state);
    assert!(forged.is_err());
    assert_eq!(counter.count(&user), 0);
}
