use holdfast_sim::input::{packed, PlayerInput, ADS, FIRE, JUMP, RELOAD, SPRINT};
use holdfast_sim::movement::{posture, Stance, World, SPRINT as SPRINT_SPEED, TICK};
use holdfast_sim::player::{ease_aim, player_spawn, player_step, Match, Player, PlayerTick};
use holdfast_sim::weapons::BARE;

/// The most speed the keys alone add in the air.
const AIR_NUDGE: f64 = 0.57;

fn flat() -> World {
    World { boxes: vec![], floor: 0.0, terrain: None, ..Default::default() }
}
fn ticks(s: f64) -> usize {
    (s / TICK).ceil() as usize
}
fn step_with(p: &mut Player, m: &Match, i: &PlayerInput) -> PlayerTick {
    let mut t = PlayerTick::default();
    assert!(player_step(p, &packed(i), m, &mut t));
    t
}

/// The ticks of the last shot (as due) and of the last reload's start.
#[derive(Clone, Copy)]
struct Seen {
    tick: usize,
    shot: Option<f64>,
    reload: Option<usize>,
}
fn gun_tick(p: &mut Player, s: &mut Seen, m: &Match, i: &PlayerInput, faults: &mut Vec<String>) -> PlayerTick {
    let before = p.gun.ammo;
    let t = step_with(p, m, i);
    if t.gun.count > 0 {
        let (due, cycle) = (s.tick as f64 - 1.0 + t.gun.at, 60.0 / BARE.rpm / TICK);
        if let Some(l) = s.shot.filter(|l| due - l < cycle - 1e-9) {
            faults.push(format!("shots due {} ticks apart, the cycle is {cycle}", due - l))
        }
        s.shot = Some(due);
    }
    if t.gun.started_reload {
        s.reload = Some(s.tick)
    }
    if t.gun.finished_reload {
        let need = ticks(BARE.reload) - 1;
        if s.reload.is_none_or(|r| s.tick - r < need) {
            faults.push(format!("a reload finished {:?} ticks after it began", s.reload.map(|r| s.tick - r)))
        }
    }
    if p.gun.ammo > BARE.mag || (p.gun.ammo > before && !t.gun.finished_reload) {
        faults.push(format!("{before} rounds became {}", p.gun.ammo))
    }
    s.tick += 1;
    t
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Act {
    Stand,
    Crouch,
    Jump,
    Sprint,
    Go,
    Aim,
    Fire,
    Tap,
    Reload,
    Strafe,
    Wait(usize),
}

#[derive(Clone, Copy)]
struct Keys {
    stance: Stance,
    sprint: bool,
    go: bool,
    aim: bool,
    fire: bool,
    strafe: bool,
    yaw: f64,
}
const IDLE: Keys =
    Keys { stance: Stance::Stand, sprint: false, go: false, aim: false, fire: false, strafe: false, yaw: 0.0 };

#[derive(Clone, Copy)]
struct Watch {
    gun: Seen,
    keys: Keys,
    above: usize,
    lowered: f64,
    aim: f64,
    sprinted: Option<usize>,
    busy: bool,
    takeoff: f64,
}
const START: Watch = Watch {
    gun: Seen { tick: 0, shot: None, reload: None },
    keys: IDLE,
    above: 0,
    lowered: 0.0,
    aim: 0.0,
    sprinted: None,
    busy: false,
    takeoff: 0.0,
};

#[derive(Debug)]
struct Bounds {
    eye_rate: f64,
    top: f64,
    above: usize,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug, PartialOrd, Ord)]
enum Kind {
    Eye,
    Speed,
    Air,
    Fire,
    Gun,
}
#[derive(Debug, Default, Clone, Copy)]
struct Best {
    top: f64,
    above: usize,
    shot_after_sprint: Option<usize>,
    busy_reloads: usize,
    turn: f64,
    over_takeoff: f64,
    air: usize,
    seqs: usize,
}

fn input_of(k: &mut Keys, p: &Player, extra: u32) -> PlayerInput {
    let (vx, vz) = (p.mv.vx, p.mv.vz);
    let h = vx.hypot(vz);
    let (mut f, mut r) = (if k.go { 1.0 } else { 0.0 }, 0.0);
    if k.strafe && k.go && h > 0.1 {
        if p.mv.grounded {
            k.yaw = (-vx).atan2(-vz)
        } else {
            k.yaw = (-vx / h).atan2(-vz / h);
            (f, r) = (0.0, 1.0)
        }
    }
    let mut buttons = extra;
    for (on, b) in [(k.sprint, SPRINT), (k.aim, ADS), (k.fire, FIRE)] {
        if on {
            buttons |= b
        }
    }
    PlayerInput { tick: 0, buttons, stance: k.stance, forward: f, right: r, yaw: k.yaw, pitch: 0.0 }
}

struct Search<'a> {
    m: &'a Match<'a>,
    b: &'a Bounds,
    acts: Vec<Act>,
    path: Vec<Act>,
    found: Vec<(Kind, Vec<Act>, String)>,
    best: Best,
}

impl Search<'_> {
    fn fault(&mut self, k: Kind, msg: String) {
        if let Some(f) = self.found.iter_mut().find(|f| f.0 == k) {
            if self.path.len() < f.1.len() {
                *f = (k, self.path.clone(), msg)
            }
        } else {
            self.found.push((k, self.path.clone(), msg))
        }
    }
    fn tick(&mut self, p: &mut Player, w: &mut Watch, extra: u32) {
        let b = self.b;
        let yaw = w.keys.yaw;
        let i = input_of(&mut w.keys, p, extra);
        let d = (i.yaw - yaw).rem_euclid(std::f64::consts::TAU);
        self.best.turn = self.best.turn.max(d.min(std::f64::consts::TAU - d));
        let (was, was_reload, now) = (p.mv, p.gun.reloading, w.gun.tick);
        let mut gun_faults = Vec::new();
        let t = gun_tick(p, &mut w.gun, self.m, &i, &mut gun_faults);
        for g in gun_faults {
            self.fault(Kind::Gun, g)
        }
        let mv = p.mv;
        let paced = posture(mv.eye) - posture(was.eye);
        if paced.abs() > b.eye_rate + 1e-9 {
            self.fault(
                Kind::Eye,
                format!("tick {now}: the eye moved {paced} in a tick on the paced scale, plain {}", b.eye_rate),
            )
        }
        let h = mv.vx.hypot(mv.vz);
        self.best.top = self.best.top.max(h);
        if h > b.top + 1e-9 {
            w.above += 1;
            self.best.above = self.best.above.max(w.above);
            if w.above == b.above + 1 {
                self.fault(
                    Kind::Speed,
                    format!("tick {now}: {} ticks over the top {} (at {h}), plain play {}", w.above, b.top, b.above),
                )
            }
        } else {
            w.above = 0
        }
        let was_h = was.vx.hypot(was.vz);
        if mv.grounded {
            w.takeoff = h
        } else {
            self.best.air += 1;
            self.best.over_takeoff = self.best.over_takeoff.max(h - w.takeoff);
            let bound = was_h.max(AIR_NUDGE).max(if was.grounded { b.top } else { 0.0 });
            if h > bound + 1e-9 {
                self.fault(
                    Kind::Air,
                    format!(
                        "tick {now}: {h} m/s in the air, {was_h} the tick before, left the ground at {}",
                        w.takeoff
                    ),
                )
            }
        }
        let rate = TICK / BARE.raise;
        w.lowered = if mv.sprinting { (w.lowered + rate).min(1.0) } else { (w.lowered - rate).max(0.0) };
        if p.lowered < w.lowered - 1e-12 {
            self.fault(
                Kind::Fire,
                format!("tick {now}: the gun is at {} down, the rule has it at {}", p.lowered, w.lowered),
            )
        }
        if w.lowered >= 1.0 {
            w.sprinted = Some(now)
        }
        if let (Some(l), true) = (w.sprinted, t.gun.count > 0) {
            self.best.shot_after_sprint = Some(self.best.shot_after_sprint.map_or(now - l, |g| g.min(now - l)))
        }
        if t.gun.started_reload {
            w.busy = false
        }
        if p.gun.reloading > 0.0 && (mv.sprinting || !mv.grounded || mv.stance != was.stance) {
            w.busy = true
        }
        if t.gun.finished_reload && w.busy {
            self.best.busy_reloads += 1
        }
        if t.gun.count > 0 && (w.lowered > 1e-12 || mv.sprinting) {
            self.fault(
                Kind::Fire,
                format!("tick {now}: a shot with the gun {} down by the rule, sprinting {}", w.lowered, mv.sprinting),
            )
        }
        w.aim = ease_aim(w.aim, i.buttons & ADS != 0, TICK, BARE.ads_time);
        if p.ads > w.aim + 1e-12 {
            self.fault(Kind::Fire, format!("tick {now}: aimed {} where its ease reaches {}", p.ads, w.aim))
        }
        if was_reload > 0.0 && p.gun.reloading > 0.0 && was_reload - p.gun.reloading > TICK + 1e-12 {
            self.fault(Kind::Gun, format!("tick {now}: a reload went {} s in a tick", was_reload - p.gun.reloading))
        }
    }
    fn act(&mut self, a: Act, p: &mut Player, w: &mut Watch) -> bool {
        let k = &mut w.keys;
        let extra = match a {
            Act::Stand | Act::Crouch => {
                let s = if a == Act::Stand { Stance::Stand } else { Stance::Crouch };
                if k.stance == s {
                    return false;
                }
                k.stance = s;
                0
            }
            Act::Sprint => {
                k.sprint = !k.sprint;
                0
            }
            Act::Go => {
                k.go = !k.go;
                0
            }
            Act::Aim => {
                k.aim = !k.aim;
                0
            }
            Act::Fire => {
                k.fire = !k.fire;
                0
            }
            Act::Strafe => {
                k.strafe = !k.strafe;
                0
            }
            Act::Jump => JUMP,
            Act::Tap => {
                if k.fire {
                    return false;
                }
                FIRE
            }
            Act::Reload => RELOAD,
            Act::Wait(n) => {
                for _ in 0..n {
                    self.tick(p, w, 0)
                }
                return true;
            }
        };
        self.tick(p, w, extra);
        true
    }
    fn run(&mut self, p: Player, w: Watch, depth: usize) {
        if depth == 0 {
            self.best.seqs += 1;
            return;
        }
        for i in 0..self.acts.len() {
            let a = self.acts[i];
            if self.path.last() == Some(&a) && !matches!(a, Act::Jump | Act::Tap | Act::Reload | Act::Wait(_)) {
                continue;
            }
            let (mut p, mut w) = (p, w);
            self.path.push(a);
            if self.act(a, &mut p, &mut w) {
                self.run(p, w, depth - 1)
            }
            self.path.pop();
        }
    }
    fn hold(&mut self, p: &mut Player, w: &mut Watch, k: Keys, n: usize) {
        w.keys = k;
        for _ in 0..n {
            self.tick(p, w, 0)
        }
    }
}

fn armed(m: &Match) -> Player {
    let mut p = player_spawn(1.0, 0.0, 0.0, 0.0, false);
    for _ in 0..30 {
        let i = input_of(&mut { IDLE }, &p, 0);
        step_with(&mut p, m, &i);
    }
    p
}

/// What plain play reaches: a crouch from rest, a held sprint, and a crouch out of it.
fn bounds(m: &Match) -> Bounds {
    let at = |k: &mut Keys, p: &mut Player| {
        let i = input_of(k, p, 0);
        step_with(p, m, &i);
    };
    let (mut p, mut k, mut eye_rate) = (armed(m), Keys { stance: Stance::Crouch, ..IDLE }, 0.0f64);
    for _ in 0..100 {
        let e = posture(p.mv.eye);
        at(&mut k, &mut p);
        eye_rate = eye_rate.max((posture(p.mv.eye) - e).abs());
    }
    let (mut p, mut k) = (armed(m), Keys { sprint: true, go: true, ..IDLE });
    let mut top = 0.0f64;
    for _ in 0..300 {
        at(&mut k, &mut p);
        top = top.max(p.mv.vx.hypot(p.mv.vz));
    }
    k.stance = Stance::Crouch;
    let (mut run, mut above) = (0, 0);
    for _ in 0..200 {
        at(&mut k, &mut p);
        run = if p.mv.vx.hypot(p.mv.vz) > top + 1e-9 { run + 1 } else { 0 };
        above = above.max(run);
    }
    let b = Bounds { eye_rate, top, above };
    assert!((b.eye_rate - 2.2 * TICK).abs() < 1e-12, "{b:?}: the eye moves at the stance rate");
    assert_eq!(b.top, SPRINT_SPEED, "{b:?}: a sprint's top");
    b
}

#[derive(Clone, Copy, Debug)]
enum Start {
    Still,
    Sprint,
    Spent,
}

fn search<'a>(m: &'a Match<'a>, b: &'a Bounds, acts: &[Act], starts: &[Start], depth: usize) -> Search<'a> {
    let mut x = Search { m, b, acts: acts.to_vec(), path: Vec::new(), found: Vec::new(), best: Best::default() };
    for &s in starts {
        let (p, w) = x.start(s);
        x.run(p, w, depth);
    }
    x
}

impl Search<'_> {
    fn start(&mut self, s: Start) -> (Player, Watch) {
        let x = self;
        let (mut p, mut w) = (armed(x.m), START);
        x.hold(&mut p, &mut w, IDLE, 30);
        match s {
            Start::Still => {}
            Start::Sprint => x.hold(&mut p, &mut w, Keys { sprint: true, go: true, ..IDLE }, 120),
            Start::Spent => {
                p.gun.ammo = 3.0;
                x.hold(&mut p, &mut w, Keys { sprint: true, go: true, ..IDLE }, 120)
            }
        }
        assert!(x.found.iter().all(|f| !f.1.is_empty()), "{s:?}: the start itself breaks a bound: {:#?}", x.found);
        (p, w)
    }
}

const SPEED_ACTS: [Act; 7] =
    [Act::Stand, Act::Crouch, Act::Jump, Act::Sprint, Act::Wait(4), Act::Wait(16), Act::Wait(64)];
const FIRE_ACTS: [Act; 9] =
    [Act::Stand, Act::Crouch, Act::Jump, Act::Sprint, Act::Go, Act::Aim, Act::Fire, Act::Wait(3), Act::Wait(12)];
const RELOAD_ACTS: [Act; 9] =
    [Act::Reload, Act::Stand, Act::Crouch, Act::Jump, Act::Sprint, Act::Go, Act::Tap, Act::Wait(8), Act::Wait(40)];

fn check(acts: &[Act], starts: &[Start], depth: usize, kinds: &[Kind]) -> (Best, Bounds) {
    let w = flat();
    let m = Match { world: &w, seed: 9 };
    let b = bounds(&m);
    let x = search(&m, &b, acts, starts, depth);
    let broken: Vec<_> = x.found.iter().filter(|f| kinds.contains(&f.0)).collect();
    assert!(broken.is_empty(), "{broken:#?}");
    (x.best, b)
}

#[test]
fn no_chain_of_crouch_jump_and_sprint_holds_a_speed_over_the_sprints_top() {
    let (x, b) = check(&SPEED_ACTS, &[Start::Sprint, Start::Still], 7, &[Kind::Speed, Kind::Air, Kind::Eye]);
    assert!((x.top - b.top).abs() < 1e-9, "a sprint's top is reached, and nothing past it: {}", x.top);
}

#[test]
fn no_stance_sprint_or_aim_sequence_fires_before_the_gun_is_up_or_aims_faster_than_its_ease() {
    let (x, _) = check(&FIRE_ACTS, &[Start::Sprint, Start::Still], 7, &[Kind::Fire, Kind::Gun]);
    let raise = ticks(BARE.raise);
    assert!(
        x.shot_after_sprint.is_some_and(|n| n == raise || n == raise + 1),
        "a shot as the gun comes up from fully down is reached: {:?}, its raise {raise}",
        x.shot_after_sprint
    );
}

#[test]
fn no_stance_change_jump_or_sprint_finishes_a_reload_early_or_gains_a_round() {
    let (x, _) = check(&RELOAD_ACTS, &[Start::Spent], 7, &[Kind::Gun]);
    assert!(x.busy_reloads > 100, "reloads through a sprint, jump or stance change: {}", x.busy_reloads);
}

#[test]
fn strafe_jumping_gains_no_speed_in_the_air() {
    let w = flat();
    let m = Match { world: &w, seed: 9 };
    let b = bounds(&m);
    let mut x = Search { m: &m, b: &b, acts: vec![], path: vec![], found: vec![], best: Best::default() };
    let (mut p, mut v) = x.start(Start::Sprint);
    for a in [Act::Jump, Act::Strafe, Act::Wait(60), Act::Jump, Act::Wait(60)] {
        x.path.push(a);
        x.act(a, &mut p, &mut v);
    }
    assert!(x.best.air > 60 && x.best.turn > 0.05, "two jumps in the air with the view turning: {:?}", x.best);
    assert!(
        x.best.over_takeoff <= 1e-9,
        "{} m/s over the takeoff speed {} m/s in the air, reaching {} m/s",
        x.best.over_takeoff,
        b.top,
        x.best.top
    );
    assert!(x.found.is_empty(), "{:#?}", x.found);
}

const AIR_ACTS: [Act; 9] =
    [Act::Jump, Act::Strafe, Act::Go, Act::Sprint, Act::Crouch, Act::Stand, Act::Wait(4), Act::Wait(16), Act::Wait(48)];

#[test]
fn no_keys_in_the_air_raise_speed_over_the_takeoff() {
    let (x, b) = check(&AIR_ACTS, &[Start::Sprint, Start::Still], 6, &[Kind::Air, Kind::Speed]);
    assert!(x.air > 10_000 && x.turn > 0.05, "jumps turned in the air are reached: {x:?}");
    assert!((x.top - b.top).abs() < 1e-9, "a sprint's top is reached, and nothing past it: {}", x.top);
}
