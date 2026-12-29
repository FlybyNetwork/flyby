//! Budget: lets a program spend, within limits its owner signed on Stellar. It
//! has a key of its own, one address it can pay, a limit that refills over a minute,
//! and must stop at a set time. What it did not spend then goes to the owner on Stellar. Its Stellar
//! half is `apps/budget/stellar`.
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

#[contract_type]
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Budget {
    /// Gets what is left, on Stellar.
    pub owner: StellarAddress,
    /// The program's key, the only one that can spend.
    pub agent: ContractAddress,
    /// The only one it can pay.
    pub to: ContractAddress,
    /// The most it can spend at once. That much comes back over a minute.
    pub per_minute: i128,
    /// Before the first money, until when it waits for that.
    pub ends: TimePoint,
    /// How long it runs from the first money on, in nanoseconds.
    pub time: u64,
    /// The most that can be put in.
    pub total: i128,
    /// The only one who adds money, or anyone could start its time, or take the one place that a block has for its payments.
    pub from: ContractAddress,
    pub left: i128,
    pub spent: i128,
    /// When it can spend `per_minute` at once again.
    pub full_at: TimePoint,
    pub over: bool,
    /// Once it is over: what went back to the owner, and in which block.
    pub returned: i128,
    pub over_in: i64,
    /// The highest that was paid for.
    pub order: u64,
}

#[derive(Event, Clone, Debug)]
pub struct FundEvent {
    #[topic]
    pub budget: u64,
    /// So that a program can wait for its budget wherever it runs.
    #[topic]
    pub agent: ContractAddress,
    pub amount: i128,
}

/// `order` is the program's own number for what this pays for. Another budget may use the same one.
#[derive(Event, Clone, Debug)]
pub struct PayEvent {
    #[topic]
    pub budget: u64,
    #[topic]
    pub to: ContractAddress,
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

    /// Says that what is left of a budget is its owner's.
    fn hold(&self, id: u64, budget: &Budget) {
        let token = self.config.get().token;
        FlybyTokenClient::new(&token).hold_for(id, &budget.owner.stand_in(), budget.left);
    }

    /// Ends a budget whose time is up. One that got its money while it waited is looked after once more, at its end.
    fn look_after(&mut self, id: u64) {
        // Someone may have closed it, or the owner ended it.
        let budget = self.budget(id).filter(|budget| !budget.over);
        if let Some(budget) = budget.filter(|budget| get_block_timepoint() >= budget.ends) {
            self.finish(id, budget);
        }
    }

    fn finish(&mut self, id: u64, mut budget: Budget) {
        let Budget {
            owner,
            agent,
            to,
            spent,
            ..
        } = budget;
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
        let mut paid = [0; 80];
        paid[..32].copy_from_slice(agent.as_slice());
        paid[32..64].copy_from_slice(to.as_slice());
        paid[64..].copy_from_slice(&spent.to_be_bytes());
        let paid = if spent > 0 { &paid[..] } else { &[] };
        let state = paid.try_into().ok();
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
            budget.ends = TimePoint::new(*now + budget.time);
            self.look_at(id, budget.ends);
            budget.full_at = now;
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
        log_event(&FundEvent {
            budget: id,
            agent: budget.agent,
            amount,
        });
    }

    /// Pays the one it is for out of the budget, if its limits allow. Each `order` has to be higher than the last, so that a call
    /// which is sent again pays once.
    pub fn pay(&mut self, id: u64, amount: i128, order: u64) {
        let mut budget = self.running(id);
        ensure(get_caller() == budget.agent, BudgetError::NotAllowed);
        let now = get_block_timepoint();
        ensure(now < budget.ends, BudgetError::TooLate);
        ensure(amount > 0, BudgetError::BadAmount);
        ensure(order > budget.order, BudgetError::OrderPaid);
        ensure(amount <= budget.per_minute, BudgetError::TooFast);
        // How long this much takes to come back, rounded up in the owner's favour.
        let time = (amount * MINUTE as i128 + budget.per_minute - 1) / budget.per_minute;
        let full_at = *budget.full_at.max(now) + time as u64;
        ensure(full_at <= *now + MINUTE, BudgetError::TooFast);
        ensure(amount <= budget.left, BudgetError::NotEnough);
        budget.full_at = TimePoint::new(full_at);
        budget.left -= amount;
        budget.spent += amount;
        budget.order = order;
        // Exclusive, so two payments in one block cannot both spend the same money.
        self.budgets.at_mut(&id).set_exclusive(&budget);
        self.config
            .get()
            .token
            .client()
            .transfer(&budget.to, amount);
        self.hold(id, &budget);
        log_event(&PayEvent {
            budget: id,
            to: budget.to,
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
        // Who adds the money, the program's key, whom it can pay, its limit, the seconds it
        // runs, the most that can be put in, and the owner.
        let terms = data.as_slice().split_first_chunk::<32>();
        let (from, rest) = terms.or_throw(BudgetError::BadTerms);
        let (agent, rest) = rest
            .split_first_chunk::<32>()
            .or_throw(BudgetError::BadTerms);
        let (to, rest) = rest
            .split_first_chunk::<32>()
            .or_throw(BudgetError::BadTerms);
        let to = ContractAddress::from(*to);
        // A payment to this contract would belong to no budget.
        ensure(to != get_current_address(), BudgetError::BadTerms);
        let (per_minute, rest) = rest.split_first_chunk().or_throw(BudgetError::BadTerms);
        let (time, rest) = rest.split_first_chunk().or_throw(BudgetError::BadTerms);
        let (total, owner) = rest.split_first_chunk().or_throw(BudgetError::BadTerms);
        let per_minute = i128::from_be_bytes(*per_minute);
        ensure(per_minute > 0 && per_minute <= MOST, BudgetError::BadTerms);
        let total = i128::from_be_bytes(*total);
        ensure(total > 0 && total <= MOST, BudgetError::BadTerms);
        let time = u64::from_be_bytes(*time).checked_mul(SECOND);
        let time = time.or_throw(BudgetError::BadTerms);
        ensure(time <= LONGEST - WAIT, BudgetError::BadTerms);
        let ends = TimePoint::new(*get_block_timepoint() + WAIT);
        self.keep_timer();
        self.look_at(delegation, ends);
        self.budgets.at_mut(&delegation).set_exclusive(&Budget {
            owner: StellarAddress::from_stellar(owner).or_throw(BudgetError::BadTerms),
            agent: ContractAddress::from(*agent),
            to,
            per_minute,
            ends,
            time,
            total,
            from: ContractAddress::from(*from),
            left: 0,
            spent: 0,
            full_at: get_block_timepoint(),
            over: false,
            returned: 0,
            over_in: 0,
            order: 0,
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
        for (i, id) in (0..).zip(ids) {
            if is_late && i != turn {
                self.look_at(id, now);
            } else {
                self.look_after(id);
            }
        }
        self.done.set_exclusive(&(done, now));
        true
    }
}
