extern crate std;
use super::*;
use soroban_sdk::{
    testutils::{storage::Instance as _, Ledger as _},
    vec, Val,
};

/// Answers as any of the oracles does, with what it was told.
#[contract]
struct Told;

/// Fails with an error of its own, if it was told so.
fn may_refuse(env: &Env) {
    if env.storage().instance().has(&symbol_short!("refuses")) {
        soroban_sdk::panic_with_error!(env, soroban_sdk::Error::from_contract_error(7));
    }
}

#[contractimpl]
impl Told {
    pub fn tell(env: Env, what: Symbol, answer: Val) {
        env.storage().instance().set(&what, &answer);
    }

    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        may_refuse(&env);
        let Asset::Other(name) = asset else {
            return None;
        };
        env.storage().instance().get(&name)
    }

    pub fn decimals(env: Env) -> u32 {
        let told = env.storage().instance().get(&symbol_short!("decimals"));
        told.unwrap()
    }

    pub fn read_price_data_for_feed(env: Env, feed_id: String) -> RedStonePrice {
        may_refuse(&env);
        let is = |name| feed_id == String::from_str(&env, name);
        let name = ["BTC", "XLM"].into_iter().find(|name| is(name)).unwrap();
        let told = env.storage().instance().get(&Symbol::new(&env, name));
        told.unwrap()
    }

    pub fn latest_round(env: Env, data_id: BytesN<32>, decimals: u32) -> Round {
        may_refuse(&env);
        assert_eq!(decimals, 14);
        // On testnet these describe themselves as BTC/USD and XLM/USD.
        let hex = data_id.to_array().map(|byte| std::format!("{byte:02x}"));
        let name = match hex.concat().as_str() {
            "01a0b4d920000332000000000000000000000000000000000000000000000000" => "BTC",
            "017be2f55a000332000000000000000000000000000000000000000000000000" => "XLM",
            other => panic!("{other}"),
        };
        let told = env.storage().instance().get(&Symbol::new(&env, name));
        told.unwrap()
    }
}

const NOW: u64 = 1_000_000;
/// A dollar.
const D: i128 = 100_000_000_000_000;

struct World {
    env: Env,
    /// Bitcoin, unless a test says otherwise.
    asset: Symbol,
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
        asset: symbol_short!("BTC"),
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
        self.sources[source].tell(&self.asset, &answer.into_val(&self.env));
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
        match self.guard.try_median(&self.asset) {
            Ok(price) => Ok(price.unwrap()),
            Err(e) => Err(e.unwrap()),
        }
    }

    fn states(&self) -> std::vec::Vec<State> {
        let look = self.guard.look(&self.asset);
        assert_eq!(look.median, self.median().ok());
        look.answers.iter().map(|a| a.state).collect()
    }
}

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
    // The middle one of the others.
    assert_eq!(w.median(), Ok(50_020 * D));
}

#[test]
fn each_oracle_is_asked_for_the_lumen_by_its_own_name() {
    let mut w = world();
    w.asset = symbol_short!("XLM");
    assert_eq!(w.states(), [Missing, Missing, Failed, Failed]);
    let cents = [11, 12, 12, 12].map(|n| n * D / 100);
    for (i, price) in cents.into_iter().enumerate() {
        w.say(i, price, NOW);
    }
    assert_eq!(w.states(), [Apart, Counted, Counted, Counted]);
    assert_eq!(w.median(), Ok(12 * D / 100));
    // The other asset has kept its price.
    w.asset = symbol_short!("BTC");
    assert_eq!(w.median(), Ok(50_000 * D));
}

#[test]
fn between_the_two_when_the_third_is_stale() {
    let w = world();
    w.say(0, 50_100 * D, NOW);
    w.say(1, 49_900 * D, NOW);
    w.say(2, 50_000 * D, 0);
    w.say(3, 50_002 * D, NOW);
    assert_eq!(w.median(), Ok(49_951 * D));
    w.say(0, 49_800 * D, NOW);
    assert_eq!(w.median(), Ok(49_951 * D));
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
        states[i] = Ahead;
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
    assert_eq!(w.states(), [Apart, Apart, Counted, Counted]);
    let w = world();
    // One of three.
    w.say(3, 50_000 * D, 0);
    w.say(0, 60_000 * D, NOW);
    assert_eq!(w.median(), Err(Error::Apart));
    assert_eq!(w.states(), [Apart, Counted, Counted, Stale(90_000)]);
}

/// Ours comes first. Zero is a source without a price.
fn asked(prices: [i128; 4]) -> Result<i128, Error> {
    let w = world();
    for (i, price) in prices.into_iter().enumerate() {
        w.say(i, price * D, NOW);
    }
    w.median()
}

#[test]
fn our_price_does_not_make_the_others_agree() {
    let others = [100_000, 103_900, 106_100];
    for ours in [0, 1, 100_000, 103_900, 106_100, 900_000] {
        let [a, b, c] = others;
        assert_eq!(asked([ours, a, b, c]), Err(Error::Apart));
    }
    assert_eq!(asked([200, 98, 98, 102]), Err(Error::Apart));
    // It can be the third that agrees with two.
    assert_eq!(asked([98, 98, 98, 102]), Ok(98 * D));
    assert_eq!(
        asked([106_100, 100_000, 100_000, 103_900]),
        Err(Error::Apart)
    );
    assert_eq!(asked([100_000, 100_000, 100_000, 103_900]), Ok(100_000 * D));
}

#[test]
fn our_price_does_not_make_the_guard_refuse_while_the_others_agree() {
    for ours in [0, 1, 9_850, 10_000, 10_115, 20_000] {
        assert_eq!(asked([ours, 9_850, 10_000, 10_115]), Ok(10_000 * D));
    }
}

#[test]
fn our_price_is_no_part_of_the_price_when_one_is_missing() {
    for ours in [9_900, 10_000, 10_050, 10_100, 10_190, 10_290] {
        assert_eq!(asked([ours, 0, 10_000, 10_190]), Ok(10_095 * D));
    }
    // Over 2% from it.
    for ours in [9_893, 10_297] {
        assert_eq!(asked([ours, 0, 10_000, 10_190]), Err(Error::Apart));
    }
    assert_eq!(asked([0, 0, 10_000, 10_190]), Err(Error::TooFew));
}

#[test]
fn one_that_is_left_out_is_no_part_of_the_price() {
    assert_eq!(asked([10_000, 10_000, 10_190, 0]), Ok(10_095 * D));
    for wild in [1, 9_000, 20_000] {
        assert_eq!(asked([10_000, 10_000, 10_190, wild]), Ok(10_095 * D));
        assert_eq!(asked([10_000, wild, 10_190, 10_000]), Ok(10_095 * D));
    }
    assert_eq!(asked([10_100, 10_000, 10_190, 10_600]), Ok(10_095 * D));
    // Ours is measured from the price, and not from the median that the wild one is still in.
    assert_eq!(asked([9_950, 10_000, 10_190, 20_000]), Ok(10_095 * D));
    let w = world();
    for (i, price) in [9_950, 10_000, 10_190, 20_000].into_iter().enumerate() {
        w.say(i, price * D, NOW);
    }
    assert_eq!(w.states(), [Counted, Counted, Counted, Apart]);
}

/// Exactly 2% from the middle one and a dollar past it, and the prices of the tests above.
const SOME: [i128; 11] = [
    0, 1, 97_999, 98_000, 100_000, 101_000, 102_000, 102_001, 103_900, 106_100, 900_000,
];

/// What comes out for these prices, zero for one that is missing, checked for what always holds.
/// Ours is at `at` among the others.
fn judged(env: &Env, address: &Address, others: [i128; 3], ours: i128, at: usize) -> Option<i128> {
    let answer = |kind: Kind, price: i128| Answer {
        source: Source {
            kind,
            address: address.clone(),
        },
        last: PriceData {
            price: price * D,
            timestamp: NOW,
        },
        state: if price > 0 { Counted } else { Missing },
    };
    let mut answers = Vec::new(env);
    for price in others {
        answers.push_back(answer(Kind::Reflector, price));
    }
    answers.insert(at as u32, answer(Kind::Flyby, ours));
    let look = judge(env, answers);
    let price = look.median?;
    let mut counted = std::vec::Vec::new();
    let mut is_ours_counted = false;
    for answer in look.answers.iter() {
        let off = (answer.last.price - price).abs();
        let is_near = answer.last.price > 0 && 50 * off <= price;
        assert_eq!(answer.state == Counted, is_near, "{others:?} {ours}");
        if is_near && is_other(&answer) {
            counted.push(answer.last.price);
        } else if is_near {
            is_ours_counted = true;
        }
    }
    assert!(counted.len() >= 2 && counted.len() + is_ours_counted as usize >= 3);
    // Of the others that agree, and of nothing else.
    counted.sort();
    let n = counted.len();
    assert_eq!(price, (counted[(n - 1) / 2] + counted[n / 2]) / 2);
    Some(price)
}

/// Every combination of three of these, in rising order.
fn sets() -> impl Iterator<Item = [i128; 3]> {
    (0..SOME.len()).flat_map(|a| {
        (a..SOME.len()).flat_map(move |b| (b..SOME.len()).map(move |c| [SOME[a], SOME[b], SOME[c]]))
    })
}

#[test]
fn our_price_can_stop_the_guard_but_never_set_or_move_its_price() {
    let env = Env::default();
    env.cost_estimate().budget().reset_unlimited();
    let address = env.register(Told, ());
    let (mut always, mut sometimes, mut never) = (0, 0, 0);
    for others in sets() {
        let mut given = None;
        let (mut gave, mut refused) = (false, false);
        // From nothing to double.
        for ours in (0..=200).map(|i| i * 1_000).chain(SOME) {
            let Some(price) = judged(&env, &address, others, ours, 0) else {
                refused = true;
                continue;
            };
            gave = true;
            assert_eq!(*given.get_or_insert(price), price, "{others:?} {ours}");
        }
        let [low, middle, high] = others;
        let agree = low > 0 && 50 * (middle - low) <= middle && 50 * (high - middle) <= middle;
        // While the others agree it cannot stop it either.
        assert!(!agree || (gave && !refused), "{others:?}");
        match (gave, refused) {
            (true, false) => always += 1,
            (true, true) => sometimes += 1,
            _ => never += 1,
        }
    }
    assert!(always > 10 && sometimes > 10 && never > 10);
}

#[test]
fn neither_the_order_nor_one_that_is_left_out_changes_the_price() {
    let env = Env::default();
    env.cost_estimate().budget().reset_unlimited();
    let address = env.register(Told, ());
    for others in sets() {
        let [a, b, c] = others;
        for ours in SOME {
            let price = judged(&env, &address, others, ours, 0);
            for (at, order) in [[a, c, b], [b, a, c], [b, c, a], [c, a, b], [c, b, a]]
                .into_iter()
                .enumerate()
            {
                let again = judged(&env, &address, order, ours, at % 4);
                assert_eq!(again, price, "{order:?} {ours}");
            }
            let Some(price) = price else { continue };
            for i in 0..3 {
                let mut without = others;
                if 50 * (others[i] * D - price).abs() > price {
                    without[i] = 0;
                }
                let again = judged(&env, &address, without, ours, 0);
                assert_eq!(again, Some(price), "{others:?} {ours}");
            }
        }
    }
}

#[test]
fn takes_ours_and_three_others_at_most() {
    let w = world();
    let makes_of = |sources: &[(Kind, usize)]| {
        let mut list = Vec::new(&w.env);
        for (kind, i) in sources {
            list.push_back(Source {
                kind: kind.clone(),
                address: w.sources[*i].address.clone(),
            });
        }
        let made = || w.env.register(Guard, (list,));
        std::panic::catch_unwind(std::panic::AssertUnwindSafe(made)).is_ok()
    };
    let makes = |kinds: &[Kind]| {
        let sources: std::vec::Vec<_> = kinds.iter().cloned().zip(0..).collect();
        makes_of(&sources)
    };
    use Kind::*;
    assert!(makes(&[Flyby, Reflector, RedStone, Chainlink]));
    assert!(!makes(&[Flyby, Flyby, RedStone, Chainlink]));
    assert!(!makes(&[Reflector, Reflector, RedStone, Chainlink]));
    assert!(makes_of(&[(Reflector, 0), (Reflector, 2), (RedStone, 1)]));
    assert!(!makes_of(&[(Reflector, 0), (Reflector, 0), (RedStone, 1)]));
}

#[test]
fn one_without_a_price_stops_no_other() {
    for i in 0..4 {
        let w = world();
        let mut states = [Counted, Counted, Counted, Counted];
        states[i] = Missing;
        w.say(i, 0, NOW);
        assert_eq!(w.states(), states);
        assert_eq!(w.median(), Ok(50_000 * D));
        // An error of its own says the same.
        w.sources[i].tell(&symbol_short!("refuses"), &true.into_val(&w.env));
        assert_eq!(w.states(), states);
        assert_eq!(w.median(), Ok(50_000 * D));
    }
}

#[test]
fn a_call_that_fails_stops_the_guard_unless_it_is_ours() {
    for i in 0..4 {
        let w = world();
        let mut states = [Counted, Counted, Counted, Counted];
        states[i] = Failed;
        // The oracle breaks on it.
        w.tell(i, symbol_short!("broken"));
        assert_eq!(w.states(), states);
        let ours = i == 0;
        let expected = if ours {
            Ok(50_000 * D)
        } else {
            Err(Error::Failed)
        };
        assert_eq!(w.median(), expected);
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
    assert_eq!(look.answers.get(0).unwrap().state, Failed);
    assert_eq!(look.median, None);
}

/// Has another contract answer, as Chainlink does on testnet.
#[contract]
struct Proxy;

#[contractimpl]
impl Proxy {
    pub fn __constructor(env: Env, behind: Address) {
        env.storage().instance().set(&0, &behind);
    }

    pub fn latest_round(env: Env, data_id: BytesN<32>, decimals: u32) -> Round {
        let behind: Address = env.storage().instance().get(&0).unwrap();
        ChainlinkClient::new(&env, &behind).latest_round(&data_id, &decimals)
    }
}

/// Calls the next of these contracts, and the last one asks the guard.
#[contract]
struct Hop;

#[contractimpl]
impl Hop {
    pub fn go(env: Env, mut rest: Vec<Address>, guard: Address) -> Look {
        match rest.pop_front() {
            Some(next) => HopClient::new(&env, &next).go(&rest, &guard),
            None => GuardClient::new(&env, &guard).look(&symbol_short!("BTC")),
        }
    }
}

#[test]
fn no_depth_of_calls_gets_another_price() {
    let sweep = || {
        let w = world();
        w.env.cost_estimate().budget().reset_unlimited();
        for (i, price) in [101_000, 100_000, 102_000, 101_900].into_iter().enumerate() {
            w.say(i, price * D, NOW);
        }
        let mut list: Vec<Source> = Vec::new(&w.env);
        for answer in w.guard.look(&w.asset).answers {
            list.push_back(answer.source);
        }
        let mut chainlink = list.pop_back().unwrap();
        chainlink.address = w.env.register(Proxy, (chainlink.address,));
        list.push_back(chainlink);
        let guard = w.env.register(Guard, (list,));
        let mut seen = std::vec::Vec::new();
        for hops in 90..=100 {
            let mut rest = Vec::new(&w.env);
            for _ in 1..hops {
                rest.push_back(w.env.register(Hop, ()));
            }
            let first = HopClient::new(&w.env, &w.env.register(Hop, ()));
            let look = first.try_go(&rest, &guard).map(|look| look.unwrap());
            seen.push(look.ok().map(|look| look.median.map(|price| price / D)));
        }
        seen
    };
    // Each of the calls takes some of the stack here.
    let thread = std::thread::Builder::new().stack_size(1 << 30);
    let seen = thread.spawn(sweep).unwrap().join().unwrap();
    // One hop before the guard cannot call anybody, only Chainlink fails.
    let mut expected = [Some(Some(101_900)); 11];
    expected[8..].copy_from_slice(&[Some(None), Some(None), None]);
    assert_eq!(seen, expected);
}

#[test]
fn a_call_keeps_it_on_stellar_for_30_more_days() {
    let w = world();
    let left = || {
        let instance = || w.env.storage().instance().get_ttl();
        w.env.as_contract(&w.guard.address, instance)
    };
    assert!(left() < 518_400);
    w.median().unwrap();
    assert_eq!(left(), 518_400);
}

#[test]
fn says_so_when_it_does_not_know_the_asset() {
    let w = world();
    let asked = w.guard.try_median(&symbol_short!("ETH"));
    assert_eq!(asked, Err(Ok(Error::Unknown)));
    let look = w.guard.look(&symbol_short!("ETH"));
    assert_eq!((look.answers.len(), look.median), (0, None));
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
    // A time that does not fit with anything added.
    w.tell(
        1,
        PriceData {
            price: 50_000 * D,
            timestamp: u64::MAX,
        },
    );
    assert_eq!(w.states(), [Counted, Ahead, Counted, Counted]);
    w.say(1, 50_000 * D, NOW);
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
