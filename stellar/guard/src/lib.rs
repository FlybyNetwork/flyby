//! One dollar price out of several oracles, so that none of them can move it alone. Nobody can
//! change the oracles or this code once it is deployed.
#![no_std]

use soroban_sdk::{
    contract, contractclient, contracterror, contractimpl, contracttype, symbol_short, Address,
    BytesN, Env, String, Symbol, Vec, I256, U256,
};

#[cfg(test)]
mod test;

/// Of every price here, as Reflector's.
const DECIMALS: u32 = 14;
/// Prices that have to agree, each within `APART` of the one that is returned. At most one source is
/// ours, so two others are always among them, and the price is never outside theirs.
const FEWEST: u32 = 3;
/// The furthest a price may be from the median, as a part of it: 2%. RedStone and Chainlink let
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
    /// It did not answer, or has no price above zero.
    Missing,
    /// Its price is from the future, so its clock is wrong.
    Ahead,
    /// Since this second.
    Stale(u64),
    /// Too far from the median.
    Apart,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Answer {
    pub source: Source,
    /// All zero if it is missing.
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
    pub fn __constructor(env: Env, sources: Vec<Source>) {
        env.storage().instance().set(&Key::Sources, &sources);
    }

    pub fn decimals(_env: Env) -> u32 {
        DECIMALS
    }

    /// What one of the asset is worth in dollars: the median of the other oracles, or with ours
    /// among them when one has no price. A source that uses up the call's budget makes it fail.
    pub fn median(env: Env, asset: Symbol) -> Result<i128, Error> {
        let Look { answers, median } = Self::look(env, asset);
        let is_fresh = |a: &Answer| matches!(a.state, State::Counted | State::Apart);
        let fresh = answers.iter().filter(is_fresh).count();
        median.ok_or(if answers.is_empty() {
            Error::Unknown
        } else if fresh < FEWEST as usize {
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
                None => State::Missing,
                Some(last) if last.timestamp > env.ledger().timestamp() + AHEAD => State::Ahead,
                Some(last) => {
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

/// Measures every price from the median of the other oracles, so that ours does not move it, or from
/// the median of all when too few others have one. That is the price, if enough are near it.
fn judge(env: &Env, mut answers: Vec<Answer>) -> Look {
    let middle = median(env, &answers, |a| a.source.kind != Kind::Flyby)
        .or_else(|| median(env, &answers, |_| true));
    let Some(middle) = middle else {
        return Look {
            answers,
            median: None,
        };
    };
    let mut near = 0;
    for (i, answer) in (0..).zip(answers.clone()) {
        if answer.state != State::Counted {
            continue;
        }
        if answer.last.price.abs_diff(middle) <= (middle / APART).unsigned_abs() {
            near += 1;
        } else {
            let state = State::Apart;
            answers.set(i, Answer { state, ..answer });
        }
    }
    let median = (near >= FEWEST).then_some(middle);
    Look { answers, median }
}

/// Of the counted prices from these sources, if they are enough.
fn median(env: &Env, answers: &Vec<Answer>, of: fn(&Answer) -> bool) -> Option<i128> {
    let mut prices: Vec<i128> = Vec::new(env);
    let counted = answers.iter().filter(|a| a.state == State::Counted);
    for Answer { last, .. } in counted.filter(of) {
        let (Ok(at) | Err(at)) = prices.binary_search(last.price);
        prices.insert(at, last.price);
    }
    if prices.len() < FEWEST {
        return None;
    }
    let half = prices.len() / 2;
    let (low, high) = (prices.get(prices.len() - 1 - half)?, prices.get(half)?);
    // All are above zero, so this cannot overflow, as their sum could.
    Some(low + (high - low) / 2)
}

/// A source's price in our decimals. None if it has none above zero, fails or does not exist, as
/// one that is broken must not stop the others.
fn ask(
    env: &Env,
    source: &Source,
    asset: &Symbol,
    (redstone, chainlink): (&str, u128),
) -> Option<PriceData> {
    let at = &source.address;
    let (price, decimals, timestamp) = match source.kind {
        Kind::Flyby | Kind::Reflector => {
            let oracle = Sep40Client::new(env, at);
            let asset = Asset::Other(asset.clone());
            let last = oracle.try_lastprice(&asset).ok()?.ok()??;
            (
                last.price,
                oracle.try_decimals().ok()?.ok()?,
                last.timestamp,
            )
        }
        Kind::RedStone => {
            let name = String::from_str(env, redstone);
            let oracle = RedStoneClient::new(env, at);
            let last = oracle.try_read_price_data_for_feed(&name).ok()?.ok()?;
            let price = last.price.to_u128()?.try_into().ok()?;
            // When it was measured, which is before it was written.
            (price, 8, last.package_timestamp / 1000)
        }
        Kind::Chainlink => {
            let mut id = [0; 32];
            id[..16].copy_from_slice(&chainlink.to_be_bytes());
            let oracle = ChainlinkClient::new(env, at);
            let id = BytesN::from_array(env, &id);
            let last = oracle.try_latest_round(&id, &DECIMALS).ok()?.ok()?;
            (last.answer.to_i128()?, DECIMALS, last.timestamp)
        }
    };
    let by = 10i128.checked_pow(decimals.abs_diff(DECIMALS))?;
    let price = if decimals > DECIMALS {
        price / by
    } else {
        price.checked_mul(by)?
    };
    (price > 0).then_some(PriceData { price, timestamp })
}
