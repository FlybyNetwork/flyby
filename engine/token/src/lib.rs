//! A Stellar token on a session: the standard Thruput token, minted by the
//! port when a deposit arrives and destroyed when its holder exits.
#![cfg_attr(not(feature = "dev"), no_std)]

use flyby_engine::{ExitEvent, FlybyToken, HoldEvent, HoldTimesEvent, StellarAddress};
use thruput_erc20_if::*;
use thruput_sdk::storage::{Balance, Deletable, Map, Value};
use thruput_sdk::*;

thruput_sdk::declare_mock_contract!();

pub use thruput_erc20_if::{ERC20Client, ERC20Error};

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Token {
    minter: Value<ContractAddress>,
    balances: Map<ContractAddress, Balance>,
    allowances: Map<ContractAddress, Map<ContractAddress, Balance>>,
    supply: Balance,
    exited: Map<ContractAddress, Map<StellarAddress, Value<i128>>>,
}

impl Token {
    fn debit(&mut self, owner: &ContractAddress, amount: Amount) {
        ensure(amount >= 0, ERC20Error::TooLarge);
        self.balances
            .at_mut(owner)
            .try_decrease(amount)
            .or_throw(ERC20Error::TooLarge);
    }

    fn transfer_between(&mut self, from: &ContractAddress, to: &ContractAddress, amount: Amount) {
        self.debit(from, amount);
        self.balances
            .at_mut(to)
            .try_lazy_increase(amount)
            .or_throw(ERC20Error::TooLarge);
        TransferEvent::new(from, to, amount).log();
    }

    /// `player` sends out what was taken off a balance.
    fn send_out(&mut self, player: ContractAddress, to: &StellarAddress, amount: i128) {
        self.supply
            .try_decrease(amount)
            .or_throw(ERC20Error::TooLarge);
        // Exclusive: two exits in one block would both report the same total,
        // and one of them would never be paid.
        let mut mine = self.exited.at_mut(&player);
        let mut exited = mine.at_mut(to);
        let total = exited
            .try_get()
            .none_if_missing()
            .unwrap_or(0)
            .checked_add(amount)
            .or_throw(ERC20Error::TooLarge);
        exited.set_exclusive(&total);
        BurnEvent::new(&player, amount).log();
        log_event(&ExitEvent {
            player,
            to: *to,
            amount,
            total,
        });
    }
}

#[contract]
impl ERC20 for Token {
    fn initialize(&mut self, administrator: &ContractAddress) {
        ensure(
            self.minter.try_get().none_if_missing().is_none(),
            ERC20Error::AlreadyInitialized,
        );
        self.minter.set_exclusive(administrator);
    }

    fn transfer(&mut self, receiver: &ContractAddress, amount: Amount) {
        self.transfer_between(&get_caller(), receiver, amount);
    }

    fn transfer_from(
        &mut self,
        owner: &ContractAddress,
        receiver: &ContractAddress,
        amount: Amount,
    ) {
        ensure(amount >= 0, ERC20Error::TooLarge);
        self.allowances
            .at_mut(owner)
            .at_mut(&get_caller())
            .try_decrease(amount)
            .or_throw(ERC20Error::TooLarge);
        self.transfer_between(owner, receiver, amount);
    }

    fn adjust_allowance(&mut self, spender: &ContractAddress, difference: Difference) {
        let owner = get_caller();
        let mut mine = self.allowances.at_mut(&owner);
        let mut allowance = mine.at_mut(spender);
        if difference >= 0 {
            allowance.try_increase(difference)
        } else {
            allowance.try_decrease(difference.checked_neg().or_throw(ERC20Error::TooLarge))
        }
        .or_throw(ERC20Error::TooLarge);
        AllowanceChangeEvent::new(&owner, spender, difference).log();
    }

    fn delete_allowance(&mut self, spender: &ContractAddress) {
        let owner = get_caller();
        let removed = self.allowance(&owner, spender);
        self.allowances
            .at_mut(&owner)
            .at_mut(spender)
            .delete_exclusive();
        AllowanceDeleteEvent::new(&owner, spender, removed).log();
    }

    fn delete_balance(&mut self) {
        // It stays, as nothing: deleting takes a lock, with which its holder could keep a
        // deposit to them, and so every arrival after it, from ever being credited.
        ensure(self.get_balance() == 0, ERC20Error::BalanceNotZero);
    }

    fn allowance(&self, owner: &ContractAddress, spender: &ContractAddress) -> Amount {
        self.allowances.at(owner).at(spender).get()
    }

    fn get_balance_of(&self, addr: &ContractAddress) -> Amount {
        self.balances.at(addr).get()
    }

    fn get_balance(&self) -> Amount {
        self.get_balance_of(&get_caller())
    }

    fn mint(&mut self, receiver: &ContractAddress, amount: Amount) {
        ensure(
            get_caller() == self.minter.get(),
            ERC20Error::MustBeContractOwner,
        );
        ensure(amount >= 0, ERC20Error::TooLarge);
        self.supply
            .try_increase(amount)
            .or_throw(ERC20Error::TooLarge);
        self.balances
            .at_mut(receiver)
            .try_lazy_increase(amount)
            .or_throw(ERC20Error::TooLarge);
        MintEvent::new(receiver, amount).log();
    }

    fn total_supply(&self) -> Amount {
        self.supply.get()
    }
}

#[contract]
impl FlybyToken for Token {
    fn exit(&mut self, to: &StellarAddress, amount: i128) {
        ensure(amount > 0, ERC20Error::TooLarge);
        let player = get_caller();
        self.debit(&player, amount);
        self.send_out(player, to, amount);
    }

    fn pay_out(&mut self, to: &StellarAddress, amount: i128) {
        ensure(amount > 0, ERC20Error::TooLarge);
        let payer = get_caller();
        let stand_in = to.stand_in();
        self.debit(&payer, amount);
        TransferEvent::new(&payer, &stand_in, amount).log();
        self.send_out(stand_in, to, amount);
    }

    fn hold_for(&mut self, id: u64, player: &ContractAddress, amount: i128) {
        ensure(amount >= 0, ERC20Error::TooLarge);
        log_event(&HoldEvent {
            holder: get_caller(),
            player: *player,
            id,
            amount,
        });
    }

    fn hold_times(&mut self, id: u64, times: u32) {
        log_event(&HoldTimesEvent {
            holder: get_caller(),
            id,
            times,
        });
    }
}
