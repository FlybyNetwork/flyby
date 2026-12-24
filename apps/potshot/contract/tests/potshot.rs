use flyby_engine::*;
use potshot::arena::*;
use potshot::*;
use thruput_sdk::*;

const HOME: StellarAddress = StellarAddress::Contract([7; 32]);

fn who(name: &str) -> ContractAddress {
    ContractAddress::named(name)
}

fn port() -> FlybyPortClient {
    FlybyPortClient::new(&who("port"))
}

fn game() -> PotshotClient {
    PotshotClient::new(&who("game"))
}

trait Refused {
    fn refused(&self, why: PotshotError);
}

impl Refused for TransactResult {
    fn refused(&self, why: PotshotError) {
        assert_eq!(self.assert_abort_as::<PotshotError>(), why);
    }
}

struct Session {
    chain: TestEnvironmentHandle,
    now: std::cell::Cell<u64>,
}

impl Session {
    fn open() -> Self {
        let chain = TestEnvironment::no_cost();
        flyby_port::register_mock_contract(&chain).deploy_contract_to(&who("port"));
        potshot::register_mock_contract(&chain).deploy_contract_to(&who("game"));
        let now = chain
            .transact(|tx| tx.call(&who("anyone")).run(get_block_timepoint))
            .assert_return_as::<TimePoint>();
        let s = Session {
            chain,
            now: std::cell::Cell::new(*now),
        };
        s.run("operator", || {
            port().initialize(&who("operator"));
            game().initialize(&Config {
                port: Address::new(who("port")),
                home: HOME,
            });
        })
        .assert_success();
        s.pass(10);
        s.run("operator", || {
            let key = b"room".as_slice().try_into().unwrap();
            let none = [].as_slice().try_into().unwrap();
            let data = [].as_slice().try_into().unwrap();
            port().receive(1, &who("game"), &HOME, key, none, data)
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

    fn enter(&self, player: &str, seat: u32) {
        self.run(player, move || game().join(seat)).assert_success();
        self.pass(10);
        self.run(player, move || game().spawn(seat)).assert_success();
        self.pass(10);
    }

    fn fighter(&self, seat: u32) -> Fighter {
        let all: Vec<Fighter> = self.run("anyone", || game().fighters()).assert_return_as();
        all.into_iter().find(|f| f.seat == seat).unwrap()
    }

    fn step(&self, player: &str, seat: u32, at: Point) -> TransactResult {
        self.run(player, move || game().step(seat, vec![at], 0, 0))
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
        let shot = self.run(player, move || game().fire(seat, at, ray, seen));
        // Reads see what a block did only after it.
        self.pass(10);
        shot
    }

    /// Walks along the floor in long strides.
    fn walk(&self, player: &str, seat: u32, to: Point) {
        loop {
            let at = self.fighter(seat).pose.at;
            let far = distance(at, to);
            if far == 0 {
                return;
            }
            let part = far.min(240);
            let next = Point {
                x: at.x + (to.x - at.x) * part / far,
                y: at.y + (to.y - at.y) * part / far,
                z: 0,
            };
            self.pass(400);
            let next = if part == far { to } else { next };
            self.step(player, seat, next).assert_success();
        }
    }
}

fn at(x: i32, y: i32, z: i32) -> Point {
    Point { x, y, z }
}

/// Ann and Ben a few metres apart on open floor, past Ben's shield.
fn duel() -> Session {
    let s = Session::open();
    s.enter("ann", 0);
    s.enter("ben", 1);
    let (a, b) = (s.fighter(0).pose.at, s.fighter(1).pose.at);
    assert_ne!(a, b);
    // Along the outer edge, where nothing stands.
    let edge = |p: Point| at(1750 * p.x.signum(), 1750 * p.y.signum(), 0);
    let round = |name: &str, seat: u32, to: Point| {
        let from = s.fighter(seat).pose.at;
        if from.x != 0 && from.y != 0 {
            s.walk(name, seat, edge(from));
        }
        let now = s.fighter(seat).pose.at;
        if now.y.abs() == 1750 {
            s.walk(name, seat, at(-1750, now.y, 0));
        } else {
            s.walk(name, seat, at(now.x.signum() * 1750, 1750, 0));
            s.walk(name, seat, at(-1750, 1750, 0));
        }
        s.walk(name, seat, to);
    };
    round("ann", 0, at(-1750, 600, 0));
    round("ben", 1, at(-1750, 1000, 0));
    s.pass(2000);
    s
}

#[test]
fn every_start_is_clear_and_has_its_twin() {
    for start in STARTS {
        assert!(passes(start, start), "{start:?}");
        let twin = at(-start.x, -start.y, start.z);
        assert!(STARTS.contains(&twin), "{start:?}");
    }
    for b in BLOCKS {
        let twin = Block {
            low: at(-b.high.x, -b.high.y, b.low.z),
            high: at(-b.low.x, -b.low.y, b.high.z),
        };
        assert!(BLOCKS.contains(&twin), "{b:?}");
    }
}

#[test]
fn nobody_walks_through_a_wall() {
    // The long wall at y 1000, from both sides.
    assert!(!passes(at(-600, 900, 0), at(-600, 1100, 0)));
    assert!(!passes(at(-600, 900, 0), at(-600, 990, 0)));
    assert!(passes(at(-600, 900, 0), at(-500, 900, 0)));
    assert!(!passes(at(1800, 0, 0), at(1870, 0, 0)));
    // Up the steps to the deck, but not up its side.
    assert!(passes(at(-750, 200, 0), at(-650, 200, 40)));
    assert!(passes(at(-410, 200, 120), at(-300, 200, 160)));
    assert!(!passes(at(0, -450, 0), at(0, -300, 160)));
}

#[test]
fn a_player_moves_no_faster_than_running() {
    let s = Session::open();
    s.enter("ann", 0);
    let from = s.fighter(0).pose.at;
    let inward = |far: i32| at(from.x - from.x.signum() * far, from.y, 0);
    s.pass(90);
    // A tenth of a second at 640 cm a second.
    s.step("ann", 0, inward(66)).refused(PotshotError::BadStep);
    s.step("ann", 0, inward(62)).assert_success();
    s.step("ann", 0, inward(80)).refused(PotshotError::BadStep);
    // Time standing still is saved, but only so much of it.
    s.pass(5000);
    s.step("ann", 0, inward(62 + LEASH + 2)).refused(PotshotError::BadStep);
    s.step("ann", 0, inward(62 + LEASH)).assert_success();
}

#[test]
fn a_jump_has_a_height_and_an_end() {
    let s = Session::open();
    s.enter("ann", 0);
    let from = s.fighter(0).pose.at;
    let up = |z: i32| at(from.x, from.y, z);
    s.pass(400);
    s.step("ann", 0, up(JUMP + 1)).refused(PotshotError::BadStep);
    s.step("ann", 0, up(JUMP)).assert_success();
    s.pass(AIR_MS);
    s.step("ann", 0, up(JUMP - 1)).refused(PotshotError::BadStep);
    s.step("ann", 0, up(0)).assert_success();
    s.pass(100);
    s.step("ann", 0, up(40)).assert_success();
}

#[test]
fn only_the_player_moves_their_seat() {
    let s = Session::open();
    s.enter("ann", 0);
    let here = s.fighter(0).pose.at;
    s.step("ben", 0, here).refused(PotshotError::NotAllowed);
    s.pass(10);
    s.step("ann", 0, here).assert_success();
    s.run("ben", || game().join(0)).refused(PotshotError::SeatTaken);
    s.run("ann", || game().join(1)).refused(PotshotError::AlreadySeated);
}

#[test]
fn nobody_shoots_from_where_they_are_not_or_through_their_shield() {
    let s = duel();
    let me = s.fighter(0).pose.at;
    let ben = s.fighter(1).pose.at;
    let far = at(me.x, me.y - LEASH - 1, 0);
    s.run("ann", move || game().fire(0, far, at(0, 1000, 0), 0))
        .refused(PotshotError::BadStep);
    for _ in 0..4 {
        s.fire("ann", 0, at(ben.x, ben.y, 100), 0).assert_success();
        s.pass(SHOT_MS);
    }
    s.pass(BACK_MS);
    s.run("ben", || game().spawn(1)).assert_success();
    s.pass(10);
    let back = s.fighter(1).pose.at;
    assert!(s.fighter(1).safe);
    s.fire("ben", 1, at(back.x, back.y - 100, 2000), 0).assert_success();
    assert!(!s.fighter(1).safe);
}

#[test]
fn a_shot_does_nothing_to_someone_who_just_came_back() {
    let s = Session::open();
    let names = ["ann", "ben", "cat", "dan", "eve"];
    for (seat, name) in names.iter().enumerate() {
        s.enter(name, seat as u32);
    }
    let places: Vec<Point> = (0..5).map(|n| s.fighter(n).pose.at).collect();
    let open = |a: Point, b: Point| {
        let ray = at((b.x - a.x) * 2, (b.y - a.y) * 2, (100 - EYE) * 2);
        let from = at(a.x, a.y, EYE);
        body(from, ray, b).is_some_and(|(t, _)| t < wall(from, ray))
    };
    let last = places[4];
    let shooter = (0..4).find(|n| open(places[*n], last)).unwrap();
    let chest = at(last.x, last.y, 100);
    let shoot = || s.fire(names[shooter], shooter as u32, chest, 0).assert_success();
    shoot();
    assert_eq!(s.fighter(4).health, HEALTH);
    s.pass(SHIELD_MS);
    shoot();
    assert_eq!(s.fighter(4).health, HEALTH - BODY);
}

#[test]
fn shots_hurt_kill_and_count() {
    let s = duel();
    let chest = |s: &Session| {
        let p = s.fighter(1).pose.at;
        at(p.x, p.y, 100)
    };
    for hits in 1..=3 {
        s.fire("ann", 0, chest(&s), 0).assert_success();
        assert_eq!(s.fighter(1).health, HEALTH - BODY * hits);
        s.pass(SHOT_MS);
    }
    s.fire("ann", 0, chest(&s), 0).assert_success();
    s.pass(10);
    let (ann, ben) = (s.fighter(0), s.fighter(1));
    assert_eq!((ann.kills, ann.rounds), (1, MAGAZINE - 4));
    assert_eq!((ben.alive, ben.health, ben.deaths), (false, 0, 1));
    // The dead neither walk nor shoot, and come back after a while.
    let there = ben.pose.at;
    s.step("ben", 1, there).refused(PotshotError::Down);
    s.run("ben", || game().spawn(1)).refused(PotshotError::TooSoon);
    s.pass(BACK_MS);
    s.run("ben", || game().spawn(1)).assert_success();
    s.pass(10);
    assert_eq!((s.fighter(1).alive, s.fighter(1).health), (true, HEALTH));
}

#[test]
fn a_head_shot_hurts_more_and_a_wall_stops_everything() {
    let s = duel();
    let p = s.fighter(1).pose.at;
    s.fire("ann", 0, at(p.x, p.y, NECK + 12), 0).assert_success();
    assert_eq!(s.fighter(1).health, HEALTH - HEAD);
    // The long wall at y 1000 stands between these two.
    let (from, ray) = (at(-600, 700, EYE), at(0, 600, 0));
    let hidden = at(-600, 1200, 0);
    assert!(body(from, ray, hidden).unwrap().0 > wall(from, ray));
}

#[test]
fn the_gun_keeps_its_pace_and_empties() {
    let s = duel();
    let sky = at(-1750, 800, 2000);
    s.fire("ann", 0, sky, 0).assert_success();
    // One shot may catch up with the one before, but no more than one.
    s.fire("ann", 0, sky, 0).assert_success();
    s.fire("ann", 0, sky, 0).refused(PotshotError::NotReady);
    for _ in 2..MAGAZINE {
        s.pass(SHOT_MS);
        s.fire("ann", 0, sky, 0).assert_success();
    }
    s.pass(SHOT_MS);
    s.fire("ann", 0, sky, 0).refused(PotshotError::NotReady);
    s.run("ann", || game().reload(0)).assert_success();
    s.pass(RELOAD_MS / 2);
    s.fire("ann", 0, sky, 0).refused(PotshotError::NotReady);
    s.pass(RELOAD_MS / 2);
    s.fire("ann", 0, sky, 0).assert_success();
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
    let aim = at(before.x, before.y, 100);
    s.fire("ann", 0, aim, 0).assert_success();
    assert_eq!(s.fighter(1).health, HEALTH);
    s.pass(SHOT_MS);
    s.fire("ann", 0, aim, 210 + SHOT_MS).assert_success();
    assert_eq!(s.fighter(1).health, HEALTH - BODY);
}

#[test]
fn an_idle_seat_can_be_taken_and_a_late_round_ended() {
    let s = Session::open();
    s.enter("ann", 0);
    s.run("anyone", || game().end()).refused(PotshotError::TooSoon);
    s.pass(AWAY_MS + 10);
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
