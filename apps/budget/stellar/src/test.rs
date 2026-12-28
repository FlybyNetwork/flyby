use super::*;
use flyby_hub::testutils::TestHub;
use soroban_sdk::testutils::{Address as _, Ledger as _};

struct World {
    chain: Env,
    hub: TestHub,
    from: BytesN<32>,
    budgets: BudgetsClient<'static>,
    owner: Address,
    agent: BytesN<32>,
}

fn world() -> World {
    let chain = Env::default();
    chain.mock_all_auths();
    let hub = TestHub::new(&chain);
    let admin = Address::generate(&chain);
    let budgets = chain.register(Budgets, (hub.hub.address.clone(), admin));
    let budgets = BudgetsClient::new(&chain, &budgets);
    budgets.set_session(&hub.operator, &BytesN::from_array(&chain, &[9; 32]));
    World {
        owner: Address::generate(&chain),
        agent: BytesN::from_array(&chain, &[3; 32]),
        from: BytesN::from_array(&chain, &[5; 32]),
        chain,
        hub,
        budgets,
    }
}

impl World {
    fn open(&self) -> u64 {
        self.budgets
            .open(&self.owner, &self.agent, &500, &60, &self.from)
    }

    fn finish(&self, id: u64, spent: i128) -> bool {
        let session = self.budgets.budget(&id).session;
        let (app, key) = (&self.budgets.address, &key(&self.chain, id));
        let state = Bytes::from_array(&self.chain, &spent.to_be_bytes());
        self.hub.commit(app, key, session, 1, &state, true, None)
    }
}

#[test]
fn what_was_spent_comes_home_once() {
    let w = world();
    let (first, second) = (w.open(), w.open());
    assert_eq!((first, second), (0, 1));
    assert!(w.finish(first, 420));
    let budget = w.budgets.budget(&first);
    assert_eq!((budget.over, budget.spent), (true, Some(420)));
    assert!(!w.finish(first, 1));
    assert!(!w.budgets.budget(&second).over);
}

#[test]
fn only_the_owner_opens_and_ends_a_budget() {
    let w = world();
    let id = w.open();
    assert_eq!(w.chain.auths()[0].0, w.owner);
    w.budgets.end(&id);
    assert_eq!(w.chain.auths()[0].0, w.owner);
    w.chain.set_auths(&[]);
    assert!(w.budgets.try_end(&id).is_err());
    assert!(w
        .budgets
        .try_open(&w.owner, &w.agent, &500, &60, &w.from)
        .is_err());
}

#[test]
fn a_silent_session_cannot_keep_a_budget_open() {
    let w = world();
    let id = w.open();
    let ready = w.budgets.end(&id);
    assert!(w.budgets.try_rollback(&id).is_err());
    w.chain.ledger().set_sequence_number(ready);
    w.budgets.rollback(&id);
    let budget = w.budgets.budget(&id);
    assert_eq!((budget.over, budget.spent), (true, None));
    assert!(!w.finish(id, 1));
}

#[test]
fn limits_have_to_make_sense() {
    let w = world();
    let open = |per_minute: i128, time: u64| {
        let opened = w
            .budgets
            .try_open(&w.owner, &w.agent, &per_minute, &time, &w.from);
        opened.err().map(|e| e.unwrap())
    };
    assert_eq!(open(0, 60), Some(Error::BadLimit));
    assert_eq!(open(MOST + 1, 60), Some(Error::BadLimit));
    assert_eq!(open(1, 0), Some(Error::BadTime));
    assert_eq!(open(1, u64::MAX), Some(Error::BadTime));
    // Longer than three days could outlast the session, and ten minutes of those are for the first money.
    assert_eq!(open(1, 258_601), Some(Error::BadTime));
    assert_eq!(open(MOST, LONGEST), None);
}
