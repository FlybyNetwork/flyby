use super::*;
use flyby_hub::testutils::TestHub;
use soroban_sdk::testutils::{storage::Instance as _, Address as _, Ledger as _};

struct World {
    chain: Env,
    hub: TestHub,
    from: BytesN<32>,
    budgets: BudgetsClient<'static>,
    owner: Address,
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
            .open(owner, &self.program(500), &60, &5000, &self.from)
    }

    fn program(&self, per_minute: i128) -> Vec<Program> {
        self.programs(&[(3, 4, per_minute)])
    }

    /// Programs with these keys, whom each can pay, and their limits.
    fn programs(&self, all: &[(u8, u8, i128)]) -> Vec<Program> {
        let programs = all.iter().map(|(agent, to, per_minute)| Program {
            agent: BytesN::from_array(&self.chain, &[*agent; 32]),
            to: BytesN::from_array(&self.chain, &[*to; 32]),
            per_minute: *per_minute,
        });
        Vec::from_iter(&self.chain, programs)
    }

    /// Opens one, ends it `after` so many seconds with `spent`, and says whether Stellar refused that.
    fn refuses(
        &self,
        (per_minute, time, total): (i128, u64, i128),
        after: u64,
        spent: i128,
    ) -> bool {
        let id = self.budgets.open(
            &self.owner,
            &self.program(per_minute),
            &time,
            &total,
            &self.from,
        );
        let now = self.chain.ledger().timestamp();
        self.chain.ledger().set_timestamp(now + after);
        let is_taken = self.finish(id, spent);
        let budget = self.budgets.budget(&self.owner, &id);
        let expected = is_taken.then_some(spent);
        assert_eq!((budget.over, budget.spent), (is_taken, expected));
        !is_taken
    }

    /// What the session says once `agent` has paid `to` so much, and the same for others after it.
    fn paid(&self, all: &[(u8, u8, i128)]) -> Bytes {
        let mut state = Bytes::new(&self.chain);
        for (agent, to, amount) in all {
            state.extend_from_array(&[*agent; 32]);
            state.extend_from_array(&[*to; 32]);
            state.extend_from_array(&amount.to_be_bytes());
        }
        state
    }

    fn finish(&self, id: u64, spent: i128) -> bool {
        match spent {
            0 => self.finish_as(id, &Bytes::new(&self.chain)),
            _ => self.finish_as(id, &self.paid(&[(3, 4, spent)])),
        }
    }

    fn finish_as(&self, id: u64, state: &Bytes) -> bool {
        let session = self.budgets.budget(&self.owner, &id).session;
        let (app, key) = (&self.budgets.address, &key(&self.chain, &self.owner, id));
        self.hub.commit(app, key, session, 1, state, true, None)
    }

    /// Commits `state` without a release, which Stellar takes or not, then takes the budget back.
    fn roll_back(&self, state: &Bytes, is_taken: bool) -> Budget {
        let id = self.open();
        let session = self.budgets.budget(&self.owner, &id).session;
        let (app, key) = (&self.budgets.address, &key(&self.chain, &self.owner, id));
        let sent = self.hub.commit(app, key, session, 1, state, false, None);
        assert_eq!(sent, is_taken);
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
            assert!(!w.refuses((500, time, 5000), after, most), "{time} {after}");
            assert!(
                w.refuses((500, time, 5000), after, most + 1),
                "{time} {after}"
            );
        }
    }
    // The total holds however slowly it was spent.
    assert!(!w.refuses((500, 3600, 700), 3600, 700));
    assert!(w.refuses((500, 3600, 700), 3600, 701));
    assert!(!w.refuses((500, 60, 700), 60, 0));
    for odd in [-1, i128::MIN, i128::MAX] {
        assert!(w.refuses((500, 60, 700), 60, odd));
    }
    let terms = (MOST, LONGEST, MOST);
    assert!(!w.refuses(terms, LONGEST, MOST));
    assert!(w.refuses(terms, LONGEST, MOST + 1));
}

#[test]
fn one_that_ends_early_had_less_time_give_or_take_two_minutes_between_the_clocks() {
    let w = world();
    let hour = (600, 3600, 60_000);
    // By the clock here it ran for no time at all, or a few seconds: the session's may be ahead.
    for after in [0, 5, 60, 600] {
        let most = 600 + 10 * (i128::from(after) + 120);
        assert!(!w.refuses(hour, after, 600 + 10 * i128::from(after)));
        assert!(!w.refuses(hour, after, most), "{after}");
        assert!(w.refuses(hour, after, most + 1), "{after}");
    }
    // The room for the clocks is never on top of the signed time.
    assert!(w.refuses((600, 60, 60_000), 60, 1201));
}

#[test]
fn one_that_breaks_its_terms_stops_no_other_and_can_be_taken_back() {
    let w = world();
    let (honest, another) = (w.open(), w.open());
    assert!(w.refuses((500, 60, 700), 60, 701));
    assert!(w.finish(honest, 420) && w.finish(another, 0));
    let spent = |id| w.budgets.budget(&w.owner, &id).spent;
    assert_eq!((spent(honest), spent(another)), (Some(420), Some(0)));
    let budget = w.roll_back(&w.paid(&[(3, 4, 5001)]), false);
    assert_eq!((budget.over, budget.spent), (true, None));
}

#[test]
fn only_the_program_and_the_account_that_the_owner_named_can_be_in_it() {
    let w = world();
    let id = w.open();
    for other in [
        &[(3, 5, 1)][..],
        &[(5, 4, 1)],
        &[(4, 3, 1)],
        &[(3, 4, 1), (3, 5, 1)],
        &[(2, 4, 1), (3, 4, 1)],
        // Nor can one be named twice to get past its limit, or for nothing.
        &[(3, 4, 300), (3, 4, 300)],
        &[(3, 4, 0)],
        &[(3, 4, -1)],
    ] {
        assert!(!w.finish_as(id, &w.paid(other)));
    }
    assert!(w.finish(id, 420));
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
        .try_open(&w.owner, &w.program(500), &60, &5000, &w.from)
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
fn a_state_that_cannot_be_read_is_refused() {
    let w = world();
    let good = w.paid(&[(3, 4, 420)]);
    for bad in [
        good.slice(..79),
        good.slice(1..),
        Bytes::from_array(&w.chain, &[7; 16]),
    ] {
        let budget = w.roll_back(&bad, false);
        assert_eq!((budget.over, budget.spent), (true, None));
        let id = w.open();
        assert!(!w.finish_as(id, &bad));
        assert!(!w.budgets.budget(&w.owner, &id).over);
        assert!(w.finish(id, 420));
    }
    // One that was taken counts, also if the owner then takes the budget back.
    let budget = w.roll_back(&good, true);
    assert_eq!((budget.over, budget.spent), (true, Some(420)));
}

#[test]
fn limits_have_to_make_sense() {
    let w = world();
    let open_for = |per_minute: i128, time: u64, total: i128| {
        let opened = w
            .budgets
            .try_open(&w.owner, &w.program(per_minute), &time, &total, &w.from);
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
    let programs = w.programs(&[(3, 4, 500), (5, 9, 500)]);
    let opened = w.budgets.try_open(&w.owner, &programs, &60, &5000, &w.from);
    assert_eq!(opened.err(), Some(Ok(Error::BadPayee)));
}

#[test]
fn one_sum_for_several_programs_is_held_against_each_limit_and_the_total() {
    let w = world();
    let programs = w.programs(&[(3, 4, 500), (1, 4, 60), (8, 6, 500)]);
    let open = || w.budgets.open(&w.owner, &programs, &60, &1000, &w.from);
    let id = open();
    assert_eq!(w.budgets.budget(&w.owner, &id).programs, programs);
    w.chain.ledger().set_timestamp(60);
    for over in [
        // More than one of them may, and more than all may.
        &[(1, 4, 121), (3, 4, 1)][..],
        &[(1, 4, 1), (3, 4, 500), (8, 6, 500)],
        // One of them pays whom another may.
        &[(3, 6, 1)],
        &[(8, 4, 1)],
        // Out of order, or twice.
        &[(3, 4, 1), (1, 4, 1)],
        &[(3, 4, 1), (3, 4, 1)],
    ] {
        assert!(!w.finish_as(id, &w.paid(over)), "{over:?}");
    }
    assert!(w.finish_as(id, &w.paid(&[(1, 4, 120), (3, 4, 380), (8, 6, 500)])));
    let budget = w.budgets.budget(&w.owner, &id);
    assert_eq!((budget.over, budget.spent), (true, Some(1000)));
    // Those that spent nothing are not named.
    assert!(w.finish_as(open(), &w.paid(&[(8, 6, 1)])));
}

#[test]
fn only_the_owner_stops_a_program_and_the_session_hears_which_one() {
    let w = world();
    let programs = w.programs(&[(3, 4, 500), (5, 6, 500)]);
    let id = w.budgets.open(&w.owner, &programs, &60, &1000, &w.from);
    let agent = BytesN::from_array(&w.chain, &[3; 32]);
    let app = w.budgets.address.clone();
    // Also once new budgets go to another session.
    w.budgets.set_session(
        &(w.hub.operator + 1),
        &BytesN::from_array(&w.chain, &[8; 32]),
    );
    let arrival = w.budgets.stop(&w.owner, &id, &agent);
    assert_eq!(w.chain.auths()[0].0, w.owner);
    let word = (w.owner.clone(), id, agent.clone()).to_xdr(&w.chain);
    let sent = w.hub.hub.record(&app, &word).unwrap();
    assert_eq!(
        (sent.delegation, sent.operator, sent.engine_app),
        (
            arrival,
            w.hub.operator,
            BytesN::from_array(&w.chain, &[9; 32])
        )
    );
    let nothing = Bytes::new(&w.chain);
    assert!(w.hub.commit(&app, &word, arrival, 1, &nothing, true, None));
    assert_eq!(w.hub.hub.record(&app, &word), None);
    // The budget is as it was, and what the stopped one paid before still counts.
    let budget = w.budgets.budget(&w.owner, &id);
    assert_eq!((budget.over, budget.programs), (false, programs));
    let stranger = BytesN::from_array(&w.chain, &[7; 32]);
    let refused = w.budgets.try_stop(&w.owner, &id, &stranger);
    assert_eq!(refused.err(), Some(Ok(Error::BadPrograms)));
    let another = Address::generate(&w.chain);
    let refused = w.budgets.try_stop(&another, &id, &agent);
    assert_eq!(refused.err(), Some(Ok(Error::NoBudget)));
    assert!(w.finish_as(id, &w.paid(&[(3, 4, 200), (5, 6, 700)])));
    assert_eq!(w.budgets.budget(&w.owner, &id).spent, Some(900));
    let refused = w.budgets.try_stop(&w.owner, &id, &agent);
    assert_eq!(refused.err(), Some(Ok(Error::NoBudget)));
    w.chain.set_auths(&[]);
    assert!(w.budgets.try_stop(&w.owner, &id, &agent).is_err());
}

#[test]
fn the_word_to_stop_a_program_fits_with_an_account_and_with_a_contract_as_owner() {
    let w = world();
    let key = "GA7QYNF7SOWQ3GLR2BGMZEHXAVIRZA4KVWLTJJFC7MGXUA74P7UJVSGZ";
    let agent = BytesN::from_array(&w.chain, &[3; 32]);
    for owner in [Address::from_str(&w.chain, key), w.owner.clone()] {
        let id = w.open_as(&owner);
        w.budgets.stop(&owner, &id, &agent);
    }
}

#[test]
fn a_budget_has_one_to_eight_programs_and_each_key_once() {
    let w = world();
    let open = |all: &[_]| {
        let opened = w
            .budgets
            .try_open(&w.owner, &w.programs(all), &60, &5000, &w.from);
        opened.err().map(|e| e.unwrap())
    };
    let nine: [_; 9] = core::array::from_fn(|n| (n as u8 + 20, 4, 1));
    assert_eq!(open(&[]), Some(Error::BadPrograms));
    assert_eq!(open(&nine), Some(Error::BadPrograms));
    assert_eq!(
        open(&[(3, 4, 1), (5, 4, 1), (3, 6, 1)]),
        Some(Error::BadPrograms)
    );
    assert_eq!(open(&[(3, 4, 1), (5, 4, 0)]), Some(Error::BadLimit));
    // As many as may be fit into what the hub takes.
    assert_eq!(open(&nine[..8]), None);
}

/// An operator pays 1 XLM for a commit at most, and to keep a contract for longer costs more than that.
#[test]
fn what_the_hub_calls_keeps_the_contract_no_longer() {
    let w = world();
    w.chain
        .ledger()
        .with_mut(|l| l.min_persistent_entry_ttl = 518_400);
    let id = w.open();
    let lives = || {
        let read = || w.chain.storage().instance().get_ttl();
        w.chain.as_contract(&w.budgets.address, read)
    };
    w.chain.ledger().with_mut(|l| {
        l.min_persistent_entry_ttl = 518_400;
        l.sequence_number += 400_000;
    });
    let left = lives();
    assert!(left < 518_400 / 2);
    assert!(w.finish(id, 420));
    assert_eq!(lives(), left);
}
