//! One dollar price out of three oracles that are not ours. Ours can agree or not. Nobody can
//! change the oracles or this code once it is deployed.
#![no_std]

use soroban_sdk::{
    contract, contractclient, contracterror, contractimpl, contracttype, symbol_short, Address,
    BytesN, Env, InvokeError, String, Symbol, Vec, I256, U256,
};

#[cfg(test)]
mod test;

/// Of every price here, as Reflector's.
const DECIMALS: u32 = 14;
/// Prices that have to agree, each within `APART` of the one that is returned. One source is ours at
/// most, so two others are always among them.
const FEWEST: usize = 3;
/// The furthest a price may be from the one returned, as a part of it: 2%. RedStone and Chainlink let
/// theirs be off by 0.5%, and Reflector's can be minutes behind a market that moves.
const APART: i128 = 50;
/// In seconds, by which a source's clock may be ahead of the ledger's.
const AHEAD: u64 = 60;

/// The oldest a price may be, in seconds.
fn oldest(kind: &Kind) -> u64 {
    match kind {
        // Saved every 45 or so, and its timestamp is up to 59 older than the price.
        Kind::Flyby => 180,
        // One every five minutes, and it can be a round or two late.
        Kind::Reflector => 900,
        // They write when the price has moved 0.5%, or else once a day. An hour more, to be late.
        Kind::RedStone | Kind::Chainlink => 90_000,
    }
}

/// What RedStone and Chainlink call the assets, the second on testnet, where the rest of it is zero:
/// https://docs.chain.link/data-feeds/price-feeds/addresses?network=stellar
fn names(asset: &Symbol) -> Option<(&'static str, u128)> {
    if *asset == symbol_short!("BTC") {
        Some(("BTC", 0x01a0b4d9200003320000000000000000))
    } else if *asset == symbol_short!("XLM") {
        Some(("XLM", 0x017be2f55a0003320000000000000000))
    } else {
        None
    }
}

/// Whose oracle it is, which decides how it is asked and when its price is stale.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Kind {
    Flyby,
    Reflector,
    RedStone,
    Chainlink,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Source {
    pub kind: Kind,
    pub address: Address,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

/// What became of a source's price.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum State {
    Counted,
    /// It says that it has no price, or gives none above zero.
    Missing,
    /// The call to it failed.
    Failed,
    /// Its price is from the future, so its clock is wrong.
    Ahead,
    /// Since this second.
    Stale(u64),
    /// Too far from the price, or from the median of the other oracles when there is none.
    Apart,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Answer {
    pub source: Source,
    /// All zero if it is missing or failed.
    pub last: PriceData,
    pub state: State,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Look {
    /// Empty for an asset the guard does not know.
    pub answers: Vec<Answer>,
    /// None when `median` gives an error.
    pub median: Option<i128>,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    /// Fewer than three sources have a price that is not stale.
    TooFew = 1,
    /// Three have one, but not three that agree.
    Apart = 2,
    /// The guard has BTC and XLM.
    Unknown = 3,
    /// The call to one of the other oracles failed.
    Failed = 4,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum Asset {
    Stellar(Address),
    Other(Symbol),
}

/// The part of SEP-40 used here, for ours and Reflector.
#[contractclient(name = "Sep40Client")]
pub trait Sep40 {
    fn lastprice(env: Env, asset: Asset) -> Option<PriceData>;
    fn decimals(env: Env) -> u32;
}

/// In 8 decimals and milliseconds.
#[contracttype]
#[derive(Clone)]
pub struct RedStonePrice {
    pub package_timestamp: u64,
    pub price: U256,
    pub write_timestamp: u64,
}

#[contractclient(name = "RedStoneClient")]
pub trait RedStone {
    fn read_price_data_for_feed(env: Env, feed_id: String) -> RedStonePrice;
}

#[contracttype]
#[derive(Clone)]
pub struct Round {
    pub answer: I256,
    pub round_id: u64,
    pub timestamp: u64,
}

#[contractclient(name = "ChainlinkClient")]
pub trait Chainlink {
    fn latest_round(env: Env, data_id: BytesN<32>, decimals: u32) -> Round;
}

#[contracttype]
enum Key {
    Sources,
}

#[contract]
pub struct Guard;

#[contractimpl]
impl Guard {
    /// Ours and up to three others. With more of those, one could be left out after it had a part in
    /// the price. None can be there twice, as it would agree with itself.
    pub fn __constructor(env: Env, sources: Vec<Source>) {
        let is_ours = |s: &Source| s.kind == Kind::Flyby;
        let ours = sources.iter().filter(is_ours).count();
        assert!(ours <= 1 && sources.len() as usize - ours <= 3);
        for (i, one) in sources.iter().enumerate() {
            assert!(sources.iter().skip(i + 1).all(|s| s.address != one.address));
        }
        env.storage().instance().set(&Key::Sources, &sources);
    }

    pub fn decimals(_env: Env) -> u32 {
        DECIMALS
    }

    /// What one of the asset is worth in dollars: the median of the other oracles that agree. Ours
    /// can stop it, and never set or move it. A source that uses up the call's budget makes it fail.
    pub fn median(env: Env, asset: Symbol) -> Result<i128, Error> {
        let Look { answers, median } = Self::look(env, asset);
        let is_fresh = |a: &Answer| matches!(a.state, State::Counted | State::Apart);
        let fresh = answers.iter().filter(is_fresh).count();
        median.ok_or(if answers.is_empty() {
            Error::Unknown
        } else if one_failed(&answers) {
            Error::Failed
        } else if fresh < FEWEST {
            Error::TooFew
        } else {
            Error::Apart
        })
    }

    /// The same, with what each source said and why it was left out.
    pub fn look(env: Env, asset: Symbol) -> Look {
        let storage = env.storage().instance();
        // Stellar archives a contract nobody renews: this gives it 30 more days.
        storage.extend_ttl(518_400 / 2, 518_400);
        let sources: Vec<Source> = storage.get(&Key::Sources).unwrap();
        let mut answers = Vec::new(&env);
        let Some(names) = names(&asset) else {
            return Look {
                answers,
                median: None,
            };
        };
        for source in sources {
            let last = ask(&env, &source, &asset, names);
            let state = match &last {
                Err(why) => why.clone(),
                Ok(last) if last.timestamp > env.ledger().timestamp() + AHEAD => State::Ahead,
                Ok(last) => {
                    let until = last.timestamp + oldest(&source.kind);
                    if until < env.ledger().timestamp() {
                        State::Stale(until)
                    } else {
                        State::Counted
                    }
                }
            };
            let last = last.unwrap_or(PriceData {
                price: 0,
                timestamp: 0,
            });
            answers.push_back(Answer {
                source,
                last,
                state,
            });
        }
        judge(&env, answers)
    }
}

/// The price is the median of the other oracles that agree. Ours has no part in it, and is only one
/// more that can agree.
fn judge(env: &Env, mut answers: Vec<Answer>) -> Look {
    if let Some(middle) = median(env, &answers) {
        leave_out(&mut answers, middle, is_other);
    }
    // Again without those, so that they have no part in it either.
    let price = median(env, &answers);
    if let Some(price) = price {
        leave_out(&mut answers, price, |_| true);
    }
    let agreed = answers.iter().filter(|a| a.state == State::Counted).count();
    let is_sure = agreed >= FEWEST && !one_failed(&answers);
    Look {
        answers,
        median: price.filter(|_| is_sure),
    }
}

fn is_other(answer: &Answer) -> bool {
    answer.source.kind != Kind::Flyby
}

/// A caller can make a call fail, by nesting its own too deep or by coming from that oracle. So the
/// guard gives no price then, or the caller would choose whose prices count.
fn one_failed(answers: &Vec<Answer>) -> bool {
    let failed = |a: Answer| is_other(&a) && a.state == State::Failed;
    answers.iter().any(failed)
}

/// Leaves out those of the counted prices that are too far from this one.
fn leave_out(answers: &mut Vec<Answer>, middle: i128, of: fn(&Answer) -> bool) {
    for (i, answer) in (0..).zip(answers.clone()) {
        let off = answer.last.price.abs_diff(middle);
        let is_apart = off > (middle / APART).unsigned_abs();
        if answer.state == State::Counted && of(&answer) && is_apart {
            let state = State::Apart;
            answers.set(i, Answer { state, ..answer });
        }
    }
}

/// Of the counted prices of the other oracles, if there are any.
fn median(env: &Env, answers: &Vec<Answer>) -> Option<i128> {
    let mut prices: Vec<i128> = Vec::new(env);
    let counted = answers.iter().filter(|a| a.state == State::Counted);
    for Answer { last, .. } in counted.filter(is_other) {
        let (Ok(at) | Err(at)) = prices.binary_search(last.price);
        prices.insert(at, last.price);
    }
    let (low, high) = (
        prices.get(prices.len().checked_sub(1)? / 2)?,
        prices.get(prices.len() / 2)?,
    );
    // All are above zero, so this cannot overflow, as their sum could.
    Some(low + (high - low) / 2)
}

/// A source's price in our decimals, or why it has none.
fn ask(
    env: &Env,
    source: &Source,
    asset: &Symbol,
    (redstone, chainlink): (&str, u128),
) -> Result<PriceData, State> {
    let at = &source.address;
    let (price, decimals, timestamp) = match source.kind {
        Kind::Flyby | Kind::Reflector => {
            let oracle = Sep40Client::new(env, at);
            let asset = Asset::Other(asset.clone());
            let last = said(oracle.try_lastprice(&asset))?.ok_or(State::Missing)?;
            (
                Some(last.price),
                said(oracle.try_decimals())?,
                last.timestamp,
            )
        }
        Kind::RedStone => {
            let name = String::from_str(env, redstone);
            let oracle = RedStoneClient::new(env, at);
            let last = said(oracle.try_read_price_data_for_feed(&name))?;
            let price = last.price.to_u128().and_then(|p| p.try_into().ok());
            // When it was measured, which is before it was written.
            (price, 8, last.package_timestamp / 1000)
        }
        Kind::Chainlink => {
            let mut id = [0; 32];
            id[..16].copy_from_slice(&chainlink.to_be_bytes());
            let oracle = ChainlinkClient::new(env, at);
            let id = BytesN::from_array(env, &id);
            let last = said(oracle.try_latest_round(&id, &DECIMALS))?;
            (last.answer.to_i128(), DECIMALS, last.timestamp)
        }
    };
    let by = 10i128.checked_pow(decimals.abs_diff(DECIMALS));
    let price = price.zip(by).and_then(|(price, by)| {
        if decimals > DECIMALS {
            Some(price / by)
        } else {
            price.checked_mul(by)
        }
    });
    let price = price.filter(|p| *p > 0).ok_or(State::Missing)?;
    Ok(PriceData { price, timestamp })
}

/// What an oracle answered. An error of its own, or something else than a price, is an answer too.
fn said<T, E>(
    asked: Result<Result<T, E>, Result<soroban_sdk::Error, InvokeError>>,
) -> Result<T, State> {
    match asked.map_err(|e| e.map_or_else(|e| e, InvokeError::from)) {
        Ok(Ok(answer)) => Ok(answer),
        Ok(Err(_)) | Err(InvokeError::Contract(_)) => Err(State::Missing),
        Err(InvokeError::Abort) => Err(State::Failed),
    }
}
