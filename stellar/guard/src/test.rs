use super::*;
use soroban_sdk::{testutils::Ledger as _, vec, Val};

/// Answers as any of the oracles does, with what it was told.
#[contract]
struct Told;

#[contractimpl]
impl Told {
    pub fn tell(env: Env, what: Symbol, answer: Val) {
        env.storage().instance().set(&what, &answer);
    }

    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        let last = env.storage().instance().get(&symbol_short!("last"));
        last.filter(|_| asset == Asset::Other(symbol_short!("BTC")))
    }

    pub fn decimals(env: Env) -> u32 {
        let told = env.storage().instance().get(&symbol_short!("decimals"));
        told.unwrap()
    }

    pub fn read_price_data_for_feed(env: Env, feed_id: String) -> RedStonePrice {
        assert_eq!(feed_id, String::from_str(&env, "BTC"));
        let told = env.storage().instance().get(&symbol_short!("last"));
        told.unwrap()
    }

    pub fn latest_round(env: Env, data_id: BytesN<32>, decimals: u32) -> Round {
        let mut id = [0; 32];
        id[..7].copy_from_slice(&[0x01, 0xa0, 0xb4, 0xd9, 0x20, 0, 0x03]);
        id[7] = 0x32;
        assert_eq!((data_id.to_array(), decimals), (id, 14));
        let told = env.storage().instance().get(&symbol_short!("last"));
        told.unwrap()
    }
}

const NOW: u64 = 1_000_000;
/// A dollar.
const D: i128 = 100_000_000_000_000;

struct World {
    env: Env,
    sources: [TellClient<'static>; 4],
    guard: GuardClient<'static>,
}

/// As `Told`, for a value of any kind.
#[contractclient(name = "TellClient")]
#[allow(dead_code)]
trait Tell {
    fn tell(env: Env, what: Symbol, answer: Val);
}

/// All four say that bitcoin is worth 50,000 dollars, now.
fn world() -> World {
    let env = Env::default();
    env.ledger().set_timestamp(NOW);
    let sources = [(); 4].map(|_| TellClient::new(&env, &env.register(Told, ())));
    let [ours, reflector, redstone, chainlink] =
        [0, 1, 2, 3].map(|i: usize| sources[i].address.clone());
    let list = vec![
        &env,
        Source {
            kind: Kind::Flyby,
            address: ours,
        },
        Source {
            kind: Kind::Reflector,
            address: reflector,
        },
        Source {
            kind: Kind::RedStone,
            address: redstone,
        },
        Source {
            kind: Kind::Chainlink,
            address: chainlink,
        },
    ];
    let guard = GuardClient::new(&env, &env.register(Guard, (list,)));
    let w = World {
        env,
        sources,
        guard,
    };
    for i in 0..4 {
        w.say(i, 50_000 * D, NOW);
    }
    w
}

impl World {
    fn tell(&self, source: usize, answer: impl IntoVal<Env, Val>) {
        self.sources[source].tell(&symbol_short!("last"), &answer.into_val(&self.env));
    }

    fn decimals(&self, source: usize, decimals: u32) {
        let told = decimals.into_val(&self.env);
        self.sources[source].tell(&symbol_short!("decimals"), &told);
    }

    /// Has a source say a price of 14 decimals in its own way.
    fn say(&self, source: usize, price: i128, at: u64) {
        let env = &self.env;
        match source {
            0 => {
                self.decimals(0, 8);
                self.tell(
                    0,
                    PriceData {
                        price: price / 1_000_000,
                        timestamp: at,
                    },
                );
            }
            1 => {
                self.decimals(1, 14);
                self.tell(
                    1,
                    PriceData {
                        price,
                        timestamp: at,
                    },
                );
            }
            2 => self.tell(
                2,
                RedStonePrice {
                    price: U256::from_u128(env, price as u128 / 1_000_000),
                    package_timestamp: at * 1000,
                    // Written later than measured.
                    write_timestamp: (at + 500_000) * 1000,
                },
            ),
            _ => self.tell(
                3,
                Round {
                    answer: I256::from_i128(env, price),
                    round_id: 7,
                    timestamp: at,
                },
            ),
        }
    }

    fn median(&self) -> Result<i128, Error> {
        match self.guard.try_median(&symbol_short!("BTC")) {
            Ok(price) => Ok(price.unwrap()),
            Err(e) => Err(e.unwrap()),
        }
    }

    fn states(&self) -> std::vec::Vec<State> {
        let look = self.guard.look(&symbol_short!("BTC"));
        assert_eq!(look.median, self.median().ok());
        look.answers.iter().map(|a| a.state).collect()
    }
}

extern crate std;
use soroban_sdk::IntoVal;
use State::*;

#[test]
fn each_oracle_is_understood_with_its_own_decimals_and_clock() {
    let w = world();
    let prices = [50_000 * D, 50_010 * D, 50_020 * D, 50_030 * D];
    for (i, price) in prices.into_iter().enumerate() {
        w.say(i, price, NOW - i as u64);
    }
    let look = w.guard.look(&symbol_short!("BTC"));
    for (i, answer) in look.answers.iter().enumerate() {
        let last = PriceData {
            price: prices[i],
            timestamp: NOW - i as u64,
        };
        assert_eq!((answer.last, answer.state), (last, Counted));
        assert_eq!(answer.source.address, w.sources[i].address);
    }
    assert_eq!(w.guard.decimals(), 14);
    // Between the two in the middle.
    assert_eq!(w.median(), Ok(50_015 * D));
}

#[test]
fn the_middle_one_of_three() {
    let w = world();
    w.say(0, 50_100 * D, NOW);
    w.say(1, 49_900 * D, NOW);
    w.say(2, 50_000 * D, 0);
    w.say(3, 50_001 * D, NOW);
    assert_eq!(w.median(), Ok(50_001 * D));
}

#[test]
fn a_stale_price_is_left_out_at_its_own_limit() {
    for (i, limit) in [180, 900, 90_000, 90_000].into_iter().enumerate() {
        let w = world();
        w.say(i, 49_990 * D, NOW - limit);
        assert_eq!(w.states(), [Counted, Counted, Counted, Counted]);
        w.say(i, 49_990 * D, NOW - limit - 1);
        let mut states = [Counted, Counted, Counted, Counted];
        states[i] = Stale(NOW - 1);
        assert_eq!(w.states(), states);
        assert_eq!(w.median(), Ok(50_000 * D));
        // Nor one from the future.
        w.say(i, 49_990 * D, NOW + 60);
        assert_eq!(w.states(), [Counted, Counted, Counted, Counted]);
        states[i] = Missing;
        w.say(i, 49_990 * D, NOW + 61);
        assert_eq!(w.states(), states);
    }
}

#[test]
fn two_are_too_few() {
    let w = world();
    w.say(1, 50_000 * D, NOW - 901);
    assert_eq!(w.median(), Ok(50_000 * D));
    w.say(0, 50_000 * D, NOW - 181);
    assert_eq!(w.median(), Err(Error::TooFew));
    assert_eq!(
        w.states(),
        [Stale(NOW - 1), Stale(NOW - 1), Counted, Counted]
    );
}

#[test]
fn one_that_is_too_far_from_the_median_is_left_out() {
    for i in 0..4 {
        let w = world();
        for sign in [1, -1] {
            w.say(i, 50_000 * D + sign * 1_000 * D, NOW);
            assert_eq!(w.states(), [Counted, Counted, Counted, Counted]);
            assert_eq!(w.median(), Ok(50_000 * D));
            w.say(i, 50_000 * D + sign * 1_001 * D, NOW);
            let mut states = [Counted, Counted, Counted, Counted];
            states[i] = Apart;
            assert_eq!(w.states(), states);
            assert_eq!(w.median(), Ok(50_000 * D));
        }
    }
}

#[test]
fn a_wild_price_moves_nothing() {
    let w = world();
    w.say(1, 50_100 * D, NOW);
    w.say(2, 50_200 * D, NOW);
    w.say(0, 90_000 * D, NOW);
    assert_eq!(w.median(), Ok(50_100 * D));
    w.say(0, D, NOW);
    assert_eq!(w.median(), Ok(50_100 * D));
}

#[test]
fn refuses_when_no_three_agree() {
    let w = world();
    w.say(0, 60_000 * D, NOW);
    w.say(1, 60_000 * D, NOW);
    assert_eq!(w.median(), Err(Error::Apart));
    assert_eq!(w.states(), [Apart, Apart, Apart, Apart]);
    let w = world();
    // One of three.
    w.say(3, 50_000 * D, 0);
    w.say(0, 60_000 * D, NOW);
    assert_eq!(w.median(), Err(Error::Apart));
    assert_eq!(w.states(), [Apart, Counted, Counted, Stale(90_000)]);
}

#[test]
fn one_that_fails_or_is_not_there_stops_no_other() {
    for i in 0..4 {
        let w = world();
        let mut states = [Counted, Counted, Counted, Counted];
        states[i] = Missing;
        // Not what the guard asks for, which is an error in the call.
        w.tell(i, symbol_short!("broken"));
        assert_eq!(w.states(), states);
        w.say(i, 0, NOW);
        assert_eq!(w.states(), states);
        assert_eq!(w.median(), Ok(50_000 * D));
    }
    let w = world();
    let nobody = <Address as soroban_sdk::testutils::Address>::generate(&w.env);
    let list = vec![
        &w.env,
        Source {
            kind: Kind::Chainlink,
            address: nobody,
        },
    ];
    let guard = GuardClient::new(&w.env, &w.env.register(Guard, (list,)));
    let look = guard.look(&symbol_short!("BTC"));
    assert_eq!(look.answers.get(0).unwrap().state, Missing);
    assert_eq!(look.median, None);
}

#[test]
fn an_asset_nobody_knows_has_too_few() {
    let w = world();
    let asked = w.guard.try_median(&symbol_short!("DOGE"));
    assert_eq!(asked, Err(Ok(Error::TooFew)));
}

#[test]
fn a_price_below_zero_or_that_does_not_fit_is_no_price() {
    let w = world();
    let env = &w.env;
    let redstone = |price| RedStonePrice {
        price,
        package_timestamp: NOW * 1000,
        write_timestamp: NOW * 1000,
    };
    let round = |answer| Round {
        answer,
        round_id: 7,
        timestamp: NOW,
    };
    let last = |price| PriceData {
        price,
        timestamp: NOW,
    };
    let left_out = |i: usize| {
        let mut states = [Counted, Counted, Counted, Counted];
        states[i] = Missing;
        assert_eq!(w.states(), states);
        w.say(i, 50_000 * D, NOW);
    };
    for price in [-1, i128::MAX] {
        // Six decimals more do not fit.
        w.tell(0, last(price));
        left_out(0);
    }
    w.tell(1, last(-1));
    left_out(1);
    w.tell(2, redstone(U256::from_u128(env, u128::MAX)));
    left_out(2);
    w.tell(
        2,
        redstone(U256::from_u128(env, u128::MAX).add(&U256::from_u32(env, 1))),
    );
    left_out(2);
    w.tell(3, round(I256::from_i128(env, -1)));
    left_out(3);
    w.tell(
        3,
        round(I256::from_i128(env, i128::MAX).add(&I256::from_i128(env, 1))),
    );
    left_out(3);
    // More decimals than can be a power of ten.
    w.decimals(0, 60);
    left_out(0);
    // More than ours.
    w.decimals(0, 16);
    w.tell(0, last(50_000 * D * 100));
    assert_eq!(w.states(), [Counted, Counted, Counted, Counted]);
}

#[test]
fn the_largest_prices_do_not_overflow() {
    let w = world();
    let most = i128::MAX / 1_000_000 * 1_000_000;
    for i in 0..4 {
        w.say(i, most, NOW);
    }
    assert_eq!(w.median(), Ok(most));
}
