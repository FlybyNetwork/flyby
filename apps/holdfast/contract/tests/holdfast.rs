use flyby_engine::*;
use holdfast::arena::*;
use holdfast::*;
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
}

impl Session {
    fn open() -> Self {
        Self::open_with(&[])
    }

    fn open_with(state: &[u8]) -> Self {
        let chain = TestEnvironment::no_cost();
        flyby_port::register_mock_contract(&chain).deploy_contract_to(&who("port"));
        holdfast::register_mock_contract(&chain).deploy_contract_to(&who("game"));
        let now = chain
            .transact(|tx| tx.call(&who("anyone")).run(get_block_timepoint))
            .assert_return_as::<TimePoint>();
        let s = Session {
            chain,
            now: std::cell::Cell::new(*now),
            seated: Default::default(),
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
        for (player, seat) in self.seated.borrow().clone() {
            self.run(&player, move || game().step(seat, vec![], 0, 0));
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

    fn fighter(&self, seat: u32) -> Fighter {
        let all: Vec<Fighter> = self.run("anyone", || game().fighters()).assert_return_as();
        all.into_iter().find(|f| f.seat == seat).unwrap()
    }

    fn round(&self) -> Round {
        self.run("anyone", || game().round()).assert_return_as()
    }

    fn standings(&self) -> Vec<Winner> {
        self.run("anyone", || game().standings()).assert_return_as()
    }

    /// Walks from a start to a place at the left edge, along the outer edge, where nothing stands.
    fn put(&self, player: &str, seat: u32, to: Point) {
        let from = self.fighter(seat).pose.at;
        if from.x != 0 && from.y != 0 {
            self.walk(player, seat, at(1750 * from.x.signum(), 1750 * from.y.signum(), 0));
        }
        let now = self.fighter(seat).pose.at;
        if now.y.abs() == 1750 {
            self.walk(player, seat, at(-1750, now.y, 0));
        } else {
            self.walk(player, seat, at(now.x.signum() * 1750, 1750, 0));
            self.walk(player, seat, at(-1750, 1750, 0));
        }
        self.walk(player, seat, to);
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
            self.stay();
            let next = if part == far { to } else { next };
            self.step(player, seat, next).assert_success();
            // Else the next look finds them where they were.
            self.pass(10);
        }
    }
}

fn at(x: i32, y: i32, z: i32) -> Point {
    Point { x, y, z }
}

/// Ann shoots Ben once more, who comes back for it if need be.
fn kill(s: &Session) {
    loop {
        if s.fighter(0).rounds == 0 {
            s.run("ann", || game().reload(0)).assert_success();
            s.pass(RELOAD_MS);
        }
        if !s.fighter(1).alive {
            s.pass(BACK_MS);
            s.run("ben", || game().spawn(1)).assert_success();
            s.pass(10);
            // No further than Ann can see, as a round has no time to spare. His shield is over by then.
            let y = s.fighter(1).pose.at.y;
            s.put("ben", 1, at(-1750, if y < 0 { -1750 } else { 1750 }, 0));
        }
        let ben = s.fighter(1).pose.at;
        s.fire("ann", 0, at(ben.x, ben.y, 100), 0).assert_success();
        s.pass(SHOT_MS);
        if !s.fighter(1).alive {
            return;
        }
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
    s.put("ann", 0, at(-1750, 600, 0));
    s.put("ben", 1, at(-1750, 1000, 0));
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
    s.pass(AIR_MS);
    s.step("ann", 0, up(JUMP - 1)).assert_success();
    s.pass(10);
    // Whoever stays up for longer than a jump takes is on the floor, also one who says nothing new.
    s.run("ann", || game().step(0, vec![], 0, 0)).assert_success();
    s.pass(10);
    assert_eq!(s.fighter(0).pose.at.z, JUMP - 1);
    s.pass(AIR_MS);
    s.run("ann", || game().step(0, vec![], 0, 0)).assert_success();
    s.pass(10);
    assert_eq!(s.fighter(0).pose.at.z, 0);
    s.pass(100);
    s.step("ann", 0, up(40)).assert_success();
}

#[test]
fn a_jump_off_a_step_starts_from_its_height() {
    let s = Session::open();
    s.enter("ann", 0);
    s.put("ann", 0, at(-1750, 200, 0));
    s.walk("ann", 0, at(-760, 200, 0));
    for (x, z) in [(-650, 40), (-530, 80), (-410, 120)] {
        s.pass(400);
        s.step("ann", 0, at(x, 200, z)).assert_success();
    }
    s.pass(400);
    let off = |z: i32| at(-410, 400, z);
    s.step("ann", 0, off(120 + JUMP + 1)).refused(HoldfastError::BadStep);
    s.step("ann", 0, off(120 + JUMP)).assert_success();
}

#[test]
fn no_jump_gets_anyone_over_a_long_wall() {
    // From the deck to the wall at y 1000, and as high as anybody gets: on the cover in the middle.
    for z in [160 + JUMP, 280 + JUMP] {
        assert!(passes(at(-300, 312, z), at(-300, 600, z)));
        assert!(!passes(at(-300, 900, z), at(-300, 985, z)));
        assert!(!passes(at(-300, 900, z), at(-300, 1100, z)));
    }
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
        s.run("ann", move || game().step(0, path, 0, 0));
        s.pass(10);
        far = from.y - s.fighter(0).pose.at.y;
    }
    // In the second that took, and with all they had saved.
    let went = far * 1414 / 1000;
    assert!(went <= LEASH + SPEED, "{went}");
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
    s.run("ann", move || game().fire(0, far, at(0, 1000, 0), 0))
        .refused(HoldfastError::BadStep);
    // Nor from higher than they can jump, or farther than they can have come.
    let high = at(me.x, me.y, JUMP + 1);
    s.run("ann", move || game().fire(0, high, at(0, 1000, 0), 0))
        .refused(HoldfastError::BadStep);
    s.step("ann", 0, at(me.x, me.y - LEASH, 0)).assert_success();
    s.pass(10);
    s.run("ann", move || game().fire(0, me, at(0, 1000, 0), 0))
        .refused(HoldfastError::BadStep);
    s.pass(1000);
    s.step("ann", 0, me).assert_success();
    s.pass(10);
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

/// Fires from a place that is not the last one the player stepped to.
fn fire_from(s: &Session, player: &str, seat: u32, from: Point) -> TransactResult {
    let shot = s.run(player, move || game().fire(seat, from, at(0, 1000, 0), 0));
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
    s.run("ann", || game().step(0, vec![], 0, 0)).refused(HoldfastError::BadStep);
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
        let shot = s.run("ann", move || game().fire(0, from, at(0, 1000, 0), 0));
        s.pass(60);
        if s.fighter(0).rounds == rounds {
            shot.refused(HoldfastError::NotReady);
        }
        if s.fighter(0).rounds == 0 {
            s.run("ann", || game().reload(0)).assert_success();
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
    s.run("ben", move || game().fire(1, aside, at(0, 1000, 0), 0)).assert_success();
    s.pass(10);
    // They are where they fired: that is where they are hit, and home is too far.
    s.fire("ann", 0, at(aside.x, aside.y, 100), 0).assert_success();
    assert_eq!(s.fighter(1).health, HEALTH - BODY);
    s.step("ben", 1, home).refused(HoldfastError::BadStep);
    s.pass(1000);
    s.step("ben", 1, home).refused(HoldfastError::BadStep);
    s.step("ben", 1, aside).assert_success();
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
            let shot = s.run("ann", move || game().fire(0, from, at(0, 1000, 0), 0));
            s.pass(120);
            if s.fighter(0).rounds == rounds {
                shot.refused(HoldfastError::NotReady);
            }
            if s.fighter(0).rounds == 0 {
                s.run("ann", || game().reload(0)).assert_success();
            }
        }
    }
}

#[test]
fn a_leader_who_left_after_the_end_has_won() {
    for leaves in [true, false] {
        let s = duel();
        while s.fighter(1).alive {
            let p = s.fighter(1).pose.at;
            s.fire("ann", 0, at(p.x, p.y, 100), 0).assert_success();
            s.pass(SHOT_MS);
        }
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
        let pop = |name: &'static str, seat: u32, whom: u32| {
            while s.fighter(whom).alive {
                let p = s.fighter(whom).pose.at;
                s.fire(name, seat, at(p.x, p.y, 100), 0).assert_success();
                s.pass(SHOT_MS);
            }
            s.pass(BACK_MS);
        };
        for (whom, name) in [(1, "ben"), (1, "ben"), (0, "ann")] {
            let (seat, by) = if whom == 1 { (0, "ann") } else { (1, "ben") };
            pop(by, seat, whom);
            s.run(name, move || game().spawn(whom)).assert_success();
            s.pass(10);
            s.put(name, whom, at(-1750, if whom == 1 { 1000 } else { 600 }, 0));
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
    s.put("ben", 1, at(-1750, 1000, 0));
    while s.fighter(0).alive {
        let p = s.fighter(0).pose.at;
        s.fire("ben", 1, at(p.x, p.y, 100), 0).assert_success();
        s.pass(SHOT_MS);
    }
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
    let shot = s.run("ann", move || game().fire(0, feet, at(200, -100, 60), 0));
    shot.assert_success();
    let shot = &shot.filter_events::<ShotEvent>(&who("game"))[0];
    let end = at(feet.x + 200, feet.y - 100, feet.z + EYE + 60);
    assert_eq!((shot.payload().to, shot.payload().hit), (end, None));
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
    s.put("ben", 1, at(-1750, 1000, 0));
    s.put("cat", 2, at(-1750, 600, 0));
    s.pass(SHIELD_MS);
    while s.fighter(2).alive {
        let p = s.fighter(2).pose.at;
        s.fire("ben", 1, at(p.x, p.y, 100), 0).assert_success();
        s.pass(SHOT_MS);
    }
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
    s.run("ben", move || game().fire(1, aside, at(0, 1000, 0), 0)).assert_success();
    s.pass(50);
    s.fire("ann", 0, at(aside.x, aside.y, 100), 0).assert_success();
    assert_eq!(s.fighter(1).health, HEALTH - BODY);
    s.pass(SHOT_MS);
    s.fire("ann", 0, at(home.x, home.y, 100), 0).assert_success();
    assert_eq!(s.fighter(1).health, HEALTH - BODY);
}

#[test]
fn nobody_comes_back_who_is_still_there() {
    let s = duel();
    let p = s.fighter(1).pose.at;
    s.fire("ann", 0, at(p.x, p.y, 100), 0).assert_success();
    s.pass(BACK_MS);
    s.run("ben", || game().spawn(1)).refused(HoldfastError::TooSoon);
    let ben = s.fighter(1);
    assert_eq!((ben.health, ben.pose.at), (HEALTH - BODY, p));
    s.stay();
    assert_eq!(s.fighter(1).away, 10);
    s.pass(5000);
    assert_eq!(s.fighter(1).away, 5010);
    s.pass(AWAY_MS - 5000);
    s.run("ben", || game().spawn(1)).assert_success();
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
    s.step("ben", 1, there).refused(HoldfastError::Down);
    s.run("ben", || game().spawn(1)).refused(HoldfastError::TooSoon);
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
fn neither_a_step_nor_a_shot_goes_through_a_wall() {
    let s = duel();
    // The long wall at y 1000 is between them.
    for (name, seat, y) in [("ann", 0, 900), ("ben", 1, 1100)] {
        s.walk(name, seat, at(-1750, y, 0));
        s.walk(name, seat, at(-1000, y, 0));
    }
    s.pass(1000);
    s.fire("ann", 0, at(-1000, 1100, 100), 0).assert_success();
    assert_eq!(s.fighter(1).health, HEALTH);
    s.step("ann", 0, at(-1000, 1100, 0)).refused(HoldfastError::BadStep);
    // It is not too far.
    s.step("ann", 0, at(-1200, 900, 0)).assert_success();
}

#[test]
fn a_step_has_few_corners_and_a_ray_an_end() {
    let s = duel();
    let home = s.fighter(0).pose.at;
    s.run("ann", move || game().step(0, vec![home; PATH + 1], 0, 0)).refused(HoldfastError::BadStep);
    s.run("ann", move || game().step(0, vec![home; PATH], 0, 0)).assert_success();
    s.pass(10);
    let fire = |far: i32| s.run("ann", move || game().fire(0, home, at(0, far, 0), 0));
    fire(10_001).refused(HoldfastError::NotAllowed);
    fire(10_000).assert_success();
}

/// Even for a page that says it saw something older.
#[test]
fn a_shot_hits_nothing_that_was_gone_for_longer_than_it_may_look_back() {
    let s = duel();
    let left = s.fighter(1).pose.at;
    s.step("ben", 1, at(left.x + 200, left.y, 0)).assert_success();
    s.pass(REWIND_MS + 50);
    s.fire("ann", 0, at(left.x, left.y, 100), REWIND_MS + 100).assert_success();
    assert_eq!(s.fighter(1).health, HEALTH);
    s.pass(SHOT_MS);
    s.fire("ann", 0, at(left.x + 200, left.y, 100), REWIND_MS + 5000).assert_success();
    assert_eq!(s.fighter(1).health, HEALTH - BODY);
}

#[test]
fn the_gun_keeps_its_pace_and_empties() {
    let s = duel();
    let sky = at(-1750, 800, 2000);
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
    s.run("ann", || game().reload(0)).assert_success();
    s.pass(RELOAD_MS / 2);
    s.fire("ann", 0, sky, 0).refused(HoldfastError::NotReady);
    s.pass(RELOAD_MS / 2);
    // A full gun has nothing to reload.
    s.run("ann", || game().reload(0)).refused(HoldfastError::NotReady);
    s.fire("ann", 0, sky, 0).assert_success();
}

/// The engine runs the call that lost again in the next block, as it does here.
#[test]
fn two_hits_on_one_player_in_a_block_both_count() {
    let s = duel();
    s.enter("cat", 2);
    s.put("cat", 2, at(-1750, 1400, 0));
    s.pass(2000);
    s.stay();
    let ben = s.fighter(1).pose.at;
    let shoot = |player: &str, seat: u32, ray: Point| {
        let at = s.fighter(seat).pose.at;
        let seen = s.now.get() / 1_000_000;
        s.run(player, move || game().fire(seat, at, ray, seen))
    };
    let from_cat = at(0, (ben.y - 1400) * 2, -160);
    shoot("ann", 0, at(0, 800, -160)).assert_success();
    assert!(!shoot("cat", 2, from_cat).is_success());
    s.pass(10);
    let after_one = s.fighter(1).health;
    assert!(after_one < HEALTH);
    shoot("cat", 2, from_cat).assert_success();
    s.pass(10);
    assert_eq!(s.fighter(1).health, 2 * after_one - HEALTH);
}

/// Or the kill would be missing from the score that is kept.
#[test]
fn nobody_leaves_in_the_block_of_their_own_shot() {
    let s = duel();
    let at = s.fighter(0).pose.at;
    let ray = Point { x: 0, y: 800, z: 0 };
    let seen = s.now.get() / 1_000_000;
    s.run("ann", move || game().fire(0, at, ray, seen)).assert_success();
    assert!(!s.run("ann", || game().leave(0)).is_success());
    s.pass(10);
    s.run("ann", || game().leave(0)).assert_success();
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
fn a_player_who_steps_in_every_block_can_be_hit() {
    let s = duel();
    let p = s.fighter(1).pose.at;
    for _ in 0..60 {
        s.run("ben", || game().step(1, vec![], 0, 0)).assert_success();
        s.pass(10);
    }
    for (shots, ago) in [0, 150, REWIND_MS].into_iter().enumerate() {
        s.fire("ann", 0, at(p.x, p.y, 100), ago).assert_success();
        assert_eq!(s.fighter(1).health, HEALTH - BODY * (shots as u32 + 1), "{ago} ms ago");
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
    s.fire("ann", 0, at(then.x, then.y, 100), 300).assert_success();
    assert_eq!(s.fighter(1).health, HEALTH - BODY);
}

#[test]
fn the_fifteenth_kill_wins_and_no_other() {
    let s = duel();
    for kills in 1..15 {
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
    s.fire("cat", 2, at(p.x, p.y, 100), 0).refused(HoldfastError::RoundOver);
    s.run("cat", || game().step(2, vec![], 0, 0)).refused(HoldfastError::RoundOver);
    s.run("cat", || game().reload(2)).refused(HoldfastError::RoundOver);
    s.run("ben", || game().spawn(1)).refused(HoldfastError::RoundOver);
    s.run("anyone", || game().end()).assert_success();
    s.pass(10);
    assert_eq!(s.standings(), [Winner { player: who("ann"), wins: 1 }]);
}

#[test]
fn the_rest_counts_from_when_the_round_was_over() {
    for late in [REST_MS / 2, REST_MS + 1000] {
        let s = duel();
        while s.fighter(1).alive {
            let p = s.fighter(1).pose.at;
            s.fire("ann", 0, at(p.x, p.y, 100), 0).assert_success();
            s.pass(SHOT_MS);
        }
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
    s.fire("ann", 0, at(home.x, home.y, 100), 300).assert_success();
    assert_eq!(s.fighter(1).health, HEALTH);
    s.pass(SHOT_MS);
    s.fire("ann", 0, at(aside.x, aside.y, 100), 250).assert_success();
    assert_eq!(s.fighter(1).health, HEALTH - BODY);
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
    for (far, health) in [(0, HEALTH), (390, HEALTH), (195, HEALTH - BODY)] {
        let p = off(far);
        s.fire("ann", 0, at(p.x, p.y, 100), s.now.get() / 1_000_000 - then).assert_success();
        assert_eq!(s.fighter(1).health, health, "{far} from home");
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
    s.put("ann", 0, me);
    assert!(!s.fighter(1).alive);
    s.fire("ann", 0, at(p.x, p.y, 100), 0).assert_success();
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
    s.put("ann", 0, at(-1750, 600, 0));
    s.put("ben", 1, at(-1750, 1000, 0));
    while s.fighter(1).alive {
        s.fire("ann", 0, at(-1750, 1000, 100), 0).assert_success();
        s.pass(SHOT_MS);
    }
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
    while s.fighter(1).alive {
        let p = s.fighter(1).pose.at;
        s.fire("ann", 0, at(p.x, p.y, 100), 0).assert_success();
        s.pass(SHOT_MS);
    }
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
    while s.fighter(1).alive {
        s.fire("ann", 0, at(-1750, 1000, 100), 0).assert_success();
        s.pass(SHOT_MS);
    }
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
    s.fire("ann", 0, at(-1750, 1000, 100), 0).assert_success();
    s.fire("ben", 1, at(1000, 1000, 100), 0).assert_success();
    s.run("ann", || game().leave(1)).refused(HoldfastError::NotAllowed);
    s.run("ben", || game().leave(1)).assert_success();
    s.pass(10);
    s.run("ben", || game().step(1, vec![], 0, 0)).refused(HoldfastError::NotAllowed);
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
    s.fire("ann", 0, at(p.x, p.y, 100), 0).assert_success();
    assert_eq!(s.fighter(1).health, HEALTH - BODY);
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
fn the_dead_neither_shoot_nor_reload() {
    let s = duel();
    // So that there is something to reload.
    s.fire("ben", 1, at(1000, 1000, 100), 0).assert_success();
    kill(&s);
    s.pass(RELOAD_MS);
    let p = s.fighter(0).pose.at;
    s.fire("ben", 1, at(p.x, p.y, 100), 0).refused(HoldfastError::Down);
    s.run("ben", || game().reload(1)).refused(HoldfastError::Down);
    assert_eq!(s.fighter(0).health, HEALTH);
}

#[test]
fn those_who_come_in_one_block_stand_apart() {
    let s = Session::open();
    let names: Vec<String> = (0..SEATS).map(|n| format!("player {n}")).collect();
    let apart = |seats: std::ops::Range<u32>| {
        let places: Vec<Point> = seats.map(|n| s.fighter(n).pose.at).collect();
        for (i, a) in places.iter().enumerate() {
            for b in &places[..i] {
                assert!(arena::distance(*a, *b) > 500, "{places:?}");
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
            s.fire(name, seat, at(p.x, p.y, 100), 0).assert_success();
            s.pass(SHOT_MS);
        }
        if seat == 0 {
            s.pass(BACK_MS);
            s.run("ben", || game().spawn(1)).assert_success();
            s.pass(10);
            s.put("ben", 1, at(-1750, 1000, 0));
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
        s.put("ann", 0, at(-1750, 600, 0));
        s.put("ben", 1, at(-1750, 1000, 0));
        s.pass(2000);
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
