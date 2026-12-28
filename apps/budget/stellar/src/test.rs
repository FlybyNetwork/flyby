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
    to: BytesN<32>,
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
        to: BytesN::from_array(&chain, &[4; 32]),
        from: BytesN::from_array(&chain, &[5; 32]),
        chain,
        hub,
        budgets,
    }
}

impl World {
    fn open(&self) -> u64 {
        self.open_as(&self.owner)
    }

    fn open_as(&self, owner: &Address) -> u64 {
        self.budgets
            .open(owner, &self.agent, &self.to, &500, &60, &5000, &self.from)
    }

    /// Opens one, ends it `after` so many seconds with `spent`, and says whether that broke its terms.
    fn breaks(
        &self,
        (per_minute, time, total): (i128, u64, i128),
        after: u64,
        spent: i128,
    ) -> bool {
        let id = self.budgets.open(
            &self.owner,
            &self.agent,
            &self.to,
            &per_minute,
            &time,
            &total,
            &self.from,
        );
        let now = self.chain.ledger().timestamp();
        self.chain.ledger().set_timestamp(now + after);
        assert!(self.finish(id, spent));
        let budget = self.budgets.budget(&self.owner, &id);
        assert_eq!((budget.over, budget.spent), (true, Some(spent)));
        budget.broke
    }

    fn finish(&self, id: u64, spent: i128) -> bool {
        let session = self.budgets.budget(&self.owner, &id).session;
        let (app, key) = (&self.budgets.address, &key(&self.chain, &self.owner, id));
        let state = Bytes::from_array(&self.chain, &spent.to_be_bytes());
        self.hub.commit(app, key, session, 1, &state, true, None)
    }

    /// Commits `state` without a release, then takes the budget back.
    fn roll_back(&self, state: &[u8]) -> Budget {
        let id = self.open();
        let session = self.budgets.budget(&self.owner, &id).session;
        let (app, key) = (&self.budgets.address, &key(&self.chain, &self.owner, id));
        let state = Bytes::from_slice(&self.chain, state);
        assert!(self.hub.commit(app, key, session, 1, &state, false, None));
        // The hub gives nothing back before its time, whatever the state is.
        let ready = self.budgets.end(&self.owner, &id);
        assert!(self.budgets.try_rollback(&self.owner, &id).is_err());
        self.chain.ledger().set_sequence_number(ready);
        self.budgets.rollback(&self.owner, &id);
        assert!(self.budgets.try_rollback(&self.owner, &id).is_err());
        assert!(!self.finish(id, 1));
        self.budgets.budget(&self.owner, &id)
    }
}

#[test]
fn what_was_spent_comes_home_once() {
    let w = world();
    let (first, second) = (w.open(), w.open());
    assert_eq!((first, second), (0, 1));
    assert!(w.finish(first, 420));
    let budget = w.budgets.budget(&w.owner, &first);
    assert_eq!((budget.over, budget.spent), (true, Some(420)));
    assert!(!w.finish(first, 1));
    assert!(!w.budgets.budget(&w.owner, &second).over);
}

#[test]
fn what_the_session_says_was_spent_is_held_against_the_signed_terms() {
    let w = world();
    // 500 at once and 500 more for each minute, however long after its end the session says so.
    for (time, most) in [(1, 508), (59, 991), (60, 1000), (61, 1008), (300, 3000)] {
        for after in [time, time + 5, time + 600, time + 86_400] {
            assert!(!w.breaks((500, time, 5000), after, most), "{time} {after}");
            assert!(
                w.breaks((500, time, 5000), after, most + 1),
                "{time} {after}"
            );
        }
    }
    // The total holds however slowly it was spent.
    assert!(!w.breaks((500, 3600, 700), 3600, 700));
    assert!(w.breaks((500, 3600, 700), 3600, 701));
    assert!(!w.breaks((500, 60, 700), 60, 0));
    for odd in [-1, i128::MIN, i128::MAX] {
        assert!(w.breaks((500, 60, 700), 60, odd));
    }
    let terms = (MOST, LONGEST, MOST);
    assert!(!w.breaks(terms, LONGEST, MOST));
    assert!(w.breaks(terms, LONGEST, MOST + 1));
}

#[test]
fn one_that_ends_early_had_less_time_give_or_take_two_minutes_between_the_clocks() {
    let w = world();
    let hour = (600, 3600, 60_000);
    // By the clock here it ran for no time at all, or a few seconds: the session's may be ahead.
    for after in [0, 5, 60, 600] {
        let most = 600 + 10 * (i128::from(after) + 120);
        assert!(!w.breaks(hour, after, 600 + 10 * i128::from(after)));
        assert!(!w.breaks(hour, after, most), "{after}");
        assert!(w.breaks(hour, after, most + 1), "{after}");
    }
    // The room for the clocks is never on top of the signed time.
    assert!(w.breaks((600, 60, 60_000), 60, 1201));
}

#[test]
fn one_that_broke_its_terms_keeps_no_other_from_coming_home() {
    let w = world();
    let (honest, another) = (w.open(), w.open());
    assert!(w.breaks((500, 60, 700), 60, 701));
    assert!(w.finish(honest, 420) && w.finish(another, 0));
    assert!(!w.budgets.budget(&w.owner, &honest).broke);
    // Nor does it lock itself in: what the session committed last counts also if the owner takes it back.
    let budget = w.roll_back(&5001_i128.to_be_bytes());
    assert_eq!((budget.spent, budget.broke), (Some(5001), true));
    let budget = w.roll_back(&[]);
    assert_eq!((budget.spent, budget.broke), (None, false));
}

#[test]
fn only_the_owner_opens_and_ends_a_budget() {
    let w = world();
    let id = w.open();
    assert_eq!(w.chain.auths()[0].0, w.owner);
    w.budgets.end(&w.owner, &id);
    assert_eq!(w.chain.auths()[0].0, w.owner);
    w.chain.set_auths(&[]);
    assert!(w.budgets.try_end(&w.owner, &id).is_err());
    assert!(w
        .budgets
        .try_open(&w.owner, &w.agent, &w.to, &500, &60, &5000, &w.from)
        .is_err());
}

#[test]
fn a_silent_session_cannot_keep_a_budget_open() {
    let w = world();
    let id = w.open();
    let ready = w.budgets.end(&w.owner, &id);
    assert!(w.budgets.try_rollback(&w.owner, &id).is_err());
    w.chain.ledger().set_sequence_number(ready);
    w.budgets.rollback(&w.owner, &id);
    let budget = w.budgets.budget(&w.owner, &id);
    assert_eq!((budget.over, budget.spent), (true, None));
    assert!(!w.finish(id, 1));
}

#[test]
fn a_last_commit_that_cannot_be_read_ends_a_budget_with_what_was_spent_unknown() {
    let w = world();
    for bad in [&[7; 15][..], &[7; 17], &[7]] {
        let budget = w.roll_back(bad);
        assert_eq!((budget.over, budget.spent), (true, None));
    }
    // One that can be read still counts.
    let budget = w.roll_back(&420_i128.to_be_bytes());
    assert_eq!((budget.over, budget.spent), (true, Some(420)));
}

#[test]
fn a_release_that_cannot_be_read_is_refused() {
    let w = world();
    let id = w.open();
    let (app, key) = (&w.budgets.address, &key(&w.chain, &w.owner, id));
    let session = w.budgets.budget(&w.owner, &id).session;
    let bad = Bytes::from_array(&w.chain, &[7; 15]);
    assert!(!w.hub.commit(app, key, session, 1, &bad, true, None));
    assert!(!w.budgets.budget(&w.owner, &id).over);
    assert!(w.finish(id, 420));
    assert_eq!(w.budgets.budget(&w.owner, &id).spent, Some(420));
}

#[test]
fn limits_have_to_make_sense() {
    let w = world();
    let open_for = |per_minute: i128, time: u64, total: i128| {
        let opened = w.budgets.try_open(
            &w.owner,
            &w.agent,
            &w.to,
            &per_minute,
            &time,
            &total,
            &w.from,
        );
        opened.err().map(|e| e.unwrap())
    };
    let open = |per_minute, time| open_for(per_minute, time, 1);
    assert_eq!(open(0, 60), Some(Error::BadLimit));
    assert_eq!(open(MOST + 1, 60), Some(Error::BadLimit));
    assert_eq!(open(1, 0), Some(Error::BadTime));
    assert_eq!(open(1, u64::MAX), Some(Error::BadTime));
    // Longer than three days could outlast the session, and ten minutes of those are for the first money.
    assert_eq!(open(1, 258_601), Some(Error::BadTime));
    for total in [0, -1, MOST + 1] {
        assert_eq!(open_for(1, 60, total), Some(Error::BadTotal));
    }
    assert_eq!(open_for(MOST, LONGEST, MOST), None);
}

#[test]
fn each_owner_counts_their_own_so_nobody_is_in_anothers_way() {
    let w = world();
    let another = Address::generate(&w.chain);
    assert_eq!((w.open(), w.open_as(&another), w.open()), (0, 0, 1));
    assert_eq!(w.budgets.budgets(&w.owner), 2);
    assert_eq!(w.budgets.budgets(&another), 1);
    assert!(w.finish(0, 420));
    assert!(w.budgets.budget(&w.owner, &0).over);
    assert!(!w.budgets.budget(&another, &0).over);
    // Nor can one end what the other opened.
    assert!(w.budgets.try_end(&another, &1).is_err());
}

#[test]
fn the_contract_that_holds_the_money_is_nobody_to_pay() {
    let w = world();
    let itself = BytesN::from_array(&w.chain, &[9; 32]);
    let opened = w
        .budgets
        .try_open(&w.owner, &w.agent, &itself, &500, &60, &5000, &w.from);
    assert_eq!(opened.err(), Some(Ok(Error::BadPayee)));
    assert_eq!(w.budgets.budget(&w.owner, &w.open()).to, w.to);
}
