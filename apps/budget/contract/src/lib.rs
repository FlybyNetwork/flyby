//! Budget: lets one program or several spend, within limits that their owner signed on Stellar. Each has a key
//! of its own, one address it can pay and a limit that refills over a minute. They share one total, and all must
//! stop at a set time. What they did not spend then goes to the owner on Stellar. Its Stellar half is
//! `apps/budget/stellar`.
//!
//! The tokens held are always exactly what is left in the budgets not yet over.
#![cfg_attr(not(feature = "dev"), no_std)]

extern crate alloc;

use alloc::vec::Vec;

use flyby_engine::*;
use thruput_erc20_if::ERC20Client;
use thruput_sdk::storage::{Map, Value};
use thruput_sdk::*;

thruput_sdk::declare_mock_contract!();

const MS: u64 = 1_000_000;
const SECOND: u64 = 1000 * MS;
const MINUTE: u64 = 60 * SECOND;
/// The soonest a timer can call.
const SOON_MS: u64 = 50;
/// How long one waits for its first money. Its time starts with that, so waiting takes
/// nothing off it.
pub const WAIT: u64 = 600 * SECOND;
/// The longest that one is here in all, as an operator replaces sessions now and then.
const LONGEST: u64 = 3 * 86_400 * SECOND;
/// The most programs in one budget. More would not fit into what is signed with a record.
pub const MANY: usize = 8;
/// The bytes for one program in the terms, and in what goes back to Stellar: two keys and an amount.
const EACH: usize = 80;
/// Small enough that no sum here can overflow.
pub const MOST: i128 = 1 << 50;

#[contract_exception]
pub enum BudgetError {
    AlreadyInitialized = 1,
    NotAllowed = 2,
    /// The record came from a contract other than this one's on Stellar.
    Stranger = 3,
    /// There is no such budget, or it is over.
    NotHere = 4,
    BadTerms = 5,
    BadAmount = 6,
    /// Its time is up.
    TooLate = 7,
    /// More than the budget allows for now. Waiting helps.
    TooFast = 8,
    /// Less than that is left.
    NotEnough = 9,
    NotOver = 10,
    /// More than the total that its owner signed.
    TooMuch = 11,
    /// That order was paid, or a higher one.
    OrderPaid = 12,
}

#[contract_type]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Config {
    pub port: Address<FlybyPortClient>,
    /// The budgets' contract on Stellar.
    pub home: StellarAddress,
    pub tasks: Address<FlybyTasksClient>,
    pub token: Address<ERC20Client>,
}

/// One that spends a budget.
#[contract_type]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Program {
    /// Its key.
    pub agent: ContractAddress,
    /// The only one it can pay.
    pub to: ContractAddress,
    /// The most it can spend at once. That much comes back over a minute.
    pub per_minute: i128,
    /// When it can spend `per_minute` at once again.
    pub full_at: TimePoint,
    pub spent: i128,
    /// The highest that it paid for.
    pub order: u64,
}

#[contract_type]
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Budget {
    /// Gets what is left, on Stellar.
    pub owner: StellarAddress,
    /// The only ones that can spend.
    pub programs: Vec<Program>,
    /// Before the first money, until when it waits for that.
    pub ends: TimePoint,
    /// How long it runs from the first money on, in nanoseconds.
    pub time: u64,
    /// The most that can be put in, and so the most that all of them can spend.
    pub total: i128,
    /// The only one who adds money, or anyone could start its time, or take the one place that a block has for its payments.
    pub from: ContractAddress,
    pub left: i128,
    pub spent: i128,
    pub over: bool,
    /// Once it is over: what went back to the owner, and in which block.
    pub returned: i128,
    pub over_in: i64,
}

/// One for each program of the budget.
#[derive(Event, Clone, Debug)]
pub struct FundEvent {
    #[topic]
    pub budget: u64,
    /// So that a program can wait for its budget wherever it runs.
    #[topic]
    pub agent: ContractAddress,
    pub amount: i128,
}

/// `order` is the program's own number for what this pays for. Another program may use the same one, also in the same budget.
#[derive(Event, Clone, Debug)]
pub struct PayEvent {
    #[topic]
    pub budget: u64,
    #[topic]
    pub to: ContractAddress,
    pub agent: ContractAddress,
    pub amount: i128,
    pub order: u64,
}

#[derive(Event, Clone, Debug)]
pub struct OverEvent {
    #[topic]
    pub budget: u64,
    pub spent: i128,
    pub returned: i128,
}

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Budgets {
    config: Value<Config>,
    /// By delegation.
    budgets: Map<u64, Value<Budget>>,
}

impl Budgets {
    fn running(&self, id: u64) -> Budget {
        let budget = self.budget(id).or_throw(BudgetError::NotHere);
        ensure(!budget.over, BudgetError::NotHere);
        budget
    }

    /// Has the timer end it once `time` is over, and says when that is.
    fn timer(&self, id: u64, time: u64) -> TimePoint {
        let wait = u32::try_from((time / MS + 1).max(SOON_MS)).ok();
        let tasks = self.config.get().tasks;
        tasks
            .client()
            .schedule(id, wait.or_throw(BudgetError::BadTerms), 1);
        TimePoint::new(*get_block_timepoint() + time)
    }

    /// Says that what is left of a budget is its owner's.
    fn hold(&self, id: u64, budget: &Budget) {
        let token = self.config.get().token;
        FlybyTokenClient::new(&token).hold_for(id, &budget.owner.stand_in(), budget.left);
    }

    fn finish(&mut self, id: u64, mut budget: Budget) {
        let (owner, spent) = (budget.owner, budget.spent);
        let returned = core::mem::take(&mut budget.left);
        (budget.over, budget.returned) = (true, returned);
        budget.over_in = *get_block_height();
        self.budgets.at_mut(&id).set_exclusive(&budget);
        let Config { port, token, .. } = self.config.get();
        if returned > 0 {
            FlybyTokenClient::new(&token).pay_out(&owner, returned);
            self.hold(id, &budget);
        }
        // Stellar looks up in the signed terms who paid whom, and how much. Nothing says that nothing was spent.
        budget
            .programs
            .sort_by(|one, other| one.agent.as_slice().cmp(other.agent.as_slice()));
        let mut paid = Vec::with_capacity(MANY * EACH);
        for program in budget.programs.iter().filter(|program| program.spent > 0) {
            paid.extend_from_slice(program.agent.as_slice());
            paid.extend_from_slice(program.to.as_slice());
            paid.extend_from_slice(&program.spent.to_be_bytes());
        }
        let state = paid.as_slice().try_into().ok();
        port.client()
            .release(id, state.or_throw(BudgetError::BadTerms));
        log_event(&OverEvent {
            budget: id,
            spent,
            returned,
        });
    }
}

#[contract(throws = BudgetError, emits(FundEvent, PayEvent, OverEvent))]
impl Budgets {
    pub fn initialize(&mut self, config: &Config) {
        ensure(
            self.config.try_get().none_if_missing().is_none(),
            BudgetError::AlreadyInitialized,
        );
        self.config.set_exclusive(config);
    }

    pub fn budget(&self, id: u64) -> Option<Budget> {
        self.budgets.at(&id).try_get().none_if_missing()
    }

    /// Adds to a budget, up to the total that its owner signed.
    pub fn fund(&mut self, id: u64, amount: i128) {
        let mut budget = self.running(id);
        ensure(get_caller() == budget.from, BudgetError::NotAllowed);
        let now = get_block_timepoint();
        ensure(now < budget.ends, BudgetError::TooLate);
        ensure(amount > 0 && amount <= MOST, BudgetError::BadAmount);
        if budget.left + budget.spent == 0 {
            budget.ends = self.timer(id, budget.time);
            for program in &mut budget.programs {
                program.full_at = now;
            }
        }
        budget.left += amount;
        ensure(
            budget.left + budget.spent <= budget.total,
            BudgetError::TooMuch,
        );
        self.budgets.at_mut(&id).set_exclusive(&budget);
        let token = self.config.get().token;
        token
            .client()
            .transfer_from(&get_caller(), &get_current_address(), amount);
        self.hold(id, &budget);
        for program in &budget.programs {
            log_event(&FundEvent {
                budget: id,
                agent: program.agent,
                amount,
            });
        }
    }

    /// Pays the one that the calling program may pay, if its limit and what is left for all of them allow it. Each `order` of a
    /// program has to be higher than its last, so that a call which is sent again pays once.
    pub fn pay(&mut self, id: u64, amount: i128, order: u64) {
        let mut budget = self.running(id);
        let agent = get_caller();
        let program = budget.programs.iter_mut().find(|one| one.agent == agent);
        let program = program.or_throw(BudgetError::NotAllowed);
        let to = program.to;
        let now = get_block_timepoint();
        ensure(now < budget.ends, BudgetError::TooLate);
        ensure(amount > 0, BudgetError::BadAmount);
        ensure(order > program.order, BudgetError::OrderPaid);
        ensure(amount <= program.per_minute, BudgetError::TooFast);
        // How long this much takes to come back, rounded up in the owner's favour.
        let time = (amount * MINUTE as i128 + program.per_minute - 1) / program.per_minute;
        let full_at = *program.full_at.max(now) + time as u64;
        ensure(full_at <= *now + MINUTE, BudgetError::TooFast);
        ensure(amount <= budget.left, BudgetError::NotEnough);
        program.full_at = TimePoint::new(full_at);
        program.spent += amount;
        program.order = order;
        budget.left -= amount;
        budget.spent += amount;
        // Exclusive, so two payments in one block, of whichever programs, cannot both spend the same money.
        self.budgets.at_mut(&id).set_exclusive(&budget);
        self.config
            .get()
            .token
            .client()
            .transfer(&to, amount);
        self.hold(id, &budget);
        log_event(&PayEvent {
            budget: id,
            agent,
            to,
            amount,
            order,
        });
    }

    /// Sends what is left to the owner, once the time is up. The timer does
    /// this; anyone may, so that no money hangs on it.
    pub fn close(&mut self, id: u64) {
        let budget = self.running(id);
        ensure(get_block_timepoint() >= budget.ends, BudgetError::NotOver);
        self.finish(id, budget);
        self.config.get().tasks.client().cancel(id);
    }
}

#[contract]
impl FlybyApp for Budgets {
    fn flyby_receive(
        &mut self,
        delegation: u64,
        app: &StellarAddress,
        _key: Key,
        _state: State,
        data: Data,
    ) {
        let config = self.config.get();
        ensure(config.port == get_caller(), BudgetError::NotAllowed);
        ensure(*app == config.home, BudgetError::Stranger);
        // Who adds the money, the seconds it runs, the most that can be put in, how many programs there are, for each its key, whom it
        // can pay and its limit, and the owner.
        let terms = data.as_slice().split_first_chunk::<32>();
        let (from, rest) = terms.or_throw(BudgetError::BadTerms);
        let (time, rest) = rest.split_first_chunk().or_throw(BudgetError::BadTerms);
        let (total, rest) = rest.split_first_chunk().or_throw(BudgetError::BadTerms);
        let (count, mut rest) = rest.split_first().or_throw(BudgetError::BadTerms);
        ensure(
            *count > 0 && usize::from(*count) <= MANY,
            BudgetError::BadTerms,
        );
        let mut programs: Vec<Program> = Vec::with_capacity(MANY);
        for _ in 0..*count {
            let (agent, others) = rest
                .split_first_chunk::<32>()
                .or_throw(BudgetError::BadTerms);
            let (to, others) = others
                .split_first_chunk::<32>()
                .or_throw(BudgetError::BadTerms);
            let (per_minute, others) = others.split_first_chunk().or_throw(BudgetError::BadTerms);
            rest = others;
            let (agent, to) = (ContractAddress::from(*agent), ContractAddress::from(*to));
            // A payment to this contract would belong to no budget.
            ensure(to != get_current_address(), BudgetError::BadTerms);
            // One key is one program, with one limit.
            ensure(
                programs.iter().all(|other| other.agent != agent),
                BudgetError::BadTerms,
            );
            let per_minute = i128::from_be_bytes(*per_minute);
            ensure(per_minute > 0 && per_minute <= MOST, BudgetError::BadTerms);
            programs.push(Program {
                agent,
                to,
                per_minute,
                full_at: get_block_timepoint(),
                spent: 0,
                order: 0,
            });
        }
        let total = i128::from_be_bytes(*total);
        ensure(total > 0 && total <= MOST, BudgetError::BadTerms);
        let time = u64::from_be_bytes(*time).checked_mul(SECOND);
        let time = time.or_throw(BudgetError::BadTerms);
        ensure(time <= LONGEST - WAIT, BudgetError::BadTerms);
        let ends = self.timer(delegation, WAIT);
        self.budgets.at_mut(&delegation).set_exclusive(&Budget {
            owner: StellarAddress::from_stellar(rest).or_throw(BudgetError::BadTerms),
            programs,
            ends,
            time,
            total,
            from: ContractAddress::from(*from),
            left: 0,
            spent: 0,
            over: false,
            returned: 0,
            over_in: 0,
        });
    }

    /// The owner ended it early, on Stellar.
    fn flyby_release(&mut self, delegation: u64) {
        let port = self.config.get().port;
        ensure(
            get_caller() == port.client().operator(),
            BudgetError::NotAllowed,
        );
        let budget = self.running(delegation);
        self.finish(delegation, budget);
        // A timer takes one of the 1,000 places that this contract has.
        self.config.get().tasks.client().cancel(delegation);
    }
}

#[contract]
impl FlybyTick for Budgets {
    fn flyby_tick(&mut self, id: u64) -> bool {
        ensure(
            self.config.get().tasks == get_caller(),
            BudgetError::NotAllowed,
        );
        // Someone may have closed it, or the owner ended it.
        if let Some(budget) = self.budget(id).filter(|budget| !budget.over) {
            self.finish(id, budget);
        }
        false
    }
}
