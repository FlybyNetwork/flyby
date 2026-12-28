use super::*;
use soroban_sdk::{
    symbol_short,
    testutils::{Events as _, Ledger as _},
    Event,
};

/// Answers whatever it was told, for bitcoin alone.
#[contract]
struct Told;

#[contractimpl]
impl Told {
    pub fn __constructor(env: Env, decimals: u32) {
        env.storage().instance().set(&0, &decimals);
    }

    pub fn tell(env: Env, last: PriceData) {
        env.storage().instance().set(&1, &last);
    }

    pub fn lastprice(env: Env, asset: Asset) -> Option<PriceData> {
        let last = env.storage().instance().get(&1);
        last.filter(|_| asset == Asset::Other(symbol_short!("BTC")))
    }

    pub fn decimals(env: Env) -> u32 {
        env.storage().instance().get(&0).unwrap()
    }
}

const NOW: u64 = 10_000;
/// Dollars, with the decimals of the oracle, and of Reflector.
const OURS: i128 = 100_000_000;
const THEIRS: i128 = 100_000_000_000_000;

struct World {
    env: Env,
    ours: ToldClient<'static>,
    theirs: ToldClient<'static>,
    prices: PricesClient<'static>,
}

fn world() -> World {
    let env = Env::default();
    env.ledger().set_timestamp(NOW);
    let ours = ToldClient::new(&env, &env.register(Told, (8u32,)));
    let theirs = ToldClient::new(&env, &env.register(Told, (14u32,)));
    let prices = env.register(Prices, (ours.address.clone(), theirs.address.clone()));
    World {
        prices: PricesClient::new(&env, &prices),
        ours,
        theirs,
        env,
    }
}

impl World {
    fn tell(&self, ours: i128, theirs: i128) {
        self.age(ours, 0, theirs, 0);
    }

    fn age(&self, ours: i128, our_age: u64, theirs: i128, their_age: u64) {
        self.ours.tell(&PriceData {
            price: ours,
            timestamp: NOW - our_age,
        });
        self.theirs.tell(&PriceData {
            price: theirs,
            timestamp: NOW - their_age,
        });
    }

    fn worth(&self, amount: i128) -> Result<i128, Error> {
        let btc = Asset::Other(symbol_short!("BTC"));
        match self.prices.try_worth(&btc, &amount) {
            Ok(worth) => Ok(worth.unwrap()),
            Err(e) => Err(e.unwrap()),
        }
    }
}

#[test]
fn tells_what_an_amount_is_worth_and_says_so_in_an_event() {
    let w = world();
    w.tell(50_000 * OURS, 50_100 * THEIRS);
    assert_eq!(w.worth(3), Ok(150_000));
    let said = Worth {
        asset: Asset::Other(symbol_short!("BTC")),
        amount: 3,
        dollars: 150_000,
    };
    assert_eq!(
        w.env.events().all().filter_by_contract(&w.prices.address),
        [said.to_xdr(&w.env, &w.prices.address)]
    );
}

#[test]
fn refuses_when_the_two_are_over_a_tenth_apart() {
    let w = world();
    w.tell(110 * OURS, 100 * THEIRS);
    assert_eq!(w.worth(1), Ok(110));
    w.tell(110 * OURS + 1, 100 * THEIRS);
    assert_eq!(w.worth(1), Err(Error::Disagree));
    w.tell(90 * OURS, 100 * THEIRS);
    assert_eq!(w.worth(1), Ok(90));
    w.tell(90 * OURS - 1, 100 * THEIRS);
    assert_eq!(w.worth(1), Err(Error::Disagree));
}

#[test]
fn refuses_when_either_is_old_or_missing() {
    let w = world();
    assert_eq!(w.worth(1), Err(Error::NoPrice));
    let eth = Asset::Other(symbol_short!("ETH"));
    w.age(100 * OURS, OLDEST, 100 * THEIRS, SECOND_OLDEST);
    assert_eq!(w.worth(1), Ok(100));
    assert_eq!(w.prices.try_worth(&eth, &1), Err(Ok(Error::NoPrice)));
    w.age(100 * OURS, OLDEST + 1, 100 * THEIRS, 0);
    assert_eq!(w.worth(1), Err(Error::TooOld));
    w.age(100 * OURS, 0, 100 * THEIRS, SECOND_OLDEST + 1);
    assert_eq!(w.worth(1), Err(Error::TooOld));
}

#[test]
fn refuses_a_price_of_zero_or_less() {
    let w = world();
    for wrong in [0, -1] {
        for (ours, theirs) in [(wrong, 1), (1, wrong), (wrong, wrong)] {
            w.tell(ours * OURS, theirs * THEIRS);
            assert_eq!(w.worth(1), Err(Error::NoPrice));
        }
    }
}
