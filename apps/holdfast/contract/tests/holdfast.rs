use flyby_engine::*;
use holdfast::arena::*;
use holdfast::dock::{BOXES, STARTS};
use holdfast::*;
use thruput_sdk::stats::gas_remaining;
use thruput_sdk::*;

const HOME: StellarAddress = StellarAddress::Contract([7; 32]);

fn who(name: &str) -> ContractAddress {
    ContractAddress::named(name)
}

fn port() -> FlybyPortClient {
    FlybyPortClient::new(&who("port"))
}

fn game() -> HoldfastClient {
    HoldfastClient::new(&who("game"))
}

trait Refused {
    fn refused(&self, why: HoldfastError);
}

impl Refused for TransactResult {
    fn refused(&self, why: HoldfastError) {
        assert_eq!(self.assert_abort_as::<HoldfastError>(), why);
    }
}

struct Session {
    chain: TestEnvironmentHandle,
    now: std::cell::Cell<u64>,
    seated: std::cell::RefCell<Vec<(String, u32)>>,
    /// When each last reloaded, which their steps tell.
    loaded: std::cell::Cell<[u64; SEATS as usize]>,
}

impl Session {
    fn open() -> Self {
        Self::open_with(&[])
    }

    fn open_with(state: &[u8]) -> Self {
        let chain = TestEnvironment::no_cost();
        // `BUILT=1 cargo test` plays what is shipped, in the memory it has there.
        if std::env::var("BUILT").is_ok() {
            for (name, code) in [("port", "flyby_port"), ("game", "holdfast")] {
                let path = format!("{}/../../../contracts/engine/{code}.rv32a", env!("CARGO_MANIFEST_DIR"));
                let contract = load_rv32_contract(path);
                chain.setup_create_contract(&contract);
                chain.setup_create_deployment(&who(name), &contract);
            }
        } else {
            flyby_port::register_mock_contract(&chain).deploy_contract_to(&who("port"));
            holdfast::register_mock_contract(&chain).deploy_contract_to(&who("game"));
        }
        let now = chain
            .transact(|tx| tx.call(&who("anyone")).run(get_block_timepoint))
            .assert_return_as::<TimePoint>();
        let s = Session {
            chain,
            now: std::cell::Cell::new(*now),
            seated: Default::default(),
            loaded: Default::default(),
        };
        s.run("operator", || {
            port().initialize(&who("operator"));
            game().initialize(&Config {
                port: Address::new(who("port")),
                home: HOME,
                // As many as the host sets: each call that reads them has to fit in its memory.
                bots: ["bot", "b2", "b3", "b4", "b5", "b6", "b7"].map(who).into(),
            });
        })
        .assert_success();
        s.pass(10);
        let state: State = state.try_into().unwrap();
        s.run("operator", move || {
            let key = b"room".as_slice().try_into().unwrap();
            let data = [].as_slice().try_into().unwrap();
            port().receive(1, &who("game"), &HOME, key, state, data)
        })
        .assert_success();
        s.pass(10);
        s
    }

    fn run<R: xdr::WriteXDR + 'static>(
        &self,
        caller: &str,
        f: impl FnOnce() -> R + std::panic::UnwindSafe + 'static,
    ) -> TransactResult {
        self.chain.transact(|tx| tx.call(&who(caller)).run(f))
    }

    fn pass(&self, ms: u64) {
        self.now.set(self.now.get() + ms * 1_000_000);
        self.chain.advance_block_at(TimePoint::new(self.now.get()));
    }

    /// Everyone says that they are still there.
    fn stay(&self) {
        self.stay_as(0);
    }

    fn stay_as(&self, stance: u32) {
        for (player, seat) in self.seated.borrow().clone() {
            self.told(&player, seat, vec![], stance);
        }
        self.pass(10);
    }

    fn enter(&self, player: &str, seat: u32) {
        self.seated.borrow_mut().push((player.into(), seat));
        self.run(player, move || game().join(seat)).assert_success();
        self.pass(10);
        self.run(player, move || game().spawn(seat)).assert_success();
        self.pass(10);
    }

    fn fighters(&self) -> Vec<Fighter> {
        self.run("anyone", || game().fighters()).assert_return_as()
    }

    fn fighter(&self, seat: u32) -> Fighter {
        self.fighters().into_iter().find(|f| f.seat == seat).unwrap()
    }

    fn round(&self) -> Round {
        self.run("anyone", || game().round()).assert_return_as()
    }

    fn standings(&self) -> Vec<Winner> {
        self.run("anyone", || game().standings()).assert_return_as()
    }

    fn put(&self, seat: u32, at: Point) {
        self.stay();
        self.run("game", move || Holdfast::put(seat, at)).assert_success();
        self.pass(10);
    }

    /// What someone has lost of their health and armour.
    fn hurt(&self, seat: u32) -> u32 {
        let f = self.fighter(seat);
        HEALTH + ARMOR - f.health - f.armor
    }

    fn walk(&self, player: &str, seat: u32, path: Vec<Point>) -> TransactResult {
        let walked = self.told(player, seat, path, 0);
        self.pass(10);
        walked
    }

    fn step(&self, player: &str, seat: u32, at: Point) -> TransactResult {
        self.told(player, seat, vec![at], 0)
    }

    /// A step that is on time.
    fn told(&self, player: &str, seat: u32, path: Vec<Point>, stance: u32) -> TransactResult {
        let first = self.fighters().iter().find(|f| f.seat == seat).map_or(0, |f| f.told);
        let (mut all, now) = (self.loaded.get(), self.now.get() / 1_000_000);
        // One of the life before is none in this one.
        if first == 0 && now >= all[seat as usize] + EMPTY_MS {
            all[seat as usize] = 0;
            self.loaded.set(all);
        }
        let loaded = all[seat as usize];
        self.run(player, move || game().step(seat, first, path, 0, 0, stance, loaded))
    }

    /// Whoever reloads as they stand tells it at once.
    fn reload(&self, seat: u32) {
        if self.reloads(seat) {
            let player = self.seated.borrow().iter().find(|(_, s)| *s == seat).unwrap().0.clone();
            self.told(&player, seat, vec![], 0).assert_success();
        }
    }

    /// Their next step tells it.
    fn reloads(&self, seat: u32) -> bool {
        let (mut loaded, now) = (self.loaded.get(), self.now.get() / 1_000_000);
        // Not while they are at it.
        let starts = now >= loaded[seat as usize] + EMPTY_MS;
        if starts {
            loaded[seat as usize] = now;
            self.loaded.set(loaded);
        }
        starts
    }

    /// Fires from where the player stands at `target`.
    fn fire(&self, player: &str, seat: u32, target: Point, ago: u64) -> TransactResult {
        let at = self.fighter(seat).pose.at;
        // Twice as far as the target, so that the shot goes through it.
        let ray = Point {
            x: (target.x - at.x) * 2,
            y: (target.y - at.y) * 2,
            z: (target.z - at.z - EYE) * 2,
        };
        let seen = self.now.get() / 1_000_000 - ago;
        let shot = self.run(player, move || game().fire(seat, vec![at], ray, seen, 0));
        // Reads see what a block did only after it.
        self.pass(10);
        shot
    }
}

const fn at(x: i32, y: i32, z: i32) -> Point {
    Point { x, y, z }
}

/// Open floor, where nothing stands round them. A shot at `AIM` hits their chest from as far as they are apart.
const ANN: Point = at(350, -2100, 0);
const BEN: Point = at(350, -1700, 0);
const CAT: Point = at(350, -1330, 0);
const AIM: i32 = 130;
const BODY: u32 = 33;
const EYE: i32 = 162;
/// A container beside them, 259 high, and either side of it.
const EAST: Point = at(-440, -1800, 0);
const WEST: Point = at(-760, -1800, 0);

/// Ann shoots Ben once more, who comes back for it if need be.
fn kill(s: &Session) {
    if !s.fighter(1).alive {
        s.pass(BACK_MS);
        s.run("ben", || game().spawn(1)).assert_success();
        s.pass(10);
        s.put(1, BEN);
        s.pass(SHIELD_MS);
    }
    s.stay();
    pop(s, "ann", 0, 1);
}

/// Shoots someone until they are dead.
fn pop(s: &Session, by: &str, seat: u32, whom: u32) {
    while s.fighter(whom).alive {
        if s.fighter(seat).rounds == 0 {
            s.reload(seat);
            s.pass(EMPTY_MS);
        }
        let p = s.fighter(whom).pose.at;
        s.fire(by, seat, at(p.x, p.y, AIM), 0).assert_success();
        s.pass(SHOT_MS);
    }
}

/// Ann keeps shooting Ben until a round is won, and is back at full rounds after.
fn win(s: &Session) {
    let number = s.round().number;
    while s.round().number == number {
        kill(s);
    }
}

/// Ann and Ben a few metres apart on open floor, past Ben's shield.
fn duel() -> Session {
    duel_in(&[])
}

/// In a room that comes from Stellar with these standings.
fn duel_in(state: &[u8]) -> Session {
    let s = Session::open_with(state);
    s.enter("ann", 0);
    s.enter("ben", 1);
    assert_ne!(s.fighter(0).pose.at, s.fighter(1).pose.at);
    s.put(0, ANN);
    s.put(1, BEN);
    s.pass(SHIELD_MS);
    s
}

#[test]
fn every_start_is_clear_and_on_the_ground() {
    for (x, y, _) in STARTS {
        let start = at(x as i32, y as i32, 0);
        assert!(inside(start) && passes(start, start) && floor(start) == 0, "{start:?}");
    }
}

#[test]
fn how_far_apart_counts_every_way() {
    assert_eq!(apart(at(1, 2, 3), at(4, 6, 15)), 3 * 3 + 4 * 4 + 12 * 12);
}

#[test]
fn nobody_walks_through_a_wall() {
    assert!(!passes(EAST, WEST) && !passes(WEST, EAST));
    assert!(!passes(EAST, at(-460, -1800, 0)));
    assert!(passes(EAST, at(-440, -2000, 0)));
    // The wall round the yard, and past everything.
    assert!(!passes(at(-6200, 0, 0), at(-6230, 0, 0)));
    assert!(passes(at(8800, -4000, -300), at(8870, -4000, -300)));
    for out in [at(8871, -4000, -300), at(8000, -4421, -300), at(8000, -4000, -401), at(-6100, -4100, -1)] {
        assert!(!inside(out), "{out:?}");
    }
    // Up a stair, but not up its side.
    assert!(passes(at(-5380, -3860, 0), at(-5380, -3830, 25)));
    assert!(passes(at(-5380, -3830, 25), at(-5380, -3800, 50)));
    assert!(!passes(at(-5290, -3600, 0), at(-5340, -3600, 200)));
}

#[test]
fn a_player_moves_no_faster_than_running() {
    let s = Session::open();
    s.enter("ann", 0);
    let from = s.fighter(0).pose.at;
    assert_eq!(from, at(-6100, -650, 0));
    let inward = |far: i32| at(from.x + far, from.y, 0);
    s.pass(90);
    // A tenth of a second at 640 cm a second.
    s.step("ann", 0, inward(66)).refused(HoldfastError::BadStep);
    s.step("ann", 0, inward(62)).assert_success();
    s.step("ann", 0, inward(80)).refused(HoldfastError::BadStep);
    // Time standing still is saved, but only so much of it.
    s.pass(5000);
    s.step("ann", 0, inward(62 + LEASH + 2)).refused(HoldfastError::BadStep);
    s.step("ann", 0, inward(62 + LEASH)).assert_success();
}

#[test]
fn a_jump_has_a_height_and_an_end() {
    let s = Session::open();
    s.enter("ann", 0);
    let from = s.fighter(0).pose.at;
    let up = |z: i32| at(from.x, from.y, z);
    s.pass(400);
    s.step("ann", 0, up(JUMP + 1)).refused(HoldfastError::BadStep);
    s.step("ann", 0, up(JUMP)).assert_success();
    s.pass(AIR_MS - 20);
    s.step("ann", 0, up(JUMP - 1)).assert_success();
    s.pass(200);
    // Whoever stays up for longer than a jump takes is on the floor, also one who says nothing new,
    // and is not up again before they were there.
    s.step("ann", 0, up(JUMP - 1)).refused(HoldfastError::BadStep);
    s.told("ann", 0, vec![], 0).assert_success();
    s.pass(10);
    assert_eq!(s.fighter(0).pose.at.z, 0);
    s.pass(100);
    s.step("ann", 0, up(40)).assert_success();
}

/// The dock has rough boxes where Holdfast itself has finer shapes.
#[test]
fn cover_stops_a_shot_and_a_railing_does_not() {
    // A forklift, a cable reel, a skip, a barrier and a crate that stands askew.
    for (x, y, z) in [(3260, -1800, 100), (-1100, -1800, 100), (1000, 1530, 100), (400, -950, 60), (3840, -2060, 80)] {
        for (ray, side) in [(at(600, 0, 0), at(-300, 0, 0)), (at(0, 600, 0), at(0, -300, 0))] {
            let from = at(x + side.x, y + side.y, z);
            assert!(wall(from, ray) < 1 << 20, "{x} {y}");
        }
    }
    // Along the quay's edge.
    let (from, over) = (at(5925, -2000, 0), at(200, 0, 0));
    assert!(!passes(from, at(6000, -2000, 0)));
    assert_eq!(wall(at(from.x - 60, from.y, 100), over), 1 << 20);
}

#[test]
fn whoever_was_cut_off_in_a_jump_goes_on_from_the_floor() {
    for silence in [1000, AIR_MS, 2500, 14_000] {
        let s = duel();
        let from = s.fighter(0).pose.at;
        s.pass(400);
        s.step("ann", 0, Point { z: 60, ..from }).assert_success();
        s.pass(silence);
        let on = at(from.x + 30, from.y, 0);
        shoot_from(&s, &[from, on]).assert_success();
        s.step("ann", 0, on).assert_success();
        s.pass(10);
        assert_eq!(s.fighter(0).pose.at, on, "after {silence} ms");
    }
}

#[test]
fn whoever_stood_for_long_can_still_jump() {
    let s = duel();
    for stood in [AIR_MS - 100, AIR_MS + 100, 5000] {
        let here = s.fighter(0).pose.at;
        let up = Point { z: 40, ..here };
        s.pass(stood);
        s.step("ann", 0, up).assert_success();
        s.pass(100);
        s.step("ann", 0, here).assert_success();
        s.pass(stood);
        shoot_from(&s, &[up]).assert_success();
        s.pass(100);
        s.step("ann", 0, here).assert_success();
    }
}

#[test]
fn a_jump_off_a_step_starts_from_its_height() {
    let s = duel();
    s.put(0, at(-5380, -3860, 0));
    // Every tread of a flight in one call.
    let flight: Vec<Point> = (0..12).map(|n| at(-5380, -3825 + 30 * n, 25 * (n + 1))).collect();
    s.walk("ann", 0, flight).assert_success();
    assert_eq!(s.fighter(0).pose.at, at(-5380, -3495, 300));
    let up = |z: i32| at(-240, -2300, z);
    s.put(0, up(200));
    s.step("ann", 0, up(200 + JUMP + 1)).refused(HoldfastError::BadStep);
    s.step("ann", 0, up(200 + JUMP)).assert_success();
}

#[test]
fn climbs_go_as_high_as_a_player_reaches() {
    let s = duel();
    // Two crates on each other, 200 high, with their side at x -181. The body's is 30 from its middle.
    let foot = at(-150, -2300, 0);
    s.put(0, foot);
    let up = |z: i32| at(foot.x, foot.y, z);
    s.step("ann", 0, up(201)).refused(HoldfastError::BadStep);
    s.step("ann", 0, up(200)).assert_success();
    s.pass(1000);
    // On from the top of the side, and there it is no climb any more.
    s.walk("ann", 0, vec![at(-240, foot.y, 200)]).assert_success();
    s.pass(CLIMB_MS + 100);
    s.step("ann", 0, at(-240, foot.y, 201)).assert_success();
    assert_eq!(floor(at(-240, foot.y, 200)), 200);

    // Out of reach: not a centimetre more than a jump.
    s.put(0, at(-181 + 30 + GRASP + 1, foot.y, 0));
    s.step("ann", 0, at(-50, foot.y, JUMP + 1)).refused(HoldfastError::BadStep);
    s.put(0, at(-181 + 30 + GRASP - 1, foot.y, 0));
    s.step("ann", 0, at(-52, foot.y, JUMP + 1)).assert_success();
}

#[test]
fn a_container_can_be_climbed_from_the_ground() {
    let s = duel();
    let foot = at(-1750, -2869, 0);
    s.put(0, foot);
    s.pass(1000);
    let tell = |to: Point| {
        s.step("ann", 0, to).assert_success();
        s.pass(50);
        assert_eq!(s.fighter(0).pose.at, to);
    };
    let up = |z: i32| Point { z, ..foot };
    // A jump, a while with their hands on the edge, and the rest of the way.
    for z in [35, 65, 90, 105] {
        tell(up(z));
    }
    for _ in 0..9 {
        tell(up(105));
    }
    for z in (120..=255).step_by(15) {
        tell(up(z));
    }
    // Over the edge late, but in time.
    s.pass(CLIMB_MS - 24 * 50);
    tell(up(259));
    tell(at(-1700, foot.y, 259));
    s.pass(CLIMB_MS);
    tell(at(-1690, foot.y, 259));
}

#[test]
fn nobody_climbs_higher_than_that() {
    let s = duel();
    // The wall round the yard is 320 high, and nothing else is near.
    let foot = at(-6220, 0, 0);
    assert_eq!((ledge(foot, 320 - CLIMB), ledge(foot, 320 - CLIMB - 1)), (Some(320), None));
    s.put(0, foot);
    s.step("ann", 0, Point { z: JUMP + 1, ..foot }).refused(HoldfastError::BadStep);
    s.step("ann", 0, Point { z: 320, ..foot }).refused(HoldfastError::BadStep);
    s.step("ann", 0, Point { z: JUMP, ..foot }).assert_success();
}

#[test]
fn nobody_hangs_on_a_side_for_long() {
    let s = duel();
    let foot = at(-150, -2300, 0);
    s.put(0, foot);
    let up = |z: i32| at(foot.x, foot.y, z);
    s.step("ann", 0, up(190)).assert_success();
    s.pass(CLIMB_MS - 50);
    s.step("ann", 0, up(191)).assert_success();
    s.pass(100);
    s.step("ann", 0, up(191)).refused(HoldfastError::BadStep);
    s.walk("ann", 0, vec![]).assert_success();
    assert_eq!(s.fighter(0).pose.at, foot);
}

/// As the page moves a body that stepped off at `top`, told every 33 ms and heard of 100 ms late.
fn fall(s: &Session, off: Point, bottom: i32) {
    let mut path = vec![];
    for tick in 1.. {
        let ms = tick * 1000 / 64;
        let z = off.z - 762 * ms / 1000 * ms / 1000;
        path.push(Point { z: z.max(bottom), ..off });
        if tick % 2 == 0 {
            s.pass(21);
            s.walk("ann", 0, std::mem::take(&mut path)).assert_success();
            if z <= bottom {
                return;
            }
        }
    }
}

#[test]
fn falls_are_as_high_as_what_stands_on_the_dock() {
    let s = duel();
    // Three containers on each other, and the crane's highest beam.
    let beam = (0..BOXES.len()).map(block).filter(|b| b.high.z - b.low.z > 60 && b.high.x - b.low.x > 100).max_by_key(|b| b.high.z);
    let beam = beam.unwrap();
    let mut far = 0;
    for (top, y) in [(at(1500, 90, 777), 160), (at((beam.low.x + beam.high.x) / 2, beam.high.y - 10, beam.high.z), beam.high.y + 40)] {
        assert_eq!(rest(top), top.z);
        s.put(0, top);
        s.pass(100);
        let mut off = Point { y, ..top };
        while !passes(off, off) || rest(off) > top.z - 700 {
            off.y += 50;
        }
        assert!(off.y - top.y < 400, "{top:?} {off:?}");
        s.pass(700);
        s.walk("ann", 0, vec![off]).assert_success();
        fall(&s, off, rest(off));
        far = far.max(top.z - rest(off));
        assert_eq!(s.fighter(0).pose.at.z, rest(off));
    }
    assert!(far >= 800, "{far}");
}

#[test]
fn whoever_falls_does_not_stay_up() {
    let s = duel();
    // Farther out than hands reach back.
    let off = at(1500, 260, 777);
    s.put(0, at(1500, 90, 777));
    s.walk("ann", 0, vec![off]).assert_success();
    // A jump's time is theirs, and then they are on their way.
    s.pass(1200);
    s.step("ann", 0, off).assert_success();
    s.pass(400);
    s.step("ann", 0, off).refused(HoldfastError::BadStep);
    s.walk("ann", 0, vec![]).assert_success();
    let z = s.fighter(0).pose.at.z;
    // As high as a jump begun up there would be by then, and no lower.
    let high = 777 + JUMP - sunk(1600);
    assert!((high - 20..=high + 20).contains(&z), "{z} {high}");
    s.pass(1000);
    s.walk("ann", 0, vec![]).assert_success();
    assert_eq!(s.fighter(0).pose.at.z, rest(off));
}

#[test]
fn water_carries_a_swimmer() {
    let s = duel();
    let sea = |x: i32, z: i32| at(7900 + x, -4000, z);
    s.put(0, sea(0, -370));
    s.pass(1000);
    s.step("ann", 0, sea(300, BED - 1)).refused(HoldfastError::BadStep);
    s.step("ann", 0, sea(300, -370)).assert_success();
    // For as long as they like, anywhere under the surface.
    for z in [-250, WATER, -400] {
        s.pass(AIR_MS + CLIMB_MS);
        s.walk("ann", 0, vec![sea(300, z)]).assert_success();
    }
    s.pass(1000);
    s.walk("ann", 0, vec![sea(300, WATER)]).assert_success();
    s.pass(1000);
    s.step("ann", 0, sea(300, WATER + JUMP + 1)).refused(HoldfastError::BadStep);
    s.walk("ann", 0, vec![sea(300, WATER + JUMP)]).assert_success();
    // They fall back to the surface, and not to the bed.
    s.pass(AIR_MS + 100);
    s.walk("ann", 0, vec![]).assert_success();
    assert_eq!(s.fighter(0).pose.at, sea(300, WATER));
    // Out over the quay's steps.
    assert!(!passes(at(6060, 2000, -300), at(6000, 2000, 0)));
}

#[test]
fn nobody_leaves_the_world() {
    let s = duel();
    let far = [at(i32::MAX, i32::MIN, i32::MAX), at(i32::MIN, 0, 0), at(0, i32::MAX, 0), at(350, -2100, i32::MAX), at(350, -2100, i32::MIN)];
    for to in far {
        s.step("ann", 0, to).refused(HoldfastError::BadStep);
        s.run("ann", move || game().fire(0, vec![to], at(0, 1, 0), 0, 0)).refused(HoldfastError::BadStep);
        s.run("ann", move || game().fire(0, vec![ANN], to, u64::MAX, u32::MAX)).refused(HoldfastError::NotAllowed);
    }
    s.run("ann", move || game().fire(0, vec![ANN], at(0, 0, 0), u64::MAX, u32::MAX)).assert_success();
    s.run("ann", move || game().step(0, 0, vec![ANN; PATH], u32::MAX, i32::MIN, u32::MAX, 0)).assert_success();
    s.pass(10);
    assert_eq!(s.fighter(0).pose.stance, 15);
}

#[test]
fn a_step_may_come_late_or_twice_or_not_at_all() {
    let s = duel();
    let before = s.fighter(0).told;
    let on = |far: i32| at(ANN.x, ANN.y + far, 0);
    let step = |first: u32, path: Vec<Point>, yaw: u32| {
        let stepped = s.run("ann", move || game().step(0, before.saturating_add(first), path, yaw, 0, 0, 0));
        s.pass(10);
        stepped
    };
    let is = |at: Point, told: u32, yaw: u32| {
        let f = s.fighter(0);
        assert_eq!((f.pose.at, f.told, f.pose.yaw), (at, before + told, yaw));
    };
    s.pass(1000);
    step(0, vec![on(20), on(40)], 1).assert_success();
    is(on(40), 2, 1);
    // The fourth is here before the third, whose corner it has too.
    step(2, vec![on(60), on(80)], 4).assert_success();
    is(on(80), 4, 4);
    // Late or once more, they change nothing, wherever they go.
    for (first, path) in [(2, vec![on(60)]), (2, vec![on(60), on(80)]), (0, vec![on(20), on(40)]), (3, vec![on(9000)]), (0, vec![])] {
        let late = step(first, path, 9);
        late.assert_success();
        assert!(late.filter_events::<StepEvent>(&who("game")).is_empty());
        is(on(80), 4, 4);
    }
    // Only what is new is gone, and must be a way they can go.
    step(2, vec![on(60), on(80), on(9000)], 9).refused(HoldfastError::BadStep);
    step(2, vec![on(60), on(80), on(100)], 5).assert_success();
    is(on(100), 5, 5);
    // One that knows of corners nobody told.
    step(6, vec![on(120)], 9).refused(HoldfastError::BadStep);
    step(u32::MAX, vec![], 9).refused(HoldfastError::BadStep);
    // Standing still is told too, and is a corner: what is late or comes twice does not turn them back.
    step(5, vec![], 6).assert_success();
    is(on(100), 6, 6);
    step(6, vec![on(100)], 7).assert_success();
    is(on(100), 7, 7);
    for path in [vec![], vec![on(100)]] {
        step(5, path.clone(), 6).assert_success();
        step(6, path, 8).assert_success();
        is(on(100), 7, 7);
    }
    // The longest path, most of which they know.
    let long: Vec<_> = (0..PATH as i32).map(|n| on(100 + n)).collect();
    step(7, long[..10].to_vec(), 7).assert_success();
    step(7, long, 8).assert_success();
    is(on(99 + PATH as i32), 7 + PATH as u32, 8);
}

#[test]
fn a_new_life_counts_its_corners_anew() {
    let s = duel();
    s.walk("ann", 0, vec![ANN]).assert_success();
    assert!(s.fighter(0).told > 0);
    s.put(1, at(ANN.x + 200, ANN.y, 0));
    let mut shots = 0;
    while s.fighter(0).alive {
        s.fire("ben", 1, ANN, 0).assert_success();
        s.pass(SHOT_MS);
        shots += 1;
        assert!(shots < 20);
    }
    s.pass(BACK_MS);
    s.run("ann", || game().spawn(0)).assert_success();
    s.pass(10);
    assert_eq!(s.fighter(0).told, 0);
    let here = s.fighter(0).pose.at;
    s.run("ann", move || game().step(0, 1, vec![here], 0, 0, 0, 0)).refused(HoldfastError::BadStep);
    s.run("ann", move || game().step(0, 0, vec![here], 0, 0, 0, 0)).assert_success();
}

#[test]
fn many_short_corners_are_no_faster_than_one_long_step() {
    let s = duel();
    let from = s.fighter(0).pose.at;
    let mut far = 0;
    for _ in 0..40 {
        s.pass(15);
        // Each corner is 1.41 cm on.
        let path: Vec<Point> = (1..=16).map(|i| at(from.x + far + i, from.y - far - i, 0)).collect();
        s.told("ann", 0, path, 0);
        s.pass(10);
        far = from.y - s.fighter(0).pose.at.y;
    }
    // In the second that took, and with all they had saved.
    let went = far * 1414 / 1000;
    assert!(went <= LEASH + SPEED, "{went}");
}

#[test]
fn a_step_in_every_block_is_no_faster_than_running() {
    let s = duel();
    let home = s.fighter(0).pose.at;
    s.pass(1000);
    let (mut out, mut went) = (0, 0);
    for _ in 0..100 {
        // As far as it lets her, there and back.
        for far in (1..=12).rev() {
            let to = if out == 0 { far } else { out - far };
            if s.step("ann", 0, at(home.x, home.y + to, 0)).is_success() {
                (out, went) = (to, went + far);
                break;
            }
        }
        s.pass(10);
    }
    assert!((LEASH..=LEASH + SPEED).contains(&went), "{went}");
}

#[test]
fn only_the_player_moves_their_seat() {
    let s = Session::open();
    s.enter("ann", 0);
    let here = s.fighter(0).pose.at;
    s.step("ben", 0, here).refused(HoldfastError::NotAllowed);
    s.pass(10);
    s.step("ann", 0, here).assert_success();
    s.run("ben", || game().join(0)).refused(HoldfastError::SeatTaken);
    s.run("ann", || game().join(1)).refused(HoldfastError::AlreadySeated);
}

#[test]
fn nobody_shoots_from_where_they_are_not_or_through_their_shield() {
    let s = duel();
    let me = s.fighter(0).pose.at;
    let ben = s.fighter(1).pose.at;
    let far = at(me.x, me.y - LEASH - 1, 0);
    s.run("ann", move || game().fire(0, vec![far], at(0, 1000, 0), 0, 0))
        .refused(HoldfastError::BadStep);
    // Nor from higher than they can jump, or farther than they can have come.
    let high = at(me.x, me.y, JUMP + 1);
    s.run("ann", move || game().fire(0, vec![high], at(0, 1000, 0), 0, 0))
        .refused(HoldfastError::BadStep);
    s.step("ann", 0, at(me.x, me.y - LEASH, 0)).assert_success();
    s.pass(10);
    s.run("ann", move || game().fire(0, vec![me], at(0, 1000, 0), 0, 0))
        .refused(HoldfastError::BadStep);
    s.pass(1000);
    s.step("ann", 0, me).assert_success();
    s.pass(10);
    assert_eq!(ben, BEN);
    pop(&s, "ann", 0, 1);
    s.pass(BACK_MS);
    s.run("ben", || game().spawn(1)).assert_success();
    s.pass(10);
    let back = s.fighter(1).pose.at;
    assert!(s.fighter(1).safe);
    s.fire("ben", 1, at(back.x, back.y - 100, 2000), 0).assert_success();
    assert!(!s.fighter(1).safe);
}

/// Fires from a place that is not the last one the player stepped to.
fn fire_from(s: &Session, player: &str, seat: u32, from: Point) -> TransactResult {
    let shot = s.run(player, move || game().fire(seat, vec![from], at(0, 1000, 0), 0, 0));
    s.pass(SHOT_MS);
    shot
}

#[test]
fn a_shot_costs_the_way_to_where_it_is_fired() {
    let s = duel();
    let home = s.fighter(0).pose.at;
    let aside = at(home.x, home.y - 390, 0);
    fire_from(&s, "ann", 0, aside).assert_success();
    // Not back at once, neither to fire nor to stand there.
    fire_from(&s, "ann", 0, home).refused(HoldfastError::BadStep);
    s.told("ann", 0, vec![], 0).refused(HoldfastError::BadStep);
    // There is where she is now.
    for _ in 0..5 {
        fire_from(&s, "ann", 0, aside).assert_success();
    }
    s.step("ann", 0, aside).assert_success();
    s.pass(10);
    s.step("ann", 0, home).refused(HoldfastError::BadStep);
    s.pass(700);
    s.step("ann", 0, home).assert_success();
}

#[test]
fn whoever_fired_in_a_jump_at_the_end_of_their_way_comes_down_and_goes_on() {
    for jumped in [false, true] {
        let s = duel();
        let home = s.fighter(0).pose.at;
        s.pass(1000);
        if jumped {
            s.step("ann", 0, Point { z: 60, ..home }).assert_success();
            s.pass(700);
        }
        let up = at(home.x, home.y - LEASH, 60);
        let (below, on) = (Point { z: 0, ..up }, at(up.x, up.y - 1, 0));
        fire_from(&s, "ann", 0, up).assert_success();
        s.pass(AIR_MS);
        if jumped {
            s.step("ann", 0, up).refused(HoldfastError::BadStep);
        }
        // Down, and no further.
        s.step("ann", 0, on).refused(HoldfastError::BadStep);
        s.told("ann", 0, vec![below, on], 0).refused(HoldfastError::BadStep);
        s.step("ann", 0, below).assert_success();
        s.pass(10);
        s.step("ann", 0, on).assert_success();
    }
    // A jump from there costs its height.
    let s = duel();
    let home = s.fighter(0).pose.at;
    s.pass(1000);
    let low = at(home.x, home.y - LEASH, 0);
    fire_from(&s, "ann", 0, low).assert_success();
    s.step("ann", 0, Point { z: 60, ..low }).refused(HoldfastError::BadStep);
    s.step("ann", 0, low).assert_success();
}

#[test]
fn whoever_fired_out_of_sight_of_their_last_step_goes_on_from_there() {
    let s = duel();
    s.put(0, BEND);
    s.pass(1000);
    assert!(!passes(BEND, THERE));
    shoot_from(&s, &[TURN, THERE]).assert_success();
    s.pass(1000);
    s.step("ann", 0, at(THERE.x, THERE.y - 1, 0)).refused(HoldfastError::BadStep);
    // A page that saw nothing of the shot is told where to go on from.
    assert_eq!(s.fighter(0).pose.at, BEND);
    assert_eq!(s.fighter(0).shot.map(|shot| shot.at), Some(THERE));
    s.step("ann", 0, THERE).assert_success();
    s.pass(10);
    assert_eq!(s.fighter(0).shot, None);
    // Only until they step again, or a shot would be a way through the wall for ever.
    for back in [TURN, BEND] {
        s.pass(1000);
        s.step("ann", 0, back).assert_success();
    }
    s.pass(1000);
    s.step("ann", 0, THERE).refused(HoldfastError::BadStep);
}

#[test]
fn whoever_fired_out_of_sight_in_a_jump_comes_down_there() {
    let s = duel();
    s.put(0, BEND);
    s.pass(1000);
    shoot_from(&s, &[TURN, Point { z: 60, ..THERE }]).assert_success();
    s.pass(AIR_MS);
    s.step("ann", 0, THERE).assert_success();
}

#[test]
fn whoever_fired_in_the_block_of_a_step_is_told_where_to_go_on_from() {
    // As when a line that was held up lets both go at once.
    for away in [100, 190, 210, 300, 390] {
        for shot_first in [true, false] {
            let s = duel();
            let home = s.fighter(1).pose.at;
            let there = at(home.x + away, home.y, 0);
            s.pass(1000);
            for shoots in [shot_first, !shot_first] {
                if shoots {
                    s.run("ben", move || game().fire(1, vec![there], at(0, 1000, 0), 0, 0)).assert_success();
                } else {
                    s.step("ben", 1, home).assert_success();
                }
            }
            s.pass(100);
            assert_eq!(s.fighter(1).pose.at, home);
            assert_eq!(s.fighter(1).shot.map(|shot| shot.at), Some(there));
            s.step("ben", 1, there).assert_success();
            s.pass(10);
            assert_eq!(s.fighter(1).shot, None);
        }
    }
}

#[test]
fn whoever_runs_and_fires_is_never_held_back() {
    let s = duel();
    let home = s.fighter(0).pose.at;
    // As fast as a page moves, with a shot between any two steps, up and down for four seconds.
    let place = |ms: i32| at(home.x, home.y - (580 * ms.min(4000 - ms) / 1000).min(1100), 0);
    for ms in (0..4000).step_by(110) {
        s.step("ann", 0, place(ms)).assert_success();
        s.pass(50);
        let from = place(ms + 50);
        let rounds = s.fighter(0).rounds;
        let shot = s.run("ann", move || game().fire(0, vec![from], at(0, 1000, 0), 0, 0));
        s.pass(60);
        if s.fighter(0).rounds == rounds {
            shot.refused(HoldfastError::NotReady);
        }
        if s.fighter(0).rounds == 0 {
            s.reloads(0);
        }
    }
}

#[test]
fn a_shot_costs_as_much_in_the_block_of_a_step() {
    let s = duel();
    let home = s.fighter(1).pose.at;
    let aside = at(home.x + 390, home.y, 0);
    s.pass(1000);
    // Calls are in one block until time passes.
    s.step("ben", 1, home).assert_success();
    s.run("ben", move || game().fire(1, vec![aside], at(0, 1000, 0), 0, 0)).assert_success();
    s.pass(10);
    // They are where they fired: that is where they are hit, and home is too far.
    s.fire("ann", 0, at(aside.x, aside.y, AIM), 0).assert_success();
    assert_eq!(s.hurt(1), BODY - 1);
    s.step("ben", 1, home).refused(HoldfastError::BadStep);
    s.pass(1000);
    s.step("ben", 1, home).refused(HoldfastError::BadStep);
    s.step("ben", 1, aside).assert_success();
}

/// Either side of the end of a wall 140 high, and round it: from `HERE` over `TURN` to `THERE`.
const HERE: Point = at(4015, -2835, 0);
const BEND: Point = at(4015, -2871, 0);
const TURN: Point = at(4185, -2871, 0);
const THERE: Point = at(4185, -2835, 0);

fn shoot_from(s: &Session, path: &[Point]) -> TransactResult {
    let path = path.to_vec();
    s.run("ann", move || game().fire(0, path, at(0, 0, 9000), 0, 0))
}

#[test]
fn a_shot_leaves_from_the_end_of_its_path() {
    let s = duel();
    s.put(0, BEND);
    for path in [vec![], vec![BEND; PATH + 1], vec![BEND, at(i32::MAX, i32::MIN, 0), BEND], vec![THERE]] {
        shoot_from(&s, &path).refused(HoldfastError::BadStep);
    }
    // Round the corner, with the step there still to come.
    let shot = shoot_from(&s, &[TURN, THERE]);
    shot.assert_success();
    assert_eq!(shot.filter_events::<ShotEvent>(&who("game"))[0].payload().from, Point { z: EYE, ..THERE });
    // The step comes, and then a shot that still tells the corners from before it.
    s.walk("ann", 0, vec![TURN, THERE]).assert_success();
    s.pass(SHOT_MS);
    shoot_from(&s, &[HERE, BEND, TURN, THERE]).assert_success();
    // Only half of the way has come.
    s.put(0, BEND);
    s.walk("ann", 0, vec![TURN]).assert_success();
    s.pass(SHOT_MS);
    shoot_from(&s, &[HERE, BEND, TURN, THERE]).assert_success();
    s.pass(10);
    assert_eq!(s.fighter(0).rounds, MAGAZINE - 3);
}

#[test]
fn a_shot_can_be_made_in_a_jump_off_a_box() {
    let s = duel();
    // Beside something 247 high, up its side, over its edge, and off again. Nothing
    // higher is in reach there.
    let (foot, up, edge) = (at(362, -3710, 0), at(362, -3710, 247), at(345, -3710, 247));
    let off = at(430, -3710, 330);
    assert_eq!((rest(edge), rest(off)), (247, 0));
    s.put(0, foot);
    s.pass(1000);
    for path in [vec![off], vec![up, off], vec![edge, off]] {
        shoot_from(&s, &path).refused(HoldfastError::BadStep);
    }
    shoot_from(&s, &[foot, up, edge, off]).assert_success();
    s.walk("ann", 0, vec![up, edge]).assert_success();
    s.pass(SHOT_MS);
    shoot_from(&s, &[foot, up, edge, off]).assert_success();
    // They may be no higher than a jump from there.
    s.pass(1000);
    shoot_from(&s, &[edge, Point { z: 247 + JUMP + 1, ..off }]).refused(HoldfastError::BadStep);
    shoot_from(&s, &[edge, Point { z: 247 + JUMP, ..off }]).assert_success();
}

#[test]
fn a_shot_round_a_corner_is_no_way_through_the_wall() {
    // From behind the wall round its end is 206, and as much back. Through it, back is 170.
    assert!(!passes(THERE, HERE));
    for wait in [10, 100] {
        let peek = |lands: bool| {
            let s = duel();
            s.put(0, BEND);
            s.pass(1000);
            if lands {
                // In one block with a step.
                s.step("ann", 0, BEND).assert_success();
            }
            shoot_from(&s, &[TURN, THERE]).assert_success();
            s.pass(wait);
            s
        };
        for lands in [false, true] {
            let s = peek(lands);
            for path in [vec![HERE], vec![BEND, HERE], vec![TURN, THERE, TURN, BEND, HERE]] {
                s.walk("ann", 0, path).refused(HoldfastError::BadStep);
            }
            s.pass(SHOT_MS);
            shoot_from(&s, &[HERE]).refused(HoldfastError::BadStep);
            shoot_from(&s, &[TURN, BEND, HERE]).refused(HoldfastError::BadStep);

            // On from there costs what it is, once.
            let s = peek(lands);
            s.walk("ann", 0, vec![TURN, THERE]).assert_success();
            s.pass(10);
            shoot_from(&s, &[TURN, BEND, HERE]).refused(HoldfastError::BadStep);
            s.walk("ann", 0, vec![Point { y: THERE.y + 215, ..THERE }]).refused(HoldfastError::BadStep);
            s.walk("ann", 0, vec![Point { y: THERE.y + 180, ..THERE }]).assert_success();
        }
    }
}

#[test]
fn a_step_that_knew_nothing_of_the_shot_is_paid_for_later() {
    // In one block, so the step back behind the wall is taken for all that they did.
    for shot_first in [true, false] {
        let s = duel();
        s.put(0, BEND);
        s.pass(1000);
        for shoots in [shot_first, !shot_first] {
            if shoots {
                shoot_from(&s, &[TURN, THERE]).assert_success();
            } else {
                s.step("ann", 0, HERE).assert_success();
            }
        }
        // They are held there until they are where the shot was.
        for ms in [10, 1000] {
            s.pass(ms);
            s.walk("ann", 0, vec![]).refused(HoldfastError::BadStep);
            s.walk("ann", 0, vec![BEND, HERE]).refused(HoldfastError::BadStep);
            shoot_from(&s, &[HERE]).refused(HoldfastError::BadStep);
        }
        s.walk("ann", 0, vec![BEND, TURN, THERE]).assert_success();
    }
}

#[test]
fn whoever_runs_round_a_wall_and_fires_is_never_held_back() {
    let round = [at(4005, -2880, 0), at(4195, -2880, 0), at(4195, -2320, 0), at(4005, -2320, 0)];
    let sides = [190, 560, 190, 560];
    // The corners since `from`, and where they are after `to` centimetres.
    let way = |from: i32, to: i32| {
        let (mut path, mut n, mut far) = (vec![], 0, 0);
        while far + sides[n % 4] < to {
            far += sides[n % 4];
            n += 1;
            if far > from {
                path.push(round[n % 4]);
            }
        }
        let (a, b, part) = (round[n % 4], round[(n + 1) % 4], to - far);
        path.push(at(a.x + (b.x - a.x).signum() * part, a.y + (b.y - a.y).signum() * part, 0));
        path
    };
    for shot_first in [true, false] {
        let s = duel();
        s.put(0, round[0]);
        s.pass(100);
        for n in 0..60 {
            let (from, to) = (n * 580 * 12 / 100, (n + 1) * 580 * 12 / 100);
            // As a page tells it: with what the step before had, as that may not be there yet.
            let path = way((from - 70).max(0), to);
            let rounds = s.fighter(0).rounds;
            let fire = || shoot_from(&s, &path).assert_success();
            if shot_first {
                fire();
            }
            s.walk("ann", 0, way(from, to)).assert_success();
            if !shot_first {
                fire();
            }
            s.pass(120);
            assert_eq!(s.fighter(0).rounds, if rounds == 0 { MAGAZINE } else { rounds } - 1);
            if rounds == 1 {
                s.put(0, *way(from, to).last().unwrap());
                s.reloads(0);
                let mut left = EMPTY_MS;
                while left > 0 {
                    s.walk("ann", 0, vec![]).assert_success();
                    s.pass(left.min(1000));
                    left -= left.min(1000);
                }
            }
        }
    }
}

#[test]
fn whoever_runs_and_fires_in_one_block_is_never_held_back() {
    // The shot was made before the step's end, or after it.
    for early in [40, 0, -40] {
        let s = duel();
        let home = s.fighter(0).pose.at;
        let place = |ms: i32| at(home.x, home.y - (580 * ms.min(4000 - ms) / 1000).clamp(0, 1100), 0);
        for ms in (0..3900).step_by(120) {
            let from = place(ms - early);
            s.step("ann", 0, place(ms)).assert_success();
            let rounds = s.fighter(0).rounds;
            let shot = s.run("ann", move || game().fire(0, vec![from], at(0, 1000, 0), 0, 0));
            s.pass(120);
            if s.fighter(0).rounds == rounds {
                shot.refused(HoldfastError::NotReady);
            }
            if s.fighter(0).rounds == 0 {
                s.reloads(0);
            }
        }
    }
}

#[test]
fn a_leader_who_left_after_the_end_has_won() {
    for leaves in [true, false] {
        let s = duel();
        pop(&s, "ann", 0, 1);
        s.pass(ROUND_MS);
        if leaves {
            s.run("ann", || game().leave(0)).assert_success();
        } else {
            for seat in 2..SEATS {
                s.run(&format!("p{seat}"), move || game().join(seat)).assert_success();
                s.pass(10);
            }
            s.run("cat", || game().join(0)).assert_success();
        }
        s.pass(10);
        assert_eq!(s.standings(), [Winner { player: who("ann"), wins: 1 }]);
        assert_eq!(s.round().number, 2);
    }
}

#[test]
fn nobody_wins_with_fewer_kills_than_someone_who_left() {
    for leaves in [true, false] {
        let s = duel();
        for (whom, name) in [(1, "ben"), (1, "ben"), (0, "ann")] {
            let (seat, by) = if whom == 1 { (0, "ann") } else { (1, "ben") };
            pop(&s, by, seat, whom);
            s.pass(BACK_MS);
            s.run(name, move || game().spawn(whom)).assert_success();
            s.pass(10);
            s.put(whom, if whom == 1 { BEN } else { ANN });
            s.pass(SHIELD_MS);
        }
        assert_eq!([s.fighter(0).kills, s.fighter(1).kills], [2, 1]);
        if leaves {
            s.run("ann", || game().leave(0)).assert_success();
        } else {
            // Away for long enough, and all seats are wanted.
            s.pass(AWAY_MS / 2);
            s.step("ben", 1, s.fighter(1).pose.at).assert_success();
            s.pass(AWAY_MS / 2);
            for seat in 2..SEATS {
                s.run(&format!("p{seat}"), move || game().join(seat)).assert_success();
                s.pass(10);
            }
            s.run("cat", || game().join(0)).assert_success();
        }
        s.pass(ROUND_MS);
        s.run("anyone", || game().end()).assert_success();
        s.pass(10);
        assert_eq!(s.standings(), []);
        assert_eq!(s.round().number, 2);
    }
}

#[test]
fn nobody_wins_with_as_many_kills_as_someone_who_left() {
    let s = duel();
    kill(&s);
    s.pass(BACK_MS);
    s.run("ben", || game().spawn(1)).assert_success();
    s.pass(10);
    s.put(1, BEN);
    s.stay();
    pop(&s, "ben", 1, 0);
    assert_eq!([s.fighter(0).kills, s.fighter(1).kills], [1, 1]);
    s.run("ann", || game().leave(0)).assert_success();
    s.pass(ROUND_MS);
    s.run("anyone", || game().end()).assert_success();
    s.pass(10);
    assert_eq!((s.round().number, s.standings()), (2, vec![]));
}

#[test]
fn a_shot_that_meets_nothing_ends_where_its_ray_does() {
    let s = duel();
    let feet = s.fighter(0).pose.at;
    let shot = s.run("ann", move || game().fire(0, vec![feet], at(200, -100, 60), 0, 0));
    shot.assert_success();
    let shot = &shot.filter_events::<ShotEvent>(&who("game"))[0];
    let end = at(feet.x + 200, feet.y - 100, feet.z + EYE + 60);
    assert_eq!((shot.payload().to, shot.payload().hit), (end, None));
    assert_eq!(shot.payload().rounds, MAGAZINE - 1);
}

#[test]
fn kills_of_an_earlier_round_do_not_stay_behind() {
    let s = duel();
    win(&s);
    s.pass(REST_MS);
    // Ann won the first round, and leaves before she does anything in the next.
    s.run("ann", || game().leave(0)).assert_success();
    s.pass(10);
    s.seated.borrow_mut().retain(|(name, _)| name != "ann");
    s.run("ben", || game().spawn(1)).assert_success();
    s.pass(10);
    s.enter("cat", 2);
    s.put(1, BEN);
    s.put(2, ANN);
    s.pass(SHIELD_MS);
    pop(&s, "ben", 1, 2);
    s.pass(ROUND_MS);
    s.run("anyone", || game().end()).assert_success();
    s.pass(10);
    let won = |name| Winner { player: who(name), wins: 1 };
    assert_eq!(s.standings(), [won("ann"), won("ben")]);
}

#[test]
fn a_shooter_can_be_hit_where_they_fired() {
    let s = duel();
    let home = s.fighter(1).pose.at;
    let aside = at(home.x + 300, home.y, 0);
    s.run("ben", move || game().fire(1, vec![aside], at(0, 1000, 0), 0, 0)).assert_success();
    s.pass(50);
    s.fire("ann", 0, at(aside.x, aside.y, AIM), 0).assert_success();
    assert_eq!(s.hurt(1), BODY);
    s.pass(SHOT_MS);
    s.fire("ann", 0, at(home.x, home.y, AIM), 0).assert_success();
    assert_eq!(s.hurt(1), BODY);
}

#[test]
fn nobody_comes_back_who_is_still_there() {
    let s = duel();
    let p = s.fighter(1).pose.at;
    s.fire("ann", 0, at(p.x, p.y, AIM), 0).assert_success();
    s.pass(BACK_MS);
    s.run("ben", || game().spawn(1)).refused(HoldfastError::TooSoon);
    assert_eq!((s.hurt(1), s.fighter(1).pose.at), (BODY, p));
    s.stay();
    assert_eq!(s.fighter(1).away, 10);
    s.pass(5000);
    assert_eq!(s.fighter(1).away, 5010);
    s.pass(AWAY_MS - 5000);
    s.run("ben", || game().spawn(1)).assert_success();
}

#[test]
fn a_shot_does_nothing_to_someone_who_just_came_back() {
    let s = duel();
    pop(&s, "ann", 0, 1);
    s.pass(BACK_MS);
    for fires in [false, true] {
        s.stay();
        if fires {
            pop(&s, "ann", 0, 1);
            s.pass(BACK_MS);
        }
        s.run("ben", || game().spawn(1)).assert_success();
        let came = s.now.get() / 1_000_000;
        s.pass(10);
        s.put(1, BEN);
        s.pass(came + SHIELD_MS - 1 - s.now.get() / 1_000_000);
        s.fire("ann", 0, at(BEN.x, BEN.y, AIM), 0).assert_success();
        assert_eq!(s.hurt(1), 0);
        // Nor any longer than that, and at an end when they fire.
        if fires {
            s.run("ben", || game().spawn(1)).refused(HoldfastError::TooSoon);
        }
        s.pass(SHOT_MS);
        s.fire("ann", 0, at(BEN.x, BEN.y, AIM), 0).assert_success();
        assert_eq!(s.hurt(1), BODY);
    }
}

#[test]
fn a_shot_of_their_own_ends_the_protection() {
    let s = duel();
    pop(&s, "ann", 0, 1);
    s.pass(BACK_MS);
    s.run("ben", || game().spawn(1)).assert_success();
    s.pass(10);
    s.put(1, BEN);
    s.fire("ann", 0, at(BEN.x, BEN.y, AIM), 0).assert_success();
    assert_eq!((s.hurt(1), s.fighter(1).safe), (0, true));
    s.fire("ben", 1, at(BEN.x, 0, 3000), 0).assert_success();
    s.pass(SHOT_MS);
    s.fire("ann", 0, at(BEN.x, BEN.y, AIM), 0).assert_success();
    assert_eq!((s.hurt(1), s.fighter(1).safe), (BODY, false));
}

#[test]
fn a_shot_in_an_earlier_life_does_not_end_the_protection() {
    let s = duel();
    s.fire("ben", 1, at(BEN.x, BEN.y, 1000), 0).assert_success();
    pop(&s, "ann", 0, 1);
    s.pass(BACK_MS);
    s.run("ben", || game().spawn(1)).assert_success();
    s.pass(10);
    assert!(s.fighter(1).safe);
}

#[test]
fn a_reload_does_not_end_the_protection() {
    let s = duel();
    pop(&s, "ann", 0, 1);
    s.pass(BACK_MS);
    s.run("ben", || game().spawn(1)).assert_success();
    s.pass(10);
    s.put(1, BEN);
    s.reload(1);
    s.fire("ann", 0, at(BEN.x, BEN.y, AIM), 0).assert_success();
    assert_eq!((s.hurt(1), s.fighter(1).safe), (0, true));
}

#[test]
fn shots_hurt_kill_and_count() {
    let s = duel();
    let shoot = || {
        let p = s.fighter(1).pose.at;
        s.fire("ann", 0, at(p.x, p.y, AIM), 0).assert_success();
        s.pass(SHOT_MS);
        let ben = s.fighter(1);
        (ben.armor, ben.health)
    };
    // Armour first, and what is over goes on to health.
    let left = [shoot(), shoot(), shoot(), shoot()];
    assert_eq!(left, [(27, 100), (0, 94), (0, 61), (0, 28)]);
    assert_eq!(shoot(), (0, 0));
    let (ann, ben) = (s.fighter(0), s.fighter(1));
    assert_eq!((ann.kills, ann.rounds), (1, MAGAZINE - 5));
    assert_eq!((ben.alive, ben.deaths), (false, 1));
    // The dead neither walk nor shoot, and come back after a while.
    let there = ben.pose.at;
    s.step("ben", 1, there).refused(HoldfastError::Down);
    s.run("ben", || game().spawn(1)).refused(HoldfastError::TooSoon);
    s.pass(BACK_MS);
    s.run("ben", || game().spawn(1)).assert_success();
    s.pass(10);
    assert_eq!((s.fighter(1).alive, s.hurt(1)), (true, 0));
}

/// The part of someone at `feet` that a level shot at this height meets.
fn zone(high: i32, crouched: bool, aside: i32) -> Option<u32> {
    let feet = at(1000, 500, 259);
    let from = at(feet.x + aside, feet.y - 400, feet.z + high);
    body(from, at(0, 800, 0), feet, crouched).map(|(_, zone)| zone)
}

#[test]
fn a_body_has_four_parts_and_is_lower_when_it_crouches() {
    let standing = [(1, LEG), (89, LEG), (90, STOMACH), (114, STOMACH), (115, CHEST), (149, CHEST), (150, HEAD), (179, HEAD)];
    let crouched = [(1, LEG), (44, LEG), (45, STOMACH), (64, STOMACH), (65, CHEST), (94, CHEST), (95, HEAD), (124, HEAD)];
    for (low, parts, tall) in [(false, standing, 180), (true, crouched, 125)] {
        for (high, part) in parts {
            assert_eq!(zone(high, low, 0), Some(part), "{high}");
            // The head is 26 wide, the rest 50.
            let half = if part == HEAD { 13 } else { 25 };
            assert_eq!((zone(high, low, half - 1), zone(high, low, half)), (Some(part), None), "{high}");
        }
        assert_eq!((zone(tall, low, 0), zone(0, low, 0)), (None, None));
    }
}

#[test]
fn shots_weaken_as_holdfasts_do() {
    for (zone, whole) in [(HEAD, 132.0), (CHEST, 33.0), (STOMACH, 41.0), (LEG, 25.0)] {
        assert_eq!(damage(zone, 0) as f64, whole);
        for far in 0..=34_642 {
            let exact: f64 = whole * 0.97f64.powf(far as f64 / 952.5);
            assert_eq!(damage(zone, far) as f64, exact.round(), "{zone} at {far}: {exact}");
        }
    }
}

#[test]
fn a_hit_says_where_and_how_much() {
    let s = duel();
    // Level at the height of the eyes is the head.
    let shot = s.fire("ann", 0, at(BEN.x, BEN.y, EYE), 0);
    let hit = shot.filter_events::<ShotEvent>(&who("game"))[0].payload().hit.unwrap();
    // 375 cm away, where 132 is 130.4: 60 of it armour.
    assert_eq!(hit, Hit { seat: 1, zone: HEAD, damage: 130, health: 30, armor: 0 });
    s.pass(SHOT_MS);
    s.fire("ann", 0, at(BEN.x, BEN.y, 60), 0).assert_success();
    assert_eq!(s.fighter(1).health, 30 - 25);
}

#[test]
fn the_eyes_and_the_body_are_lower_in_a_crouch() {
    let s = duel();
    let shoot = |stance: u32| {
        let shot = s.run("ann", move || game().fire(0, vec![ANN], at(0, 800, 0), 0, stance));
        shot.assert_success();
        s.pass(SHOT_MS);
        let shot = &shot.filter_events::<ShotEvent>(&who("game"))[0];
        let shot = shot.payload();
        (shot.from.z, shot.stance, shot.hit.map(|h| h.zone))
    };
    assert_eq!(shoot(0), (162, 0, Some(HEAD)));
    assert_eq!(shoot(CROUCHED | 8), (121, 9, Some(CHEST)));
    // Ben ducks: level from standing eyes is over him, from low ones it meets his head.
    pop(&s, "ann", 0, 1);
    kill(&s);
    s.pass(BACK_MS);
    s.run("ben", || game().spawn(1)).assert_success();
    s.pass(10);
    s.put(1, BEN);
    s.told("ben", 1, vec![], CROUCHED).assert_success();
    s.pass(SHIELD_MS);
    s.stay_as(CROUCHED);
    s.pass(REWIND_MS);
    let now = || s.now.get() / 1_000_000;
    let level = |stance: u32| {
        let seen = now();
        let shot = s.run("ann", move || game().fire(0, vec![ANN], at(0, 800, 0), seen, stance));
        s.pass(SHOT_MS);
        shot.filter_events::<ShotEvent>(&who("game"))[0].payload().hit.map(|h| h.zone)
    };
    assert_eq!((level(0), level(CROUCHED)), (None, Some(HEAD)));
}

#[test]
fn a_shot_meets_whoever_stood_when_it_was_seen() {
    let s = duel();
    s.pass(500);
    s.told("ben", 1, vec![], 0).assert_success();
    s.pass(200);
    s.told("ben", 1, vec![], CROUCHED).assert_success();
    s.pass(50);
    let level = |ago: u64| {
        let seen = s.now.get() / 1_000_000 - ago;
        s.run("ann", move || game().fire(0, vec![ANN], at(0, 800, 0), seen, 0)).assert_success();
        s.pass(10);
        s.hurt(1)
    };
    assert_eq!(level(0), 0);
    s.pass(SHOT_MS);
    assert_eq!(level(250), 130);
}

#[test]
fn health_comes_back_after_a_while_and_armour_never() {
    let s = duel();
    for _ in 0..3 {
        s.fire("ann", 0, at(BEN.x, BEN.y, AIM), 0).assert_success();
        s.pass(SHOT_MS);
    }
    let hit = s.now.get() / 1_000_000 - SHOT_MS - 10;
    let after = |ms: u64| {
        s.pass(hit + ms - s.now.get() / 1_000_000);
        let ben = s.fighter(1);
        assert_eq!((ben.armor, ben.hurt), (0, ms));
        ben.health
    };
    assert_eq!([after(HEAL_MS - 1), after(HEAL_MS), after(HEAL_MS + 49), after(HEAL_MS + 50)], [61, 61, 61, 62]);
    assert_eq!([after(HEAL_MS + 1000), after(HEAL_MS + 1949), after(HEAL_MS + 1950)], [81, 99, 100]);
    s.stay();
    // The next hit counts from there, and the wait begins again.
    s.fire("ann", 0, at(BEN.x, BEN.y, AIM), 0).assert_success();
    assert_eq!(s.fighter(1).health, 100 - BODY);
    s.pass(1000);
    assert_eq!(s.fighter(1).health, 100 - BODY);
    // The dead stay so.
    pop(&s, "ann", 0, 1);
    s.pass(HEAL_MS + 2000);
    assert_eq!((s.fighter(1).alive, s.fighter(1).health), (false, 0));
}

#[test]
fn neither_a_step_nor_a_shot_goes_through_a_wall() {
    let s = duel();
    s.put(0, EAST);
    s.put(1, WEST);
    s.pass(1000);
    s.fire("ann", 0, at(WEST.x, WEST.y, AIM), 0).assert_success();
    assert_eq!(s.hurt(1), 0);
    s.step("ann", 0, WEST).refused(HoldfastError::BadStep);
    // It is not too far.
    s.step("ann", 0, at(EAST.x + 320, EAST.y, 0)).assert_success();
}

#[test]
fn no_corner_of_a_step_is_behind_a_wall_from_the_one_before() {
    let s = duel();
    s.put(0, EAST);
    s.pass(1000);
    let near = at(EAST.x, EAST.y - 10, 0);
    for path in [vec![near, WEST], vec![near, WEST, at(WEST.x, WEST.y - 10, 0)]] {
        s.walk("ann", 0, path).refused(HoldfastError::BadStep);
    }
    assert_eq!(s.fighter(0).pose.at, EAST);
}

#[test]
fn a_step_has_few_corners_and_a_ray_an_end() {
    let s = duel();
    let home = s.fighter(0).pose.at;
    s.told("ann", 0, vec![home; PATH + 1], 0).refused(HoldfastError::BadStep);
    s.told("ann", 0, vec![home; PATH], 0).assert_success();
    s.pass(10);
    let fire = |far: i32| s.run("ann", move || game().fire(0, vec![home], at(0, far, 0), 0, 0));
    fire(REACH as i32 + 1).refused(HoldfastError::NotAllowed);
    fire(REACH as i32).assert_success();
}

/// Even for a page that says it saw something older.
#[test]
fn a_shot_hits_nothing_that_was_gone_for_longer_than_it_may_look_back() {
    let s = duel();
    let left = s.fighter(1).pose.at;
    s.step("ben", 1, at(left.x + 200, left.y, 0)).assert_success();
    s.pass(REWIND_MS + 50);
    s.fire("ann", 0, at(left.x, left.y, AIM), REWIND_MS + 100).assert_success();
    assert_eq!(s.hurt(1), 0);
    s.pass(SHOT_MS);
    s.fire("ann", 0, at(left.x + 200, left.y, AIM), REWIND_MS + 5000).assert_success();
    assert_eq!(s.hurt(1), BODY);
}

#[test]
fn the_gun_keeps_its_pace_and_empties() {
    let s = duel();
    let sky = at(350, -1900, 2000);
    s.fire("ann", 0, sky, 0).assert_success();
    // One shot may catch up with the one before, but no more than one.
    s.fire("ann", 0, sky, 0).assert_success();
    s.fire("ann", 0, sky, 0).refused(HoldfastError::NotReady);
    for _ in 2..MAGAZINE {
        s.pass(SHOT_MS);
        s.fire("ann", 0, sky, 0).assert_success();
    }
    s.pass(SHOT_MS);
    s.fire("ann", 0, sky, 0).refused(HoldfastError::NotReady);
    s.reload(0);
    s.pass(EMPTY_MS / 2);
    s.fire("ann", 0, sky, 0).refused(HoldfastError::NotReady);
    s.pass(EMPTY_MS / 2);
    // Each of them tells of the same reload, which counts once.
    for _ in 0..MAGAZINE {
        s.fire("ann", 0, sky, 0).assert_success();
        s.pass(SHOT_MS);
    }
    s.fire("ann", 0, sky, 0).refused(HoldfastError::NotReady);
}

#[test]
fn a_reload_counts_from_when_it_was_begun_whatever_is_said() {
    let sky = || game().fire(0, vec![ANN], at(0, 0, 9000), 0, 0);
    let time = |s: &Session| s.now.get() / 1_000_000;
    // Told so long after it was begun, and how long before it was told it may count from.
    for (late, counts) in [(0, 0), (900, 900), (TOLD_MS, TOLD_MS), (TOLD_MS + 400, TOLD_MS)] {
        let s = duel();
        s.fire("ann", 0, at(350, -1900, 2000), 0).assert_success();
        s.pass(3000);
        let began = time(&s) - late;
        s.run("ann", move || game().step(0, 0, vec![ANN], 0, 0, 0, began)).assert_success();
        s.pass(10);
        // Whoever gets in again has a full gun.
        assert_eq!(s.fighter(0).rounds, MAGAZINE);
        s.pass(RELOAD_MS - BUNCH_MS - counts - 20);
        s.run("ann", sky).refused(HoldfastError::NotReady);
        s.pass(20);
        s.run("ann", sky).assert_success();
        s.pass(10);
        assert_eq!(s.fighter(0).rounds, MAGAZINE - 1);
    }
}

#[test]
fn no_reload_counts_from_before_the_last_shot_or_twice() {
    let s = duel();
    let sky = || game().fire(0, vec![ANN], at(0, 0, 9000), 0, 0);
    let tell = |first, loaded| s.run("ann", move || game().step(0, first, vec![ANN], 0, 0, 0, loaded)).assert_success();
    s.pass(3000);
    s.run("ann", sky).assert_success();
    s.pass(10);
    // A time to come is now.
    tell(0, u64::MAX);
    let told = s.now.get() / 1_000_000;
    s.pass(RELOAD_MS - BUNCH_MS - 10);
    s.run("ann", sky).refused(HoldfastError::NotReady);
    s.pass(10);
    s.run("ann", sky).assert_success();
    s.pass(10);
    assert_eq!(s.fighter(0).rounds, MAGAZINE - 1);
    // The same one again, and one from before it.
    tell(1, told);
    s.pass(10);
    tell(2, told - 1);
    s.pass(10);
    assert_eq!(s.fighter(0).rounds, MAGAZINE - 1);
    // A step that comes twice has no news of where they are, but may have some of the gun.
    tell(2, told + 1);
    s.pass(10);
    assert_eq!(s.fighter(0).rounds, MAGAZINE);
    s.run("ann", sky).refused(HoldfastError::NotReady);
}

#[test]
fn a_shot_and_a_false_time_are_no_quick_reload() {
    let s = duel();
    let sky = || game().fire(0, vec![ANN], at(0, 0, 9000), 0, 0);
    s.pass(3000);
    s.run("ann", sky).assert_success();
    let fired = s.now.get() / 1_000_000;
    s.pass(10);
    s.run("ann", move || game().step(0, 0, vec![ANN], 0, 0, 0, fired - TOLD_MS)).assert_success();
    s.pass(RELOAD_MS - BUNCH_MS - 20);
    s.run("ann", sky).refused(HoldfastError::NotReady);
    s.pass(10);
    s.run("ann", sky).assert_success();
}

#[test]
fn an_empty_gun_told_of_twice_is_no_sooner_full() {
    let s = duel();
    let sky = || game().fire(0, vec![ANN], at(0, 0, 9000), 0, 0);
    for _ in 0..MAGAZINE {
        s.run("ann", sky).assert_success();
        s.pass(SHOT_MS);
    }
    s.pass(TOLD_MS);
    let told = s.now.get() / 1_000_000;
    for more in 0..2 {
        s.run("ann", move || game().step(0, 0, vec![ANN], 0, 0, 0, told - TOLD_MS + more)).assert_success();
        s.pass(10);
    }
    s.pass(EMPTY_MS - TOLD_MS - BUNCH_MS - 30);
    s.run("ann", sky).refused(HoldfastError::NotReady);
    s.pass(10);
    s.run("ann", sky).assert_success();
}

#[test]
fn a_second_reload_starts_from_the_gun_the_first_one_filled() {
    let s = duel();
    let sky = at(350, -1900, 2000);
    for _ in 0..MAGAZINE {
        s.fire("ann", 0, sky, 0).assert_success();
        s.pass(SHOT_MS);
    }
    s.reload(0);
    // The shots between the two never came.
    s.pass(EMPTY_MS);
    s.reload(0);
    s.pass(RELOAD_MS);
    s.fire("ann", 0, sky, 0).assert_success();
}

#[test]
fn a_reload_of_the_last_life_does_not_hold_up_the_next() {
    let s = duel();
    s.reload(0);
    pop(&s, "ben", 1, 0);
    s.pass(BACK_MS);
    s.run("ann", || game().spawn(0)).assert_success();
    s.pass(10);
    let home = s.fighter(0).pose.at;
    s.run("ann", move || game().fire(0, vec![home], at(0, 0, 9000), 0, 0)).assert_success();
    s.pass(10);
    assert_eq!(s.fighter(0).rounds, MAGAZINE - 1);
}

#[test]
fn shots_that_a_reload_overtook_do_not_count_after_it() {
    // The first of a life, and later ones.
    for before in [0, 5] {
        let s = duel();
        let sky = at(350, -1900, 2000);
        for _ in 0..before {
            s.fire("ann", 0, sky, 0).assert_success();
            s.pass(SHOT_MS);
        }
        s.reload(0);
        s.pass(10);
        for _ in 0..3 {
            s.fire("ann", 0, sky, 0).refused(HoldfastError::NotReady);
        }
        s.pass(RELOAD_MS);
        for _ in 0..MAGAZINE {
            s.fire("ann", 0, sky, 0).assert_success();
            s.pass(SHOT_MS);
        }
        s.fire("ann", 0, sky, 0).refused(HoldfastError::NotReady);
    }
}

#[test]
fn a_reload_takes_longer_with_the_gun_empty() {
    for (shots, takes) in [(1, RELOAD_MS), (MAGAZINE - 1, RELOAD_MS), (MAGAZINE, EMPTY_MS)] {
        let s = duel();
        let sky = at(350, -1900, 2000);
        for _ in 0..shots {
            s.fire("ann", 0, sky, 0).assert_success();
            s.pass(SHOT_MS);
        }
        s.pass(BUNCH_MS);
        s.reload(0);
        s.pass(takes - BUNCH_MS - 1);
        s.fire("ann", 0, sky, 0).refused(HoldfastError::NotReady);
        s.fire("ann", 0, sky, 0).assert_success();
        assert_eq!(s.fighter(0).rounds, MAGAZINE - 1);
    }
}

/// The engine runs the call that lost again in the next block, as it does here.
#[test]
fn two_hits_on_one_player_in_a_block_both_count() {
    let s = duel();
    s.enter("cat", 2);
    s.put(2, CAT);
    s.pass(SHIELD_MS);
    s.stay();
    let ben = s.fighter(1).pose.at;
    let shoot = |player: &str, seat: u32, ray: Point| {
        let at = s.fighter(seat).pose.at;
        let seen = s.now.get() / 1_000_000;
        s.run(player, move || game().fire(seat, vec![at], ray, seen, 0))
    };
    let from_cat = at(0, (ben.y - CAT.y) * 2, -160);
    shoot("ann", 0, at(0, 800, -160)).assert_success();
    assert!(!shoot("cat", 2, from_cat).is_success());
    s.pass(10);
    let after_one = s.hurt(1);
    assert!(after_one > 0);
    shoot("cat", 2, from_cat).assert_success();
    s.pass(10);
    assert_eq!(s.hurt(1), 2 * after_one);
}

/// Or the kill would be missing from the score that is kept.
#[test]
fn nobody_leaves_in_the_block_of_their_own_shot() {
    let s = duel();
    let at = s.fighter(0).pose.at;
    let ray = Point { x: 0, y: 800, z: 0 };
    let seen = s.now.get() / 1_000_000;
    s.run("ann", move || game().fire(0, vec![at], ray, seen, 0)).assert_success();
    assert!(!s.run("ann", || game().leave(0)).is_success());
    s.pass(10);
    s.run("ann", || game().leave(0)).assert_success();
}

/// Or they would deny the kill, and be back unhurt before the shooter is.
#[test]
fn nobody_leaves_a_fight() {
    let s = duel();
    let shoot = |s: &Session| {
        let p = s.fighter(1).pose.at;
        s.fire("ann", 0, at(p.x, p.y, AIM), 0).assert_success();
        s.pass(SHOT_MS);
    };
    shoot(&s);
    assert!(s.fighter(1).alive);
    s.run("ben", || game().leave(1)).refused(HoldfastError::TooSoon);
    // Whoever only fired may go.
    s.stay();
    s.pass(HEAL_MS - 200);
    s.run("ben", || game().leave(1)).refused(HoldfastError::TooSoon);
    // Every hit counts anew.
    shoot(&s);
    s.stay();
    s.pass(HEAL_MS - 200);
    s.run("ben", || game().leave(1)).refused(HoldfastError::TooSoon);
    s.pass(200);
    s.run("ben", || game().leave(1)).assert_success();
    s.pass(10);
    assert_eq!(s.fighters().len(), 1);
}

#[test]
fn whoever_went_away_may_leave_soon_after_a_hit() {
    let s = Session::open();
    s.enter("ann", 0);
    s.enter("ben", 1);
    s.put(0, ANN);
    s.put(1, BEN);
    s.pass(AWAY_MS - 1000);
    let p = s.fighter(1).pose.at;
    s.fire("ann", 0, at(p.x, p.y, AIM), 0).assert_success();
    s.pass(10);
    assert!(s.fighter(1).alive && s.hurt(1) > 0);
    s.run("ben", || game().leave(1)).refused(HoldfastError::TooSoon);
    s.pass(1000);
    assert!(!s.fighter(1).alive);
    s.run("ben", || game().leave(1)).assert_success();
}

#[test]
fn a_bot_under_fire_makes_room_at_once() {
    let s = Session::open();
    s.enter("ann", 0);
    s.enter("bot", 1);
    s.put(0, ANN);
    s.put(1, BEN);
    s.pass(SHIELD_MS);
    let p = s.fighter(1).pose.at;
    s.fire("ann", 0, at(p.x, p.y, AIM), 0).assert_success();
    s.pass(10);
    assert!(s.fighter(1).alive && s.hurt(1) > 0);
    s.run("bot", || game().leave(1)).assert_success();
    s.pass(10);
    s.run("ben", || game().join(1)).assert_success();
}

#[test]
fn whoever_is_down_or_past_the_round_may_leave() {
    let s = duel();
    pop(&s, "ann", 0, 1);
    s.run("ben", || game().leave(1)).assert_success();

    let s = duel();
    let ends = s.round().ends;
    let left = || ends - s.now.get() / 1_000_000;
    while left() > 1000 {
        s.stay();
        s.pass((left() - 1000).clamp(1, AWAY_MS / 2));
    }
    let p = s.fighter(1).pose.at;
    s.fire("ann", 0, at(p.x, p.y, AIM), 0).assert_success();
    s.pass(10);
    s.run("ben", || game().leave(1)).refused(HoldfastError::TooSoon);
    // Nobody has ended the round yet.
    s.pass(left());
    s.run("ben", || game().leave(1)).assert_success();
    s.pass(10);
    assert_eq!(s.round().number, 2);
}

#[test]
fn a_shot_hits_what_was_on_the_screen() {
    let s = duel();
    let before = s.fighter(1).pose.at;
    // Ben runs aside; Ann fires at where they stood 200 ms ago.
    for i in 1..=2 {
        s.pass(100);
        s.step("ben", 1, at(before.x + 60 * i, before.y, 0)).assert_success();
    }
    let aim = at(before.x, before.y, AIM);
    s.fire("ann", 0, aim, 0).assert_success();
    assert_eq!(s.hurt(1), 0);
    s.pass(SHOT_MS);
    s.fire("ann", 0, aim, 210 + SHOT_MS).assert_success();
    assert_eq!(s.hurt(1), BODY);
}

#[test]
fn a_player_who_steps_in_every_block_can_be_hit() {
    let s = duel();
    let p = s.fighter(1).pose.at;
    for _ in 0..60 {
        s.told("ben", 1, vec![], 0).assert_success();
        s.pass(10);
    }
    for (shots, ago) in [0, 150, REWIND_MS].into_iter().enumerate() {
        s.fire("ann", 0, at(p.x, p.y, AIM), ago).assert_success();
        assert_eq!(s.hurt(1), BODY * (shots as u32 + 1), "{ago} ms ago");
        s.pass(SHOT_MS);
    }
}

#[test]
fn a_runner_who_steps_in_every_block_is_where_they_were() {
    let s = duel();
    let home = s.fighter(1).pose.at;
    s.pass(1000);
    let mut been = vec![];
    for n in 1..=60 {
        let on = Point { x: home.x - 5 * n * home.x.signum(), ..home };
        s.step("ben", 1, on).assert_success();
        been.push(on);
        s.pass(10);
    }
    let then = been[been.len() - 30];
    s.fire("ann", 0, at(then.x, then.y, AIM), 300).assert_success();
    assert_eq!(s.hurt(1), BODY);
}

#[test]
fn the_twentieth_kill_wins_and_no_other() {
    let s = duel();
    for kills in 1..KILLS {
        kill(&s);
        assert_eq!((s.round().number, s.fighter(0).kills), (1, kills));
    }
    kill(&s);
    assert_eq!(s.round().number, 2);
    assert_eq!(s.standings(), [Winner { player: who("ann"), wins: 1 }]);
}

#[test]
fn nothing_counts_once_the_time_is_up() {
    let s = duel();
    s.enter("cat", 2);
    kill(&s);
    let ends = s.round().ends;
    s.pass(ends - 10 - s.now.get() / 1_000_000);
    s.stay();
    let p = s.fighter(0).pose.at;
    s.pass(ends - s.now.get() / 1_000_000);
    s.fire("cat", 2, at(p.x, p.y, AIM), 0).refused(HoldfastError::RoundOver);
    s.told("cat", 2, vec![], 0).refused(HoldfastError::RoundOver);
    s.run("ben", || game().spawn(1)).refused(HoldfastError::RoundOver);
    s.run("anyone", || game().end()).assert_success();
    s.pass(10);
    assert_eq!(s.standings(), [Winner { player: who("ann"), wins: 1 }]);
}

#[test]
fn the_rest_counts_from_when_the_round_was_over() {
    for late in [REST_MS / 2, REST_MS + 1000] {
        let s = duel();
        pop(&s, "ann", 0, 1);
        s.run("ann", || game().leave(0)).assert_success();
        let over = s.round().ends;
        s.pass(over + late - s.now.get() / 1_000_000);
        s.run("cat", || game().join(2)).assert_success();
        s.pass(10);
        let starts = s.round().starts;
        if late < REST_MS {
            assert_eq!(starts, over + REST_MS);
            s.run("cat", || game().spawn(2)).refused(HoldfastError::RoundOver);
            s.pass(starts - s.now.get() / 1_000_000);
        }
        s.run("cat", || game().spawn(2)).assert_success();
    }
}

#[test]
fn two_quick_steps_hide_nobody() {
    let s = duel();
    let home = s.fighter(1).pose.at;
    let aside = Point { x: home.x - 390 * home.x.signum(), ..home };
    s.pass(1000);
    s.step("ben", 1, home).assert_success();
    s.pass(10);
    s.step("ben", 1, aside).assert_success();
    s.pass(400);
    s.step("ben", 1, aside).assert_success();
    s.pass(10);
    s.fire("ann", 0, at(home.x, home.y, AIM), 300).assert_success();
    assert_eq!(s.hurt(1), 0);
    s.pass(SHOT_MS);
    s.fire("ann", 0, at(aside.x, aside.y, AIM), 250).assert_success();
    assert_eq!(s.hurt(1), BODY - 1);
}

#[test]
fn halfway_through_a_step_they_are_halfway() {
    let s = duel();
    let home = s.fighter(1).pose.at;
    let off = |far: i32| at(home.x - far * home.x.signum(), home.y, 0);
    s.pass(1000);
    s.step("ben", 1, home).assert_success();
    s.pass(GLIDE_MS);
    s.step("ben", 1, off(390)).assert_success();
    let then = s.now.get() / 1_000_000 - GLIDE_MS / 2;
    s.pass(10);
    for (far, hurt) in [(0, 0), (390, 0), (195, BODY)] {
        let p = off(far);
        s.fire("ann", 0, at(p.x, p.y, AIM), s.now.get() / 1_000_000 - then).assert_success();
        assert_eq!(s.hurt(1), hurt, "{far} from home");
        s.pass(SHOT_MS);
    }
}

#[test]
fn nobody_waits_for_the_start_of_someone_who_left_the_page() {
    let s = Session::open();
    for (seat, name) in ["gone", "away", "ann"].into_iter().enumerate() {
        s.run(name, move || game().join(seat as u32)).assert_success();
    }
    s.pass(AWAY_MS);
    // The other two are still seated, and could come back in this very block.
    for (seat, name) in ["gone", "away", "ann"].into_iter().enumerate().rev() {
        s.run(name, move || game().spawn(seat as u32)).assert_success();
    }
    s.pass(10);
    let places: Vec<Point> = (0..3).map(|n| s.fighter(n).pose.at).collect();
    assert!(places[0] != places[1] && places[1] != places[2] && places[0] != places[2]);
}

#[test]
fn a_player_who_went_away_is_not_there() {
    let s = duel();
    let p = s.fighter(1).pose.at;
    s.pass(AWAY_MS);
    let me = s.fighter(0).pose.at;
    // Ann was silent as long, and comes back as from a death.
    s.step("ann", 0, me).refused(HoldfastError::Down);
    s.run("ann", || game().spawn(0)).assert_success();
    s.pass(10);
    s.seated.borrow_mut().retain(|(name, _)| name == "ann");
    s.put(0, me);
    assert!(!s.fighter(1).alive);
    s.fire("ann", 0, at(p.x, p.y, AIM), 0).assert_success();
    assert_eq!((s.fighter(0).kills, s.fighter(1).health), (0, HEALTH));
    s.run("ben", || game().spawn(1)).assert_success();
}

#[test]
fn a_round_won_is_kept_on_stellar() {
    let s = duel();
    win(&s);
    assert_eq!(s.round().number, 2);
    // Nobody plays while the scores are read.
    s.run("ann", || game().spawn(0)).refused(HoldfastError::RoundOver);
    assert_eq!(s.standings(), [Winner { player: who("ann"), wins: 1 }]);
    let sent = s.run("anyone", || port().delegation(1)).assert_return_as::<Option<Delegation>>();
    assert_eq!(sent.unwrap().commits, 1);
    s.pass(REST_MS);
    for (name, seat) in [("ann", 0), ("ben", 1)] {
        s.run(name, move || game().spawn(seat)).assert_success();
        s.pass(10);
    }
    assert_eq!((s.fighter(0).kills, s.fighter(1).deaths), (0, 0));
    // One kill is enough when the time is up, and a draw is nobody's.
    s.put(0, ANN);
    s.put(1, BEN);
    pop(&s, "ann", 0, 1);
    s.pass(ROUND_MS);
    s.run("anyone", || game().end()).assert_success();
    s.pass(10);
    assert_eq!(s.standings(), [Winner { player: who("ann"), wins: 2 }]);
    s.run("anyone", || FlybyAppClient::new(&who("game")).flyby_release(1)).refused(HoldfastError::NotAllowed);
    s.run("operator", || FlybyAppClient::new(&who("game")).flyby_release(1)).assert_success();
    s.pass(10);
    // With no room on Stellar to keep a win in, nobody sits down.
    s.run("cat", || game().join(2)).refused(HoldfastError::WrongRoom);
}

#[test]
fn a_round_won_by_a_bot_is_not_kept() {
    let s = Session::open();
    s.enter("bot", 0);
    s.enter("ben", 1);
    s.put(0, ANN);
    s.put(1, BEN);
    s.pass(SHIELD_MS);
    s.stay();
    pop(&s, "bot", 0, 1);
    s.pass(ROUND_MS);
    let ended = s.run("anyone", || game().end());
    ended.assert_success();
    // Whoever plays is told who won all the same.
    let winners: Vec<_> = ended.filter_events::<RoundEvent>(&who("game")).iter().map(|e| e.payload().winner).collect();
    assert_eq!(winners, [Some(who("bot"))]);
    s.pass(10);
    assert_eq!(s.standings(), []);
    let sent = s.run("anyone", || port().delegation(1)).assert_return_as::<Option<Delegation>>();
    assert_eq!(sent.unwrap().commits, 0);
}

#[test]
fn only_the_port_brings_the_games_own_room_and_only_once() {
    let bring = |s: &Session, caller: &str, delegation: u64, app: StellarAddress, state: &[u8]| {
        let state: State = state.try_into().unwrap();
        s.run(caller, move || {
            let key = b"room".as_slice().try_into().unwrap();
            let data = [].as_slice().try_into().unwrap();
            FlybyAppClient::new(&who("game")).flyby_receive(delegation, &app, key, state, data)
        })
    };
    let known = [who("ann").as_ref(), &3u32.to_be_bytes()].concat();
    let s = Session::open_with(&known);
    let release = |caller: &str, delegation: u64| {
        s.run(caller, move || FlybyAppClient::new(&who("game")).flyby_release(delegation))
    };
    bring(&s, "port", 2, HOME, &[]).refused(HoldfastError::WrongRoom);
    release("operator", 2).refused(HoldfastError::WrongRoom);
    release("operator", 1).assert_success();
    s.pass(10);
    release("operator", 1).refused(HoldfastError::WrongRoom);
    bring(&s, "operator", 2, HOME, &[]).refused(HoldfastError::NotAllowed);
    bring(&s, "port", 2, StellarAddress::Contract([9; 32]), &[]).refused(HoldfastError::Stranger);
    bring(&s, "port", 2, HOME, &known[1..]).refused(HoldfastError::BadState);
    assert_eq!(s.standings(), [Winner { player: who("ann"), wins: 3 }]);
    bring(&s, "port", 2, HOME, &[]).assert_success();
    s.pass(10);
    assert!(s.standings().is_empty());
    s.enter("ann", 0);
}

#[test]
fn nobody_wins_a_round_that_ends_after_the_room_closed() {
    let s = duel();
    pop(&s, "ann", 0, 1);
    s.run("operator", || FlybyAppClient::new(&who("game")).flyby_release(1)).assert_success();
    s.pass(ROUND_MS);
    let ended = s.run("anyone", || game().end());
    let told = ended.filter_events::<RoundEvent>(&who("game"));
    assert_eq!(told.len(), 1);
    assert!(told[0].payload().winner.is_none());
    s.pass(10);
    assert!(s.standings().is_empty());
}

/// Nobody may have ended it yet when the standings go home.
#[test]
fn a_round_whose_time_is_up_counts_before_the_room_closes() {
    let s = duel();
    pop(&s, "ann", 0, 1);
    s.pass(ROUND_MS);
    let sent = s.run("operator", || FlybyAppClient::new(&who("game")).flyby_release(1));
    let sent = sent.filter_events::<CommitEvent>(&who("port"));
    let last = sent.last().unwrap().payload();
    assert!(last.release);
    assert_eq!(last.state.as_slice(), [who("ann").as_ref(), &1u32.to_be_bytes()].concat());
    s.pass(10);
    assert_eq!(s.standings(), [Winner { player: who("ann"), wins: 1 }]);
}

#[test]
fn there_is_no_ninth_seat() {
    let s = duel();
    for seat in [SEATS, u32::MAX] {
        s.run("carl", move || game().join(seat)).refused(HoldfastError::SeatTaken);
    }
    s.run("carl", || game().join(SEATS - 1)).assert_success();
}

#[test]
fn whoever_takes_a_seat_that_was_left_starts_afresh() {
    let s = duel();
    s.fire("ann", 0, at(BEN.x, BEN.y, AIM), 0).assert_success();
    s.fire("ben", 1, at(1000, 1000, AIM), 0).assert_success();
    s.run("ann", || game().leave(1)).refused(HoldfastError::NotAllowed);
    s.stay();
    s.pass(HEAL_MS);
    s.run("ben", || game().leave(1)).assert_success();
    s.pass(10);
    s.told("ben", 1, vec![], 0).refused(HoldfastError::NotAllowed);
    s.seated.borrow_mut().retain(|(name, _)| name == "ann");
    // At once, and Ben may sit down elsewhere.
    s.enter("cat", 1);
    let cat = s.fighter(1);
    assert_eq!((cat.player, cat.health, cat.rounds, cat.deaths), (who("cat"), HEALTH, MAGAZINE, 0));
    // Nobody heals by leaving and coming back faster than from a death.
    s.run("ben", || game().join(2)).assert_success();
    s.pass(10);
    s.run("ben", || game().spawn(2)).refused(HoldfastError::TooSoon);
    s.pass(BACK_MS);
    s.run("ben", || game().spawn(2)).assert_success();
}

#[test]
fn whoever_takes_the_seat_of_someone_away_is_unhurt() {
    let s = duel();
    let p = s.fighter(1).pose.at;
    s.fire("ann", 0, at(p.x, p.y, AIM), 0).assert_success();
    assert_eq!(s.hurt(1), BODY);
    s.pass(AWAY_MS);
    for seat in 2..SEATS {
        s.run(&format!("p{seat}"), move || game().join(seat)).assert_success();
        s.pass(10);
    }
    s.seated.borrow_mut().clear();
    s.enter("cat", 1);
    let cat = s.fighter(1);
    assert_eq!((cat.player, cat.alive, cat.health), (who("cat"), true, HEALTH));
}

#[test]
fn the_dead_do_not_shoot() {
    let s = duel();
    kill(&s);
    s.pass(SHOT_MS);
    let p = s.fighter(0).pose.at;
    s.fire("ben", 1, at(p.x, p.y, AIM), 0).refused(HoldfastError::Down);
    assert_eq!(s.hurt(0), 0);
}

#[test]
fn those_who_come_in_one_block_stand_apart() {
    let s = Session::open();
    let names: Vec<String> = (0..SEATS).map(|n| format!("player {n}")).collect();
    let apart = |seats: std::ops::Range<u32>| {
        let places: Vec<Point> = seats.map(|n| s.fighter(n).pose.at).collect();
        for (i, a) in places.iter().enumerate() {
            for b in &places[..i] {
                assert!(apart(*a, *b) > 500 * 500, "{places:?}");
            }
        }
    };
    for (seat, name) in names.iter().enumerate() {
        s.run(name, move || game().join(seat as u32)).assert_success();
    }
    s.pass(10);
    // Half of them, and then the rest around those.
    for half in [0..4, 4..SEATS] {
        for seat in half.clone() {
            s.run(&names[seat as usize], move || game().spawn(seat)).assert_success();
        }
        s.pass(10);
        apart(0..half.end);
    }
}

#[test]
fn nobody_wins_a_draw() {
    let s = duel();
    for (name, seat, foe) in [("ann", 0, 1), ("ben", 1, 0)] {
        while s.fighter(foe).alive {
            let p = s.fighter(foe).pose.at;
            s.fire(name, seat, at(p.x, p.y, AIM), 0).assert_success();
            s.pass(SHOT_MS);
        }
        if seat == 0 {
            s.pass(BACK_MS);
            s.run("ben", || game().spawn(1)).assert_success();
            s.pass(10);
            s.put(1, BEN);
        }
    }
    assert_eq!((s.fighter(0).kills, s.fighter(1).kills), (1, 1));
    s.pass(ROUND_MS);
    s.run("anyone", || game().end()).assert_success();
    s.pass(10);
    assert_eq!(s.round().number, 2);
    assert!(s.standings().is_empty());
}

#[test]
fn full_standings_make_room_only_for_more_wins() {
    let others = |last: u32| -> Vec<Winner> {
        let wins = |i: usize| if i + 1 == WINNERS { last } else { 5 };
        (0..WINNERS).map(|i| Winner { player: who(&format!("winner {i}")), wins: wins(i) }).collect()
    };
    for (last, kept) in [(1, false), (0, true)] {
        let before = others(last);
        let state: Vec<u8> = before
            .iter()
            .flat_map(|w| [w.player.as_slice(), &w.wins.to_be_bytes()].concat())
            .collect();
        let s = duel_in(&state);
        win(&s);
        let mut after = before;
        if kept {
            after[WINNERS - 1] = Winner { player: who("ann"), wins: 1 };
        }
        assert_eq!(s.standings(), after);
        // Wins count also for someone who is not in them yet.
        s.pass(REST_MS);
        for (name, seat) in [("ann", 0), ("ben", 1)] {
            s.run(name, move || game().spawn(seat)).assert_success();
            s.pass(10);
        }
        s.put(0, ANN);
        s.put(1, BEN);
        s.pass(SHIELD_MS);
        win(&s);
        after[WINNERS - 1] = Winner { player: who("ann"), wins: 2 };
        assert_eq!(s.standings(), after);
    }
}

#[test]
fn a_winner_known_from_stellar_counts_on() {
    let known = [("dan", 6), ("ann", 5), ("eve", 5)].map(|(name, wins)| Winner { player: who(name), wins });
    let state: Vec<u8> = known
        .iter()
        .flat_map(|w| [w.player.as_slice(), &w.wins.to_be_bytes()].concat())
        .collect();
    let s = duel_in(&state);
    win(&s);
    let [dan, _, eve] = known;
    assert_eq!(s.standings(), [dan, Winner { player: who("ann"), wins: 6 }, eve]);
}

#[test]
fn an_idle_seat_can_be_taken_and_a_late_round_ended() {
    let s = Session::open();
    s.enter("ann", 0);
    s.run("anyone", || game().end()).refused(HoldfastError::TooSoon);
    for seat in 1..SEATS - 1 {
        s.run(&format!("p{seat}"), move || game().join(seat)).assert_success();
        s.pass(10);
    }
    s.pass(AWAY_MS + 10);
    // Nobody loses a seat, and what they scored, while another one is empty.
    s.run("ben", || game().join(0)).refused(HoldfastError::SeatTaken);
    s.run("cal", || game().join(SEATS - 1)).assert_success();
    s.pass(10);
    s.run("ben", || game().join(SEATS - 1)).refused(HoldfastError::SeatTaken);
    s.enter("ben", 0);
    assert_eq!(s.fighter(0).player, who("ben"));
    s.pass(ROUND_MS);
    s.run("anyone", || game().end()).assert_success();
    s.pass(10);
    let round: Round = s.run("anyone", || game().round()).assert_return_as();
    assert_eq!(round.number, 2);
    // Nobody scored, so nobody won.
    let best: Vec<Winner> = s.run("anyone", || game().standings()).assert_return_as();
    assert!(best.is_empty());
}

/// All seats taken for long enough that everyone's trail is full, by standings that are full too.
fn full_room() -> Session {
    let state: Vec<u8> = (0..WINNERS as u32)
        .flat_map(|i| [who(&format!("winner {i}")).as_ref(), &(100 - i).to_be_bytes()].concat())
        .collect();
    let s = duel_in(&state);
    for seat in 2..SEATS {
        s.enter(&format!("p{seat}"), seat);
    }
    s
}

fn fill_trails(s: &Session) {
    for _ in 0..30 {
        s.stay();
        s.pass(50);
    }
}

#[test]
fn a_full_room_fits_in_the_memory_of_a_call() {
    let s = full_room();
    for _ in 1..KILLS {
        kill(&s);
    }
    s.pass(BACK_MS);
    s.run("ben", || game().spawn(1)).assert_success();
    s.pass(10);
    s.put(1, BEN);
    s.pass(SHIELD_MS);
    fill_trails(&s);
    if s.fighter(0).rounds < 6 {
        s.reload(0);
        s.pass(EMPTY_MS);
    }
    for seat in 2..SEATS {
        let from = s.fighter(seat).pose.at;
        s.run(&format!("p{seat}"), move || game().fire(seat, vec![from; PATH], at(0, 0, 9000), 0, 0)).assert_success();
    }
    pop(&s, "ann", 0, 1);
    assert_eq!((s.round().number, s.standings().len()), (2, WINNERS));
}

#[test]
fn anyone_can_come_into_a_full_room_after_a_round() {
    let s = full_room();
    kill(&s);
    fill_trails(&s);
    // Everyone is away by the end of the round, which nobody told the contract of.
    s.pass(ROUND_MS);
    s.run("cat", || game().join(7)).assert_success();
    s.pass(10);
    assert_eq!((s.round().number, s.fighter(7).player), (2, who("cat")));
    s.pass(REST_MS);
    s.run("cat", || game().spawn(7)).assert_success();
    s.run("ann", || game().leave(0)).assert_success();
}

/// Pseudo-random numbers from `low` to `high`, the same ones each time.
struct Dice(u64);

impl Dice {
    fn roll(&mut self, low: i32, high: i32) -> i32 {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        low + (self.0 % (high - low + 1) as u64) as i32
    }

    /// Near a side of one of the boxes, as on open ground every sum gives the same.
    fn place(&mut self) -> Point {
        let b = block(self.roll(0, BOXES.len() as i32 - 1) as usize);
        let mut near = |low: i32, high: i32, by: i32| {
            let edge = if self.roll(0, 1) == 0 { low } else { high };
            edge + self.roll(-by, by)
        };
        at(near(b.low.x, b.high.x, 200), near(b.low.y, b.high.y, 200), near(b.low.z, b.high.z, 200))
    }
}

#[test]
fn the_grid_finds_what_a_look_at_every_box_does() {
    let all: Vec<Block> = (0..BOXES.len()).map(block).collect();
    let covers = |b: &Block, p: Point, half: i32| {
        b.low.x < p.x + half && b.high.x > p.x - half && b.low.y < p.y + half && b.high.y > p.y - half
    };
    let mut dice = Dice(42);
    let (mut blocked, mut stopped, mut stood, mut held) = (0, 0, 0, 0);
    for _ in 0..20_000 {
        let from = dice.place();
        let step = |dice: &mut Dice| dice.roll(-400, 400) / dice.roll(1, 20);
        let to = at(from.x + step(&mut dice), from.y + step(&mut dice), from.z + step(&mut dice));

        let ground = if to.x <= QUAY { 0 } else { BED };
        let under = all.iter().filter(|b| covers(b, to, RADIUS) && b.high.z <= to.z + STEP_UP);
        let under = under.map(|b| b.high.z).fold(ground, i32::max);
        assert_eq!(floor(to), under, "{to:?}");
        stood += (under != ground) as u32;

        let reach = all.iter().filter(|b| covers(b, to, RADIUS + GRASP) && b.high.z <= from.z + CLIMB);
        let reach = reach.map(|b| b.high.z).max();
        assert_eq!(ledge(to, from.z), reach, "{to:?}");
        held += reach.is_some() as u32;

        let half = RADIUS - 2;
        let way = at(to.x - from.x, to.y - from.y, to.z - from.z);
        let free = all.iter().all(|b| {
            let low = at(b.low.x - half, b.low.y - half, b.low.z - LOW);
            let high = at(b.high.x + half, b.high.y + half, b.high.z - STEP_UP);
            let within = |v: i32, low: i32, high: i32| low <= v && v < high;
            let stands = within(to.x, low.x, high.x) && within(to.y, low.y, high.y) && within(to.z, low.z, high.z);
            !stands && enters(from, way, low, high).is_none()
        });
        assert_eq!(passes(from, to), free, "{from:?} {to:?}");
        blocked += !free as u32;

        // Along an axis too, where a shot can lie in the face of a box or the edge of a cell.
        let far = [300, 5000, REACH as i32][dice.roll(0, 2) as usize];
        let way = |dice: &mut Dice| if dice.roll(0, 3) == 0 { 0 } else { dice.roll(-far, far) };
        let ray = at(way(&mut dice), way(&mut dice), way(&mut dice) / 4);
        let wall_at = all.iter().filter(|b| !b.bare).filter_map(|b| enters(from, ray, b.low, b.high));
        let wall_at = wall_at.fold(1 << 20, i32::min);
        assert_eq!(wall(from, ray), wall_at, "{from:?} {ray:?}");
        stopped += (wall_at < 1 << 20) as u32;
    }
    // Enough of either answer for that to say something.
    for count in [blocked, stopped, stood, held] {
        assert!((1000..19_000).contains(&count), "{:?}", [blocked, stopped, stood, held]);
    }
}

/// `BUILT=1 cargo test -p holdfast -- --ignored --nocapture` prints them.
#[test]
#[ignore = "a measurement"]
fn costs() {
    let s = Session::open();
    for seat in 0..SEATS {
        s.enter(&format!("p{seat}"), seat);
    }
    let measure = |what: &str, seat: u32, call: Box<dyn FnOnce() + std::panic::UnwindSafe>| {
        let ran = s.run(&format!("p{seat}"), move || {
            let before = gas_remaining();
            call();
            before - gas_remaining()
        });
        let stack = ran.rv32_stack_usage().and_then(|stack| stack.bytes_used());
        println!("{what}: {} gas, {stack:?} bytes of stack", ran.assert_return_as::<u64>());
        s.pass(200);
    };
    // Everyone's trail is full, and they fired since their last step.
    for _ in 0..30 {
        s.stay();
        s.pass(40);
    }
    // Where the most boxes are: at the ship's bow, on its deck.
    let crowd = |p: &Point| (0..BOXES.len()).map(block).filter(|b| b.low.x < p.x + 300 && b.high.x > p.x - 300 && b.low.y < p.y + 300 && b.high.y > p.y - 300).count();
    let decks = (0..BOXES.len()).map(block).map(|b| at((b.low.x + b.high.x) / 2, (b.low.y + b.high.y) / 2, b.high.z));
    let deck = decks.filter(|p| inside(*p) && passes(*p, *p) && floor(*p) == p.z && passes(*p, at(p.x, p.y + 24, p.z)));
    let deck = deck.max_by_key(crowd).unwrap();
    for (name, place) in [("in the yard", ANN), ("on the ship", deck)] {
        s.put(0, place);
        s.pass(1000);
        for corners in [0, 1, 4, 16] {
            let path = (0..corners).map(|n| at(place.x, place.y + 24 * ((n + 1) % 2), place.z)).collect();
            let first = s.fighter(0).told;
            measure(&format!("step of {corners} {name}"), 0, Box::new(move || game().step(0, first, path, 0, 0, 0, 0)));
            s.pass(1000);
        }
    }
    // Every end of the path is tried, and each is too high only at its last corner.
    s.put(0, deck);
    s.pass(1000);
    let mut path: Vec<Point> = (0..PATH as i32).map(|n| at(deck.x, deck.y + 24 * (n % 2), deck.z)).collect();
    path[PATH - 1].z += JUMP + 1;
    measure("shot refused at the end of 16", 0, Box::new(move || {
        assert!(game().try_fire(0, path, at(0, 1000, 0), 0, 0).is_err());
    }));
    for (name, place, ray) in [
        ("near", ANN, at(0, 1500, -100)),
        ("long, over everything", ANN, at(-20_000, 13_000, 9000)),
        ("long, along the yard", at(-6100, -4100, 0), at(20_000, 13_000, 0)),
        ("from the ship", deck, at(-300, 20_000, 3000)),
    ] {
        s.put(0, place);
        for seat in 1..SEATS {
            let from = s.fighter(seat).pose.at;
            s.run(&format!("p{seat}"), move || game().fire(seat, vec![from], at(0, 0, 20_000), 0, 0));
        }
        s.pass(200);
        let seen = s.now.get() / 1_000_000 - REWIND_MS;
        measure(&format!("shot {name}"), 0, Box::new(move || game().fire(0, vec![place], ray, seen, 0)));
    }
    s.stay();
    s.pass(AWAY_MS);
    measure("coming back", 0, Box::new(|| game().spawn(0)));
    let round = s.round();
    s.pass(round.ends - s.now.get() / 1_000_000);
    measure("end of a round", 0, Box::new(|| game().end()));
}
