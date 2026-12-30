extern crate std;

use super::*;
use flyby_hub::testutils::TestHub;
use soroban_sdk::testutils::Address as _;

fn world() -> (Env, TestHub, BoardClient<'static>) {
    let chain = Env::default();
    chain.mock_all_auths();
    let hub = TestHub::new(&chain);
    let owner = Address::generate(&chain);
    let at = chain.register(Board, (hub.hub.address.clone(), owner));
    let client = BoardClient::new(&chain, &at);
    (chain, hub, client)
}

fn rounds(red: u32, blue: u32, even: u32) -> Rounds {
    Rounds { red, blue, even }
}

#[test]
fn the_rounds_reach_stellar_and_come_home() {
    let (chain, hub, client) = world();
    let engine_app = BytesN::from_array(&chain, &[9; 32]);
    let id = client.open(&hub.operator, &engine_app);
    let commit = |number, state: &Bytes, release| {
        let key = Bytes::from_slice(&chain, b"board");
        hub.commit(&client.address, &key, id, number, state, release, None)
    };
    assert!(commit(1, &rounds(1, 0, 1).to_state(&chain), false));
    assert_eq!(client.rounds(), rounds(1, 0, 1));
    // A round can't go to the other side later, and what is no record at all doesn't count.
    assert!(!commit(2, &rounds(0, 1, 1).to_state(&chain), false));
    assert!(!commit(2, &rounds(1, 0, 0).to_state(&chain), false));
    assert!(!commit(2, &Bytes::from_array(&chain, &[0; 3]), false));
    assert!(commit(2, &rounds(1, 1, 1).to_state(&chain), false));
    assert!(!commit(3, &rounds(2, 0, 1).to_state(&chain), false));
    assert!(commit(3, &rounds(1, 1, 1).to_state(&chain), true));
    assert_eq!(client.rounds(), rounds(1, 1, 1));
    // It goes on from there on the next session.
    assert!(client.open(&hub.operator, &engine_app) > id);
    assert_eq!(client.rounds(), rounds(1, 1, 1));
}

#[test]
fn only_its_owner_lends_the_board_and_only_the_hub_brings_it_home() {
    let (chain, hub, client) = world();
    chain.set_auths(&[]);
    let engine_app = BytesN::from_array(&chain, &[9; 32]);
    assert!(client.try_open(&hub.operator, &engine_app).is_err());
    assert!(client.try_close().is_err());
    assert!(client.try_rollback().is_err());
    let key = Bytes::from_slice(&chain, b"board");
    let state = rounds(9, 0, 0).to_state(&chain);
    assert!(client.try_flyby_undelegate(&key, &state).is_err());
    assert_eq!(client.rounds(), rounds(0, 0, 0));
}
