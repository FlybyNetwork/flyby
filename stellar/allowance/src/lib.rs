//! Money on Stellar that a program can spend within limits its owner signed.
//! It is an account: whoever is paid asks for an ordinary token transfer from
//! it, and Stellar has the limits checked here before it moves anything.
#![no_std]

use soroban_sdk::{
    auth::{Context, CustomAccountInterface},
    contract, contracterror, contractimpl, contracttype,
    crypto::Hash,
    symbol_short,
    token::TokenClient,
    Address, BytesN, Env, TryFromVal, Vec,
};

#[cfg(test)]
mod test;

/// The longest it can run, in seconds: 30 days.
const LONGEST: u64 = 2_592_000;
const MOST: i128 = 1 << 96;
/// Every payment reads them all.
const MOST_PAYEES: u32 = 20;
const MINUTE_MS: u64 = 60_000;
/// About a day more, in ledgers.
const SPARE: u32 = 17_280;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    BadLimit = 1,
    BadTime = 2,
    BadTotal = 3,
    BadPayees = 4,
    /// Its key signs only transfers of its token out of it.
    NotTransfer = 5,
    NotPayee = 6,
    BadAmount = 7,
    TooFast = 8,
    NotEnough = 9,
    TooLate = 10,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Allowance {
    pub owner: Address,
    /// The program's key.
    pub agent: BytesN<32>,
    pub token: Address,
    /// The only ones that it can pay.
    pub to: Vec<Address>,
    /// The most it can spend at once. That much comes back over a minute.
    pub per_minute: i128,
    /// The most it can spend in all.
    pub total: i128,
    pub spent: i128,
    /// When its time is up, in seconds since 1970.
    pub ends: u64,
    /// When all of `per_minute` is back, in milliseconds since 1970.
    pub full_at: u64,
}

#[contracttype]
enum Key {
    Allowance,
    /// The ledger that took a payment, by what its signature is of.
    Paid(BytesN<32>),
}

#[contract]
pub struct Account;

#[contractimpl]
impl Account {
    /// Takes `total` from the owner, for `agent` to spend within `time` seconds.
    pub fn __constructor(
        env: Env,
        owner: Address,
        agent: BytesN<32>,
        token: Address,
        to: Vec<Address>,
        per_minute: i128,
        time: u64,
        total: i128,
    ) -> Result<(), Error> {
        owner.require_auth();
        if per_minute <= 0 || per_minute > MOST {
            return Err(Error::BadLimit);
        }
        if time == 0 || time > LONGEST {
            return Err(Error::BadTime);
        }
        if total <= 0 || total > MOST {
            return Err(Error::BadTotal);
        }
        if to.is_empty() || to.len() > MOST_PAYEES {
            return Err(Error::BadPayees);
        }
        TokenClient::new(&env, &token).transfer(&owner, &env.current_contract_address(), &total);
        let allowance = Allowance {
            owner,
            agent,
            token,
            to,
            per_minute,
            total,
            spent: 0,
            ends: env.ledger().timestamp() + time,
            full_at: 0,
        };
        env.storage().instance().set(&Key::Allowance, &allowance);
        // Stellar archives what nobody renews. Who sends the next payment would pay to bring it back, and may refuse to.
        // A ledger takes about five seconds, and counts as four to be sure.
        let ledgers = (time / 4) as u32;
        env.storage()
            .instance()
            .extend_ttl(ledgers, ledgers + SPARE);
        Ok(())
    }

    pub fn allowance(env: Env) -> Allowance {
        env.storage().instance().get(&Key::Allowance).unwrap()
    }

    /// The ledger that took the payment whose signature is of `payload`, or none. This stays, so whoever lost an answer can
    /// tell at any time whether it was paid.
    pub fn paid(env: Env, payload: BytesN<32>) -> Option<u32> {
        env.storage().persistent().get(&Key::Paid(payload))
    }

    /// Ends it and sends what is left to the owner, who can do so at any time. Once its time is up anyone can, so
    /// that no money hangs on the owner.
    pub fn close(env: Env) -> i128 {
        let mut allowance = Self::allowance(env.clone());
        let now = env.ledger().timestamp();
        if now < allowance.ends {
            allowance.owner.require_auth();
            allowance.ends = now;
            env.storage().instance().set(&Key::Allowance, &allowance);
        }
        let here = env.current_contract_address();
        let token = TokenClient::new(&env, &allowance.token);
        let left = token.balance(&here);
        if left > 0 {
            token.transfer(&here, &allowance.owner, &left);
        }
        left
    }
}

#[contractimpl]
impl CustomAccountInterface for Account {
    type Signature = BytesN<64>;
    type Error = Error;

    /// Stellar asks this before each transfer that the program signed, and counts none that then fails. It logs no
    /// event: who settles payments for shops may refuse one that brings any besides the token's own.
    fn __check_auth(
        env: Env,
        payload: Hash<32>,
        signature: BytesN<64>,
        contexts: Vec<Context>,
    ) -> Result<(), Error> {
        let mut allowance = Self::allowance(env.clone());
        let payload: BytesN<32> = payload.into();
        env.crypto()
            .ed25519_verify(&allowance.agent, &payload.clone().into(), &signature);
        for context in contexts.iter() {
            allowance.pay(&env, context)?;
        }
        let storage = env.storage();
        storage.instance().set(&Key::Allowance, &allowance);
        // Costs nothing unless ledgers have come faster than was reckoned at the opening.
        let ledgers = (allowance.ends.saturating_sub(env.ledger().timestamp()) / 4) as u32;
        storage.instance().extend_ttl(ledgers, ledgers + SPARE);
        storage
            .persistent()
            .set(&Key::Paid(payload), &env.ledger().sequence());
        Ok(())
    }
}

impl Allowance {
    fn pay(&mut self, env: &Env, context: Context) -> Result<(), Error> {
        let Context::Contract(call) = context else {
            return Err(Error::NotTransfer);
        };
        if call.contract != self.token
            || call.fn_name != symbol_short!("transfer")
            || call.args.len() != 3
        {
            return Err(Error::NotTransfer);
        }
        let from = Address::try_from_val(env, &call.args.get_unchecked(0))
            .map_err(|_| Error::NotTransfer)?;
        if from != env.current_contract_address() {
            return Err(Error::NotTransfer);
        }
        let to = Address::try_from_val(env, &call.args.get_unchecked(1))
            .map_err(|_| Error::NotTransfer)?;
        let amount =
            i128::try_from_val(env, &call.args.get_unchecked(2)).map_err(|_| Error::NotTransfer)?;
        if !self.to.contains(&to) {
            return Err(Error::NotPayee);
        }
        if amount <= 0 {
            return Err(Error::BadAmount);
        }
        let now = env.ledger().timestamp();
        if now >= self.ends {
            return Err(Error::TooLate);
        }
        if amount > self.total - self.spent {
            return Err(Error::NotEnough);
        }
        if amount > self.per_minute {
            return Err(Error::TooFast);
        }
        // How long this much takes to come back, rounded up in the owner's favour.
        let back = (amount * i128::from(MINUTE_MS) + self.per_minute - 1) / self.per_minute;
        let now_ms = now * 1000;
        let full_at = self.full_at.max(now_ms) + back as u64;
        if full_at > now_ms + MINUTE_MS {
            return Err(Error::TooFast);
        }
        self.full_at = full_at;
        self.spent += amount;
        Ok(())
    }
}
