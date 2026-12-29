use outgrow::arena::*;
use outgrow::*;
use flyby_engine::*;
use flyby_token::ERC20Client;
use thruput_sdk::stats::gas_remaining;
use thruput_sdk::*;

#[path = "../../../../engine/testapp/holds.rs"]
mod holds;
use holds::Holds;

const HOME: StellarAddress = StellarAddress::Contract([7; 32]);
const ROUNDS: StellarAddress = StellarAddress::Contract([9; 32]);
const XLM: StellarAddress = StellarAddress::Contract([8; 32]);
const ROOM: u64 = 1;
/// In seconds. All that comes by chance in the arena follows from the time, so it's always the same.
const START: u64 = 1_899_999_000;
const PURSE: i128 = 100 * STAKE as i128;

/// The most that a step may take here, or the call that sends the room home. The gateway gives them 25 million, `CALL_GAS` in
/// `sdk/src/engine.ts`.
const MOST_GAS: u64 = 15_000_000;

fn gas_for(call: impl FnOnce()) -> u64 {
    let before = gas_remaining();
    call();
    before - gas_remaining()
}

fn who(name: &str) -> ContractAddress {
    ContractAddress::named(name)
}

fn port() -> FlybyPortClient {
    FlybyPortClient::new(&who("port"))
}

fn token() -> ERC20Client {
    ERC20Client::new(&who("token"))
}

fn game() -> OutgrowClient {
    OutgrowClient::new(&who("game"))
}

struct Session {
    chain: TestEnvironmentHandle,
    now: std::cell::Cell<u64>,
    said: Holds,
}

impl Session {
    fn new() -> Self {
        Self::new_at(START)
    }

    fn new_at(second: u64) -> Self {
        let chain = TestEnvironment::no_cost();
        if std::env::var("BUILT").is_ok() {
            // What is shipped, with the gas and the memory that it takes.
            for (file, at) in [
                ("flyby_port", "port"),
                ("flyby_token", "token"),
                ("flyby_tasks", "tasks"),
                ("outgrow", "game"),
            ] {
                let folder = concat!(env!("CARGO_MANIFEST_DIR"), "/../../../contracts/engine");
                let contract = load_rv32_contract(format!("{folder}/{file}.rv32a"));
                chain.setup_create_contract(&contract);
                chain.setup_create_deployment(&who(at), &contract);
            }
        } else {
            flyby_port::register_mock_contract(&chain).deploy_contract_to(&who("port"));
            flyby_token::register_mock_contract(&chain).deploy_contract_to(&who("token"));
            flyby_tasks::register_mock_contract(&chain).deploy_contract_to(&who("tasks"));
            outgrow::register_mock_contract(&chain).deploy_contract_to(&who("game"));
        }
        let s = Session { chain, now: std::cell::Cell::new(second * 1_000_000_000), said: Holds::default() };
        s.pass(0);
        s.run("operator", || {
            port().initialize(&who("operator"));
            token().initialize(&who("port"));
            game().initialize(&Config {
                port: Address::new(who("port")),
                home: HOME,
                rounds: ROUNDS,
                tasks: Address::new(who("tasks")),
                token: Address::new(who("token")),
                house: who("house"),
                bots: vec![who("bot")],
            });
        })
        .assert_success();
        s.pass(10);
        s.run("operator", || port().add_token(&XLM, &who("token"))).assert_success();
        s.pass(10);
        s
    }
}

impl Session {
    /// The room is here, and everyone of `names` has a purse that the game may take from.
    fn open(names: &[&str]) -> Self {
        Self::new().opened(names)
    }

    fn opened(self, names: &[&str]) -> Self {
        self.receive(HOME, &[]).assert_success();
        self.pass(10);
        for (n, name) in names.iter().enumerate() {
            self.fill_purse(n as u64 + 2, name);
        }
        self
    }

    fn fill_purse(&self, arrival: u64, name: &str) {
        let to = who(name);
        self.run("operator", move || port().credit(arrival, &XLM, &to, PURSE)).assert_success();
        self.pass(10);
        self.run(name, || token().adjust_allowance(&who("game"), PURSE)).assert_success();
        self.pass(10);
    }

    fn receive(&self, home: StellarAddress, state: &[u8]) -> TransactResult {
        self.receive_as(ROOM, home, state)
    }

    fn receive_as(&self, room: u64, home: StellarAddress, state: &[u8]) -> TransactResult {
        let state: State = state.try_into().unwrap();
        self.run("operator", move || {
            let key = b"room".as_slice().try_into().unwrap();
            let data = [].as_slice().try_into().unwrap();
            port().receive(room, &who("game"), &home, key, state, data)
        })
    }

    fn run<R: xdr::WriteXDR + 'static>(
        &self,
        caller: &str,
        f: impl FnOnce() -> R + std::panic::UnwindSafe + 'static,
    ) -> TransactResult {
        let result = self.chain.transact(|tx| tx.call(&who(caller)).run(f));
        self.said.hear(&result, &[who("token")]);
        result
    }

    /// Runs as the contract itself, with its storage at hand.
    fn put(&self, change: impl FnOnce(&mut Arena, &mut Clock, &mut Vec<Dot>) + std::panic::UnwindSafe + 'static) {
        self.run("game", move || Outgrow::put(change)).assert_success();
        self.pass(1);
    }

    fn pass(&self, ms: u64) {
        self.now.set(self.now.get() + ms * 1_000_000);
        self.chain.advance_block_at(TimePoint::new(self.now.get()));
    }

    fn enter(&self, name: &str, seat: u32) -> TransactResult {
        let entered = self.run(name, move || game().enter(seat));
        self.pass(5);
        entered
    }

    /// For whoever sits there now.
    fn steer(&self, name: &str, seat: u32, call: u32, wish: Wish) -> TransactResult {
        let life = self.sitters()[seat as usize].map_or(0, |s| s.life);
        self.steer_in(life, name, seat, call, wish)
    }

    fn steer_in(&self, life: u32, name: &str, seat: u32, call: u32, wish: Wish) -> TransactResult {
        let Wish { aim, splits, shots, leaves, .. } = wish;
        let steered = self.run(name, move || game().steer(seat, life, call, aim, splits, shots, leaves));
        self.pass(1);
        steered
    }

    fn release(&self) -> TransactResult {
        self.run("operator", || gas_for(|| FlybyAppClient::new(&who("game")).flyby_release(ROOM)))
    }

    fn end_of(&self, name: &'static str) -> Option<End> {
        self.run("anyone", move || game().end_of(&who(name))).assert_return_as()
    }

    /// The timer's next step.
    fn tick(&self) -> TransactResult {
        self.pass(BEAT_MS as u64);
        let ran = self.run("operator", || gas_for(|| FlybyTasksClient::new(&who("tasks")).run(&who("game"), ROOM)));
        self.pass(1);
        ran
    }

    fn books(&self) -> Books {
        self.run("anyone", || game().books()).assert_return_as()
    }

    /// What the game says it has for them.
    fn kept_for(&self, name: &str) -> i128 {
        self.said.of(who("token"), who("game"), who(name))
    }

    fn held(&self, name: &'static str) -> i128 {
        self.run("anyone", move || token().get_balance_of(&who(name))).assert_return_as()
    }
}

const NAMES: [&str; SEATS] = [
    "ann", "bob", "cat", "dan", "eve", "fay", "gus", "hal", "ida", "jon", "kim", "leo", "mia", "ned", "ora", "pat",
];

/// Everything is there as often as it can be: eight pieces each, all viruses, shots and dots. The rest is taken from no player.
fn crowd(s: &Session, close: i32) {
    s.put(move |arena, _, dots| {
        arena.pieces.clear();
        for id in 0..(SEATS * PIECES) as i32 {
            let at = Spot { x: (id % 12 - 6) * 3000 / close, y: (id / 12 - 5) * 3400 / close };
            let worth = STAKE + id as u64 * 3000;
            arena.pieces.push(Piece { id: id as u32, at, worth, apart: 9000, lunges: 300, lunge: Spot { x: 99, y: 99 } });
        }
        while arena.viruses.len() < MOST_VIRUSES {
            arena.viruses.push(Virus { at: Spot { x: 20_000, y: 0 }, ..Virus::default() });
        }
        let way = Spot { x: 9000, y: 500 };
        arena.shots = vec![Shot { from: Spot::default(), way, worth: SHOT, left: 400 }; SHOTS];
        for (n, dot) in dots.iter_mut().enumerate() {
            *dot = Dot { at: Spot { x: (n as i32 % 14 - 7) * 3000, y: (n as i32 / 14 - 7) * 2800 }, worth: DOT as u32 };
        }
    });
}

#[test]
fn a_full_arena_fits_in_the_memory_of_a_call() {
    let mut state = Vec::new();
    for n in 0..BEST as u32 {
        state.extend(who(&format!("winner {n}")).as_slice());
        state.extend((9000 - n).to_be_bytes());
    }
    for (close, ends) in [(1, false), (12, false), (1, true)] {
        let s = Session::new();
        s.receive(HOME, &state).assert_success();
        s.pass(10);
        for (n, name) in NAMES.iter().enumerate() {
            s.fill_purse(n as u64 + 2, name);
        }
        for (n, name) in NAMES.iter().enumerate() {
            s.enter(name, n as u32).assert_success();
        }
        s.tick();
        assert_eq!(s.sitters().iter().flatten().filter(|s| s.is_in).count(), SEATS);
        crowd(&s, close);
        if ends {
            s.put(|_, clock, _| clock.ends = clock.at + 10);
        }
        let step = s.tick();
        assert!(step.assert_return_as::<u64>() < MOST_GAS);
        let parts = step.filter_events::<StepEvent>(&who("game"));
        assert!(parts.last().unwrap().payload().is_last);
        if ends {
            assert_eq!(Session::outs(&step).len(), SEATS);
        } else {
            assert!(s.sitters().iter().flatten().count() == SEATS && parts.len() > 1);
        }
        if !ends {
            s.pass(STOPPED_MS + 10);
            s.run("pat", || game().leave()).assert_success();
            s.pass(5);
        }
        for seat in 0..2 {
            let bytes: BytesM<1000> = s.run("anyone", move || game().ground(seat)).assert_return_as();
            assert_eq!(ends, bytes.as_slice().is_empty());
        }
        s.release().assert_success();
    }
}

#[test]
fn the_largest_way_home_fits_in_a_call_too() {
    // So many get their stake back that as many are to be paid as can be while somebody still gets in.
    let back = 7;
    let waiting: Vec<String> = (0..SEATS + back).map(|n| format!("waiting {n}")).collect();
    let all: Vec<&str> = NAMES.into_iter().chain(waiting.iter().map(|name| name.as_str())).collect();
    let s = Session::open(&all);
    for (n, name) in NAMES.iter().enumerate() {
        s.enter(name, n as u32).assert_success();
    }
    s.tick();
    crowd(&s, 1);
    // The books have to be whole here, as all of it is paid.
    let Books { arena, dots, waiting: waits, owed } = s.books();
    let more = arena + dots + waits + owed - s.held("game") as u64;
    let gives = |name: &'static str| s.run(name, move || token().transfer(&who("game"), (more / 16 + 1) as i128)).assert_success();
    for name in NAMES {
        gives(name);
        s.pass(5);
    }
    s.put(move |arena, clock, _| {
        arena.pool += (more / 16 + 1) * 16 - more;
        clock.ends = clock.at + 10;
    });
    s.assert_whole();
    assert_eq!(Session::outs(&s.tick()).len(), SEATS);
    for (n, name) in waiting[..back].iter().enumerate() {
        s.enter(name, n as u32).assert_success();
        s.steer(name, n as u32, 1, Wish { leaves: true, ..Wish::default() }).assert_success();
    }
    assert_eq!(Session::outs(&s.tick()).len(), back);
    for (n, name) in waiting[back..].iter().enumerate() {
        s.enter(name, n as u32).assert_success();
    }
    assert_eq!(s.queue().len(), CROWD - 1);
    let books = s.books();
    assert!(books.waiting == SEATS as u64 * STAKE && books.owed > (CROWD as u64 - 1) * STAKE, "{books:?}");
    let released = s.release();
    let gas: u64 = released.assert_return_as();
    println!("the largest way home: {gas} gas");
    assert!(gas < MOST_GAS);
    s.pass(10);
    assert_eq!(Session::outs(&released).len(), SEATS);
    assert_eq!((s.held("game"), s.held("house")), (0, (books.arena + books.dots) as i128));
    for name in &waiting {
        let name: &'static str = name.clone().leak();
        assert_eq!(s.held(name), PURSE);
    }
}

/// `BUILT=1 cargo test -p outgrow -- --ignored --nocapture` prints them.
#[test]
#[ignore = "a measurement"]
fn costs() {
    let s = Session::open(&NAMES);
    let measure = |what: &str, by: &str, call: Box<dyn FnOnce() + std::panic::UnwindSafe>| {
        let ran = s.run(by, move || gas_for(call));
        if !ran.is_success() {
            println!("{what}: {:?} {:?}", ran.fault_message(), ran.exec_result());
        }
        let stack = ran.rv32_stack_usage().and_then(|stack| stack.bytes_used());
        println!("{what}: {} gas, {stack:?} bytes of stack, {} events", ran.assert_return_as::<u64>(), ran.events().len());
        s.pass(BEAT_MS as u64);
    };
    let look = || {
        let books = s.books();
        println!("    {books:?} {:?}", s.run("anyone", || game().round()).assert_return_as::<(u32, u64, bool)>());
    };
    let step = || Box::new(|| FlybyTasksClient::new(&who("tasks")).run(&who("game"), ROOM));
    measure("enter", "ann", Box::new(|| game().enter(0)));
    measure("first step", "operator", step());
    look();
    measure("one player", "operator", step());
    look();
    for n in 1..SEATS {
        s.enter(NAMES[n], n as u32).assert_success();
    }
    measure("fifteen come in", "operator", step());
    measure("sixteen players", "operator", step());
    let aim = Spot { x: 9000, y: 500 };
    measure("steer", "ann", Box::new(move || game().steer(0, 1, 1, aim, 0, 0, false)));
    for (name, close) in [("spread out", 1), ("in a heap", 12)] {
        crowd(&s, close);
        measure(&format!("everyone in eight pieces, {name}"), "operator", step());
        measure("and the step after that", "operator", step());
    }
    s.put(|arena, _, _| {
        arena.lives[1].leaving = Some(LEAVE_MS);
        arena.lives[1].safe = 0;
    });
    s.steer("bob", 1, 1, Wish { leaves: true, ..Wish::default() }).assert_success();
    measure("one gets out", "operator", step());
    s.put(move |_, clock, _| clock.ends = clock.at + 10);
    measure("the end of a round", "operator", step());
    look();
    measure("four are paid", "operator", step());
}

fn fails(result: TransactResult, with: OutgrowError) {
    assert_eq!(result.assert_abort_as::<OutgrowError>(), with);
}

fn aim(x: i32, y: i32) -> Wish {
    Wish { aim: Spot { x, y }, ..Wish::default() }
}

/// Of a test alone: small and always the same.
struct Dice(u64);

impl Dice {
    fn roll(&mut self, most: u64) -> u64 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 >> 20) % most
    }
}

impl Session {
    /// Every token that the contract holds is somewhere in its books.
    fn assert_whole(&self) {
        let Books { arena, dots, waiting, owed } = self.books();
        assert_eq!(self.held("game"), (arena + dots + waiting + owed) as i128, "{:?}", self.books());
        let kept: i128 = NAMES.iter().map(|name| self.kept_for(name)).sum();
        assert!(kept <= self.held("game"), "{kept} said, {} here", self.held("game"));
    }

    /// Right after a step that said it: what a player has eaten is theirs too, and a stake that waits is whole.
    fn assert_kept(&self) {
        let sitters = self.sitters();
        let look = || thruput_sdk::storage::contract_state_root::<Outgrow>().look().worths().to_vec();
        let worths: Vec<u64> = self.run("game", look).assert_return_as();
        for name in NAMES {
            let sits = sitters.iter().enumerate().filter_map(|(n, s)| Some((n, (*s)?))).find(|(_, s)| s.player == who(name));
            let has = sits.map_or(0, |(n, s)| if s.is_in { worths[n] } else { STAKE });
            let owed: i128 = self.run("anyone", move || game().owed_to(&who(name))).assert_return_as();
            assert_eq!(self.kept_for(name), owed + has as i128, "{name}");
        }
    }

    fn sitters(&self) -> Vec<Option<Sitter>> {
        self.run("anyone", || game().sitters()).assert_return_as()
    }

    fn queue(&self) -> Vec<ContractAddress> {
        let queue = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
        let to = queue.clone();
        self.put(move |_, clock, _| to.lock().unwrap().clone_from(&clock.queue));
        std::mem::take(&mut queue.lock().unwrap())
    }

    fn round(&self) -> (u32, u64, bool) {
        self.run("anyone", || game().round()).assert_return_as()
    }

    fn standings(&self) -> Vec<Winner> {
        self.run("anyone", || game().standings()).assert_return_as()
    }

    fn outs(ran: &TransactResult) -> Vec<Out> {
        ran.filter_events::<OutEvent>(&who("game")).iter().map(|e| e.payload().out).collect()
    }

    /// The rounds that went to Stellar with it, each beside a commit of the standings as they are now.
    fn records(&self, ran: &TransactResult) -> Vec<Record> {
        let acts = ran.filter_events::<ActionEvent>(&who("port"));
        let commits = ran.filter_events::<CommitEvent>(&who("port"));
        assert!(commits.len() >= acts.len(), "an action without a commit is dropped");
                let mut records = Vec::new();
        for act in &acts {
            let act = act.payload();
            assert_eq!((act.app, act.contract), (HOME, ROUNDS));
            records.push(Record::read(act.data.as_slice()));
        }
        records
    }

    /// Ticks until somebody is out.
    fn tick_to_out(&self) -> Out {
        for _ in 0..400 {
            if let Some(out) = Self::outs(&self.tick()).first() {
                return *out;
            }
        }
        panic!("nobody got out");
    }
}

/// What Stellar gets of a round, as `apps/outgrow/stellar` reads it.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
struct Record {
    number: u32,
    entries: u32,
    ended: u64,
    staked: u64,
    given: u64,
    paid: u64,
    left: u64,
    best: u64,
    /// Staked, given and paid in all.
    totals: [u64; 3],
}

impl Record {
    fn read(data: &[u8]) -> Self {
        assert_eq!(data.len(), 80);
        let count = |at: usize| u32::from_be_bytes(data[at..at + 4].try_into().unwrap());
        let n = |i: usize| u64::from_be_bytes(data[8 + i * 8..][..8].try_into().unwrap());
        let [ended, staked, given, paid, left, best] = [0, 1, 2, 3, 4, 5].map(n);
        Record { number: count(0), entries: count(4), ended, staked, given, paid, left, best, totals: [6, 7, 8].map(n) }
    }

    fn assert_follows(&self, last: &Record) {
        assert_eq!(self.number, last.number + 1, "{self:?} after {last:?}");
        self.assert_continues(last);
    }

    /// `last` is the record made before this one, whether it came or not. So this one is right for Stellar after any earlier one.
    fn assert_continues(&self, last: &Record) {
        let Record { number, staked, given, paid, totals, .. } = *self;
        assert!(number > last.number, "{self:?} after {last:?}");
        assert!(self.ended >= last.ended && self.best <= paid, "{self:?} after {last:?}");
        assert_eq!(totals, [last.totals[0] + staked, last.totals[1] + given, last.totals[2] + paid], "{self:?} after {last:?}");
        assert_eq!(last.left + staked + given, paid + self.left, "{self:?} after {last:?}");
        assert_eq!(staked, self.entries as u64 * STAKE);
    }
}

/// Alice has `mine` in one piece and bob `theirs`, right beside each other, with nothing else there.
fn face(s: &Session, mine: u64, theirs: u64) {
    s.put(move |arena, _, dots| {
        for (n, dot) in dots.iter_mut().enumerate() {
            arena.pool += core::mem::take(dot).worth as u64 * (n < DOTS) as u64;
        }
        arena.viruses.clear();
        arena.pool = arena.pool + arena.pieces.iter().map(|p| p.worth).sum::<u64>() - mine - theirs;
        arena.pieces.clear();
        for (id, worth, x) in [(0, mine, 0), (PIECES as u32, theirs, 5 * 16)] {
            arena.pieces.push(Piece { id, at: Spot { x, y: 0 }, worth, ..Piece::default() });
        }
        for life in &mut arena.lives {
            life.safe = 0;
        }
    });
}

#[test]
fn money_only_moves() {
    let mut dice = Dice(7);
    let mut arena = Arena::new(3);
    let mut ground = Ground::new(vec![Dot::default(); DOTS]);
    let mut wishes = [Wish::default(); SEATS];
    let (mut put_in, mut taken_out, mut seen) = (0, 0, [0u32; 4]);
    for step in 0..60_000 {
        for (n, wish) in wishes.iter_mut().enumerate() {
            if arena.worths()[n] == 0 {
                if dice.roll(40) == 0 {
                    *wish = Wish::default();
                    arena.enter(n, ARENA);
                    put_in += STAKE;
                }
                continue;
            }
            match dice.roll(200) {
                0..8 => wish.aim = Spot { x: dice.roll(9000) as i32 - 4500, y: dice.roll(9000) as i32 - 4500 },
                8..11 => wish.splits += 1,
                11..20 => wish.shots += 1,
                20 if dice.roll(20) == 0 => wish.leaves = true,
                _ => {}
            }
        }
        let side = if step % 3000 > 2500 { ARENA / 3 } else { ARENA };
        let mut outs = arena.step(&mut ground, &wishes, 20 + dice.roll(180) as u32, side);
        if step % 3000 == 2999 {
            outs.extend(arena.finish(&mut ground));
        }
        for out in outs {
            seen[out.why as usize] += 1;
            if out.why != Why::Eaten {
                taken_out += out.worth;
            }
        }
        seen[3] += arena.viruses.iter().filter(|v| v.worth > 0).count() as u32;
        let dots: u64 = ground.dots.iter().map(|d| d.worth as u64).sum();
        assert_eq!(arena.money() + dots + taken_out, put_in, "step {step}");
        assert!(arena.pieces.iter().all(|p| p.worth > 0 && inside(p.at, side) == p.at), "step {step}");
        for n in 0..SEATS {
            let mut ids: Vec<_> = arena.pieces.iter().filter(|p| seat(p) == n).map(|p| p.id).collect();
            ids.sort();
            ids.dedup();
            assert_eq!(ids.len(), arena.pieces.iter().filter(|p| seat(p) == n).count(), "a piece each has its own number");
        }
        assert_eq!(Arena::decode(&arena.encode()), arena, "step {step}");
    }
    assert!(seen.iter().all(|n| *n > 50), "{seen:?} is too little of something to say much");
}

/// `src/rules.test.ts` plays the same game with the page's copy of the rules, and has to come to the same rows.
/// `ROWS=1 cargo test -p outgrow` writes them anew.
#[test]
fn the_page_can_check_its_rules_against_these() {
    let mut dice = Dice(21);
    let mut arena = Arena::new(5);
    let mut ground = Ground::new(vec![Dot::default(); DOTS]);
    let mut wishes = [Wish::default(); SEATS];
    let mut rows = String::new();
    for step in 1..=8000 {
        for n in 0..SEATS {
            let (kind, x, y) = (dice.roll(200), dice.roll(40_000) as i32 - 20_000, dice.roll(40_000) as i32 - 20_000);
            if arena.worths()[n] == 0 {
                if kind < 5 {
                    wishes[n] = Wish::default();
                    arena.enter(n, ARENA);
                }
                continue;
            }
            match kind {
                0..8 => wishes[n].aim = Spot { x, y },
                8..11 => wishes[n].splits += 1,
                11..20 => wishes[n].shots += 1,
                20 if x > 18_000 => wishes[n].leaves = true,
                _ => {}
            }
        }
        let left = 40_000 - step % 4000 * 10;
        let outs = arena.step(&mut ground, &wishes, 30 + dice.roll(60) as u32, side(left));
        let outs = if step % 4000 == 0 { arena.finish(&mut ground).len() } else { outs.len() };
        if step % 100 == 0 {
            let at = arena.pieces.iter().fold((0, 0), |sum, p| (sum.0 + p.at.x, sum.1 + p.at.y));
            let dots: u64 = ground.dots.iter().map(|d| d.worth as u64 * (d.at.x + 30_000) as u64).sum();
            let hits: u32 = arena.viruses.iter().map(|v| v.hits).sum();
            let all = (arena.pieces.len(), arena.shots.len(), arena.viruses.len());
            rows += &format!("{step} {} {} {} {} {} {hits} {} {} {dots} {outs}\n", arena.random, arena.pool, all.0, all.1, all.2, at.0, at.1);
        }
    }
    let file = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/steps.txt");
    if std::env::var("ROWS").is_ok() {
        std::fs::write(file, &rows).unwrap();
    }
    assert_eq!(rows, std::fs::read_to_string(file).unwrap());
}

/// `src/game.test.ts` reads the news of this step, and has to find in it what the contract has.
/// `ROWS=1 cargo test -p outgrow` writes them anew.
#[test]
fn the_page_can_check_what_it_reads_against_this() {
    let s = Session::open(&NAMES);
    // The news tell the time, whatever the opening took.
    s.pass(1_900_000_000_000 - s.now.get() / 1_000_000);
    for (n, name) in NAMES.iter().enumerate() {
        s.enter(name, n as u32).assert_success();
    }
    s.tick();
    crowd(&s, 1);
    s.put(|arena, _, _| {
        arena.random = 21;
        arena.lives[3].safe = 0;
        for id in 0..arena.pieces.len() {
            arena.pieces[id].lunges *= (id % 5 == 0) as u32;
            arena.pieces[id].apart *= (id % 3 == 0) as u32;
        }
        for (n, virus) in arena.viruses.iter_mut().enumerate() {
            *virus = Virus { at: Spot { x: 20_000 - n as i32, y: -19_000 }, hits: n as u32 % 4, ..*virus };
        }
        for (n, shot) in arena.shots.iter_mut().enumerate() {
            shot.way = Spot { x: 9000 - n as i32 * 1000, y: 500 };
        }
    });
    s.steer("bob", 1, 300, Wish { leaves: true, ..aim(-900, 700) });
    s.tick();
    let look = || {
        let seen = std::sync::Arc::new(std::sync::Mutex::new(None));
        let to = seen.clone();
        s.put(move |arena, _, dots| *to.lock().unwrap() = Some((arena.clone(), dots.clone())));
        seen.lock().unwrap().take().unwrap()
    };
    let before = look();
    let step = s.tick();
    let (arena, dots) = look();
    let mut rows = String::new();
    let hex = |bytes: &[u8]| bytes.iter().map(|b| format!("{b:02x}")).collect::<String>();
    for event in step.events_from(&who("game")) {
        let (topics, data) = event.serialized_event.split_at(32 * event.num_topics as usize);
        rows += &format!("event {} {}\n", hex(topics), hex(data));
    }
    for (n, life) in arena.lives.iter().enumerate() {
        let leaving = life.leaving.map_or("stays".to_string(), |ms| (ms / 20 * 20).to_string());
        rows += &format!("player {n} {} {} {leaving}\n", if n == 1 { 300 % 256 } else { 0 }, life.safe.div_ceil(100) * 100);
    }
    for p in &arena.pieces {
        rows += &format!("piece {} {} {} {} {}\n", p.id, p.at.x, p.at.y, p.worth / 100 * 100, p.apart == 0);
    }
    for p in arena.pieces.iter().filter(|p| p.lunges > 0) {
        rows += &format!("lunge {} {} {} {}\n", p.id, p.lunge.x, p.lunge.y, p.lunges / 2 * 2);
    }
    for v in &arena.viruses {
        rows += &format!("virus {} {} {}\n", v.at.x, v.at.y, v.hits);
    }
    for shot in &arena.shots {
        rows += &format!("shot {} {} {} {} {}\n", shot.from.x, shot.from.y, shot.way.x, shot.way.y, shot.left / 2 * 2);
    }
    for (n, dot) in dots.iter().enumerate().filter(|(n, dot)| before.1[*n] != **dot) {
        rows += &format!("dot {n} {} {} {}\n", dot.at.x, dot.at.y, dot.worth / 100 * 100);
    }
    for kind in ["piece", "lunge", "virus", "shot", "dot"] {
        assert!(rows.contains(&format!("\n{kind} ")), "there is no {kind} to read");
    }
    assert!(rows.matches("event").count() > 1, "it fits in one part");
    let file = concat!(env!("CARGO_MANIFEST_DIR"), "/tests/told.txt");
    if std::env::var("ROWS").is_ok() {
        std::fs::write(file, &rows).unwrap();
    }
    assert_eq!(rows, std::fs::read_to_string(file).unwrap());
}

#[test]
fn the_contract_holds_what_its_books_say_through_whole_rounds() {
    // Each time is another arena.
    let runs = [0, 1, 2, 3, 4].map(|n| std::thread::spawn(move || whole_rounds(START + n)));
    let mut all = [0; 4];
    for run in runs {
        let seen = run.join().unwrap();
        all = std::array::from_fn(|i| all[i] + seen[i]);
    }
    let [paid, rounds, told, grown] = all;
    assert!(paid > 100 && rounds > 20, "{paid} paid in {rounds} rounds");
    assert!(told > 100 && grown > 20, "{told} told, {grown} of them worth more than they came with");
}

/// How many were paid, how many rounds began or ended, how often all was named, and how many had grown then.
fn whole_rounds(second: u64) -> [usize; 4] {
    let s = Session::new_at(second).opened(&NAMES);
    s.fill_purse(SEATS as u64 + 2, "house");
    let mut dice = Dice(11);
    let mut wishes = [Wish::default(); SEATS];
    let (mut calls, mut paid, mut rounds) = (0, 0, 0);
    let mut last = Record::default();
    let (mut stepped, mut told, mut grown) = (None, 0, 0);
    for step in 0..450 {
        // Short rounds.
        if step % 150 == 100 {
            s.put(|_, clock, _| clock.ends = clock.ends.min(clock.at + 100));
        }
        if dice.roll(20) == 0 {
            let amount = 1 + dice.roll(2 * STAKE);
            s.run("house", move || game().give(amount)).assert_success();
            s.pass(5);
        }
        // Not all in every step, as each is a call of its own.
        for _ in 0..2 {
            let n = dice.roll(SEATS as u64) as usize;
            let (name, seat) = (NAMES[n], n as u32);
            if s.sitters()[n].is_none() {
                wishes[n] = Wish::default();
                s.enter(name, seat).assert_success();
            } else {
                let wish = &mut wishes[n];
                wish.aim = Spot { x: dice.roll(9000) as i32 - 4500, y: dice.roll(9000) as i32 - 4500 };
                wish.splits += (dice.roll(8) == 0) as u32;
                wish.shots += (dice.roll(4) == 0) as u32;
                wish.leaves = dice.roll(30) == 0;
                calls += 1;
                s.steer(name, seat, calls, *wish).assert_success();
            }
        }
        let ran = s.tick();
        ran.assert_success();
        let outs = Session::outs(&ran);
        paid += outs.iter().filter(|o| o.why != Why::Eaten).count();
        // `tick` ends a millisecond after its step.
        let second = (s.now.get() / 1_000_000 - 1) / 1000;
        if stepped.replace(second).is_some_and(|last| last != second) || outs.iter().any(|o| o.why != Why::Back) {
            s.assert_kept();
            told += 1;
            grown += NAMES.iter().filter(|name| s.kept_for(name) > STAKE as i128).count();
        }
        rounds += ran.filter_events::<RoundEvent>(&who("game")).len();
        for record in s.records(&ran) {
            record.assert_follows(&last);
            assert_eq!(record.left, s.books().arena + s.books().dots);
            last = record;
        }
        s.assert_whole();
    }
    let worth = s.books().arena + s.books().dots + s.books().waiting + s.books().owed;
    let before = NAMES.iter().map(|name| s.held(name)).sum::<i128>() + s.held("house");
    let released = s.release();
    released.assert_success();
    s.pass(10);
    // The third was over already.
    assert_eq!((last.number, s.records(&released)), (3, vec![]));
    assert_eq!(s.books(), Books { arena: 0, dots: 0, waiting: 0, owed: 0 });
    assert_eq!(s.held("game"), 0);
    assert_eq!(NAMES.iter().map(|name| s.held(name)).sum::<i128>() + s.held("house"), before + worth as i128);
    [paid, rounds, told, grown]
}

#[test]
fn a_stake_becomes_a_cell_and_comes_back_three_seconds_after_the_wish() {
    let s = Session::open(&["ann", "bob"]);
    s.enter("ann", 3).assert_success();
    assert_eq!(s.held("ann"), PURSE - STAKE as i128);
    assert_eq!(s.books().waiting, STAKE);
    s.tick();
    assert_eq!(s.sitters()[3].unwrap().is_in, true);
    assert_eq!(s.books().waiting, 0);
    s.steer("ann", 3, 1, Wish { leaves: true, ..aim(0, 0) });
    let start = s.now.get();
    let out = s.tick_to_out();
    let took = (s.now.get() - start) / 1_000_000;
    assert!((LEAVE_MS as u64..LEAVE_MS as u64 + 3 * BEAT_MS as u64).contains(&took), "{took}");
    assert_eq!((out.seat, out.why), (3, Why::Left));
    s.tick();
    assert_eq!(s.held("ann"), PURSE - STAKE as i128 + out.worth as i128);
    assert_eq!(s.standings(), vec![Winner { player: who("ann"), worth: (out.worth / CENT) as u32 }]);
    s.assert_whole();
}

#[test]
fn what_the_house_gives_comes_up_as_dots() {
    let s = Session::open(&["ann", "house"]);
    fails(s.run("house", || game().give(0)), OutgrowError::BadState);
    fails(s.run("house", || game().give(MOST_GIVEN + 1)), OutgrowError::BadState);
    fails(s.run("ann", || game().give(STAKE)), OutgrowError::NotAllowed);
    s.run("house", || game().give(6 * STAKE)).assert_success();
    s.pass(10);
    assert_eq!((s.held("house"), s.books().waiting), (PURSE - 6 * STAKE as i128, 6 * STAKE));
    s.assert_whole();
    s.enter("ann", 0).assert_success();
    for _ in 0..30 {
        s.tick();
        s.assert_whole();
    }
    assert_eq!(s.books().waiting, 0);
    assert!(s.books().dots >= 20 * DOT);
}

#[test]
fn a_gift_that_nobody_played_for_goes_back() {
    let s = Session::open(&["house"]);
    s.run("house", || game().give(STAKE)).assert_success();
    s.pass(10);
    s.release().assert_success();
    s.pass(10);
    assert_eq!((s.held("house"), s.held("game")), (PURSE, 0));
}

/// Whoever is there at the end may get many times their cell, and is ranked by the cell alone.
#[test]
fn a_room_that_goes_home_pays_all_it_holds_and_ranks_the_cells_alone() {
    for others in [&["bob", "cat"][..], &[]] {
        let s = Session::open(&["ann", "bob", "cat", "dan", "house"]);
        s.run("house", || game().give(6 * STAKE)).assert_success();
        s.pass(10);
        s.enter("ann", 0).assert_success();
        for (n, name) in others.iter().enumerate() {
            s.enter(name, n as u32 + 1).assert_success();
        }
        for _ in 0..30 {
            s.tick();
        }
        // Not all worth the same.
        s.put(|arena, _, _| {
            let gone = arena.pieces[0].worth / 5;
            arena.pieces[0].worth -= gone;
            arena.pool += gone;
        });
        s.put(|_, clock, _| clock.ends = clock.at + SHUT_MS);
        s.enter("dan", 9).assert_success();
        s.assert_whole();
        let cells = std::sync::Arc::new(std::sync::Mutex::new(vec![0; SEATS]));
        let to = cells.clone();
        s.put(move |arena, _, _| arena.pieces.iter().for_each(|p| to.lock().unwrap()[p.id as usize / 8] += p.worth as u64));
        let (cells, holds, house) = (cells.lock().unwrap().clone(), s.held("game"), s.held("house"));
        let lies = holds as u64 - STAKE - cells.iter().sum::<u64>();
        assert!(lies > 5 * STAKE);

        let released = s.release();
        released.assert_success();
        s.pass(10);
        let outs = Session::outs(&released);
        let paid: u64 = outs.iter().map(|o| o.worth).sum();
        assert_eq!((s.held("game"), paid as i128 + s.held("house") - house), (0, holds));
        assert!(s.held("house") - house < others.len() as i128 + 1, "no more than cannot be shared evenly");
        let mut best: Vec<Winner> = Vec::new();
        for out in outs.iter().filter(|o| o.why == Why::Over) {
            let own = cells[out.seat as usize];
            assert_eq!(out.worth, own + (lies as u128 * own as u128 / cells.iter().sum::<u64>() as u128) as u64);
            assert!(out.worth > 2 * own);
            best.push(Winner { player: who(["ann", "bob", "cat"][out.seat as usize]), worth: (own / CENT) as u32 });
        }
        assert_eq!(best.len(), others.len() + 1);
        best.sort_by_key(|w| std::cmp::Reverse(w.worth));
        assert_eq!(s.standings(), best);
        assert_eq!(s.held("dan"), PURSE, "whoever only waited gets their stake");
    }
}

#[test]
fn what_lies_about_with_nobody_there_goes_to_the_house() {
    let s = Session::open(&["ann", "bob"]);
    s.enter("ann", 0);
    s.tick();
    s.steer("ann", 0, 1, Wish { leaves: true, ..aim(0, 0) });
    s.tick_to_out();
    s.put(|_, clock, _| clock.ends = clock.at + SHUT_MS);
    s.tick();
    let (ann, books) = (s.held("ann"), s.books());
    s.enter("bob", 1).assert_success();
    let released = s.release();
    released.assert_success();
    s.pass(10);
    assert_eq!((s.held("ann"), s.held("bob")), (ann, PURSE), "whoever only waited gets their stake and no more");
    assert_eq!((s.held("house"), s.held("game")), ((books.arena + books.dots) as i128, 0));
    assert_eq!(Session::outs(&released), [Out { seat: 1, why: Why::Back, by: 0, worth: STAKE }]);
}

/// Both are in one block, so that neither sees the other.
#[test]
fn no_money_comes_into_a_room_that_goes_home_or_falls_asleep_in_the_same_block() {
    type Call = fn(&Session) -> TransactResult;
    let enters: Call = |s| s.run("bob", || game().enter(1));
    let gives: Call = |s| s.run("house", || game().give(STAKE));
    let goes_home: Call = |s| s.release();
    let falls_asleep: Call = |s| s.run("operator", || FlybyTasksClient::new(&who("tasks")).run(&who("game"), ROOM));
    for comes in [enters, gives] {
        for goes in [goes_home, falls_asleep] {
            for is_first in [true, false] {
                let s = Session::open(&["ann", "bob", "house"]);
                // A timer with nobody there, whose next step is its last.
                s.run("ann", || game().wake()).assert_success();
                s.pass(BEAT_MS as u64);
                let both = if is_first { [comes(&s), goes(&s)] } else { [goes(&s), comes(&s)] };
                assert_eq!(both.each_ref().map(|ran| ran.is_success()), [true, false]);
                s.pass(BEAT_MS as u64);
                s.assert_whole();
                // Whoever lost tries again, as the gateway does for them.
                let again = if is_first { goes(&s) } else { comes(&s) };
                s.pass(BEAT_MS as u64);
                if s.held("game") > 0 {
                    s.run("operator", || FlybyTasksClient::new(&who("tasks")).run(&who("game"), ROOM));
                    s.pass(1);
                }
                let sitter = s.sitters()[1];
                assert!(sitter.is_none_or(|s| s.is_in), "a stake waits with no timer: {:?}", again.exec_result());
                s.assert_whole();
                s.release();
                s.pass(10);
                assert_eq!(s.held("game"), 0);
            }
        }
    }
}

#[test]
fn whoever_changes_their_mind_stays() {
    let s = Session::open(&["ann"]);
    s.enter("ann", 0);
    s.tick();
    s.steer("ann", 0, 1, Wish { leaves: true, ..aim(0, 0) });
    for _ in 0..40 {
        s.tick();
    }
    s.steer("ann", 0, 2, aim(0, 0));
    for _ in 0..80 {
        assert!(Session::outs(&s.tick()).is_empty());
    }
}

#[test]
fn whoever_falls_silent_is_paid_after_fifteen_seconds() {
    let s = Session::open(&["ann"]);
    s.enter("ann", 0);
    let start = s.now.get();
    let out = s.tick_to_out();
    let took = (s.now.get() - start) / 1_000_000;
    assert_eq!(out.why, Why::Left);
    assert!((15_000..15_300).contains(&took), "{took}");
    s.tick();
    assert_eq!(s.held("ann"), PURSE - STAKE as i128 + out.worth as i128);
}

#[test]
fn silence_ends_nobodys_first_seconds() {
    let s = Session::open(&["ann", "bob"]);
    s.enter("ann", 0);
    s.enter("bob", 1);
    s.tick();
    let start = s.now.get();
    // Ann sits on bob, who says nothing, and nothing goes on for a while, as when the gateway starts again.
    face(&s, 60_000_000, 30_000_000);
    s.put(|arena, _, _| arena.lives[1].safe = SAFE_MS);
    s.pass(SILENT_MS);
    let mut out = None;
    while out.is_none() {
        let life = s.sitters()[0].unwrap().life;
        s.steer_in(life, "ann", 0, ((s.now.get() - start) / 1_000_000) as u32, aim(0, 0)).assert_success();
        out = Session::outs(&s.tick()).first().copied();
    }
    let out = out.unwrap();
    assert_eq!((out.seat, out.why), (1, Why::Left));
}

#[test]
fn whoever_is_in_an_arena_that_stopped_can_go_without_a_step() {
    let s = Session::open(&["ann", "bob", "cat", "dan"]);
    let leaves = |name: &str| {
        let left = s.run(name, || game().leave());
        s.pass(5);
        left
    };
    s.enter("ann", 0);
    s.enter("bob", 1);
    s.tick();
    face(&s, 60_000_000, 20_000_000);
    s.put(|arena, clock, _| {
        arena.lives[1].safe = SAFE_MS;
        clock.ends = clock.at + SHUT_MS;
    });
    s.enter("cat", 2).assert_success();
    s.tick();
    fails(leaves("ann"), OutgrowError::NotStopped);
    s.pass(STOPPED_MS - 100);
    fails(leaves("ann"), OutgrowError::NotStopped);
    s.pass(100);
    fails(leaves("dan"), OutgrowError::NotAllowed);
    // Two in one block do not see each other, so one of them is sent again.
    let both = [s.run("ann", || game().leave()), s.run("cat", || game().leave())];
    s.pass(5);
    assert_eq!(both.each_ref().map(|ran| ran.is_success()), [true, false]);
    let [out] = Session::outs(&both[0])[..] else { panic!() };
    assert_eq!((out.seat, out.why), (0, Why::Left));
    assert!(out.worth > 59_000_000);
    assert_eq!(s.held("ann"), PURSE - STAKE as i128 + out.worth as i128);
    assert_eq!(s.standings(), [Winner { player: who("ann"), worth: (out.worth / CENT) as u32 }]);
    assert_eq!(s.end_of("ann").map(|end| end.out), Some(out));
    fails(leaves("ann"), OutgrowError::NotAllowed);
    s.assert_whole();
    leaves("cat").assert_success();
    assert_eq!(s.held("cat"), PURSE, "a stake that waits comes back whole");
    s.assert_whole();
    // Then it goes on, for whoever stayed.
    s.enter("dan", 2).assert_success();
    s.tick();
    assert!(s.sitters()[1].is_some_and(|s| s.is_in) && s.sitters()[0].is_none());
    fails(leaves("bob"), OutgrowError::NotStopped);
    s.assert_whole();
}

#[test]
fn a_timer_that_was_given_up_is_started_again_and_one_that_runs_is_left_alone() {
    let s = Session::open(&["ann"]);
    s.enter("ann", 0);
    s.tick();
    let due = || s.run("anyone", || FlybyTasksClient::new(&who("tasks")).task(&who("game"), ROOM)).assert_return_as::<Option<Task>>().unwrap().due;
    let was = due();
    for (after, is_new) in [(STOPPED_MS - 100, false), (300, true)] {
        s.pass(after);
        s.run("bob", || game().wake()).assert_success();
        s.pass(5);
        assert_eq!(*due() > *was, is_new);
    }
}

#[test]
fn whoever_is_eaten_is_told_of_all_they_lost_in_that_step() {
    let s = Session::open(&["ann", "bob"]);
    s.enter("ann", 0);
    s.enter("bob", 1);
    s.tick();
    face(&s, 60_000_000, 9_000_000);
    s.put(|arena, _, _| {
        let piece = arena.pieces[1];
        arena.pieces.push(Piece { id: piece.id + 1, worth: 4_000_000, at: Spot { x: -80, y: 0 }, apart: 9000, ..piece });
        arena.pool -= 4_000_000;
    });
    let out = s.tick_to_out();
    assert_eq!((out.why, out.worth), (Why::Eaten, 13_000_000));
    s.assert_whole();
}

#[test]
fn the_bigger_eats_the_smaller_and_has_all_of_its_money() {
    let s = Session::open(&["ann", "bob"]);
    s.enter("ann", 0);
    s.enter("bob", 1);
    s.tick();
    // Not quite a quarter bigger is not enough.
    face(&s, 40_000_000, 33_000_000);
    assert!(Session::outs(&s.tick()).is_empty());
    face(&s, 40_000_000, 32_000_000);
    let out = s.tick_to_out();
    assert_eq!((out.seat, out.why, out.by), (1, Why::Eaten, 0));
    s.assert_whole();
    let held = s.held("bob");
    s.tick();
    assert_eq!(s.held("bob"), held, "nothing is owed to whoever was eaten");
    s.enter("bob", 1).assert_success();
}

#[test]
fn nobody_eats_whoever_just_came_nor_is_eaten_by_them() {
    let s = Session::open(&["ann", "bob"]);
    s.enter("ann", 0);
    s.enter("bob", 1);
    s.tick();
    for safe in [0, 1] {
        face(&s, 60_000_000, 20_000_000);
        s.put(move |arena, _, _| arena.lives[safe].safe = SAFE_MS);
        assert!(Session::outs(&s.tick()).is_empty());
    }
}

#[test]
fn whoever_just_came_is_left_in_peace_until_they_act() {
    let quiet = Wish::default();
    for (wish, is_safe) in [(quiet, true), (aim(900, 0), true), (Wish { splits: 1, ..quiet }, false), (Wish { shots: 1, ..quiet }, false), (Wish { leaves: true, ..quiet }, false)] {
        let mut arena = Arena::new(1);
        let mut ground = Ground::new(vec![Dot::default(); DOTS]);
        arena.enter(0, ARENA);
        let mut wishes = [Wish::default(); SEATS];
        wishes[0] = wish;
        arena.step(&mut ground, &wishes, 50, ARENA);
        assert_eq!(arena.lives[0].safe, if is_safe { SAFE_MS - 50 } else { 0 }, "{wish:?}");
    }
}

#[test]
fn whoever_comes_begins_far_from_those_who_could_eat_them() {
    for seed in 0..200 {
        let mut arena = Arena::new(seed);
        for (id, x) in [(0, 15_000), (8, -4000)] {
            arena.pieces.push(Piece { id, worth: 6 * STAKE, at: Spot { x, y: 0 }, ..Piece::default() });
        }
        // Somebody small does not matter.
        arena.pieces.push(Piece { id: 16, worth: LEAST, at: Spot { x: -18_000, y: 0 }, ..Piece::default() });
        arena.enter(5, ARENA);
        let new = arena.pieces.last().unwrap().at;
        let near = arena.pieces[..2].iter().map(|p| ((p.at.x - new.x) as f64).hypot((p.at.y - new.y) as f64)).fold(f64::MAX, f64::min);
        assert!(near > 700.0 * 16.0, "seed {seed}: {near}");
    }
}

#[test]
fn only_its_player_steers_a_seat_and_an_old_call_changes_nothing() {
    let s = Session::open(&["ann", "bob"]);
    s.enter("ann", 0);
    fails(s.steer("bob", 0, 1, aim(0, 0)), OutgrowError::NotAllowed);
    fails(s.enter("bob", 0), OutgrowError::SeatTaken);
    fails(s.enter("bob", SEATS as u32), OutgrowError::SeatTaken);
    fails(s.enter("ann", 1), OutgrowError::AlreadyIn);
    s.tick();
    fails(s.enter("ann", 1), OutgrowError::AlreadyIn);
    s.steer("ann", 0, 5, aim(0, 0)).assert_success();
    s.steer("ann", 0, 4, Wish { leaves: true, splits: 9, ..aim(0, 0) }).assert_success();
    s.tick();
    let arena = |s: &Session| s.books().arena;
    let before = arena(&s);
    for _ in 0..70 {
        s.tick();
    }
    assert!(s.sitters()[0].is_some() && arena(&s) <= before + SCATTER);
}

#[test]
fn a_far_pointer_makes_nobody_faster() {
    let far = |x: i32| {
        let s = Session::open(&["ann"]);
        s.enter("ann", 0);
        s.tick();
        s.put(|arena, _, _| {
            arena.pieces[0].at = Spot::default();
            arena.viruses.clear();
        });
        s.steer("ann", 0, 1, aim(x, 0)).assert_success();
        let at = std::rc::Rc::new(std::cell::Cell::new(0));
        s.tick();
        let ran = s.run("game", || {
            let game = thruput_sdk::storage::contract_state_root::<Outgrow>();
            game.look().pieces[0].at.x
        });
        at.set(ran.assert_return_as::<i32>());
        at.get()
    };
    assert_eq!(far(FAR), far(i32::MAX));
    assert!(far(FAR) <= speed(radius(STAKE - SCATTER)) * 60 / 1000);
}

#[test]
fn a_round_ends_by_itself_and_pays_everyone() {
    let s = Session::open(&["ann", "bob", "cat"]);
    for (n, name) in ["ann", "bob"].into_iter().enumerate() {
        s.enter(name, n as u32);
    }
    s.tick();
    face(&s, 60_000_000, 30_000_000);
    s.put(|arena, clock, _| {
        arena.pieces[1].at.x = 9000;
        clock.ends = clock.at + SHUT_MS;
    });
    // Too late for this round.
    s.enter("cat", 2).assert_success();
    s.tick();
    assert_eq!(s.sitters()[2].unwrap().is_in, false);
    s.put(|_, clock, _| clock.ends = clock.at + 1);
    let last = s.tick();
    let mut outs = Session::outs(&last);
    outs.sort_by_key(|o| o.seat);
    assert_eq!(outs.iter().map(|o| (o.seat, o.why)).collect::<Vec<_>>(), [(0, Why::Over), (1, Why::Over)]);
    let winner = last.filter_events::<RoundEvent>(&who("game"))[0].payload().winner.clone().unwrap();
    assert_eq!((winner.player, winner.worth), (who("ann"), (outs[0].worth / CENT) as u32));
    s.assert_whole();
    s.tick();
    s.tick();
    s.assert_whole();
    assert_eq!(s.held("ann"), PURSE - STAKE as i128 + outs[0].worth as i128);
    assert_eq!(s.held("bob"), PURSE - STAKE as i128 + outs[1].worth as i128);
    assert_eq!((s.round().0, s.round().2), (1, true));
    s.pass(REST_MS);
    s.tick();
    assert_eq!((s.round().0, s.round().2), (2, false));
    assert!(s.sitters()[2].unwrap().is_in);
    // What lay about is in the new round.
    assert!(s.books().arena + s.books().dots > STAKE);
}

/// Ann is alone, and says that she wants out.
fn alone(s: &Session) {
    s.enter("ann", 0).assert_success();
    s.tick().assert_success();
    s.steer("ann", 0, 1, Wish { leaves: true, ..aim(0, 0) }).assert_success();
}

impl Session {
    /// Ticks until a round ends, and gives what Stellar is told of it.
    fn tick_to_record(&self) -> Record {
        for _ in 0..400 {
            if let [record] = self.records(&self.tick())[..] {
                return record;
            }
        }
        panic!("no round ended");
    }
}

#[test]
fn a_round_ends_once_when_the_last_one_gets_out_of_it() {
    let s = Session::open(&["ann", "bob"]);
    alone(&s);
    let (_, ends, _) = s.round();
    let first = s.tick_to_record();
    first.assert_follows(&Record::default());
    assert_eq!((first.entries, first.paid, first.paid), (1, first.best, STAKE - first.left));
    assert!(first.ended < ends / 1000);
    s.tick();
    s.assert_whole();
    // Its time runs out with nobody there, and whoever wakes the timer ends nothing twice.
    s.pass(ROUND_MS);
    s.run("bob", || game().wake()).assert_success();
    let late = s.tick();
    assert_eq!(late.filter_events::<RoundEvent>(&who("game")).len(), 1);
    assert_eq!(s.records(&late), []);
    s.pass(REST_MS);
    alone(&s);
    s.tick_to_record().assert_follows(&first);
}

/// It is counted as if it had never come.
#[test]
fn a_stake_that_was_given_back_is_in_no_record() {
    let s = Session::open(&["ann", "bob"]);
    alone(&s);
    s.put(|_, clock, _| clock.ends = clock.at + SHUT_MS);
    s.enter("bob", 1).assert_success();
    s.steer("bob", 1, 1, Wish { leaves: true, ..aim(0, 0) }).assert_success();
    assert_eq!(s.tick_to_out().why, Why::Back);
    let record = s.tick_to_record();
    record.assert_follows(&Record::default());
    assert_eq!(record.entries, 1);
}

#[test]
fn a_session_that_stood_still_tells_of_the_round_that_ended_meanwhile() {
    let s = Session::open(&["ann", "bob"]);
    s.enter("ann", 0).assert_success();
    s.tick();
    s.put(|_, clock, _| clock.ends = clock.at + SHUT_MS);
    s.enter("bob", 1).assert_success();
    let (_, ends, _) = s.round();
    s.pass(ROUND_MS);
    // One step ends the round and begins the next, with whoever waited for it.
    let step = s.tick();
    let [record] = s.records(&step)[..] else { panic!() };
    record.assert_follows(&Record::default());
    assert_eq!((record.entries, record.ended), (1, ends / 1000));
    assert_eq!(s.round().0, 2);
    let released = s.release();
    s.pass(10);
    let [second] = s.records(&released)[..] else { panic!() };
    second.assert_follows(&record);
}

#[test]
fn whoever_leaves_a_stopped_arena_last_ends_the_round() {
    let s = Session::open(&["ann", "bob"]);
    s.enter("ann", 0).assert_success();
    s.enter("bob", 1).assert_success();
    s.tick();
    s.pass(STOPPED_MS + 10);
    // Neither sees the other in one block, so nobody ends it there.
    let both = [s.run("ann", || game().leave()), s.run("bob", || game().leave())];
    s.pass(5);
    assert_eq!(both.each_ref().map(|ran| ran.is_success()), [true, false]);
    assert_eq!(s.records(&both[0]), []);
    let last = s.run("bob", || game().leave());
    s.pass(5);
    let [record] = s.records(&last)[..] else { panic!() };
    record.assert_follows(&Record::default());
    assert_eq!((record.entries, record.left), (2, s.books().arena + s.books().dots));
    s.assert_whole();
}

#[test]
fn a_round_that_ends_as_the_room_goes_home_is_told_once_and_the_next_room_goes_on() {
    let steps: fn(&Session) -> TransactResult = |s| s.run("operator", || FlybyTasksClient::new(&who("tasks")).run(&who("game"), ROOM));
    for is_first in [true, false] {
        let s = Session::open(&["ann", "bob", "house"]);
        s.run("house", || game().give(6 * STAKE)).assert_success();
        s.pass(10);
        s.enter("ann", 0).assert_success();
        s.tick();
        s.put(|_, clock, _| clock.ends = clock.at + 10);
        s.enter("bob", 1).assert_success();
        s.pass(BEAT_MS as u64);
        let both = if is_first { [steps(&s), s.release()] } else { [s.release(), steps(&s)] };
        s.pass(10);
        assert_eq!(both.each_ref().map(|ran| ran.is_success()), [true, false]);
        let [record] = s.records(&both[0])[..] else { panic!() };
        record.assert_follows(&Record::default());
        assert_eq!((record.entries, record.given), (1, 6 * STAKE));
        if is_first {
            // It comes again, and has nothing more to tell.
            let again = s.release();
            again.assert_success();
            s.pass(10);
            assert_eq!(s.records(&again), []);
        }
        assert_eq!((s.held("game"), s.held("bob")), (0, PURSE));
        // The room may come back to the same game, and what the house got meanwhile is in the next record.
        let state: Vec<u8> = s.standings().iter().flat_map(|w| [w.player.as_slice(), &w.worth.to_be_bytes()].concat()).collect();
        s.receive_as(5, HOME, &state).assert_success();
        s.pass(REST_MS);
        s.enter("bob", 1).assert_success();
        s.pass(BEAT_MS as u64);
        s.run("operator", || FlybyTasksClient::new(&who("tasks")).run(&who("game"), 5)).assert_success();
        s.pass(1);
        let released = s.run("operator", || FlybyAppClient::new(&who("game")).flyby_release(5));
        released.assert_success();
        let [next] = s.records(&released)[..] else { panic!() };
        next.assert_follows(&record);
        assert_eq!(next.left, 0);
    }
}

/// Stellar refuses a round that does not begin with what the one before left, so nothing may move the money in between.
#[test]
fn what_the_house_gets_between_two_rounds_and_a_round_without_anybody_leave_the_records_whole() {
    let s = Session::open(&["ann", "bob", "house"]);
    s.run("house", || game().give(6 * STAKE)).assert_success();
    s.pass(10);
    alone(&s);
    let first = s.tick_to_record();
    first.assert_follows(&Record::default());
    assert!(first.left > 6 * STAKE);
    // More comes to the ground that no step has taken yet, and the room goes home with nobody in it.
    s.run("house", || game().give(STAKE)).assert_success();
    s.pass(10);
    let released = s.release();
    released.assert_success();
    s.pass(10);
    assert_eq!((s.records(&released), s.held("game")), (vec![], 0));
    let state: Vec<u8> = s.standings().iter().flat_map(|w| [w.player.as_slice(), &w.worth.to_be_bytes()].concat()).collect();
    s.receive_as(5, HOME, &state).assert_success();
    let step = || {
        s.pass(BEAT_MS as u64);
        let ran = s.run("operator", || FlybyTasksClient::new(&who("tasks")).run(&who("game"), 5));
        ran.assert_success();
        s.pass(1);
        ran
    };
    // Bob asks for his stake back before the second round's first step.
    s.pass(REST_MS);
    s.enter("bob", 1).assert_success();
    s.steer("bob", 1, 1, Wish { leaves: true, ..aim(0, 0) }).assert_success();
    assert_eq!(s.records(&step()), []);
    assert_eq!((s.round().0, s.sitters()[1].is_none()), (2, true));
    s.pass(ROUND_MS + REST_MS);
    s.enter("ann", 0).assert_success();
    step();
    s.steer("ann", 0, 1, Wish { leaves: true, ..aim(0, 0) }).assert_success();
    let third = (0..400).find_map(|_| s.records(&step()).pop()).expect("the round ends");
    third.assert_continues(&first);
    assert_eq!((third.number, third.entries, third.given), (3, 1, STAKE));
    assert_eq!(third.paid, first.left + STAKE + third.best);
}

#[test]
fn a_stake_that_waits_can_be_taken_back() {
    let s = Session::open(&["ann", "bob"]);
    s.enter("ann", 0);
    s.tick();
    s.put(|_, clock, _| clock.ends = clock.at + SHUT_MS);
    s.enter("bob", 1);
    s.tick();
    s.steer("bob", 1, 1, Wish { leaves: true, ..aim(0, 0) }).assert_success();
    // Everyone is told, or the seat would seem taken.
    let out = s.tick_to_out();
    assert_eq!(out, Out { seat: 1, why: Why::Back, by: 0, worth: STAKE });
    assert_eq!(s.end_of("bob").map(|end| end.out), Some(out));
    assert!(s.standings().is_empty(), "nobody won anything with it");
    s.tick();
    assert_eq!(s.held("bob"), PURSE);
    assert!(s.sitters()[1].is_none());
    s.assert_whole();
}

/// Forty come and go as fast as they can, ten at a time, while six play.
#[test]
fn however_many_come_and_go_every_step_works_and_everyone_is_paid() {
    let players = &NAMES[..6];
    let others: Vec<&'static str> = (0..40).map(|n| &*format!("other {n}").leak()).collect();
    let s = Session::open(&[players, &others].concat());
    for (n, name) in players.iter().enumerate() {
        s.enter(name, n as u32).assert_success();
    }
    s.tick().assert_success();
    let (mut most, mut refused) = (0, 0);
    for round in 1..=80 {
        // The round ends amid all this, and then those who wait go on.
        if round == 40 {
            s.put(|_, clock, _| clock.ends = clock.at + 10);
        }
        for (n, name) in others[round % 4 * 10..][..10].iter().enumerate() {
            let seat = (n + players.len()) as u32;
            let entered = s.enter(name, seat);
            if entered.is_success() {
                s.steer(name, seat, 1, Wish { leaves: true, ..Wish::default() }).assert_success();
            } else {
                fails(entered, OutgrowError::SeatTaken);
                refused += 1;
            }
        }
        let ran = s.tick();
        ran.assert_success();
        assert!(round != 40 || Session::outs(&ran).iter().filter(|out| out.why == Why::Over).count() == players.len());
        most = most.max(s.queue().len());
        s.assert_whole();
    }
    assert!(refused > 0 && (CROWD..CROWD + SEATS).contains(&most), "{refused} refused, {most} to be paid at most");
    while !s.queue().is_empty() {
        s.tick().assert_success();
    }
    assert_eq!(s.books().owed, 0);
    assert!(others.iter().all(|name| s.held(name) == PURSE));
    s.enter("ann", 0).assert_success();
}

#[test]
fn whoever_got_out_first_is_paid_first_and_nobody_twice() {
    let s = Session::open(&NAMES);
    s.enter("pat", 15).assert_success();
    s.tick();
    s.put(|_, clock, _| clock.ends = clock.at + SHUT_MS);
    let (early, late) = NAMES[..8].split_at(4);
    let paid = |names: &[&'static str]| names.iter().all(|name| s.held(name) == PURSE);
    for (n, name) in NAMES[..8].iter().enumerate() {
        s.enter(name, n as u32).assert_success();
        s.steer(name, n as u32, 1, Wish { leaves: true, ..Wish::default() }).assert_success();
    }
    s.tick();
    assert!(paid(early) && late.iter().all(|name| s.held(name) == PURSE - STAKE as i128));
    // Eve has her money at once, and is out of the queue.
    s.run("pat", || game().collect(&who("eve"))).assert_success();
    s.pass(5);
    assert_eq!((s.held("eve"), s.queue()), (PURSE, late[1..].iter().map(|name| who(name)).collect()));
    // Fay comes again and goes before she is paid.
    s.enter("fay", 0).assert_success();
    s.steer("fay", 0, 1, Wish { leaves: true, ..Wish::default() }).assert_success();
    // In an arena that has stopped, whoever goes is paid at once, however many were before them.
    s.pass(STOPPED_MS);
    s.run("pat", || game().leave()).assert_success();
    s.pass(5);
    assert!(s.held("pat") > PURSE - STAKE as i128 && s.queue().len() == 3);
    s.run("fay", || game().leave()).assert_success();
    s.pass(5);
    assert_eq!((s.held("fay"), s.queue()), (PURSE, late[2..].iter().map(|name| who(name)).collect()));
    s.assert_whole();
    s.tick();
    assert!(paid(late) && s.queue().is_empty());
    s.assert_whole();
}

#[test]
fn a_stake_that_waits_is_not_given_back_for_silence() {
    let s = Session::open(&["ann", "bob"]);
    s.enter("ann", 0);
    s.tick();
    s.put(|_, clock, _| clock.ends = clock.at + SHUT_MS);
    s.enter("bob", 1);
    let (round, ends, _) = s.round();
    let mut call = 0;
    while s.round().0 == round {
        if !s.round().2 && call < 100 {
            call += 1;
            s.steer("ann", 0, call, aim(0, 0)).assert_success();
        }
        for _ in 0..10 {
            assert!(Session::outs(&s.tick()).iter().all(|out| out.seat == 0), "bob's stake went back");
        }
    }
    let began = s.now.get();
    assert!(began / 1_000_000 >= ends + REST_MS, "it waited for all of {SHUT_MS} ms and the rest");
    assert!(s.sitters()[1].unwrap().is_in);
    // Only from then on is it silence.
    let out = s.tick_to_out();
    let took = (s.now.get() - began) / 1_000_000;
    assert!(out.seat == 1 && (14_000..15_300).contains(&took), "{out:?} after {took}");
}

#[test]
fn how_a_life_ended_can_be_asked_later() {
    let s = Session::open(&["ann", "bob"]);
    assert_eq!(s.end_of("bob"), None);
    s.enter("ann", 0);
    s.enter("bob", 1);
    s.tick();
    face(&s, 40_000_000, 32_000_000);
    let out = s.tick_to_out();
    assert_eq!(s.end_of("bob"), Some(End { life: 1, out, eater: Some(who("ann")) }));
    s.steer("ann", 0, 1, Wish { leaves: true, ..aim(0, 0) });
    let out = s.tick_to_out();
    assert_eq!((out.why, s.end_of("ann")), (Why::Left, Some(End { life: 1, out, eater: None })));
}

#[test]
fn a_call_from_the_last_life_changes_nothing() {
    let s = Session::open(&["ann"]);
    s.enter("ann", 0);
    s.tick();
    s.steer("ann", 0, 1, Wish { leaves: true, ..aim(0, 0) });
    s.tick_to_out();
    s.enter("ann", 0).assert_success();
    s.tick();
    s.steer_in(1, "ann", 0, 9, Wish { leaves: true, splits: 9, ..aim(0, 0) }).assert_success();
    let seat: Seat = s.run("anyone", || game().seat_of(0)).assert_return_as::<Option<Seat>>().unwrap();
    assert_eq!((seat.life, seat.call, seat.splits, seat.leaves), (2, 0, 0, false));
    s.steer_in(2, "ann", 0, 1, aim(0, 0)).assert_success();
    for _ in 0..70 {
        assert!(Session::outs(&s.tick()).is_empty());
    }
}

#[test]
fn two_splits_and_shots_between_two_steps_both_count() {
    let mut arena = Arena::new(1);
    let mut ground = Ground::new(vec![Dot::default(); DOTS]);
    arena.viruses.clear();
    arena.pieces.push(Piece { worth: 8 * STAKE, ..Piece::default() });
    let mut wishes = [Wish::default(); SEATS];
    wishes[0] = Wish { splits: 2, ..aim(9000, 0) };
    for (step, pieces) in [2, 4, 4].into_iter().enumerate() {
        arena.step(&mut ground, &wishes, 50, ARENA);
        assert_eq!(arena.pieces.len(), pieces, "after step {}", step + 1);
    }
    wishes[0].shots = 2;
    for shots in [4, 8, 8] {
        arena.step(&mut ground, &wishes, 50, ARENA);
        assert_eq!(arena.shots.len(), shots);
    }
}

#[test]
fn a_payment_that_the_token_refuses_stays_owed() {
    let s = Session::open(&["ann"]);
    s.enter("ann", 0);
    s.tick();
    // More than there is, so that it has to refuse.
    s.put(|arena, _, _| arena.pieces[0].worth += STAKE);
    s.steer("ann", 0, 1, Wish { leaves: true, ..aim(0, 0) });
    // As she came, or as she was worth if a second began in between.
    assert!([STAKE, STAKE - SCATTER].contains(&(s.kept_for("ann") as u64)));
    let out = s.tick_to_out();
    assert_eq!(s.books().owed, out.worth);
    assert_eq!(s.kept_for("ann"), out.worth as i128);
    fails(s.run("bob", || game().collect(&who("ann"))), OutgrowError::NothingOwed);
    s.pass(5);
    s.fill_purse(3, "bob");
    s.run("bob", || token().transfer(&who("game"), STAKE as i128)).assert_success();
    s.pass(5);
    s.run("bob", || game().collect(&who("ann"))).assert_success();
    s.pass(5);
    assert_eq!(s.held("ann"), PURSE - STAKE as i128 + out.worth as i128);
    assert_eq!((s.books().owed, s.kept_for("ann")), (0, 0));
    fails(s.run("bob", || game().collect(&who("ann"))), OutgrowError::NothingOwed);
}

#[test]
fn a_big_cell_bursts_on_a_virus_and_a_small_one_hides_there() {
    for (worth, pieces) in [(STAKE, 1), (5 * STAKE, PIECES)] {
        let mut arena = Arena::new(1);
        let mut ground = Ground::new(vec![Dot::default(); DOTS]);
        arena.viruses.truncate(1);
        arena.viruses[0] = Virus { worth: SHOT, ..Virus::default() };
        arena.pieces.push(Piece { worth, ..Piece::default() });
        arena.step(&mut ground, &[Wish::default(); SEATS], 50, ARENA);
        assert_eq!(arena.pieces.len(), pieces);
        let is_there = arena.viruses.iter().any(|v| v.at == Spot::default());
        assert_eq!(is_there, pieces == 1);
        let dots: u64 = ground.dots.iter().map(|d| d.worth as u64).sum();
        assert_eq!(arena.money() + dots, worth + SHOT);
        // All of them small enough for others to eat, or the biggest would lose nothing by it.
        assert!(arena.pieces.iter().all(|p| p.worth <= worth / pieces as u64 + SHOT + pieces as u64));
    }
}

#[test]
fn five_shots_into_a_virus_send_out_another_with_their_money() {
    let mut arena = Arena::new(1);
    let mut ground = Ground::new(vec![Dot::default(); DOTS]);
    arena.viruses = vec![Virus { at: Spot { x: 250 * 16, y: 0 }, ..Virus::default() }];
    arena.pieces.push(Piece { worth: STAKE, ..Piece::default() });
    let mut wishes = [Wish::default(); SEATS];
    // Far enough to point at it, too near to walk there meanwhile.
    wishes[0].aim = Spot { x: 160, y: 0 };
    for shots in 1..=HITS {
        wishes[0].shots = shots;
        for _ in 0..8 {
            arena.step(&mut ground, &wishes, 50, ARENA);
        }
    }
    let sent = arena.viruses.iter().find(|v| v.worth == HITS as u64 * SHOT).expect("a new one with the money");
    assert!(sent.at.x > 400 * 16 && sent.at.y == 0, "{sent:?}");
    // As many as were there, the one that was hit among them.
    assert!(arena.viruses.iter().any(|v| v.at.x == 250 * 16 && v.worth == 0 && v.hits == 0));
}

#[test]
fn pieces_stay_apart_and_join_after_a_while() {
    let mut arena = Arena::new(1);
    let mut ground = Ground::new(vec![Dot::default(); DOTS]);
    arena.viruses.clear();
    arena.pieces.push(Piece { worth: 2 * STAKE, ..Piece::default() });
    let mut wishes = [Wish::default(); SEATS];
    wishes[0].splits = 1;
    wishes[0].aim = Spot { x: 100 * 16, y: 0 };
    let mut joined = None;
    for step in 0..400 {
        arena.viruses.clear();
        arena.step(&mut ground, &wishes, 50, ARENA);
        if step == 40 {
            let [a, b] = arena.pieces[..] else { panic!("{:?}", arena.pieces) };
            let far = ((a.at.x - b.at.x) as f64).hypot((a.at.y - b.at.y) as f64);
            assert!(far > (radius(a.worth) + radius(b.worth)) as f64 * 0.9, "{far}");
        }
        if arena.pieces.len() == 1 {
            joined = joined.or(Some(step * 50));
        }
        wishes[0].aim = Spot::default();
    }
    let joined = joined.expect("they join");
    assert!((APART_MS..APART_MS + 6000).contains(&joined), "{joined}");
}

#[test]
fn a_big_one_leaks_and_a_small_one_hardly_does() {
    let mut arena = Arena::new(1);
    let mut ground = Ground::new(vec![Dot::default(); DOTS]);
    for (id, worth, x) in [(0, 10 * STAKE, 0), (PIECES as u32, STAKE, 15_000)] {
        arena.pieces.push(Piece { id, worth, at: Spot { x, y: 9000 }, ..Piece::default() });
    }
    for _ in 0..20 {
        arena.viruses.clear();
        arena.step(&mut ground, &[Wish::default(); SEATS], 50, ARENA);
    }
    let worths = arena.worths();
    assert!(worths[0] < 10 * STAKE && worths[0] > 9 * STAKE, "{worths:?}");
    assert!((STAKE * 98 / 100..STAKE).contains(&worths[1]), "{worths:?}");
    assert_eq!(arena.money() + ground.dots.iter().map(|d| d.worth as u64).sum::<u64>(), 11 * STAKE);
}

#[test]
fn the_standings_keep_the_most_that_each_got_out_with() {
    let mut state = Vec::new();
    for n in 0..20u32 {
        state.extend(who(&format!("winner {n}")).as_slice());
        state.extend((3000 - n * 100).to_be_bytes());
    }
    let s = Session::new();
    s.receive(HOME, &state).assert_success();
    s.pass(10);
    s.fill_purse(2, "ann");
    let go = |worth: u64| {
        s.enter("ann", 0).assert_success();
        s.tick();
        s.put(move |arena, _, _| {
            arena.viruses.clear();
            arena.pieces[0].worth = worth;
        });
        s.steer("ann", 0, 1, Wish { leaves: true, ..aim(0, 0) });
        let before = s.standings();
        s.tick_to_out();
        s.standings() != before
    };
    assert!(!go(STAKE / 5), "not enough for a place");
    assert!(go(STAKE * 4));
    let mine = |s: &Session| s.standings().iter().position(|w| w.player == who("ann"));
    let at = mine(&s).unwrap();
    assert_eq!(s.standings().len(), BEST);
    assert!(!go(STAKE), "less than before changes nothing");
    assert_eq!(mine(&s), Some(at));
}

#[test]
fn a_bot_is_paid_and_counted_in_the_round_but_has_no_place_in_the_standings() {
    let s = Session::open(&["ann", "bot"]);
    s.enter("ann", 0).assert_success();
    s.enter("bot", 1).assert_success();
    s.tick();
    s.put(|arena, _, _| {
        arena.viruses.clear();
        arena.pieces.iter_mut().find(|p| seat(p) == 1).unwrap().worth = STAKE * 3 / 2;
    });
    s.steer("bot", 1, 1, Wish { leaves: true, ..aim(0, 0) });
    let out = s.tick_to_out();
    assert_eq!((out.seat, out.why), (1, Why::Left));
    s.tick();
    assert_eq!(s.held("bot"), PURSE - STAKE as i128 + out.worth as i128);
    assert!(s.standings().is_empty());
    s.steer("ann", 0, 1, Wish { leaves: true, ..aim(0, 0) });
    let ran = (0..400).map(|_| s.tick()).find(|ran| !Session::outs(ran).is_empty()).unwrap();
    let last = Session::outs(&ran)[0];
    assert_eq!(s.standings(), [Winner { player: who("ann"), worth: (last.worth / CENT) as u32 }]);
    assert_eq!(s.records(&ran)[0].best, out.worth, "the biggest of the round is whoever it was");
}

#[test]
fn strangers_and_a_second_room_are_refused() {
    let s = Session::new();
    assert!(!s.receive(StellarAddress::Contract([9; 32]), &[]).is_success());
    s.pass(10);
    fails(s.enter("ann", 0), OutgrowError::WrongRoom);
    s.receive(HOME, &[]).assert_success();
    s.pass(10);
    fails(s.run("ann", || FlybyTickClient::new(&who("game")).flyby_tick(ROOM)), OutgrowError::NotAllowed);
    s.pass(10);
    fails(s.run("ann", || FlybyAppClient::new(&who("game")).flyby_release(ROOM)), OutgrowError::NotAllowed);
}
