extern crate std;

use super::*;
use ed25519_dalek::{Signer, SigningKey};
use flyby_hub::{Bundle, Commit, FlybyHub, FlybyHubClient, Signature};
use soroban_sdk::{
    testutils::{Address as _, Ledger as _},
    vec,
    xdr::ToXdr,
    Symbol,
};

struct World {
    chain: Env,
    hub: FlybyHubClient<'static>,
    game: OvergrowClient<'static>,
    key: SigningKey,
    operator: u32,
}

fn world() -> World {
    let chain = Env::default();
    chain.mock_all_auths();
    let hub = FlybyHubClient::new(&chain, &chain.register(FlybyHub, ()));
    let host = Address::generate(&chain);
    let game = chain.register(Overgrow, (hub.address.clone(), host));
    let key = SigningKey::from_bytes(&[1; 32]);
    let signers = vec![
        &chain,
        BytesN::from_array(&chain, key.verifying_key().as_bytes()),
    ];
    World {
        operator: hub.register_operator(&Address::generate(&chain), &signers, &1),
        game: OvergrowClient::new(&chain, &game),
        hub,
        key,
        chain,
    }
}

impl World {
    fn open(&self) -> u64 {
        let engine_app = BytesN::from_array(&self.chain, &[9; 32]);
        self.game.open(&self.operator, &engine_app)
    }

    fn commit(&self, delegation: u64, number: u64, state: &Bytes, release: bool) -> bool {
        let commit = Commit {
            key: room(&self.chain),
            delegation,
            after: number - 1,
            number,
            state: state.clone(),
            release,
        };
        let bundle = Bundle {
            domain: Symbol::new(&self.chain, "flyby_bundle_v1"),
            network: self.chain.ledger().network_id(),
            hub: self.hub.address.clone(),
            operator: self.operator,
            app: self.game.address.clone(),
            commits: vec![&self.chain, commit],
            actions: vec![&self.chain],
        };
        let bytes: std::vec::Vec<u8> = bundle.clone().to_xdr(&self.chain).iter().collect();
        let signature = Signature {
            signer: 0,
            signature: BytesN::from_array(&self.chain, &self.key.sign(&bytes).to_bytes()),
        };
        self.hub
            .try_commit(
                &bundle.operator,
                &bundle.app,
                &bundle.commits,
                &bundle.actions,
                &vec![&self.chain, signature],
            )
            .is_ok()
    }

    fn won(&self, wins: u32) -> Bytes {
        let mut state = Bytes::from_array(&self.chain, &[5; 32]);
        state.extend_from_array(&wins.to_be_bytes());
        state
    }

    fn wins(&self) -> std::vec::Vec<u32> {
        self.game.standings().iter().map(|w| w.wins).collect()
    }
}

#[test]
fn standings_follow_the_session_and_come_home() {
    let w = world();
    assert!(w.wins().is_empty());
    let room = w.open();
    assert!(w
        .game
        .try_open(&w.operator, &BytesN::from_array(&w.chain, &[9; 32]))
        .is_err());
    assert!(w.commit(room, 1, &w.won(1), false));
    assert_eq!(w.wins(), [1]);
    w.game.close();
    assert!(w.commit(room, 2, &w.won(2), true));
    assert_eq!(w.wins(), [2]);
    assert_eq!(
        w.game.standings().first().unwrap().player.to_array(),
        [5; 32]
    );
    assert_ne!(w.open(), room);
    assert_eq!(w.wins(), [2]);
}

#[test]
fn a_silent_session_loses_the_room_but_not_what_it_committed() {
    let w = world();
    let room = w.open();
    assert!(w.commit(room, 1, &w.won(4), false));
    let ready = w.game.close();
    assert!(w.game.try_rollback().is_err());
    w.chain.ledger().set_sequence_number(ready);
    w.game.rollback();
    assert_eq!(w.wins(), [4]);
    assert!(!w.commit(room, 2, &w.won(9), true));
    assert_eq!(w.wins(), [4]);
}

#[test]
fn only_the_host_moves_the_room() {
    let w = world();
    w.open();
    w.chain.set_auths(&[]);
    let id = BytesN::from_array(&w.chain, &[9; 32]);
    assert!(w.game.try_open(&w.operator, &id).is_err());
    assert!(w.game.try_close().is_err());
    assert!(w.game.try_rollback().is_err());
    assert!(w
        .game
        .try_flyby_undelegate(&room(&w.chain), &w.won(9))
        .is_err());
}
