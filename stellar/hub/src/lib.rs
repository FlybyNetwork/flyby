//! The door between Stellar and Flyby sessions.
//!
//! Contracts hand records to an operator here, and the operator's signers
//! commit new state back. Tokens cross the same way, held by the hub.
//! Anyone may register as an operator; apps and users choose whom to trust.
//!
//! What an operator can never do, whatever it signs:
//! - touch a record that was not delegated to it, or that has been released;
//! - apply the same commit twice, or commits out of order;
//! - pay out more of a token than was deposited with that operator;
//! - use one signed cash-out twice;
//! - use a signature on another hub, network or operator;
//! - commit what the app's own contract refuses, to a record that was handed over with
//!   `delegate_checked`.
//!
//! An operator can change its signers, with the owner's account and as many of the
//! present signers as sign a commit, its own among them. Whoever has all of those can
//! take the money anyway. So it helps when a key of a council is stolen or lost, or
//! before one is. It saves no operator that signs alone and whose key is stolen, and
//! none that has lost its own key.
#![no_std]

use flyby_stellar::{ActionClient, AppClient, CheckClient, Record};
use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token::TokenClient,
    xdr::ToXdr, Address, Bytes, BytesN, Env, IntoVal, String, Symbol, Val, Vec,
};

#[cfg(test)]
mod test;
#[cfg(feature = "testutils")]
pub mod testutils;

/// About 30 days of ledgers; entries are topped up when under half of it.
const TTL: u32 = 518_400;
/// About an hour: how long an operator has to answer a request for a record.
const ROLLBACK_WAIT: u32 = 720;
/// About a day: how long everyone has before an operator's new signers can take over.
const SIGNERS_WAIT: u32 = 17_280;
/// About six days: how long they then have. A forgotten change must not wait for its keys to leak.
const SIGNERS_OPEN: u32 = 103_680;
/// Stellar storage keys are limited to 250 bytes, ours included.
const MAX_KEY: u32 = 128;
/// The session engine takes in nothing larger.
const MAX_STATE: u32 = 4096;
const MAX_DATA: u32 = 768;
const MAX_URL: u32 = 200;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    BadSigners = 1,
    NoOperator = 2,
    BadAmount = 3,
    OverCap = 4,
    NothingDue = 5,
    Underfunded = 6,
    NotEnoughSignatures = 7,
    BadSignatureOrder = 8,
    AlreadyDelegated = 9,
    NotDelegated = 10,
    WrongOperator = 11,
    WrongCommit = 12,
    EmptyBundle = 13,
    TooEarly = 14,
    BadToken = 15,
    TooLarge = 16,
    TooLate = 17,
    /// The app's `flyby_check` did not allow a commit.
    Refused = 40,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Operator {
    pub owner: Address,
    /// Ed25519 keys. A statement needs `threshold` of them.
    pub signers: Vec<BytesN<32>>,
    pub threshold: u32,
    /// Delegations and deposits so far. They share one gapless sequence, so
    /// the session can process them in order and see if it missed one.
    pub arrivals: u64,
}

/// One operator's holding of one token.
#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Pool {
    /// Most it may hold. Zero, the default, refuses deposits.
    pub cap: i128,
    pub deposited: i128,
    pub paid: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Commit {
    pub key: Bytes,
    pub delegation: u64,
    /// The record's `commits` until now. A bundle sent again after it landed
    /// unseen no longer fits.
    pub after: u64,
    /// Higher than `after`. A gap means newer state replaced what had not been
    /// sent yet.
    pub number: u64,
    pub state: Bytes,
    /// Give the record back to the app.
    pub release: bool,
}

/// A record, and whether its app has to allow each commit. That stays as it is until it is home.
#[contracttype]
pub struct Lent {
    pub record: Record,
    pub checked: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct ActionCall {
    /// Rises with each action of an app, and may skip. One that is not above
    /// the last to run has had its turn, so sending it again does nothing.
    pub number: u64,
    pub contract: Address,
    pub data: Bytes,
}

/// What an operator holds of one app.
#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Held {
    pub records: u32,
    /// The number of the last action that ran.
    pub action: u64,
}

/// Signed by the operator: commits of one app that land together, then actions.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Bundle {
    pub domain: Symbol,
    pub network: BytesN<32>,
    pub hub: Address,
    pub operator: u32,
    pub app: Address,
    pub commits: Vec<Commit>,
    pub actions: Vec<ActionCall>,
}

/// Signed by the operator: "`player` has sent `total` to `to` so far".
/// The total is per destination, so statements can land in any order.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CashOut {
    pub domain: Symbol,
    pub network: BytesN<32>,
    pub hub: Address,
    pub operator: u32,
    pub token: Address,
    pub player: BytesN<32>,
    pub to: Address,
    pub total: i128,
}

/// The last change of an operator's signers.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SignerChange {
    /// Counts the operator's changes, so that none is signed for twice.
    pub number: u64,
    pub signers: Vec<BytesN<32>>,
    pub threshold: u32,
    /// The ledger from which they can take over. Nothing once they have.
    pub from: Option<u32>,
}

/// Signed by the present signers to change them, and by the new ones to take over.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct NewSigners {
    pub domain: Symbol,
    pub network: BytesN<32>,
    pub hub: Address,
    pub operator: u32,
    pub number: u64,
    pub signers: Vec<BytesN<32>>,
    pub threshold: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Signature {
    /// Position in the operator's signer list.
    pub signer: u32,
    pub signature: BytesN<64>,
}

#[contracttype]
enum Key {
    Operators,
    Operator(u32),
    Record(Address, Bytes),
    Held(u32, Address),
    Pool(u32, Address),
    Paid(u32, Address, BytesN<32>, Address),
    Url(u32),
    SignerChange(u32),
}

#[contractevent]
pub struct OperatorRegistered {
    #[topic]
    pub operator: u32,
    pub owner: Address,
}

#[contractevent]
pub struct SignersChanging {
    #[topic]
    pub operator: u32,
    pub number: u64,
    pub signers: Vec<BytesN<32>>,
    pub threshold: u32,
    pub from: u32,
}

#[contractevent]
pub struct SignersChanged {
    #[topic]
    pub operator: u32,
    pub number: u64,
}

#[contractevent]
pub struct Delegated {
    #[topic]
    pub operator: u32,
    #[topic]
    pub app: Address,
    pub arrival: u64,
    pub engine_app: BytesN<32>,
    pub key: Bytes,
    pub state: Bytes,
    pub data: Bytes,
}

#[contractevent]
pub struct Deposited {
    #[topic]
    pub operator: u32,
    #[topic]
    pub token: Address,
    pub arrival: u64,
    pub player: BytesN<32>,
    pub from: Address,
    pub amount: i128,
}

#[contractevent]
pub struct Committed {
    #[topic]
    pub operator: u32,
    #[topic]
    pub app: Address,
    pub key: Bytes,
    pub delegation: u64,
    pub number: u64,
    pub released: bool,
}

#[contractevent]
pub struct ActionRan {
    #[topic]
    pub operator: u32,
    #[topic]
    pub app: Address,
    pub number: u64,
    pub contract: Address,
    pub ok: bool,
}

#[contractevent]
pub struct UndelegationRequested {
    #[topic]
    pub operator: u32,
    #[topic]
    pub app: Address,
    pub key: Bytes,
    pub delegation: u64,
    pub rollback_from: u32,
}

#[contractevent]
pub struct RolledBack {
    #[topic]
    pub operator: u32,
    #[topic]
    pub app: Address,
    pub key: Bytes,
    pub delegation: u64,
}

#[contractevent]
pub struct CashedOut {
    #[topic]
    pub operator: u32,
    #[topic]
    pub token: Address,
    pub player: BytesN<32>,
    pub to: Address,
    pub amount: i128,
    pub total: i128,
}

#[contract]
pub struct FlybyHub;

#[contractimpl]
impl FlybyHub {
    /// The first signer is the operator itself: nothing is taken without it. The
    /// others are its council. `threshold` counts all of them. An operator could show
    /// its members different histories and have each signed by some, so any two sets
    /// of signers must share two members, or be everyone.
    pub fn register_operator(
        env: Env,
        owner: Address,
        signers: Vec<BytesN<32>>,
        threshold: u32,
    ) -> Result<u32, Error> {
        owner.require_auth();
        check_signers(&signers, threshold)?;
        let instance = env.storage().instance();
        let id: u32 = instance.get(&Key::Operators).unwrap_or(0) + 1;
        instance.set(&Key::Operators, &id);
        let operator = Operator {
            owner: owner.clone(),
            signers,
            threshold,
            arrivals: 0,
        };
        save(&env, &Key::Operator(id), &operator);
        OperatorRegistered {
            operator: id,
            owner,
        }
        .publish(&env);
        Ok(id)
    }

    pub fn operator(env: Env, operator: u32) -> Result<Operator, Error> {
        load_operator(&env, operator)
    }

    /// Announces new signers, who can take over a day later with `accept_signers`.
    /// It needs all that a commit needs, so nobody gains a way to the money: the
    /// owner, and the threshold of the present signers with the operator's own first.
    ///
    /// Until then the present signers stay, and what they signed can still be sent.
    /// Another change replaces this one, and one to the present signers cancels it.
    pub fn change_signers(
        env: Env,
        operator: u32,
        signers: Vec<BytesN<32>>,
        threshold: u32,
        signatures: Vec<Signature>,
    ) -> Result<u32, Error> {
        let op = load_operator(&env, operator)?;
        op.owner.require_auth();
        check_signers(&signers, threshold)?;
        let last = Self::signer_change(env.clone(), operator);
        let from = env.ledger().sequence() + SIGNERS_WAIT;
        let change = SignerChange {
            number: last.map_or(0, |c| c.number) + 1,
            signers,
            threshold,
            from: Some(from),
        };
        let message = new_signers(&env, "flyby_change_signers_v1", operator, &change);
        check_signatures(&env, &op, message, &signatures)?;
        save(&env, &Key::SignerChange(operator), &change);
        SignersChanging {
            operator,
            number: change.number,
            signers: change.signers,
            threshold,
            from,
        }
        .publish(&env);
        Ok(from)
    }

    /// Puts the announced signers in place of the present ones, within a week of the
    /// announcement. Every new one signs, not only the threshold, so a mistyped or lost
    /// key cannot get in unseen. Anyone may send it.
    pub fn accept_signers(
        env: Env,
        operator: u32,
        signatures: Vec<Signature>,
    ) -> Result<(), Error> {
        let mut op = load_operator(&env, operator)?;
        let mut change = Self::signer_change(env.clone(), operator).ok_or(Error::TooEarly)?;
        match change.from {
            Some(ledger) if env.ledger().sequence() >= ledger + SIGNERS_OPEN => {
                return Err(Error::TooLate)
            }
            Some(ledger) if env.ledger().sequence() >= ledger => {}
            _ => return Err(Error::TooEarly),
        }
        op.signers = change.signers.clone();
        op.threshold = op.signers.len();
        let message = new_signers(&env, "flyby_accept_signers_v1", operator, &change);
        check_signatures(&env, &op, message, &signatures)?;
        op.threshold = change.threshold;
        save(&env, &Key::Operator(operator), &op);
        change.from = None;
        save(&env, &Key::SignerChange(operator), &change);
        SignersChanged {
            operator,
            number: change.number,
        }
        .publish(&env);
        Ok(())
    }

    pub fn signer_change(env: Env, operator: u32) -> Option<SignerChange> {
        let key = Key::SignerChange(operator);
        env.storage().persistent().get(&key)
    }

    /// Says where the operator's session answers, so that whoever finds one of its
    /// records here can reach it.
    pub fn set_url(env: Env, operator: u32, url: String) -> Result<(), Error> {
        load_operator(&env, operator)?.owner.require_auth();
        if url.len() > MAX_URL {
            return Err(Error::TooLarge);
        }
        save(&env, &Key::Url(operator), &url);
        Ok(())
    }

    pub fn url(env: Env, operator: u32) -> Option<String> {
        env.storage().persistent().get(&Key::Url(operator))
    }

    // Records

    pub fn delegate(
        env: Env,
        app: Address,
        key: Bytes,
        state: Bytes,
        operator: u32,
        engine_app: BytesN<32>,
        data: Bytes,
    ) -> Result<u64, Error> {
        lend(&env, app, key, state, operator, engine_app, data, false)
    }

    /// The same, but the app's `flyby_check` has to allow each commit and the release.
    pub fn delegate_checked(
        env: Env,
        app: Address,
        key: Bytes,
        state: Bytes,
        operator: u32,
        engine_app: BytesN<32>,
        data: Bytes,
    ) -> Result<u64, Error> {
        lend(&env, app, key, state, operator, engine_app, data, true)
    }

    /// Applies commits of `app`'s records, then runs the actions that have not
    /// run yet. The commits land together or not at all, so one that its app
    /// refuses stops the others and the actions. A failed action is reported in
    /// an event, does not undo them, and has had its turn.
    ///
    /// Actions may come without commits, but only from an operator that holds
    /// a record of `app`: that is what lets it speak for the app.
    ///
    /// Only the operator's owner may send it: a stranger could send the same
    /// bundle with too few resources and make its actions fail.
    pub fn commit(
        env: Env,
        operator: u32,
        app: Address,
        commits: Vec<Commit>,
        actions: Vec<ActionCall>,
        signatures: Vec<Signature>,
    ) -> Result<(), Error> {
        let op = load_operator(&env, operator)?;
        op.owner.require_auth();
        if commits.is_empty() {
            if actions.is_empty() {
                return Err(Error::EmptyBundle);
            }
            if Self::held(env.clone(), operator, app.clone()).records == 0 {
                return Err(Error::NotDelegated);
            }
        }
        let bundle = Bundle {
            domain: Symbol::new(&env, "flyby_bundle_v1"),
            network: env.ledger().network_id(),
            hub: env.current_contract_address(),
            operator,
            app: app.clone(),
            commits: commits.clone(),
            actions: actions.clone(),
        };
        check_signatures(&env, &op, bundle.to_xdr(&env), &signatures)?;

        for c in commits.iter() {
            let Lent {
                mut record,
                checked,
            } = load_record(&env, &app, &c.key)?;
            if record.operator != operator {
                return Err(Error::WrongOperator);
            }
            if record.delegation != c.delegation || record.commits != c.after || c.number <= c.after
            {
                return Err(Error::WrongCommit);
            }
            if c.state.len() > MAX_STATE {
                return Err(Error::TooLarge);
            }
            if checked && c.state != record.state {
                let check = CheckClient::new(&env, &app);
                match check.try_flyby_check(&c.key, &record.state, &c.state) {
                    Ok(Ok(())) => {}
                    _ => return Err(Error::Refused),
                }
            }
            let slot = Key::Record(app.clone(), c.key.clone());
            if c.release {
                give_up(&env, operator, &app, &slot);
                AppClient::new(&env, &app).flyby_undelegate(&c.key, &c.state);
            } else {
                record.commits = c.number;
                record.state = c.state;
                save(&env, &slot, &Lent { record, checked });
            }
            Committed {
                operator,
                app: app.clone(),
                key: c.key,
                delegation: c.delegation,
                number: c.number,
                released: c.release,
            }
            .publish(&env);
        }
        let slot = Key::Held(operator, app.clone());
        for a in actions.iter() {
            let mut held = Self::held(env.clone(), operator, app.clone());
            if a.number <= held.action {
                continue;
            }
            held.action = a.number;
            save(&env, &slot, &held);
            let ran = ActionClient::new(&env, &a.contract).try_flyby_action(&app, &a.data);
            ActionRan {
                operator,
                app: app.clone(),
                number: a.number,
                contract: a.contract,
                ok: matches!(ran, Ok(Ok(()))),
            }
            .publish(&env);
        }
        Ok(())
    }

    pub fn request_undelegation(env: Env, app: Address, key: Bytes) -> Result<u32, Error> {
        app.require_auth();
        let Lent {
            mut record,
            checked,
        } = load_record(&env, &app, &key)?;
        if let Some(ledger) = record.rollback_from {
            return Ok(ledger);
        }
        let rollback_from = env.ledger().sequence() + ROLLBACK_WAIT;
        record.rollback_from = Some(rollback_from);
        let (operator, delegation) = (record.operator, record.delegation);
        let slot = Key::Record(app.clone(), key.clone());
        save(&env, &slot, &Lent { record, checked });
        UndelegationRequested {
            operator,
            app,
            key,
            delegation,
            rollback_from,
        }
        .publish(&env);
        Ok(rollback_from)
    }

    pub fn rollback(env: Env, app: Address, key: Bytes) -> Result<Bytes, Error> {
        app.require_auth();
        let Lent { record, .. } = load_record(&env, &app, &key)?;
        match record.rollback_from {
            Some(ledger) if env.ledger().sequence() >= ledger => {}
            _ => return Err(Error::TooEarly),
        }
        let slot = Key::Record(app.clone(), key.clone());
        give_up(&env, record.operator, &app, &slot);
        RolledBack {
            operator: record.operator,
            app,
            key,
            delegation: record.delegation,
        }
        .publish(&env);
        Ok(record.state)
    }

    pub fn record(env: Env, app: Address, key: Bytes) -> Option<Record> {
        load_record(&env, &app, &key).ok().map(|lent| lent.record)
    }

    /// Whether the app has to allow each commit of this record.
    pub fn checked(env: Env, app: Address, key: Bytes) -> bool {
        load_record(&env, &app, &key).is_ok_and(|lent| lent.checked)
    }

    pub fn held(env: Env, operator: u32, app: Address) -> Held {
        let key = Key::Held(operator, app);
        env.storage().persistent().get(&key).unwrap_or_default()
    }

    // Tokens

    pub fn set_cap(env: Env, operator: u32, token: Address, cap: i128) -> Result<(), Error> {
        load_operator(&env, operator)?.owner.require_auth();
        if cap < 0 {
            return Err(Error::BadAmount);
        }
        let mut pool = Self::pool(env.clone(), operator, token.clone());
        pool.cap = cap;
        save(&env, &Key::Pool(operator, token), &pool);
        Ok(())
    }

    /// Credits `amount` to `player`, any address on the session engine.
    pub fn deposit(
        env: Env,
        from: Address,
        operator: u32,
        token: Address,
        player: BytesN<32>,
        amount: i128,
    ) -> Result<u64, Error> {
        from.require_auth();
        if amount <= 0 {
            return Err(Error::BadAmount);
        }
        let mut pool = Self::pool(env.clone(), operator, token.clone());
        if amount > pool.cap - (pool.deposited - pool.paid) {
            return Err(Error::OverCap);
        }
        let arrival = next_arrival(&env, operator)?;
        pool.deposited += amount;
        save(&env, &Key::Pool(operator, token.clone()), &pool);

        // Operators share the hub's balance of a token, so one that delivers
        // less than it says would be paid out of the others' deposits.
        let hub = env.current_contract_address();
        let client = TokenClient::new(&env, &token);
        let before = client.balance(&hub);
        client.transfer(&from, &hub, &amount);
        if client.balance(&hub) - before != amount {
            return Err(Error::BadToken);
        }
        Deposited {
            operator,
            token,
            arrival,
            player,
            from,
            amount,
        }
        .publish(&env);
        Ok(arrival)
    }

    /// Pays `to` whatever part of `total` it has not had yet.
    /// Anyone may send it: the signatures fix who is paid and how much.
    pub fn cash_out(
        env: Env,
        operator: u32,
        token: Address,
        player: BytesN<32>,
        to: Address,
        total: i128,
        signatures: Vec<Signature>,
    ) -> Result<i128, Error> {
        let op = load_operator(&env, operator)?;
        let message = CashOut {
            domain: Symbol::new(&env, "flyby_cash_out_v1"),
            network: env.ledger().network_id(),
            hub: env.current_contract_address(),
            operator,
            token: token.clone(),
            player: player.clone(),
            to: to.clone(),
            total,
        };
        check_signatures(&env, &op, message.to_xdr(&env), &signatures)?;

        let before = Self::paid(
            env.clone(),
            operator,
            token.clone(),
            player.clone(),
            to.clone(),
        );
        if total <= before {
            return Err(Error::NothingDue);
        }
        let amount = total - before;
        let mut pool = Self::pool(env.clone(), operator, token.clone());
        if amount > pool.deposited - pool.paid {
            return Err(Error::Underfunded);
        }
        pool.paid += amount;
        save(&env, &Key::Pool(operator, token.clone()), &pool);
        save(
            &env,
            &Key::Paid(operator, token.clone(), player.clone(), to.clone()),
            &total,
        );
        TokenClient::new(&env, &token).transfer(&env.current_contract_address(), &to, &amount);
        CashedOut {
            operator,
            token,
            player,
            to,
            amount,
            total,
        }
        .publish(&env);
        Ok(amount)
    }

    pub fn pool(env: Env, operator: u32, token: Address) -> Pool {
        env.storage()
            .persistent()
            .get(&Key::Pool(operator, token))
            .unwrap_or_default()
    }

    /// Total paid to `to` on behalf of `player` through this operator so far.
    pub fn paid(env: Env, operator: u32, token: Address, player: BytesN<32>, to: Address) -> i128 {
        env.storage()
            .persistent()
            .get(&Key::Paid(operator, token, player, to))
            .unwrap_or(0)
    }
}

fn load_operator(env: &Env, id: u32) -> Result<Operator, Error> {
    env.storage()
        .persistent()
        .get(&Key::Operator(id))
        .ok_or(Error::NoOperator)
}

#[allow(clippy::too_many_arguments)]
fn lend(
    env: &Env,
    app: Address,
    key: Bytes,
    state: Bytes,
    operator: u32,
    engine_app: BytesN<32>,
    data: Bytes,
    checked: bool,
) -> Result<u64, Error> {
    app.require_auth();
    if key.len() > MAX_KEY || state.len() > MAX_STATE || data.len() > MAX_DATA {
        return Err(Error::TooLarge);
    }
    let slot = Key::Record(app.clone(), key.clone());
    if env.storage().persistent().has(&slot) {
        return Err(Error::AlreadyDelegated);
    }
    let arrival = next_arrival(env, operator)?;
    let record = Record {
        delegation: arrival,
        operator,
        engine_app: engine_app.clone(),
        commits: 0,
        state: state.clone(),
        rollback_from: None,
    };
    save(env, &slot, &Lent { record, checked });
    let mut held = FlybyHub::held(env.clone(), operator, app.clone());
    held.records += 1;
    save(env, &Key::Held(operator, app.clone()), &held);
    Delegated {
        operator,
        app,
        arrival,
        engine_app,
        key,
        state,
        data,
    }
    .publish(env);
    Ok(arrival)
}

fn load_record(env: &Env, app: &Address, key: &Bytes) -> Result<Lent, Error> {
    env.storage()
        .persistent()
        .get(&Key::Record(app.clone(), key.clone()))
        .ok_or(Error::NotDelegated)
}

fn give_up(env: &Env, operator: u32, app: &Address, record: &Key) {
    env.storage().persistent().remove(record);
    let mut held = FlybyHub::held(env.clone(), operator, app.clone());
    held.records -= 1;
    save(env, &Key::Held(operator, app.clone()), &held);
}

fn next_arrival(env: &Env, id: u32) -> Result<u64, Error> {
    let mut operator = load_operator(env, id)?;
    operator.arrivals += 1;
    save(env, &Key::Operator(id), &operator);
    Ok(operator.arrivals)
}

fn save<V: IntoVal<Env, Val>>(env: &Env, key: &Key, value: &V) {
    let store = env.storage().persistent();
    store.set(key, value);
    store.extend_ttl(key, TTL / 2, TTL);
    env.storage().instance().extend_ttl(TTL / 2, TTL);
}

fn check_signers(signers: &Vec<BytesN<32>>, threshold: u32) -> Result<(), Error> {
    let all = signers.len();
    let enough = threshold == all || 2 * threshold as u64 >= all as u64 + 3;
    if threshold == 0 || threshold > all || !enough || has_duplicate(signers) {
        return Err(Error::BadSigners);
    }
    Ok(())
}

fn new_signers(env: &Env, domain: &str, operator: u32, change: &SignerChange) -> Bytes {
    NewSigners {
        domain: Symbol::new(env, domain),
        network: env.ledger().network_id(),
        hub: env.current_contract_address(),
        operator,
        number: change.number,
        signers: change.signers.clone(),
        threshold: change.threshold,
    }
    .to_xdr(env)
}

fn has_duplicate(signers: &Vec<BytesN<32>>) -> bool {
    (0..signers.len()).any(|i| signers.last_index_of(signers.get_unchecked(i)) != Some(i))
}

/// Signatures must come in rising signer order, so none can be counted twice, and
/// start with the operator's, so its council cannot pay out what it holds.
fn check_signatures(
    env: &Env,
    operator: &Operator,
    message: Bytes,
    signatures: &Vec<Signature>,
) -> Result<(), Error> {
    if signatures.len() < operator.threshold {
        return Err(Error::NotEnoughSignatures);
    }
    if signatures.first().map(|s| s.signer) != Some(0) {
        return Err(Error::BadSigners);
    }
    let mut next = 0;
    for s in signatures.iter() {
        if s.signer < next {
            return Err(Error::BadSignatureOrder);
        }
        let key = operator.signers.get(s.signer).ok_or(Error::BadSigners)?;
        next = s.signer + 1;
        env.crypto().ed25519_verify(&key, &message, &s.signature);
    }
    Ok(())
}
