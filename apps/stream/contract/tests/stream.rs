use ::stream::*;
use flyby_engine::*;
use flyby_token::ERC20Client;
use thruput_sdk::stats::gas_remaining;
use thruput_sdk::*;

#[path = "../../../../engine/testapp/holds.rs"]
mod holds;
use holds::Holds;

const HOME: StellarAddress = StellarAddress::Contract([7; 32]);
const XLM: StellarAddress = StellarAddress::Contract([8; 32]);
const PAYER: StellarAddress = StellarAddress::Account([2; 32]);
/// A contract, whose address is shorter than an account's.
const TO: StellarAddress = StellarAddress::Contract([3; 32]);
/// Deliveries number everything that arrives, so the stream is the second.
const ID: u64 = 2;
/// 0.2 XLM a second.
const RATE: i128 = 2_000_000;
const FUNDS: i128 = 10 * RATE;
const ENDS: u64 = 60_000;
const WAIT_MS: u64 = WAIT / 1_000_000;

fn who(name: &str) -> ContractAddress {
    ContractAddress::named(name)
}

fn port() -> FlybyPortClient {
    FlybyPortClient::new(&who("port"))
}

fn token() -> ERC20Client {
    ERC20Client::new(&who("token"))
}

fn streams() -> StreamsClient {
    StreamsClient::new(&who("streams"))
}

fn bytes<const N: u32>(bytes: &[u8]) -> types::BytesM<N> {
    bytes.try_into().unwrap()
}

struct World {
    env: TestEnvironmentHandle,
    /// In milliseconds, on a whole second.
    start: u64,
    said: Holds,
}

impl World {
    /// Stream 2 opened, and at 0 ms the payer put ten seconds' pay in it.
    fn new() -> Self {
        let env = TestEnvironment::no_cost();
        if std::env::var("BUILT").is_ok() {
            // What is shipped, with the gas and the memory that it takes.
            for (file, at) in [
                ("flyby_port", "port"),
                ("flyby_token", "token"),
                ("flyby_tasks", "tasks"),
                ("stream", "streams"),
            ] {
                let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../contracts/engine");
                let contract = load_rv32_contract(format!("{folder}/{file}.rv32a"));
                env.setup_create_contract(&contract);
                env.setup_create_deployment(&who(at), &contract);
            }
        } else {
            flyby_port::register_mock_contract(&env).deploy_contract_to(&who("port"));
            flyby_token::register_mock_contract(&env).deploy_contract_to(&who("token"));
            flyby_tasks::register_mock_contract(&env).deploy_contract_to(&who("tasks"));
            ::stream::register_mock_contract(&env).deploy_contract_to(&who("streams"));
        }
        let mut w = World {
            env,
            start: 0,
            said: Holds::default(),
        };
        w.run("operator", || {
            port().initialize(&who("operator"));
            token().initialize(&who("port"));
            streams().initialize(&Config {
                port: Address::new(who("port")),
                home: HOME,
                tasks: Address::new(who("tasks")),
                token: Address::new(who("token")),
            });
        })
        .assert_success();
        w.env.advance_block();
        w.run("operator", || port().add_token(&XLM, &who("token")))
            .assert_success();
        w.env.advance_block();
        w.run("operator", || {
            port().credit(1, &XLM, &who("payer"), 100 * RATE)
        })
        .assert_success();
        w.env.advance_block();
        w.run("payer", || {
            token().adjust_allowance(&who("streams"), 100 * RATE)
        })
        .assert_success();
        let now = w
            .run("operator", get_block_timepoint)
            .assert_return_as::<TimePoint>();
        w.start = (*now / 1_000_000_000 + 2) * 1000;
        w.env
            .advance_block_at(TimePoint::new((w.start - 500) * 1_000_000));
        w.receive(ID, HOME, RATE, ENDS).assert_success();
        w.at(0);
        w.fund(FUNDS).assert_success();
        w
    }

    fn run<R: xdr::WriteXDR + 'static>(
        &self,
        caller: &str,
        f: impl FnOnce() -> R + std::panic::UnwindSafe + 'static,
    ) -> TransactResult {
        let result = self.env.transact(|tx| tx.call(&who(caller)).run(f));
        self.said.hear(&result, &[who("token")]);
        result
    }

    fn at(&self, ms: u64) {
        self.env
            .advance_block_at(TimePoint::new((self.start + ms) * 1_000_000));
    }

    /// What the contract says it has for whoever earns it, and for the payer.
    fn kept(&self) -> [i128; 2] {
        [TO, PAYER].map(|address| {
            let account = self.run("operator", move || address.stand_in());
            let account = account.assert_return_as();
            self.said.of(who("token"), who("streams"), account)
        })
    }

    fn held(&self) -> i128 {
        self.run("operator", || token().get_balance_of(&who("streams")))
            .assert_return_as()
    }

    fn receive(
        &self,
        arrival: u64,
        app: StellarAddress,
        rate: i128,
        time_ms: u64,
    ) -> TransactResult {
        self.receive_of(PAYER, TO, arrival, app, rate, time_ms)
    }

    fn receive_of(
        &self,
        payer: StellarAddress,
        to: StellarAddress,
        arrival: u64,
        app: StellarAddress,
        rate: i128,
        time_ms: u64,
    ) -> TransactResult {
        let payer = payer.to_stellar();
        let data = [
            who("payer").as_slice(),
            &rate.to_be_bytes(),
            &(time_ms / 1000).to_be_bytes()[..],
            &[payer.len() as u8],
            payer.as_slice(),
            to.to_stellar().as_slice(),
        ]
        .concat();
        self.receive_raw(arrival, app, data)
    }

    fn receive_raw(&self, arrival: u64, app: StellarAddress, data: Vec<u8>) -> TransactResult {
        self.run("operator", move || {
            let (key, state) = (bytes(&[0; 8]), bytes(&[]));
            port().receive(arrival, &who("streams"), &app, key, state, bytes(&data))
        })
    }

    fn fund(&self, amount: i128) -> TransactResult {
        self.run("payer", move || streams().fund(ID, amount))
    }

    fn pause(&self, paused: bool) -> TransactResult {
        self.run("payer", move || streams().pause(ID, paused))
    }

    fn collect(&self) -> TransactResult {
        self.run("anyone", || streams().collect(ID))
    }

    fn tick(&self) -> TransactResult {
        self.tick_of(TIMER)
    }

    fn tick_of(&self, tag: u64) -> TransactResult {
        self.run("operator", move || {
            FlybyTasksClient::new(&who("tasks")).run(&who("streams"), tag)
        })
    }

    /// At this time, with the timer called a second before, as it is.
    fn on_time(&self, tag: u64, ms: u64) {
        self.at(ms - 1000);
        self.tick_of(tag).assert_success();
        self.at(ms);
    }

    fn stream(&self) -> Stream {
        self.run("operator", || streams().stream(ID))
            .assert_return_as::<Option<Stream>>()
            .unwrap()
    }
}

fn fails(result: TransactResult, with: StreamError) {
    assert_eq!(result.assert_abort_as::<StreamError>(), with);
}

/// What went out to Stellar, and to whom.
fn paid(result: &TransactResult) -> Vec<(StellarAddress, i128)> {
    result.assert_success();
    let exits = result.filter_events::<ExitEvent>(&who("token"));
    // Theirs even while Stellar has not paid it, and not the contract's, which has no key.
    for exit in &exits {
        assert_ne!(exit.topic(1).unwrap().as_ref(), who("streams").as_slice());
    }
    exits
        .iter()
        .map(|e| (e.payload().to, e.payload().amount))
        .collect()
}

/// The stream went home with all that was ever `earned`.
fn went_home(result: &TransactResult, earned: i128) {
    let commits = result.filter_events::<CommitEvent>(&who("port"));
    assert_eq!(commits.len(), 1);
    assert!(commits[0].payload().release);
    assert_eq!(commits[0].payload().state.as_slice(), earned.to_be_bytes());
}

#[test]
fn pay_builds_up_by_the_moment_and_goes_only_to_who_earns_it() {
    let w = World::new();
    w.at(1500);
    assert_eq!(paid(&w.collect()), [(TO, RATE * 3 / 2)]);
    w.at(1501);
    // A thousandth of a second later there is too little for a payout.
    fails(w.collect(), StreamError::TooLittle);
    w.at(4000);
    assert_eq!(paid(&w.collect()), [(TO, RATE * 5 / 2)]);
    w.at(4001);
    assert_eq!(w.held(), FUNDS - 4 * RATE);
}

/// Without the operator, that much is theirs on Stellar.
#[test]
fn what_was_earned_counts_for_who_earned_it_every_minute() {
    let w = World::new();
    w.receive(ID + 1, HOME, RATE, 150_000).assert_success();
    w.at(1);
    let fund = || streams().fund(ID + 1, 90 * RATE);
    w.run("payer", fund).assert_success();
    w.at(2);
    w.run("operator", || {
        FlybyAppClient::new(&who("streams")).flyby_release(ID)
    })
    .assert_success();
    assert_eq!(w.kept(), [0, 90 * RATE]);
    let mut before = 0;
    for ms in [61_500, 122_500] {
        w.on_time(COUNTER, ms);
        w.tick_of(COUNTER).assert_success();
        let [earned, left] = w.kept();
        assert_eq!(earned, ((ms as i128 - 1) * RATE / 1000).min(90 * RATE));
        assert!(earned > before);
        assert_eq!(earned + left, 90 * RATE);
        before = earned;
    }
    // It ends then, and has paid all.
    w.on_time(TIMER, 151_000);
    assert_eq!(paid(&w.tick()).len(), 1);
    assert_eq!(w.kept(), [0, 0]);
    w.at(200_000);
    w.tick_of(COUNTER).assert_success();
    assert_eq!(w.kept(), [0, 0]);
}

#[test]
fn nobody_earns_more_than_is_there() {
    let w = World::new();
    w.at(ENDS / 2);
    assert_eq!(paid(&w.collect()), [(TO, FUNDS)]);
    w.at(ENDS / 2 + 1);
    fails(w.collect(), StreamError::TooLittle);
    // What is added later is earned from then on, not for the time it was empty.
    w.at(ENDS - 5000);
    w.fund(FUNDS).assert_success();
    w.at(ENDS - 4000);
    assert_eq!(paid(&w.collect()), [(TO, RATE)]);
    w.on_time(TIMER, ENDS + 1);
    let end = w.tick();
    assert_eq!(paid(&end), [(TO, 4 * RATE), (PAYER, 5 * RATE)]);
    went_home(&end, FUNDS + 5 * RATE);
    w.at(ENDS + 2);
    assert_eq!(w.held(), 0);
}

#[test]
fn a_payer_can_end_it_early_and_owes_what_was_earned() {
    let w = World::new();
    w.at(3000);
    let release = || FlybyAppClient::new(&who("streams")).flyby_release(ID);
    fails(w.run("payer", release), StreamError::NotAllowed);
    let end = w.run("operator", release);
    assert_eq!(paid(&end), [(TO, 3 * RATE), (PAYER, 7 * RATE)]);
    went_home(&end, 3 * RATE);
    w.at(3001);
    fails(w.collect(), StreamError::NotHere);
    fails(w.fund(1), StreamError::NotHere);
    assert_eq!(w.held(), 0);
}

#[test]
fn nothing_is_earned_while_it_is_paused() {
    let w = World::new();
    let said = |call: &TransactResult| {
        call.assert_success();
        call.filter_events::<PauseEvent>(&who("streams")).len()
    };
    w.at(2000);
    assert_eq!(said(&w.pause(true)), 1);
    w.at(3000);
    // Pausing twice changes nothing, not even since when.
    assert_eq!(said(&w.pause(true)), 0);
    // What was earned before can go out meanwhile, once.
    w.at(4000);
    assert_eq!(paid(&w.collect()), [(TO, 2 * RATE)]);
    w.at(4500);
    fails(w.collect(), StreamError::TooLittle);
    w.fund(RATE).assert_success();
    w.at(5000);
    assert_eq!(said(&w.pause(false)), 1);
    w.at(6000);
    assert_eq!(said(&w.pause(false)), 0);
    w.at(7000);
    assert_eq!(paid(&w.collect()), [(TO, 2 * RATE)]);
    w.at(7001);
    let stream = w.stream();
    assert_eq!((stream.left, stream.paid), (7 * RATE, 4 * RATE));
    assert_eq!(*stream.ends / 1_000_000, w.start + ENDS);
}

#[test]
fn one_that_ends_while_it_is_paused_pays_up_to_the_pause() {
    let ends: [fn(&World) -> TransactResult; 3] = [
        |w| {
            w.on_time(TIMER, ENDS + 1);
            w.tick()
        },
        |w| {
            w.at(ENDS + 5000);
            w.run("anyone", || streams().close(ID))
        },
        |w| {
            w.at(9000);
            w.run("operator", || {
                FlybyAppClient::new(&who("streams")).flyby_release(ID)
            })
        },
    ];
    for end in ends {
        let w = World::new();
        w.at(3000);
        w.pause(true).assert_success();
        let end = end(&w);
        assert_eq!(paid(&end), [(TO, 3 * RATE), (PAYER, 7 * RATE)]);
        went_home(&end, 3 * RATE);
        w.at(ENDS + 6000);
        assert_eq!(w.held(), 0);
        fails(w.pause(false), StreamError::NotHere);
    }
}

#[test]
fn a_pause_in_the_last_moment_counts_and_one_at_the_end_does_not() {
    let w = World::new();
    w.at(1000);
    w.fund(50 * RATE).assert_success();
    w.on_time(TIMER, ENDS - 1);
    w.pause(true).assert_success();
    w.at(ENDS);
    fails(w.pause(true), StreamError::TooLate);
    fails(w.pause(false), StreamError::TooLate);
    w.at(ENDS + 1);
    let end = w.tick();
    let earned = RATE * (ENDS as i128 - 1) / 1000;
    assert_eq!(paid(&end), [(TO, earned), (PAYER, RATE / 1000)]);
    went_home(&end, earned);
}

#[test]
fn only_the_one_who_opened_it_pauses_it() {
    let w = World::new();
    w.at(1000);
    for paused in [true, false] {
        let call = move || streams().pause(ID, paused);
        fails(w.run("anyone", call), StreamError::NotAllowed);
    }
}

#[test]
fn there_is_nothing_to_pause_before_the_first_money() {
    let w = World::new();
    w.receive(ID + 1, HOME, RATE, ENDS).assert_success();
    let pause = |paused| w.run("payer", move || streams().pause(ID + 1, paused));
    w.at(1000);
    fails(pause(true), StreamError::NotAllowed);
    fails(pause(false), StreamError::NotAllowed);
    w.at(21_000);
    w.run("payer", || streams().fund(ID + 1, FUNDS))
        .assert_success();
    w.at(22_000);
    pause(false).assert_success();
    // Only from the first money on, and all of that.
    w.at(25_000);
    let out = w.run("anyone", || streams().collect(ID + 1));
    assert_eq!(paid(&out), [(TO, 4 * RATE)]);
}

/// Counts by the millisecond what the contract works out in one sum.
struct Clock {
    rate: i128,
    funded: i128,
    /// In thousandths of the smallest unit.
    earned: i128,
    ms: u64,
    ends: Option<u64>,
    paused: bool,
}

impl Clock {
    fn go(&mut self, to: u64) {
        while self.ms < to {
            if self.ends.is_some_and(|ends| self.ms < ends) && !self.paused {
                self.earned = (self.earned + self.rate).min(self.funded * 1000);
            }
            self.ms += 1;
        }
    }
}

#[test]
fn in_any_order_of_calls_the_pay_is_the_time_that_ran_at_the_rate() {
    const NEXT: u64 = ID + 1;
    let mut seed = 7u64;
    let mut roll = move |sides: u64| {
        seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
        (seed >> 33) % sides
    };
    for round in 0..40 {
        let w = World::new();
        let rate = [RATE, 99, 1_234_567, 1][round % 4];
        w.receive(NEXT, HOME, rate, ENDS).assert_success();
        w.at(1);
        w.run("operator", || {
            port().credit(NEXT + 1, &XLM, &who("payer"), 1000 * RATE)
        })
        .assert_success();
        w.run("payer", || {
            token().adjust_allowance(&who("streams"), 1000 * RATE)
        })
        .assert_success();
        let mut c = Clock {
            rate,
            funded: 0,
            earned: 0,
            ms: 2,
            ends: None,
            paused: false,
        };
        let read = || {
            w.run("operator", || streams().stream(NEXT))
                .assert_return_as::<Option<Stream>>()
                .unwrap()
        };
        let mut out = 0;
        loop {
            let to = c.ms + 1 + roll(2 * ENDS / 25);
            if c.ends.is_some_and(|ends| to >= ends) {
                break;
            }
            c.go(to);
            w.at(to);
            let what = roll(5);
            let call = match what {
                0 => {
                    // Often less than the time needs, so that it runs dry.
                    let least = if c.ends.is_none() { LEAST } else { 1 };
                    let amount = least + rate * roll(20) as i128;
                    c.funded += amount;
                    c.ends.get_or_insert(to + ENDS);
                    w.run("payer", move || streams().fund(NEXT, amount))
                }
                1 | 2 => {
                    let paused = what == 1;
                    let call = w.run("payer", move || streams().pause(NEXT, paused));
                    if c.ends.is_none() {
                        fails(call, StreamError::NotAllowed);
                        continue;
                    }
                    if c.paused == paused {
                        // It does nothing, and counts nothing on.
                        call.assert_success();
                        continue;
                    }
                    c.paused = paused;
                    call
                }
                3 => {
                    let close = w.run("anyone", || streams().close(NEXT));
                    fails(close, StreamError::NotOver);
                    continue;
                }
                _ => {
                    let call = w.run("anyone", || streams().collect(NEXT));
                    if !call.is_success() {
                        fails(call, StreamError::TooLittle);
                        assert!(c.earned / 1000 - out < LEAST + 1);
                        continue;
                    }
                    out += paid(&call).iter().map(|p| p.1).sum::<i128>();
                    call
                }
            };
            call.assert_success();
            c.go(to + 1);
            w.at(to + 1);
            let now = read();
            assert_eq!((now.paid, now.left + now.owed + out), (out, c.funded));
            // The clock is a millisecond further by now, and a sum is rounded down.
            let ahead = c.earned / 1000 - now.owed - out;
            assert!((0..=rate / 1000 + 1).contains(&ahead), "{ahead} at {rate}");
        }
        let ends = c.ends.unwrap();
        // By its time, or by the payer on Stellar before that.
        let early = round % 3 == 0 && ends > c.ms + 2;
        let at = if early { ends - 1 } else { ends + roll(5000) };
        c.go(at);
        w.at(at);
        let end = if early {
            w.run("operator", || {
                FlybyAppClient::new(&who("streams")).flyby_release(NEXT)
            })
        } else {
            w.run("anyone", || streams().close(NEXT))
        };
        let sums = paid(&end);
        let to = |who: &StellarAddress| -> i128 {
            sums.iter().filter(|p| p.0 == *who).map(|p| p.1).sum()
        };
        let earned = out + to(&TO);
        assert!((0..=1).contains(&(c.earned / 1000 - earned)));
        assert_eq!(earned + to(&PAYER), c.funded);
        went_home(&end, earned);
        w.at(at + 1);
        // Only the other stream's money is left.
        let other = w.stream();
        assert_eq!(w.held(), other.left + other.owed);
        assert_eq!(w.kept(), [other.owed, other.left]);
    }
}

#[test]
fn pausing_often_does_not_eat_a_low_rate() {
    let w = World::new();
    w.receive(ID + 1, HOME, 99, ENDS).assert_success();
    let pause = |paused| {
        w.run("payer", move || streams().pause(ID + 1, paused))
            .assert_success();
    };
    w.at(1);
    w.run("payer", || streams().fund(ID + 1, LEAST))
        .assert_success();
    // It runs for 5 ms in every 10, which is half a second in all.
    for i in 1..=100 {
        w.at(1 + i * 10 - 5);
        pause(true);
        w.at(1 + i * 10);
        pause(false);
    }
    w.at(1002);
    let stream = w
        .run("operator", || streams().stream(ID + 1))
        .assert_return_as::<Option<Stream>>()
        .unwrap();
    assert!((48..=49).contains(&stream.owed), "owed {}", stream.owed);
    assert_eq!(stream.owed + stream.left, LEAST);
}

#[test]
fn two_payouts_in_one_block_do_not_pay_twice() {
    let w = World::new();
    w.at(2000);
    assert_eq!(paid(&w.collect()), [(TO, 2 * RATE)]);
    // The session sends it again in a later block, where nothing is owed.
    assert!(!w.collect().is_success());
    w.at(2001);
    fails(w.collect(), StreamError::TooLittle);
    assert_eq!(w.held(), FUNDS - 2 * RATE);
}

#[test]
fn calls_in_every_block_do_not_eat_a_low_rate() {
    let w = World::new();
    w.receive(ID + 1, HOME, 99, ENDS).assert_success();
    let add = |amount| w.run("payer", move || streams().fund(ID + 1, amount));
    w.at(1);
    add(LEAST).assert_success();
    for i in 1..=100 {
        w.at(1 + i * 10);
        add(1).assert_success();
    }
    w.at(1100);
    let stream = w
        .run("operator", || streams().stream(ID + 1))
        .assert_return_as::<Option<Stream>>()
        .unwrap();
    assert!((98..=99).contains(&stream.owed), "owed {}", stream.owed);
    assert_eq!(stream.owed + stream.left, LEAST + 100);
}

#[test]
fn no_order_of_calls_makes_or_loses_money() {
    let w = World::new();
    let (mut out, mut funded, mut ms) = (0, FUNDS, 0);
    for i in 0..60u64 {
        ms += 1 + i * i * 37 % 1700;
        if ms >= ENDS {
            break;
        }
        w.at(ms);
        if i % 5 == 0 {
            w.pause(i % 10 == 0).assert_success();
            ms += 1;
            w.at(ms);
        }
        let call = if i % 3 == 0 {
            let more = (i as i128 * 777_777) % RATE + 1;
            funded += more;
            w.fund(more)
        } else {
            w.collect()
        };
        if call.is_success() {
            out += paid(&call).iter().map(|p| p.1).sum::<i128>();
        }
        w.at(ms + 1);
        let stream = w.stream();
        assert_eq!(w.held(), stream.left + stream.owed);
        assert_eq!(w.kept(), [stream.owed, stream.left]);
        assert_eq!((stream.paid, w.held() + out), (out, funded));
        assert!(out + stream.owed <= RATE * (ms as i128 + 1) / 1000);
    }
    w.at(ENDS);
    let end = paid(&w.run("anyone", || streams().close(ID)));
    assert_eq!(out + end.iter().map(|p| p.1).sum::<i128>(), funded);
    w.at(ENDS + 1);
    assert_eq!((w.held(), w.kept()), (0, [0; 2]));
}

#[test]
fn all_that_was_promised_is_paid_however_long_the_signing_took() {
    let w = World::new();
    w.receive(ID + 1, HOME, RATE, 40_000).assert_success();
    w.at(15_000);
    let add = |amount| w.run("payer", move || streams().fund(ID + 1, amount));
    add(40 * RATE).assert_success();
    // More money brings no more time, and what cannot be earned in it goes back.
    w.at(20_000);
    add(RATE).assert_success();
    w.at(54_999);
    assert_eq!(home(&w.tick()), 0);
    w.at(55_999);
    assert_eq!(paid(&w.tick()), [(TO, 40 * RATE), (PAYER, RATE)]);
}

#[test]
fn only_the_one_who_opened_it_starts_its_time() {
    let w = World::new();
    w.run("operator", || {
        port().credit(ID + 1, &XLM, &who("anyone"), 2)
    })
    .assert_success();
    w.at(10);
    let next = ID + 2;
    w.receive(next, HOME, RATE, 40_000).assert_success();
    w.at(1000);
    w.run("anyone", || token().adjust_allowance(&who("streams"), 2))
        .assert_success();
    w.at(2000);
    let add = |name, amount| w.run(name, move || streams().fund(next, amount));
    fails(add("anyone", 1), StreamError::NotAllowed);
    w.at(20_000);
    // Less wouldn't be worth the timer's calls.
    fails(add("payer", LEAST - 1), StreamError::BadAmount);
    add("payer", 40 * RATE).assert_success();
    // More brings no more time.
    w.at(21_000);
    add("payer", 1).assert_success();
    let stream = w.run("operator", move || streams().stream(next));
    let stream = stream.assert_return_as::<Option<Stream>>().unwrap();
    assert_eq!(*stream.ends, (w.start + 60_000) * 1_000_000);
}

#[test]
fn nobody_else_holds_up_a_pause_or_its_end() {
    let w = World::new();
    w.run("operator", || {
        port().credit(ID + 1, &XLM, &who("anyone"), 9)
    })
    .assert_success();
    w.at(10);
    w.run("anyone", || token().adjust_allowance(&who("streams"), 9))
        .assert_success();
    // A block has one place for a change of a stream, and theirs would take it.
    let add = || w.run("anyone", || streams().fund(ID, 1));
    w.at(11);
    let added = add();
    w.pause(true).assert_success();
    fails(added, StreamError::NotAllowed);
    w.at(12);
    let added = add();
    w.run("operator", || {
        FlybyAppClient::new(&who("streams")).flyby_release(ID)
    })
    .assert_success();
    fails(added, StreamError::NotAllowed);
}

#[test]
fn one_waits_ten_minutes_for_its_money_and_is_here_for_three_days_at_most() {
    let w = World::new();
    let next = ID + 1;
    // It came half a second before.
    w.receive(next, HOME, RATE, 1000).assert_success();
    w.on_time(TIMER, ENDS);
    assert_eq!(paid(&w.tick()), [(TO, FUNDS)]);
    w.at(WAIT_MS - 1000);
    let add = move || streams().fund(next, RATE);
    w.run("payer", add).assert_success();
    w.on_time(TIMER, WAIT_MS + 1);
    assert_eq!(paid(&w.tick()), [(TO, RATE)]);

    let next = ID + 2;
    let longest = 3 * 86_400_000 - WAIT_MS;
    let longer = w.receive(next, HOME, RATE, longest + 1000);
    fails(longer, StreamError::BadTerms);
    w.at(WAIT_MS + 2);
    w.receive(next, HOME, RATE, longest).assert_success();
    w.on_time(TIMER, 2 * WAIT_MS + 1001);
    let add = move || streams().fund(next, RATE);
    fails(w.run("payer", add), StreamError::TooLate);
    assert_eq!(home(&w.tick()), 1);
}

#[test]
fn nothing_is_added_after_its_time_and_anyone_can_close_it() {
    let w = World::new();
    w.at(ENDS - 1);
    let close = || streams().close(ID);
    fails(w.run("anyone", close), StreamError::NotOver);
    w.at(ENDS);
    fails(w.fund(1), StreamError::TooLate);
    let end = w.run("anyone", close);
    assert_eq!(paid(&end), [(TO, FUNDS)]);
    went_home(&end, FUNDS);
    w.at(ENDS + 1);
    fails(w.run("anyone", close), StreamError::NotHere);
}

#[test]
fn a_stream_holds_no_more_than_the_most_in_all_its_time() {
    let w = World::new();
    w.at(1000);
    // What was earned counts, and what was paid out does too.
    fails(w.fund(MOST - FUNDS + 1), StreamError::BadAmount);
    assert_eq!(paid(&w.collect()), [(TO, RATE)]);
    w.at(1001);
    fails(w.fund(MOST - FUNDS + 1), StreamError::BadAmount);
}

#[test]
fn one_stream_never_pays_for_another() {
    let w = World::new();
    w.receive(ID + 1, HOME, RATE, ENDS).assert_success();
    w.at(5000);
    let other = w.run("anyone", || streams().collect(ID + 1));
    fails(other, StreamError::TooLittle);
}

#[test]
fn records_that_make_no_sense_are_refused() {
    let w = World::new();
    w.at(1);
    let (next, time) = (ID + 1, ENDS);
    let elsewhere = w.receive(next, StellarAddress::Contract([9; 32]), 1, time);
    fails(elsewhere, StreamError::Stranger);
    fails(w.receive(next, HOME, 0, time), StreamError::BadTerms);
    fails(w.receive(next, HOME, MOST + 1, time), StreamError::BadTerms);
    fails(w.receive(next, HOME, 1, u64::MAX), StreamError::BadTerms);
    let mut data = [
        who("payer").as_slice(),
        &RATE.to_be_bytes(),
        &(time / 1000).to_be_bytes(),
    ]
    .concat();
    fails(
        w.receive_raw(next, HOME, data.clone()),
        StreamError::BadTerms,
    );
    // A length that points past the end.
    data.extend([200, 0, 0]);
    fails(w.receive_raw(next, HOME, data), StreamError::BadTerms);
    fails(w.fund(0), StreamError::BadAmount);
    fails(w.fund(-1), StreamError::BadAmount);
    fails(w.fund(MOST), StreamError::BadAmount);
    let tick = || FlybyTickClient::new(&who("streams")).flyby_tick(ID);
    fails(w.run("anyone", tick), StreamError::NotAllowed);
    let forged = move || {
        let key = b"record".as_slice().try_into().unwrap();
        let (state, data) = (
            [].as_slice().try_into().unwrap(),
            [].as_slice().try_into().unwrap(),
        );
        FlybyAppClient::new(&who("streams")).flyby_receive(next, &HOME, key, state, data)
    };
    fails(w.run("anyone", forged), StreamError::NotAllowed);
    // One without any time still ends.
    w.receive(next, HOME, 1, 0).assert_success();
}

/// Those that went home in this call.
fn home(result: &TransactResult) -> usize {
    result.assert_success();
    result.filter_events::<CommitEvent>(&who("port")).len()
}

#[test]
fn any_number_of_them_take_one_timer_and_nobody_waits_long_for_theirs() {
    let w = World::new();
    let task = |tag| {
        let task = move || FlybyTasksClient::new(&who("tasks")).task(&who("streams"), tag);
        w.run("operator", task)
            .assert_return_as::<Option<Task>>()
            .is_some()
    };
    // They never get any money, and all came before the one that does.
    let last = ID + 2 * EACH_TICK as u64 + 1;
    for next in ID + 1..=last {
        w.at(next);
        w.receive(next, HOME, RATE, 1000).assert_success();
        assert!(!task(next));
    }
    assert!(task(TIMER));
    w.on_time(TIMER, ENDS);
    assert_eq!(home(&w.tick()), 1);
    w.at(WAIT_MS - 500);
    w.run("payer", move || streams().fund(last, LEAST))
        .assert_success();
    w.at(WAIT_MS);
    assert_eq!(home(&w.tick()), 0);
    // Then it's their turn, a share in each call.
    let ended = [1001, 2001, 3001, 4001].map(|ms| {
        w.at(WAIT_MS + ms);
        home(&w.tick())
    });
    assert_eq!(ended, [EACH_TICK, EACH_TICK, 1, 0]);
}

#[test]
fn a_timer_that_was_dropped_starts_again_with_the_next_one_and_ends_what_was_missed() {
    let w = World::new();
    w.at(ENDS + 9000);
    w.receive(ID + 1, HOME, RATE, ENDS).assert_success();
    // Only late so far.
    w.at(ENDS + 9001);
    let due = || {
        let task = || FlybyTasksClient::new(&who("tasks")).task(&who("streams"), TIMER);
        let task = w.run("operator", task).assert_return_as::<Option<Task>>();
        *task.unwrap().due / 1_000_000 - w.start
    };
    assert!(due() > ENDS + 9001);
    let was = due();
    w.receive(ID + 2, HOME, RATE, ENDS).assert_success();
    w.at(was + 10_001);
    assert_eq!(due(), was);
    w.receive(ID + 3, HOME, RATE, ENDS).assert_success();
    w.at(was + 10_002);
    assert_eq!(due(), was + 11_001);
    // One that is late may leave some of them for the next second.
    let ended = [11_001, 12_001].map(|ms| {
        w.at(was + ms);
        home(&w.tick())
    });
    assert_eq!(ended.iter().sum::<usize>(), 1);
}

#[test]
fn after_a_day_without_calls_the_timer_catches_up() {
    let w = World::new();
    w.at(86_400_000);
    let ended: usize = (0..90)
        .map(|i| {
            w.at(86_400_000 + i * 1000);
            home(&w.tick())
        })
        .sum();
    assert_eq!(ended, 1);
}

#[test]
fn a_payer_who_calls_in_every_block_holds_up_nobody_elses_end() {
    let w = World::new();
    w.receive(ID + 1, HOME, RATE, 2 * ENDS).assert_success();
    w.at(1);
    let fund = |amount| w.run("payer", move || streams().fund(ID + 1, amount));
    fund(FUNDS).assert_success();
    w.at(ENDS - 400);
    for tag in [TIMER, COUNTER] {
        w.tick_of(tag).assert_success();
    }
    w.at(ENDS + 1000);
    // In the same block, and before the timers.
    fund(1).assert_success();
    assert_eq!(home(&w.tick()), 1);
    let count = w.tick_of(COUNTER);
    assert!(!count.is_success());
    // It has its turn in the next one.
    w.at(ENDS + 1001);
    assert_eq!(home(&w.tick_of(COUNTER)), 0);
}

/// The most that a call of a timer may take here. The gateway gives it 25 million, `CALL_GAS` in `sdk/src/engine.ts`.
const MOST_GAS: u64 = 15_000_000;

fn gas_for(call: impl FnOnce()) -> u64 {
    let before = gas_remaining();
    call();
    before - gas_remaining()
}

#[test]
fn whoever_pays_a_receiver_in_every_block_holds_up_nobody_elses_end() {
    let w = World::new();
    let other = StellarAddress::Account([4; 32]);
    w.receive_of(PAYER, other, ID + 1, HOME, RATE, ENDS)
        .assert_success();
    w.at(1);
    w.run("payer", || streams().fund(ID + 1, FUNDS))
        .assert_success();
    let over = |id| {
        w.run("operator", move || streams().stream(id))
            .assert_return_as::<Option<Stream>>()
            .is_some_and(|stream| stream.over)
    };
    w.at(ENDS - 1000);
    w.tick().assert_success();
    // Theirs is always first in the block, for as long as it takes, up to 15 seconds.
    let mut took = None;
    for i in 0..1500 {
        w.at(ENDS + 10 * i);
        if took.is_none() && over(ID + 1) {
            took = Some(10 * i);
            break;
        }
        w.run("payer", || {
            FlybyTokenClient::new(&who("token")).pay_out(&TO, 1)
        })
        .assert_success();
        w.tick();
    }
    println!("ended after {took:?} ms");
    assert!(took.is_some());
    assert!(!over(ID));
    for i in 0..3 {
        w.at(ENDS + 16_000 + 1000 * i);
        w.tick();
    }
    w.at(ENDS + 19_000);
    assert!(over(ID));
}

/// Each with other people, and money for both.
fn many() -> World {
    let w = World::new();
    w.at(1);
    for i in 0..EACH_TICK as u64 {
        let [payer, to] = [100, 200].map(|n| StellarAddress::Account([n + i as u8; 32]));
        let id = ID + 1 + i;
        w.receive_of(payer, to, id, HOME, 1000, 2 * ENDS)
            .assert_success();
        w.at(2 + i);
        w.run("payer", move || streams().fund(id, LEAST))
            .assert_success();
    }
    w
}

/// `BUILT=1 cargo test -p stream a_full_call -- --nocapture` measures what was built last.
#[test]
fn a_full_call_of_a_timer_fits_into_the_gas_that_it_gets() {
    let gas = |tag, before: &[u64], ms| {
        let w = many();
        for ms in before {
            w.at(*ms);
            w.tick_of(tag).assert_success();
        }
        w.at(ms);
        let ran = w.run("operator", move || {
            gas_for(|| FlybyTasksClient::new(&who("tasks")).run(&who("streams"), tag))
        });
        (ran.assert_return_as::<u64>(), paid(&ran).len())
    };
    let (ends, payouts) = gas(TIMER, &[ENDS, 2 * ENDS], 2 * ENDS + 1000);
    assert_eq!(payouts, 2 * EACH_TICK);
    let (counts, _) = gas(COUNTER, &[ENDS], ENDS + 1000);
    println!("gas for {EACH_TICK}: {ends} to end them, {counts} to count");
    assert!(ends < MOST_GAS && counts < MOST_GAS, "{ends} {counts}");
}

#[test]
fn however_many_are_held_up_in_every_block_the_others_end() {
    let w = World::new();
    let to = |i: u64| StellarAddress::Account([100 + i as u8; 32]);
    let ids = 0..EACH_TICK as u64;
    let is_held = |i: &u64| i % 8 < 5;
    for i in ids.clone() {
        let id = ID + 1 + i;
        w.receive_of(PAYER, to(i), id, HOME, RATE, ENDS)
            .assert_success();
        w.at(1 + i);
        w.run("payer", move || streams().fund(id, LEAST))
            .assert_success();
    }
    let over = |i: &u64| {
        let id = ID + 1 + i;
        w.run("operator", move || streams().stream(id))
            .assert_return_as::<Option<Stream>>()
            .is_some_and(|stream| stream.over)
    };
    w.at(ENDS);
    w.tick().assert_success();
    let mut took = vec![None; EACH_TICK];
    for ms in (ENDS + 1000..ENDS + 61_000).step_by(50) {
        w.at(ms);
        for i in ids.clone().filter(|_| ms % 250 == 0) {
            if took[i as usize].is_none() && over(&i) {
                took[i as usize] = Some(ms - ENDS - 1000);
            }
        }
        for to in ids.clone().filter(is_held).map(to) {
            w.run("payer", move || {
                FlybyTokenClient::new(&who("token")).pay_out(&to, 1)
            })
            .assert_success();
        }
        w.tick();
        if ids
            .clone()
            .all(|i| is_held(&i) || took[i as usize].is_some())
        {
            break;
        }
    }
    let (held, others): (Vec<_>, Vec<_>) = ids.clone().partition(is_held);
    let last = others.iter().map(|i| took[*i as usize]).max().unwrap();
    println!(
        "{} held up, the last of {} others after {last:?} ms",
        held.len(),
        others.len()
    );
    assert!(
        others.iter().all(|i| took[*i as usize].is_some()),
        "{took:?}"
    );
    assert!(held.iter().all(|i| took[*i as usize].is_none()), "{took:?}");
    // And they go too, once they are let.
    let now = ENDS + 63_000;
    for i in 0..4 {
        w.at(now + 1000 * i);
        w.tick();
    }
    w.at(now + 4000);
    assert!(held.iter().all(over));
}
