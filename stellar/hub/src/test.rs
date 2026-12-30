extern crate std;

use super::*;
use ed25519_dalek::{Signer, SigningKey};
use flyby_counter::{Counter, CounterClient};
use soroban_sdk::{
    testutils::{
        storage::{Instance as _, Persistent as _},
        Address as _, Events as _, Ledger as _,
    },
    token::StellarAssetClient,
    vec,
    xdr::{ContractEventBody, ScVal},
};

mod checks;
mod operator;
mod together;

struct World {
    env: Env,
    hub: FlybyHubClient<'static>,
    counter: CounterClient<'static>,
    token: Address,
    keys: [SigningKey; 5],
    alice: Address,
}

fn world() -> World {
    let env = Env::default();
    env.mock_all_auths();
    let token = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    let hub = env.register(FlybyHub, ());
    let counter = env.register(Counter, (hub.clone(), Address::generate(&env)));
    let alice = Address::generate(&env);
    StellarAssetClient::new(&env, &token).mint(&alice, &1_000_000);
    World {
        hub: FlybyHubClient::new(&env, &hub),
        counter: CounterClient::new(&env, &counter),
        token,
        keys: [1u8, 2, 3, 4, 5].map(|b| SigningKey::from_bytes(&[b; 32])),
        env,
        alice,
    }
}

impl World {
    fn operator(&self, signers: usize, threshold: u32) -> u32 {
        let mut list = Vec::new(&self.env);
        for k in &self.keys[..signers] {
            list.push_back(BytesN::from_array(&self.env, k.verifying_key().as_bytes()));
        }
        let id = self
            .hub
            .register_operator(&Address::generate(&self.env), &list, &threshold);
        self.hub.set_cap(&id, &self.token, &1000);
        id
    }

    fn delegate(&self, operator: u32) -> u64 {
        self.counter.set_session(&operator, &self.id(9));
        self.counter.delegate(&self.alice, &self.id(5))
    }

    fn id(&self, n: u8) -> BytesN<32> {
        BytesN::from_array(&self.env, &[n; 32])
    }

    fn sign(&self, by: &[usize], message: Bytes) -> Vec<Signature> {
        let bytes: std::vec::Vec<u8> = message.iter().collect();
        let mut out = Vec::new(&self.env);
        for i in by {
            out.push_back(Signature {
                signer: *i as u32,
                signature: BytesN::from_array(&self.env, &self.keys[*i].sign(&bytes).to_bytes()),
            });
        }
        out
    }

    fn cash_out(&self, operator: u32, player: u8, to: &Address, total: i128) -> CashOut {
        CashOut {
            domain: Symbol::new(&self.env, "flyby_cash_out_v1"),
            network: self.env.ledger().network_id(),
            hub: self.hub.address.clone(),
            operator,
            token: self.token.clone(),
            player: self.id(player),
            to: to.clone(),
            total,
        }
    }

    /// Submits `m` with the given signatures.
    fn pay(&self, m: &CashOut, s: &Vec<Signature>) -> Result<i128, Option<Error>> {
        self.hub
            .try_cash_out(&m.operator, &m.token, &m.player, &m.to, &m.total, s)
            .map(|v| v.unwrap())
            .map_err(|e| e.ok())
    }

    fn pay_signed(&self, m: &CashOut) -> Result<i128, Option<Error>> {
        self.pay(m, &self.sign(&[0], m.clone().to_xdr(&self.env)))
    }

    fn deposit(&self, operator: u32, player: u8, amount: i128) -> Result<u64, Option<Error>> {
        self.hub
            .try_deposit(
                &self.alice,
                &operator,
                &self.token,
                &self.id(player),
                &amount,
            )
            .map(|v| v.unwrap())
            .map_err(|e| e.ok())
    }

    fn balance(&self, who: &Address) -> i128 {
        TokenClient::new(&self.env, &self.token).balance(who)
    }

    fn count_bytes(&self, n: u64) -> Bytes {
        Bytes::from_array(&self.env, &n.to_be_bytes())
    }

    fn commit(&self, delegation: u64, number: u64, count: u64, release: bool) -> Commit {
        Commit {
            key: self.alice.clone().to_xdr(&self.env),
            delegation,
            after: number - 1,
            number,
            state: self.count_bytes(count),
            release,
        }
    }

    fn action(&self, number: u64, contract: &Address, data: Bytes) -> ActionCall {
        ActionCall {
            number,
            contract: contract.clone(),
            data,
        }
    }

    /// How many the last call to the hub ran.
    fn actions_ran(&self) -> usize {
        let name = ScVal::Symbol("action_ran".try_into().unwrap());
        let events = self
            .env
            .events()
            .all()
            .filter_by_contract(&self.hub.address);
        events
            .events()
            .iter()
            .filter(|e| {
                let ContractEventBody::V0(body) = &e.body;
                body.topics.first() == Some(&name)
            })
            .count()
    }

    fn bundle(&self, operator: u32, commits: Vec<Commit>, actions: Vec<ActionCall>) -> Bundle {
        Bundle {
            domain: Symbol::new(&self.env, "flyby_bundle_v1"),
            network: self.env.ledger().network_id(),
            hub: self.hub.address.clone(),
            operator,
            app: self.counter.address.clone(),
            commits,
            actions,
        }
    }

    fn send(&self, b: &Bundle) -> Result<(), Option<Error>> {
        let s = self.sign(&[0], b.clone().to_xdr(&self.env));
        self.send_with(b, &s)
    }

    fn send_with(&self, b: &Bundle, s: &Vec<Signature>) -> Result<(), Option<Error>> {
        self.hub
            .try_commit(&b.operator, &b.app, &b.commits, &b.actions, s)
            .map(|v| v.unwrap())
            .map_err(|e| e.ok())
    }

    fn send_one(&self, operator: u32, c: Commit) -> Result<(), Option<Error>> {
        self.send(&self.bundle(operator, vec![&self.env, c], vec![&self.env]))
    }
}

// Records

#[test]
fn a_record_goes_away_and_comes_back_changed() {
    let w = world();
    let op = w.operator(1, 1);
    w.counter.increment(&w.alice);
    let d = w.delegate(op);
    assert!(w.counter.try_increment(&w.alice).is_err());
    assert_eq!(w.counter.count(&w.alice), 1);

    assert_eq!(w.send_one(op, w.commit(d, 1, 50, false)), Ok(()));
    assert_eq!(w.counter.count(&w.alice), 50);
    assert!(w.counter.try_increment(&w.alice).is_err());

    assert_eq!(w.send_one(op, w.commit(d, 2, 70, true)), Ok(()));
    assert_eq!(w.counter.increment(&w.alice), 71);
}

#[test]
fn a_commit_lands_once_and_in_order() {
    let w = world();
    let op = w.operator(1, 1);
    let d = w.delegate(op);
    let first = w.commit(d, 1, 5, false);
    assert_eq!(w.send_one(op, first.clone()), Ok(()));
    assert_eq!(w.send_one(op, first), Err(Some(Error::WrongCommit)));
    // Newer state may replace what was never sent, and then it cannot land.
    let jump = Commit {
        after: 1,
        ..w.commit(d, 4, 9, false)
    };
    assert_eq!(w.send_one(op, jump), Ok(()));
    for after in [1, 2, 4] {
        let skipped = Commit {
            after,
            ..w.commit(d, 3, 7, true)
        };
        assert_eq!(w.send_one(op, skipped), Err(Some(Error::WrongCommit)));
    }
    // One that follows itself would land again and again.
    let circle = Commit {
        after: 4,
        ..w.commit(d, 4, 7, false)
    };
    assert_eq!(w.send_one(op, circle), Err(Some(Error::WrongCommit)));
    assert_eq!(w.counter.count(&w.alice), 9);
}

#[test]
fn newer_state_built_on_what_landed_unseen_is_refused() {
    let w = world();
    let op = w.operator(1, 1);
    let d = w.delegate(op);
    assert_eq!(w.send_one(op, w.commit(d, 1, 5, false)), Ok(()));
    // Joined with the first in the belief that it was lost.
    let joined = Commit {
        after: 0,
        ..w.commit(d, 2, 6, false)
    };
    assert_eq!(w.send_one(op, joined), Err(Some(Error::WrongCommit)));
    assert_eq!(w.send_one(op, w.commit(d, 2, 6, false)), Ok(()));
}

#[test]
fn an_old_delegation_cannot_touch_a_new_one() {
    let w = world();
    let op = w.operator(1, 1);
    let old = w.delegate(op);
    assert_eq!(w.send_one(op, w.commit(old, 1, 5, true)), Ok(()));
    assert_eq!(
        w.send_one(op, w.commit(old, 2, 6, false)),
        Err(Some(Error::NotDelegated))
    );
    let new = w.delegate(op);
    assert_ne!(old, new);
    assert_eq!(
        w.send_one(op, w.commit(old, 1, 999, true)),
        Err(Some(Error::WrongCommit))
    );
    assert_eq!(w.counter.count(&w.alice), 5);
}

#[test]
fn only_the_chosen_operator_commits() {
    let w = world();
    let (chosen, other) = (w.operator(1, 1), w.operator(1, 1));
    let d = w.delegate(chosen);
    let c = w.commit(d, 1, 5, false);
    assert_eq!(
        w.send_one(other, c.clone()),
        Err(Some(Error::WrongOperator))
    );
    let b = w.bundle(chosen, vec![&w.env, c], vec![&w.env]);
    let wrong_key = w.keys[1].clone();
    let bytes: std::vec::Vec<u8> = b.clone().to_xdr(&w.env).iter().collect();
    let forged = vec![
        &w.env,
        Signature {
            signer: 0,
            signature: BytesN::from_array(&w.env, &wrong_key.sign(&bytes).to_bytes()),
        },
    ];
    assert!(w.send_with(&b, &forged).is_err());
    assert_eq!(w.counter.count(&w.alice), 0);
}

#[test]
fn commits_in_a_bundle_land_together_or_not_at_all() {
    let w = world();
    let op = w.operator(1, 1);
    let d = w.delegate(op);
    let good = w.commit(d, 1, 5, false);
    let bad = w.commit(d, 1, 6, false);
    let b = w.bundle(op, vec![&w.env, good.clone(), bad], vec![&w.env]);
    assert_eq!(w.send(&b), Err(Some(Error::WrongCommit)));
    assert_eq!(w.counter.count(&w.alice), 0);
    let next = w.commit(d, 2, 6, true);
    let b = w.bundle(op, vec![&w.env, good, next], vec![&w.env]);
    assert_eq!(w.send(&b), Ok(()));
    assert_eq!(w.counter.count(&w.alice), 6);
}

#[test]
fn actions_run_after_a_commit_and_cannot_block_it() {
    let w = world();
    let op = w.operator(1, 1);
    let d = w.delegate(op);
    let actions = vec![
        &w.env,
        w.action(1, &w.token, w.count_bytes(1)),
        w.action(2, &w.counter.address, Bytes::new(&w.env)),
        w.action(3, &w.counter.address, w.count_bytes(42)),
    ];
    let b = w.bundle(op, vec![&w.env, w.commit(d, 1, 42, false)], actions);
    assert_eq!(w.send(&b), Ok(()));
    assert_eq!(w.counter.count(&w.alice), 42);
    assert_eq!(w.counter.high_score(), 42);

    let none = w.bundle(op, vec![&w.env], vec![&w.env]);
    assert_eq!(w.send(&none), Err(Some(Error::EmptyBundle)));
}

#[test]
fn an_action_runs_once_however_often_it_is_sent() {
    let w = world();
    let op = w.operator(1, 1);
    let d = w.delegate(op);
    let act = |n: u64| w.action(n, &w.counter.address, w.count_bytes(n));
    let send = |commits: Vec<Commit>, numbers: &[u64]| {
        let mut actions = Vec::new(&w.env);
        for n in numbers {
            actions.push_back(act(*n));
        }
        let sent = w.send(&w.bundle(op, commits, actions));
        (sent, w.actions_ran())
    };
    let none = vec![&w.env];
    let first = vec![&w.env, w.commit(d, 1, 1, false)];
    assert_eq!(send(first, &[5, 6]), (Ok(()), 2));
    // Again, with a new one behind, alone and with a commit.
    assert_eq!(send(none.clone(), &[5, 6, 9]), (Ok(()), 1));
    let next = vec![&w.env, w.commit(d, 2, 2, false)];
    assert_eq!(send(next, &[9]), (Ok(()), 0));
    assert_eq!(w.counter.count(&w.alice), 2);
    assert_eq!(send(none, &[12, 11, 12]), (Ok(()), 1));
}

#[test]
fn only_an_operator_holding_a_record_acts_for_an_app() {
    let w = world();
    let (chosen, stranger) = (w.operator(1, 1), w.operator(1, 1));
    let act = |operator: u32, n: u64| {
        let action = w.action(n, &w.counter.address, w.count_bytes(n));
        w.send(&w.bundle(operator, vec![&w.env], vec![&w.env, action]))
    };
    let refused = Err(Some(Error::NotDelegated));
    assert_eq!(act(chosen, 1), refused);
    let d = w.delegate(chosen);
    assert_eq!(act(stranger, 1), refused);
    assert_eq!(act(chosen, 1), Ok(()));

    // With the commit that gives the last record back, but not after it.
    let last = w.action(2, &w.counter.address, w.count_bytes(2));
    let home = vec![&w.env, w.commit(d, 1, 5, true)];
    assert_eq!(w.send(&w.bundle(chosen, home, vec![&w.env, last])), Ok(()));
    assert_eq!(w.actions_ran(), 1);
    assert_eq!(act(chosen, 3), refused);

    w.delegate(chosen);
    assert_eq!(act(chosen, 2), Ok(()));
    assert_eq!(w.actions_ran(), 0);
    let from = w.counter.request_undelegation(&w.alice);
    w.env.ledger().set_sequence_number(from);
    w.counter.rollback(&w.alice);
    assert_eq!(act(chosen, 4), refused);
}

#[test]
fn a_silent_operator_cannot_keep_a_record() {
    let w = world();
    let op = w.operator(1, 1);
    let d = w.delegate(op);
    assert_eq!(w.send_one(op, w.commit(d, 1, 5, false)), Ok(()));
    assert!(w.counter.try_rollback(&w.alice).is_err());

    let from = w.counter.request_undelegation(&w.alice);
    w.env.ledger().set_sequence_number(from - 1);
    assert_eq!(w.counter.request_undelegation(&w.alice), from);
    assert!(w.counter.try_rollback(&w.alice).is_err());

    w.env.ledger().set_sequence_number(from);
    assert_eq!(w.counter.rollback(&w.alice), 5);
    assert_eq!(w.counter.increment(&w.alice), 6);
    assert_eq!(
        w.send_one(op, w.commit(d, 2, 999, true)),
        Err(Some(Error::NotDelegated))
    );
}

#[test]
fn a_record_that_is_away_cannot_be_handed_over_again() {
    let w = world();
    let (op, other) = (w.operator(1, 1), w.operator(1, 1));
    w.delegate(op);
    let (app, key) = (w.counter.address.clone(), w.alice.clone().to_xdr(&w.env));
    let before = w.hub.record(&app, &key);
    let empty = Bytes::new(&w.env);
    for op in [op, other] {
        let again = w
            .hub
            .try_delegate(&app, &key, &empty, &op, &w.id(9), &empty);
        assert_eq!(again, Err(Ok(Error::AlreadyDelegated)));
    }
    assert_eq!(w.hub.record(&app, &key), before);
}

#[test]
fn what_is_saved_lives_for_a_month() {
    let w = world();
    let op = w.operator(1, 1);
    w.env.as_contract(&w.hub.address, || {
        let store = w.env.storage();
        assert_eq!(store.persistent().get_ttl(&Key::Operator(op)), TTL);
        assert_eq!(store.instance().get_ttl(), TTL);
    });
}

/// An operator pays 1 XLM for a commit at most, and to keep a contract for longer costs more than that.
/// This is here as a new app starts with a copy of the counter's own tests, and has no such file yet.
#[test]
fn a_commit_to_the_shipped_counter_costs_less_than_an_operator_pays_however_old_it_is() {
    const SHIPPED: &[u8] = include_bytes!(concat!(
        env!("CARGO_MANIFEST_DIR"),
        "/../../contracts/stellar/flyby_counter.wasm"
    ));
    // Each on a contract that nothing has renewed: a score, then a count on its way home.
    for release in [false, true] {
        let mut w = world();
        let made = (w.hub.address.clone(), Address::generate(&w.env));
        w.counter = CounterClient::new(&w.env, &w.env.register(SHIPPED, made));
        let op = w.operator(1, 1);
        let d = w.delegate(op);
        let app = w.counter.address.clone();
        let store = || w.env.storage().instance();
        w.env.ledger().with_mut(|l| {
            l.min_persistent_entry_ttl = TTL;
            l.sequence_number += 400_000;
        });
        let left = w.env.as_contract(&app, || store().get_ttl());
        assert!(left < TTL / 2);
        // The operator keeps the hub itself, long before then.
        let keep = || store().extend_ttl(TTL, TTL);
        w.env.as_contract(&w.hub.address, keep);
        let commits = vec![&w.env, w.commit(d, 1, 7, release)];
        let mut scores = vec![&w.env];
        if !release {
            scores.push_back(w.action(1, &app, w.count_bytes(7)));
        }
        assert_eq!(w.send(&w.bundle(op, commits, scores)), Ok(()));
        assert!(w.env.cost_estimate().fee().total < 10_000_000);
        assert_eq!(w.counter.high_score(), if release { 0 } else { 7 });
        assert_eq!(w.env.as_contract(&app, || store().get_ttl()), left);
    }
}

#[test]
fn oversized_records_are_refused() {
    let w = world();
    let op = w.operator(1, 1);
    let app = w.counter.address.clone();
    let bytes = |n: usize| Bytes::from_slice(&w.env, &std::vec![0u8; n]);
    let delegate = |key: usize, state: usize, data: usize| {
        w.hub.try_delegate(
            &app,
            &bytes(key),
            &bytes(state),
            &op,
            &w.id(9),
            &bytes(data),
        )
    };
    for (key, state, data) in [(129, 0, 0), (1, 4097, 0), (1, 0, 769)] {
        assert_eq!(delegate(key, state, data), Err(Ok(Error::TooLarge)));
    }
    assert_eq!(delegate(128, 4096, 768), Ok(Ok(1)));
}

#[test]
fn a_commit_takes_a_state_of_4096_bytes_and_no_more() {
    let w = world();
    let op = w.operator(1, 1);
    let (app, empty) = (&w.counter.address, Bytes::new(&w.env));
    let key = w.alice.clone().to_xdr(&w.env);
    // Not as the counter does it, which would refuse a state that is no count.
    let id = w.hub.delegate(app, &key, &empty, &op, &w.id(9), &empty);
    let c = w.commit(id, 1, 0, false);
    let state = || w.hub.record(app, &c.key).unwrap().state;
    let before = state();
    let send = |size: usize| {
        let state = Bytes::from_slice(&w.env, &std::vec![7u8; size]);
        w.send_one(op, Commit { state, ..c.clone() })
    };
    assert_eq!(send(4097), Err(Some(Error::TooLarge)));
    assert_eq!(state(), before);
    assert_eq!(send(4096), Ok(()));
    assert_eq!(state(), Bytes::from_slice(&w.env, &[7; 4096]));
}

// Tokens

#[test]
fn deposit_then_cash_out_in_parts() {
    let w = world();
    let op = w.operator(1, 1);
    assert_eq!(w.deposit(op, 7, 400), Ok(1));
    assert_eq!(w.deposit(op, 7, 100), Ok(2));
    let to = Address::generate(&w.env);
    assert_eq!(w.pay_signed(&w.cash_out(op, 7, &to, 150)), Ok(150));
    assert_eq!(w.pay_signed(&w.cash_out(op, 7, &to, 500)), Ok(350));
    assert_eq!(w.balance(&to), 500);
    assert_eq!(w.balance(&w.hub.address), 0);
}

#[test]
fn the_same_or_an_older_statement_pays_nothing() {
    let w = world();
    let op = w.operator(1, 1);
    w.deposit(op, 7, 500).unwrap();
    let to = Address::generate(&w.env);
    let (old, new) = (w.cash_out(op, 7, &to, 100), w.cash_out(op, 7, &to, 200));
    assert_eq!(w.pay_signed(&new), Ok(200));
    assert_eq!(w.pay_signed(&new), Err(Some(Error::NothingDue)));
    assert_eq!(w.pay_signed(&old), Err(Some(Error::NothingDue)));
    assert_eq!(w.balance(&to), 200);
}

/// Stellar archives an entry that nobody writes, and hands it back with what it held.
#[test]
fn an_old_statement_pays_nothing_after_the_hub_was_archived() {
    let w = world();
    let op = w.operator(1, 1);
    w.deposit(op, 7, 500).unwrap();
    let to = Address::generate(&w.env);
    let old = w.cash_out(op, 7, &to, 100);
    assert_eq!(w.pay_signed(&old), Ok(100));
    w.env.ledger().with_mut(|l| l.sequence_number += 3 * TTL);
    assert_eq!(w.pay_signed(&old), Err(Some(Error::NothingDue)));
    assert_eq!(w.pay_signed(&w.cash_out(op, 7, &to, 150)), Ok(50));
    assert_eq!(w.balance(&to), 150);
}

#[test]
fn payments_to_two_places_land_in_any_order() {
    let w = world();
    let op = w.operator(1, 1);
    w.deposit(op, 7, 500).unwrap();
    let (a, b) = (Address::generate(&w.env), Address::generate(&w.env));
    let (first, second) = (w.cash_out(op, 7, &a, 100), w.cash_out(op, 7, &b, 50));
    assert_eq!(w.pay_signed(&second), Ok(50));
    assert_eq!(w.pay_signed(&first), Ok(100));
    assert_eq!((w.balance(&a), w.balance(&b)), (100, 50));
}

#[test]
fn an_operator_never_pays_more_than_it_took_in() {
    let w = world();
    let (a, b) = (w.operator(1, 1), w.operator(1, 1));
    w.deposit(a, 7, 100).unwrap();
    w.deposit(b, 8, 900).unwrap();
    let to = Address::generate(&w.env);
    let under = Err(Some(Error::Underfunded));
    assert_eq!(w.pay_signed(&w.cash_out(a, 7, &to, 101)), under);
    assert_eq!(w.pay_signed(&w.cash_out(a, 7, &to, 60)), Ok(60));
    assert_eq!(w.pay_signed(&w.cash_out(a, 9, &to, 41)), under);
    assert_eq!(w.balance(&w.hub.address), 940);
}

#[test]
fn a_statement_works_only_for_what_it_names() {
    let w = world();
    let (a, b) = (w.operator(1, 1), w.operator(1, 1));
    w.deposit(a, 7, 500).unwrap();
    w.deposit(b, 7, 500).unwrap();
    let to = Address::generate(&w.env);
    let good = w.cash_out(a, 7, &to, 100);
    let sig = w.sign(&[0], good.clone().to_xdr(&w.env));

    let changes: [fn(&World, &mut CashOut); 7] = [
        |_, m| m.operator += 1,
        |_, m| m.total = 101,
        |w, m| m.player = w.id(8),
        |w, m| m.to = w.alice.clone(),
        |w, m| m.token = w.counter.address.clone(),
        |w, m| m.hub = w.counter.address.clone(),
        |w, m| m.network = w.id(0xee),
    ];
    for change in changes {
        let mut other = good.clone();
        change(&w, &mut other);
        // The hub fills in its own address and network, so a caller cannot pass others.
        if other.hub == good.hub && other.network == good.network {
            assert!(w.pay(&other, &sig).is_err());
        }
        let foreign = w.sign(&[0], other.to_xdr(&w.env));
        assert!(w.pay(&good, &foreign).is_err());
    }
    assert_eq!(w.balance(&to), 0);
    assert_eq!(w.pay(&good, &sig), Ok(100));
}

#[test]
fn the_threshold_needs_different_signers() {
    let w = world();
    let op = w.operator(5, 4);
    w.deposit(op, 7, 500).unwrap();
    let m = w.cash_out(op, 7, &Address::generate(&w.env), 100);
    let by = |who: &[usize]| w.pay(&m, &w.sign(who, m.clone().to_xdr(&w.env)));
    assert_eq!(by(&[0]), Err(Some(Error::NotEnoughSignatures)));
    assert_eq!(by(&[0, 2, 4]), Err(Some(Error::NotEnoughSignatures)));
    assert_eq!(by(&[0, 0, 1, 2]), Err(Some(Error::BadSignatureOrder)));
    // The council alone, though it is enough of them.
    assert_eq!(by(&[1, 2, 3, 4]), Err(Some(Error::BadSigners)));
    assert_eq!(by(&[1, 1, 2, 3]), Err(Some(Error::BadSigners)));
    assert_eq!(by(&[0, 2, 3, 4]), Ok(100));
}

#[test]
fn deposits_respect_the_cap() {
    let w = world();
    let op = w.operator(1, 1);
    assert_eq!(w.deposit(op, 7, 1001), Err(Some(Error::OverCap)));
    assert_eq!(w.deposit(op, 7, 0), Err(Some(Error::BadAmount)));
    assert_eq!(w.deposit(op, 7, -5), Err(Some(Error::BadAmount)));
    assert_eq!(w.deposit(op, 7, 1000), Ok(1));
    assert_eq!(w.deposit(op, 7, 1), Err(Some(Error::OverCap)));

    // What was paid out makes room again.
    let to = Address::generate(&w.env);
    assert_eq!(w.pay_signed(&w.cash_out(op, 7, &to, 400)), Ok(400));
    assert_eq!(w.deposit(op, 7, 401), Err(Some(Error::OverCap)));
    assert_eq!(w.deposit(op, 7, 400), Ok(2));

    let bad = w.hub.try_set_cap(&op, &w.token, &-1);
    assert_eq!(bad, Err(Ok(Error::BadAmount)));
    w.hub.set_cap(&op, &w.token, &0);
    assert_eq!(w.pay_signed(&w.cash_out(op, 7, &to, 1400)), Ok(1000));
    assert_eq!(w.deposit(op, 7, 1), Err(Some(Error::OverCap)));
}

#[contract]
struct ShortToken;

#[contractimpl]
impl ShortToken {
    pub fn balance(env: Env, _id: Address) -> i128 {
        env.storage().instance().get(&0u32).unwrap_or(0)
    }
    pub fn transfer(env: Env, _from: Address, _to: Address, amount: i128) {
        let now = Self::balance(env.clone(), env.current_contract_address());
        env.storage().instance().set(&0u32, &(now + amount - 1));
    }
}

#[test]
fn a_token_that_delivers_less_is_refused() {
    let w = world();
    let op = w.operator(1, 1);
    let token = w.env.register(ShortToken, ());
    w.hub.set_cap(&op, &token, &1000);
    assert_eq!(
        w.hub.try_deposit(&w.alice, &op, &token, &w.id(7), &100),
        Err(Ok(Error::BadToken))
    );
    assert_eq!(w.hub.pool(&op, &token).deposited, 0);
}

// Operators

#[test]
fn bad_signer_sets_are_refused() {
    let w = world();
    let key = w.id(1);
    for (list, threshold) in [
        (vec![&w.env], 0),
        (vec![&w.env, key.clone()], 0),
        (vec![&w.env, key.clone()], 2),
        (vec![&w.env, key.clone(), key.clone()], 2),
        // Members that look like a council, and are never asked.
        (vec![&w.env, key.clone(), w.id(2)], 1),
        (vec![&w.env, key.clone(), w.id(2), w.id(3), w.id(4)], 1),
    ] {
        assert_eq!(
            w.hub.try_register_operator(&w.alice, &list, &threshold),
            Err(Ok(Error::BadSigners))
        );
    }
}

/// Two histories signed by honest members need two dishonest ones in both sets.
#[test]
fn an_operator_with_one_member_cannot_have_two_histories_signed() {
    let w = world();
    for all in 2..=7u32 {
        let mut list = vec![&w.env];
        (0..all).for_each(|i| list.push_back(w.id(i as u8 + 1)));
        for threshold in 2..=all {
            let taken = w.hub.try_register_operator(&w.alice, &list, &threshold);
            // Every choice of members that signs beside the operator.
            let sets = (0u32..1 << (all - 1)).filter(|s| s.count_ones() == threshold - 1);
            let sets: std::vec::Vec<u32> = sets.collect();
            let shared = sets
                .iter()
                .flat_map(|a| sets.iter().filter(move |b| a != *b).map(move |b| a & b));
            let safe = shared.map(u32::count_ones).all(|members| members >= 2);
            assert_eq!(taken.is_ok(), safe, "{threshold} of {all}");
        }
    }
}

// Changing signers

impl World {
    fn list(&self, keys: &[usize]) -> Vec<BytesN<32>> {
        let mut list = Vec::new(&self.env);
        for i in keys {
            let key = self.keys[*i].verifying_key();
            list.push_back(BytesN::from_array(&self.env, key.as_bytes()));
        }
        list
    }

    /// What the present signers sign for change `number`, to these keys.
    fn new_signers(&self, operator: u32, number: u64, to: &[usize], threshold: u32) -> NewSigners {
        NewSigners {
            domain: Symbol::new(&self.env, "flyby_change_signers_v1"),
            network: self.env.ledger().network_id(),
            hub: self.hub.address.clone(),
            operator,
            number,
            signers: self.list(to),
            threshold,
        }
    }

    /// Signatures by keys that stand in the order of the list, from its first place on.
    fn sign_in_order(&self, by: &[usize], message: Bytes) -> Vec<Signature> {
        let mut out = Vec::new(&self.env);
        for (place, s) in (0u32..).zip(self.sign(by, message).iter()) {
            out.push_back(Signature { signer: place, ..s });
        }
        out
    }

    fn change(&self, m: &NewSigners, s: &Vec<Signature>) -> Result<u32, Option<Error>> {
        self.hub
            .try_change_signers(&m.operator, &m.signers, &m.threshold, s)
            .map(|v| v.unwrap())
            .map_err(|e| e.ok())
    }

    fn change_signed(&self, m: &NewSigners, by: &[usize]) -> Result<u32, Option<Error>> {
        self.change(m, &self.sign_in_order(by, m.clone().to_xdr(&self.env)))
    }

    fn accept(&self, m: &NewSigners, by: &[usize]) -> Result<(), Option<Error>> {
        let m = NewSigners {
            domain: Symbol::new(&self.env, "flyby_accept_signers_v1"),
            ..m.clone()
        };
        let signatures = self.sign_in_order(by, m.clone().to_xdr(&self.env));
        self.hub
            .try_accept_signers(&m.operator, &signatures)
            .map(|v| v.unwrap())
            .map_err(|e| e.ok())
    }

    fn pay_by(&self, m: &CashOut, by: &[usize]) -> Result<i128, Option<Error>> {
        self.pay(m, &self.sign_in_order(by, m.clone().to_xdr(&self.env)))
    }

    fn wait(&self, ledgers: u32) {
        let now = self.env.ledger().sequence();
        self.env.ledger().set_sequence_number(now + ledgers);
    }
}

#[test]
fn new_signers_take_over_after_a_day_with_the_same_money_and_records() {
    let w = world();
    let op = w.operator(1, 1);
    let to = Address::generate(&w.env);
    w.deposit(op, 7, 500).unwrap();
    let d = w.delegate(op);
    assert_eq!(w.pay_signed(&w.cash_out(op, 7, &to, 100)), Ok(100));
    // Signed before the change, and not sent yet.
    let late = w.cash_out(op, 7, &to, 300);
    let old = w.sign(&[0], late.clone().to_xdr(&w.env));
    let operator = w.hub.operator(&op);
    let pool = w.hub.pool(&op, &w.token);

    let m = w.new_signers(op, 1, &[1], 1);
    let from = w.change_signed(&m, &[0]).unwrap();
    assert_eq!(from, w.env.ledger().sequence() + SIGNERS_WAIT);
    assert_eq!(w.hub.signer_change(&op).unwrap().from, Some(from));
    // The old key goes on until then, and the new one can do nothing yet.
    assert_eq!(w.hub.operator(&op), operator);
    assert!(w.send_one(op, w.commit(d, 1, 5, false)).is_ok());
    assert!(w.pay_by(&late, &[1]).is_err());
    w.wait(SIGNERS_WAIT - 1);
    assert_eq!(w.accept(&m, &[1]), Err(Some(Error::TooEarly)));
    w.wait(1);
    assert_eq!(w.accept(&m, &[1]), Ok(()));

    let signers = w.list(&[1]);
    assert_eq!(
        w.hub.operator(&op),
        Operator {
            signers,
            ..operator
        }
    );
    assert_eq!(w.hub.pool(&op, &w.token), pool);
    assert_eq!(w.balance(&w.hub.address), 400);
    // What the old key signed is worth nothing now. Signed again it pays, once.
    assert!(w.pay(&late, &old).is_err());
    assert!(w.send_one(op, w.commit(d, 2, 6, false)).is_err());
    assert_eq!(w.pay_by(&late, &[1]), Ok(200));
    assert_eq!(w.pay_by(&late, &[1]), Err(Some(Error::NothingDue)));
    assert_eq!((w.balance(&to), w.balance(&w.hub.address)), (300, 200));

    // The record comes home by the new key.
    let bundle = Bundle {
        domain: Symbol::new(&w.env, "flyby_bundle_v1"),
        network: w.env.ledger().network_id(),
        hub: w.hub.address.clone(),
        operator: op,
        app: w.counter.address.clone(),
        commits: vec![&w.env, w.commit(d, 2, 6, true)],
        actions: vec![&w.env],
    };
    let signed = w.sign_in_order(&[1], bundle.clone().to_xdr(&w.env));
    w.hub
        .commit(&op, &bundle.app, &bundle.commits, &bundle.actions, &signed);
    assert_eq!(w.hub.held(&op, &bundle.app).records, 0);
}

#[test]
fn what_was_signed_before_can_be_sent_until_the_new_signers_come() {
    let w = world();
    let op = w.operator(1, 1);
    w.deposit(op, 7, 500).unwrap();
    let out = w.cash_out(op, 7, &Address::generate(&w.env), 200);
    let old = w.sign(&[0], out.clone().to_xdr(&w.env));
    let m = w.new_signers(op, 1, &[1], 1);
    w.change_signed(&m, &[0]).unwrap();
    w.wait(SIGNERS_WAIT);
    assert_eq!(w.pay(&out, &old), Ok(200));
    w.accept(&m, &[1]).unwrap();
    // The new key cannot pay it a second time.
    assert_eq!(w.pay_by(&out, &[1]), Err(Some(Error::NothingDue)));
}

/// An app that asks when it hears of a change can have its record back in time.
#[test]
fn a_record_can_be_back_before_new_signers_come() {
    let w = world();
    let op = w.operator(1, 1);
    w.delegate(op);
    let m = w.new_signers(op, 1, &[1], 1);
    let from = w.change_signed(&m, &[0]).unwrap();
    let back = w.counter.request_undelegation(&w.alice);
    assert!(back < from);
    w.env.ledger().set_sequence_number(back);
    w.counter.rollback(&w.alice);
    assert_eq!(w.accept(&m, &[1]), Err(Some(Error::TooEarly)));
}

#[test]
fn a_change_needs_the_owner_and_all_that_a_payment_needs() {
    let w = world();
    let op = w.operator(5, 4);
    let m = w.new_signers(op, 1, &[1], 1);
    let by = |who: &[usize]| w.change(&m, &w.sign(who, m.clone().to_xdr(&w.env)));
    assert_eq!(by(&[]), Err(Some(Error::NotEnoughSignatures)));
    // One stolen key, a member's or the operator's.
    assert_eq!(by(&[1]), Err(Some(Error::NotEnoughSignatures)));
    assert_eq!(by(&[0]), Err(Some(Error::NotEnoughSignatures)));
    assert_eq!(by(&[0, 1, 2]), Err(Some(Error::NotEnoughSignatures)));
    assert_eq!(by(&[0, 0, 1, 2]), Err(Some(Error::BadSignatureOrder)));
    // The council alone, though it is enough of them.
    assert_eq!(by(&[1, 2, 3, 4]), Err(Some(Error::BadSigners)));

    let good = w.sign(&[0, 1, 2, 3], m.clone().to_xdr(&w.env));
    let none = w.hub.try_change_signers(&9, &m.signers, &1, &good);
    assert_eq!(none, Err(Ok(Error::NoOperator)));
    let owner = w.hub.operator(&op).owner;
    w.env.set_auths(&[]);
    assert!(w.change(&m, &good).is_err());
    assert_eq!(w.hub.signer_change(&op), None);
    w.env.mock_all_auths();
    assert!(w.change(&m, &good).is_ok());
    assert_eq!(w.env.auths()[0].0, owner);
}

#[test]
fn a_change_is_signed_for_one_hub_operator_list_and_turn() {
    let w = world();
    let op = w.operator(1, 1);
    let twin = w.operator(1, 1);
    let good = w.new_signers(op, 1, &[1, 2], 2);
    let changes: [fn(&World, &mut NewSigners); 8] = [
        |w, m| m.domain = Symbol::new(&w.env, "flyby_accept_signers_v1"),
        |w, m| m.network = w.id(0xee),
        |w, m| m.hub = w.counter.address.clone(),
        |_, m| m.operator += 1,
        |_, m| m.number = 0,
        |_, m| m.number = 2,
        |w, m| m.signers = w.list(&[2, 1]),
        |_, m| m.threshold = 1,
    ];
    for change in changes {
        let mut other = good.clone();
        change(&w, &mut other);
        let foreign = w.sign(&[0], other.to_xdr(&w.env));
        assert!(w.change(&good, &foreign).is_err());
    }
    let signed = w.sign(&[0], good.clone().to_xdr(&w.env));
    let mut foreign = good.clone();
    foreign.operator = twin;
    assert!(w.change(&foreign, &signed).is_err());
    assert!(w.change(&good, &signed).is_ok());
    // Not twice: while it waits, or after the old key has come back.
    assert!(w.change(&good, &signed).is_err());
    w.wait(SIGNERS_WAIT);
    assert_eq!(w.accept(&good, &[1, 2]), Ok(()));
    let back = w.new_signers(op, 2, &[0], 1);
    assert!(w.change_signed(&back, &[1, 2]).is_ok());
    w.wait(SIGNERS_WAIT);
    assert_eq!(w.accept(&back, &[0]), Ok(()));
    assert!(w.change(&good, &signed).is_err());
    assert_eq!(w.hub.operator(&op).signers, w.list(&[0]));
}

#[test]
fn new_signers_follow_the_rules_of_registration() {
    let w = world();
    let op = w.operator(1, 1);
    let bad: [(&[usize], u32); 6] = [
        (&[], 0),
        (&[1], 0),
        (&[1], 2),
        (&[1, 1], 2),
        (&[1, 2], 1),
        (&[1, 2, 3, 4], 3),
    ];
    for (to, threshold) in bad {
        let m = w.new_signers(op, 1, to, threshold);
        assert_eq!(w.change_signed(&m, &[0]), Err(Some(Error::BadSigners)));
    }
    let m = w.new_signers(op, 1, &[1, 2, 3, 4], 4);
    assert!(w.change_signed(&m, &[0]).is_ok());
}

/// Or a mistyped key would lock up all that the operator holds.
#[test]
fn signers_that_cannot_sign_never_take_over() {
    let w = world();
    let op = w.operator(1, 1);
    w.deposit(op, 7, 500).unwrap();
    let m = w.new_signers(op, 1, &[1, 2, 3, 4], 4);
    assert_eq!(w.accept(&m, &[1, 2, 3, 4]), Err(Some(Error::TooEarly)));
    let signed = w.sign(&[0], m.clone().to_xdr(&w.env));
    w.change(&m, &signed).unwrap();
    w.wait(SIGNERS_WAIT);
    let few = w.accept(&m, &[1, 2, 3]);
    assert_eq!(few, Err(Some(Error::NotEnoughSignatures)));
    // The old key, and one of the new in another's place.
    assert!(w.accept(&m, &[0, 2, 3, 4]).is_err());
    assert!(w.accept(&m, &[1, 2, 3, 3]).is_err());
    // What the new ones signed as if to start a change.
    let other = w.sign_in_order(&[1, 2, 3, 4], m.clone().to_xdr(&w.env));
    assert!(w.hub.try_accept_signers(&op, &other).is_err());
    assert_eq!(w.hub.operator(&op).signers, w.list(&[0]));
    let to = Address::generate(&w.env);
    assert_eq!(w.pay_signed(&w.cash_out(op, 7, &to, 100)), Ok(100));

    assert_eq!(w.accept(&m, &[1, 2, 3, 4]), Ok(()));
    let again = w.accept(&m, &[1, 2, 3, 4]);
    assert_eq!(again, Err(Some(Error::TooEarly)));
}

/// Four of five are enough to pay, but not to let in a fifth that nobody can sign with.
#[test]
fn every_new_signer_has_to_sign_to_take_over() {
    let w = world();
    let op = w.operator(1, 1);
    let m = w.new_signers(op, 1, &[0, 1, 2, 3, 4], 4);
    w.change_signed(&m, &[0]).unwrap();
    w.wait(SIGNERS_WAIT);
    let four = w.accept(&m, &[0, 1, 2, 3]);
    assert_eq!(four, Err(Some(Error::NotEnoughSignatures)));
    assert!(w.accept(&m, &[0, 1, 2, 3, 3]).is_err());
    assert_eq!(w.hub.operator(&op).signers, w.list(&[0]));
    assert_eq!(w.accept(&m, &[0, 1, 2, 3, 4]), Ok(()));
    assert_eq!(w.hub.operator(&op).threshold, 4);
    w.deposit(op, 7, 100).unwrap();
    let out = w.cash_out(op, 7, &Address::generate(&w.env), 100);
    assert_eq!(w.pay_by(&out, &[0, 1, 2, 3]), Ok(100));
}

#[test]
fn a_change_that_nobody_finishes_lapses_after_a_week() {
    let w = world();
    let late = w.operator(1, 1);
    let in_time = w.operator(1, 1);
    let lapses = w.new_signers(late, 1, &[1], 1);
    let lands = w.new_signers(in_time, 1, &[1], 1);
    w.change_signed(&lapses, &[0]).unwrap();
    w.change_signed(&lands, &[0]).unwrap();
    w.wait(SIGNERS_WAIT + SIGNERS_OPEN - 1);
    assert_eq!(w.accept(&lands, &[1]), Ok(()));
    w.wait(1);
    assert_eq!(w.accept(&lapses, &[1]), Err(Some(Error::TooLate)));
    assert_eq!(w.hub.operator(&late).signers, w.list(&[0]));
    // The present key can announce it anew.
    let again = w.new_signers(late, 2, &[1], 1);
    w.change_signed(&again, &[0]).unwrap();
    w.wait(SIGNERS_WAIT);
    assert_eq!(w.accept(&again, &[1]), Ok(()));
}

#[test]
fn a_newer_change_replaces_or_cancels_one_that_waits() {
    let w = world();
    let op = w.operator(1, 1);
    let first = w.new_signers(op, 1, &[1], 1);
    w.change_signed(&first, &[0]).unwrap();
    w.wait(SIGNERS_WAIT);
    // It waits a day of its own.
    let second = w.new_signers(op, 2, &[2], 1);
    w.change_signed(&second, &[0]).unwrap();
    assert_eq!(w.accept(&second, &[2]), Err(Some(Error::TooEarly)));
    w.wait(SIGNERS_WAIT);
    assert!(w.accept(&first, &[1]).is_err());

    let cancel = w.new_signers(op, 3, &[0], 1);
    w.change_signed(&cancel, &[0]).unwrap();
    w.wait(SIGNERS_WAIT);
    assert!(w.accept(&second, &[2]).is_err());
    assert_eq!(w.hub.operator(&op).signers, w.list(&[0]));
}

/// What it is for: one key of a council is stolen or lost.
#[test]
fn a_council_drops_a_key_while_deposits_come_in() {
    let w = world();
    let op = w.operator(5, 4);
    let other = w.operator(1, 1);
    w.deposit(op, 7, 300).unwrap();
    w.deposit(other, 7, 200).unwrap();
    let m = w.new_signers(op, 1, &[0, 1, 2, 3], 4);
    w.change_signed(&m, &[0, 1, 2, 3]).unwrap();
    assert_eq!(w.deposit(op, 8, 100), Ok(2));
    w.wait(SIGNERS_WAIT);
    w.accept(&m, &[0, 1, 2, 3]).unwrap();
    assert_eq!(w.hub.operator(&op).arrivals, 2);
    assert_eq!(w.deposit(op, 8, 50), Ok(3));

    let to = Address::generate(&w.env);
    let by = |total: i128, who: &[usize]| {
        let m = w.cash_out(op, 7, &to, total);
        w.pay(&m, &w.sign(who, m.clone().to_xdr(&w.env)))
    };
    assert_eq!(by(450, &[0, 1, 2, 4]), Err(Some(Error::BadSigners)));
    // The other operator's tokens stay out of reach.
    assert_eq!(by(451, &[0, 1, 2, 3]), Err(Some(Error::Underfunded)));
    // Nor does player 7 get what came for player 8.
    assert_eq!(by(301, &[0, 1, 2, 3]), Err(Some(Error::NotCounted)));
    assert_eq!(by(300, &[0, 1, 2, 3]), Ok(300));
    assert_eq!(w.balance(&w.hub.address), 350);
}

#[test]
fn only_its_owner_says_where_an_operator_is() {
    let w = world();
    let op = w.operator(1, 1);
    let url = |text: &str| String::from_str(&w.env, text);
    assert_eq!(w.hub.url(&op), None);
    w.hub.set_url(&op, &url("https://one.example"));
    assert_eq!(w.hub.url(&op), Some(url("https://one.example")));
    assert_eq!(w.hub.try_set_url(&9, &url("x")), Err(Ok(Error::NoOperator)));
    w.env.set_auths(&[]);
    assert!(w.hub.try_set_url(&op, &url("https://two.example")).is_err());
    assert_eq!(w.hub.url(&op), Some(url("https://one.example")));
}

#[test]
fn an_operators_address_has_200_bytes_and_no_more() {
    let w = world();
    let op = w.operator(1, 1);
    let url = |size: usize| String::from_bytes(&w.env, &std::vec![b'a'; size]);
    assert_eq!(w.hub.try_set_url(&op, &url(201)), Err(Ok(Error::TooLarge)));
    assert_eq!(w.hub.url(&op), None);
    assert_eq!(w.hub.try_set_url(&op, &url(200)), Ok(Ok(())));
    assert_eq!(w.hub.url(&op), Some(url(200)));
}

#[test]
fn delegations_and_deposits_share_one_sequence() {
    let w = world();
    let (a, b) = (w.operator(1, 1), w.operator(1, 1));
    assert_eq!(w.deposit(a, 7, 10), Ok(1));
    assert_eq!(w.delegate(a), 2);
    assert_eq!(w.deposit(a, 7, 10), Ok(3));
    assert_eq!(w.deposit(b, 7, 10), Ok(1));
}

#[test]
fn nobody_acts_for_someone_else() {
    let w = world();
    let op = w.operator(1, 1);
    let d = w.delegate(op);
    let app = w.counter.address.clone();
    let key = w.alice.clone().to_xdr(&w.env);
    let empty = Bytes::new(&w.env);
    // Late enough that only the missing signature stops a rollback.
    let from = w.counter.request_undelegation(&w.alice);
    w.env.ledger().set_sequence_number(from);
    let signers = w.hub.operator(&op).signers;
    w.env.set_auths(&[]);
    assert!(w.hub.try_register_operator(&w.alice, &signers, &1).is_err());
    assert!(w.hub.try_set_cap(&op, &w.token, &5).is_err());
    assert!(w.deposit(op, 7, 5).is_err());
    assert!(w
        .hub
        .try_delegate(&app, &empty, &empty, &op, &w.id(9), &empty)
        .is_err());
    assert!(w.hub.try_request_undelegation(&app, &key).is_err());
    assert!(w.hub.try_rollback(&app, &key).is_err());
    assert!(w.send_one(op, w.commit(d, 1, 5, false)).is_err());
    assert!(w
        .counter
        .try_flyby_undelegate(&key, &w.count_bytes(9))
        .is_err());
    assert!(w.counter.try_flyby_action(&app, &w.count_bytes(9)).is_err());
}

// The way out without the operator

/// Players 0 to 4 have a session key. Player 9 is a session contract, which has none.
const CONTRACT: usize = 9;

impl World {
    fn player_key(&self, n: usize) -> SigningKey {
        SigningKey::from_bytes(&[100 + n as u8; 32])
    }

    fn player_public(&self, n: usize) -> BytesN<32> {
        BytesN::from_array(&self.env, self.player_key(n).verifying_key().as_bytes())
    }

    fn player(&self, n: usize) -> BytesN<32> {
        if n == CONTRACT {
            return self.id(99);
        }
        session_address(&self.env, &self.player_public(n))
    }

    fn put(&self, operator: u32, n: usize, amount: i128) {
        let player = self.player(n);
        self.hub
            .deposit(&self.alice, &operator, &self.token, &player, &amount);
    }

    fn due(&self, operator: u32, n: usize) -> i128 {
        self.hub
            .account(&operator, &self.token, &self.player(n))
            .due()
    }

    fn results(&self, operator: u32, number: u64, results: &[(usize, i128)]) -> Results {
        let mut players = vec![&self.env];
        for (n, result) in results {
            players.push_back(PlayerResult {
                player: self.player(*n),
                result: *result,
            });
        }
        Results {
            domain: Symbol::new(&self.env, "flyby_results_v1"),
            network: self.env.ledger().network_id(),
            hub: self.hub.address.clone(),
            operator,
            number,
            block: 7,
            state: Some(BytesN::from_array(&self.env, &[9; 32])),
            tokens: vec![
                &self.env,
                TokenResults {
                    token: self.token.clone(),
                    players,
                },
            ],
        }
    }

    fn post_with(&self, m: &Results, s: &Vec<Signature>) -> Result<(), Option<Error>> {
        self.hub
            .try_post_results(&m.operator, &m.number, &m.block, &m.state, &m.tokens, s)
            .map(|v| v.unwrap())
            .map_err(|e| e.ok())
    }

    fn post(&self, op: u32, number: u64, results: &[(usize, i128)]) -> Result<(), Option<Error>> {
        let m = self.results(op, number, results);
        self.post_with(&m, &self.sign(&[0], m.clone().to_xdr(&self.env)))
    }

    fn cash_out_of(&self, op: u32, n: usize, to: &Address, total: i128) -> CashOut {
        CashOut {
            player: self.player(n),
            ..self.cash_out(op, 0, to, total)
        }
    }

    fn pay_player(
        &self,
        op: u32,
        n: usize,
        to: &Address,
        total: i128,
    ) -> Result<i128, Option<Error>> {
        self.pay_signed(&self.cash_out_of(op, n, to, total))
    }

    fn leaving(&self, operator: u32, n: usize, to: &Address) -> Leave {
        Leave {
            domain: Symbol::new(&self.env, "flyby_leave_v1"),
            network: self.env.ledger().network_id(),
            hub: self.hub.address.clone(),
            operator,
            token: self.token.clone(),
            player: self.player(n),
            to: to.clone(),
        }
    }

    fn leave_with(&self, n: usize, signed: &Leave, m: &Leave) -> Result<i128, Option<Error>> {
        let bytes: std::vec::Vec<u8> = signed.clone().to_xdr(&self.env).iter().collect();
        let signature = self.player_key(n).sign(&bytes).to_bytes();
        self.hub
            .try_leave(
                &m.operator,
                &m.token,
                &self.player_public(n),
                &m.to,
                &BytesN::from_array(&self.env, &signature),
            )
            .map(|v| v.unwrap())
            .map_err(|e| e.ok())
    }

    fn leave(&self, operator: u32, n: usize, to: &Address) -> Result<i128, Option<Error>> {
        let m = self.leaving(operator, n, to);
        self.leave_with(n, &m, &m)
    }

    fn close(&self, operator: u32) {
        self.hub.request_closing(&operator);
        self.wait(DAY);
        self.hub.close(&operator);
    }

    /// Each has zero or more, and all of them together have what the hub still holds.
    fn check_books(&self, operator: u32) {
        let pool = self.hub.pool(&operator, &self.token);
        let dues = [0, 1, 2, 3, 4, CONTRACT].map(|n| self.due(operator, n));
        assert!(dues.iter().all(|due| *due >= 0), "{dues:?}");
        let won: i128 = self.env.as_contract(&self.hub.address, || {
            let key = Key::Won(operator, self.token.clone());
            self.env.storage().persistent().get(&key).unwrap_or(0)
        });
        assert!(won <= 0);
        let all = dues.iter().sum::<i128>() - won;
        assert_eq!(all, pool.deposited - pool.paid);
    }
}

#[test]
fn nobody_is_paid_more_than_they_hold() {
    let w = world();
    let op = w.operator(1, 1);
    let to = Address::generate(&w.env);
    let not_counted = Err(Some(Error::NotCounted));
    w.put(op, 0, 100);
    w.put(op, 1, 100);
    assert_eq!(w.pay_player(op, 0, &to, 101), not_counted);
    // The same however many places it goes to.
    assert_eq!(w.pay_player(op, 0, &to, 60), Ok(60));
    assert_eq!(w.pay_player(op, 0, &w.alice, 41), not_counted);
    // What they won counts once it is posted, and so does what they lost.
    assert_eq!(w.pay_player(op, 1, &to, 130), not_counted);
    assert_eq!(w.post(op, 1, &[(0, -30), (1, 30)]), Ok(()));
    assert_eq!(w.pay_player(op, 0, &to, 71), not_counted);
    assert_eq!(w.pay_player(op, 1, &to, 130), Ok(130));
    assert_eq!(w.pay_player(op, 0, &to, 70), Ok(10));
    assert_eq!(w.balance(&w.hub.address), 0);
}

/// Posted results never add up to more than was lost, so only a mistake of the hub itself could count too much for anyone.
#[test]
fn even_a_wrong_account_takes_nothing_from_another_operators_players() {
    let w = world();
    let (op, other) = (w.operator(1, 1), w.operator(1, 1));
    let (to, home) = (Address::generate(&w.env), Address::generate(&w.env));
    w.put(op, 0, 100);
    w.put(other, 2, 900);
    assert_eq!(w.pay_player(op, 0, &to, 40), Ok(40));
    w.env.as_contract(&w.hub.address, || {
        let wrong = Account {
            result: 80,
            ..Default::default()
        };
        save(
            &w.env,
            &Key::Account(op, w.token.clone(), w.player(1)),
            &wrong,
        );
    });
    w.close(op);
    assert_eq!(w.leave(op, 1, &to), Err(Some(Error::Underfunded)));
    assert_eq!(w.balance(&w.hub.address), 960);
    assert_eq!(w.leave(op, 0, &to), Ok(60));
    assert_eq!(w.pay_player(other, 2, &home, 900), Ok(900));
}

#[test]
fn a_cash_out_and_the_way_out_never_pay_the_same_twice() {
    let w = world();
    let op = w.operator(1, 1);
    let (cash, home) = (Address::generate(&w.env), Address::generate(&w.env));
    w.put(op, 0, 100);
    w.put(op, 1, 100);
    assert_eq!(w.pay_player(op, 0, &cash, 30), Ok(30));
    w.close(op);
    // Signed by the operator before it went silent, and sent only now.
    assert_eq!(w.pay_player(op, 0, &cash, 50), Ok(20));
    assert_eq!(w.leave(op, 0, &home), Ok(50));
    assert_eq!(w.leave(op, 0, &home), Err(Some(Error::NothingDue)));
    assert_eq!(w.leave(op, 0, &cash), Err(Some(Error::NothingDue)));
    assert_eq!(
        w.pay_player(op, 0, &cash, 100),
        Err(Some(Error::NotCounted))
    );
    assert_eq!((w.balance(&cash), w.balance(&home)), (50, 50));
    assert_eq!(w.leave(op, 1, &home), Ok(100));
    assert_eq!(w.balance(&w.hub.address), 0);
}

#[test]
fn old_results_are_refused_after_newer_ones_and_after_a_payment() {
    let w = world();
    let op = w.operator(1, 1);
    let to = Address::generate(&w.env);
    w.put(op, 0, 100);
    w.put(op, 1, 100);
    let old = w.results(op, 1, &[(1, -50), (0, 50)]);
    let signed = w.sign(&[0], old.clone().to_xdr(&w.env));
    assert_eq!(w.post_with(&old, &signed), Ok(()));
    assert_eq!(w.post_with(&old, &signed), Err(Some(Error::WrongNumber)));
    assert_eq!(w.post(op, 2, &[(0, -50), (1, 50)]), Ok(()));
    assert_eq!(w.post_with(&old, &signed), Err(Some(Error::WrongNumber)));
    // Nor can one use up the numbers that later ones need.
    assert_eq!(w.post(op, 4, &[]), Err(Some(Error::WrongNumber)));
    assert_eq!(w.post(op, u64::MAX, &[]), Err(Some(Error::WrongNumber)));
    assert_eq!((w.due(op, 0), w.due(op, 1)), (50, 150));
    // Nor name another block or state under the same signature.
    let next = w.results(op, 3, &[]);
    let signed = w.sign(&[0], next.clone().to_xdr(&w.env));
    let (block, state) = (next.block + 1, Some(w.id(8)));
    let other_block = Results {
        block,
        ..next.clone()
    };
    let other_state = Results {
        state,
        ..next.clone()
    };
    let no_state = Results {
        state: None,
        ..next
    };
    assert!(w.post_with(&other_block, &signed).is_err());
    assert!(w.post_with(&other_state, &signed).is_err());
    assert!(w.post_with(&no_state, &signed).is_err());
    // Nobody can be said to have lost what was paid to them already.
    assert_eq!(w.pay_player(op, 1, &to, 150), Ok(150));
    let overdrawn = Err(Some(Error::Overdrawn));
    assert_eq!(w.post(op, 3, &[(1, 49), (0, -49)]), overdrawn);
    assert_eq!((w.due(op, 0), w.due(op, 1)), (50, 0));
    w.check_books(op);
}

#[test]
fn all_that_is_won_was_lost_by_somebody() {
    let w = world();
    let op = w.operator(1, 1);
    w.put(op, 0, 100);
    w.put(op, 1, 100);
    let unbalanced = Err(Some(Error::Unbalanced));
    assert_eq!(w.post(op, 1, &[(0, 1)]), unbalanced);
    assert_eq!(w.post(op, 1, &[(0, 51), (1, -50)]), unbalanced);
    assert_eq!(
        w.post(op, 1, &[(1, -101), (0, 101)]),
        Err(Some(Error::Overdrawn))
    );
    // Of many players the losers may come first and the winners with the next results.
    assert_eq!(w.post(op, 1, &[(1, -50)]), Ok(()));
    assert_eq!(w.post(op, 2, &[(0, 50)]), Ok(()));
    // Said twice in one, the last counts.
    assert_eq!(w.post(op, 3, &[(0, 10), (1, -40), (0, 40)]), Ok(()));
    assert_eq!((w.due(op, 0), w.due(op, 1)), (140, 60));
    w.check_books(op);
}

#[test]
fn an_operator_that_answers_cannot_be_closed() {
    let w = world();
    let op = w.operator(1, 1);
    let early = Err(Ok(Error::TooEarly));
    w.put(op, 0, 100);
    assert_eq!(w.hub.try_close(&op), early);
    for number in 1..4 {
        let from = w.hub.request_closing(&op);
        assert_eq!(from, w.env.ledger().sequence() + DAY);
        w.wait(DAY - 1);
        // Asking again brings nothing forward and puts nothing off.
        assert_eq!(w.hub.request_closing(&op), from);
        assert_eq!(w.hub.try_close(&op), early);
        // Results of nobody are enough, also at the last moment.
        w.wait(1);
        let m = Results {
            tokens: vec![&w.env],
            ..w.results(op, number, &[])
        };
        let signed = w.sign(&[0], m.clone().to_xdr(&w.env));
        assert_eq!(w.post_with(&m, &signed), Ok(()));
        assert_eq!(w.hub.try_close(&op), early);
        assert_eq!(w.leave(op, 0, &w.alice), Err(Some(Error::NotClosed)));
    }
    assert!(w.hub.try_request_closing(&77).is_err());
}

#[test]
fn a_closed_operator_takes_in_nothing_and_changes_no_results() {
    let w = world();
    let op = w.operator(1, 1);
    let d = w.delegate(op);
    w.put(op, 0, 100);
    w.close(op);
    let closed = Error::Closed;
    assert_eq!(w.deposit(op, 7, 1), Err(Some(closed)));
    assert_eq!(w.post(op, 9, &[]), Err(Some(closed)));
    assert_eq!(w.hub.try_request_closing(&op), Err(Ok(closed)));
    assert_eq!(w.hub.try_close(&op), Err(Ok(closed)));
    // Nor does it change a record any more, or bring one home.
    assert_eq!(w.send_one(op, w.commit(d, 1, 5, true)), Err(Some(closed)));
    assert_eq!(w.send_one(op, w.commit(d, 1, 5, false)), Err(Some(closed)));
    assert!(w
        .hub
        .try_delegate(
            &w.alice,
            &w.id(1).into(),
            &w.count_bytes(1),
            &op,
            &w.id(9),
            &w.count_bytes(1)
        )
        .is_err());
    assert_eq!(w.leave(op, 0, &w.alice), Ok(100));
}

#[test]
fn a_record_comes_home_from_a_closed_operator() {
    let w = world();
    let op = w.operator(1, 1);
    let d = w.delegate(op);
    assert_eq!(w.send_one(op, w.commit(d, 1, 5, false)), Ok(()));
    w.close(op);
    let from = w.counter.request_undelegation(&w.alice);
    assert!(w.counter.try_rollback(&w.alice).is_err());
    w.wait(from - w.env.ledger().sequence());
    w.counter.rollback(&w.alice);
    assert_eq!(w.counter.count(&w.alice), 5);
}

#[test]
fn what_a_contract_holds_waits_for_the_operators_signature() {
    let w = world();
    let op = w.operator(1, 1);
    let seller = Address::generate(&w.env);
    w.put(op, 0, 100);
    w.put(op, 1, 100);
    // A stake of 40 in a session contract, of which it sent 25 to a seller on Stellar.
    assert_eq!(w.post(op, 1, &[(0, -40), (CONTRACT, 40)]), Ok(()));
    w.close(op);
    assert_eq!(w.leave(op, 0, &w.alice), Ok(60));
    assert_eq!(w.leave(op, 1, &w.alice), Ok(100));
    // No key opens a contract's address, so nobody takes it, and nobody else's is short.
    assert_eq!((w.due(op, CONTRACT), w.balance(&w.hub.address)), (40, 40));
    assert_eq!(w.pay_player(op, CONTRACT, &seller, 25), Ok(25));
    assert_eq!(w.balance(&w.hub.address), 15);
}

#[test]
fn a_new_player_leaves_without_the_operator_ever_counting_them() {
    let w = world();
    let op = w.operator(1, 1);
    w.put(op, 0, 100);
    w.close(op);
    let to = Address::generate(&w.env);
    assert_eq!(w.leave(op, 0, &to), Ok(100));
    assert_eq!(w.balance(&to), 100);
}

#[test]
fn pay_that_a_stellar_address_earned_goes_to_it_and_nowhere_else() {
    let w = world();
    let op = w.operator(1, 1);
    let (payer, worker) = (w.player(0), Address::generate(&w.env));
    w.put(op, 0, 100);
    let mut m = w.results(op, 1, &[(0, -30), (1, 0)]);
    let mut tokens = m.tokens.get(0).unwrap();
    let player = stand_in(&w.env, &worker);
    assert_ne!(player, payer);
    tokens.players.set(1, PlayerResult { player, result: 30 });
    m.tokens.set(0, tokens);
    let signed = w.sign(&[0], m.clone().to_xdr(&w.env));
    assert_eq!(w.post_with(&m, &signed), Ok(()));
    let leave_to = |to: &Address| w.hub.try_leave_to(&op, &w.token, to);
    assert_eq!(leave_to(&worker), Err(Ok(Error::NotClosed)));
    w.close(op);
    let nothing = Err(Ok(Error::NothingDue));
    assert_eq!(leave_to(&w.alice), nothing);
    assert_eq!(leave_to(&worker), Ok(Ok(30)));
    assert_eq!(leave_to(&worker), nothing);
    assert_eq!((w.balance(&worker), w.balance(&w.hub.address)), (30, 70));
}

#[test]
fn a_player_signs_what_the_sdk_writes() {
    // The same as in the test of `leaveMessage`.
    let env = Env::default();
    let address = |text| Address::from_str(&env, text);
    let passphrase = Bytes::from_slice(&env, b"Test SDF Network ; September 2015");
    let message = Leave {
        domain: Symbol::new(&env, "flyby_leave_v1"),
        network: env.crypto().sha256(&passphrase).to_bytes(),
        hub: address("CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526"),
        operator: 5,
        token: address("CABAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAFNSZ"),
        player: BytesN::from_array(&env, &[3; 32]),
        to: address("GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI"),
    };
    let made = env.crypto().sha256(&message.to_xdr(&env)).to_array();
    let made: std::string::String = made.iter().map(|b| std::format!("{b:02x}")).collect();
    assert_eq!(
        made,
        "869050e72a54f2c6ad077fbe64160c7a99b456a9292250e30421c1b0c00fc1a7"
    );
}

#[test]
fn a_session_names_a_stellar_address_the_same_way() {
    // The same two as in the test of `StellarAddress::stand_in`: all bytes of both are 7.
    let env = Env::default();
    for (address, name) in [
        (
            "GADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOZPI",
            "fc927bb4a3e5419fc49658671bc16aef7b3f777a081882cc88bf3e90fd253f8f",
        ),
        (
            "CADQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQOBYHA4DQP5KR",
            "959ff8749a37737d967b850744346a5cedef2528e57ce91b1d50d5af7267fedf",
        ),
    ] {
        let made = stand_in(&env, &Address::from_str(&env, address)).to_array();
        let made: std::string::String = made.iter().map(|b| std::format!("{b:02x}")).collect();
        assert_eq!(made, name);
    }
}

#[test]
fn only_the_players_key_says_where_their_money_goes() {
    let w = world();
    let (op, other) = (w.operator(1, 1), w.operator(1, 1));
    w.put(op, 0, 100);
    w.put(op, 1, 100);
    w.put(other, 0, 100);
    w.close(op);
    let m = w.leaving(op, 0, &w.alice);
    let changes: [fn(&World, &mut Leave); 7] = [
        |w, m| m.domain = Symbol::new(&w.env, "flyby_cash_out_v1"),
        |w, m| m.network = w.id(0xee),
        |w, m| m.hub = w.counter.address.clone(),
        |_, m| m.operator += 1,
        |w, m| m.token = w.counter.address.clone(),
        |w, m| m.player = w.player(1),
        |w, m| m.to = w.counter.address.clone(),
    ];
    for change in changes {
        let mut signed = m.clone();
        change(&w, &mut signed);
        assert_eq!(w.leave_with(0, &signed, &m), Err(None));
    }
    // Another player's key gets that player's money only, and another operator is open.
    assert_eq!(w.leave(op, 3, &w.alice), Err(Some(Error::NothingDue)));
    assert_eq!(w.leave(other, 0, &w.alice), Err(Some(Error::NotClosed)));
    assert_eq!(w.leave_with(0, &m, &m), Ok(100));
    assert_eq!(w.due(op, 1), 100);
}

#[test]
fn results_need_the_operator_and_enough_of_its_council() {
    let w = world();
    let op = w.operator(4, 4);
    w.put(op, 0, 100);
    let m = w.results(op, 1, &[(0, -10)]);
    let sign = |by: &[usize]| w.sign(by, m.clone().to_xdr(&w.env));
    let few = Err(Some(Error::NotEnoughSignatures));
    assert_eq!(w.post_with(&m, &sign(&[0, 1, 2])), few);
    assert!(w.post_with(&m, &sign(&[1, 1, 2, 3])).is_err());
    let changes: [fn(&World, &mut Results); 6] = [
        |w, m| m.domain = Symbol::new(&w.env, "flyby_bundle_v1"),
        |w, m| m.network = w.id(0xee),
        |w, m| m.hub = w.counter.address.clone(),
        |_, m| m.operator += 1,
        |_, m| m.number += 1,
        |w, m| m.tokens = w.results(1, 1, &[(0, -11)]).tokens,
    ];
    for change in changes {
        let mut signed = m.clone();
        change(&w, &mut signed);
        let signatures = w.sign(&[0, 1, 2, 3], signed.to_xdr(&w.env));
        assert_eq!(w.post_with(&m, &signatures), Err(None));
    }
    assert_eq!(w.post_with(&m, &sign(&[0, 1, 2, 3])), Ok(()));
}

/// Made with `playerOf` of the SDK, for the seed of 32 sevens.
#[test]
fn a_session_address_is_what_the_engine_makes_of_a_key() {
    let w = world();
    let key = SigningKey::from_bytes(&[7; 32]);
    let public = BytesN::from_array(&w.env, key.verifying_key().as_bytes());
    let address = [
        0x9b, 0x94, 0x6e, 0x2a, 0x8f, 0x8a, 0x28, 0x14, 0xf8, 0x81, 0xfd, 0x95, 0xf0, 0xc7, 0x3b,
        0x36, 0xd8, 0xab, 0x81, 0x7f, 0x99, 0x64, 0xf2, 0x4a, 0xee, 0x25, 0xca, 0x80, 0x7f, 0xfb,
        0xd0, 0x76,
    ];
    assert_eq!(session_address(&w.env, &public).to_array(), address);
}

/// The same numbers each time for one seed.
fn dice(seed: u64) -> impl FnMut(u64) -> usize {
    let mut state = seed.wrapping_mul(0x9e37_79b9_7f4a_7c15) | 1;
    move |sides| {
        state ^= state << 13;
        state ^= state >> 7;
        state ^= state << 17;
        (state % sides) as usize
    }
}

const ALL: [usize; 6] = [0, 1, 2, 3, 4, CONTRACT];

/// A session beside the hub: deposits arrive there later, players and a contract win from each
/// other and cash out, and the operator posts results, pays, and at some point falls silent.
#[test]
fn an_honest_operator_is_never_stuck_and_everyone_leaves_with_what_it_last_said() {
    for seed in 0..40 {
        let w = world();
        let (op, other) = (w.operator(1, 1), w.operator(1, 1));
        w.put(other, 0, 500);
        let mut dice = dice(seed);
        let payees = ALL.map(|_| Address::generate(&w.env));
        let homes = ALL.map(|_| Address::generate(&w.env));
        // By place in ALL: deposited on Stellar, not yet on the session, there, sent out, won.
        let (mut put, mut coming, mut has) = ([0i128; 6], [0i128; 6], [0i128; 6]);
        let (mut out, mut won, mut said) = ([0i128; 6], [0i128; 6], [0i128; 6]);
        let mut posts = 0;
        for _ in 1..80 {
            let (a, b) = (dice(6), dice(6));
            let some = dice(has[a] as u64 + 1) as i128;
            match dice(6) {
                0 if a < 5 => {
                    let amount = 1 + dice(60) as i128;
                    if put.iter().sum::<i128>() + amount <= 1000 {
                        w.put(op, a, amount);
                        put[a] += amount;
                        coming[a] += amount;
                    }
                }
                1 => has[a] += core::mem::take(&mut coming[a]),
                2 | 3 => {
                    has[a] -= some;
                    has[b] += some;
                    won[a] -= some;
                    won[b] += some;
                }
                4 => {
                    has[a] -= some;
                    out[a] += some;
                    // It may be won and not posted. Then it waits.
                    let _ = w.pay_player(op, ALL[a], &payees[a], out[a]);
                }
                _ => {
                    said = won;
                    let all: std::vec::Vec<_> = ALL.into_iter().zip(won).collect();
                    posts += 1;
                    assert_eq!(w.post(op, posts, &all), Ok(()), "seed {seed}");
                    for i in 0..6 {
                        let _ = w.pay_player(op, ALL[i], &payees[i], out[i]);
                        assert_eq!(w.balance(&payees[i]), out[i], "seed {seed}");
                    }
                }
            }
            w.check_books(op);
        }
        w.close(op);
        for turn in 0..5 {
            let i = (turn + seed as usize) % 5;
            let _ = w.leave(op, i, &homes[i]);
            let got = w.balance(&payees[i]) + w.balance(&homes[i]);
            assert_eq!(got, put[i] + said[i], "seed {seed}");
        }
        // What stays is what the contract has.
        let stays = w.due(op, CONTRACT);
        assert_eq!(stays, said[5] - w.balance(&payees[5]));
        assert_eq!(w.balance(&w.hub.address), 500 + stays, "seed {seed}");
    }
}

#[test]
fn whatever_an_operator_signs_everyone_can_leave_with_what_the_hub_counts() {
    let mut taken = [0; 3];
    for seed in 0..40 {
        let w = world();
        let (op, other) = (w.operator(1, 1), w.operator(1, 1));
        w.put(other, 0, 500);
        let mut dice = dice(seed);
        let to = Address::generate(&w.env);
        for step in 0..60 {
            let (a, b) = (ALL[dice(6)], ALL[dice(6)]);
            let mut any = |most: u64| dice(2 * most + 1) as i128 - most as i128;
            let (x, y) = (any(90), any(90));
            match step % 3 {
                0 if x > 0 && w.hub.pool(&op, &w.token).deposited + x <= 1000 => w.put(op, a, x),
                1 => {
                    let results = [(a, x), (b, -x), (CONTRACT, y)];
                    taken[0] += w.post(op, w.hub.standing(&op).number + 1, &results).is_ok() as i32;
                }
                2 => taken[1] += w.pay_player(op, a, &to, x.abs() + y.abs()).is_ok() as i32,
                _ => {}
            }
            w.check_books(op);
        }
        w.close(op);
        for n in 0..5 {
            let due = w.due(op, n);
            let home = Address::generate(&w.env);
            let expected = if due > 0 {
                Ok(due)
            } else {
                Err(Some(Error::NothingDue))
            };
            assert_eq!(w.leave(op, n, &home), expected, "seed {seed}");
            taken[2] += (due > 0) as i32;
        }
        assert_eq!(w.due(other, 0), 500);
        assert!(w.balance(&w.hub.address) >= 500);
    }
    // Or it would show nothing.
    assert!(taken.iter().all(|n| *n > 40), "{taken:?}");
}
