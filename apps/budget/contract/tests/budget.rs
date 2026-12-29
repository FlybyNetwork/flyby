use ::budget::*;
use flyby_engine::*;
use flyby_token::ERC20Client;
use thruput_sdk::stats::gas_remaining;
use thruput_sdk::*;

#[path = "../../../../engine/testapp/holds.rs"]
mod holds;
use holds::Holds;

const HOME: StellarAddress = StellarAddress::Contract([7; 32]);
const XLM: StellarAddress = StellarAddress::Contract([8; 32]);
const OWNER: StellarAddress = StellarAddress::Account([2; 32]);
/// Deliveries number everything that arrives, so the budget is the second.
const ID: u64 = 2;
const PER_MINUTE: i128 = 600;
const TOTAL: i128 = 2000;
const MINUTE: u64 = 60_000;
const ENDS: u64 = 3 * MINUTE;
const WAIT_MS: u64 = WAIT / 1_000_000;

fn who(name: &str) -> ContractAddress {
    ContractAddress::named(name)
}

fn port() -> FlybyPortClient {
    FlybyPortClient::new(&who("port"))
}

fn token() -> ERC20Client {
    ERC20Client::new(&who("token"))
}

fn budgets() -> BudgetsClient {
    BudgetsClient::new(&who("budgets"))
}

fn bytes<const N: u32>(bytes: &[u8]) -> types::BytesM<N> {
    bytes.try_into().unwrap()
}

struct World {
    env: TestEnvironmentHandle,
    /// In milliseconds, on a whole second.
    start: u64,
    said: Holds,
}

impl World {
    /// Budget 2 opened, and at 0 ms the owner put 1,000 of their 5,000 in it.
    fn new() -> Self {
        let env = TestEnvironment::no_cost();
        if std::env::var("BUILT").is_ok() {
            // What is shipped, with the gas and the memory that it takes.
            for (file, at) in [
                ("flyby_port", "port"),
                ("flyby_token", "token"),
                ("flyby_tasks", "tasks"),
                ("budget", "budgets"),
            ] {
                let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../contracts/engine");
                let contract = load_rv32_contract(format!("{folder}/{file}.rv32a"));
                env.setup_create_contract(&contract);
                env.setup_create_deployment(&who(at), &contract);
            }
        } else {
            flyby_port::register_mock_contract(&env).deploy_contract_to(&who("port"));
            flyby_token::register_mock_contract(&env).deploy_contract_to(&who("token"));
            flyby_tasks::register_mock_contract(&env).deploy_contract_to(&who("tasks"));
            ::budget::register_mock_contract(&env).deploy_contract_to(&who("budgets"));
        }
        let mut w = World {
            env,
            start: 0,
            said: Holds::default(),
        };
        w.run("operator", || {
            port().initialize(&who("operator"));
            token().initialize(&who("port"));
            budgets().initialize(&Config {
                port: Address::new(who("port")),
                home: HOME,
                tasks: Address::new(who("tasks")),
                token: Address::new(who("token")),
            });
        })
        .assert_success();
        w.env.advance_block();
        w.run("operator", || port().add_token(&XLM, &who("token")))
            .assert_success();
        w.env.advance_block();
        w.run("operator", || port().credit(1, &XLM, &who("owner"), 5000))
            .assert_success();
        w.env.advance_block();
        w.run("owner", || token().adjust_allowance(&who("budgets"), 5000))
            .assert_success();
        let now = w
            .run("operator", get_block_timepoint)
            .assert_return_as::<TimePoint>();
        w.start = (*now / 1_000_000_000 + 2) * 1000;
        w.env
            .advance_block_at(TimePoint::new((w.start - 500) * 1_000_000));
        w.receive(ID, HOME, PER_MINUTE, ENDS).assert_success();
        w.at(0);
        w.fund(1000).assert_success();
        w.at(2);
        w
    }

    fn run<R: xdr::WriteXDR + 'static>(
        &self,
        caller: &str,
        f: impl FnOnce() -> R + std::panic::UnwindSafe + 'static,
    ) -> TransactResult {
        let result = self.env.transact(|tx| tx.call(&who(caller)).run(f));
        self.said.hear(&result, &[who("token")]);
        result
    }

    fn at(&self, ms: u64) {
        self.env
            .advance_block_at(TimePoint::new((self.start + ms) * 1_000_000));
    }

    fn balance(&self, name: &'static str) -> i128 {
        self.run("operator", move || token().get_balance_of(&who(name)))
            .assert_return_as()
    }

    /// What the contract says it has for the budget's owner.
    fn kept(&self) -> i128 {
        let owner = self.run("operator", || OWNER.stand_in());
        let owner = owner.assert_return_as();
        self.said.of(who("token"), who("budgets"), owner)
    }

    fn receive(
        &self,
        arrival: u64,
        app: StellarAddress,
        per_minute: i128,
        time_ms: u64,
    ) -> TransactResult {
        self.receive_for("shop", arrival, app, per_minute, time_ms, TOTAL)
    }

    fn receive_for(
        &self,
        to: &'static str,
        arrival: u64,
        app: StellarAddress,
        per_minute: i128,
        time_ms: u64,
        total: i128,
    ) -> TransactResult {
        self.receive_many(&[("agent", to, per_minute)], arrival, app, time_ms, total)
    }

    /// One for several programs, each with whom it can pay and its limit.
    fn receive_many(
        &self,
        programs: &[(&str, &str, i128)],
        arrival: u64,
        app: StellarAddress,
        time_ms: u64,
        total: i128,
    ) -> TransactResult {
        self.receive_of(OWNER, programs, arrival, app, time_ms, total)
    }

    fn receive_of(
        &self,
        owner: StellarAddress,
        programs: &[(&str, &str, i128)],
        arrival: u64,
        app: StellarAddress,
        time_ms: u64,
        total: i128,
    ) -> TransactResult {
        let mut data = [
            who("owner").as_slice(),
            &(time_ms / 1000).to_be_bytes(),
            &total.to_be_bytes(),
            &[programs.len() as u8],
        ]
        .concat();
        for (agent, to, per_minute) in programs {
            data.extend_from_slice(who(agent).as_slice());
            data.extend_from_slice(who(to).as_slice());
            data.extend_from_slice(&per_minute.to_be_bytes());
        }
        data.extend_from_slice(owner.to_stellar().as_slice());
        self.run("operator", move || {
            let (key, state) = (bytes(&[0; 8]), bytes(&[]));
            port().receive(arrival, &who("budgets"), &app, key, state, bytes(&data))
        })
    }

    fn fund(&self, amount: i128) -> TransactResult {
        self.run("owner", move || budgets().fund(ID, amount))
    }

    /// For the next order.
    fn pay(&self, amount: i128) -> TransactResult {
        self.pay_for(amount, self.budget().programs[0].order + 1)
    }

    fn pay_for(&self, amount: i128, order: u64) -> TransactResult {
        self.run("agent", move || budgets().pay(ID, amount, order))
    }

    fn tick(&self) -> TransactResult {
        self.run("operator", || {
            FlybyTasksClient::new(&who("tasks")).run(&who("budgets"), TIMER)
        })
    }

    /// At this time, with the timer called a second before, as it is.
    fn on_time(&self, ms: u64) {
        self.at(ms - 1000);
        self.tick().assert_success();
        self.at(ms);
    }

    fn budget(&self) -> Budget {
        self.run("operator", || budgets().budget(ID))
            .assert_return_as::<Option<Budget>>()
            .unwrap()
    }
}

fn fails(result: TransactResult, with: BudgetError) {
    assert_eq!(result.assert_abort_as::<BudgetError>(), with);
}

/// The budget went home with `spent`, and `returned` went to its owner.
fn ended(result: &TransactResult, spent: i128, returned: i128) {
    let commits = result.filter_events::<CommitEvent>(&who("port"));
    assert_eq!(commits.len(), 1);
    assert!(commits[0].payload().release);
    let paid = [
        who("agent").as_slice(),
        who("shop").as_slice(),
        &spent.to_be_bytes(),
    ]
    .concat();
    let paid = if spent > 0 { &paid[..] } else { &[] };
    assert_eq!(commits[0].payload().state.as_slice(), paid);
    let exits = result.filter_events::<ExitEvent>(&who("token"));
    // Theirs even while Stellar has not paid it, and not the contract's, which has no key.
    for exit in &exits {
        assert_ne!(exit.topic(1).unwrap().as_ref(), who("budgets").as_slice());
    }
    let exits: Vec<_> = exits
        .iter()
        .map(|e| (e.payload().to, e.payload().amount))
        .collect();
    let expected = if returned > 0 {
        vec![(OWNER, returned)]
    } else {
        vec![]
    };
    assert_eq!(exits, expected);
}

#[test]
fn what_is_not_spent_goes_back_to_the_owner() {
    let w = World::new();
    w.pay(250).assert_success();
    w.at(3);
    w.pay(50).assert_success();
    w.at(4);
    assert_eq!((w.balance("shop"), w.balance("budgets")), (300, 700));
    assert_eq!(w.kept(), 700);
    w.on_time(ENDS + 1);
    let end = w.tick();
    end.assert_success();
    ended(&end, 300, 700);
    w.at(ENDS + 2);
    assert_eq!((w.balance("budgets"), w.kept()), (0, 0));
    let over = w.budget();
    assert_eq!(
        (over.over, over.spent, over.returned, over.left),
        (true, 300, 700, 0)
    );
    assert!(over.over_in > 0);
}

#[test]
fn only_the_program_spends_and_only_from_its_budget() {
    let w = World::new();
    for name in ["owner", "operator", "shop"] {
        let pay = w.run(name, || budgets().pay(ID, 1, 1));
        fails(pay, BudgetError::NotAllowed);
    }
    let elsewhere = w.run("agent", || budgets().pay(ID + 1, 1, 1));
    fails(elsewhere, BudgetError::NotHere);
    fails(w.pay(0), BudgetError::BadAmount);
    fails(w.pay(-5), BudgetError::BadAmount);
    assert_eq!(w.balance("budgets"), 1000);
}

#[test]
fn each_budget_pays_only_whom_its_owner_named() {
    let w = World::new();
    let next = ID + 1;
    w.receive_for("another", next, HOME, PER_MINUTE, ENDS, TOTAL)
        .assert_success();
    w.at(3);
    let fund = w.run("owner", move || budgets().fund(next, 100));
    fund.assert_success();
    // A program finds its budget by its own key.
    let told = fund.filter_events::<FundEvent>(&who("budgets"));
    assert_eq!(told[0].topic(1).unwrap().as_ref()[24..], next.to_be_bytes());
    assert_eq!(
        told[0].topic(2).unwrap().as_ref(),
        who("agent").into_inner()
    );
    w.at(4);
    w.pay(7).assert_success();
    w.at(5);
    w.run("agent", move || budgets().pay(next, 5, 1))
        .assert_success();
    w.at(6);
    let paid = ["shop", "another", "budgets"].map(|name| w.balance(name));
    assert_eq!(paid, [7, 5, 1088]);
}

#[test]
fn a_program_cannot_spend_faster_than_its_limit() {
    let w = World::new();
    fails(w.pay(PER_MINUTE + 1), BudgetError::TooFast);
    fails(w.pay(i128::MAX), BudgetError::TooFast);
    w.pay(PER_MINUTE).assert_success();
    w.at(3);
    fails(w.pay(1), BudgetError::TooFast);
    // A tenth of a minute brings back a tenth of the limit.
    w.at(2 + MINUTE / 10);
    fails(w.pay(61), BudgetError::TooFast);
    w.pay(60).assert_success();
    w.at(3 + MINUTE / 10);
    fails(w.pay(1), BudgetError::TooFast);
    // Waiting longer than a minute does not save up more than the limit.
    w.at(ENDS - 1);
    fails(w.pay(PER_MINUTE + 1), BudgetError::TooFast);
    assert_eq!(w.balance("shop"), 660);
}

#[test]
fn a_program_cannot_spend_more_than_is_left() {
    let w = World::new();
    w.pay(600).assert_success();
    w.at(2 + MINUTE);
    fails(w.pay(401), BudgetError::NotEnough);
    w.pay(400).assert_success();
    w.at(2 + 2 * MINUTE);
    fails(w.pay(1), BudgetError::NotEnough);
    // The owner can add more while it runs.
    w.fund(100).assert_success();
    w.at(3 + 2 * MINUTE);
    w.pay(100).assert_success();
    w.on_time(ENDS + 1);
    let end = w.tick();
    end.assert_success();
    ended(&end, 1100, 0);
}

#[test]
fn two_payments_in_one_block_do_not_spend_the_same_money() {
    let w = World::new();
    w.pay(500).assert_success();
    // The session sends it again in a later block, where the limit stops it.
    assert!(!w.pay(500).is_success());
    w.at(3);
    fails(w.pay(500), BudgetError::TooFast);
    assert_eq!((w.balance("shop"), w.balance("budgets")), (500, 500));
}

#[test]
fn no_order_is_paid_twice() {
    let w = World::new();
    fails(w.pay_for(1, 0), BudgetError::OrderPaid);
    w.pay_for(1, 7).assert_success();
    w.at(3);
    // Sent again, as after an answer that got lost, or one that comes too late.
    fails(w.pay_for(1, 7), BudgetError::OrderPaid);
    fails(w.pay_for(1, 6), BudgetError::OrderPaid);
    // One that was refused for another reason can still be paid.
    fails(w.pay_for(PER_MINUTE, 9), BudgetError::TooFast);
    w.pay_for(1, 9).assert_success();
    w.at(4);
    assert_eq!((w.budget().spent, w.budget().programs[0].order), (2, 9));
}

#[test]
fn its_time_starts_with_the_first_money_and_only_with_that() {
    let w = World::new();
    let ends = TimePoint::new((w.start + ENDS) * 1_000_000);
    assert_eq!(
        w.budget().ends,
        ends,
        "though it came here half a second before"
    );
    w.pay(600).assert_success();
    w.at(2 + MINUTE);
    w.pay(400).assert_success();
    w.at(3 + MINUTE);
    // It is empty now, and more money brings no more time.
    w.fund(100).assert_success();
    w.at(4 + MINUTE);
    assert_eq!(w.budget().ends, ends);
    assert_eq!(home(&w.tick()), 0);
    w.on_time(ENDS + 1);
    ended(&w.tick(), 1000, 100);
}

#[test]
fn one_that_gets_no_money_ends_all_the_same() {
    let w = World::new();
    w.receive(ID + 1, HOME, PER_MINUTE, ENDS).assert_success();
    w.on_time(ENDS + 1);
    ended(&w.tick(), 0, 1000);
    w.on_time(WAIT_MS + 1001);
    let end = w.tick();
    end.assert_success();
    ended(&end, 0, 0);
}

#[test]
fn only_the_one_who_opened_it_starts_its_time() {
    let w = World::new();
    w.run("operator", || port().credit(ID + 1, &XLM, &who("shop"), 2))
        .assert_success();
    w.at(10);
    let next = ID + 2;
    w.receive(next, HOME, PER_MINUTE, MINUTE).assert_success();
    w.at(1000);
    w.run("shop", || token().adjust_allowance(&who("budgets"), 2))
        .assert_success();
    w.at(2000);
    let add = |name, amount| w.run(name, move || budgets().fund(next, amount));
    fails(add("shop", 1), BudgetError::NotAllowed);
    w.at(MINUTE);
    add("owner", 1000).assert_success();
    // More brings no more time.
    w.at(MINUTE + 1);
    add("owner", 1).assert_success();
    let budget = w.run("operator", move || budgets().budget(next));
    let budget = budget.assert_return_as::<Option<Budget>>().unwrap();
    assert_eq!(*budget.ends, (w.start + 2 * MINUTE) * 1_000_000);
}

#[test]
fn nobody_puts_in_more_than_the_owner_signed() {
    let w = World::new();
    fails(w.fund(TOTAL - 1000 + 1), BudgetError::TooMuch);
    w.fund(TOTAL - 1000).assert_success();
    w.at(3);
    fails(w.fund(1), BudgetError::TooMuch);
    // What was spent makes no room.
    w.pay(PER_MINUTE).assert_success();
    w.at(4);
    fails(w.fund(1), BudgetError::TooMuch);
    let budget = w.budget();
    assert_eq!(
        (budget.left, budget.spent, w.balance("budgets")),
        (TOTAL - PER_MINUTE, PER_MINUTE, TOTAL - PER_MINUTE)
    );
}

#[test]
fn nobody_else_holds_up_its_payments_or_its_end() {
    let w = World::new();
    w.run("operator", || port().credit(ID + 1, &XLM, &who("shop"), 9))
        .assert_success();
    w.at(10);
    w.run("shop", || token().adjust_allowance(&who("budgets"), 9))
        .assert_success();
    // A block has one place for a change of a budget, and theirs would take it.
    for (at, amount) in [(11, 1), (12, 0), (13, TOTAL)] {
        w.at(at);
        let add = w.run("shop", move || budgets().fund(ID, amount));
        w.pay(1).assert_success();
        fails(add, BudgetError::NotAllowed);
    }
    w.at(14);
    let add = w.run("shop", || budgets().fund(ID, 1));
    w.run("operator", || {
        FlybyAppClient::new(&who("budgets")).flyby_release(ID)
    })
    .assert_success();
    fails(add, BudgetError::NotAllowed);
}

/// What the contract on Stellar takes for the most: see `most` there.
#[test]
fn a_program_that_spends_as_fast_as_it_can_stays_within_what_stellar_allows() {
    let w = World::new();
    let next = ID + 1;
    w.receive_for("shop", next, HOME, PER_MINUTE, ENDS, 3000)
        .assert_success();
    w.at(3);
    w.run("owner", move || budgets().fund(next, 3000))
        .assert_success();
    let pay = |amount, order| w.run("agent", move || budgets().pay(next, amount, order));
    w.at(4);
    pay(PER_MINUTE, 4).assert_success();
    // 7 come back in 700 ms, and not a millisecond sooner.
    let mut at = 4;
    while at + 700 < 3 + ENDS {
        w.at(at + 699);
        at += 700;
        fails(pay(7, at), BudgetError::TooFast);
        w.at(at);
        pay(7, at).assert_success();
    }
    let budget = w.run("operator", move || budgets().budget(next));
    let spent = budget.assert_return_as::<Option<Budget>>().unwrap().spent;
    let most = PER_MINUTE * (60 + i128::from(ENDS / 1000)) / 60;
    assert!(spent <= most && spent > most - 10, "{spent} of {most}");
}

/// Budget 3, for three programs with limits of their own, and `total` in it.
fn shared(w: &World, total: i128) -> u64 {
    let next = ID + 1;
    let programs = [
        ("one", "shop", 600),
        ("two", "shop", 300),
        ("three", "another", 60),
    ];
    w.receive_many(&programs, next, HOME, ENDS, total)
        .assert_success();
    w.at(3);
    let fund = w.run("owner", move || budgets().fund(next, total));
    fund.assert_success();
    // Each program finds it by its own key.
    let told = fund.filter_events::<FundEvent>(&who("budgets"));
    let keys = ["one", "two", "three"].map(|name| who(name).into_inner());
    assert_eq!(told.len(), 3);
    for (event, key) in told.iter().zip(keys) {
        assert_eq!(event.topic(2).unwrap().as_ref(), key);
    }
    w.at(4);
    next
}

fn all_of(w: &World, id: u64) -> Budget {
    let budget = w.run("operator", move || budgets().budget(id));
    budget.assert_return_as::<Option<Budget>>().unwrap()
}

#[test]
fn several_programs_spend_one_sum_and_each_keeps_to_its_own_limit() {
    let w = World::new();
    let next = shared(&w, 700);
    let pay = |name, amount, order| w.run(name, move || budgets().pay(next, amount, order));
    // They count their orders each for themselves.
    pay("one", 500, 1).assert_success();
    w.at(5);
    pay("three", 60, 1).assert_success();
    w.at(6);
    fails(pay("three", 1, 2), BudgetError::TooFast);
    fails(pay("two", 301, 1), BudgetError::TooFast);
    // 140 are left, whoever asks for them.
    fails(pay("two", 141, 1), BudgetError::NotEnough);
    pay("two", 139, 1).assert_success();
    w.at(7);
    fails(pay("one", 2, 2), BudgetError::NotEnough);
    pay("one", 1, 2).assert_success();
    w.at(8);
    for name in ["one", "two"] {
        fails(pay(name, 1, 3), BudgetError::NotEnough);
    }
    fails(pay("agent", 1, 1), BudgetError::NotAllowed);
    let budget = all_of(&w, next);
    let each: Vec<_> = budget.programs.iter().map(|one| one.spent).collect();
    assert_eq!(
        (each, budget.spent, budget.left),
        (vec![501, 139, 60], 700, 0)
    );
    assert_eq!((w.balance("shop"), w.balance("another")), (640, 60));
}

#[test]
fn of_programs_that_pay_in_the_same_block_one_gets_through_and_the_others_ask_again() {
    let w = World::new();
    let next = shared(&w, 500);
    let pay = |name, order| w.run(name, move || budgets().pay(next, 300, order));
    pay("one", 1).assert_success();
    assert!(!pay("two", 1).is_success());
    assert!(!pay("three", 1).is_success());
    w.at(5);
    fails(pay("two", 1), BudgetError::NotEnough);
    let budget = all_of(&w, next);
    assert_eq!((budget.spent, budget.left), (300, 200));
}

#[test]
fn stellar_hears_what_each_program_paid_in_rising_order() {
    let w = World::new();
    let next = shared(&w, 700);
    for (at, name, amount) in [(5, "two", 100), (6, "one", 200)] {
        w.at(at);
        w.run(name, move || budgets().pay(next, amount, 1))
            .assert_success();
    }
    w.at(7);
    let end = w.run("operator", move || {
        FlybyAppClient::new(&who("budgets")).flyby_release(next)
    });
    end.assert_success();
    let commits = end.filter_events::<CommitEvent>(&who("port"));
    let mut paid = [("one", 200_i128), ("two", 100)].map(|(name, amount)| {
        [
            who(name).as_slice(),
            who("shop").as_slice(),
            &amount.to_be_bytes(),
        ]
        .concat()
    });
    paid.sort();
    assert_eq!(commits[0].payload().state.as_slice(), paid.concat());
    w.at(8);
    assert_eq!(all_of(&w, next).returned, 400);
}

/// The owner's word on Stellar that `name` has to stop, as the hub's record number `arrival`.
fn stop(w: &World, arrival: u64, id: u64, name: &str, app: StellarAddress) -> TransactResult {
    let data = [&id.to_be_bytes(), who(name).as_slice()].concat();
    w.run("operator", move || {
        let (key, state) = (bytes(&[1; 8]), bytes(&[]));
        port().receive(arrival, &who("budgets"), &app, key, state, bytes(&data))
    })
}

/// The record that told of a stop goes home with the timer's call, once, and holds nothing.
fn goes_home(w: &World) {
    for (at, count) in [(900, 0), (1900, 1), (2900, 0)] {
        w.at(at);
        let tick = w.tick();
        tick.assert_success();
        let commits = tick.filter_events::<CommitEvent>(&who("port"));
        assert_eq!(commits.len(), count);
        for commit in commits {
            let commit = commit.payload();
            assert_eq!((commit.key.as_slice(), commit.release), (&[1; 8][..], true));
            assert!(commit.state.as_slice().is_empty());
        }
    }
}

#[test]
fn an_owner_stops_one_program_for_good_and_the_others_go_on() {
    let w = World::new();
    let next = shared(&w, 700);
    let pay = |name, amount, order| w.run(name, move || budgets().pay(next, amount, order));
    w.at(5);
    pay("one", 200, 1).assert_success();
    w.at(6);
    let stopped = stop(&w, next + 1, next, "one", HOME);
    stopped.assert_success();
    let told = stopped.filter_events::<StopEvent>(&who("budgets"));
    assert_eq!(told[0].topic(2).unwrap().as_ref(), who("one").as_slice());
    goes_home(&w);
    // At once, and also after its limit would have come back.
    for (at, order) in [(3000, 2), (MINUTE + 7, 3)] {
        w.at(at);
        fails(pay("one", 1, order), BudgetError::Stopped);
        // One that was paid before is not told that it wasn't.
        fails(pay("one", 200, 1), BudgetError::OrderPaid);
    }
    let budget = all_of(&w, next);
    let each: Vec<_> = budget.programs.iter().map(|one| one.per_minute).collect();
    assert_eq!((each[0], budget.programs[0].spent), (0, 200));
    assert!(each[1] > 0 && each[2] > 0);
    // All that is left is for the others, and stays when one of them pays or more money comes.
    assert_eq!(budget.left, 500);
    pay("two", 300, 1).assert_success();
    w.at(MINUTE + 8);
    fails(pay("one", 1, 4), BudgetError::Stopped);
    // Twice is as good as once, and another one can be stopped as well.
    stop(&w, next + 2, next, "one", HOME).assert_success();
    w.at(MINUTE + 9);
    stop(&w, next + 3, next, "three", HOME).assert_success();
    w.at(MINUTE + 10);
    fails(pay("one", 1, 4), BudgetError::Stopped);
    fails(pay("three", 1, 1), BudgetError::Stopped);
    // Stellar still hears what the stopped one paid, and the owner gets all that nobody spent.
    let end = w.run("operator", move || {
        FlybyAppClient::new(&who("budgets")).flyby_release(next)
    });
    end.assert_success();
    let commits = end.filter_events::<CommitEvent>(&who("port"));
    let mut paid = [("one", 200_i128), ("two", 300)].map(|(name, amount)| {
        let amount = amount.to_be_bytes();
        [who(name).as_slice(), who("shop").as_slice(), &amount].concat()
    });
    paid.sort();
    assert_eq!(commits[0].payload().state.as_slice(), paid.concat());
    w.at(MINUTE + 11);
    assert_eq!(all_of(&w, next).returned, 200);
}

#[test]
fn a_payment_in_the_same_block_as_the_stop_is_paid_in_full_and_cannot_hold_it_up() {
    let w = World::new();
    // First in the block or after it.
    w.pay_for(100, 1).assert_success();
    stop(&w, ID + 1, ID, "agent", HOME).assert_success();
    w.at(3);
    fails(w.pay_for(100, 2), BudgetError::Stopped);
    assert_eq!((w.balance("shop"), w.balance("budgets")), (100, 900));

    let w = World::new();
    stop(&w, ID + 1, ID, "agent", HOME).assert_success();
    w.pay_for(100, 1).assert_success();
    w.at(3);
    fails(w.pay_for(100, 2), BudgetError::Stopped);
    assert_eq!((w.balance("shop"), w.kept()), (100, 900));
}

#[test]
fn one_that_spent_all_of_its_limit_can_be_stopped() {
    let w = World::new();
    w.pay(PER_MINUTE).assert_success();
    w.at(3);
    fails(w.pay(1), BudgetError::TooFast);
    stop(&w, ID + 1, ID, "agent", HOME).assert_success();
    goes_home(&w);
    w.at(MINUTE + 3);
    fails(w.pay_for(1, 9), BudgetError::Stopped);
    // With nobody left to spend it, the rest still comes back at the end.
    w.on_time(ENDS + 1);
    let end = w.tick();
    end.assert_success();
    ended(&end, PER_MINUTE, 1000 - PER_MINUTE);
}

#[test]
fn only_the_owners_word_from_stellar_stops_a_program() {
    let w = World::new();
    let elsewhere = StellarAddress::Contract([9; 32]);
    fails(
        stop(&w, ID + 1, ID, "agent", elsewhere),
        BudgetError::Stranger,
    );
    fails(stop(&w, ID + 1, ID, "shop", HOME), BudgetError::BadTerms);
    fails(
        stop(&w, ID + 1, ID + 7, "agent", HOME),
        BudgetError::NotHere,
    );
    let data = [&ID.to_be_bytes(), who("agent").as_slice()].concat();
    let forged = move || {
        let (key, state) = (bytes(&[1; 8]), bytes(&[]));
        FlybyAppClient::new(&who("budgets")).flyby_receive(ID + 1, &HOME, key, state, bytes(&data))
    };
    for name in ["agent", "owner", "operator"] {
        fails(w.run(name, forged.clone()), BudgetError::NotAllowed);
    }
    w.at(3);
    w.pay(1).assert_success();
}

#[test]
fn a_budget_has_one_to_eight_programs_and_each_key_once() {
    let w = World::new();
    let names = ["a", "b", "c", "d", "e", "f", "g", "h", "i"];
    let programs = names.map(|name| (name, "shop", 1));
    let receive = |programs: &[_], arrival| w.receive_many(programs, arrival, HOME, ENDS, 9);
    fails(receive(&[], ID + 1), BudgetError::BadTerms);
    assert!(!receive(&programs, ID + 1).is_success());
    let twice = [("a", "shop", 1), ("b", "shop", 1), ("a", "another", 1)];
    fails(receive(&twice, ID + 1), BudgetError::BadTerms);
    fails(
        receive(&[("a", "budgets", 1)], ID + 1),
        BudgetError::BadTerms,
    );
    fails(receive(&[("a", "shop", 0)], ID + 1), BudgetError::BadTerms);
    receive(&programs[..8], ID + 1).assert_success();
    w.at(3);
    assert_eq!(all_of(&w, ID + 1).programs.len(), 8);
}

#[test]
fn terms_without_a_total_are_refused() {
    let w = World::new();
    let received = w.run("operator", || {
        let data = [
            who("owner").as_slice(),
            &60_u64.to_be_bytes(),
            &[1],
            who("agent").as_slice(),
            who("shop").as_slice(),
            &PER_MINUTE.to_be_bytes(),
            OWNER.to_stellar().as_slice(),
        ]
        .concat();
        let (key, state) = (bytes(&[0; 8]), bytes(&[]));
        port().receive(ID + 1, &who("budgets"), &HOME, key, state, bytes(&data))
    });
    fails(received, BudgetError::BadTerms);
}

#[test]
fn one_waits_ten_minutes_for_its_money_and_is_here_for_three_days_at_most() {
    let w = World::new();
    let next = ID + 1;
    w.receive(next, HOME, PER_MINUTE, 1000).assert_success();
    w.at(WAIT_MS - 1000);
    let add = move || budgets().fund(next, 10);
    w.run("owner", add).assert_success();
    let longest = 3 * 24 * 60 * MINUTE - WAIT_MS;
    let longer = w.receive(next + 1, HOME, 1, longest + 1000);
    fails(longer, BudgetError::BadTerms);
    w.receive(next + 1, HOME, 1, longest).assert_success();
    w.at(2 * WAIT_MS);
    let add = move || budgets().fund(next + 1, 10);
    fails(w.run("owner", add), BudgetError::TooLate);
}

#[test]
fn nothing_is_spent_after_its_time() {
    let w = World::new();
    w.at(ENDS - 1);
    let close = || budgets().close(ID);
    fails(w.run("shop", close), BudgetError::NotOver);
    w.at(ENDS);
    fails(w.pay(1), BudgetError::TooLate);
    fails(w.fund(1), BudgetError::TooLate);
    // Anyone can close it if the timer does not.
    let end = w.run("shop", close);
    end.assert_success();
    ended(&end, 0, 1000);
    w.at(ENDS + 1);
    fails(w.run("shop", close), BudgetError::NotHere);
    fails(w.fund(1), BudgetError::NotHere);
}

#[test]
fn an_owner_can_end_it_early() {
    let w = World::new();
    w.pay(10).assert_success();
    w.at(3);
    let release = || FlybyAppClient::new(&who("budgets")).flyby_release(ID);
    fails(w.run("agent", release), BudgetError::NotAllowed);
    let end = w.run("operator", release);
    end.assert_success();
    ended(&end, 10, 990);
    w.at(4);
    fails(w.pay(1), BudgetError::NotHere);
    assert_eq!(w.balance("budgets"), 0);
}

#[test]
fn one_budget_never_pays_for_another() {
    let w = World::new();
    w.receive(ID + 1, HOME, PER_MINUTE, ENDS).assert_success();
    w.at(3);
    let pay = w.run("agent", || budgets().pay(ID + 1, 1, 1));
    fails(pay, BudgetError::NotEnough);
}

#[test]
fn records_that_make_no_sense_are_refused() {
    let w = World::new();
    let (next, time) = (ID + 1, ENDS);
    let elsewhere = w.receive(next, StellarAddress::Contract([9; 32]), 1, time);
    fails(elsewhere, BudgetError::Stranger);
    fails(w.receive(next, HOME, 0, time), BudgetError::BadTerms);
    fails(w.receive(next, HOME, MOST + 1, time), BudgetError::BadTerms);
    fails(w.receive(next, HOME, 1, u64::MAX), BudgetError::BadTerms);
    // What it paid here would belong to no budget.
    let itself = w.receive_for("budgets", next, HOME, 1, time, TOTAL);
    fails(itself, BudgetError::BadTerms);
    for total in [0, -1, MOST + 1] {
        let odd = w.receive_for("shop", next, HOME, 1, time, total);
        fails(odd, BudgetError::BadTerms);
    }
    for amount in [0, -1, MOST + 1] {
        fails(w.fund(amount), BudgetError::BadAmount);
    }
    fails(w.fund(MOST), BudgetError::TooMuch);
    let tick = || FlybyTickClient::new(&who("budgets")).flyby_tick(ID);
    fails(w.run("agent", tick), BudgetError::NotAllowed);
    let forged = move || {
        let key = b"record".as_slice().try_into().unwrap();
        let (state, data) = (
            [].as_slice().try_into().unwrap(),
            [].as_slice().try_into().unwrap(),
        );
        FlybyAppClient::new(&who("budgets")).flyby_receive(next, &HOME, key, state, data)
    };
    fails(w.run("agent", forged), BudgetError::NotAllowed);
    // One without any time still ends.
    w.receive(next, HOME, 1, 0).assert_success();
}

/// Those that went home in this call.
fn home(result: &TransactResult) -> usize {
    result.assert_success();
    result.filter_events::<CommitEvent>(&who("port")).len()
}

#[test]
fn any_number_of_them_take_one_timer_and_nobody_waits_long_for_theirs() {
    let w = World::new();
    let task = |tag| {
        let task = move || FlybyTasksClient::new(&who("tasks")).task(&who("budgets"), tag);
        w.run("operator", task)
            .assert_return_as::<Option<Task>>()
            .is_some()
    };
    // They never get any money, and all came before the one that does.
    let last = ID + 2 * EACH_TICK as u64 + 1;
    for next in ID + 1..=last {
        w.at(next);
        w.receive(next, HOME, PER_MINUTE, 1000).assert_success();
        assert!(!task(next));
    }
    assert!(task(TIMER));
    w.on_time(ENDS);
    assert_eq!(home(&w.tick()), 1);
    w.at(WAIT_MS - 500);
    w.run("owner", move || budgets().fund(last, 1))
        .assert_success();
    w.at(WAIT_MS);
    assert_eq!(home(&w.tick()), 0);
    // Then it's their turn, a share in each call.
    let ended = [1001, 2001, 3001, 4001].map(|ms| {
        w.at(WAIT_MS + ms);
        home(&w.tick())
    });
    assert_eq!(ended, [EACH_TICK, EACH_TICK, 1, 0]);
}

#[test]
fn a_timer_that_was_dropped_starts_again_with_the_next_one_and_ends_what_was_missed() {
    let w = World::new();
    w.at(ENDS + 9000);
    w.receive(ID + 1, HOME, PER_MINUTE, ENDS).assert_success();
    // Only late so far.
    w.at(ENDS + 9001);
    let due = || {
        let task = || FlybyTasksClient::new(&who("tasks")).task(&who("budgets"), TIMER);
        let task = w.run("operator", task).assert_return_as::<Option<Task>>();
        *task.unwrap().due / 1_000_000 - w.start
    };
    assert!(due() > ENDS + 9001);
    let was = due();
    w.receive(ID + 2, HOME, PER_MINUTE, ENDS).assert_success();
    w.at(was + 10_001);
    assert_eq!(due(), was);
    w.receive(ID + 3, HOME, PER_MINUTE, ENDS).assert_success();
    w.at(was + 10_002);
    assert_eq!(due(), was + 11_001);
    // One that is late may leave some of them for the next second.
    let ended = [11_001, 12_001].map(|ms| {
        w.at(was + ms);
        home(&w.tick())
    });
    assert_eq!(ended.iter().sum::<usize>(), 1);
}

#[test]
fn after_a_day_without_calls_the_timer_catches_up() {
    let w = World::new();
    w.at(86_400_000);
    let ended: usize = (0..90)
        .map(|i| {
            w.at(86_400_000 + i * 1000);
            home(&w.tick())
        })
        .sum();
    assert_eq!(ended, 1);
}

/// The most that a call of a timer may take here. The gateway gives it 25 million, `CALL_GAS` in `sdk/src/engine.ts`.
const MOST_GAS: u64 = 15_000_000;

fn gas_for(call: impl FnOnce()) -> u64 {
    let before = gas_remaining();
    call();
    before - gas_remaining()
}

#[test]
fn whoever_pays_an_owner_in_every_block_holds_up_nobody_elses_end() {
    let w = World::new();
    let other = StellarAddress::Account([4; 32]);
    w.receive_of(
        other,
        &[("agent", "shop", PER_MINUTE)],
        ID + 1,
        HOME,
        ENDS,
        TOTAL,
    )
    .assert_success();
    w.at(3);
    w.run("owner", || budgets().fund(ID + 1, 100))
        .assert_success();
    let over = |id| {
        w.run("operator", move || budgets().budget(id))
            .assert_return_as::<Option<Budget>>()
            .is_some_and(|budget| budget.over)
    };
    w.at(ENDS - 1000);
    w.tick().assert_success();
    // Theirs is always first in the block, for as long as it takes, up to 15 seconds.
    let mut took = None;
    for i in 0..1500 {
        w.at(ENDS + 10 * i);
        if took.is_none() && over(ID + 1) {
            took = Some(10 * i);
            break;
        }
        w.run("owner", || {
            FlybyTokenClient::new(&who("token")).pay_out(&OWNER, 1)
        })
        .assert_success();
        w.tick();
    }
    println!("ended after {took:?} ms");
    assert!(took.is_some());
    assert!(!over(ID));
    for i in 0..3 {
        w.at(ENDS + 16_000 + 1000 * i);
        w.tick();
    }
    w.at(ENDS + 19_000);
    assert!(over(ID));
}

/// How many went home in each of three calls in a row, of so many that are due at once. Each has so many programs that all paid, and
/// were stopped since if `stops`, which is more to read.
fn full_turns(due: u64, programs: usize, stops: bool) -> [usize; 3] {
    let w = World::new();
    let names = ["a", "b", "c", "d", "e", "f", "g", "h"];
    assert_eq!(names.len(), MANY);
    let names = &names[..programs];
    let mut next = ID;
    for i in 0..due {
        next += 1;
        let (id, owner) = (next, StellarAddress::Account([100 + i as u8; 32]));
        w.at(3 + 20 * i);
        let all = names.iter().map(|name| (*name, "shop", PER_MINUTE));
        let all: Vec<_> = all.collect();
        w.receive_of(owner, &all, id, HOME, 2 * ENDS, TOTAL)
            .assert_success();
        w.at(4 + 20 * i);
        w.run("owner", move || budgets().fund(id, 100))
            .assert_success();
        for (n, name) in (0..).zip(names) {
            w.at(5 + 20 * i + n);
            w.run(name, move || budgets().pay(id, 10, 1))
                .assert_success();
        }
        for (n, name) in (0..).zip(names).filter(|_| stops) {
            next += 1;
            w.at(13 + 20 * i + n);
            stop(&w, next, id, name, HOME).assert_success();
        }
    }
    // What stopped them goes home first, and the budget that this began with.
    let before = (1..20).map(|i| ENDS + 1000 * i).chain([2 * ENDS]);
    for ms in before {
        w.at(ms);
        w.tick().assert_success();
    }
    [1000, 2000, 3000].map(|ms| {
        w.at(2 * ENDS + ms);
        let ran = w.run("operator", || {
            gas_for(|| FlybyTasksClient::new(&who("tasks")).run(&who("budgets"), TIMER))
        });
        let gas = ran.assert_return_as::<u64>();
        println!("{} of {programs}: {gas} gas", home(&ran));
        assert!(gas < MOST_GAS, "{gas}");
        home(&ran)
    })
}

/// `BUILT=1 cargo test -p budget full_turn -- --nocapture` measures what was built last, in the memory that it has there.
#[test]
fn a_full_turn_of_the_largest_budgets_leaves_the_others_for_the_next() {
    let most = EACH_TICK_PROGRAMS / MANY;
    let ended = full_turns(EACH_TICK as u64 + 8, MANY, true);
    assert_eq!(ended, [most, most, 0]);
}

#[test]
fn a_full_turn_of_smaller_budgets_leaves_the_others_for_the_next() {
    let due = EACH_TICK as u64 + 1;
    assert_eq!(full_turns(due, 1, false), [EACH_TICK, 1, 0]);
    // After 31 of five there may be no room for one of eight.
    let ended = full_turns(due, EACH_TICK_PROGRAMS / EACH_TICK, true);
    assert_eq!(ended, [EACH_TICK - 1, 2, 0]);
}
