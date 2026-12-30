//! Predict on Stellar: lends its market to a session, where the bets run, and keeps what the session tells of them. The hub takes
//! no record that contradicts the one before: `flyby_check` has the rules. Of those it takes, this contract asks a price guard,
//! which the session has no say in, what Bitcoin costs. It leaves one with a price too far from that aside, and keeps the last
//! good one. Bets are paid on the session, so neither holds up any money.
#![no_std]

use flyby_stellar::{guard_price, is_near, HubClient};
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, Address, Bytes, BytesN, Env,
    Vec,
};

#[cfg(test)]
mod test;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    BadState = 1,
    NotAllowed = 2,
    /// More is set aside for open bets than the market holds.
    OwesTooMuch = 3,
    /// A count fell, a bet that is here was changed, or there are more new bets than were counted.
    GoesBack = 4,
    /// A new bet started or ended at a price too far from the guard's.
    TooFar = 5,
    /// A bet ended at a time that has not come yet.
    TooNew = 6,
}

/// The newest bets that are kept.
const KEPT: usize = 10;
/// Hundredths of the stake that a win pays, as in the session's contract.
const PAYS: i128 = 195;
/// The bytes of a bet, and those before the first one.
const BET: usize = 49;
const HEAD: usize = 56;
type State = [u8; HEAD + KEPT * BET];

/// A new bet's prices have to be within a 20th of the guard's, which is 5%. `evidence/guard-bound.txt` has how far Bitcoin's
/// price gets from it by itself.
const PART: i128 = 20;
/// In seconds. The guard knows only the price now, so a bet that ended longer ago isn't compared with it.
const RECENT: u64 = 300;
/// How far the clocks here and on the session can be apart, in seconds. A ledger's time may be a minute ahead.
const APART: u64 = 120;

/// A bet that ended. Who made it stays on the session.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Bet {
    /// Later bets have higher ones.
    pub id: u64,
    /// When it ended, in Unix milliseconds. It ran for ten seconds.
    pub ends: u64,
    /// Whether it was on a higher price or on a lower one.
    pub up: bool,
    pub stake: i128,
    /// Bitcoin's price in dollars, with eight decimal places. The end is zero if there was none.
    pub start: u64,
    pub end: u64,
    /// `PAYS` hundredths of the stake for a win, nothing for a loss, and the stake for one whose price did not change or was missing.
    pub paid: i128,
}

/// What came of comparing bets with the price guard.
#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Checked {
    /// The bets whose prices were near the guard's. The guard had no price for the others, or they came here late or not at all.
    pub bets: u64,
    /// The guard's price the last time, with 14 decimals, and when that was, in Unix seconds.
    pub price: i128,
    pub at: u64,
}

/// The market as the session last wrote it, if that kept every rule here. Its operator signs it. The rules don't show that each
/// bet was real, or its price right to the cent.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Market {
    /// All bets that ended so far, and how many of them were won and lost. The others gave the stake back.
    pub bets: u64,
    pub won: u64,
    pub lost: u64,
    /// What the market held as the latest bet ended, and how much of that was set aside for open bets: their stakes, and as
    /// much from the bank. In the token's smallest units. It holds more if somebody sent it some.
    pub held: i128,
    pub owed: i128,
    /// The newest bets that ended, newest first.
    pub latest: Vec<Bet>,
    pub checked: Checked,
}

#[contracttype]
enum Key {
    Hub,
    Owner,
    Guard,
    Last,
    Checked,
}

#[contract]
pub struct Predict;

#[contractimpl]
impl Predict {
    /// `guard` is fixed here, as whoever could change it could choose the price. None where there are no other oracles, as on a
    /// local network: then no bet counts as checked.
    pub fn __constructor(env: Env, hub: Address, owner: Address, guard: Option<Address>) {
        env.storage().instance().set(&Key::Hub, &hub);
        env.storage().instance().set(&Key::Owner, &owner);
        env.storage().instance().set(&Key::Guard, &guard);
    }

    /// Hands the market to a session. The hub refuses one that is away already.
    pub fn open(env: Env, operator: u32, engine_app: BytesN<32>) -> u64 {
        only_owner(&env);
        hub(&env).delegate_checked(
            &env.current_contract_address(),
            &market(&env),
            &stored(&env),
            &operator,
            &engine_app,
            &Bytes::new(&env),
        )
    }

    /// Asks the session to bring the market home.
    pub fn close(env: Env) -> u32 {
        only_owner(&env);
        hub(&env).request_undelegation(&env.current_contract_address(), &market(&env))
    }

    /// Takes the market back from a session that did not answer `close`. If a price is too far off, the one from before stays.
    pub fn rollback(env: Env) {
        only_owner(&env);
        let state = hub(&env).rollback(&env.current_contract_address(), &market(&env));
        let _ = accept(&env, &state);
    }

    /// The last that kept every rule, and nothing before the first bet ended.
    pub fn market(env: Env) -> Option<Market> {
        renew(&env);
        let checked = env.storage().instance().get(&Key::Checked);
        decode(&env, &last(&env)?, checked.unwrap_or_default()).ok()
    }

    /// The rules that Stellar holds a session to, as an honest one never breaks them. The price is not among them: the market
    /// moves, and the other oracles may fail, so asking for it here could keep the market from coming home.
    pub fn flyby_check(env: Env, _key: Bytes, old: Bytes, new: Bytes) -> Result<(), Error> {
        let (old, new) = (array(&old).ok(), array(&new)?);
        let has_bets = |state: &State| number(state, HEAD) != 0;
        if !has_bets(&new) && !old.as_ref().is_some_and(has_bets) {
            return Ok(());
        }
        follow(&env, &new, old.as_ref()).map(|_| ())
    }

    /// The market, right after it was committed. An error here is a refusal: the hub's `ActionRan` event says so, and `market`
    /// stays as it was.
    pub fn flyby_action(env: Env, app: Address, data: Bytes) -> Result<(), Error> {
        only_hub(&env);
        if app != env.current_contract_address() {
            return Err(Error::NotAllowed);
        }
        accept(&env, &data)
    }

    /// The hub asked `flyby_check` before. If a price is too far off, the market comes home and the one from before stays.
    pub fn flyby_undelegate(env: Env, key: Bytes, state: Bytes) -> Result<(), Error> {
        only_hub(&env);
        if key != market(&env) {
            return Err(Error::BadState);
        }
        let _ = accept(&env, &state);
        Ok(())
    }
}

fn market(env: &Env) -> Bytes {
    Bytes::from_slice(env, b"market")
}

/// Stellar archives a contract nobody renews: this gives it 30 more days.
fn renew(env: &Env) {
    env.storage().instance().extend_ttl(518_400 / 2, 518_400);
}

/// For what the hub calls. It keeps this contract no longer, as that would cost more than an operator pays for a commit.
fn only_hub(env: &Env) {
    let hub: Address = env.storage().instance().get(&Key::Hub).unwrap();
    hub.require_auth();
}

fn hub(env: &Env) -> HubClient<'_> {
    renew(env);
    let address: Address = env.storage().instance().get(&Key::Hub).unwrap();
    HubClient::new(env, &address)
}

fn only_owner(env: &Env) {
    let owner: Address = env.storage().instance().get(&Key::Owner).unwrap();
    owner.require_auth();
}

fn stored(env: &Env) -> Bytes {
    let last = env.storage().instance().get(&Key::Last);
    last.unwrap_or_else(|| Bytes::new(env))
}

fn last(env: &Env) -> Option<State> {
    array(&stored(env)).ok()
}

fn array(state: &Bytes) -> Result<State, Error> {
    let bytes: BytesN<{ HEAD + KEPT * BET }> = state.try_into().map_err(|_| Error::BadState)?;
    Ok(bytes.to_array())
}

fn accept(env: &Env, state: &Bytes) -> Result<(), Error> {
    let storage = env.storage().instance();
    let new = array(state)?;
    let checked: Checked = storage.get(&Key::Checked).unwrap_or_default();
    let recent = follow(env, &new, last(env).as_ref())?;
    let guard: Option<Address> = storage.get(&Key::Guard).unwrap();
    // Asking costs something, and is of no use without a bet to compare.
    let guard = guard.filter(|_| !recent.is_empty());
    let price = guard.and_then(|guard| guard_price(env, &guard, &symbol_short!("BTC")));
    if let Some(price) = price {
        let near = |one| is_near(one, price, PART);
        // A bet can end without a price, and never starts without one.
        if !recent
            .iter()
            .all(|bet| near(bet.start) && (bet.end == 0 || near(bet.end)))
        {
            return Err(Error::TooFar);
        }
        let checked = Checked {
            bets: checked.bets + u64::from(recent.len()),
            price,
            at: env.ledger().timestamp(),
        };
        storage.set(&Key::Checked, &checked);
    }
    storage.set(&Key::Last, state);
    Ok(())
}

/// Whether the market can come after the last one, and if so its new bets that ended just now.
fn follow(env: &Env, bytes: &State, last: Option<&State>) -> Result<Vec<Bet>, Error> {
    let new = decode(env, bytes, Checked::default())?;
    let settled = new.won.checked_add(new.lost);
    if settled.is_none_or(|settled| settled > new.bets) {
        return Err(Error::BadState);
    }
    if new.owed > new.held {
        return Err(Error::OwesTooMuch);
    }
    let before = |at| last.map_or(0, |last| number(last, at));
    if new.bets < before(0) || new.won < before(8) || new.lost < before(16) {
        return Err(Error::GoesBack);
    }
    let now = env.ledger().timestamp();
    let (mut added, mut recent) = (0, Vec::new(env));
    let mut above = u64::MAX;
    for (bet, at) in new.latest.iter().zip((HEAD..).step_by(BET)) {
        if bet.id >= above {
            return Err(Error::BadState);
        }
        above = bet.id;
        let old = last.and_then(|last| {
            let mut places = last[HEAD..].chunks_exact(BET);
            places.find(|old| old[..8] == bytes[at..at + 8])
        });
        if let Some(old) = old {
            if *old != bytes[at..at + BET] {
                return Err(Error::GoesBack);
            }
            continue;
        }
        added += 1;
        let ended = bet.ends / 1000;
        if ended > now + APART {
            return Err(Error::TooNew);
        }
        if ended + RECENT >= now {
            recent.push_back(bet);
        }
    }
    if new.bets - before(0) < added {
        return Err(Error::GoesBack);
    }
    Ok(recent)
}

fn number(bytes: &State, at: usize) -> u64 {
    u64::from_be_bytes(bytes[at..at + 8].try_into().unwrap())
}

/// One without any bet is none.
fn decode(env: &Env, bytes: &State, checked: Checked) -> Result<Market, Error> {
    let number = |at| number(bytes, at);
    let amount = |at: usize| match i128::from_be_bytes(bytes[at..at + 16].try_into().unwrap()) {
        amount if amount < 0 => Err(Error::BadState),
        amount => Ok(amount),
    };
    let mut latest = Vec::new(env);
    for at in (HEAD..bytes.len()).step_by(BET) {
        // Zeros stand for a bet there is not yet.
        if number(at) == 0 {
            break;
        }
        let (start, end) = (number(at + 16), number(at + 24));
        let stake = amount(at + 32)?;
        let up = match bytes[at + 48] {
            0 => false,
            1 => true,
            _ => return Err(Error::BadState),
        };
        latest.push_back(Bet {
            id: number(at),
            ends: number(at + 8),
            up,
            stake,
            start,
            end,
            paid: if end == 0 || end == start {
                stake
            } else if (end > start) == up {
                stake.checked_mul(PAYS).ok_or(Error::BadState)? / 100
            } else {
                0
            },
        });
    }
    if latest.is_empty() {
        return Err(Error::BadState);
    }
    Ok(Market {
        bets: number(0),
        won: number(8),
        lost: number(16),
        held: amount(24)?,
        owed: amount(40)?,
        latest,
        checked,
    })
}
