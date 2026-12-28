//! Outgrow's rounds on Stellar: keeps the last ten, and refuses one whose money does not add up. The game itself is on a
//! session, and its contract there sends each round as it ends.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, Address, Bytes, BytesN, Env, Vec,
};

#[cfg(test)]
mod test;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    BadState = 1,
    NotAllowed = 2,
    /// More or less went out and stayed than was there and came in, or somebody got more than everybody.
    DoesNotAddUp = 3,
    /// The round is not newer than the last, or a total is less than the last one and this round make.
    GoesBack = 4,
}

/// The newest rounds that are kept, and the bytes of each.
const KEPT: u32 = 10;
const ROUND: u32 = 80;

/// Amounts are in the smallest unit of XLM. The operator of the session signs them, and Stellar checks only that they add up.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Round {
    pub number: u32,
    /// In Unix seconds. A round ends early when nobody is in it any more.
    pub ended: u64,
    /// How often somebody came in. Whoever was eaten and came back counts again, and so do bots.
    pub entries: u32,
    pub staked: i128,
    /// What was added to what lies in the arena, besides the stakes. The house does that, and anyone else can.
    pub given: i128,
    /// To those who got out or were in it at the end. Also what went back to the house since the round before, as that
    /// takes what lies in an arena with nobody in it when the session lets it go.
    pub paid: i128,
    /// What nobody ate. It lies in the arena for the next round.
    pub left: i128,
    /// The most that one of them got.
    pub best: i128,
    pub totals: Totals,
}

/// Of all rounds up to this one, also those that are not kept any more.
#[contracttype]
#[derive(Clone, Debug, Default, Eq, PartialEq)]
pub struct Totals {
    pub staked: i128,
    pub given: i128,
    pub paid: i128,
}

#[contracttype]
enum Key {
    Hub,
    /// The contract whose room on the session the rounds are played in.
    Room,
    /// As they came, one after another, newest first.
    Rounds,
}

#[contract]
pub struct Outgrow;

#[contractimpl]
impl Outgrow {
    pub fn __constructor(env: Env, hub: Address, room: Address) {
        env.storage().instance().set(&Key::Hub, &hub);
        env.storage().instance().set(&Key::Room, &room);
        renew(&env);
    }

    /// The last ten rounds, newest first.
    pub fn rounds(env: Env) -> Vec<Round> {
        renew(&env);
        let bytes = kept(&env);
        let mut rounds = Vec::new(&env);
        for at in (0..bytes.len()).step_by(ROUND as usize) {
            rounds.extend(decode(&bytes.slice(at..at + ROUND)));
        }
        rounds
    }

    /// One of the last ten.
    pub fn round(env: Env, number: u32) -> Option<Round> {
        Self::rounds(env).iter().find(|r| r.number == number)
    }

    /// A round that just ended. An error here is a refusal: the hub's `ActionRan` event says so, and all stays as it was.
    pub fn flyby_action(env: Env, app: Address, data: Bytes) -> Result<(), Error> {
        let storage = env.storage().instance();
        let hub: Address = storage.get(&Key::Hub).unwrap();
        hub.require_auth();
        if storage.get(&Key::Room) != Some(app) {
            return Err(Error::NotAllowed);
        }
        let old = kept(&env);
        let last = decode(&old.slice(..old.len().min(ROUND))).ok();
        check(&decode(&data)?, last)?;
        let mut rounds = data;
        rounds.append(&old.slice(..old.len().min((KEPT - 1) * ROUND)));
        storage.set(&Key::Rounds, &rounds);
        Ok(())
    }
}

/// Stellar archives a contract nobody renews: this gives it 30 more days. That costs more than a session pays for an
/// action, so a round that comes in does not do it, and somebody has to read the rounds now and then.
fn renew(env: &Env) {
    env.storage().instance().extend_ttl(518_400 / 2, 518_400);
}

fn kept(env: &Env) -> Bytes {
    let rounds = env.storage().instance().get(&Key::Rounds);
    rounds.unwrap_or_else(|| Bytes::new(env))
}

/// A record in between may never have come, so the totals may have grown by more than this round if a number is missing.
fn check(new: &Round, last: Option<Round>) -> Result<(), Error> {
    let total = &new.totals;
    if total.staked + total.given != total.paid + new.left || new.best > new.paid {
        return Err(Error::DoesNotAddUp);
    }
    let (number, ended, old) =
        last.map_or_else(Default::default, |last| (last.number, last.ended, last.totals));
    let before = Totals {
        staked: total.staked - new.staked,
        given: total.given - new.given,
        paid: total.paid - new.paid,
    };
    if new.number <= number
        || new.ended < ended
        || before.staked < old.staked
        || before.given < old.given
        || before.paid < old.paid
    {
        return Err(Error::GoesBack);
    }
    // What lay in the arena when the round began is not less than nothing.
    if before.staked + before.given < before.paid || (new.number == number + 1 && before != old) {
        return Err(Error::DoesNotAddUp);
    }
    Ok(())
}

fn decode(data: &Bytes) -> Result<Round, Error> {
    let bytes: BytesN<{ ROUND as usize }> = data.try_into().map_err(|_| Error::BadState)?;
    let bytes = bytes.to_array();
    let count = |at: usize| u32::from_be_bytes(bytes[at..at + 4].try_into().unwrap());
    let number = |i: usize| u64::from_be_bytes(bytes[8 + i * 8..][..8].try_into().unwrap());
    let amount = |i: usize| number(i) as i128;
    Ok(Round {
        number: count(0),
        entries: count(4),
        ended: number(0),
        staked: amount(1),
        given: amount(2),
        paid: amount(3),
        left: amount(4),
        best: amount(5),
        totals: Totals {
            staked: amount(6),
            given: amount(7),
            paid: amount(8),
        },
    })
}
