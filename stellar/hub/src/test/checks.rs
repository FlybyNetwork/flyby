//! Commits that the app itself has to allow.
use super::*;
use flyby_stellar::HubClient;

/// An app that breaks in many ways. A record is one byte, which may only grow.
#[contract]
struct Grows;

/// The hub takes it, and the app fails as it is told of it.
const ASIDE: u8 = 253;
const PANICS: u8 = 254;
const NEVER_ENDS: u8 = 255;

#[contractimpl]
impl Grows {
    pub fn lend(env: Env, hub: Address, operator: u32, name: Bytes, checked: bool) -> u64 {
        let hub = HubClient::new(&env, &hub);
        let app = env.current_contract_address();
        let none = Bytes::new(&env);
        let state = Bytes::from_array(&env, &[5]);
        let engine_app = BytesN::from_array(&env, &[9; 32]);
        if checked {
            hub.delegate_checked(&app, &name, &state, &operator, &engine_app, &none)
        } else {
            hub.delegate(&app, &name, &state, &operator, &engine_app, &none)
        }
    }

    pub fn ask_back(env: Env, hub: Address, name: Bytes) -> u32 {
        HubClient::new(&env, &hub).request_undelegation(&env.current_contract_address(), &name)
    }

    pub fn take_back(env: Env, hub: Address, name: Bytes) -> Bytes {
        HubClient::new(&env, &hub).rollback(&env.current_contract_address(), &name)
    }

    pub fn flyby_check(env: Env, _key: Bytes, old: Bytes, new: Bytes) -> Result<(), Error> {
        env.storage().instance().set(&0, &old);
        match new.get(0) {
            Some(PANICS) => panic!(),
            Some(NEVER_ENDS) => loop {
                env.crypto().sha256(&new);
            },
            byte if byte > old.get(0) => Ok(()),
            _ => Err(Error::BadAmount),
        }
    }

    pub fn flyby_undelegate(env: Env, _key: Bytes, state: Bytes) {
        env.storage().instance().set(&1, &state);
    }

    pub fn flyby_action(env: Env, _app: Address, data: Bytes) {
        assert_ne!(data.get(0), Some(ASIDE));
        env.storage().instance().set(&2, &data);
    }

    /// What the check, the release and the action were last called with.
    pub fn noted(env: Env) -> (Option<Bytes>, Option<Bytes>, Option<Bytes>) {
        let noted = |what: i32| env.storage().instance().get(&what);
        (noted(0), noted(1), noted(2))
    }
}

/// Promises a check that it does not have.
#[contract]
struct Forgot;

#[contractimpl]
impl Forgot {
    pub fn flyby_undelegate(_env: Env, _key: Bytes, _state: Bytes) {}
}

impl World {
    fn grows(&self) -> GrowsClient<'static> {
        GrowsClient::new(&self.env, &self.env.register(Grows, ()))
    }

    fn byte(&self, n: u8) -> Bytes {
        Bytes::from_array(&self.env, &[n])
    }

    fn step(&self, name: u8, delegation: u64, after: u64, state: u8, release: bool) -> Commit {
        Commit {
            key: self.byte(name),
            delegation,
            after,
            number: after + 1,
            state: self.byte(state),
            release,
        }
    }

    /// Sends commits of `app`, with an action that has the state of the first.
    fn grow(
        &self,
        operator: u32,
        app: &GrowsClient,
        commits: Vec<Commit>,
    ) -> Result<(), Option<Error>> {
        let first = commits.first_unchecked();
        let action = self.action(first.number, &app.address, first.state);
        let bundle = Bundle {
            app: app.address.clone(),
            ..self.bundle(operator, commits, vec![&self.env, action])
        };
        self.send(&bundle)
    }
}

#[test]
fn a_commit_that_the_app_refuses_changes_nothing() {
    let w = world();
    let (op, app) = (w.operator(1, 1), w.grows());
    let id = app.lend(&w.hub.address, &op, &w.byte(1), &true);
    let on_hub = || {
        let record = w.hub.record(&app.address, &w.byte(1));
        (record, w.hub.held(&op, &app.address))
    };
    let send = |after, state, release| {
        w.grow(op, &app, vec![&w.env, w.step(1, id, after, state, release)])
    };
    let before = on_hub();
    for bad in [4, 0, PANICS] {
        for release in [false, true] {
            assert_eq!(send(0, bad, release), Err(Some(Error::Refused)));
            assert_eq!(on_hub(), before);
            assert_eq!(app.noted(), (None, None, None));
        }
    }
    assert_eq!(send(0, 6, false), Ok(()));
    assert_eq!(send(1, 5, false), Err(Some(Error::Refused)));
    // The operator cannot get around it by skipping numbers or by taking the record home.
    assert_eq!(send(1, 5, true), Err(Some(Error::Refused)));
    assert_eq!(app.noted(), (Some(w.byte(5)), None, Some(w.byte(6))));
    assert_eq!(send(1, 7, true), Ok(()));
    assert_eq!(
        app.noted(),
        (Some(w.byte(6)), Some(w.byte(7)), Some(w.byte(7)))
    );
}

/// It cannot be caught, so nothing of the transaction counts. That one is only its own app's.
#[test]
#[should_panic(expected = "Error(Budget, ExceededLimit)")]
fn a_check_without_an_end_fails_at_what_a_transaction_may_cost() {
    let w = world();
    let (op, app) = (w.operator(1, 1), w.grows());
    let id = app.lend(&w.hub.address, &op, &w.byte(1), &true);
    let _ = w.grow(op, &app, vec![&w.env, w.step(1, id, 0, NEVER_ENDS, false)]);
}

#[test]
fn a_refused_commit_takes_its_own_bundle_with_it_and_no_other() {
    let w = world();
    let (op, app, other) = (w.operator(1, 1), w.grows(), w.grows());
    let [a, b] = [1, 2].map(|name| app.lend(&w.hub.address, &op, &w.byte(name), &true));
    let c = other.lend(&w.hub.address, &op, &w.byte(1), &true);
    let commits = |of: &GrowsClient, name| {
        let record = w.hub.record(&of.address, &w.byte(name));
        record.unwrap().commits
    };
    let good = w.step(1, a, 0, 6, false);
    let both = vec![&w.env, good.clone(), w.step(2, b, 0, 4, false)];
    assert_eq!(w.grow(op, &app, both), Err(Some(Error::Refused)));
    assert_eq!((commits(&app, 1), commits(&app, 2)), (0, 0));
    assert_eq!(w.grow(op, &app, vec![&w.env, good]), Ok(()));
    let elsewhere = vec![&w.env, w.step(1, c, 0, 6, false)];
    assert_eq!(w.grow(op, &other, elsewhere), Ok(()));
    assert_eq!(
        (commits(&app, 1), commits(&app, 2), commits(&other, 1)),
        (1, 0, 1)
    );
}

#[test]
fn whether_a_record_is_checked_is_settled_when_it_is_lent() {
    let w = world();
    let (op, app) = (w.operator(1, 1), w.grows());
    let free = app.lend(&w.hub.address, &op, &w.byte(1), &false);
    let bound = app.lend(&w.hub.address, &op, &w.byte(2), &true);
    let checked = |name| w.hub.checked(&app.address, &w.byte(name));
    assert_eq!((checked(1), checked(2), checked(3)), (false, true, false));
    // A commit and a request leave it as it is, and lending the record again is refused.
    assert_eq!(
        w.grow(op, &app, vec![&w.env, w.step(2, bound, 0, 6, false)]),
        Ok(())
    );
    app.ask_back(&w.hub.address, &w.byte(2));
    for name in [1, 2] {
        let again = app.try_lend(&w.hub.address, &op, &w.byte(name), &(name == 1));
        assert!(again.is_err());
    }
    assert_eq!((checked(1), checked(2)), (false, true));
    let bad = vec![&w.env, w.step(2, bound, 1, 5, false)];
    assert_eq!(w.grow(op, &app, bad), Err(Some(Error::Refused)));
    let any = vec![&w.env, w.step(1, free, 0, PANICS, false)];
    assert_eq!(w.grow(op, &app, any), Ok(()));
}

#[test]
fn a_take_back_brings_the_last_state_that_passed_and_asks_no_check() {
    let w = world();
    let (op, app) = (w.operator(1, 1), w.grows());
    let id = app.lend(&w.hub.address, &op, &w.byte(1), &true);
    let send = |after, state, release| {
        w.grow(op, &app, vec![&w.env, w.step(1, id, after, state, release)])
    };
    assert_eq!(send(0, 6, false), Ok(()));
    let from = app.ask_back(&w.hub.address, &w.byte(1));
    assert_eq!(send(1, 5, true), Err(Some(Error::Refused)));
    w.env.ledger().set_sequence_number(from);
    assert_eq!(app.take_back(&w.hub.address, &w.byte(1)), w.byte(6));
    assert_eq!(w.hub.held(&op, &app.address).records, 0);
}

#[test]
fn an_app_without_the_check_it_promised_gets_no_commit_and_its_record_back() {
    let w = world();
    let op = w.operator(1, 1);
    let app = w.env.register(Forgot, ());
    let (key, state) = (w.alice.clone().to_xdr(&w.env), w.byte(5));
    let none = Bytes::new(&w.env);
    let id = w
        .hub
        .delegate_checked(&app, &key, &state, &op, &w.id(9), &none);
    let bundle = Bundle {
        app: app.clone(),
        ..w.bundle(op, vec![&w.env, w.commit(id, 1, 5, false)], vec![&w.env])
    };
    assert_eq!(w.send(&bundle), Err(Some(Error::Refused)));
    let from = w.hub.request_undelegation(&app, &key);
    w.env.ledger().set_sequence_number(from);
    assert_eq!(w.hub.rollback(&app, &key), state);
}

#[test]
fn an_action_alone_leaves_a_checked_record_as_it_was() {
    let w = world();
    let (op, app) = (w.operator(1, 1), w.grows());
    app.lend(&w.hub.address, &op, &w.byte(1), &true);
    let before = w.hub.record(&app.address, &w.byte(1));
    let action = w.action(1, &app.address, w.byte(4));
    let bundle = Bundle {
        app: app.address.clone(),
        ..w.bundle(op, vec![&w.env], vec![&w.env, action])
    };
    assert_eq!(w.send(&bundle), Ok(()));
    assert_eq!(w.hub.record(&app.address, &w.byte(1)), before);
}

#[test]
fn a_state_that_stays_the_same_always_passes() {
    let w = world();
    let op = w.operator(1, 1);
    let app = w.env.register(Forgot, ());
    let (key, state) = (w.alice.clone().to_xdr(&w.env), w.count_bytes(5));
    let none = Bytes::new(&w.env);
    let id = w
        .hub
        .delegate_checked(&app, &key, &state, &op, &w.id(9), &none);
    let bundle = Bundle {
        app: app.clone(),
        ..w.bundle(op, vec![&w.env, w.commit(id, 1, 5, true)], vec![&w.env])
    };
    assert_eq!(w.send(&bundle), Ok(()));
    assert_eq!(w.hub.record(&app, &key), None);
}

#[test]
fn what_an_app_leaves_aside_or_refuses_stops_no_payout_and_nobodys_way_out() {
    let w = world();
    let (op, app, other) = (w.operator(1, 1), w.grows(), w.grows());
    let [a, b] = [&app, &other].map(|of| of.lend(&w.hub.address, &op, &w.byte(1), &true));
    let (cash, home) = (Address::generate(&w.env), Address::generate(&w.env));
    w.put(op, 0, 600);
    w.put(op, 1, 400);
    let send = |of: &GrowsClient, id, after, state| {
        w.grow(op, of, vec![&w.env, w.step(1, id, after, state, false)])
    };
    assert_eq!(send(&app, a, 0, ASIDE), Ok(()));
    assert_eq!(app.noted().2, None);
    assert_eq!(send(&app, a, 1, 6), Err(Some(Error::Refused)));

    assert_eq!(send(&other, b, 0, 6), Ok(()));
    assert_eq!(w.pay_player(op, 0, &cash, 100), Ok(100));
    assert_eq!(w.post(op, 1, &[(0, -40), (1, 40)]), Ok(()));
    w.close(op);
    assert_eq!(w.leave(op, 0, &home), Ok(460));
    assert_eq!(w.leave(op, 1, &home), Ok(440));
}
