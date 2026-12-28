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
/// Prices that have to agree. At most one source is ours, so two others are always among them, and
/// the median is never outside theirs.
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
    /// It did not answer, or not with a price above zero that is from now or before.
    Missing,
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
    pub answers: Vec<Answer>,
    /// None when too few are counted.
    pub median: Option<i128>,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
pub enum Error {
    /// Fewer than three sources have a price that is not stale.
    TooFew = 1,
    /// Three have one, but not three that agree.
    Apart = 2,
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

    /// What one of the asset is worth in dollars.
    pub fn median(env: Env, asset: Symbol) -> Result<i128, Error> {
        let Look { answers, median } = Self::look(env, asset);
        let is_fresh = |a: &Answer| matches!(a.state, State::Counted | State::Apart);
        let fresh = answers.iter().filter(is_fresh).count();
        median.ok_or(if fresh < FEWEST as usize {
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
        for source in sources {
            let last = ask(&env, &source, &asset);
            let state = match &last {
                None => State::Missing,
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
        let Some(middle) = median(&env, &answers) else {
            return Look {
                answers,
                median: None,
            };
        };
        for (i, answer) in (0..).zip(answers.clone()) {
            let off = answer.last.price.abs_diff(middle);
            if answer.state == State::Counted && off > (middle / APART).unsigned_abs() {
                let state = State::Apart;
                answers.set(i, Answer { state, ..answer });
            }
        }
        // Again without those, so that a wild price does not pull it.
        let median = median(&env, &answers);
        Look { answers, median }
    }
}

/// Of the counted prices, if they are enough.
fn median(env: &Env, answers: &Vec<Answer>) -> Option<i128> {
    let mut prices: Vec<i128> = Vec::new(env);
    for answer in answers.iter().filter(|a| a.state == State::Counted) {
        let price = answer.last.price;
        let (Ok(at) | Err(at)) = prices.binary_search(price);
        prices.insert(at, price);
    }
    if prices.len() < FEWEST {
        return None;
    }
    let half = prices.len() / 2;
    let (low, high) = (prices.get(prices.len() - 1 - half)?, prices.get(half)?);
    // All are above zero, so this cannot overflow, as their sum could.
    Some(low + (high - low) / 2)
}

/// A source's price in our decimals. None if it has none that can be used, fails or does not exist,
/// as one that is broken must not stop the others.
fn ask(env: &Env, source: &Source, asset: &Symbol) -> Option<PriceData> {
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
            let name = String::from_str(env, names(asset)?.0);
            let oracle = RedStoneClient::new(env, at);
            let last = oracle.try_read_price_data_for_feed(&name).ok()?.ok()?;
            let price = last.price.to_u128()?.try_into().ok()?;
            // When it was measured, which is before it was written.
            (price, 8, last.package_timestamp / 1000)
        }
        Kind::Chainlink => {
            let mut id = [0; 32];
            id[..16].copy_from_slice(&names(asset)?.1.to_be_bytes());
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
    let is_past = timestamp <= env.ledger().timestamp() + AHEAD;
    (price > 0 && is_past).then_some(PriceData { price, timestamp })
}
