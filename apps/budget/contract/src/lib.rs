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
use thruput_sdk::storage::{Map, RCQ, Value};
use thruput_sdk::*;

thruput_sdk::declare_mock_contract!();

const MS: u64 = 1_000_000;
const SECOND: u64 = 1000 * MS;
const MINUTE: u64 = 60 * SECOND;
/// One timer looks after all budgets, as an app can have 1,000 at most and a stranger could take them all. This is its tag.
pub const TIMER: u64 = 0;
const TICK_MS: u32 = 1000;
/// The most budgets that it looks after in one call, which has to fit into a transaction. The others wait for the next one.
pub const EACH_TICK: usize = 32;
/// The most programs that these may have together. A call never frees memory, and each program takes 200 bytes of it.
pub const EACH_TICK_PROGRAMS: usize = 160;
/// And the most seconds that it catches up on, after a time in which nothing ran.
const CATCH_UP: u64 = 1000;
/// So late, a call has lost many blocks to others that change the same as it.
const LATE: u64 = SECOND + 500 * MS;
/// Later than this, it was dropped.
const DROPPED: u64 = 10 * SECOND;
/// How long one waits for its first money. Its time starts with that, so waiting takes
/// nothing off it.
pub const WAIT: u64 = 600 * SECOND;
/// The longest that one is here in all, as an operator replaces sessions now and then.
const LONGEST: u64 = 3 * 86_400 * SECOND;
/// The most programs in one budget. More would not fit into what is signed with a record.
pub const MANY: usize = 8;
/// The bytes for one program in the terms, and in what goes back to Stellar: two keys and an amount.
const EACH: usize = 80;
/// The bytes that stop a program: a budget's number and a key. The terms of a budget are always more.
const STOP: usize = 40;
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
    /// The owner stopped this program for good.
    Stopped = 13,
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
    /// The most it can spend at once. That much comes back over a minute. Zero once the owner stopped it.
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
pub struct StopEvent {
    #[topic]
    pub budget: u64,
    #[topic]
    pub agent: ContractAddress,
}

#[derive(Event, Clone, Debug)]
pub struct OverEvent {
    #[topic]
    pub budget: u64,
    pub spent: i128,
    pub returned: i128,
}

/// Another number in each block, that follows no beat. One that did could always leave out the same one.
fn shuffled() -> u64 {
    const ODD: u64 = 0x9E37_79B9_7F4A_7C15;
    let mixed = (*get_block_height() as u64).wrapping_mul(ODD);
    (mixed ^ (mixed >> 32)).wrapping_mul(ODD) >> 32
}

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Budgets {
    config: Value<Config>,
    /// By delegation.
    budgets: Map<u64, Value<Budget>>,
    /// The programs of each that its owner stopped. Not in the budget itself, or one that pays in every block could hold up its own
    /// stop.
    stopped: Map<u64, Value<Vec<ContractAddress>>>,
    /// Those that the timer looks after in each second. Any number can be put in the same one in one block.
    due: Map<u64, RCQ<u64>>,
    /// The last second that it is done with, and when it last ran.
    done: Value<(u64, TimePoint)>,
}

impl Budgets {
    fn running(&self, id: u64) -> Budget {
        let budget = self.budget(id).or_throw(BudgetError::NotHere);
        ensure(!budget.over, BudgetError::NotHere);
        budget
    }

    /// Has the timer look after one at `at`, or up to two seconds later.
    fn look_at(&mut self, id: u64, at: TimePoint) {
        let next = *get_block_timepoint() / SECOND + 1;
        let second = at.div_ceil(SECOND).max(next);
        self.due.at_mut(&second).insert(&id);
    }

    /// Starts the timer, or starts it again if it was dropped.
    fn keep_timer(&mut self) {
        let now = get_block_timepoint();
        let tasks = self.config.get().tasks;
        let timer = tasks.client().task(&get_current_address(), TIMER);
        if timer.is_some_and(|timer| *now <= *timer.due + DROPPED) {
            return;
        }
        tasks.client().schedule(TIMER, TICK_MS, u32::MAX);
        if self.done.try_get().none_if_missing().is_none() {
            self.done.set_exclusive(&(*now / SECOND, now));
        }
    }

    /// The owner stopped a program, on Stellar. What it can't spend any more stays for the others.
    fn stop(&mut self, id: u64, agent: ContractAddress) {
        let budget = self.running(id);
        let is_in = budget.programs.iter().any(|one| one.agent == agent);
        ensure(is_in, BudgetError::BadTerms);
        let mut stopped = self.stopped_in(id);
        if !stopped.contains(&agent) {
            stopped.push(agent);
            self.stopped.at_mut(&id).set_exclusive(&stopped);
        }
        log_event(&StopEvent { budget: id, agent });
    }

    fn stopped_in(&self, id: u64) -> Vec<ContractAddress> {
        let stopped = self.stopped.at(&id).try_get().none_if_missing();
        stopped.unwrap_or_default()
    }

    /// Says that what is left of a budget is its owner's.
    fn hold(&self, id: u64, budget: &Budget) {
        let token = self.config.get().token;
        FlybyTokenClient::new(&token).hold_for(id, &budget.owner.stand_in(), budget.left);
    }

    /// Ends a budget whose time is up. One that got its money while it waited is looked after once more, at its end. A record that is no
    /// budget told of a program to stop, and goes home with nothing in it. Gives how many programs it had to read.
    fn look_after(&mut self, id: u64) -> usize {
        let Some(budget) = self.budget(id) else {
            let port = self.config.get().port;
            port.client().release(id, Default::default());
            return 0;
        };
        let read = budget.programs.len();
        // Someone may have closed it, or the owner ended it.
        if !budget.over && get_block_timepoint() >= budget.ends {
            self.finish(id, budget);
        }
        read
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
        budget.programs.retain(|program| program.spent > 0);
        let mut paid = Vec::with_capacity(budget.programs.len() * EACH);
        for program in &budget.programs {
            paid.extend_from_slice(program.agent.as_slice());
            paid.extend_from_slice(program.to.as_slice());
            paid.extend_from_slice(&program.spent.to_be_bytes());
        }
        // It takes the bytes as they are. A copy would take the memory of another budget.
        let state = State::try_from(paid).ok();
        port.client()
            .release(id, state.or_throw(BudgetError::BadTerms));
        log_event(&OverEvent {
            budget: id,
            spent,
            returned,
        });
    }
}

#[contract(throws = BudgetError, emits(FundEvent, PayEvent, StopEvent, OverEvent))]
impl Budgets {
    pub fn initialize(&mut self, config: &Config) {
        ensure(
            self.config.try_get().none_if_missing().is_none(),
            BudgetError::AlreadyInitialized,
        );
        self.config.set_exclusive(config);
    }

    pub fn budget(&self, id: u64) -> Option<Budget> {
        let mut budget = self.budgets.at(&id).try_get().none_if_missing()?;
        for agent in self.stopped_in(id) {
            for program in budget.programs.iter_mut().filter(|one| one.agent == agent) {
                program.per_minute = 0;
            }
        }
        Some(budget)
    }

    /// Adds to a budget, up to the total that its owner signed.
    pub fn fund(&mut self, id: u64, amount: i128) {
        let mut budget = self.running(id);
        ensure(get_caller() == budget.from, BudgetError::NotAllowed);
        let now = get_block_timepoint();
        ensure(now < budget.ends, BudgetError::TooLate);
        ensure(amount > 0 && amount <= MOST, BudgetError::BadAmount);
        if budget.left + budget.spent == 0 {
            budget.ends = TimePoint::new(*now + budget.time);
            self.look_at(id, budget.ends);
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
        ensure(program.per_minute > 0, BudgetError::Stopped);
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
        self.config.get().token.client().transfer(&to, amount);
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
        // Another record only brings the word to stop a program: the budget's number here, and the program's key. The port takes no
        // call while it makes this one, so the timer sends it home.
        if let Ok(stop) = <&[u8; STOP]>::try_from(data.as_slice()) {
            let (id, agent) = stop
                .split_first_chunk::<8>()
                .or_throw(BudgetError::BadTerms);
            let agent = agent.first_chunk::<32>().or_throw(BudgetError::BadTerms);
            self.stop(u64::from_be_bytes(*id), ContractAddress::from(*agent));
            self.keep_timer();
            return self.look_at(delegation, get_block_timepoint());
        }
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
        let ends = TimePoint::new(*get_block_timepoint() + WAIT);
        self.keep_timer();
        self.look_at(delegation, ends);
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
    }
}

#[contract]
impl FlybyTick for Budgets {
    fn flyby_tick(&mut self, _tag: u64) -> bool {
        ensure(
            self.config.get().tasks == get_caller(),
            BudgetError::NotAllowed,
        );
        // Nothing here may fail, or the timer would be dropped, and with it all that wait for it.
        let now = get_block_timepoint();
        let (mut done, last) = self.done.get();
        let until = (*now / SECOND).min(done + CATCH_UP);
        let mut ids = Vec::new();
        while done < until && ids.len() < EACH_TICK {
            match self.due.at_mut(&(done + 1)).try_consume() {
                Ok(id) => ids.push(id),
                Err(_) => done += 1,
            }
        }
        // This one is lost as a whole to a call that changes the same in the same block, like a payout to the same address, and runs
        // again in the next block. Late after that, it goes on with one alone, with another in each block or with none, and the rest
        // waits for the next second. So whoever is held up holds up no others.
        let is_late = *now > *last + LATE;
        let turn = shuffled() % (ids.len() as u64 + 1);
        let mut room = EACH_TICK_PROGRAMS;
        for (i, id) in (0..).zip(ids) {
            if (is_late && i != turn) || room < MANY {
                self.look_at(id, now);
            } else {
                room -= self.look_after(id);
            }
        }
        self.done.set_exclusive(&(done, now));
        true
    }
}
