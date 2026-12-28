use super::*;
use soroban_sdk::{symbol_short, testutils::Events as _, Event};

/// Answers whatever it was told.
#[contract]
struct Told;

#[contractimpl]
impl Told {
    pub fn tell(env: Env, price: i128, decimals: u32) {
        env.storage().instance().set(&0, &(price, decimals));
    }

    /// A price below zero is an error of the guard's.
    pub fn median(env: Env, asset: Symbol) -> Result<i128, Error> {
        assert_eq!(asset, symbol_short!("BTC"));
        let (price, _): (i128, u32) = env.storage().instance().get(&0).unwrap();
        match price {
            -1 => Err(Error::TooFew),
            -2 => Err(Error::Apart),
            -3 => Err(Error::Unknown),
            -4 => Err(Error::Failed),
            _ => Ok(price),
        }
    }

    pub fn decimals(env: Env) -> u32 {
        let (_, decimals): (i128, u32) = env.storage().instance().get(&0).unwrap();
        decimals
    }
}

struct World {
    env: Env,
    guard: ToldClient<'static>,
    prices: PricesClient<'static>,
}

fn world() -> World {
    let env = Env::default();
    let guard = ToldClient::new(&env, &env.register(Told, ()));
    let prices = env.register(Prices, (guard.address.clone(),));
    World {
        prices: PricesClient::new(&env, &prices),
        guard,
        env,
    }
}

impl World {
    fn worth(&self, amount: i128) -> Result<i128, Error> {
        match self.prices.try_worth(&symbol_short!("BTC"), &amount) {
            Ok(worth) => Ok(worth.unwrap()),
            Err(e) => Err(e.unwrap()),
        }
    }
}

#[test]
fn tells_what_an_amount_is_worth_and_says_so_in_an_event() {
    let w = world();
    for decimals in [8, 14] {
        w.guard.tell(&(50_000 * 10i128.pow(decimals)), &decimals);
        assert_eq!(w.worth(3), Ok(150_000));
    }
    let said = Worth {
        asset: symbol_short!("BTC"),
        amount: 3,
        dollars: 150_000,
    };
    assert_eq!(
        w.env.events().all().filter_by_contract(&w.prices.address),
        [said.to_xdr(&w.env, &w.prices.address)]
    );
}

#[test]
fn says_why_the_guard_has_no_price() {
    let w = world();
    w.guard.tell(&-1, &14);
    assert_eq!(w.worth(1), Err(Error::TooFew));
    w.guard.tell(&-2, &14);
    assert_eq!(w.worth(1), Err(Error::Apart));
    w.guard.tell(&-3, &14);
    assert_eq!(w.worth(1), Err(Error::Unknown));
    w.guard.tell(&-4, &14);
    assert_eq!(w.worth(1), Err(Error::Failed));
}

#[test]
fn an_amount_that_does_not_fit_is_refused() {
    let w = world();
    let price = 50_000 * 10i128.pow(14);
    w.guard.tell(&price, &14);
    let most = i128::MAX / price;
    assert_eq!(w.worth(most), Ok(most * 50_000));
    assert_eq!(w.worth(most + 1), Err(Error::TooLarge));
    assert_eq!(w.worth(-most), Ok(-most * 50_000));
    assert_eq!(w.worth(i128::MIN), Err(Error::TooLarge));
}
