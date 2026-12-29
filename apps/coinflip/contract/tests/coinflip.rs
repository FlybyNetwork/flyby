use coinflip::*;
use flyby_engine::*;
use flyby_random::prover::{key, prove};
use flyby_random::seal;
use flyby_token::ERC20Client;
use std::cell::{Cell, RefCell};
use std::collections::BTreeMap;
use thruput_sdk::crypto::sha256;
use thruput_sdk::stats::gas_remaining;
use thruput_sdk::*;

#[path = "../../../../engine/testapp/holds.rs"]
mod holds;
use holds::Holds;

const HOME: StellarAddress = StellarAddress::Contract([7; 32]);
const XLM: StellarAddress = StellarAddress::Contract([8; 32]);
const ONE: i128 = 10_000_000;
const BANK: i128 = 1_000;
const PURSE: i128 = 10_000;
const PLAYERS: [&str; 4] = ["alice", "bob", "carol", "bank"];
/// Deliveries number everything that arrives, so the coin is the fifth.
const ID: u64 = 5;
const SECRET: u64 = 7;

fn who(name: &str) -> ContractAddress {
    ContractAddress::named(name)
}

fn port() -> FlybyPortClient {
    FlybyPortClient::new(&who("port"))
}

fn token() -> ERC20Client {
    ERC20Client::new(&who("token"))
}

fn game() -> CoinflipClient {
    CoinflipClient::new(&who("coinflip"))
}

fn tasks() -> FlybyTasksClient {
    FlybyTasksClient::new(&who("tasks"))
}

fn random() -> FlybyRandomClient {
    FlybyRandomClient::new(&who("random"))
}

/// No ledger has a part in a coin.
fn nobody() -> Validators {
    Validators {
        network: [0; 32],
        keys: vec![],
    }
}

struct World {
    env: TestEnvironmentHandle,
    start: u64,
    now: Cell<u64>,
    /// When each player's last coin was tossed, and how many they tossed.
    tossed: RefCell<BTreeMap<&'static str, (TimePoint, u64)>>,
    said: Holds,
}

impl World {
    /// The coin is here, the bank has 1,000 XLM, and alice, bob and carol have 10,000 each.
    fn new() -> Self {
        let env = TestEnvironment::no_cost();
        flyby_port::register_mock_contract(&env).deploy_contract_to(&who("port"));
        flyby_token::register_mock_contract(&env).deploy_contract_to(&who("token"));
        flyby_random::register_mock_contract(&env).deploy_contract_to(&who("random"));
        flyby_tasks::register_mock_contract(&env).deploy_contract_to(&who("tasks"));
        if std::env::var("BUILT").is_ok() {
            // What is shipped, for `costs`.
            let built = concat!(
                env!("CARGO_MANIFEST_DIR"),
                "/../../../contracts/engine/coinflip.rv32a"
            );
            let contract = load_rv32_contract(built);
            env.setup_create_contract(&contract);
            env.setup_create_deployment(&who("coinflip"), &contract);
        } else {
            coinflip::register_mock_contract(&env).deploy_contract_to(&who("coinflip"));
        }
        let mut w = World {
            env,
            start: 0,
            now: Cell::new(0),
            tossed: RefCell::default(),
            said: Holds::default(),
        };
        w.run("operator", || {
            port().initialize(&who("operator"));
            token().initialize(&who("port"));
            FlybyRandomClient::new(&who("random")).initialize(key(SECRET), &nobody());
            game().initialize(&Config {
                port: Address::new(who("port")),
                home: HOME,
                tasks: Address::new(who("tasks")),
                random: Address::new(who("random")),
                token: Address::new(who("token")),
            });
        })
        .assert_success();
        w.env.advance_block();
        w.run("operator", || port().add_token(&XLM, &who("token")))
            .assert_success();
        w.env.advance_block();
        for (n, name) in PLAYERS.into_iter().enumerate() {
            let purse = if name == "bank" { BANK } else { PURSE };
            w.run("operator", move || {
                port().credit(n as u64 + 1, &XLM, &who(name), purse * ONE)
            })
            .assert_success();
            w.env.advance_block();
            w.run(name, move || {
                token().adjust_allowance(&who("coinflip"), 1000 * PURSE * ONE)
            })
            .assert_success();
        }
        let now = w
            .run("operator", get_block_timepoint)
            .assert_return_as::<TimePoint>();
        w.start = *now + 1_000_000_000;
        w.wait(0);
        w.receive(ID, HOME, vec![]).assert_success();
        w.wait(1);
        w.run("bank", || game().fund(BANK * ONE)).assert_success();
        w.wait(1);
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

    /// Goes on by this long, to a new block.
    fn wait(&self, ms: u64) {
        self.now.set(self.now.get() + ms);
        self.env
            .advance_block_at(TimePoint::new(self.start + self.now.get() * 1_000_000));
    }

    fn receive(&self, arrival: u64, app: StellarAddress, state: Vec<u8>) -> TransactResult {
        self.run("operator", move || {
            let key = b"coin".as_slice().try_into().unwrap();
            let state = state.as_slice().try_into().unwrap();
            let data = [].as_slice().try_into().unwrap();
            port().receive(arrival, &who("coinflip"), &app, key, state, data)
        })
    }

    /// In whole XLM.
    fn balance(&self, name: &'static str) -> i128 {
        let held: i128 = self
            .run("operator", move || token().get_balance_of(&who(name)))
            .assert_return_as();
        assert_eq!(held % ONE, 0);
        held / ONE
    }

    /// What the coin says it has for each, in whole XLM.
    fn kept(&self) -> [i128; 3] {
        ["alice", "bob", "carol"]
            .map(|name| self.said.of(who("token"), who("coinflip"), who(name)) / ONE)
    }

    fn balances(&self) -> [i128; 3] {
        ["alice", "bob", "carol"].map(|name| self.balance(name))
    }

    fn bank(&self) -> i128 {
        let bank: i128 = self.run("operator", || game().bank()).assert_return_as();
        bank / ONE
    }

    fn count(&self) -> Count {
        self.run("operator", || game().count())
            .assert_return_as::<Option<Count>>()
            .unwrap()
    }

    fn look(&self, name: &'static str) -> Look {
        self.run("operator", move || {
            game().look(&who(name), vec![5 * ONE, 10 * ONE])
        })
        .assert_return_as()
    }

    fn flip(&self, name: &'static str, heads: bool, stake: i128, waits: bool) -> TransactResult {
        let result = self.run(name, move || {
            game().flip(heads, stake * ONE, hash(name), waits)
        });
        self.wait(1);
        self.count_toss(name);
        result
    }

    /// The coin that this player tossed, if it is in the air.
    fn coin(&self, name: &'static str) -> Option<Flip> {
        let flip = self.look(name).flip;
        flip.filter(|flip| flip.player.address == who(name))
    }

    fn count_toss(&self, name: &'static str) {
        let Some(flip) = self.coin(name) else { return };
        let mut tossed = self.tossed.borrow_mut();
        let last = tossed.entry(name).or_insert((TimePoint::new(0), 0));
        if last.0 != flip.at {
            *last = (flip.at, last.1 + 1);
        }
    }

    fn leave(&self, name: &'static str, heads: bool, stake: i128) -> TransactResult {
        let result = self.run(name, move || game().leave(heads, stake * ONE));
        self.wait(1);
        result
    }

    /// Two flips in one block, neither of which sees the other.
    fn both_wait(&self, stake: i128) {
        for (name, heads) in [("alice", true), ("bob", false)] {
            let wait = move || game().flip(heads, stake * ONE, hash(name), true);
            self.run(name, wait).assert_success();
        }
        self.wait(1);
    }

    fn meet(&self, stake: i128) -> TransactResult {
        let result = self.run("carol", move || game().meet(stake * ONE));
        self.wait(1);
        for name in ["alice", "bob"] {
            self.count_toss(name);
        }
        result
    }

    fn give_back(&self, name: &'static str) -> TransactResult {
        let result = self.run("carol", move || game().give_back(&who(name)));
        self.wait(1);
        result
    }

    /// Runs this player's timer if it is due, as the operator does.
    fn tick(&self, name: &'static str) -> Option<TransactResult> {
        let ran = self.run("operator", move || {
            tasks().run(&who("coinflip"), tag(&who(name)))
        });
        ran.is_success().then_some(ran)
    }

    /// Goes on by this long with the session there all the time, while `wait` skips it as if it were away.
    fn stay(&self, ms: u64) {
        let end = self.now.get() + ms;
        while self.now.get() < end {
            self.wait((end - self.now.get()).min(BEAT_MS as u64));
            for name in ["alice", "bob", "carol"] {
                self.tick(name);
            }
        }
        self.wait(1);
    }

    /// What the operator can answer for the coin that this player tossed.
    fn part(&self, name: &'static str) -> Proof {
        let flip = self.coin(name).unwrap();
        let count = self.tossed.borrow()[name].1;
        self.run("operator", move || proof(&flip, count))
            .assert_return_as()
    }

    fn fulfil(&self, name: &'static str, proof: Proof) -> TransactResult {
        let answered = self.run("operator", move || {
            random().fulfil(&who("coinflip"), tag(&who(name)), &proof)
        });
        self.wait(1);
        answered
    }

    fn answer(&self, name: &'static str) {
        self.fulfil(name, self.part(name)).assert_success();
    }

    /// Opens this one's secret for the coin that `name` tossed.
    fn open(&self, name: &'static str, whose: &'static str) -> TransactResult {
        let place = u32::from(name != whose);
        let opened = self.run(whose, move || {
            random().open(&who("coinflip"), tag(&who(name)), place, secret(whose))
        });
        self.wait(1);
        opened
    }

    /// The operator answers and everybody opens. Returns the last step, and whether the coin shows heads.
    fn finish(&self, name: &'static str, rival: Option<&'static str>) -> (TransactResult, bool) {
        self.answer(name);
        if let Some(rival) = rival {
            self.open(name, rival).assert_success();
        }
        let landed = self.open(name, name);
        let heads = shown(&landed).unwrap();
        (landed, heads)
    }

    fn link(&self, before: [u8; 32], flip: Flip, value: [u8; 32]) -> [u8; 32] {
        self.run("operator", move || link(&before, &flip, &value))
            .assert_return_as()
    }

    fn land(&self, name: &'static str) -> bool {
        self.finish(name, None).1
    }
}

fn secret(name: &str) -> [u8; 32] {
    [name.as_bytes()[0]; 32]
}

/// Inside a transaction.
fn hash(name: &str) -> [u8; 32] {
    *sha256(&secret(name))
}

/// Which side a coin landed on in this call.
fn shown(landed: &TransactResult) -> Option<bool> {
    let landed = landed.filter_events::<LandEvent>(&who("coinflip"));
    landed.first()?.payload().heads
}

/// What the operator with this key answers, inside a transaction.
fn proof(flip: &Flip, count: u64) -> Proof {
    let mut hashes = vec![flip.player.hash];
    hashes.extend(flip.rival.map(|rival| rival.hash));
    let seed = seal(&terms(flip), &hashes);
    prove(SECRET, &who("coinflip"), flip.tag, count, &seed)
}

fn fails(result: TransactResult, with: CoinflipError) {
    assert_eq!(result.assert_abort_as::<CoinflipError>(), with);
}

#[test]
fn the_bank_takes_the_other_side_at_once() {
    let w = World::new();
    w.flip("alice", true, 10, false).assert_success();
    assert_eq!((w.balance("alice"), w.bank()), (PURSE - 10, BANK - 10));
    assert_eq!(w.balance("coinflip"), BANK + 10);
    let flip = w.look("alice").flip.unwrap();
    assert_eq!((flip.stake, flip.heads, flip.rival), (10 * ONE, true, None));
    let won = if w.land("alice") { 10 } else { -10 };
    assert_eq!((w.balance("alice"), w.bank()), (PURSE + won, BANK - won));
    assert_eq!(w.look("alice").flip, None);
    let count = w.count();
    assert_eq!((count.flips, count.staked), (1, 20 * ONE));
}

#[test]
fn either_side_wins_about_as_often() {
    let w = World::new();
    let (mut heads, mut won) = (0, 0);
    for n in 0..60 {
        w.flip("alice", n % 3 == 0, 1, false).assert_success();
        let is_heads = w.land("alice");
        heads += u64::from(is_heads);
        won += if is_heads == (n % 3 == 0) { 1 } else { -1 };
        assert_eq!((w.balance("alice"), w.bank()), (PURSE + won, BANK - won));
    }
    assert!((20..=40).contains(&heads), "{heads}");
    assert_eq!((w.count().flips, w.count().heads), (60, heads));
}

#[test]
fn half_of_all_values_are_heads() {
    let heads = (0..=255).filter(|first| is_heads(&[*first; 32])).count();
    assert_eq!(heads, 128);
    assert!(is_heads(&[0; 32]) && !is_heads(&[255; 32]));
}

#[test]
fn somebody_who_waits_comes_before_the_bank() {
    let w = World::new();
    w.flip("bob", false, 10, true).assert_success();
    assert_eq!((w.balance("bob"), w.bank()), (PURSE - 10, BANK));
    let seat = w.look("alice").seats[0];
    assert_eq!((seat.player, seat.heads), (who("bob"), false));
    // Another stake, and the same side, are no match.
    w.flip("carol", true, 5, false).assert_success();
    w.land("carol");
    w.flip("carol", false, 10, false).assert_success();
    w.land("carol");
    let bank = w.bank();
    w.flip("alice", true, 10, false).assert_success();
    assert!(w.look("alice").seats.is_empty());
    let flip = w.look("alice").flip.unwrap();
    assert_eq!(flip.rival.unwrap().address, who("bob"));
    let (landed, heads) = w.finish("alice", Some("bob"));
    landed.assert_success();
    let won = if heads { 10 } else { -10 };
    assert_eq!(w.balance("alice"), PURSE + won);
    assert_eq!(w.balance("bob"), PURSE - won);
    assert_eq!(w.bank(), bank);
}

#[test]
fn whoever_waits_can_leave_and_nobody_can_for_them() {
    let w = World::new();
    w.flip("bob", false, 10, true).assert_success();
    fails(w.leave("alice", false, 10), CoinflipError::NobodyWaits);
    fails(w.leave("bob", true, 10), CoinflipError::NobodyWaits);
    fails(w.leave("bob", false, 5), CoinflipError::NobodyWaits);
    fails(w.flip("alice", false, 10, true), CoinflipError::SeatTaken);
    w.leave("bob", false, 10).assert_success();
    fails(w.leave("bob", false, 10), CoinflipError::NobodyWaits);
    assert_eq!(w.balances(), [PURSE; 3]);
    assert_eq!(w.balance("coinflip"), BANK);
}

#[test]
fn once_the_coin_has_gone_home_anyone_can_give_a_stake_that_waits_back_to_its_owner() {
    let w = World::new();
    w.flip("bob", false, 10, true).assert_success();
    // Also one that no page offers.
    w.flip("alice", true, 7, true).assert_success();
    let waiting = [PURSE - 7, PURSE - 10, PURSE];
    for name in ["alice", "carol", "bank", "operator"] {
        fails(w.leave(name, false, 10), CoinflipError::NobodyWaits);
    }
    assert_eq!((w.balances(), w.kept()), (waiting, [7, 10, 0]));
    let release = || FlybyAppClient::new(&who("coinflip")).flyby_release(ID);
    w.run("operator", release).assert_success();
    w.wait(1);
    fails(w.leave("carol", true, 10), CoinflipError::NobodyWaits);
    w.leave("carol", false, 10).assert_success();
    assert_eq!(
        (w.balances(), w.kept()),
        ([PURSE - 7, PURSE, PURSE], [7, 0, 0])
    );
    fails(w.leave("carol", false, 10), CoinflipError::NobodyWaits);
    w.leave("carol", true, 7).assert_success();
    assert_eq!((w.balances(), w.kept()), ([PURSE; 3], [0; 3]));
    assert_eq!((w.bank(), w.balance("coinflip")), (BANK, BANK));
}

#[test]
fn nobody_flips_against_themselves() {
    let w = World::new();
    w.flip("bob", false, 10, true).assert_success();
    w.flip("bob", true, 10, false).assert_success();
    assert_eq!(w.look("bob").flip.unwrap().rival, None);
    assert_eq!(w.look("bob").seats.len(), 1);
}

#[test]
fn a_player_has_one_coin_in_the_air() {
    let w = World::new();
    w.flip("alice", true, 10, false).assert_success();
    fails(w.flip("alice", true, 10, false), CoinflipError::InTheAir);
    assert_eq!(w.balance("alice"), PURSE - 10);
    w.land("alice");
    w.flip("alice", true, 10, false).assert_success();
}

#[test]
fn a_stake_is_one_xlm_at_least_and_a_tenth_of_the_bank_at_most() {
    let w = World::new();
    for stake in [0, 1, LEAST - 1, -LEAST, i128::MIN, i128::MAX] {
        for waits in [true, false] {
            let flip = move || game().flip(true, stake, [0; 32], waits);
            assert!(!w.run("alice", flip).is_success());
        }
    }
    assert_eq!(w.look("alice").most, BANK / 10 * ONE);
    fails(
        w.flip("alice", true, BANK / 10 + 1, false),
        CoinflipError::BankTooSmall,
    );
    w.flip("alice", true, BANK / 10, false).assert_success();
    // Somebody may still wait for a person with more.
    w.flip("bob", true, BANK, true).assert_success();
    // Nobody stakes what they do not have.
    assert!(!w.flip("carol", true, PURSE + 1, true).is_success());
}

#[test]
fn a_coin_without_an_answer_gives_everything_back() {
    let w = World::new();
    w.flip("bob", false, 10, true).assert_success();
    w.flip("alice", true, 10, false).assert_success();
    let late = w.part("alice");
    // A block has gone by since then.
    w.wait(LOST_MS - 2);
    fails(w.give_back("alice"), CoinflipError::NotLost);
    w.give_back("alice").assert_success();
    fails(w.give_back("alice"), CoinflipError::NotLost);
    assert_eq!((w.balances(), w.bank()), ([PURSE; 3], BANK));
    // The answer comes too late for that coin, and for the next.
    assert!(!w.fulfil("alice", late).is_success());
    w.flip("alice", true, 10, false).assert_success();
    assert!(!w.fulfil("alice", late).is_success());
    let won = if w.land("alice") { 10 } else { -10 };
    assert_eq!(w.balance("alice"), PURSE + won);
    assert_eq!(w.count().flips, 1);
}

#[test]
fn an_answer_comes_before_the_secrets_and_leaves_the_stakes_where_they_are() {
    let w = World::new();
    w.flip("alice", true, 10, false).assert_success();
    assert!(!w.open("alice", "alice").is_success());
    w.answer("alice");
    assert!(w.look("alice").flip.is_some());
    // Late answers count as long as nobody took the stakes back. From then on the player has time to open.
    w.wait(2 * LOST_MS);
    w.give_back("alice").assert_success();
    assert_eq!((w.balance("alice"), w.bank()), (PURSE - 10, BANK - 10));
    w.open("alice", "alice").assert_success();
    assert_eq!(w.look("alice").flip, None);
}

#[test]
fn whoever_does_not_open_loses_after_an_hour() {
    let beat = BEAT_MS as u64;
    let w = World::new();
    w.flip("alice", true, 10, false).assert_success();
    w.answer("alice");
    w.give_back("alice").assert_success();
    fails(w.give_back("alice"), CoinflipError::NotLost);
    w.stay(OPEN_MS - beat);
    fails(w.give_back("alice"), CoinflipError::NotLost);
    assert!(w.coin("alice").is_some());
    w.stay(2 * beat);
    assert!(w.coin("alice").is_none());
    assert_eq!((w.balance("alice"), w.bank()), (PURSE - 10, BANK + 10));

    // Of two, the one who opened gets it all, whichever that is.
    for opens in ["alice", "bob"] {
        let before = w.balance(opens);
        w.flip("bob", false, 10, true).assert_success();
        w.flip("alice", true, 10, false).assert_success();
        w.answer("alice");
        w.open("alice", opens).assert_success();
        w.give_back("alice").assert_success();
        w.stay(OPEN_MS + beat);
        assert_eq!(w.balance(opens), before + 10);
    }
    // And if neither did, each has their own.
    let before = w.balances();
    w.flip("bob", false, 10, true).assert_success();
    w.flip("alice", true, 10, false).assert_success();
    w.answer("alice");
    w.give_back("alice").assert_success();
    w.stay(OPEN_MS + beat);
    assert_eq!(w.balances(), before);
    assert_eq!(w.balance("coinflip"), w.bank());
    assert_eq!(w.count().flips, 0);
}

/// Or an operator could answer, go away for an hour and have its bank win.
#[test]
fn the_hour_begins_again_after_the_session_was_away() {
    let beat = BEAT_MS as u64;
    // How long the session is there after somebody asked for the end, and then away.
    for (there, away) in [
        (0, 2 * OPEN_MS),
        (5_000, OPEN_MS),
        (OPEN_MS / 2, OPEN_MS),
        (OPEN_MS - beat, 2 * beat + AWAY_MS),
    ] {
        // Whoever comes first when it is back: the timer, or somebody who asks again.
        for by_hand in [false, true] {
            let w = World::new();
            w.flip("alice", true, 10, false).assert_success();
            w.answer("alice");
            // Nobody asked yet, so nothing runs out.
            w.wait(3 * OPEN_MS);
            w.give_back("alice").assert_success();
            w.stay(there);
            w.wait(away);
            if by_hand {
                w.give_back("alice").assert_success();
            }
            w.stay(OPEN_MS - beat);
            assert!(w.coin("alice").is_some(), "{there} {away} {by_hand}");
            assert_eq!(w.balance("alice"), PURSE - 10);
            assert!(shown(&w.open("alice", "alice")).is_some());
        }
    }
    // As often as it goes away. And then it runs out all the same.
    let w = World::new();
    w.flip("alice", true, 10, false).assert_success();
    w.answer("alice");
    w.give_back("alice").assert_success();
    for _ in 0..5 {
        w.stay(OPEN_MS - beat);
        w.wait(AWAY_MS + beat);
    }
    assert!(w.coin("alice").is_some());
    w.stay(OPEN_MS + 2 * beat);
    assert!(w.coin("alice").is_none());
    assert_eq!(w.bank(), BANK + 10);
}

#[test]
fn a_look_that_is_a_little_late_changes_nothing() {
    let w = World::new();
    w.flip("alice", true, 10, false).assert_success();
    w.answer("alice");
    w.give_back("alice").assert_success();
    let ends = || {
        let ends = w.run("operator", || game().ends(&who("alice")));
        ends.assert_return_as::<Option<TimePoint>>()
    };
    let first = ends();
    assert!(first.is_some());
    w.wait(AWAY_MS - 1);
    w.tick("alice").unwrap();
    w.wait(1);
    assert_eq!(ends(), first);
    w.wait(AWAY_MS);
    assert_eq!(ends(), None);
    w.tick("alice").unwrap();
    w.wait(1);
    assert!(ends() > first);
}

#[test]
fn the_time_of_one_coin_does_not_end_the_next() {
    let w = World::new();
    w.flip("alice", true, 10, false).assert_success();
    w.answer("alice");
    w.give_back("alice").assert_success();
    w.stay(OPEN_MS - 15_000);
    w.open("alice", "alice").assert_success();
    w.flip("alice", true, 10, false).assert_success();
    w.answer("alice");
    w.stay(60_000);
    assert!(w.coin("alice").is_some());
    // Its own hour is a full one.
    w.give_back("alice").assert_success();
    w.stay(OPEN_MS - 15_000);
    assert!(w.coin("alice").is_some());
    w.open("alice", "alice").assert_success();
    assert_eq!(w.balance("coinflip"), w.bank());
    // The timer stops with it.
    w.stay(30_000);
    let task = w.run("operator", || {
        tasks().task(&who("coinflip"), tag(&who("alice")))
    });
    assert_eq!(task.assert_return_as::<Option<Task>>(), None);
}

#[test]
fn only_the_timer_ends_the_time() {
    let w = World::new();
    w.flip("alice", true, 10, false).assert_success();
    w.answer("alice");
    w.give_back("alice").assert_success();
    let tick = || FlybyTickClient::new(&who("coinflip")).flyby_tick(tag(&who("alice")));
    fails(w.run("operator", tick), CoinflipError::NotAllowed);
}

#[test]
fn a_secret_that_was_only_put_down_lands_the_coin_all_the_same() {
    let w = World::new();
    let put = |name: &'static str| {
        let place = u32::from(name != "alice");
        w.run("operator", move || {
            random().put(&who("coinflip"), tag(&who("alice")), place, secret(name))
        })
        .assert_success();
        w.wait(1);
    };
    let has_won = |landed: &TransactResult| {
        let landed = landed.filter_events::<LandEvent>(&who("coinflip"));
        landed[0].payload().won.unwrap()
    };
    // The operator puts a winner's secret down and doesn't let the coin land. Then anybody can.
    let mut seen = [false; 2];
    while seen != [true; 2] {
        let before = (w.balance("alice"), w.bank());
        w.flip("alice", true, 10, false).assert_success();
        w.answer("alice");
        put("alice");
        let landed = w.give_back("alice");
        let won = has_won(&landed);
        assert_eq!(shown(&landed), Some(won));
        let share = if won { 10 } else { -10 };
        assert_eq!(
            (w.balance("alice"), w.bank()),
            (before.0 + share, before.1 - share)
        );
        seen[usize::from(won)] = true;
    }
    let flips = w.count().flips;
    // Of two, one is open and the other put down. Anybody with either of them lands it at once.
    let before = [w.balance("alice"), w.balance("bob")];
    w.flip("bob", false, 10, true).assert_success();
    w.flip("alice", true, 10, false).assert_success();
    w.answer("alice");
    w.open("alice", "alice").assert_success();
    put("bob");
    let share = if has_won(&w.open("alice", "alice")) {
        10
    } else {
        -10
    };
    assert_eq!(
        [w.balance("alice"), w.balance("bob")],
        [before[0] + share, before[1] - share]
    );
    assert_eq!(w.count().flips, flips + 1);
    assert_eq!(w.balance("coinflip"), w.bank());
}

#[test]
fn a_coin_ends_once() {
    let w = World::new();
    let ends: [fn(&World); 3] = [
        |w| {
            w.finish("alice", Some("bob"));
        },
        |w| {
            w.wait(LOST_MS);
            w.give_back("alice").assert_success();
        },
        |w| {
            w.answer("alice");
            w.open("alice", "bob").assert_success();
            w.give_back("alice").assert_success();
            w.stay(OPEN_MS + BEAT_MS as u64);
        },
    ];
    for end in ends {
        w.flip("bob", false, 10, true).assert_success();
        w.flip("alice", true, 10, false).assert_success();
        let part = w.part("alice");
        end(&w);
        let after = w.balances();
        w.wait(LOST_MS + OPEN_MS);
        fails(w.give_back("alice"), CoinflipError::NotLost);
        assert!(!w.fulfil("alice", part).is_success());
        for name in ["alice", "bob"] {
            assert!(!w.open("alice", name).is_success());
        }
        assert_eq!(w.balances(), after);
        assert_eq!(w.balance("coinflip"), w.bank());
    }
}

#[test]
fn who_waited_sees_their_coin_until_it_is_over() {
    let w = World::new();
    w.flip("bob", false, 10, true).assert_success();
    assert_eq!(w.look("bob").flip, None);
    w.flip("alice", true, 10, false).assert_success();
    let flip = w.look("alice").flip;
    assert!(flip.is_some());
    assert_eq!((w.look("bob").flip, w.look("carol").flip), (flip, None));
    // Of two, the later one. That the earlier one lands does not hide it.
    w.flip("bob", false, 5, true).assert_success();
    w.flip("carol", true, 5, false).assert_success();
    w.finish("alice", Some("bob"));
    assert_eq!(w.look("bob").flip, w.look("carol").flip);
    assert!(w.look("bob").flip.is_some());
    w.finish("carol", Some("bob"));
    assert_eq!(w.look("bob").flip, None);
}

#[test]
fn two_who_came_in_one_block_are_matched_by_anyone() {
    let w = World::new();
    fails(w.meet(10), CoinflipError::NobodyWaits);
    w.both_wait(10);
    assert_eq!(w.look("carol").seats.len(), 2);
    w.meet(10).assert_success();
    assert!(w.look("carol").seats.is_empty());
    let flip = w.look("alice").flip.unwrap();
    assert_eq!((w.look("bob").flip, flip.heads), (Some(flip), true));
    assert_eq!(w.kept(), [10, 10, 0]);
    fails(w.meet(10), CoinflipError::NobodyWaits);
    let (landed, heads) = w.finish("alice", Some("bob"));
    landed.assert_success();
    let won = if heads { 10 } else { -10 };
    assert_eq!(w.balances(), [PURSE + won, PURSE - won, PURSE]);
    assert_eq!((w.balance("coinflip"), w.kept()), (BANK, [0; 3]));
}

#[test]
fn whoever_has_a_coin_in_the_air_does_not_toss_another() {
    let w = World::new();
    w.both_wait(10);
    w.flip("alice", true, 5, false).assert_success();
    w.meet(10).assert_success();
    let flip = w.look("bob").flip.unwrap();
    assert_eq!((flip.player.address, flip.heads), (who("bob"), false));
    let (landed, heads) = w.finish("bob", Some("alice"));
    landed.assert_success();
    let won = if heads { 10 } else { -10 };
    assert_eq!(w.balance("bob"), PURSE - won);
    w.land("alice");
    w.both_wait(10);
    for name in ["alice", "bob"] {
        w.flip(name, true, 5, false).assert_success();
    }
    fails(w.meet(10), CoinflipError::InTheAir);
    // On both sides at once it is one person.
    w.flip("carol", true, 1, true).assert_success();
    w.flip("carol", false, 1, true).assert_success();
    fails(w.meet(1), CoinflipError::NobodyWaits);
}

#[test]
fn a_save_that_has_nothing_to_send_holds_up_no_coin() {
    let w = World::new();
    for _ in 0..2 {
        w.flip("alice", true, 1, false).assert_success();
        w.land("alice");
    }
    w.flip("alice", true, 1, false).assert_success();
    w.answer("alice");
    // In one block.
    w.run("carol", || game().save()).assert_success();
    w.open("alice", "alice").assert_success();
    assert_eq!(w.count().flips, 3);
}

#[test]
fn an_answer_that_never_comes_keeps_nobody_from_the_next_coin() {
    let w = World::new();
    w.flip("alice", true, 10, false).assert_success();
    w.wait(LOST_MS);
    w.give_back("alice").assert_success();
    // Nor does it keep two who wait from being matched.
    w.both_wait(5);
    w.meet(5).assert_success();
    assert_eq!(w.look("bob").flip.unwrap().player.address, who("alice"));
}

#[test]
fn only_the_random_contract_lands_a_coin() {
    let w = World::new();
    w.flip("alice", true, 10, false).assert_success();
    for caller in ["alice", "operator"] {
        let land = || {
            FlybyRandomAppClient::new(&who("coinflip")).flyby_random(tag(&who("alice")), [0; 32])
        };
        fails(w.run(caller, land), CoinflipError::NotAllowed);
    }
}

#[test]
fn stellar_gets_the_count_once_a_minute_and_at_the_end() {
    let w = World::new();
    let commits = |landed: &TransactResult| landed.filter_events::<CommitEvent>(&who("port")).len();
    for (wait, sent) in [(0, 1), (SAVE_MS - 4, 0), (0, 1), (1, 0)] {
        w.wait(wait);
        w.flip("alice", true, 1, false).assert_success();
        let (landed, _) = w.finish("alice", None);
        assert_eq!(commits(&landed), sent, "{wait}");
    }
    // What came after the last time goes when it is asked for, once.
    let save = |sent: usize| {
        let saved = w.run("carol", || game().save());
        saved.assert_success();
        assert_eq!(commits(&saved), sent);
        w.wait(1);
    };
    save(0);
    w.wait(SAVE_MS);
    save(1);
    w.wait(SAVE_MS);
    save(0);
    w.flip("bob", false, 10, true).assert_success();
    w.flip("alice", true, 1, false).assert_success();
    let release = || FlybyAppClient::new(&who("coinflip")).flyby_release(ID);
    fails(w.run("alice", release), CoinflipError::NotAllowed);
    assert_eq!(commits(&w.run("operator", release)), 1);
    w.wait(1);
    fails(w.flip("carol", true, 1, false), CoinflipError::NotHere);
    fails(w.run("operator", release), CoinflipError::NotHere);
    // Everybody still gets their money.
    w.land("alice");
    w.leave("bob", false, 10).assert_success();
    assert_eq!(w.balance("bob"), PURSE);
    assert_eq!(w.balance("coinflip"), w.bank());
    assert_eq!(w.count().flips, 4);
}

#[test]
fn the_bank_takes_only_what_is_given_to_it() {
    let w = World::new();
    for amount in [0, -ONE] {
        let fund = w.run("alice", move || game().fund(amount));
        fails(fund, CoinflipError::BadStake);
    }
    w.run("alice", || game().fund(50 * ONE)).assert_success();
    w.wait(1);
    assert_eq!((w.bank(), w.balance("alice")), (BANK + 50, PURSE - 50));
}

#[test]
fn only_the_port_brings_the_coin() {
    let w = World::new();
    let receive = w.run("operator", || {
        let empty = [].as_slice();
        let key = b"coin".as_slice().try_into().unwrap();
        let (state, data) = (empty.try_into().unwrap(), empty.try_into().unwrap());
        FlybyAppClient::new(&who("coinflip")).flyby_receive(ID + 1, &HOME, key, state, data)
    });
    fails(receive, CoinflipError::NotAllowed);
}

#[test]
fn a_coin_that_lands_as_the_count_goes_home_is_not_left_out() {
    let w = World::new();
    // The first one's count goes to Stellar at once, and the next one's a minute later.
    w.flip("alice", true, 10, false).assert_success();
    w.land("alice");
    w.flip("alice", true, 10, false).assert_success();
    w.answer("alice");
    // In one block, so only one of the two can count.
    let open = || random().open(&who("coinflip"), tag(&who("alice")), 0, secret("alice"));
    w.run("alice", open).assert_success();
    let release = || FlybyAppClient::new(&who("coinflip")).flyby_release(ID);
    assert!(!w.run("operator", release).is_success());
    w.wait(1);
    assert_eq!(w.count().flips, 2);
    w.run("operator", release).assert_success();
}

#[test]
fn the_bank_takes_no_more_in_one_block_than_it_has() {
    const STAKE: i128 = BANK / 10;
    let w = World::new();
    let names = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l"];
    for (n, name) in names.into_iter().enumerate() {
        w.run("operator", move || {
            port().credit(ID + 1 + n as u64, &XLM, &who(name), STAKE * ONE)
        })
        .assert_success();
        w.wait(1);
        w.run(name, || {
            token().adjust_allowance(&who("coinflip"), STAKE * ONE)
        })
        .assert_success();
    }
    w.wait(1);
    // Each of them sees the whole bank.
    let flip = |name| {
        w.run(name, move || {
            game().flip(true, STAKE * ONE, hash(name), false)
        })
    };
    let taken = names
        .map(flip)
        .iter()
        .filter(|flip| flip.is_success())
        .count();
    w.wait(1);
    assert_eq!((taken, w.bank(), w.balance("coinflip")), (10, 0, 2 * BANK));
}

#[test]
fn a_coin_goes_on_from_the_count_that_stellar_has() {
    let w = World::new();
    fails(w.receive(ID + 1, HOME, vec![]), CoinflipError::NotHere);
    w.wait(1);
    w.run("operator", || {
        FlybyAppClient::new(&who("coinflip")).flyby_release(ID)
    })
    .assert_success();
    w.wait(1);
    let elsewhere = StellarAddress::Contract([9; 32]);
    fails(
        w.receive(ID + 1, elsewhere, vec![]),
        CoinflipError::Stranger,
    );
    fails(w.receive(ID + 1, HOME, vec![1; 5]), CoinflipError::NotHere);
    let mut state = [9u64.to_be_bytes(), 4u64.to_be_bytes()].concat();
    state.extend((6 * ONE).to_be_bytes());
    fails(
        w.receive(ID + 1, HOME, state.clone()),
        CoinflipError::NotHere,
    );
    state.extend([3; 32]);
    w.receive(ID + 1, HOME, state).assert_success();
    w.wait(1);
    let count = w.count();
    assert_eq!((count.flips, count.heads, count.staked), (9, 4, 6 * ONE));
    assert_eq!(count.hash, [3; 32]);
}

/// `link` in src/flipper.ts has to come to the same.
#[test]
fn the_hash_of_a_flip_is_the_one_that_the_page_makes() {
    let w = World::new();
    let person = |n| Player {
        address: ContractAddress::from([n; 32]),
        hash: [n + 1; 32],
    };
    let flip = Flip {
        player: person(1),
        rival: Some(person(3)),
        stake: 25 * ONE,
        heads: true,
        at: TimePoint::new(5),
        tag: 6,
    };
    let hash = |flip| {
        let bytes = w.link([7; 32], flip, [8; 32]);
        bytes.map(|byte| format!("{byte:02x}")).concat()
    };
    assert_eq!(
        hash(flip),
        "3e630eda686b808432a17c4cee950cde84e0e1b2cfacaa5b6a3265b19b15c16a"
    );
    let banked = Flip {
        rival: None,
        heads: false,
        ..flip
    };
    assert_eq!(
        hash(banked),
        "26a4c09b8d22f1e0d631926bfdb4e1cb21770b48f4a10de03091b7442c0535be"
    );
}

/// Steps that look random and are the same each time.
struct Draw(u64);

impl Draw {
    fn below(&mut self, most: u64) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 8) % most
    }
}

/// A coin in the air, as the test below remembers it.
#[derive(Clone, Copy)]
struct Tossed {
    rival: Option<usize>,
    stake: i128,
    heads: bool,
    at: u64,
    answered: Option<u64>,
    opened: [bool; 2],
    /// Once somebody asked for the end: when the timer last looked, and when the time is over.
    wait: Option<(u64, u64)>,
}

impl Tossed {
    /// Whether the timer ends it now. After an absence the time begins again.
    fn look(&mut self, now: u64) -> bool {
        let (seen, ends) = self.wait.unwrap();
        let is_back = now - seen > AWAY_MS;
        self.wait = Some((now, if is_back { now + OPEN_MS } else { ends }));
        !is_back && now >= ends
    }

    /// What the player gets once its time is over.
    fn share(&self) -> i128 {
        match (self.answered, self.opened) {
            (Some(_), [true, false]) => 2 * self.stake,
            (Some(_), [false, true]) => 0,
            (Some(_), _) if self.rival.is_none() => 0,
            _ => self.stake,
        }
    }
}

/// What is held is what is owed, at every step and also for coins that never land. And whoever has the events comes to the
/// hash of all that did.
#[test]
fn the_money_always_adds_up() {
    let seeds = std::env::var("MONEY_SEEDS").map_or(3, |n| n.parse().unwrap());
    let names = ["alice", "bob", "carol"];
    for from in 1..=seeds {
        let w = World::new();
        let mut draw = Draw(from * 0x9E37_79B9);
        let mut purses = [PURSE; 3];
        let mut bank = BANK;
        let mut seats = BTreeMap::<(i128, bool), usize>::new();
        let mut air = BTreeMap::<usize, Tossed>::new();
        let (mut hash, mut number) = ([0; 32], 0);
        for _ in 0..90 {
            let me = draw.below(3) as usize;
            let heads = draw.below(2) == 0;
            let stake = [1, 5, 99][draw.below(3) as usize];
            match draw.below(12) {
                0..4 => {
                    let waits = draw.below(2) == 0;
                    let rival = seats
                        .get(&(stake, !heads))
                        .copied()
                        .filter(|rival| *rival != me);
                    let fits = match rival {
                        Some(_) => true,
                        None if waits => !seats.contains_key(&(stake, heads)),
                        None => stake * 10 <= bank,
                    };
                    let at = w.now.get();
                    let done = w.flip(names[me], heads, stake, waits).is_success();
                    assert_eq!(done, fits && !air.contains_key(&me));
                    if !done {
                        continue;
                    }
                    purses[me] -= stake;
                    match rival {
                        None if waits => {
                            seats.insert((stake, heads), me);
                            continue;
                        }
                        None => bank -= stake,
                        Some(_) => {
                            seats.remove(&(stake, !heads));
                        }
                    }
                    let tossed = Tossed {
                        rival,
                        stake,
                        heads,
                        at,
                        answered: None,
                        opened: [false; 2],
                        wait: None,
                    };
                    air.insert(me, tossed);
                }
                4..6 => {
                    let Some(tossed) = air.get_mut(&me).filter(|t| t.answered.is_none()) else {
                        continue;
                    };
                    tossed.answered = Some(w.now.get());
                    w.answer(names[me]);
                }
                6..9 => {
                    let Some(tossed) = air.get_mut(&me) else {
                        continue;
                    };
                    let place = draw.below(2) as usize;
                    let whose = if place == 0 { Some(me) } else { tossed.rival };
                    let Some(whose) = whose else { continue };
                    let opened = w.open(names[me], names[whose]);
                    let fits = tossed.answered.is_some() && !tossed.opened[place];
                    assert_eq!(opened.is_success(), fits);
                    if !fits {
                        continue;
                    }
                    tossed.opened[place] = true;
                    let is_last = tossed.opened[0] && (tossed.opened[1] || tossed.rival.is_none());
                    let counted = opened.filter_events::<CountEvent>(&who("coinflip"));
                    assert_eq!(counted.len(), usize::from(is_last));
                    if !is_last {
                        continue;
                    }
                    let tossed = air.remove(&me).unwrap();
                    let one = counted[0].payload();
                    number += 1;
                    assert_eq!((one.number, one.before), (number, hash));
                    hash = w.link(hash, one.flip, one.value);
                    assert_eq!((w.count().flips, w.count().hash), (number, hash));
                    let up = is_heads(&one.value);
                    assert_eq!(shown(&opened), Some(up));
                    let share = if up == tossed.heads {
                        2 * tossed.stake
                    } else {
                        0
                    };
                    purses[me] += share;
                    let rest = 2 * tossed.stake - share;
                    match tossed.rival {
                        Some(rival) => purses[rival] += rest,
                        None => bank += rest,
                    }
                }
                9 => {
                    let at = w.now.get();
                    let done = w.give_back(names[me]).is_success();
                    let Some(tossed) = air.get_mut(&me) else {
                        assert!(!done);
                        continue;
                    };
                    if tossed.answered.is_some() {
                        let is_new = tossed.wait.is_none_or(|(seen, _)| at - seen > AWAY_MS);
                        assert_eq!(done, is_new);
                        if is_new {
                            tossed.wait = Some((at, at + OPEN_MS));
                        }
                        continue;
                    }
                    assert_eq!(done, at >= tossed.at + LOST_MS);
                    if !done {
                        continue;
                    }
                    let tossed = air.remove(&me).unwrap();
                    purses[me] += tossed.share();
                    let rest = 2 * tossed.stake - tossed.share();
                    match tossed.rival {
                        Some(rival) => purses[rival] += rest,
                        None => bank += rest,
                    }
                }
                10 => {
                    let done = w.leave(names[me], heads, stake).is_success();
                    assert_eq!(done, seats.get(&(stake, heads)) == Some(&me));
                    if done {
                        seats.remove(&(stake, heads));
                        purses[me] += stake;
                    }
                }
                // The session is away, or there and its timers run.
                _ if draw.below(2) == 0 => w.wait([LOST_MS, OPEN_MS][draw.below(2) as usize] / 2),
                _ => {
                    for _ in 0..[2, 200][draw.below(2) as usize] {
                        w.wait(BEAT_MS as u64);
                        for (me, name) in names.into_iter().enumerate() {
                            let ended = w.tick(name).is_some_and(|ran| {
                                !ran.filter_events::<LandEvent>(&who("coinflip")).is_empty()
                            });
                            let waits = air.get_mut(&me).filter(|t| t.wait.is_some());
                            let due = waits.is_some_and(|t| t.look(w.now.get()));
                            assert_eq!(ended, due);
                            if !due {
                                continue;
                            }
                            let tossed = air.remove(&me).unwrap();
                            purses[me] += tossed.share();
                            let rest = 2 * tossed.stake - tossed.share();
                            match tossed.rival {
                                Some(rival) => purses[rival] += rest,
                                None => bank += rest,
                            }
                        }
                    }
                    w.wait(1);
                }
            }
            assert_eq!((w.balances(), w.bank()), (purses, bank));
            let waiting: i128 = seats.keys().map(|(stake, _)| stake).sum();
            let flying: i128 = air.values().map(|tossed| 2 * tossed.stake).sum();
            assert_eq!(w.balance("coinflip"), bank + waiting + flying);
            let mut stakes = [0; 3];
            for ((stake, _), who) in &seats {
                stakes[*who] += stake;
            }
            for (who, tossed) in &air {
                stakes[*who] += tossed.stake;
                if let Some(rival) = tossed.rival {
                    stakes[rival] += tossed.stake;
                }
            }
            assert_eq!(w.kept(), stakes);
        }
        // Whatever state a stake is in, it can be brought to an end.
        w.wait(LOST_MS + OPEN_MS);
        for me in air.keys() {
            w.give_back(names[*me]).assert_success();
        }
        w.stay(OPEN_MS + 2 * BEAT_MS as u64);
        for me in air.keys() {
            assert_eq!(w.coin(names[*me]), None);
        }
        for ((stake, heads), me) in seats {
            w.leave(names[me], heads, stake).assert_success();
        }
        assert_eq!(w.balance("coinflip"), w.bank());
    }
}

/// Alice's coin, which bob has opened and she has not.
fn unopened(w: &World) {
    w.flip("bob", false, 10, true).assert_success();
    w.flip("alice", true, 10, false).assert_success();
    w.answer("alice");
    w.open("alice", "bob").assert_success();
}

/// As in house/house.ts.
const STAKES_A_LOOK: i128 = 7;

#[test]
fn a_look_at_as_many_stakes_as_the_house_asks_for_fits_into_an_answer() {
    let w = World::new();
    unopened(&w);
    let sit = |stake: i128| {
        for (name, heads) in [("carol", true), ("bob", false)] {
            let wait = move || game().flip(heads, stake * ONE, hash(name), true);
            w.run(name, wait).assert_success();
        }
        w.wait(1);
    };
    let look = |stakes: i128| {
        w.run("operator", move || {
            game().look(&who("alice"), (1..=stakes).map(|n| n * ONE).collect())
        })
    };
    (1..=STAKES_A_LOOK).for_each(sit);
    let seen = look(STAKES_A_LOOK).assert_return_as::<Look>();
    assert_eq!(seen.seats.len() as i128, 2 * STAKES_A_LOOK);
    assert!(seen.flip.unwrap().rival.is_some());
    // And there is such a limit here.
    (STAKES_A_LOOK + 1..=20).for_each(sit);
    assert!(!look(20).is_success());
}

/// `BUILT=1 cargo test -p coinflip costs -- --ignored --nocapture` measures what was built last.
#[test]
#[ignore = "a measurement"]
fn costs() {
    let w = World::new();
    let measure = |what: &str, by: &str, call: Box<dyn FnOnce() + std::panic::UnwindSafe>| {
        let ran = w.run(by, move || {
            let before = gas_remaining();
            call();
            before - gas_remaining()
        });
        println!("{what}: {} gas", ran.assert_return_as::<u64>());
        w.wait(1);
    };
    let flip = |name: &'static str, heads, waits| {
        Box::new(move || game().flip(heads, 10 * ONE, hash(name), waits))
    };
    let answer = || {
        w.count_toss("alice");
        let proof = w.part("alice");
        Box::new(move || random().fulfil(&who("coinflip"), tag(&who("alice")), &proof))
    };
    let open = |name| {
        let place = u32::from(name != "alice");
        Box::new(move || random().open(&who("coinflip"), tag(&who("alice")), place, secret(name)))
    };
    measure(
        "a flip against the bank",
        "alice",
        flip("alice", true, false),
    );
    measure("the answer", "operator", answer());
    let last = "opening the last secret, with a commit";
    measure(last, "alice", open("alice"));
    measure("another flip", "alice", flip("alice", true, false));
    measure("the answer", "operator", answer());
    measure("opening the last secret", "alice", open("alice"));
    measure("waiting", "bob", flip("bob", false, true));
    measure("a flip against bob", "alice", flip("alice", true, false));
    measure("the answer", "operator", answer());
    measure("opening the first of two secrets", "bob", open("bob"));
    measure("opening the last", "alice", open("alice"));
}
