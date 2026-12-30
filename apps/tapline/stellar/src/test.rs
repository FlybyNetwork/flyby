use super::*;
use flyby_hub::testutils::TestHub;
use soroban_sdk::testutils::{storage::Instance as _, Address as _, Events as _, Ledger as _};
use soroban_sdk::token::StellarAssetClient;
use soroban_sdk::{symbol_short, Event as _};

/// Says what it was told, and without a price fails as the guard does.
#[contract]
struct Told;

#[contractimpl]
impl Told {
    pub fn tell(env: Env, price: Option<i128>) {
        env.storage().instance().set(&0, &price);
    }

    pub fn median(env: Env, asset: Symbol) -> Result<i128, Error> {
        assert_eq!(asset, symbol_short!("XLM"));
        let price: Option<i128> = env.storage().instance().get(&0).unwrap();
        price.ok_or(Error::BadState)
    }
}

/// The prices of `after` are from 99 to 101, and this is 100 with the guard's decimals.
const PRICE: i128 = 100_000_000;

struct World {
    chain: Env,
    hub: TestHub,
    book: TaplineClient<'static>,
    guard: ToldClient<'static>,
}

fn world() -> World {
    world_with(true)
}

fn world_with(is_guarded: bool) -> World {
    let chain = Env::default();
    chain.mock_all_auths();
    let hub = TestHub::new(&chain);
    let owner = Address::generate(&chain);
    let dollar = chain.register_stellar_asset_contract_v2(owner.clone());
    StellarAssetClient::new(&chain, &dollar.address()).mint(&hub.hub.address, &6000);
    let guard = ToldClient::new(&chain, &chain.register(Told, ()));
    guard.tell(&Some(PRICE));
    let args = (
        hub.hub.address.clone(),
        owner,
        dollar.address(),
        symbol_short!("XLM"),
        is_guarded.then(|| guard.address.clone()),
    );
    let book = chain.register(Tapline, args);
    World {
        book: TaplineClient::new(&chain, &book),
        hub,
        guard,
        chain,
    }
}

impl World {
    fn open(&self) -> u64 {
        let engine_app = BytesN::from_array(&self.chain, &[9; 32]);
        self.book.open(&self.hub.operator, &engine_app)
    }

    /// After that many taps, with the prices of the ten seconds from ten times as many on.
    fn after(&self, taps: i128) -> Totals {
        Totals {
            taps,
            staked: 200,
            paid: 190,
            held: 5010,
            owed: 700,
            since: 77,
            from: taps as u64 * 10,
            until: taps as u64 * 10 + 10,
            prices: BytesN::from_array(&self.chain, &[taps as u8; 32]),
            low: 99,
            high: 101,
            compared: 0,
        }
    }

    fn bytes(&self, t: &Totals) -> Bytes {
        let mut state = Bytes::new(&self.chain);
        for n in [t.taps, t.staked, t.paid, t.held, t.owed] {
            state.extend_from_array(&n.to_be_bytes());
        }
        for n in [t.since, t.from, t.until] {
            state.extend_from_array(&n.to_be_bytes());
        }
        state.append(&t.prices.clone().into());
        for n in [t.low, t.high] {
            state.extend_from_array(&n.to_be_bytes());
        }
        state
    }

    /// As the session sends them: the record, and the same to be checked.
    fn commit(&self, id: u64, number: u64, totals: &Totals) -> bool {
        let state = self.bytes(totals);
        let action = Some((number, state.clone()));
        let (app, key) = (&self.book.address, &record(&self.chain));
        self.hub.commit(app, key, id, number, &state, false, action)
    }

    fn release(&self, id: u64, number: u64, state: &Bytes) -> bool {
        let (app, key) = (&self.book.address, &record(&self.chain));
        self.hub.commit(app, key, id, number, state, true, None)
    }

    fn taps(&self) -> i128 {
        self.book.totals().unwrap().taps
    }
}

#[test]
fn the_totals_follow_the_session_and_come_home() {
    let w = world();
    assert_eq!(w.book.totals(), None);
    let id = w.open();
    assert_eq!(w.book.totals(), None);
    let engine_app = BytesN::from_array(&w.chain, &[9; 32]);
    assert!(w.book.try_open(&w.hub.operator, &engine_app).is_err());
    assert!(w.commit(id, 1, &w.after(6)));
    let event = Accepted {
        from: 60,
        until: 70,
        prices: w.after(6).prices,
    };
    let told = w.chain.events().all().filter_by_contract(&w.book.address);
    assert_eq!(told, [event.to_xdr(&w.chain, &w.book.address)]);
    assert_eq!(w.book.totals(), Some(w.after(6)));
    w.book.close();
    assert!(w.release(id, 2, &w.bytes(&w.after(7))));
    assert_eq!(w.taps(), 7);
    assert_ne!(w.open(), id);
    assert_eq!(w.taps(), 7);
}

#[test]
fn totals_that_break_a_rule_are_refused_and_the_last_good_ones_stay() {
    let w = world();
    let id = w.open();
    let good = w.after(6);
    assert!(w.commit(id, 1, &good));
    let next = w.after(7);
    let bad = [
        (
            Error::OwesTooMuch,
            Totals {
                owed: 5011,
                ..next.clone()
            },
        ),
        (
            Error::GoesBack,
            Totals {
                taps: 5,
                ..next.clone()
            },
        ),
        (
            Error::GoesBack,
            Totals {
                staked: 199,
                ..next.clone()
            },
        ),
        (
            Error::GoesBack,
            Totals {
                paid: 189,
                ..next.clone()
            },
        ),
        (
            Error::GoesBack,
            Totals {
                since: 78,
                ..next.clone()
            },
        ),
        (
            Error::GoesBack,
            Totals {
                from: 60,
                until: 69,
                ..next.clone()
            },
        ),
        (
            Error::BadState,
            Totals {
                from: 81,
                ..next.clone()
            },
        ),
        (
            Error::BadState,
            Totals {
                owed: -1,
                ..next.clone()
            },
        ),
        (
            Error::BadState,
            Totals {
                low: 102,
                ..next.clone()
            },
        ),
        (
            Error::BadState,
            Totals {
                low: 0,
                ..next.clone()
            },
        ),
        (
            Error::TooNew,
            Totals {
                until: 121,
                ..next.clone()
            },
        ),
    ];
    let app = &w.book.address;
    for (why, totals) in &bad {
        let refused = w.book.try_flyby_action(app, &w.bytes(totals));
        assert_eq!(refused, Err(Ok(*why)));
        let (key, old) = (record(&w.chain), w.bytes(&good));
        let refused = w.book.try_flyby_check(&key, &old, &w.bytes(totals));
        assert_eq!(refused, Err(Ok(*why)));
        assert!(!w.commit(id, 2, totals));
        assert!(!w.release(id, 2, &w.bytes(totals)));
        assert_eq!(w.book.totals(), Some(good.clone()));
    }
    // The hub takes one with a price that is far off, and this contract leaves it aside.
    for (number, (low, high)) in (2..).zip([(89, 101), (99, 111)]) {
        let far = Totals {
            low,
            high,
            ..next.clone()
        };
        let refused = w.book.try_flyby_action(app, &w.bytes(&far));
        assert_eq!(refused, Err(Ok(Error::TooFar)));
        assert!(w.commit(id, number, &far));
        assert_eq!(w.book.totals(), Some(good.clone()));
    }
    // So with more than the hub has, which can be true: somebody took theirs out and was paid first.
    let more = Totals {
        held: 6001,
        ..next.clone()
    };
    let refused = w.book.try_flyby_action(app, &w.bytes(&more));
    assert_eq!(refused, Err(Ok(Error::NotBacked)));
    assert!(w.commit(id, 4, &more));
    assert_eq!(w.book.totals(), Some(good.clone()));
    // To the last dollar and to a tenth of the price is allowed.
    let full = Totals {
        held: 6000,
        owed: 6000,
        low: 90,
        high: 110,
        ..next
    };
    assert!(w.commit(id, 5, &full));
    assert_eq!(w.book.totals(), Some(full.clone()));
    // The record comes home all the same, and what was here stays.
    assert!(w.release(
        id,
        6,
        &w.bytes(&Totals {
            held: 6001,
            ..full.clone()
        })
    ));
    assert_eq!(w.book.totals(), Some(full));
    assert_ne!(w.open(), id);
}

/// Totals go on being told while there is nothing to compare, and then nothing says that they were compared.
#[test]
fn without_a_price_of_the_guards_or_a_new_one_here_totals_are_taken_over() {
    let w = world();
    let put = |w: &World, totals: &Totals| {
        let app = &w.book.address;
        assert!(w.book.try_flyby_action(app, &w.bytes(totals)).is_ok());
        w.book.totals().unwrap().compared
    };
    let far = |totals: Totals| Totals {
        high: 9_999,
        ..totals
    };
    // The guard has none.
    w.guard.tell(&None);
    assert_eq!(put(&w, &far(w.after(1))), 0);
    w.guard.tell(&Some(PRICE));
    // There was none on the session.
    let none = Totals {
        low: 0,
        high: 0,
        ..w.after(2)
    };
    assert_eq!(put(&w, &none), 0);
    // The last of them is just new enough, and then too old.
    w.chain.ledger().set_timestamp(40 + RECENT);
    assert_eq!(put(&w, &w.after(3)), 40 + RECENT);
    w.chain.ledger().set_timestamp(51 + RECENT);
    assert_eq!(put(&w, &far(w.after(4))), 40 + RECENT);

    let alone = world_with(false);
    assert_eq!(put(&alone, &far(alone.after(3))), 0);
}

#[test]
fn a_report_beside_a_release_is_refused_and_the_release_has_its_prices() {
    let w = world();
    let id = w.open();
    assert!(w.commit(id, 1, &w.after(6)));
    let [report, release] = [
        w.after(7),
        Totals {
            from: 0,
            ..w.after(8)
        },
    ];
    let (app, key) = (&w.book.address, &record(&w.chain));
    let beside = Some((2, w.bytes(&report)));
    assert!(w
        .hub
        .commit(app, key, id, 2, &w.bytes(&release), true, beside));
    assert_eq!(w.book.totals(), Some(release));
}

#[test]
fn a_record_comes_home_as_it_was_lent_or_with_a_price_that_is_far_off_and_never_with_nonsense() {
    let w = world();
    let id = w.open();
    assert!(w.release(id, 1, &Bytes::new(&w.chain)));
    assert_eq!(w.book.totals(), None);
    let id = w.open();
    assert!(w.commit(id, 1, &w.after(6)));
    assert!(!w.release(id, 2, &Bytes::from_slice(&w.chain, b"nonsense")));
    let far = Totals {
        high: 9_999,
        ..w.after(8)
    };
    assert!(w.release(id, 2, &w.bytes(&far)));
    assert_eq!(w.taps(), 6);
    w.open();
}

#[test]
fn a_silent_session_loses_the_record() {
    let w = world();
    let id = w.open();
    assert!(w.commit(id, 1, &w.after(6)));
    let ready = w.book.close();
    assert!(w.book.try_rollback().is_err());
    w.chain.ledger().set_sequence_number(ready);
    w.book.rollback();
    assert!(!w.release(id, 2, &w.bytes(&w.after(7))));
    assert_eq!(w.taps(), 6);
}

#[test]
fn a_silent_session_leaves_no_totals_that_were_refused() {
    let w = world();
    let id = w.open();
    assert!(w.commit(id, 1, &w.after(6)));
    let owes = Totals {
        owed: 5011,
        ..w.after(7)
    };
    assert!(!w.commit(id, 2, &owes));
    w.chain.ledger().set_sequence_number(w.book.close());
    w.book.rollback();
    assert_eq!(w.taps(), 6);
    w.open();
}

#[test]
fn nobody_else_writes_the_totals_or_moves_the_record() {
    let w = world();
    w.open();
    let state = w.bytes(&w.after(9));
    let stranger = Address::generate(&w.chain);
    let refused = w.book.try_flyby_action(&stranger, &state);
    assert_eq!(refused, Err(Ok(Error::NotAllowed)));
    w.chain.set_auths(&[]);
    let engine_app = BytesN::from_array(&w.chain, &[9; 32]);
    assert!(w.book.try_open(&w.hub.operator, &engine_app).is_err());
    assert!(w.book.try_close().is_err());
    assert!(w.book.try_rollback().is_err());
    let key = record(&w.chain);
    assert!(w.book.try_flyby_undelegate(&key, &state).is_err());
    let app = &w.book.address;
    assert!(w.book.try_flyby_action(app, &state).is_err());
}

#[test]
fn asking_for_the_totals_keeps_the_contract_from_being_archived() {
    let w = world();
    let left = || {
        w.chain
            .as_contract(&w.book.address, || w.chain.storage().instance().get_ttl())
    };
    let days = left();
    w.chain.ledger().with_mut(|l| l.sequence_number += days);
    assert_eq!(left(), 0);
    w.book.totals();
    assert_eq!(left(), 518_400);
}

/// An operator pays 1 XLM for a commit at most, and to keep a contract for longer costs more than that.
#[test]
fn what_the_hub_calls_keeps_the_contract_no_longer() {
    let w = world();
    let id = w.open();
    let lives = || {
        let read = || w.chain.storage().instance().get_ttl();
        w.chain.as_contract(&w.book.address, read)
    };
    w.chain.ledger().with_mut(|l| {
        l.min_persistent_entry_ttl = 518_400;
        l.sequence_number += 400_000;
    });
    let left = lives();
    assert!(left < 518_400 / 2);
    assert!(w.commit(id, 1, &w.after(6)));
    assert!(w.release(id, 2, &w.bytes(&w.after(7))));
    assert_eq!(lives(), left);
}
