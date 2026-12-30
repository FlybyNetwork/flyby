use super::*;
use flyby_hub::testutils::TestHub;
use soroban_sdk::testutils::{storage::Instance as _, Address as _, Ledger as _};

struct World {
    chain: Env,
    hub: TestHub,
    game: RouletteClient<'static>,
}

fn world() -> World {
    let chain = Env::default();
    chain.mock_all_auths();
    let hub = TestHub::new(&chain);
    let owner = Address::generate(&chain);
    let game = chain.register(Roulette, (hub.hub.address.clone(), owner));
    World {
        game: RouletteClient::new(&chain, &game),
        hub,
        chain,
    }
}

impl World {
    fn open(&self) -> u64 {
        let engine_app = BytesN::from_array(&self.chain, &[9; 32]);
        self.game.open(&self.hub.operator, &engine_app)
    }

    fn table(&self, spins: u64, latest: &[u8]) -> Bytes {
        self.landed(spins, 98 + spins, [3, 4, 5, 6], latest, spins as u8)
    }

    /// `amounts` are what was bet and paid, what the bank has, and what it owes.
    fn landed(&self, spins: u64, round: u64, amounts: [i128; 4], latest: &[u8], hash: u8) -> Bytes {
        let [staked, paid, bank, owed] = amounts;
        let mut numbers = [255; KEPT];
        numbers[..latest.len()].copy_from_slice(latest);
        let mut state = Bytes::from_array(&self.chain, &spins.to_be_bytes());
        state.extend_from_array(&round.to_be_bytes());
        state.extend_from_array(&staked.to_be_bytes());
        state.extend_from_array(&paid.to_be_bytes());
        state.extend_from_array(&numbers);
        state.extend_from_array(&[hash; 32]);
        state.extend_from_array(&bank.to_be_bytes());
        state.extend_from_array(&owed.to_be_bytes());
        state
    }

    fn commit(&self, id: u64, number: u64, state: &Bytes, release: bool) -> bool {
        let (app, key) = (&self.game.address, &table(&self.chain));
        self.hub.commit(app, key, id, number, state, release, None)
    }
}

#[test]
fn the_latest_numbers_follow_the_session_and_come_home() {
    let w = world();
    assert_eq!(w.game.last(), None);
    let id = w.open();
    let engine_app = BytesN::from_array(&w.chain, &[9; 32]);
    assert!(w.game.try_open(&w.hub.operator, &engine_app).is_err());
    assert!(w.commit(id, 1, &w.table(2, &[36, 0]), false));
    let last = w.game.last().unwrap();
    assert_eq!((last.spins, last.round), (2, 100));
    assert_eq!((last.staked, last.paid), (3, 4));
    assert_eq!(last.numbers, soroban_sdk::vec![&w.chain, 36, 0]);
    assert_eq!(last.digest.to_array(), [2; 32]);
    assert_eq!((last.bank, last.owed), (5, 6));
    w.game.close();
    assert!(w.commit(id, 2, &w.table(3, &[7, 36, 0]), true));
    assert_eq!(w.game.last().unwrap().spins, 3);
    assert_ne!(w.open(), id);
    assert_eq!(w.game.last().unwrap().numbers.len(), 3);
}

#[test]
fn a_silent_session_loses_the_table() {
    let w = world();
    let id = w.open();
    assert!(w.commit(id, 1, &w.table(6, &[1]), false));
    let ready = w.game.close();
    assert!(w.game.try_rollback().is_err());
    w.chain.ledger().set_sequence_number(ready);
    w.game.rollback();
    assert!(!w.commit(id, 2, &w.table(7, &[2, 1]), true));
    assert_eq!(w.game.last().unwrap().spins, 6);
}

#[test]
fn what_is_no_table_is_refused() {
    let w = world();
    let id = w.open();
    assert!(w.commit(id, 1, &w.table(6, &[1]), true));
    // The last but one is as long as a table was that had no amounts.
    for broken in [
        Bytes::from_array(&w.chain, &[1, 2, 3]),
        w.table(9, &[5]).slice(..100),
        Bytes::new(&w.chain),
    ] {
        let id = w.open();
        for release in [false, true] {
            assert!(!w.commit(id, 1, &broken, release));
        }
        let ready = w.game.close();
        w.chain.ledger().set_sequence_number(ready);
        w.game.rollback();
        assert_eq!(w.game.last().unwrap().spins, 6);
    }
}

#[test]
fn a_number_that_is_not_on_the_wheel_does_not_come_home() {
    let w = world();
    let id = w.open();
    w.game.close();
    assert!(!w.commit(id, 1, &w.table(1, &[37]), true));
}

#[test]
fn only_the_owner_moves_the_table() {
    let w = world();
    w.open();
    w.chain.set_auths(&[]);
    let engine_app = BytesN::from_array(&w.chain, &[9; 32]);
    assert!(w.game.try_open(&w.hub.operator, &engine_app).is_err());
    assert!(w.game.try_close().is_err());
    assert!(w.game.try_rollback().is_err());
    let state = w.table(9, &[5]);
    assert!(w
        .game
        .try_flyby_undelegate(&table(&w.chain), &state)
        .is_err());
}

#[test]
fn a_table_that_goes_back_or_changes_its_last_round_is_refused() {
    let w = world();
    let id = w.open();
    let amounts = [3, 4, 5, 6];
    assert!(w.commit(id, 1, &w.landed(6, 100, amounts, &[7, 1], 6), false));
    for state in [
        // Fewer spins, or an older round.
        w.landed(5, 101, amounts, &[9, 7, 1], 7),
        w.landed(7, 99, amounts, &[9, 7, 1], 7),
        // A newer round without another spin.
        w.landed(6, 101, amounts, &[9, 7, 1], 7),
        // The same round with another bet, payout, number or proof.
        w.landed(7, 100, [2, 4, 5, 6], &[7, 1], 6),
        w.landed(7, 100, [3, 5, 5, 6], &[7, 1], 6),
        w.landed(7, 100, amounts, &[8, 1], 6),
        w.landed(7, 100, amounts, &[7, 1], 7),
    ] {
        for release in [false, true] {
            assert!(!w.commit(id, 2, &state, release));
        }
    }
    assert_eq!(w.game.last().unwrap().spins, 6);
    assert!(w.commit(id, 2, &w.landed(7, 101, amounts, &[9, 7, 1], 7), true));
}

#[test]
fn an_honest_table_passes_whatever_happened_before() {
    let w = world();
    // One that nobody played on goes home as it came.
    let id = w.open();
    assert!(w.commit(id, 1, &Bytes::new(&w.chain), true));
    let id = w.open();
    assert!(w.commit(id, 1, &w.landed(1, 100, [3, 4, 5, 6], &[7], 1), false));
    // A ball that lands after that of a later round adds a spin and changes the amounts.
    assert!(w.commit(id, 2, &w.landed(2, 100, [3, 4, -9, 0], &[7], 1), false));
    // Of the commits in between, none came.
    let full = [30; KEPT];
    assert!(w.commit(id, 3, &w.landed(90, 400, [0, 0, 1, 0], &full, 2), false));
    // Taken back, the next session goes on from what Stellar has.
    let ready = w.game.close();
    w.chain.ledger().set_sequence_number(ready);
    w.game.rollback();
    let id = w.open();
    assert!(w.commit(id, 1, &w.landed(91, 9_000, [1, 0, 70, 0], &full, 3), false));
    // The last ball's wins were collected before it goes home.
    assert!(w.commit(id, 2, &w.landed(91, 9_000, [1, 0, 60, 2], &full, 3), true));
    let id = w.open();
    assert!(w.commit(id, 1, &w.landed(91, 9_000, [1, 0, 80, 0], &full, 3), true));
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
        "/../../../contracts/stellar/flyby_roulette.wasm"
    ));
    let mut w = world();
    let made = (w.hub.hub.address.clone(), Address::generate(&w.chain));
    w.game = RouletteClient::new(&w.chain, &w.chain.register(SHIPPED, made));
    keeps_no_longer(w);
}

fn keeps_no_longer(w: World) {
    let id = w.open();
    let lives = || {
        let read = || w.chain.storage().instance().get_ttl();
        w.chain.as_contract(&w.game.address, read)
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
    assert!(w.commit(id, 1, &w.table(2, &[36, 0]), false));
    assert!(is_cheap());
    assert!(w.commit(id, 2, &w.table(3, &[7, 36, 0]), true));
    assert!(is_cheap());
    assert_eq!(lives(), left);
}
