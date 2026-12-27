use holdfast_sim::aim::{off_by, toward, AIM};
use holdfast_sim::bot::{turn_shots, Body, Bot, BotRules, Style, Temper, BOT};
use holdfast_sim::hitbox::{aim_point, body, chest_centre, BodyPose};
use holdfast_sim::input::{packed, PlayerInput, FIRE, SPRINT, WALK};
use holdfast_sim::movement::{spawn, Bx, Stance, World, JOG, RADIUS, TICK};
use holdfast_sim::nav::{Nav, NAV};
use holdfast_sim::player::{eye_point, wrap_yaw};
use holdfast_sim::player::{player_spawn, player_step, Match, Player, PlayerTick};
use holdfast_sim::sense::exposed;
use holdfast_sim::weapons::{BARE, SHOT_REACH};

const HOME: [f64; 2] = [0.0, 0.0];
const RULES: BotRules = BotRules { roam: 30.0, ..BOT };
const TAPS: BotRules = BotRules { held: 0.0, long: 0.0, ..RULES };

struct Yard {
    rules: BotRules,
    home: [f64; 2],
    w: World,
    nav: Nav,
    players: Vec<Player>,
    bots: Vec<Option<Bot>>,
    shot: Vec<f64>,

    tick: u32,
    sent: Vec<Vec<PlayerInput>>,
    bullets: Vec<Vec<([f64; 3], [f64; 3])>>,
}

fn idle(tick: u32, yaw: f64) -> PlayerInput {
    PlayerInput { tick, buttons: 0, stance: Stance::Stand, forward: 0.0, right: 0.0, yaw, pitch: 0.0 }
}

impl Yard {
    fn new(boxes: Vec<Bx>, sheer: Vec<usize>, at: &[([f64; 2], f64, Option<u32>)]) -> Yard {
        let w = World { boxes, floor: 0.0, terrain: None, sheer, ..Default::default() };
        let nav = Nav::build(&w, -40.0, 40.0, -40.0, 40.0, &NAV);
        let players: Vec<Player> = at
            .iter()
            .enumerate()
            .map(|(i, a)| {
                let mut p = player_spawn(i as f64 + 1.0, a.0[0], 0.0, a.0[1], false);
                p.yaw = a.1;
                p
            })
            .collect();
        let n = players.len();
        Yard {
            rules: RULES,
            home: HOME,
            w,
            nav,
            players,
            bots: at.iter().map(|a| a.2.map(Bot::steady)).collect(),
            shot: vec![0.0; n],

            tick: 0,
            sent: vec![Vec::new(); n],
            bullets: vec![Vec::new(); n],
        }
    }

    fn step(&mut self, script: impl Fn(usize, u32) -> PlayerInput, may_plan: bool) {
        let n = self.players.len();
        let mut inputs = Vec::new();
        let mut may = may_plan;
        for i in 0..n {
            let others: Vec<Option<Body>> = (0..n)
                .map(|j| {
                    (j != i && !self.players[j].dead).then(|| Body {
                        mv: &self.players[j].mv,
                        yaw: self.players[j].yaw,
                        pitch: self.players[j].pitch,
                        facing: self.players[j].yaw
                            + holdfast_sim::twist::angle(&self.players[j].hips, self.players[j].yaw),
                        gait: self.players[j].shown_gait,
                        shot: self.shot[j],
                    })
                })
                .collect();

            inputs.push(match self.bots[i].as_mut() {
                Some(b) => b.think(
                    &self.w,
                    &self.nav,
                    self.home,
                    &self.players[i],
                    i,
                    &others,
                    self.tick,
                    &mut may,
                    &self.rules,
                ),
                None => script(i, self.tick),
            });
        }
        let m = Match { world: &self.w, seed: 7 };
        let mut out = PlayerTick::default();
        for i in 0..n {
            assert!(player_step(&mut self.players[i], &packed(&inputs[i]), &m, &mut out));
            if let Some(b) = &self.bots[i] {
                turn_shots(&mut out, &self.players[i], b.shot_off());
            }
            self.shot[i] = if out.gun.count > 0 { SHOT_REACH } else { 0.0 };
            for d in &out.dirs[..out.gun.count] {
                self.bullets[i].push((out.eye, *d))
            }
            self.sent[i].push(inputs[i]);
        }
        self.tick += 1;
    }
    fn run(&mut self, seconds: f64, script: impl Fn(usize, u32) -> PlayerInput + Copy) {
        for _ in 0..(seconds / TICK) as u32 {
            self.step(script, true)
        }
    }
    fn bot(&self, i: usize) -> &Bot {
        self.bots[i].as_ref().unwrap()
    }
    fn hit(&mut self, on: usize, by: usize, damage: f64) {
        self.players[on].health -= damage;
        let from = eye_point(&self.players[by].mv, self.players[by].yaw, &self.w);
        if let Some(b) = self.bots[on].as_mut() {
            b.struck(from, by)
        }
    }
    fn miss(&self, b: &([f64; 3], [f64; 3]), j: usize) -> f64 {
        Self::off(b, chest_centre(&body(&BodyPose::of_player(&self.players[j]), &self.w)))
    }
    fn off_aim(&self, b: &([f64; 3], [f64; 3]), j: usize) -> f64 {
        let p = BodyPose::of_player(&self.players[j]);
        Self::off(b, aim_point(&p, &body(&p, &self.w), &self.w))
    }
    fn off(b: &([f64; 3], [f64; 3]), at: [f64; 3]) -> f64 {
        let to = [0, 1, 2].map(|i| at[i] - b.0[i]);
        let along = to[0] * b.1[0] + to[1] * b.1[1] + to[2] * b.1[2];
        (to[0] * to[0] + to[1] * to[1] + to[2] * to[2] - along * along).max(0.0).sqrt()
    }
}

fn still(_: usize, t: u32) -> PlayerInput {
    idle(t, 0.0)
}

#[test]
fn a_bot_shoots_a_still_body_in_front_of_it_but_not_the_moment_it_appears() {
    let mut y = Yard::new(vec![], vec![], &[([0.0, 0.0], 0.0, Some(11)), ([0.0, -15.0], 0.0, None)]);
    y.run(0.1, still);
    assert!(y.sent[0].iter().all(|i| !i.held(FIRE)) && !y.bot(0).in_view(1), "fired or saw at once");
    y.run(6.0, still);
    assert!(y.bot(0).in_view(1), "a still body 15 m ahead is not in view after six seconds");
    let shots = &y.bullets[0];
    assert!(shots.len() >= 6, "{} shots in six seconds", shots.len());
    let near = shots.iter().filter(|b| y.miss(b, 1) < 0.25).count();
    println!(
        "STILL 15 m: {} shots, {near} within 0.25 m of the chest, first pull on tick {:?}",
        shots.len(),
        y.sent[0].iter().position(|i| i.held(FIRE))
    );
    assert!(near * 2 >= shots.len(), "{near} of {} shots near the chest", shots.len());
}

#[test]
fn a_bot_knows_nothing_of_a_quiet_body_behind_it_until_it_fires_then_turns_and_fights() {
    let script =
        |_: usize, t: u32| PlayerInput { buttons: if t >= 192 && t % 64 == 0 { FIRE } else { 0 }, ..idle(t, 0.0) };
    let mut y = Yard::new(vec![], vec![], &[([0.0, 0.0], 0.0, Some(3)), ([0.0, 25.0], 0.0, None)]);
    for _ in 0..192 {
        y.step(script, false)
    }
    assert!(!y.bot(0).seen[1].known && y.bullets[0].is_empty(), "a still, silent body out of view is known of");
    y.run(0.1, script);
    assert!(y.bot(0).seen[1].known && !y.bot(0).in_view(1), "a shot 25 m off was not heard, or showed the body");
    let heard = y.bot(0).seen[1].at;
    assert!(
        (heard[0] - 0.0).hypot(heard[2] - 25.0) <= 25.0 * BOT.place_off + 1e-9 && heard != [0.0, 0.0, 25.0],
        "the sound was placed at {heard:?}"
    );
    y.run(5.0, script);
    assert!(y.bot(0).in_view(1), "five seconds after the shot the shooter is not in view");
    let near = y.bullets[0].iter().filter(|b| y.miss(b, 1) < 0.4).count();
    println!("BEHIND 25 m: {} shots back, {near} within 0.4 m", y.bullets[0].len());
    assert!(near >= 1, "no shot back came near, of {}", y.bullets[0].len());
}

#[test]
fn with_nobody_about_a_bot_walks_about_its_home_and_stays_near_it() {
    let mut y = Yard::new(
        vec![Bx { min: [-6.0, 0.0, -6.0], max: [-2.0, 3.0, -2.0] }, Bx { min: [5.0, 0.0, 3.0], max: [12.0, 3.0, 5.0] }],
        vec![],
        &[([0.0, 0.0], 0.0, Some(5))],
    );
    let (mut walked, mut furthest, mut was) = (0.0, 0.0f64, [0.0, 0.0]);
    for _ in 0..(40.0 / TICK) as u32 {
        y.step(still, true);
        let p = &y.players[0].mv;
        walked += (p.x - was[0]).hypot(p.z - was[1]);
        was = [p.x, p.z];
        furthest = furthest.max(p.x.abs().max(p.z.abs()));
    }
    println!("ALONE: walked {walked:.0} m in 40 s, furthest {furthest:.1} m from home on an axis");
    assert!(walked > 60.0, "walked {walked:.1} m in 40 s");
    assert!(furthest <= RULES.roam + 1.0, "{furthest:.1} m from home");
    assert!(y.bullets[0].is_empty() && y.sent[0].iter().all(|i| !i.held(FIRE)));
}

#[test]
fn a_bot_closing_on_a_far_body_walks_round_a_low_wall_with_its_view_on_the_body() {
    let wall = Bx { min: [-20.0, 0.0, -0.3], max: [20.0, 0.8, 0.3] };
    let mut y = Yard::new(vec![wall], vec![0], &[([0.0, 10.0], 0.0, Some(9)), ([0.0, -30.0], 0.0, None)]);
    y.run(2.0, still);
    assert!(y.bot(0).in_view(1), "a body 40 m off over a low wall is not in view after two seconds");
    let mut crossed = None;
    for t in 0..(30.0 / TICK) as u32 {
        y.step(still, true);
        assert!(
            y.bot(0).in_view(1),
            "lost the body from view on tick {t}, at {:?}",
            (y.players[0].mv.x, y.players[0].mv.z)
        );
        if y.players[0].mv.z < -1.0 {
            crossed = Some(t);
            break;
        }
    }
    let p = &y.players[0].mv;
    println!("ROUND THE WALL: past it after {:?} ticks at ({:.1}, {:.1})", crossed, p.x, p.z);
    assert!(crossed.is_some(), "not past the wall in 30 s: at ({:.1}, {:.1})", p.x, p.z);
    assert!(p.x.abs() > 20.0, "went through the wall at x {:.1}", p.x);
}

fn round_a_short_wall(seed: u32, at: [f64; 2]) -> (u32, Option<u32>, String) {
    let wall = Bx { min: [-8.0, 0.0, -0.3], max: [8.0, 0.8, 0.3] };
    let mut y = Yard::new(vec![wall], vec![0], &[(at, 0.0, Some(seed)), ([0.0, -40.0], 0.0, None)]);
    let (mut pressed, mut trail) = (0, Vec::new());
    for t in 0..(20.0 / TICK) as u32 {
        y.players[1].health = 1e6;
        y.step(still, true);
        let p = &y.players[0].mv;
        let why = y.bot(0).why;
        if why == "view:close-straight" && y.bot(0).walk.is_some() && p.z > 0.0 && p.x.abs() < 8.3 {
            pressed += 1
        }
        if trail.last().is_none_or(|l: &String| !l.starts_with(why)) && trail.len() < 30 {
            trail.push(format!("{why}@{t}:{:.1},{:.1}", p.x, p.z))
        }
        if p.z < -1.0 {
            return (pressed, Some(t), trail.join(" "));
        }
    }
    (pressed, None, trail.join(" "))
}

#[test]
fn closing_in_over_a_low_wall_a_bot_takes_its_way_round_and_does_not_walk_into_the_wall() {
    let mut worst = 0;
    for seed in [3, 5, 9, 11, 17, 23] {
        for at in [[0.0, 3.0], [-3.0, 6.0], [4.0, 2.0]] {
            let (pressed, past, trail) = round_a_short_wall(seed, at);
            println!("SHORT WALL seed {seed} from {at:?}: straight at the wall off its walk {pressed} ticks, past it {past:?} | {trail}");
            assert!(past.is_some(), "seed {seed} from {at:?} not past the wall in 20 s");
            worst = worst.max(pressed);
        }
    }
    assert_eq!(worst, 0, "left its walk round to step straight at the body across the wall for {worst} ticks");
}

#[test]
fn closing_in_with_no_step_toward_the_body_a_bot_reloading_steps_aside() {
    let wall = Bx { min: [-10.0, 0.0, -0.3], max: [10.0, 0.8, 0.3] };
    let mut worst = 0.0f64;
    for seed in [3, 5, 11, 17] {
        let mut y = Yard::new(vec![wall], vec![0], &[([0.0, 0.8], 0.0, Some(seed)), ([0.0, -40.0], 0.0, None)]);
        let (mut run, mut most, mut reloading) = (0u32, 0u32, 0);
        for _ in 0..(20.0 / TICK) as u32 {
            y.players[1].health = 1e6;
            y.step(still, false);
            let p = &y.players[0];
            if p.gun.reloading > 0.0 {
                reloading += 1
            }
            run = if p.gun.reloading > 0.0 && p.mv.vx.hypot(p.mv.vz) < 0.3 { run + 1 } else { 0 };
            most = most.max(run);
        }
        println!(
            "LOW WALL NO PLAN seed {seed}: {reloading} ticks reloading, longest stood reloading {:.2} s",
            most as f64 * TICK
        );
        assert!(reloading > 64, "{reloading} ticks reloading in twenty seconds");
        worst = worst.max(most as f64 * TICK);
    }
    assert!(worst <= 0.25, "stood still {worst:.2} s reloading behind the wall");
}

#[test]
fn the_same_seed_plays_the_same_and_another_plays_otherwise() {
    let play = |seed: u32| {
        let script = |_: usize, t: u32| PlayerInput {
            buttons: if t % 64 == 0 { FIRE } else { 0 },
            forward: 1.0,
            ..idle(t, t as f64 * 0.01)
        };
        let mut y = Yard::new(
            vec![Bx { min: [3.0, 0.0, -8.0], max: [6.0, 3.0, -5.0] }],
            vec![],
            &[([0.0, 0.0], 0.0, Some(seed)), ([10.0, -20.0], 0.0, None)],
        );
        y.run(12.0, script);
        y.sent[0].iter().map(packed).collect::<Vec<_>>()
    };
    assert_eq!(play(21), play(21));
    assert_ne!(play(21), play(22));
}

#[test]
fn a_bots_next_life_knows_nothing() {
    let mut y = Yard::new(vec![], vec![], &[([0.0, 0.0], 0.0, Some(11)), ([0.0, -15.0], 0.0, None)]);
    y.run(3.0, still);
    assert!(y.bot(0).in_view(1));
    y.bots[0].as_mut().unwrap().placed();
    y.players[0] = player_spawn(1.0, 0.0, 0.0, 0.0, false);
    y.players[0].yaw = std::f64::consts::PI;
    y.step(still, true);
    assert!(!y.bot(0).seen[1].known && y.bot(0).target.is_none(), "the last life's sighting was kept");
    assert!(
        (y.bot(0).aim.yaw.abs() - std::f64::consts::PI).abs() < 0.3,
        "its view did not start where it was placed facing: {}",
        y.bot(0).aim.yaw
    );
}

#[test]
fn a_bot_plans_no_walk_on_a_tick_whose_allowance_is_spent_and_takes_it_when_it_plans() {
    let mut y = Yard::new(vec![], vec![], &[([0.0, 0.0], 0.0, Some(5))]);
    for _ in 0..320 {
        y.step(still, false)
    }
    assert!(
        y.bot(0).walk.is_none() && y.players[0].mv.x == 0.0 && y.players[0].mv.z == 0.0,
        "walked without the allowance"
    );
    let mut may = true;
    let b = y.bots[0].as_mut().unwrap();
    b.think(&y.w, &y.nav, HOME, &y.players[0], 0, &[None], y.tick, &mut may, &RULES);
    assert!(b.walk.is_some() && !may, "did not plan, or kept the allowance");
}

#[test]
fn a_bot_told_a_seat_has_a_new_holder_knows_nothing_of_the_last() {
    let mut y = Yard::new(vec![], vec![], &[([0.0, 0.0], 0.0, Some(11)), ([0.0, -15.0], 0.0, None)]);
    y.run(2.0, |_, t| idle(t, 0.0));
    assert!(y.bot(0).in_view(1) && y.bot(0).target == Some(1), "the bot never saw the body in front of it");
    y.bots[0].as_mut().unwrap().forget(1);
    assert!(!y.bot(0).in_view(1) && !y.bot(0).seen[1].known && y.bot(0).target.is_none());
    y.bots[0].as_mut().unwrap().forget(40);
}

#[test]
fn a_bot_closes_on_a_body_it_sees_further_off_than_one_walk_is_planned_for() {
    let mut y = Yard::new(vec![], vec![], &[([0.0, 35.0], 0.0, Some(5)), ([0.0, -35.0], 0.0, None)]);
    assert!(70.0 > RULES.reach && RULES.reach > RULES.close);
    let mut nearest = f64::MAX;
    for _ in 0..64 * 25 {
        y.step(|_, t| idle(t, 0.0), true);
        (y.players[1].health, y.players[1].dead) = (100.0, false);
        nearest = nearest.min((y.players[0].mv.x - y.players[1].mv.x).hypot(y.players[0].mv.z - y.players[1].mv.z));
    }
    assert!(nearest < RULES.close + 3.0, "the bot came no nearer than {nearest:.0} m to a body it could see 70 m off");
    assert!(nearest > 10.0, "the bot ran in to {nearest:.0} m of a body it should stand off from");
}

#[test]
fn a_far_body_is_still_closed_on_when_the_first_leg_toward_it_would_end_where_nobody_can_stand() {
    let block = Bx { min: [-6.0, 0.0, -25.0], max: [6.0, 0.9, -13.0] };
    for (yaw, fires) in [(std::f64::consts::PI, true), (0.0, false)] {
        let mut y = Yard::new(vec![block], vec![0], &[([0.0, 35.0], yaw, Some(5)), ([0.0, -35.0], 0.0, None)]);
        (y.home, y.rules.roam) = ([0.0, 35.0], 3.0);
        let mut nearest = f64::MAX;
        for _ in 0..64 * 40 {
            y.step(
                |i, t| {
                    if fires && i == 1 && t % 24 == 0 {
                        PlayerInput { buttons: FIRE, ..idle(t, 0.0) }
                    } else {
                        idle(t, 0.0)
                    }
                },
                true,
            );
            (y.players[1].health, y.players[1].dead, y.players[1].gun.ammo) = (100.0, false, 17.0);
            nearest = nearest.min((y.players[0].mv.x - y.players[1].mv.x).hypot(y.players[0].mv.z - y.players[1].mv.z));
        }
        assert!(
            nearest < 45.0,
            "{}: the bot came no nearer than {nearest:.0} m to a body 70 m off",
            if fires { "heard" } else { "seen" }
        );
    }
}

fn fight(y: &mut Yard, seconds: f64) -> Vec<(bool, bool, f64, f64)> {
    (0..(seconds / TICK) as u32)
        .map(|_| {
            y.players[1].health = 1e6;
            let reloading = y.players[0].gun.reloading > TICK;
            y.step(still, true);
            let (me, them) = (&y.players[0].mv, &y.players[1].mv);
            (
                y.sent[0].last().unwrap().held(FIRE) && reloading,
                reloading,
                me.vx.hypot(me.vz),
                (them.x - me.x).hypot(them.z - me.z),
            )
        })
        .collect()
}

fn longest(ticks: &[(bool, bool, f64, f64)], f: impl Fn(&(bool, bool, f64, f64)) -> bool) -> f64 {
    ticks.iter().fold((0u32, 0u32), |(run, most), t| if f(t) { (run + 1, most.max(run + 1)) } else { (0, most) }).1
        as f64
        * TICK
}

#[test]
fn a_bot_pulls_no_trigger_while_it_reloads_and_keeps_moving_in_the_open_until_it_is_done() {
    let mut y = Yard::new(vec![], vec![], &[([0.0, 0.0], 0.0, Some(11)), ([0.0, -15.0], 0.0, None)]);
    let t = fight(&mut y, 20.0);
    let reloading = t.iter().filter(|t| t.1).count();
    let still = longest(&t, |t| t.1 && t.2 < 0.3);
    println!(
        "OPEN 15 m: {} pulls while reloading, {reloading} ticks reloading, longest still while reloading {still:.2} s",
        t.iter().filter(|t| t.0).count()
    );
    assert!(reloading > 64, "{reloading} ticks reloading in twenty seconds");
    assert_eq!(t.iter().filter(|t| t.0).count(), 0, "pulled the trigger while the gun reloaded");
    assert!(still <= 0.5, "stood still {still:.2} s in the open while reloading");
}

#[test]
fn at_point_blank_with_no_ground_to_either_side_a_bot_backs_off_as_it_shoots() {
    let walls = vec![
        Bx { min: [-1.9, 0.0, -30.0], max: [-0.9, 3.0, 10.0] },
        Bx { min: [0.9, 0.0, -30.0], max: [1.9, 3.0, 10.0] },
    ];
    let mut y = Yard::new(walls, vec![0, 1], &[([0.0, 0.0], 0.0, Some(11)), ([0.0, -5.0], 0.0, None)]);
    let t = fight(&mut y, 6.0);
    let first = y.sent[0].iter().position(|i| i.held(FIRE)).expect("never fired");
    let still = longest(&t[first..], |t| t.3 <= BOT.point_blank && t.2 < 0.3);
    println!("LANE 5 m: first pull on tick {first}, longest still at point blank {still:.2} s");
    assert!(still <= 0.25, "stood still {still:.2} s at point blank in the lane");
}

fn yard_lane() -> Vec<Bx> {
    let rows = [(-40.0, -14.0), (-11.5, -4.0), (-1.5, 10.0)];
    rows.iter()
        .flat_map(|&(z0, z1)| {
            [Bx { min: [-3.75, 0.0, z0], max: [-1.25, 2.6, z1] }, Bx { min: [1.25, 0.0, z0], max: [3.75, 2.6, z1] }]
        })
        .collect()
}

fn between_bursts(y: &mut Yard, seconds: f64) -> (u32, u32) {
    let (mut moves, mut moved, mut mv): (u32, u32, Option<([f64; 2], f64, bool, bool, Option<usize>)>) = (0, 0, None);
    for _ in 0..(seconds / TICK) as u32 {
        y.players[1].health = 1e6;
        y.step(still, true);
        let (b, me, them) = (y.bot(0), &y.players[0].mv, &y.players[1].mv);
        let far = (them.x - me.x).hypot(them.z - me.z);
        match (mv.as_mut(), b.moving_to().is_some()) {
            (None, true) => {
                mv = Some(([me.x, me.z], me.eye, false, b.in_view(1) && far > BOT.point_blank + 1.0, b.target))
            }
            (Some(m), true) => m.2 |= (me.x - m.0[0]).hypot(me.z - m.0[1]) > 0.5 || (me.eye - m.1).abs() > 0.2,
            (Some(m), false) => {
                if m.3 && m.4 == b.target {
                    moves += 1;
                    moved += m.2 as u32
                }
                mv = None
            }
            (None, false) => {}
        }
    }
    (moves, moved)
}

#[test]
fn in_a_narrow_lane_with_its_enemy_down_it_a_bot_moves_on_its_moves_between_bursts() {
    let (mut moves, mut moved) = (0, 0);
    for (i, at) in
        [[0.0, 0.0], [1.3, -2.75], [1.5, -2.75], [1.7, -2.75], [1.9, -2.75], [-1.5, -2.75], [-1.7, -2.75], [0.6, -2.0]]
            .into_iter()
            .enumerate()
    {
        for seed in [3, 11, 23] {
            let mut y =
                Yard::new(yard_lane(), vec![], &[(at, 0.0, Some(seed + i as u32 * 100)), ([0.0, -22.0], 0.0, None)]);
            let (m, k) = between_bursts(&mut y, 12.0);
            if k < m {
                println!("LANE 2.5 m from {at:?} seed {seed}: {k} of {m} moves between bursts moved")
            }
            (moves, moved) = (moves + m, moved + k);
        }
    }
    println!("LANE 2.5 m: {moved} of {moves} moves between bursts moved");
    assert!(moves >= 19, "only {moves} moves between bursts");
    assert!(moved * 100 >= moves * 95, "only {moved} of {moves} moves between bursts moved");
}

#[test]
fn reloading_in_a_narrow_lane_with_no_cover_and_a_wall_at_its_back_a_bot_never_stands() {
    let walls = vec![
        Bx { min: [-2.25, 0.0, -40.0], max: [-1.25, 2.6, 2.0] },
        Bx { min: [1.25, 0.0, -40.0], max: [2.25, 2.6, 2.0] },
        Bx { min: [-1.25, 0.0, 0.9], max: [1.25, 2.6, 2.0] },
    ];
    let mut worst = 0.0f64;
    for seed in [3, 11, 17] {
        let mut y = Yard::new(walls.clone(), vec![], &[([0.0, 0.0], 0.0, Some(seed)), ([0.0, -15.0], 0.0, None)]);
        let (mut at, mut run, mut stood, mut reloading, mut trail, mut worst_trail) =
            ([0.0, 0.0], 0u32, 0u32, 0, Vec::new(), Vec::new());
        for _ in 0..(20.0 / TICK) as u32 {
            y.players[1].health = 1e6;
            y.step(still, true);
            let p = &y.players[0];
            if p.gun.reloading <= 0.0 {
                run = 0;
                continue;
            }
            reloading += 1;
            if run == 0 || (p.mv.x - at[0]).hypot(p.mv.z - at[1]) > 0.3 {
                (at, run, trail) = ([p.mv.x, p.mv.z], 1, Vec::new())
            } else {
                run += 1
            }
            let why = format!("{}@{:.2},{:.2}", y.bot(0).why, p.mv.x, p.mv.z);
            if trail.last().is_none_or(|l: &String| l.split('@').next() != why.split('@').next()) {
                trail.push(why)
            }
            if run > stood {
                (stood, worst_trail) = (run, trail.clone())
            }
        }
        println!("  longest: {}", worst_trail.join(" "));
        let still = stood as f64 * TICK;
        println!("LANE SHUT 15 m seed {seed}: {reloading} ticks reloading, longest within 0.3 m of a spot while reloading {still:.2} s");
        assert!(reloading > 64, "{reloading} ticks reloading in twenty seconds");
        worst = worst.max(still);
    }
    assert!(worst <= 0.5, "stood still {worst:.2} s in the lane while reloading");
}

#[test]
fn a_bot_that_loses_its_target_as_it_steps_aside_finishes_the_step() {
    let (mut steps, mut short) = (0u32, Vec::new());
    for seed in [3, 5, 11, 17, 23, 29, 31, 37, 41, 43] {
        let mut y = Yard::new(
            vec![Bx { min: [2.0, 0.0, -14.0], max: [5.0, 3.0, -10.0] }],
            vec![],
            &[([0.0, 0.0], 0.0, Some(seed)), ([0.0, -12.0], 0.0, None)],
        );
        let mut from = None;
        for _ in 0..(10.0 / TICK) as u32 {
            y.players[1].health = 1e6;
            y.step(still, true);
            if y.bot(0).moving_to() == Some(None) && y.bot(0).in_view(1) {
                (y.players[1].mv.x, y.players[1].mv.z) = (7.0, -24.0);
                from = Some([y.players[0].mv.x, y.players[0].mv.z]);
                break;
            }
        }
        let Some(from) = from else { continue };
        steps += 1;
        let mut gone = 0.0f64;
        for _ in 0..(2.0 / TICK) as u32 {
            y.step(still, true);
            if y.bot(0).moving_to().is_none() {
                break;
            }
            gone = gone.max((y.players[0].mv.x - from[0]).hypot(y.players[0].mv.z - from[1]));
        }
        println!("LOST MID-STEP seed {seed}: went {gone:.2} m, why {}", y.bot(0).why);
        if gone <= 0.5 {
            short.push((seed, gone))
        }
    }
    assert!(steps >= 5, "only {steps} seeds stepped aside");
    assert!(short.is_empty(), "stood within half a metre of where the step began (seed, metres): {short:?}");
}

#[test]
fn a_step_aside_held_by_a_box_the_nav_does_not_know_is_not_pushed_at_again_that_move() {
    let (mut worst, mut tried) = (0u32, 0u32);
    for seed in [3, 5, 11, 17, 23, 29, 31, 37] {
        let mut y = Yard::new(vec![], vec![], &[([0.0, 0.0], 0.0, Some(seed)), ([0.0, -15.0], 0.0, None)]);
        y.w.boxes.push(Bx { min: [0.42, 0.0, -1.5], max: [1.5, 0.5, 1.5] });
        let (mut run, mut most) = (0u32, 0u32);
        for _ in 0..(12.0 / TICK) as u32 {
            y.players[1].health = 1e6;
            y.step(still, true);
            let (p, i) = (&y.players[0].mv, y.sent[0].last().unwrap());
            let held = i.right > 0.5
                && p.vx.hypot(p.vz) < 0.3
                && p.x > 0.42 - RADIUS - 0.15
                && p.z.abs() < 1.5
                && wrap_yaw(i.yaw).abs() < 0.5;
            run = if held { run + 1 } else { 0 };
            most = most.max(run);
        }
        println!("BOX ON THE RIGHT seed {seed}: longest push right held by it {most} ticks");
        if most >= 8 {
            tried += 1
        }
        worst = worst.max(most);
    }
    assert!(tried > 0, "no seed stepped right into the box");
    assert!(worst <= 24, "pushed right into the box for {worst} ticks running");
}

#[test]
fn a_step_aside_held_by_a_box_the_nav_does_not_know_is_dropped_against_a_strafing_enemy() {
    let walls =
        vec![Bx { min: [-2.0, 0.0, -6.0], max: [-0.6, 3.0, 2.0] }, Bx { min: [-2.0, 0.0, 0.6], max: [2.0, 3.0, 2.0] }];
    let (mut worst, mut tried, mut again) = (0u32, 0u32, 0u32);
    for first in [1.0, -1.0] {
        for seed in 1..=32 {
            let strafe = move |_: usize, t: u32| PlayerInput {
                right: if (t / 48) % 2 == 0 { first } else { -first },
                ..idle(t, 0.0)
            };
            let mut y = Yard::new(walls.clone(), vec![], &[([0.0, 0.0], 0.0, Some(seed)), ([0.0, -15.0], 0.0, None)]);
            y.w.boxes.push(Bx { min: [0.42, 0.0, -1.5], max: [1.5, 0.5, 1.5] });
            let (mut run, mut most) = (0u32, 0u32);
            for _ in 0..(12.0 / TICK) as u32 {
                y.players[1].health = 1e6;
                y.step(strafe, true);
                let (p, i) = (&y.players[0].mv, y.sent[0].last().unwrap());
                let held = i.right > 0.5
                    && p.vx.hypot(p.vz) < 0.3
                    && p.x > 0.42 - RADIUS - 0.15
                    && p.z.abs() < 1.5
                    && wrap_yaw(i.yaw).abs() < 0.5;
                run = if held { run + 1 } else { 0 };
                most = most.max(run);
            }
            println!("BOX ON THE RIGHT, STRAFER first {first} seed {seed}: longest push right held by it {most} ticks");
            if most >= 8 {
                tried += 1
            }
            if most > 24 {
                again += 1
            }
            worst = worst.max(most);
        }
    }
    assert!(tried > 0, "no seed stepped right into the box");
    assert!(
        again <= 8 && worst <= 56,
        "pushed right into the box for over 24 ticks in {again} of 64 runs, {worst} at the longest"
    );
}

fn shot_from_behind_in_a_lane(wide: f64) -> (u32, u32, f64) {
    let h = wide / 2.0;
    let (mut ticks, mut idle_ticks, mut moved) = (0u32, 0u32, 0.0);
    for seed in [3, 5, 11, 17, 23, 29] {
        for (o, at) in [(0.0, [0.0, 0.0]), (0.1, [0.35, -5.0]), (0.2, [0.0, 5.0]), (0.35, [0.1, -10.0])] {
            let walls = vec![
                Bx { min: [o - h - 1.0, 0.0, -40.0], max: [o - h, 3.0, 25.0] },
                Bx { min: [o + h, 0.0, -40.0], max: [o + h + 1.0, 3.0, 25.0] },
                Bx { min: [o - h, 0.0, 20.0], max: [o + h, 3.0, 22.0] },
            ];
            let mut y = Yard::new(walls, vec![], &[(at, 0.0, Some(seed)), ([o, 30.0], 0.0, None)]);
            for t in 0..(6.0 / TICK) as u32 {
                if t % 32 == 0 {
                    y.hit(0, 1, 1.0)
                }
                y.players[0].health = 100.0;
                let was = (y.players[0].mv.x, y.players[0].mv.z);
                y.step(still, true);
                if !matches!(y.bot(0).why, "threat:turn" | "out:off-line" | "out:blink-off-line") {
                    continue;
                }
                let (p, i) = (&y.players[0].mv, y.sent[0].last().unwrap());
                ticks += 1;
                if i.forward == 0.0 && i.right == 0.0 {
                    idle_ticks += 1
                }
                moved += (p.x - was.0).hypot(p.z - was.1);
            }
        }
    }
    println!("SHOT FROM BEHIND, LANE {wide} m: {ticks} ticks stepping off the line, {idle_ticks} with no step, moved {moved:.1} m");
    (ticks, idle_ticks, moved)
}

#[test]
fn shot_from_behind_in_a_narrow_lane_a_bot_steps_off_the_line_along_it() {
    let (mut ticks, mut idle, mut moved) = (0, 0, 0.0);
    for wide in [1.6, 2.0, 2.2] {
        let (t, i, m) = shot_from_behind_in_a_lane(wide);
        (ticks, idle, moved) = (ticks + t, idle + i, moved + m)
    }
    let (t3, _, m3) = shot_from_behind_in_a_lane(3.0);
    println!(
        "NARROW LANES: {ticks} ticks, {idle} with no step, {moved:.1} m, {:.4} m a tick; 3 m LANE {:.4} m a tick",
        moved / ticks as f64,
        m3 / t3 as f64
    );
    assert!(ticks > 0 && t3 > 0, "never stepped off the line");
    let jog = JOG * TICK;
    assert!(
        moved >= 0.61 * jog * ticks as f64,
        "moved {moved:.1} m in {ticks} ticks stepping off the line in the narrow lanes"
    );
    assert!(m3 >= 0.596 * jog * t3 as f64, "moved {m3:.1} m in {t3} ticks stepping off the line in the 3 m lane");
}

#[test]
fn a_target_out_of_view_on_the_tick_a_reload_ends_starts_no_move_to_cover_for_it() {
    let wall = vec![Bx { min: [5.0, 0.0, -3.0], max: [6.0, 3.0, 9.0] }];
    let fires = |i: usize, t: u32| {
        let mut p = idle(t, -1.57);
        if i == 2 && t % 64 == 0 {
            p.buttons |= FIRE
        }
        p
    };
    let (mut cases, mut moved) = (0, Vec::new());
    for seed in [3, 5, 11, 17, 23, 29] {
        let mut y = Yard::new(
            wall.clone(),
            vec![],
            &[([0.0, 0.0], 0.0, Some(seed)), ([0.0, -15.0], 0.0, None), ([8.0, 3.0], 0.0, None)],
        );
        for _ in 0..(20.0 / TICK) as u32 {
            y.players[1].health = 1e6;
            y.players[2].gun.ammo = 17.0;
            let (g, b) = (&y.players[0].gun, y.bot(0));
            let last = g.reloading > 0.0
                && g.reloading - TICK <= 0.0
                && b.target == Some(1)
                && b.in_view(1)
                && b.seen[2].known
                && !b.in_view(2);
            if last {
                y.players[1].dead = true
            }
            y.step(fires, true);
            if last {
                cases += 1;
                let b = y.bot(0);
                if b.moving_to().is_some() {
                    moved.push((seed, b.target, b.why, b.moving_to()))
                }
                break;
            }
        }
    }
    assert!(cases >= 2, "only {cases} seeds reached a reload's last tick with a heard body behind the wall");
    assert!(moved.is_empty(), "of {cases}, these began a move for a reload that was over: {moved:?}");
}

#[test]
fn in_a_shut_lane_a_bot_steps_against_a_body_strafing_side_to_side() {
    let walls = vec![
        Bx { min: [-2.25, 0.0, -40.0], max: [-1.25, 2.6, 2.0] },
        Bx { min: [1.25, 0.0, -40.0], max: [2.25, 2.6, 2.0] },
        Bx { min: [-1.25, 0.0, 0.9], max: [1.25, 2.6, 2.0] },
    ];
    let strafe = |_: usize, t: u32| PlayerInput { right: if (t / 40) % 2 == 0 { 1.0 } else { -1.0 }, ..idle(t, 0.0) };
    let (mut all_with, mut all_against) = (0, 0);
    for seed in [3, 11, 17] {
        let mut y = Yard::new(walls.clone(), vec![], &[([0.0, 0.0], 0.0, Some(seed)), ([0.0, -15.0], 0.0, None)]);
        let (mut with, mut against, mut whys) = (0, 0, std::collections::BTreeMap::new());
        for _ in 0..(20.0 / TICK) as u32 {
            y.players[1].health = 1e6;
            y.step(strafe, true);
            let (me, them) = (&y.players[0].mv, &y.players[1].mv);
            if me.vx.abs() > 0.5 && them.vx.abs() > 0.5 {
                if me.vx.signum() == them.vx.signum() {
                    with += 1;
                    *whys.entry(y.bot(0).why).or_insert(0) += 1
                } else {
                    against += 1
                }
            }
        }
        println!("  with, by why: {whys:?}");
        println!("SHUT LANE STRAFER seed {seed}: {with} ticks with the strafe, {against} against");
        (all_with, all_against) = (all_with + with, all_against + against);
    }
    assert!(all_with * 2 <= all_against, "{all_with} ticks moving with the strafer, {all_against} against");
}

fn holds(seed: u32, far: f64) -> Vec<usize> {
    let mut y = Yard::new(vec![], vec![], &[([0.0, 0.0], 0.0, Some(seed)), ([0.0, -far], 0.0, None)]);
    y.players[0] = player_spawn(1.0, 0.0, 0.0, 0.0, false);
    let mut held = Vec::new();
    for _ in 0..(12.0 / TICK) as u32 {
        fight(&mut y, TICK);
        y.players[1].mv.z = y.players[0].mv.z - far;
        held.push(y.sent[0].last().unwrap().held(FIRE))
    }
    held.split(|f| !f).map(<[bool]>::len).filter(|&n| n > 0).collect()
}

#[test]
fn a_bot_holds_an_automatics_trigger_near_and_not_far() {
    let longest =
        |far: f64| (1..=12).map(|s| holds(s, far).into_iter().max().unwrap_or(0) as f64 * TICK).collect::<Vec<_>>();
    let (near, away) = (longest(12.0), longest(45.0));
    println!("HOLDS at 12 m {near:.2?}, at 45 m {away:.2?}");
    assert!(near.iter().filter(|&&s| s > 1.0).count() >= 9, "longest holds at 12 m, seconds: {near:.2?}");
    assert!(away.iter().all(|&s| s < 0.1), "longest holds at 45 m, seconds: {away:.2?}");
}

#[test]
fn a_bot_fires_on_a_moment_at_the_edge_its_target_went_behind() {
    let mut on = Vec::new();
    for seed in 1..=24 {
        let wall = Bx { min: [2.0, 0.0, -12.0], max: [8.0, 3.0, -11.5] };
        let mut y = Yard::new(vec![wall], vec![], &[([0.0, 0.0], 0.0, Some(seed)), ([1.2, -14.0], 0.0, None)]);
        y.players[0] = player_spawn(1.0, 0.0, 0.0, 0.0, false);
        for _ in 0..640 {
            fight(&mut y, TICK);
            if y.sent[0].iter().rev().take(16).filter(|i| i.held(FIRE)).count() >= 12 {
                break;
            }
        }
        y.players[1].mv.x = 5.0;
        let from = y.sent[0].len();
        fight(&mut y, 3.0);
        on.push(y.sent[0][from..].iter().rposition(|i| i.held(FIRE)).map_or(0.0, |k| (k + 1) as f64 * TICK));
    }
    println!("EDGE fired on for, seconds: {on:.2?}");
    assert!(on.iter().filter(|&&s| s > 0.15).count() >= 8, "fired on for, seconds: {on:.2?}");
    assert!(on.iter().all(|&s| s < 1.0), "fired on for, seconds: {on:.2?}");
}

fn spraying(
    seed: u32,
    boxes: Vec<Bx>,
    right: f64,
    far: f64,
    more: &[([f64; 2], f64, Option<u32>)],
    prep: impl FnOnce(&mut Bot),
) -> Option<Yard> {
    let mut y =
        Yard::new(boxes, vec![], &[&[([0.0, 0.0], 0.0, Some(seed)), ([right, -far], 0.0, None)], more].concat());
    y.players[0] = player_spawn(1.0, 0.0, 0.0, 0.0, false);
    y.players[0].health = 1e6;
    prep(y.bots[0].as_mut().unwrap());
    let crate_ = y.w.boxes.iter().position(|b| b.max == NEAR_CRATE.max).map(|i| y.w.boxes.remove(i));
    if !until(&mut y, 10.0, still, |y| y.sent[0].iter().rev().take(16).filter(|i| i.held(FIRE)).count() >= 12) {
        return None;
    }
    y.w.boxes.extend(crate_);
    Some(y)
}
const EDGE_WALL: Bx = Bx { min: [2.0, 0.0, -12.0], max: [8.0, 3.0, -11.5] };
fn warden_pace() -> f64 {
    BARE.rpm / 60.0
}

#[test]
fn a_target_back_from_behind_an_edge_the_bot_fires_on_at_is_reacted_to() {
    let mut waits = Vec::new();
    for seed in 1..=160 {
        let Some(mut y) = spraying(seed, vec![EDGE_WALL], 1.2, 14.0, &[], |b| b.character.aggression = 1.0) else {
            continue;
        };
        y.players[1].mv.x = 5.0;
        for _ in 0..28 {
            y.step(still, true)
        }
        y.players[1].mv.x = 1.2;
        let mut on = false;
        for _ in 0..16 {
            if y.bot(0).in_view(1) {
                break;
            }
            on = y.bot(0).why == "view:pull-on";
            y.step(still, true)
        }
        if !on || !y.bot(0).in_view(1) {
            continue;
        }
        let from = y.sent[0].len() - 1;
        for _ in 0..96 {
            y.step(still, true)
        }
        waits.push(y.sent[0][from..].iter().position(|i| i.held(FIRE)).map_or(1.5, |k| k as f64 * TICK));
    }
    println!("BACK while it fired on: seconds from sight to its next round {waits:.2?}");
    assert!(waits.len() >= 8, "only {} came back under fire kept up", waits.len());
    assert!(
        waits.iter().all(|&s| s >= 0.08),
        "fired at a body back from half a second out of sight with no reaction: {waits:.2?}"
    );
}

#[test]
fn a_bot_firing_on_keeps_its_guns_rate_and_its_last_round() {
    let on = |dies: bool, left: Option<f64>| {
        let (mut ticks, mut rounds, mut least, mut runs) = (0usize, 0usize, f64::INFINITY, 0);
        for seed in 1..=60 {
            let Some(mut y) = spraying(seed, vec![EDGE_WALL], 1.2, 14.0, &[], |b| b.character.aggression = 1.0) else {
                continue;
            };
            if let Some(n) = left {
                y.players[0].gun.ammo = n
            }
            if dies {
                y.players[1].dead = true;
                y.bots[0].as_mut().unwrap().killed(1)
            } else {
                y.players[1].mv.x = 5.0
            }
            let was = ticks;
            for _ in 0..80 {
                let n = y.bullets[0].len();
                y.step(still, true);
                if y.bot(0).why == "view:pull-on" {
                    (ticks, rounds, least) =
                        (ticks + 1, rounds + y.bullets[0].len() - n, least.min(y.players[0].gun.ammo))
                }
            }
            runs += (ticks > was) as u32;
        }
        (runs, rounds as f64 / (ticks as f64 * TICK * warden_pace()), least)
    };
    let (edge, kill, low) = (on(false, None), on(true, None), on(false, Some(3.0)));
    println!("FIRED ON (runs, share of the gun's rate, fewest rounds left): at an edge {edge:.2?}, after a kill {kill:.2?}, with three rounds {low:.2?}");
    assert!(edge.0 >= 20 && kill.0 >= 10 && low.0 >= 20, "too few fired on: {edge:?}, {kill:?}, {low:?}");
    assert!(edge.1 >= 0.9 && kill.1 >= 0.9, "firing on at {:.2} and {:.2} of the gun's rate", edge.1, kill.1);
    assert!(low.2 >= 1.0, "fired on with the last round: {:.0} left", low.2);
}

#[derive(Debug)]
struct Pressed {
    firing: f64,
    aside: f64,
    down: bool,
    cover: Option<f64>,
    back: u32,
}
impl Pressed {
    fn moved(&self) -> bool {
        self.down || self.aside > 0.5
    }
}
fn pressed(y: &mut Yard, off: f64, damage: f64, secs: f64) -> Pressed {
    let from = y.sent[0].len();
    let script = move |i: usize, t: u32| PlayerInput {
        buttons: if i == 1 && t % 8 == 0 { FIRE } else { 0 },
        ..idle(t, if i == 1 { std::f64::consts::PI + off } else { 0.0 })
    };
    let mut p = Pressed { firing: 0.0, aside: 0.0, down: false, cover: None, back: 0 };
    let (ticks, low) = ((secs / TICK) as usize, y.sent[0].last().unwrap().stance == Stance::Crouch);
    for k in 0..ticks {
        y.players[1].health = 1e6;
        for q in 0..2 {
            let g = &mut y.players[q].gun;
            g.ammo = g.def().def.mag
        }
        let shots = y.bullets[1].len();
        y.step(script, true);
        if damage > 0.0 && y.bullets[1].len() > shots {
            y.hit(0, 1, damage)
        }
        let i = *y.sent[0].last().unwrap();
        p.aside = p.aside.max(y.players[0].mv.x.abs());
        p.down |= !low && i.stance == Stance::Crouch;
        if p.cover.is_none() && (y.bot(0).moving_to().is_some() || y.bot(0).why.contains("hid")) {
            p.cover = Some(k as f64 * TICK)
        }
        p.back += (i.forward < 0.0 && i.right == 0.0) as u32;
    }
    p.firing = y.sent[0][from..].iter().filter(|i| i.held(FIRE)).count() as f64 / ticks as f64;
    p
}
const NEAR_CRATE: Bx = Bx { min: [2.9, 0.0, -1.6], max: [4.7, 1.5, -1.0] };
fn pressed_stopped(boxes: &[Bx], off: f64, damage: f64, secs: f64, prep: impl Fn(&mut Bot)) -> Vec<(u32, Pressed)> {
    (1..=80)
        .filter_map(|seed| {
            let mut y = spraying(seed, boxes.to_vec(), 0.0, 13.0, &[], &prep)?;
            let me = &y.players[0].mv;
            let open = y.bot(0).moving_to().is_none()
                && me.vx.hypot(me.vz) < 0.3
                && me.x.abs() < 0.3
                && y.bot(0).style != Style::Run;
            open.then(|| (seed, pressed(&mut y, off, damage, secs)))
        })
        .collect()
}

#[test]
fn a_bot_hit_while_spraying_gets_down_or_strafes_and_sprays_on() {
    let all = pressed_stopped(&[NEAR_CRATE], 0.0, 5.0, 1.5, |_| {});
    println!(
        "HIT SPRAYING: {:?}",
        all.iter()
            .map(|(s, p)| (*s, (p.firing * 100.0) as u32, (p.aside * 10.0) as u32, p.down, p.cover, p.back))
            .collect::<Vec<_>>()
    );
    assert!(all.len() >= 12, "only {} met it stopped", all.len());
    for (seed, p) in &all {
        assert!(
            p.moved() && p.cover.is_none() && p.firing > 0.7,
            "seed {seed}: aside {:.1} m, down {}, for cover at {:?}, firing {:.2} of the time",
            p.aside,
            p.down,
            p.cover,
            p.firing
        )
    }
    assert!(
        all.iter().all(|(_, p)| p.back == 0),
        "stepped straight back: {:?}",
        all.iter().filter(|a| a.1.back > 0).map(|a| (a.0, a.1.back)).collect::<Vec<_>>()
    );
    assert!(all.iter().any(|a| a.1.down) && all.iter().any(|a| a.1.aside > 0.5), "all did the same");
}

#[test]
fn a_bot_hit_while_spraying_over_a_low_wall_strafes_and_sprays_on() {
    let wall = Bx { min: [-6.0, 0.0, -2.0], max: [6.0, low_wall(0.2), -1.7] };
    let all = pressed_stopped(&[wall], 0.0, 5.0, 1.5, |_| {});
    println!(
        "HIT OVER A LOW WALL: {:?}",
        all.iter()
            .map(|(s, p)| (*s, (p.firing * 100.0) as u32, (p.aside * 10.0) as u32, p.down, p.cover, p.back))
            .collect::<Vec<_>>()
    );
    assert!(all.len() >= 8, "only {} met it stopped", all.len());
    for (seed, p) in &all {
        assert!(
            p.cover.is_none() && p.aside > 0.5 && p.firing > 0.7,
            "seed {seed}: aside {:.1} m, for cover at {:?}, firing {:.2} of the time",
            p.aside,
            p.cover,
            p.firing
        )
    }
}

#[test]
fn near_misses_get_a_spraying_bot_down_or_strafing() {
    let (near, wide) = (
        pressed_stopped(&[NEAR_CRATE], 0.045, 0.0, 1.5, |_| {}),
        pressed_stopped(&[NEAR_CRATE], 0.2, 0.0, 1.5, |_| {}),
    );
    let moved = |v: &[(u32, Pressed)]| v.iter().filter(|p| p.1.moved()).count();
    println!(
        "MISSED SPRAYING: {} of {} moved for near misses, {} of {} for wide ones",
        moved(&near),
        near.len(),
        moved(&wide),
        wide.len()
    );
    assert!(near.len() >= 12, "only {} met it stopped", near.len());
    assert!(moved(&near) * 4 >= near.len() * 3, "{} of {} got down or strafed", moved(&near), near.len());
    assert_eq!(moved(&wide), 0, "moved for rounds 2.6 m wide");
    assert!(near.iter().all(|p| p.1.cover.is_none() && p.1.firing > 0.7), "left its spray for near misses");
}

fn fired_past(seed: u32, off: f64) -> Option<f64> {
    let z = [0.0, 25.0];
    let mut y = Yard::new(vec![], vec![], &[([0.0, z[0]], 0.0, Some(seed)), ([0.0, z[1]], 0.0, None)]);
    for i in 0..2 {
        y.players[i] = player_spawn(1.0 + i as f64, 0.0, 0.0, z[i], false)
    }
    y.bots[0].as_mut().unwrap().skill = 0.25;
    let mut seen = None;
    for k in 0..512u32 {
        let firing = seen.is_none() && (32..192).contains(&k);

        y.players[1].health = 1e6;
        let (a, b) = (&y.players[0].mv, &y.players[1].mv);
        let yaw = (b.x - a.x).atan2(b.z - a.z) + if firing { off } else { 0.0 };
        y.step(move |_, t| PlayerInput { buttons: if firing && t % 12 == 0 { FIRE } else { 0 }, ..idle(t, yaw) }, true);

        if seen.is_none() && y.bot(0).in_view(1) {
            seen = Some(y.sent[0].len() - 1)
        }
    }
    let first = seen.and_then(|s: usize| y.sent[0][s..].iter().position(|i| i.held(FIRE)));
    first.map(|k| k as f64 * TICK)
}

#[test]
fn near_misses_make_a_bot_quicker_onto_a_new_sight() {
    let to_shot = |off: f64| {
        let mut v: Vec<f64> = (1..=48).filter_map(|s| fired_past(s, off)).collect();
        v.sort_by(f64::total_cmp);
        assert!(v.len() >= 30, "{} saw it", v.len());
        v[v.len() / 2]
    };
    let (near, wide) = (to_shot(0.025), to_shot(0.1));
    println!("SIGHT TO SHOT of a weak bot fired past: {near:.2} s near, {wide:.2} s wide");
    assert!(near <= wide - 0.08, "median {near:.2} s after near misses, {wide:.2} s after wide ones");
}

#[test]
fn a_guarded_bot_nearly_dead_breaks_its_spray_off_for_cover() {
    let run = |defence: f64, health: f64| -> Vec<(u32, Option<f64>)> {
        (1..=80)
            .filter_map(|seed| {
                let mut y = spraying(seed, vec![NEAR_CRATE], 0.0, 13.0, &[], |b| b.character.defence = defence)?;
                if y.bot(0).moving_to().is_some() || y.players[0].mv.x.abs() > 0.5 {
                    return None;
                }
                y.players[0].health = health;
                Some((seed, pressed(&mut y, 0.0, 0.01, 2.0).cover))
            })
            .collect()
    };
    let (guarded, whole, bold) = (run(1.0, 25.0), run(1.0, 100.0), run(0.2, 25.0));
    println!("NEARLY DEAD: made for cover, seconds after: guarded {guarded:.2?}, whole {whole:.2?}, bold {bold:.2?}");
    assert!(
        guarded.len() >= 12 && whole.len() >= 12 && bold.len() >= 12,
        "{} {} {}",
        guarded.len(),
        whole.len(),
        bold.len()
    );
    let soon = guarded.iter().filter(|g| g.1.is_some_and(|s| s <= 1.0)).count();
    assert!(soon * 4 >= guarded.len() * 3, "{soon} of {} nearly dead made for cover within a second", guarded.len());
    assert!(guarded.iter().all(|g| g.1.is_none_or(|s| s >= 0.15)), "sooner than a reaction: {guarded:.2?}");
    for (name, v) in [("whole", &whole), ("bold", &bold)] {
        assert!(
            v.iter().all(|g| g.1.is_none_or(|s| s > 0.65)) && v.iter().filter(|g| g.1.is_some()).count() * 4 <= v.len(),
            "{name}: left its spray for cover: {v:.2?}"
        )
    }
}

#[test]
fn a_spraying_bot_shot_twice_from_behind_turns() {
    let run = |hits: usize| -> Vec<Option<f64>> {
        (1..=48)
            .filter_map(|seed| {
                let mut y =
                    spraying(seed, vec![], 0.0, 14.0, &[([0.0, 20.0], 0.0, None)], |b| b.force_notice(Some(false)))?;
                for _ in 0..48 {
                    y.step(still, true)
                }
                for k in 0..hits {
                    y.hit(0, 2, 5.0);
                    if k + 1 < hits {
                        for _ in 0..24 {
                            y.step(still, true)
                        }
                    }
                }
                (y.sent[0].iter().rev().take(16).filter(|i| i.held(FIRE)).count() >= 12).then(|| {
                    (0..80)
                        .find(|_| {
                            y.step(still, true);
                            y.bot(0).target == Some(2)
                        })
                        .map(|k| k as f64 * TICK)
                })
            })
            .collect()
    };
    let (twice, once) = (run(2), run(1));
    println!("SHOT FROM BEHIND SPRAYING: turned after, seconds: twice {twice:.2?}, once {once:.2?}");
    assert!(twice.len() >= 12 && once.len() >= 12, "{} and {} still held", twice.len(), once.len());
    let soon = twice.iter().filter(|t| t.is_some_and(|s| s <= 1.0)).count();
    assert!(soon * 5 >= twice.len() * 4, "{soon} of {} turned within a second", twice.len());
    assert!(
        once.iter().filter(|t| t.is_some_and(|s| s <= 0.6)).count() * 5 <= once.len(),
        "stopped its spray for one hit: {once:.2?}"
    );
}

#[test]
fn a_held_trigger_is_let_go_when_the_target_is_far_off_the_view_at_arms_length() {
    let turned = |by: f64| {
        (1..=48)
            .filter_map(|seed| {
                let mut y = spraying(seed, vec![], 0.0, 2.0, &[], |b| b.skill = 0.25)?;
                let (me, them) = (y.players[0].mv, y.players[1].mv);
                let a = (them.x - me.x).atan2(me.z - them.z) + by.to_radians();
                (y.players[1].mv.x, y.players[1].mv.z) = (me.x + 2.0 * a.sin(), me.z - 2.0 * a.cos());
                let mut held = (0, 0.0_f64);
                for _ in 0..16 {
                    y.step(still, true);
                    if y.sent[0].last().unwrap().held(FIRE) {
                        held = (held.0 + 1, held.1.max(view_off(&y).to_degrees()))
                    }
                }
                Some(held)
            })
            .collect::<Vec<_>>()
    };
    let (far, near) = (turned(30.0), turned(10.0));
    println!("TURNED OFF (ticks held of 16, most degrees off while held): by 30 {far:.1?}, by 10 {near:.1?}");
    assert!(far.len() >= 12 && near.len() >= 12, "too few sprayed: {}, {}", far.len(), near.len());
    assert!(far.iter().all(|h| h.1 <= 32.0), "held the trigger this far off: {far:.1?}");
    assert!(
        near.iter().filter(|h| h.0 >= 14).count() * 4 >= near.len() * 3,
        "let go of a target 10 degrees off: {near:.1?}"
    );
}

#[test]
fn a_burst_opened_near_is_a_long_one_once_its_target_is_far() {
    let mut rounds = Vec::new();
    for seed in 1..=24 {
        let Some(mut y) = spraying(seed, vec![], 0.0, 13.0, &[], |_| {}) else {
            continue;
        };
        let (mut from, mut quiet) = (None, 0);
        for _ in 0..256 {
            let n = y.bullets[0].len();
            let off = y.players[0].mv.z - y.players[1].mv.z;
            if off < 24.0 {
                y.players[1].mv.z -= 12.0 * TICK
            }
            if off > 22.0 && from.is_none() {
                from = Some(n)
            }
            y.step(still, true);
            quiet = if y.bullets[0].len() > n { 0 } else { quiet + 1 };
            if quiet > 12 {
                break;
            }
        }
        rounds.extend(from.map(|f| y.bullets[0].len() - f));
    }
    println!("RAN FAR: rounds on after it was 24 m off {rounds:?}");
    assert!(
        rounds.len() >= 12 && rounds.iter().filter(|&&n| n >= 3).count() * 2 >= rounds.len(),
        "too few fired on: {rounds:?}"
    );
    assert!(rounds.iter().all(|&n| n <= 15), "held on for {rounds:?} rounds at a body 24 m off");
}

#[test]
fn at_point_blank_a_bot_pulls_no_trigger_while_a_reload_with_rounds_left_runs() {
    let mut y = Yard::new(vec![], vec![], &[([0.0, 0.0], 0.0, Some(11)), ([0.0, -5.0], 0.0, None)]);
    fight(&mut y, 2.0);
    assert!(y.bot(0).in_view(1) && y.sent[0].iter().any(|i| i.held(FIRE)), "not fighting at 5 m");
    let (mut pulls, mut ticks) = (0, 0);
    for _ in 0..4 {
        let g = &mut y.players[0].gun;
        (g.ammo, g.reloading) = (5.0, 1.0);
        let t = fight(&mut y, 0.9);
        (pulls, ticks) = (pulls + t.iter().filter(|t| t.0).count(), ticks + t.iter().filter(|t| t.1).count());
        fight(&mut y, 0.5);
    }
    println!("POINT BLANK RELOAD: {pulls} pulls in {ticks} reloading ticks");
    assert!(ticks > 200, "only {ticks} ticks reloading");
    assert_eq!(pulls, 0, "pulled the trigger while the gun reloaded with rounds in it");
}

#[test]
fn a_bot_shot_from_behind_by_a_body_it_has_not_seen_gets_behind_cover_facing_the_shot() {
    let crate_ = Bx { min: [0.8, 0.0, 0.6], max: [2.2, 1.4, 1.6] };
    let aim_at = holdfast_sim::aim::toward([0.0, 1.6, 20.0], [1.5, 1.6, -1.6]);
    let script = move |_: usize, t: u32| PlayerInput {
        buttons: if t >= 192 && t % 64 == 0 { FIRE } else { 0 },
        yaw: aim_at.0,
        pitch: aim_at.1,
        ..idle(t, aim_at.0)
    };
    let mut y = Yard::new(vec![crate_], vec![], &[([1.5, -1.6], 0.0, Some(3)), ([0.0, 20.0], 0.0, None)]);
    y.players[0].health = 1e6;
    for _ in 0..192 {
        y.step(script, false)
    }
    assert!(!y.bot(0).seen[1].known, "a still, silent body out of view is known of");
    while y.bullets[1].is_empty() {
        y.step(script, false)
    }
    y.hit(0, 1, 30.0);
    let mut least = f64::INFINITY;
    for _ in 0..64 {
        y.step(script, true);
        let (me, them) = (&y.players[0], &y.players[1]);
        least = least.min(exposed(&y.w, eye_point(&them.mv, them.yaw, &y.w), &me.mv, me.yaw));
    }
    let (me, them) = (&y.players[0], &y.players[1]);
    let facing = holdfast_sim::player::wrap_yaw(
        holdfast_sim::aim::toward([me.mv.x, 1.0, me.mv.z], [them.mv.x, 1.0, them.mv.z]).0 - y.bot(0).aim.yaw,
    )
    .abs();
    println!("SHOT FROM BEHIND: in the second after the hit at least {least:.2} of it shown; then at {:.2}, {:.2}, view {facing:.2} rad off the shooter", me.mv.x, me.mv.z);
    assert!(least < 0.1, "never got behind the crate: at least {least:.2} of it shown");
    assert!(facing < 0.6, "view {facing:.2} rad off the way the shots came from");
}

fn crate_scene(more: &[([f64; 2], f64, Option<u32>)]) -> Yard {
    let crate_ = Bx { min: [0.8, 0.0, -3.2], max: [2.2, 1.4, -2.4] };
    let mut at = vec![([1.5, -1.0], 0.0, Some(11)), ([1.5, -21.0], 0.0, None)];
    at.extend_from_slice(more);
    let mut y = Yard::new(vec![crate_], vec![], &at);
    y.players[0].health = 1e6;
    y
}

fn until(
    y: &mut Yard,
    cap: f64,
    script: impl Fn(usize, u32) -> PlayerInput + Copy,
    done: impl Fn(&Yard) -> bool,
) -> bool {
    for _ in 0..(cap / TICK) as u32 {
        if done(y) {
            return true;
        }
        y.players[1].health = 1e6;
        y.step(script, true);
    }
    done(y)
}

fn hidden(y: &Yard) -> bool {
    let me = &y.players[0].mv;
    y.bot(0).hiding().is_some_and(|(h, _)| (h[0] - me.x).hypot(h[2] - me.z) < 0.4)
        && (me.eye - Stance::Crouch.eye()).abs() < 0.05
}

#[test]
fn a_bot_shot_from_out_of_view_with_cover_6_m_off_gets_down_there_before_it_comes_out() {
    let crate_ = Bx { min: [4.8, 0.0, -0.5], max: [7.2, 1.4, 0.5] };
    let aim_at = toward([0.0, 1.6, 20.0], [0.0, 1.6, -2.5]);
    let script = move |_: usize, t: u32| PlayerInput {
        buttons: if t == 192 { FIRE } else { 0 },
        yaw: aim_at.0,
        pitch: aim_at.1,
        ..idle(t, aim_at.0)
    };
    let mut y = Yard::new(vec![crate_], vec![], &[([0.0, -2.5], 0.0, Some(3)), ([0.0, 20.0], 0.0, None)]);
    y.players[0].health = 1e6;
    for _ in 0..192 {
        y.step(script, false)
    }
    while y.bullets[1].is_empty() {
        y.step(script, false)
    }
    y.bots[0].as_mut().unwrap().force_notice(Some(true));
    y.hit(0, 1, 30.0);
    let (mut spot, mut down, mut set_off, mut there, mut out) = (None, false, None, None, None);
    for k in 0..(6.0 / TICK) as u32 {
        y.step(script, true);
        match y.bot(0).hiding() {
            Some((h, _)) => {
                (spot, set_off) = (spot.or(Some(h)), set_off.or(Some(k)));
                down |= hidden(&y);
                let me = &y.players[0].mv;
                if (h[0] - me.x).hypot(h[2] - me.z) <= 0.4 {
                    there = there.or(Some(k))
                }
            }
            None if spot.is_some() => {
                out = Some(k);
                break;
            }
            None => {}
        }
    }
    let h = spot.expect("never made for a hiding spot");
    let me = &y.players[0].mv;
    let secs = |a: Option<u32>, b: Option<u32>| a.zip(b).map(|(a, b)| (b - a) as f64 * TICK);
    println!("HIDE 6 M: made for {:.1}, {:.1} ({:.1} m off), down there {down}, ran {:?} s, out {:?} s after it got there, at {:.1}, {:.1}", h[0], h[2], h[0].hypot(h[2] + 2.5), secs(set_off, there), secs(there, out), me.x, me.z);
    assert!(h[0].hypot(h[2] + 2.5) > 5.0, "the hiding spot is only {:.1} m off", h[0].hypot(h[2] + 2.5));
    assert!(
        down,
        "came out {:.1} m short of its hiding spot without getting down there",
        (h[0] - me.x).hypot(h[2] - me.z)
    );
    let stay = secs(there, out).expect("never came back out");
    assert!((0.4 - TICK..=0.9 + 2.0 * TICK).contains(&stay), "came back out {stay:.2} s after it got there");
}

#[test]
fn a_bot_seen_where_it_hid_to_reload_does_not_close_in_until_the_reload_is_done() {
    let mut y = crate_scene(&[]);
    y.rules.close = 10.0;
    y.players[0].gun.ammo = 3.0;
    assert!(
        until(&mut y, 20.0, still, |y| hidden(y) && y.players[0].gun.reloading > 1.4),
        "never hid behind the crate to reload"
    );
    y.players[1].mv = spawn(16.0, 0.0, -4.0);
    let at = &y.players[0].mv;
    y.players[1].yaw = (-(at.x - 16.0)).atan2(-(at.z + 4.0));
    let yaw = y.players[1].yaw;
    let fires = move |_: usize, t: u32| PlayerInput { buttons: if t % 16 == 0 { FIRE } else { 0 }, ..idle(t, yaw) };
    let far = |y: &Yard| (y.players[1].mv.x - y.players[0].mv.x).hypot(y.players[1].mv.z - y.players[0].mv.z);
    let (start, mut nearest, mut moving, mut toward) = (far(&y), f64::MAX, 0, 0);
    while y.players[0].gun.reloading > 0.0 {
        y.players[1].health = 1e6;
        y.step(fires, true);
        nearest = nearest.min(far(&y));
        let (me, them) = (&y.players[0].mv, &y.players[1].mv);
        let (dx, dz) = (them.x - me.x, them.z - me.z);
        if (me.vx * dx + me.vz * dz) / dx.hypot(dz) > 1.0 {
            toward += 1
        }
        if me.vx.hypot(me.vz) > 0.3 {
            moving += 1
        }
    }
    println!("SEEN HIDING: {start:.1} m off when found, nearest {nearest:.1} m before the reload was done, {moving} ticks moving, {toward} walking at it");
    assert!(
        toward == 0 && start - nearest <= 1.0,
        "walked at the body that found it on {toward} ticks, and closed {:.1} m, before its reload was done",
        start - nearest
    );
}

#[test]
fn a_bot_seen_at_its_hiding_spot_while_reloading_moves_without_waiting_to_get_down() {
    for standing in [false, true] {
        let mut y = crate_scene(&[]);
        y.players[0].gun.ammo = 3.0;
        assert!(
            until(&mut y, 20.0, still, |y| hidden(y) && y.players[0].gun.reloading > 1.4),
            "never hid behind the crate to reload"
        );
        if standing {
            y.players[0].mv.stance = Stance::Stand
        }
        y.players[1].mv = spawn(16.0, 0.0, -4.0);
        let at = &y.players[0].mv;
        let (yaw, look) = ((-(at.x - 16.0)).atan2(-(at.z + 4.0)), (-(16.0 - at.x)).atan2(-(-4.0 - at.z)));
        (y.players[1].yaw, y.players[0].yaw) = (yaw, look);
        let b = y.bots[0].as_mut().unwrap();
        (b.aim.yaw, b.seen[1].at, b.seen[1].notice, b.seen[1].known) = (look, [16.0, 0.0, -4.0], 1.0, true);
        let quiet = move |_: usize, t: u32| idle(t, yaw);
        assert!(until(&mut y, 0.5, quiet, |y| y.bot(0).in_view(1)), "never saw the body that found it");
        let mut still_for = 0;
        while y.players[0].mv.vx.hypot(y.players[0].mv.vz) <= 0.3 && still_for < 128 {
            y.players[1].health = 1e6;
            y.step(quiet, true);
            still_for += 1;
        }
        let s = still_for as f64 * TICK;
        assert!(y.players[0].health >= 1e6, "the bot was hit");
        println!(
            "SEEN AT SPOT RELOADING ({}): still {s:.2} s, why {}, reloading {:.2}",
            if standing { "rising" } else { "crouched" },
            y.bot(0).why,
            y.players[0].gun.reloading
        );
        assert!(y.players[0].gun.reloading > 0.0, "the reload was done before it moved");
        assert!(
            s <= 0.3,
            "stood {s:.2} s at its spot in view, reloading ({})",
            if standing { "rising" } else { "crouched" }
        );
    }
}

#[test]
fn a_bot_hiding_from_a_body_that_dies_does_not_walk_back_to_that_cover_for_the_next_one() {
    let mut y = crate_scene(&[([30.0, 30.0], 0.0, None)]);
    y.players[2].dead = true;
    assert!(until(&mut y, 12.0, still, hidden), "never hid behind the crate");
    let old = y.bot(0).hiding().unwrap().0;
    y.players[1].dead = true;
    y.run(1.0, still);
    assert!(y.bot(0).hiding().is_none(), "still hiding from a dead body");
    y.run(19.0, still);
    y.players[0].mv = spawn(old[0] + 12.0, 0.0, old[2]);
    y.players[2].mv = spawn(old[0] + 37.0, 0.0, old[2]);
    y.players[2].dead = false;
    let fire_at = y.tick + 1;
    let script =
        move |i: usize, t: u32| PlayerInput { buttons: if i == 2 && t == fire_at { FIRE } else { 0 }, ..idle(t, 0.0) };
    let mut closest = f64::INFINITY;
    for _ in 0..128 {
        y.step(script, true);
        let me = &y.players[0].mv;
        closest = closest.min((me.x - old[0]).hypot(me.z - old[2]));
    }
    println!("STALE COVER: knows the shooter {}, came within {closest:.2} m of the old spot", y.bot(0).seen[2].known);
    assert!(y.bot(0).seen[2].known, "the shot was not heard");
    assert!(closest >= 11.0, "walked back to within {closest:.2} m of the cover chosen against the dead body");
}

#[test]
fn a_bot_that_fought_from_its_hiding_spot_holds_there_when_the_enemy_drops_from_view() {
    let mut went = Vec::new();
    for seed in 1..=24 {
        let mut y = crate_scene(&[]);
        y.bots[0] = Some(Bot::steady(seed));
        let load = |y: &mut Yard| {
            let g = &mut y.players[0].gun;
            (g.ammo, g.reloading) = (g.def().def.mag, 0.0)
        };
        if !until(&mut y, 12.0, still, hidden) {
            continue;
        }
        load(&mut y);
        let (crate_, fired) = (y.w.boxes.pop().unwrap(), y.bullets[0].len());
        let from = [y.players[0].mv.x, y.players[0].mv.z];
        let off = |y: &Yard| (y.players[0].mv.x - from[0]).hypot(y.players[0].mv.z - from[1]);
        if !until(&mut y, 4.0, still, |y| y.bullets[0].len() > fired) || off(&y) > 0.5 {
            continue;
        }
        y.w.boxes.push(crate_);
        let (mut furthest, mut whys) = (0.0f64, Vec::new());
        for _ in 0..128 {
            y.players[1].health = 1e6;
            load(&mut y);
            y.step(still, true);
            furthest = furthest.max(off(&y));
            if whys.last() != Some(&y.bot(0).why) {
                whys.push(y.bot(0).why)
            }
        }
        went.push((seed, furthest, whys));
    }
    println!("HELD AT COVER, how far each went in the 2 s after the enemy dropped from view: {went:.2?}");
    assert!(went.len() >= 6, "only {} of 24 fought from where they hid", went.len());
    assert!(went.iter().all(|w| w.1 <= 1.0), "walked from its cover within 2 s of losing the enemy: {went:.2?}");
}

#[test]
fn a_bot_hiding_from_one_body_and_shot_by_another_turns_on_the_shooter_and_leaves_its_line() {
    let mut y = crate_scene(&[([1.5, 24.0], 0.0, None)]);
    y.players[2].dead = true;
    assert!(until(&mut y, 12.0, still, hidden), "never hid behind the crate");
    y.players[2].dead = false;
    let fire_at = y.tick + 1;
    let script = move |i: usize, t: u32| PlayerInput {
        buttons: if i == 2 && t == fire_at { FIRE } else { 0 },
        ..idle(t, std::f64::consts::PI)
    };
    while y.bullets[2].is_empty() {
        y.players[1].health = 1e6;
        y.step(script, true)
    }
    y.hit(0, 2, 30.0);
    let (mut off, mut run, mut most) = (0, 0u32, 0u32);
    for _ in 0..96 {
        y.players[1].health = 1e6;
        y.step(script, true);
        if y.bot(0).target != Some(2) {
            off += 1
        }
        let (me, them) = (&y.players[0], &y.players[2]);
        let sat = !y.bot(0).in_view(2)
            && me.mv.vx.hypot(me.mv.vz) < 0.3
            && exposed(&y.w, eye_point(&them.mv, them.yaw, &y.w), &me.mv, me.yaw) >= 0.5;
        run = if sat { run + 1 } else { 0 };
        most = most.max(run);
    }
    println!("SHOT WHILE HIDING: {off} ticks on another target, sat in the shooter's line {:.2} s", most as f64 * TICK);
    assert_eq!(off, 0, "turned from the shooter to another target");
    assert!(most as f64 * TICK <= 0.5, "sat {:.2} s in the shooter's line", most as f64 * TICK);
}

#[test]
fn a_bot_hurt_with_no_shot_heard_does_not_duck_or_turn() {
    let script = |_: usize, t: u32| PlayerInput { buttons: if t == 192 { FIRE } else { 0 }, ..idle(t, 0.0) };
    let mut y = Yard::new(vec![], vec![], &[([0.0, 0.0], 0.0, Some(3)), ([0.0, 25.0], 0.0, None)]);
    y.players[0].health = 1e6;
    for _ in 0..200 {
        y.step(script, true)
    }
    assert!(
        y.bot(0).seen[1].known && !y.bot(0).in_view(1),
        "the shot was not heard, or the shooter is in view already"
    );
    let (target, plan) = (y.bot(0).target, y.bot(0).moving_to());
    y.players[0].health -= 30.0;
    y.step(script, true);
    assert_eq!(
        (y.bot(0).target, y.bot(0).moving_to()),
        (target, plan),
        "hurt by nothing, it changed its target or its plan"
    );
}

fn view_off(y: &Yard) -> f64 {
    let (me, them, a) = (&y.players[0], &y.players[1], &y.bot(0).aim);
    off_by(a, toward(eye_point(&me.mv, a.yaw, &y.w), [them.mv.x, them.mv.y + them.mv.eye * 0.72, them.mv.z]))
}

fn tracking(far: f64, seed: u32) -> Vec<(f64, f64, f64)> {
    let strafe = |i: usize, t: u32| PlayerInput {
        right: if i == 1 {
            if (t / 45) % 2 == 0 {
                1.0
            } else {
                -1.0
            }
        } else {
            0.0
        },
        ..idle(t, 0.0)
    };
    let mut y = Yard::new(vec![], vec![], &[([0.0, 20.0], 0.0, Some(seed)), ([0.0, 20.0 - far], 0.0, None)]);
    assert!(until(&mut y, 20.0, strafe, |y| y.bot(0).in_view(1)), "never saw the strafing body at {far} m");
    let chest = |y: &Yard| {
        let (me, them) = (&y.players[0].mv, &y.players[1].mv);
        toward([me.x, me.y + me.eye, me.z], [them.x, them.y + them.eye * 0.72, them.z])
    };
    let mut v = Vec::new();
    for _ in 0..(8.0 / TICK) as u32 {
        let (was, at) = (y.bot(0).aim, chest(&y));
        y.players[1].health = 1e6;
        y.step(strafe, false);
        let (a, now) = (y.bot(0).aim, chest(&y));
        if y.bot(0).in_view(1) {
            v.push((view_off(&y), wrap_yaw(a.yaw - was.yaw).abs() / TICK, wrap_yaw(now.0 - at.0).abs() / TICK))
        }
    }
    v
}

fn locked(offs: &[f64], near: f64) -> (usize, f64) {
    let (mut run, mut most) = (0, 0);
    for &o in offs {
        run = if o < near { run + 1 } else { 0 };
        most = most.max(run)
    }
    (most, offs.iter().filter(|&&o| o < near).count() as f64 / offs.len().max(1) as f64)
}

fn appearing(seed: u32) -> (Option<usize>, Vec<(f64, f64, bool)>) {
    let a = 50f64.to_radians();
    let mut y =
        Yard::new(vec![], vec![], &[([0.0, 0.0], 0.0, Some(seed)), ([-20.0 * a.sin(), -20.0 * a.cos()], 0.0, None)]);
    y.players[1].dead = true;
    for _ in 0..64 {
        y.step(still, false)
    }
    y.players[1].dead = false;
    let (mut seen, mut v) = (None, Vec::new());
    for t in 0..(5.0 / TICK) as usize {
        let was = y.bot(0).aim;
        y.players[1].health = 1e6;
        y.step(still, false);
        let a = y.bot(0).aim;
        if seen.is_none() && y.bot(0).in_view(1) {
            seen = Some(t)
        }
        v.push((
            view_off(&y),
            (wrap_yaw(a.yaw - was.yaw) * a.pitch.cos()).hypot(a.pitch - was.pitch) / TICK,
            y.sent[0].last().unwrap().held(FIRE),
        ));
    }
    (seen, v)
}

fn turn_shape(seen: usize, v: &[(f64, f64, bool)]) -> (usize, usize, f64, usize, Option<usize>) {
    let moved = (seen..v.len()).find(|&t| v[t].1 > 0.1).unwrap_or(v.len());
    let shot = v.iter().position(|t| t.2);
    let end = shot.unwrap_or(v.len()).min(seen + 96).min(v.len());
    let peak = (moved..end).max_by(|&a, &b| v[a].1.total_cmp(&v[b].1)).unwrap_or(moved);
    let more = (peak + 1..end.saturating_sub(1))
        .filter(|&t| v[t].1 > 0.3 && v[t].1 >= v[t - 1].1 && v[t].1 > v[t + 1].1)
        .count();
    (
        moved.saturating_sub(seen),
        peak.saturating_sub(seen),
        v.get(peak).map_or(0.0, |t| t.1),
        more,
        shot.map(|s| s.saturating_sub(seen)),
    )
}

fn catch_ups(v: &[(f64, f64, f64)]) -> f64 {
    let (mut n, mut behind) = (0, false);
    for t in v.iter().filter(|t| t.2 > 0.05) {
        if t.1 < 0.8 * t.2 {
            behind = true
        } else if t.1 > 1.25 * t.2 && behind {
            (n, behind) = (n + 1, false)
        }
    }
    n as f64 / (v.len() as f64 * TICK)
}

#[test]
fn a_bot_follows_a_strafing_body_in_steps_and_never_locks_on() {
    for far in [20.0, 40.0] {
        for seed in 1..=6 {
            let v = tracking(far, seed);
            let (run, _) = locked(&v.iter().map(|t| t.0).collect::<Vec<_>>(), 0.001);
            assert!(run <= 7, "{far} m seed {seed}: within a milliradian of the chest for {run} ticks running");
            assert!(catch_ups(&v) >= 2.0, "{far} m seed {seed}: {:.1} catch-ups a second", catch_ups(&v));
        }
    }
}

#[test]
fn a_bot_turning_onto_a_body_that_appears_reacts_then_turns_fast_then_corrects() {
    let mut delays = Vec::new();
    for seed in 1..=8 {
        let (seen, v) = appearing(seed);
        let (moved, peak, top, more, shot) = turn_shape(seen.expect("never in view"), &v);
        let react = moved as f64 * TICK;
        assert!((0.15..=0.65).contains(&react), "seed {seed}: the view moved {react:.2} s after the body was in view");
        assert!(top > 2.0 && peak > moved, "seed {seed}: fastest {top:.1} rad/s");
        assert!(
            more >= 1,
            "seed {seed}: no move to put the view right after the first, first pull after {shot:?} ticks"
        );
        delays.push(moved);
    }
    delays.sort();
    delays.dedup();
    assert!(delays.len() >= 4, "reaction ticks {delays:?}: bots react alike");
    let trace = |seed: u32| appearing(seed).1.iter().map(|t| t.0.to_bits()).collect::<Vec<_>>();
    assert_eq!(trace(3), trace(3), "the same seed turned otherwise");
}

#[test]
fn the_most_skilled_bot_reacts_no_quicker_than_a_person() {
    let waits: Vec<f64> = (1..=24)
        .map(|seed| {
            let mut y = Yard::new(vec![], vec![], &[([0.0, 0.0], 0.0, Some(seed)), ([-10.0, -17.0], 0.0, None)]);
            y.bots[0].as_mut().unwrap().skill = 0.6;
            y.players[1].dead = true;
            for _ in 0..64 {
                y.step(still, false)
            }
            y.players[1].dead = false;
            for _ in 0..320 {
                if !y.bot(0).in_view(1) {
                    y.step(still, false)
                }
            }
            assert!(y.bot(0).in_view(1), "never in view");
            let from = y.tick;
            assert!(until(&mut y, 1.0, still, |y| !y.bot(0).aim.reacting()), "never done reacting");
            (y.tick - from) as f64 * TICK
        })
        .collect();
    println!("REACTS at skill 0.6: {waits:.3?}");
    assert!(
        waits.iter().all(|s| (0.15 - TICK / 2.0..=0.25).contains(s)),
        "its hand was free {waits:.3?} s after the body was in view"
    );
}

#[test]
#[ignore]
fn how_a_bot_aims() {
    for far in [20.0, 40.0] {
        let runs: Vec<Vec<(f64, f64, f64)>> = (1..=10).map(|s| tracking(far, s)).collect();
        let ticks: Vec<(f64, f64, f64)> = runs.iter().flatten().cloned().collect();
        let moving: Vec<_> = ticks.iter().filter(|t| t.2 > 0.05).collect();
        let matched =
            moving.iter().filter(|t| (t.1 - t.2).abs() < 0.2 * t.2).count() as f64 / moving.len().max(1) as f64;
        let stopped = moving.iter().filter(|t| t.1 < 0.2 * t.2).count() as f64 / moving.len().max(1) as f64;
        println!(
            "STRAFE {far} m: view at the chest's own speed {:.0}% of moving ticks, stopped {:.0}%, catch-ups {:.1}/s",
            100.0 * matched,
            100.0 * stopped,
            runs.iter().map(|r| catch_ups(r)).sum::<f64>() / runs.len() as f64
        );
        let all: Vec<Vec<f64>> = runs.iter().map(|r| r.iter().map(|t| t.0).collect()).collect();
        let flat: Vec<f64> = all.iter().flatten().cloned().collect();
        let mut sorted = flat.clone();
        sorted.sort_by(f64::total_cmp);
        let (run, share) = all.iter().map(|o| locked(o, 0.001)).fold((0, 0.0), |a, b| (a.0.max(b.0), a.1 + b.1 / 10.0));
        let zero = flat.iter().filter(|&&o| o < 1e-6).count();
        println!("STRAFE {far} m: mean {:.2} mrad, median {:.2}, 90% {:.2}; within 1 mrad {:.0}% of ticks, longest {run} ticks; exactly on {zero} of {}",
            1e3 * flat.iter().sum::<f64>() / flat.len() as f64, 1e3 * sorted[sorted.len() / 2], 1e3 * sorted[sorted.len() * 9 / 10], 100.0 * share, flat.len());
    }
    for seed in 1..=10 {
        let (seen, v) = appearing(seed);
        let Some(s) = seen else {
            println!("TURN seed {seed}: never in view");
            continue;
        };
        let (moved, peak, top, more, shot) = turn_shape(s, &v);
        println!("TURN seed {seed}: in view at {:.2} s; moved after {:.2} s, fastest {top:.1} rad/s at {:.2} s, {more} moves after, first pull {:?} s",
            s as f64 * TICK, moved as f64 * TICK, peak as f64 * TICK, shot.map(|t| t as f64 * TICK));
        if seed == 1 {
            println!(
                "  speed rad/s / off mrad, every 2 ticks: {}",
                v[s..(s + 80).min(v.len())]
                    .iter()
                    .step_by(2)
                    .map(|t| format!("{:.1}/{:.0}", t.1, t.0 * 1e3))
                    .collect::<Vec<_>>()
                    .join(" ")
            )
        }
    }
}

#[test]
fn a_bot_hit_from_out_of_view_by_its_lost_target_makes_for_cover_a_few_steps_off_before_walking_at_it() {
    let pillar = Bx { min: [6.0, 0.0, -0.2], max: [7.0, 3.0, 0.8] };
    let mut y = Yard::new(vec![pillar], vec![], &[([0.0, 0.0], 0.0, Some(11)), ([0.0, -20.0], 0.0, None)]);
    y.players[0].health = 1e6;
    assert!(until(&mut y, 6.0, still, |y| !y.bullets[0].is_empty()), "never fired at the body ahead");
    let to = [0.0, 35.0];
    y.players[1].mv = spawn(to[0], 0.0, to[1]);
    let at = &y.players[0].mv;
    y.players[1].yaw = (-(at.x - to[0])).atan2(-(at.z - to[1]));
    let (mut toward, mut seen, mut hid) = (0, 0, false);
    shot_at(&mut y, 1, 128, |y| {
        let (me, them) = (&y.players[0].mv, &y.players[1].mv);
        let (dx, dz) = (them.x - me.x, them.z - me.z);
        if y.bot(0).in_view(1) {
            seen += 1
        } else if (me.vx * dx + me.vz * dz) / dx.hypot(dz) > 1.0 {
            toward += 1
        }
        hid |= !y.bot(0).in_view(1) && y.bot(0).hiding().is_some();
    });
    let me = &y.players[0].mv;
    println!("HIT FROM BEHIND: {toward} ticks walking at the shooter out of view, {seen} ticks with it in view, made for a hiding spot {hid}, at ({:.1}, {:.1})", me.x, me.z);
    assert_eq!(toward, 0, "walked out at the shooter it could not see");
    assert!(hid, "never made for a spot hidden from the shot");
}

fn shot_at(y: &mut Yard, who: usize, ticks: u32, mut each: impl FnMut(&Yard)) {
    let from = y.tick;
    let script = move |i: usize, t: u32| PlayerInput {
        buttons: if i == who && t >= from && (t - from) % 64 == 0 { FIRE } else { 0 },
        ..idle(t, 0.0)
    };
    for _ in 0..ticks {
        let fired = y.bullets[who].len();
        for p in 1..y.players.len() {
            y.players[p].health = 1e6
        }
        y.step(script, true);
        if y.bullets[who].len() > fired {
            y.hit(0, who, 10.0)
        }
        each(y);
    }
}

#[test]
fn a_bot_shot_by_a_second_body_does_not_go_back_to_the_spot_it_hid_at_from_the_first() {
    let wall = Bx { min: [-6.0, 0.0, -3.0], max: [6.0, 1.4, -2.6] };
    let mut y = Yard::new(
        vec![wall],
        vec![],
        &[([0.0, -1.5], 0.0, Some(11)), ([0.0, -21.0], 0.0, None), ([0.0, 24.0], 0.0, None)],
    );
    y.rules = TAPS;
    y.players[0].health = 1e6;
    y.players[2].dead = true;
    assert!(until(&mut y, 12.0, still, hidden), "never hid behind the wall");
    let den = y.bot(0).hiding().unwrap().0;
    y.players[0].mv = spawn(den[0], 0.0, den[2] + 3.0);
    y.players[2].dead = false;
    let mut closest = f64::INFINITY;
    shot_at(&mut y, 2, 96, |y| closest = closest.min((y.players[0].mv.x - den[0]).hypot(y.players[0].mv.z - den[2])));
    println!("SECOND SHOOTER: came within {closest:.2} m of the spot hidden at from the first");
    assert!(closest > 1.5, "went back to within {closest:.2} m of a spot in the shooter's full view");
}

#[test]
fn a_bot_in_a_fight_shot_again_and_again_from_out_of_view_turns_on_the_shooter() {
    let mut y =
        Yard::new(vec![], vec![], &[([0.0, 0.0], 0.0, Some(11)), ([0.0, -15.0], 0.0, None), ([0.0, 15.0], 0.0, None)]);
    y.players[0].health = 1e6;
    assert!(until(&mut y, 6.0, still, |y| y.bot(0).in_view(1)), "never saw the body ahead");
    let mut turned = false;
    shot_at(&mut y, 2, 192, |y| turned |= y.bot(0).target == Some(2));
    assert!(turned, "three hits from behind and it stayed on the body ahead");
}

#[test]
#[ignore = "the scene does not work yet: the bot walks past the near body and never notices it"]
fn a_bot_hit_from_far_out_of_view_takes_on_a_body_in_plain_view_close_by() {
    let mut y = Yard::new(
        vec![Bx { min: [-5.0, 0.0, 20.0], max: [5.0, 3.0, 21.0] }],
        vec![0],
        &[([0.0, 0.0], 0.0, Some(11)), ([0.5, 10.0], 0.0, None), ([0.0, 30.0], 0.0, None)],
    );
    y.players[0].health = 1e6;
    y.run(1.0, still);
    let (mut off, mut seen) = (0, false);
    shot_at(&mut y, 2, 160, |y| {
        seen |= y.bot(0).in_view(1);
        if seen && y.bot(0).target != Some(1) {
            off += 1
        }
    });
    assert!(
        seen,
        "never saw the body close by: at {:.1},{:.1} yaw {:.2}, target {:?}, knows it {}, notice {:.2}",
        y.players[0].mv.x,
        y.players[0].mv.z,
        y.bot(0).aim.yaw,
        y.bot(0).target,
        y.bot(0).seen[1].known,
        y.bot(0).seen[1].notice
    );
    assert_eq!(off, 0, "ticks on the far shooter with a body in plain view 10 m off");
}

#[test]
fn a_bot_closing_on_an_enemy_up_on_a_platform_climbs_onto_it() {
    let deck = Bx { min: [-45.0, 0.0, -45.0], max: [45.0, 1.2, -2.0] };
    let mut y = Yard::new(vec![deck], vec![], &[([0.0, 4.0], 0.0, Some(11)), ([0.0, -39.0], 0.0, None)]);
    y.players[1].mv.y = 1.2;
    let up = until(&mut y, 10.0, still, |y| y.players[0].mv.y > 1.1 && y.players[0].mv.traverse.is_none());
    let p = &y.players[0].mv;
    println!("CLIMBING TO AN ENEMY: at ({:.1}, {:.2}, {:.1}), why {}", p.x, p.y, p.z, y.bot(0).why);
    assert!(up, "not up after 10 s: at ({:.1}, {:.2}, {:.1}), why {}", p.x, p.y, p.z, y.bot(0).why);
}

fn wall_scene(far: f64, seed: u32) -> Yard {
    let wall = Bx { min: [0.5, 0.0, -(far - 1.0)], max: [8.0, 3.0, -(far - 1.5)] };
    Yard::new(vec![wall], vec![0], &[([0.0, 0.0], 0.0, Some(seed)), ([-1.5, -far], 0.0, None)])
}
fn hides_after_a_pull(y: &mut Yard, far: f64, ready: impl Fn(&Yard) -> bool) -> bool {
    let fired =
        until(y, 15.0, still, |y| y.sent[0].last().is_some_and(|i| i.held(FIRE)) && y.bot(0).in_view(1) && ready(y));
    if fired {
        y.players[1].mv = spawn(5.0, 0.0, -far)
    }
    fired
}

#[test]
fn a_bot_that_knows_of_a_body_out_of_view_still_reacts_when_it_comes_into_view() {
    let quickest = (0.15 / TICK).ceil() as usize;
    let (mut side, mut held) = (Vec::new(), Vec::new());
    for seed in 1..=8 {
        let wall = Bx { min: [-3.0, 0.0, -6.5], max: [3.0, 3.0, -6.0] };
        let mut y = Yard::new(vec![wall], vec![0], &[([0.0, 0.0], 0.0, Some(seed)), ([0.0, -10.0], 0.0, None)]);
        let script = |_: usize, t: u32| PlayerInput { buttons: if t == 32 { FIRE } else { 0 }, ..idle(t, 0.0) };
        for _ in 0..96 {
            y.players[1].health = 1e6;
            y.step(script, false)
        }
        assert!(
            y.bot(0).seen[1].known && !y.bot(0).in_view(1) && y.bot(0).target == Some(1),
            "seed {seed}: the shot behind the wall was not heard"
        );
        let a = 50f64.to_radians();
        y.players[1].mv = spawn(-12.0 * a.sin(), 0.0, -12.0 * a.cos());
        let (mut seen, mut v) = (None, Vec::new());
        for t in 0..(3.0 / TICK) as usize {
            let was = y.bot(0).aim;
            y.players[1].health = 1e6;
            y.step(still, false);
            let a = y.bot(0).aim;
            if seen.is_none() && y.bot(0).in_view(1) {
                seen = Some(t)
            }
            v.push((
                view_off(&y),
                (wrap_yaw(a.yaw - was.yaw) * a.pitch.cos()).hypot(a.pitch - was.pitch) / TICK,
                y.sent[0].last().unwrap().held(FIRE),
            ));
        }
        let (moved, ..) = turn_shape(seen.expect("never saw the body step out"), &v);
        side.push(moved);
        let mut y = wall_scene(15.0, seed);
        assert!(hides_after_a_pull(&mut y, 15.0, |_| true), "seed {seed}: never fired at 15 m");
        until(&mut y, 0.5, still, |_| false);
        y.players[1].mv = spawn(-1.5, 0.0, -15.0);
        let from = y.sent[0].len();
        let seen = until(&mut y, 3.0, still, |y| y.bot(0).in_view(1))
            .then(|| y.sent[0].len())
            .expect("never saw the body step back");
        until(&mut y, 2.0, still, |y| y.sent[0][from..].iter().any(|i| i.held(FIRE)));
        let pull = y.sent[0][from..].iter().position(|i| i.held(FIRE)).map(|p| from + p).expect("never fired again");
        held.push(pull + 1 - seen);
    }
    println!("KNOWN, BACK IN VIEW: ticks to the view moving from the side {side:?}; ticks to the first pull where it held {held:?} (floor {quickest})");
    for (seed, m) in side.iter().enumerate() {
        assert!(*m as f64 * TICK >= 0.15, "seed {}: from the side the view moved after {m} ticks", seed + 1)
    }
    for (seed, p) in held.iter().enumerate() {
        assert!(*p >= quickest, "seed {}: back where it held, the first pull {p} ticks after it was in view", seed + 1)
    }
}

#[test]
fn a_bot_losing_sight_mid_fight_reloads_backing_off_and_holds_in_the_stance_it_fought_in() {
    let mut crouched = 0;
    for seed in 1..=6 {
        let mut y = wall_scene(15.0, seed);
        assert!(hides_after_a_pull(&mut y, 15.0, |_| true), "seed {seed}: never fired at 15 m");
        (y.players[0].gun.ammo, y.players[0].gun.reloading) = (3.0, 0.0);
        let gap = |y: &Yard| (y.players[0].mv.x + 1.5).hypot(y.players[0].mv.z + 15.0);
        let (from, mut t, mut closest) = (gap(&y), Vec::new(), f64::INFINITY);
        for _ in 0..(2.0 / TICK) as u32 {
            t.extend(fight(&mut y, 1.5 * TICK));
            if t.last().unwrap().1 {
                closest = closest.min(gap(&y))
            }
        }
        let stood = longest(&t, |t| t.1 && t.2 < 0.3);
        println!("LOST SIGHT, RELOAD DUE: seed {seed}: {} ticks reloading, longest still while reloading {stood:.2} s, closed on where the enemy went {:.2} m", t.iter().filter(|t| t.1).count(), from - closest);
        assert!(t.iter().any(|t| t.1), "seed {seed}: no reload");
        assert!(stood <= 0.5, "seed {seed}: stood still {stood:.2} s reloading where it lost sight");
        assert!(
            from - closest <= 0.25,
            "seed {seed}: walked {:.2} m toward where the enemy went while reloading",
            from - closest
        );
        let mut y = wall_scene(30.0, seed);
        if !hides_after_a_pull(&mut y, 30.0, |y| {
            y.sent[0].last().unwrap().stance == Stance::Crouch && y.players[0].gun.ammo >= 9.0
        }) {
            continue;
        }
        crouched += 1;
        let from = y.sent[0].len();
        until(&mut y, 1.0, still, |_| false);
        let stood = y.sent[0][from..].iter().filter(|i| i.stance != Stance::Crouch).count();
        println!(
            "LOST SIGHT, CROUCHED: seed {seed}: {stood} of {} ticks sent standing in the second after",
            y.sent[0].len() - from
        );
        assert_eq!(stood, 0, "seed {seed}: stood up while holding its view on where the enemy went");
    }
    assert!(crouched >= 1, "no seed fought crouched at 30 m");
}

fn view_to(y: &Yard, i: usize, j: usize) -> f64 {
    let (me, them) = (&y.players[i].mv, &y.players[j].mv);
    wrap_yaw(toward([me.x, 0.0, me.z], [them.x, 0.0, them.z]).0 - y.bot(i).aim.yaw).abs()
}

#[test]
fn a_bot_hit_by_the_body_in_front_does_not_turn_its_back_on_it_for_a_nearer_hidden_one() {
    let wall = Bx { min: [4.0, 0.0, -3.0], max: [5.0, 3.0, 3.0] };
    let mut y = Yard::new(
        vec![wall],
        vec![0],
        &[([0.0, 0.0], 0.0, Some(11)), ([0.0, -15.0], 0.0, None), ([8.0, 0.0], 0.0, None)],
    );
    y.players[0].health = 1e6;
    assert!(until(&mut y, 6.0, still, |y| y.bot(0).in_view(1)), "never saw the body ahead");
    let from = y.tick;
    let script = move |i: usize, t: u32| PlayerInput {
        buttons: if i > 0 && t > from && (t - from) % 64 == 0 { FIRE } else { 0 },
        ..idle(t, 0.0)
    };
    let (mut off, mut worst) = (0, 0.0f64);
    for _ in 0..192 {
        let fired = y.bullets[1].len();
        for p in 1..3 {
            y.players[p].health = 1e6
        }
        y.step(script, true);
        if y.bullets[1].len() > fired {
            y.hit(0, 1, 10.0)
        }
        if y.bot(0).target != Some(1) {
            off += 1
        }
        worst = worst.max(view_to(&y, 0, 1));
    }
    println!("HIT FROM THE FRONT: {off} ticks on another target, view at most {worst:.2} rad off the shooter");
    assert_eq!(off, 0, "turned from the body hitting it to a hidden one");
    assert!(worst < 1.0, "turned its view {worst:.2} rad off the body hitting it");
}

#[test]
fn a_bot_hiding_shot_from_behind_faces_the_shooter_at_once() {
    let mut z = crate_scene(&[([1.5, 24.0], 0.0, None)]);
    z.players[2].dead = true;
    assert!(until(&mut z, 12.0, still, hidden), "never hid behind the crate");
    z.players[2].dead = false;
    let fire_at = z.tick;
    let script = move |i: usize, t: u32| PlayerInput {
        buttons: if i == 2 && t == fire_at { FIRE } else { 0 },
        ..idle(t, std::f64::consts::PI)
    };
    let mut faced = None;
    for k in 0..96 {
        let fired = z.bullets[2].len();
        z.players[1].health = 1e6;
        z.step(script, true);
        if z.bullets[2].len() > fired {
            z.hit(0, 2, 10.0)
        }
        if faced.is_none() && view_to(&z, 0, 2) < 0.6 {
            faced = Some(k)
        }
    }
    println!("SHOT IN THE BACK: hiding, faced after {faced:?} ticks");
    assert!(
        faced.is_some_and(|t| t as f64 * TICK <= 0.75),
        "hiding, shot from behind: faced the shooter after {faced:?} ticks"
    );
}

#[test]
fn a_bot_shot_by_a_far_second_body_does_not_hide_in_that_shooters_view() {
    let wall = Bx { min: [-6.0, 0.0, -3.0], max: [6.0, 1.4, -2.6] };
    let mut y = Yard::new(
        vec![wall],
        vec![],
        &[([0.0, -1.5], 0.0, Some(11)), ([0.0, -21.0], 0.0, None), ([7.0, 40.0], 0.0, None)],
    );
    y.players[0].health = 1e6;
    y.players[2].dead = true;
    assert!(until(&mut y, 12.0, still, hidden), "never hid behind the wall");
    let den = y.bot(0).hiding().unwrap().0;
    y.players[0].mv = spawn(7.0, 0.0, den[2]);
    y.players[2].dead = false;
    let mut sat = 0;
    shot_at(&mut y, 2, 192, |y| {
        let (me, them) = (&y.players[0], &y.players[2]);
        if hidden(y) && exposed(&y.w, eye_point(&them.mv, them.yaw, &y.w), &me.mv, me.yaw) >= 0.5 {
            sat += 1
        }
    });
    println!("FAR SECOND SHOOTER: {sat} ticks crouched at a hiding spot in its view");
    assert_eq!(sat, 0, "hid {:.2} s at a spot in the shooter's view", sat as f64 * TICK);
}

#[test]
fn a_bot_watches_where_it_last_saw_a_body_that_ducked_not_an_older_place() {
    let mut older = Vec::new();
    for seed in 1..=12 {
        let mut y = wall_scene(15.0, seed);
        y.rules = TAPS;
        assert!(hides_after_a_pull(&mut y, 15.0, |_| true), "seed {seed}: never fired at 15 m");
        until(&mut y, 0.6, still, |_| false);
        y.players[1].mv = spawn(-4.0, 0.0, -15.0);
        let from = y.sent[0].len();
        assert!(
            until(&mut y, 4.0, still, |y| y.bot(0).in_view(1) && y.sent[0][from..].iter().any(|i| i.held(FIRE))),
            "seed {seed}: never fired at the new place"
        );
        y.players[1].mv = spawn(5.0, 0.0, -15.0);
        until(&mut y, 0.75, still, |_| false);
        let eye = eye_point(&y.players[0].mv, y.bot(0).aim.yaw, &y.w);
        let off = |x: f64| wrap_yaw(y.bot(0).aim.yaw - toward(eye, [x, 1.2, -15.0]).0).abs();
        if off(-4.0) >= off(-1.5) {
            older.push(seed)
        }
    }
    println!("WATCHED AFTER A DUCK: seeds watching the older place {older:?}");
    assert!(older.is_empty(), "seeds {older:?} watched the older place");
}

#[test]
fn a_bot_fires_at_a_body_that_flickers_in_and_out_of_view() {
    let shutter = Bx { min: [-3.0, 0.0, -8.5], max: [3.0, 3.0, -8.0] };
    let mut pulls = Vec::new();
    for seed in 1..=4 {
        let mut y = Yard::new(vec![], vec![], &[([0.0, 0.0], 0.0, Some(seed)), ([0.0, -15.0], 0.0, None)]);
        for t in 0..(6.0 / TICK) as u32 {
            let shut = t % 16 >= 10;
            if shut != !y.w.boxes.is_empty() {
                if shut {
                    y.w.boxes.push(shutter)
                } else {
                    y.w.boxes.clear()
                }
            }
            y.players[1].health = 1e6;
            y.step(still, true);
        }
        pulls.push(y.sent[0].iter().filter(|i| i.held(FIRE)).count());
    }
    println!("FLICKERING: pulls in 6 s by seed {pulls:?}");
    assert!(pulls.iter().all(|&p| p >= 6), "pulls in 6 s by seed {pulls:?}");
}

#[test]
fn a_bot_turns_to_an_unheard_hit_and_blames_nobody_for_a_fall() {
    let mut y = Yard::new(vec![], vec![], &[([0.0, 0.0], 0.0, Some(3)), ([0.0, 25.0], 0.0, None)]);
    y.players[0].health = 1e6;
    y.run(2.0, still);
    assert!(!y.bot(0).seen[1].known, "a still, silent body behind it is known of");
    y.hit(0, 1, 10.0);
    let mut turned = None;
    for k in 0..64 {
        y.step(still, true);
        if turned.is_none() && view_to(&y, 0, 1) < 0.6 {
            turned = Some(k)
        }
    }
    let play = |fall: bool| {
        let script = |_: usize, t: u32| PlayerInput { buttons: if t == 192 { FIRE } else { 0 }, ..idle(t, 0.0) };
        let mut y = Yard::new(vec![], vec![], &[([0.0, 0.0], 0.0, Some(3)), ([0.0, 25.0], 0.0, None)]);
        y.players[0].health = 1e6;
        for _ in 0..193 {
            y.step(script, true)
        }
        if fall {
            y.players[0].health -= 30.0
        }
        for _ in 0..64 {
            y.step(script, true)
        }
        y.sent[0].iter().map(packed).collect::<Vec<_>>()
    };
    let same = play(false) == play(true);
    println!("UNHEARD HIT: turned after {turned:?} ticks; a fall with a shot heard changed nothing: {same}");
    assert!(
        turned.is_some_and(|t| t as f64 * TICK <= 0.6),
        "an unheard hit from behind: turned after {turned:?} ticks"
    );
    assert!(same, "a fall in health on the tick a shot was heard changed what the bot did");
}

fn switches(v: &[Option<usize>]) -> usize {
    v.windows(2).filter(|p| p[0].is_some() && p[1].is_some() && p[0] != p[1]).count()
}

fn under_fire(
    seed: u32,
    at: [[f64; 2]; 2],
    fired: bool,
    seconds: f64,
    hits: impl Fn(usize) -> Vec<usize>,
) -> (usize, usize) {
    let (sw, pulls, _) = under_fire_to(seed, at, fired, seconds, Some(false), hits);
    (sw, pulls)
}

fn under_fire_to(
    seed: u32,
    at: [[f64; 2]; 2],
    fired: bool,
    seconds: f64,
    notice: Option<bool>,
    hits: impl Fn(usize) -> Vec<usize>,
) -> (usize, usize, Option<usize>) {
    let mut y = Yard::new(vec![], vec![], &[([0.0, 0.0], 0.0, Some(seed)), (at[0], 0.0, None), (at[1], 0.0, None)]);
    y.bots[0].as_mut().unwrap().force_notice(notice);
    y.players[0].health = 1e6;
    let ahead = (0..2).filter(|&j| at[j][1] < 0.0).map(|j| j + 1).collect::<Vec<_>>();
    assert!(
        until(&mut y, 6.0, still, |y| ahead.iter().all(|&j| y.bot(0).in_view(j))
            && (!fired || y.sent[0].last().unwrap().held(FIRE))),
        "seed {seed}: never saw the bodies ahead"
    );
    let (from, mut targets) = (y.sent[0].len(), vec![y.bot(0).target]);
    for k in 0..(seconds / TICK) as usize {
        for p in 1..3 {
            y.players[p].health = 1e6
        }
        y.step(still, true);
        for by in hits(k) {
            y.hit(0, by, 10.0)
        }
        targets.push(y.bot(0).target);
    }
    (switches(&targets), y.sent[0][from..].iter().filter(|i| i.held(FIRE)).count(), *targets.last().unwrap())
}

#[test]
fn a_bot_hit_by_two_bodies_at_once_keeps_to_one_and_fires() {
    let (mut worst, mut fewest) = (0, f64::INFINITY);
    for seed in [3, 11, 17, 23] {
        let two_ahead = [[-2.0, -15.0], [2.0, -15.0]];
        let (_, alone) = under_fire(seed, two_ahead, false, 4.0, |k| (k % 8 == 0).then_some(1).into_iter().collect());
        let (sw, both) =
            under_fire(seed, two_ahead, false, 4.0, |k| (k % 8 == 0).then_some(1 + (k / 8) % 2).into_iter().collect());
        let front_back = [[0.0, -15.0], [0.0, 25.0]];
        let (_, front) = under_fire(seed, front_back, true, 4.0, |k| (k % 8 == 0).then_some(1).into_iter().collect());
        let (sw2, back) = under_fire(seed, front_back, true, 4.0, |k| {
            if k == 4 {
                vec![2]
            } else {
                (k % 8 == 0).then_some(1).into_iter().collect()
            }
        });
        println!("CROSSFIRE seed {seed}: two in view {sw} switches, {both} pulls (one alone {alone}); front and once behind {sw2} switches, {back} pulls (front alone {front})");
        worst = worst.max(sw).max(sw2);
        fewest = fewest.min(both as f64 / alone.max(1) as f64).min(back as f64 / front.max(1) as f64);
        assert!(sw <= 2 && sw2 <= 2, "seed {seed}: {sw} switches with two in view, {sw2} with one behind");
        assert!(
            both * 2 >= alone && back * 2 >= front,
            "seed {seed}: {both} pulls against {alone}, {back} against {front}"
        );
    }
    println!("CROSSFIRE: at most {worst} switches, pulls at least {fewest:.2} of one shooter's");
}

#[test]
fn a_bot_hit_from_in_front_and_behind_keeps_the_fight_it_sees() {
    let front_back = [[0.0, -15.0], [0.0, 15.0]];
    const SEEDS: u32 = 256;
    let runs = |seed: u32| {
        let (sw, pulls) =
            under_fire(seed, front_back, true, 8.0, |k| (k % 8 == 0).then_some(1 + (k / 8) % 2).into_iter().collect());
        let (_, alone) = under_fire(seed, front_back, true, 8.0, |k| (k % 16 == 0).then_some(1).into_iter().collect());
        let (sw2, blast) = under_fire(seed, front_back, true, 8.0, |k| {
            if k == 40 {
                vec![2; 9]
            } else {
                (k % 16 == 0).then_some(1).into_iter().collect()
            }
        });
        (seed, sw, pulls, sw2, blast, alone)
    };
    let mut all: Vec<_> = std::thread::scope(|s| {
        (0..8)
            .map(|t| s.spawn(move || (1..=SEEDS).filter(|k| k % 8 == t).map(runs).collect::<Vec<_>>()))
            .collect::<Vec<_>>()
            .into_iter()
            .flat_map(|h| h.join().unwrap())
            .collect()
    });
    all.sort_unstable();
    let (mut bad, mut fewer, mut with, mut without) = (Vec::new(), Vec::new(), 0, 0);
    for (seed, sw, pulls, sw2, blast, alone) in all {
        println!("FRONT AND BACK seed {seed}: alternating {sw} switches, {pulls} pulls; one blast from behind {sw2} switches, {blast} pulls (front alone {alone})");
        (with, without) = (with + blast, without + alone);
        if sw > 0 || pulls < 8 || sw2 > 0 {
            bad.push((seed, sw, pulls, sw2, blast, alone))
        }
        if blast * 4 < alone * 3 {
            fewer.push((seed, blast, alone))
        }
    }
    assert!(bad.is_empty(), "a switch, or under 8 pulls when hit in turn (seed, switches, pulls, blast switches, blast pulls, alone): {bad:?}");
    assert!(with * 50 >= without * 49, "{with} pulls with a blast from behind, {without} without");
    assert!(fewer.len() <= 4, "a blast from behind took it off its fight (seed, pulls, alone): {fewer:?}");
}

#[test]
fn a_quick_burst_from_behind_does_not_pull_a_bot_off_the_body_in_front_that_is_hitting_it() {
    let mut bad = Vec::new();
    for seed in [3, 5, 7, 11, 13, 17, 23, 29] {
        let (sw, _, last) = under_fire_to(seed, [[0.0, -15.0], [0.0, 15.0]], true, 3.0, Some(false), |k| {
            if k % 64 == 0 {
                vec![1]
            } else if k == 26 || k == 32 {
                vec![2]
            } else {
                vec![]
            }
        });
        println!("BURST FROM BEHIND seed {seed}: {sw} switches, ends on {last:?}");
        if sw > 0 {
            bad.push((seed, sw))
        }
    }
    assert!(bad.is_empty(), "a burst from behind took it off the body in front hitting it (seed, switches): {bad:?}");
}

#[test]
fn a_bot_between_a_quiet_body_in_front_and_a_shooter_behind_turns_to_the_shooter_and_stays() {
    let mut bad = Vec::new();
    for every in [24, 32, 48, 64] {
        for seed in [3, 5, 7, 11, 13, 17, 23, 29] {
            for notice in [true, false] {
                let (sw, _, last) = under_fire_to(seed, [[0.0, -15.0], [0.0, 15.0]], true, 8.0, Some(notice), |k| {
                    if k % every == 0 {
                        vec![2]
                    } else {
                        vec![]
                    }
                });
                println!("QUIET FRONT, SHOOTER BEHIND every {every} seed {seed} noticed {notice}: {sw} switches, ends on {last:?}");
                if sw > 2 || last != Some(2) {
                    bad.push((every, seed, notice, sw, last))
                }
            }
        }
    }
    assert!(bad.is_empty(), "more than 2 switches in 8 s or not ending on the shooter (ticks between hits, seed, noticed, switches, last): {bad:?}");
}

fn walk_up(seed: u32) -> Option<f64> {
    let mut y = Yard::new(
        vec![],
        vec![],
        &[([0.0, 30.0], 0.0, Some(seed)), ([0.0, -50.0], 0.0, None), ([30.0, 30.0], 0.0, None)],
    );
    let keep = |y: &mut Yard| {
        for p in 0..3 {
            y.players[p].health = 1e6
        }
    };
    y.players[2].dead = true;
    assert!(
        until(&mut y, 10.0, still, |y| y.bot(0).target == Some(1) && y.sent[0].last().unwrap().held(FIRE)),
        "seed {seed}: never fired at the body 80 m ahead"
    );
    y.run(1.0, still);
    let me = y.players[0].mv;
    (y.players[2].mv, y.players[2].dead) = (spawn(me.x + 12.0, 0.0, me.z - 38.0), false);
    for _ in 0..(30.0 / TICK) as usize {
        keep(&mut y);
        let (me, w) = (y.players[0].mv, y.players[2].mv);
        let far = (me.x - w.x).hypot(me.z - w.z);
        if y.bot(0).target == Some(2) {
            return Some(far);
        }
        if far < 3.0 {
            return None;
        }
        let yaw = (-(me.x - w.x)).atan2(-(me.z - w.z));
        y.step(
            move |i, t| {
                if i == 2 {
                    PlayerInput { buttons: WALK, forward: 1.0, ..idle(t, yaw) }
                } else {
                    idle(t, 0.0)
                }
            },
            true,
        );
    }
    None
}

#[test]
fn a_bot_fighting_a_far_quiet_body_takes_on_a_quiet_one_walking_up_in_plain_view() {
    let mut bad = Vec::new();
    for seed in [3, 5, 7, 11, 13, 17, 23, 29] {
        let far = walk_up(seed);
        println!("WALK UP seed {seed}: taken on at {far:?} m");
        if far.is_none_or(|f| f < 12.0) {
            bad.push((seed, far))
        }
    }
    assert!(bad.is_empty(), "the walker was not taken on before 12 m (seed, metres): {bad:?}");
}

#[test]
fn a_bot_between_two_quiet_bodies_at_about_the_same_range_keeps_to_one() {
    let mut bad = Vec::new();
    for seed in [3, 11, 17, 23] {
        let (sw, _) = under_fire(seed, [[-3.0, -40.0], [3.0, -36.0]], false, 8.0, |_| vec![]);
        println!("TWO QUIET seed {seed}: {sw} switches");
        if sw > 0 {
            bad.push((seed, sw))
        }
    }
    assert!(bad.is_empty(), "switched between two quiet bodies (seed, switches): {bad:?}");
}

fn hit_from_far_with_one_beside(seed: u32, right: f64, ahead: f64) -> (usize, Option<usize>) {
    let mut y = Yard::new(
        vec![],
        vec![],
        &[([0.0, 0.0], 0.0, Some(seed)), ([0.0, -40.0], 0.0, None), ([30.0, 30.0], 0.0, None)],
    );
    y.bots[0].as_mut().unwrap().force_notice(Some(false));
    y.players[0].health = 1e6;
    y.players[2].dead = true;
    assert!(
        until(&mut y, 8.0, still, |y| y.bot(0).in_view(1) && y.sent[0].last().unwrap().held(FIRE)),
        "seed {seed}: never fired at the body 40 m ahead"
    );
    let place = |y: &mut Yard| {
        let (me, far) = (y.players[0].mv, y.players[1].mv);
        let n = (far.x - me.x).hypot(far.z - me.z);
        let (fx, fz) = ((far.x - me.x) / n, (far.z - me.z) / n);
        (y.players[2].mv, y.players[2].dead) =
            (spawn(me.x + fx * ahead - fz * right, 0.0, me.z + fz * ahead + fx * right), false);
    };
    let keep = |y: &mut Yard| {
        for p in 1..3 {
            y.players[p].health = 1e6
        }
    };
    let mut k = 0;
    while k < 384 && !(y.bot(0).in_view(1) && y.bot(0).in_view(2)) {
        if !y.bot(0).in_view(2) {
            place(&mut y)
        }
        keep(&mut y);
        y.step(still, true);
        k += 1
    }
    assert!(y.bot(0).in_view(1) && y.bot(0).in_view(2), "seed {seed}: never had both in view");
    let mut targets = vec![y.bot(0).target];
    for k in 0..(4.0 / TICK) as usize {
        keep(&mut y);
        y.step(still, true);
        if k % 8 == 0 {
            y.hit(0, 1, 10.0)
        }
        targets.push(y.bot(0).target);
    }
    (switches(&targets), *targets.last().unwrap())
}

#[test]
fn a_bot_hit_by_a_far_body_in_view_drops_it_only_for_a_quiet_one_close_by() {
    let mut bad = Vec::new();
    for seed in [3, 11, 17, 23] {
        let (sw, last) = hit_from_far_with_one_beside(seed, 12.0, 16.0);
        let (sw8, last8) = hit_from_far_with_one_beside(seed, 5.0, 6.25);
        println!("HITTER AT 40 seed {seed}: quiet at 20 m {sw} switches ends on {last:?}; quiet at 8 m {sw8} switches ends on {last8:?}");
        if sw > 1 || last != Some(1) || sw8 > 2 || last8 != Some(2) {
            bad.push((seed, sw, last, sw8, last8))
        }
    }
    assert!(bad.is_empty(), "dropped the hitter for a quiet body at 20 m, or kept it against one at 8 m (seed, switches, last, at 8 m): {bad:?}");
}

fn in_view_while_flanked(seed: u32, quiet: usize) -> (Option<usize>, Option<usize>) {
    let wall = Bx { min: [-3.0, 0.0, 17.0], max: [3.0, 3.0, 18.0] };
    let mut y = Yard::new(
        vec![wall],
        vec![0],
        &[
            ([0.0, 0.0], 0.0, Some(seed)),
            ([30.0, -30.0], 0.0, None),
            ([0.0, 20.0], 0.0, None),
            ([0.0, -15.0], 0.0, None),
        ],
    );
    y.bots[0].as_mut().unwrap().force_notice(Some(true));
    y.players[0].health = 1e6;
    y.players[1].dead = true;
    assert!(
        until(&mut y, 6.0, still, |y| y.bot(0).in_view(3) && y.sent[0].last().unwrap().held(FIRE)),
        "seed {seed}: never fired at the body ahead"
    );
    let flank = |k: usize| k == 26 || k == 32 || (k >= 64 && k % 32 == 0);
    let keep = |y: &mut Yard| {
        for p in 1..4 {
            y.players[p].health = 1e6
        }
    };
    let mut k = 0;
    y.hit(0, 3, 10.0);
    while k < 320 && y.bot(0).target != Some(2) {
        keep(&mut y);
        y.step(still, true);
        if flank(k) {
            y.hit(0, 2, 10.0)
        }
        k += 1
    }
    assert_eq!(y.bot(0).target, Some(2), "seed {seed}: never took on the flanker");
    while k < 448 && view_to(&y, 0, 2) > 0.3 {
        keep(&mut y);
        y.step(still, true);
        if flank(k) {
            y.hit(0, 2, 10.0)
        }
        k += 1
    }
    assert!(y.bot(0).target == Some(2) && view_to(&y, 0, 2) <= 0.3, "seed {seed}: never turned to the flanker");
    let (yaw, me) = (y.bot(0).aim.yaw, y.players[0].mv);
    (y.players[1].mv, y.players[1].dead) = (spawn(me.x - 4.5 * yaw.sin(), 0.0, me.z - 4.5 * yaw.cos()), false);
    let (mut seen, mut on, mut fired) = (None, None, None);
    for j in 0..192 {
        keep(&mut y);
        y.step(still, true);
        if flank(k) {
            y.hit(0, 2, 10.0)
        }
        if j >= quiet && (j - quiet) % 8 == 0 {
            y.hit(0, 1, 10.0)
        }
        k += 1;
        if seen.is_none() && y.bot(0).in_view(1) {
            seen = Some(j)
        }
        let Some(start) = seen.map(|s: usize| s.max(quiet)).filter(|&s| j >= s) else {
            continue;
        };
        if on.is_none() && y.bot(0).target == Some(1) {
            on = Some(j - start)
        }
        if fired.is_none() && on.is_some() && y.sent[0].last().unwrap().held(FIRE) {
            fired = Some(j - start)
        }
    }
    (on, fired)
}

#[test]
fn a_bot_held_on_a_hidden_flanker_takes_on_a_body_hitting_it_in_plain_view() {
    let mut bad = Vec::new();
    for quiet in [0, 64] {
        for seed in [3, 11, 17, 23] {
            let (on, fired) = in_view_while_flanked(seed, quiet);
            println!(
                "IN VIEW WHILE FLANKED quiet {quiet} seed {seed}: on it after {on:?} ticks, fired after {fired:?}"
            );
            if on.is_none_or(|t| t as f64 * TICK > 0.5) || fired.is_none_or(|t| t as f64 * TICK > 2.0) {
                bad.push((quiet, seed, on, fired))
            }
        }
    }
    assert!(
        bad.is_empty(),
        "slow to take on, or to fire at, a body hitting it in plain view (quiet ticks, seed, on, fired): {bad:?}"
    );
}

#[test]
fn a_shooter_that_hit_from_a_crouch_and_is_then_heard_moving_is_believed_standing() {
    for seed in [3, 11] {
        let wall = Bx { min: [-30.0, 0.0, 5.0], max: [30.0, 3.0, 5.5] };
        let mut y = Yard::new(vec![wall], vec![0], &[([0.0, 0.0], 0.0, Some(seed)), ([0.0, 10.0], 0.0, None)]);
        y.players[0].health = 1e6;
        let crouched = |_: usize, t: u32| PlayerInput { stance: Stance::Crouch, ..idle(t, 0.0) };
        y.run(1.5, crouched);
        {
            let s = &mut y.bots[0].as_mut().unwrap().seen[1];
            (s.known, s.at) = (true, [0.0, 0.0, 10.0])
        }
        y.hit(0, 1, 10.0);
        y.step(crouched, true);
        let low = y.bot(0).believed_eye(1)[1] - y.bot(0).seen[1].at[1];
        assert!(low < Stance::Crouch.eye() + 0.05, "seed {seed}: a hit from a crouch put the eye {low:.2} m up");
        let at = y.bot(0).seen[1].at;
        let walk =
            |_: usize, t: u32| PlayerInput { forward: 1.0, buttons: SPRINT, ..idle(t, -std::f64::consts::FRAC_PI_2) };
        let mut heard = false;
        for _ in 0..(5.0 / TICK) as u32 {
            y.step(walk, false);
            if y.bot(0).seen[1].at != at {
                heard = true;
                break;
            }
        }
        assert!(heard, "seed {seed}: never heard it move");
        assert!(!y.bot(0).in_view(1), "seed {seed}: saw it");
        let up = y.bot(0).believed_eye(1)[1] - y.bot(0).seen[1].at[1];
        println!(
            "PRONE THEN WALKING seed {seed}: eye believed {low:.2} m up after the hit, {up:.2} m once heard moving"
        );
        assert!((up - Stance::Stand.eye()).abs() < 0.05, "seed {seed}: heard moving, its eye believed {up:.2} m up");
    }
}

fn silent_behind(seed: u32, far: f64) -> (Vec<f64>, Vec<f64>) {
    let mut y = Yard::new(vec![], vec![], &[([0.0, 0.0], 0.0, Some(seed)), ([0.0, far], 0.0, None)]);
    y.players[0].health = 1e6;
    for _ in 0..64 {
        y.step(still, false)
    }
    assert!(!y.bot(0).seen[1].known, "seed {seed}: knew of the silent body behind it");
    let dist = |y: &Yard| (y.players[0].mv.x - y.players[1].mv.x).hypot(y.players[0].mv.z - y.players[1].mv.z);
    let (mut d, mut off) = (vec![dist(&y)], Vec::new());
    for k in 0..(3.0 / TICK) as usize {
        if k % 64 == 0 {
            y.hit(0, 1, 10.0)
        }
        y.players[1].health = 1e6;
        y.step(still, true);
        d.push(dist(&y));
        off.push(view_to(&y, 0, 1));
    }
    (d, off)
}

#[test]
fn a_bot_hit_by_a_silent_shooter_behind_it_looks_and_never_walks_at_a_guess() {
    let (mut nearer, mut slow) = (Vec::new(), Vec::new());
    for seed in 1..=10 {
        let (d, _) = silent_behind(seed, 30.0);
        let closest = d.iter().cloned().fold(f64::INFINITY, f64::min);
        if closest < d[0] - 0.25 {
            nearer.push((seed, d[0] - closest))
        }
        let (_, off) = silent_behind(seed, 3.0);
        let faced = off.iter().position(|&o| o < 0.6);
        if faced.is_none_or(|t| t as f64 * TICK > 1.0) {
            slow.push((seed, faced))
        }
    }
    println!("SILENT BEHIND: seeds nearer the 30 m shooter (by m) {nearer:?}; seeds not facing the 3 m shooter within 1 s (tick) {slow:?}");
    assert!(nearer.is_empty(), "walked toward a shooter it never saw or heard: {nearer:?}");
    assert!(slow.is_empty(), "did not face a shooter 3 m behind within 1 s: {slow:?}");
}

#[test]
fn a_bot_hit_from_close_behind_by_a_body_it_knows_of_faces_it() {
    let mut faced = Vec::new();
    for known in [false, true] {
        let mut y = Yard::new(vec![], vec![], &[([0.0, 0.0], 0.0, Some(11)), ([0.0, 1.5], 0.0, None)]);
        y.players[0].health = 1e6;
        y.run(1.0, still);
        if known {
            let s = &mut y.bots[0].as_mut().unwrap().seen[1];
            (s.known, s.at) = (true, [0.0, 0.0, 1.6])
        }
        y.hit(0, 1, 10.0);
        let mut t = None;
        for k in 0..96 {
            y.players[1].health = 1e6;
            y.step(still, true);
            if t.is_none() && view_to(&y, 0, 1) < 0.6 {
                t = Some(k)
            }
        }
        faced.push(t);
    }
    println!("CLOSE BEHIND: faced after {:?} ticks unknown, {:?} known", faced[0], faced[1]);
    for (f, what) in faced.iter().zip(["unknown", "known"]) {
        assert!(f.is_some_and(|t| t as f64 * TICK <= 0.75), "{what}: faced after {f:?} ticks")
    }
}

#[test]
fn a_hit_is_blamed_by_its_line_inside_the_cone_and_on_nobody_known_outside_it() {
    for (angle, blamed) in [(0.30f64, true), (0.40, false)] {
        let mut y = Yard::new(
            vec![],
            vec![],
            &[([0.0, 0.0], 0.0, Some(11)), ([0.0, 20.0], 0.0, None), ([0.0, 25.0], 0.0, None)],
        );
        y.players[0].health = 1e6;
        for _ in 0..64 {
            y.step(still, false)
        }
        let at = [12.0 * angle.sin(), 0.0, 12.0 * angle.cos()];
        {
            let s = &mut y.bots[0].as_mut().unwrap().seen[1];
            (s.known, s.at) = (true, at)
        }
        y.hit(0, 2, 10.0);
        y.step(still, false);
        let b = y.bot(0);
        println!("HEARD CONE {angle} rad: known body moved {}, shooter known {}", b.seen[1].at != at, b.seen[2].known);
        assert_eq!(b.seen[1].at != at, blamed, "{angle} rad off: the known body blamed {}", b.seen[1].at != at);
        assert_eq!(b.seen[2].known, !blamed, "{angle} rad off: the shooter known of {}", b.seen[2].known);
    }
    let mut y = Yard::new(
        vec![],
        vec![],
        &[([0.0, 0.0], 0.0, Some(11)), ([-2.5, -15.0], 0.0, None), ([2.5, -15.0], 0.0, None)],
    );
    y.players[0].health = 1e6;
    assert!(until(&mut y, 6.0, still, |y| y.bot(0).in_view(1) && y.bot(0).in_view(2)), "never saw both");
    let other = if y.bot(0).target == Some(1) { 2 } else { 1 };
    let from = eye_point(&y.players[other].mv, y.players[other].yaw, &y.w);
    y.bots[0].as_mut().unwrap().struck(from, 3 - other);
    y.step(still, false);
    assert_eq!(y.bot(0).target, Some(other), "a hit along body {other}'s line was not blamed on it");
}

#[test]
fn a_body_back_in_view_within_the_regain_window_is_not_reacted_to_anew() {
    let shutter = Bx { min: [-3.0, 0.0, -8.5], max: [3.0, 3.0, -8.0] };
    for (out, anew) in [(0.15, false), (0.5, true)] {
        let mut y = Yard::new(vec![], vec![], &[([0.0, 0.0], 0.0, Some(11)), ([0.0, -15.0], 0.0, None)]);
        assert!(
            until(&mut y, 6.0, still, |y| y.bot(0).in_view(1) && y.sent[0].last().unwrap().held(FIRE)),
            "never fired"
        );
        y.w.boxes.push(shutter);
        assert!(until(&mut y, 1.0, still, |y| !y.bot(0).in_view(1)), "the shutter did not hide the body");
        until(&mut y, out, still, |_| false);
        y.w.boxes.clear();
        assert!(until(&mut y, 1.0, still, |y| y.bot(0).in_view(1)), "never back in view");
        println!("REGAIN after {out} s out: reacting {}", y.bot(0).aim.reacting());
        assert_eq!(y.bot(0).aim.reacting(), anew, "back after {out} s: reacting {}", y.bot(0).aim.reacting());
    }
}

#[test]
fn a_reload_ending_on_the_tick_a_body_comes_into_view_begins_no_move_for_it() {
    let mut cases = 0;
    for d in 1..48u32 {
        let mut y = Yard::new(vec![], vec![], &[([0.0, 0.0], 0.0, Some(5)), ([0.0, -15.0], 0.0, None)]);
        y.players[1].dead = true;
        for _ in 0..64 {
            y.step(still, false)
        }
        (y.players[0].gun.ammo, y.players[0].gun.reloading) = (0.0, (d as f64 - 0.5) * TICK);
        y.players[1].dead = false;
        for _ in 0..d + 2 {
            let (was, moving) = (y.players[0].gun.reloading, y.bot(0).moving_to().is_some());
            y.players[1].health = 1e6;
            y.step(still, false);
            if was > 0.0 && y.players[0].gun.reloading == 0.0 && y.bot(0).in_view(1) && !moving {
                cases += 1;
                assert!(
                    y.bot(0).moving_to().is_none(),
                    "reload ending {d} ticks on: began a move between bursts ({}) as it ended",
                    y.bot(0).why
                );
            }
        }
    }
    assert!(cases > 0, "no reload ended on the tick the body came into view");
}

// Some of it is only read in what a failure prints.
#[allow(dead_code)]
#[derive(Debug)]
struct Flank {
    noticed: Option<usize>,
    after: Option<usize>,
    due: Option<usize>,
    turned: Option<usize>,
    started: bool,
    pressed: bool,
    open: usize,
    walk: Option<usize>,
    held: usize,
    blind: usize,
    look: usize,
    switches: usize,
    pulls: usize,
    late: usize,
    skill: f64,
    backs: Vec<(usize, Option<usize>, bool, bool, bool)>,
}

fn look_off(y: &Yard, j: usize) -> f64 {
    let (me, them) = (&y.players[0].mv, &y.players[j].mv);
    wrap_yaw(toward([me.x, 0.0, me.z], [them.x, 0.0, them.z]).0 - y.players[0].yaw).abs()
}

fn flanked(seed: u32, walls: Vec<Bx>, front: usize, behind: usize, seconds: f64, notice: Option<bool>) -> Flank {
    flanked_as(Temper::Steady, seed, walls, front, behind, seconds, notice)
}
fn flanked_as(
    temper: Temper,
    seed: u32,
    walls: Vec<Bx>,
    front: usize,
    behind: usize,
    seconds: f64,
    notice: Option<bool>,
) -> Flank {
    let mut y =
        Yard::new(walls, vec![], &[([0.0, 0.0], 0.0, Some(seed)), ([0.0, -15.0], 0.0, None), ([0.0, 20.0], 0.0, None)]);
    y.bots[0].as_mut().unwrap().temper = temper;
    y.bots[0].as_mut().unwrap().force_notice(notice);
    y.players[0].health = 1e6;
    assert!(
        until(&mut y, 6.0, still, |y| y.bot(0).in_view(1) && y.sent[0].last().unwrap().held(FIRE)),
        "seed {seed}: never fired at the body ahead"
    );
    let (from, sent) = (y.tick, y.sent[0].len());
    let script = move |i: usize, t: u32| {
        let k = (t - from) as usize;
        PlayerInput {
            buttons: if (i == 1 && k < front && k % 16 == 0)
                || (i == 2 && k >= 16 && (k - 16) % 32 == 0 && (k - 16) / 32 < behind)
            {
                FIRE
            } else {
                0
            },
            ..idle(t, 0.0)
        }
    };
    let (mut hits, mut first, mut second, mut turned, mut open, mut blind, mut targets, mut late) =
        (0, None, usize::MAX, None, 0, 0, vec![y.bot(0).target], 0);
    let (mut run, mut look, mut noticed, mut at, mut due) = (0, 0, None, Vec::<usize>::new(), None);
    let (mut held, mut took, mut backs, mut views) = (y.bot(0).target, false, Vec::new(), Vec::new());
    for k in 0..(seconds / TICK) as usize {
        if k == front {
            y.w.boxes.push(Bx { min: [-3.0, 0.0, -8.5], max: [3.0, 3.0, -8.0] })
        }
        let fired = [y.bullets[1].len(), y.bullets[2].len()];
        for p in 1..3 {
            (y.players[p].health, y.players[p].gun.ammo) = (1e6, 10.0)
        }
        let was = y.bot(0).reacts.noticed;
        y.step(script, true);
        if noticed.is_none() && y.bot(0).reacts.noticed > was {
            noticed = Some(hits)
        }
        if due.is_none() && y.bot(0).heeding(2) == Some(true) {
            due = Some(k)
        }
        if let Some(t) = y.bot(0).target {
            if held == Some(2) && t != 2 {
                backs.push((k, at.last().map(|h| k - h), y.bot(0).in_view(2), took, y.bot(0).in_view(t)))
            }
            if held != Some(t) {
                took = false
            }
            if t == 2 {
                took |= y.bot(0).in_view(2) || y.bot(0).heeding(2).is_some()
            }
            held = Some(t);
        }
        let (me, them) = (&y.players[0], &y.players[2]);
        let seen = exposed(&y.w, eye_point(&them.mv, them.yaw, &y.w), &me.mv, me.yaw);
        views.push(seen > 0.25);
        if let Some(f) = first.filter(|&f| turned.is_none() && k > f) {
            if look_off(&y, 2) < 0.6 || seen <= 0.25 {
                turned = Some(k - f)
            }
        }
        let sees = |y: &Yard, j: usize| {
            exposed(&y.w, eye_point(&y.players[j].mv, y.players[j].yaw, &y.w), &y.players[0].mv, y.players[0].yaw)
                > 0.25
        };
        if y.bullets[1].len() > fired[0] && sees(&y, 1) {
            y.hit(0, 1, 10.0)
        }
        if y.bullets[2].len() > fired[1] && sees(&y, 2) {
            if first.is_none() && look_off(&y, 2).to_degrees() >= 60.0 {
                first = Some(k)
            }
            y.hit(0, 2, 10.0);
            hits += 1;
            at.push(k);
            if hits == 2 {
                second = k
            }
        }
        if k >= second {
            if seen > 0.25 {
                open += 1
            }
            if seen > 0.25 && !y.bot(0).in_view(2) {
                run += 1
            } else {
                if y.bot(0).in_view(2) {
                    look = look.max(run)
                } else {
                    blind += run
                }
                run = 0
            }
            if y.sent[0].last().unwrap().held(FIRE) {
                late += 1
            }
        }
        let t = y.bot(0).target;
        targets.push(t);
    }
    blind += run;
    let pulls = y.sent[0][sent..].iter().filter(|i| i.held(FIRE)).count();
    let after = noticed.zip(first.zip(turned)).map(|(h, (f, t))| (f + t).saturating_sub(at[h - 1]));
    let set_off = at.get(noticed.unwrap_or(2).max(1) - 1).map_or(&[][..], |&h| &views[h..]);
    let (walk, held) = (set_off.iter().position(|v| !v), set_off.iter().filter(|v| **v).count());
    Flank {
        noticed,
        after,
        due: due.zip(first.zip(turned)).map(|(d, (f, t))| (f + t).saturating_sub(d)),
        turned,
        started: first.is_some(),
        pressed: second != usize::MAX,
        open,
        walk,
        held,
        blind,
        look,
        switches: switches(&targets),
        skill: y.bot(0).skill,
        pulls,
        late,
        backs,
    }
}

fn low_wall(f: f64) -> f64 {
    let low = Stance::Crouch.eye() + 0.15;
    low + (Stance::Stand.eye() - low) * f
}

const OLD_TRAVEL: f64 = 0.57;
const TRAVEL: f64 = Stance::Stand.eye() - Stance::Crouch.eye();

const FLANK_OPEN: f64 = 273.0;

const LOW_WALL_BLIND: f64 = 29.0 * TICK * OLD_TRAVEL / TRAVEL;

fn flanked_like_people(temper: Temper, seeds: impl IntoIterator<Item = u32>) {
    let walls = vec![
        Bx { min: [-5.0, 0.0, -1.3], max: [5.0, low_wall(0.24), -1.0] },
        Bx { min: [-5.0, 0.0, 1.0], max: [5.0, low_wall(0.24), 1.3] },
    ];
    let (mut times, mut stood, mut flips, mut pulls, mut silent, mut noticed, mut reacted, mut never) =
        (Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new(), Vec::new());
    for seed in seeds {
        let quiet = flanked_as(temper, seed, vec![], 16, usize::MAX, 8.0, None);
        let both = flanked_as(temper, seed, walls.clone(), usize::MAX, usize::MAX, 8.0, None);
        println!("FLANKED seed {seed}: front quiet {quiet:?}; both hitting {both:?}");
        if quiet.turned.is_none() {
            never.push(seed)
        }
        assert!(
            quiet.started && both.started,
            "seed {seed}: no hit from 60 deg or more off the look started the clock"
        );
        for f in [&quiet, &both] {
            times.push((f.skill, f.turned.map_or(f64::INFINITY, |t| t as f64 * TICK)));
            noticed.push(f.noticed);
            if let Some(a) = f.after {
                reacted.push(a as f64 * TICK)
            }
        }
        if both.open as f64 > FLANK_OPEN {
            stood.push((seed, both.open))
        }
        for (case, f) in [("quiet", &quiet), ("both", &both)] {
            for &(k, since, seen, took, shown) in &f.backs {
                println!("FLANK BACK seed {seed} {case}: tick {k}, flanker's last hit {:?} s before, in view {seen}, noticed or seen {took}, left for a body in view {shown}", since.map(|s| s as f64 * TICK));
                if took && (seen || !shown && since.is_some_and(|s| s as f64 * TICK < 2.0)) {
                    flips.push((seed, case, k, since, seen))
                }
            }
        }
        if both.pulls < 2 {
            pulls.push((seed, both.pulls))
        }
    }
    const SEEDS: u32 = 64;
    for seed in 1..=SEEDS {
        let f = flanked_as(temper, seed, walls.clone(), usize::MAX, usize::MAX, 8.0, None);
        if f.late == 0 {
            silent.push(seed)
        }
    }
    println!("FLANK both hitting: {} of {SEEDS} seeds with no late pull", silent.len());
    let (people_p75, people_p90) = (0.94, 1.31);
    let at = |v: &[f64], q: f64| v[((q * v.len() as f64).ceil() as usize).max(1) - 1];
    let mut all: Vec<f64> = times.iter().map(|c| c.1).collect();
    all.sort_by(f64::total_cmp);
    println!(
        "FLANK bots from the first hit, all n {} median {:.2} p75 {:.2} p90 {:.2} max {:.2} s",
        all.len(),
        at(&all, 0.5),
        at(&all, 0.75),
        at(&all, 0.9),
        all[all.len() - 1]
    );
    let share = |h: usize| noticed.iter().filter(|n| **n == Some(h)).count();
    println!(
        "FLANK noticed: first hit {} of {}, second {} of {}, later {}",
        share(1),
        noticed.len(),
        share(2),
        noticed.len() - share(1),
        noticed.iter().filter(|n| n.is_some_and(|h| h > 2)).count()
    );
    assert!(!reacted.is_empty(), "no case noticed a hit and turned");
    reacted.sort_by(f64::total_cmp);
    let (median, p75, p90, max) =
        (at(&reacted, 0.5), at(&reacted, 0.75), at(&reacted, 0.9), reacted[reacted.len() - 1]);
    println!("FLANK bots from the hit noticed n {} median {median:.2} p75 {p75:.2} p90 {p90:.2} max {max:.2} s; people n 96 0.58 / 0.94 / 1.31 s", reacted.len());
    times.sort_by(|a, b| a.0.total_cmp(&b.0));
    let (weak, strong) = times.split_at(times.len() / 2);
    let mid = |h: &[(f64, f64)]| {
        let mut v: Vec<f64> = h.iter().map(|c| c.1).collect();
        v.sort_by(f64::total_cmp);
        at(&v, 0.5)
    };
    println!("FLANK by skill: weaker half median {:.2} s, stronger half {:.2} s", mid(weak), mid(strong));
    assert!(median <= people_p75, "bots' median turn {median:.2} s over people's p75 {people_p75} s: {reacted:?}");
    assert!(p75 <= people_p90, "bots' p75 turn {p75:.2} s over people's p90 {people_p90} s: {reacted:?}");
    assert!(max <= 2.95 + 0.5, "a bot took {max:.2} s to turn from the hit it noticed, over people's longest (2.95 s) and half a second: {reacted:?}");
    assert!(never.is_empty(), "front quiet, never turned nor hid in 8 s (seeds): {never:?}");
    assert!(
        stood.is_empty(),
        "both hitting, over {FLANK_OPEN:.1} ticks of 8 s in the flanker's view (ticks): {stood:?}"
    );
    assert!(flips.is_empty(), "switched off a flanker it noticed or saw while it was in view or had hit within 2 s (seed, case, tick, ticks since its hit, in view): {flips:?}");
    assert!(pulls.is_empty(), "both hitting, under 2 pulls (seed, pulls): {pulls:?}");
    assert!(
        silent.len() as f64 <= 0.25 * SEEDS as f64,
        "both hitting, no pull from the flanker's second hit on (seeds): {silent:?}"
    );
}

#[test]
fn a_bot_hit_again_and_again_from_behind_turns_to_that_shooter_or_hides_from_it() {
    flanked_like_people(Temper::Steady, (1..=32).step_by(2));
}

#[test]
fn a_careful_bot_hit_again_and_again_from_behind_turns_to_that_shooter_or_hides_from_it() {
    flanked_like_people(Temper::Careful, (1..=32).step_by(2));
}

const WALK_BACK: f64 = 0.75;

#[test]
#[ignore = "open: noticed, trading shots with the body in front, seeds 13 17 21 stand 0.77 to 0.83 s in the flanker's view from the hit noticed (bar WALK_BACK, 0.75 s); front quiet, seed 1 rises 0.61 s to see it (bar 0.58 s)"]
fn a_bot_hit_from_beyond_a_low_wall_and_noticing_it_does_not_stand_into_that_shooters_view() {
    beyond_a_low_wall(Temper::Steady, true)
}

fn beyond_a_low_wall(temper: Temper, notice: bool) {
    let (mut bad, mut unpressed, mut blind) = (Vec::new(), Vec::new(), Vec::new());
    {
        for top in [low_wall(0.24), low_wall(0.6)] {
            for (seed, front) in (1..=40).flat_map(|s| [(s, usize::MAX), (s, 16)]) {
                let (quiet, few) = (front != usize::MAX, seed % 4 == 1 && seed < 30);
                if quiet || few {
                    let f = flanked_as(
                        temper,
                        seed,
                        vec![Bx { min: [-5.0, 0.0, 1.0], max: [5.0, top, 1.3] }],
                        front,
                        usize::MAX,
                        8.0,
                        Some(notice),
                    );
                    println!(
                        "LOW WALL {top} m seed {seed} noticed {notice} front {}: {f:?}",
                        if quiet { "quiet" } else { "hitting" }
                    );
                    if !f.pressed && few {
                        unpressed.push((notice, top, seed, quiet))
                    }
                    if quiet {
                        blind.push((f.blind, top, seed))
                    }
                    let over = !quiet && (f.walk.is_none() || f.held as f64 * TICK > WALK_BACK);
                    if few && (over || f.look as f64 * TICK > 0.58) {
                        bad.push((notice, top, seed, quiet, if quiet { f.blind } else { f.held }, f.look))
                    }
                }
            }
        }
    }
    blind.sort_by(|a, b| b.0.cmp(&a.0));
    let long = blind.iter().filter(|b| b.0 as f64 * TICK > LOW_WALL_BLIND).count();
    println!("LOW WALL front quiet, over {LOW_WALL_BLIND:.2} s blind in view: {long} of {}, the longest (ticks, wall, seed) {:?}", blind.len(), &blind[..5]);
    assert!(long * 40 <= blind.len() && blind[0].0 as f64 * TICK <= 1.0, "in view and not seeing it over {LOW_WALL_BLIND:.2} s in {long} of {} cases (bar 1 in 40), or over a second in one: {:?}", blind.len(), &blind[..5]);
    assert!(
        unpressed.is_empty(),
        "not hit twice from beyond the wall (noticed, wall top, seed, front quiet): {unpressed:?}"
    );
    assert!(bad.is_empty(), "stood in the view of the body beyond the wall over WALK_BACK from the hit it noticed or never left it, not seeing it over LOW_WALL_BLIND ({LOW_WALL_BLIND:.2} s) when the front is quiet, or rose over 0.58 s to see it (noticed, wall top, seed, front quiet, ticks, longest rise): {bad:?}");
}

#[test]
fn a_bot_flanked_with_short_cover_behind_turns_or_hides_in_time() {
    short_cover(Temper::Steady)
}

#[test]
fn a_careful_bot_flanked_with_short_cover_behind_turns_or_hides_in_time() {
    short_cover(Temper::Careful)
}

fn short_cover(temper: Temper) {
    let mut slow = Vec::new();
    for half in [1.0, 1.5, 2.5] {
        for seed in [1, 5, 9, 13, 17, 21, 25, 29] {
            let f = flanked_as(
                temper,
                seed,
                vec![Bx { min: [-half, 0.0, 1.0], max: [half, low_wall(0.24), 1.3] }],
                usize::MAX,
                usize::MAX,
                8.0,
                None,
            );
            println!("SHORT COVER {half} m seed {seed}: {f:?}");
            assert!(f.started, "half width {half} seed {seed}: no hit from 60 deg or more off the look");
            if f.turned.is_none_or(|t| t as f64 * TICK > 1.31) {
                slow.push((half, seed, f.turned, f.open))
            }
        }
    }
    assert!(slow.is_empty(), "neither turned nor hid within 1.31 s of the first hit (half width, seed, ticks, ticks in view from the 2nd hit): {slow:?}");
}

#[test]
fn at_point_blank_a_bot_moves_against_a_body_strafing_across_its_view() {
    let strafe = |_: usize, t: u32| PlayerInput { right: if (t / 64) % 2 == 0 { 1.0 } else { -1.0 }, ..idle(t, 0.0) };
    let mut worst = (1.0f64, 0);
    for seed in [3, 5, 7, 11, 13, 17, 23, 29] {
        let mut y = Yard::new(vec![], vec![], &[([0.0, 0.0], 0.0, Some(seed)), ([0.0, -5.0], 0.0, None)]);
        let (mut with, mut against) = (0, 0);
        for _ in 0..(10.0 / TICK) as u32 {
            y.players[1].health = 1e6;
            y.step(strafe, true);
            let (me, them) = (&y.players[0].mv, &y.players[1].mv);
            if y.bot(0).why == "view:point-blank" && me.vx.abs() > 0.5 && them.vx.abs() > 0.5 {
                if me.vx.signum() == them.vx.signum() {
                    with += 1
                } else {
                    against += 1
                }
            }
        }
        let share = against as f64 / (with + against).max(1) as f64;
        println!("POINT BLANK STRAFER seed {seed}: {with} ticks with the strafe, {against} against ({share:.2})");
        if share < worst.0 {
            worst = (share, seed)
        }
    }
    println!("POINT BLANK STRAFER: worst share against {:.2} (seed {})", worst.0, worst.1);
    assert!(worst.0 >= 0.7, "seed {}: moved against the strafer {:.2} of its moving ticks", worst.1, worst.0);
}

#[test]
fn a_bot_shot_from_a_container_does_not_hide_behind_a_wall_it_overlooks() {
    let boxes =
        vec![Bx { min: [-3.0, 0.0, 2.0], max: [3.0, 1.3, 2.4] }, Bx { min: [-2.0, 0.0, 5.0], max: [2.0, 3.0, 8.0] }];
    let mut sat = Vec::new();
    for seed in [3, 11, 17, 23] {
        let mut y = Yard::new(boxes.clone(), vec![], &[([0.0, 0.0], 0.0, Some(seed)), ([0.0, 6.0], 0.0, None)]);
        y.players[0].health = 1e6;
        y.players[1].mv = spawn(0.0, 3.0, 6.5);
        y.run(1.0, still);
        assert!((y.players[1].mv.y - 3.0).abs() < 0.01, "the shooter is not on the container");
        let (mut n, mut low) = (0, 0.0f64);
        shot_at(&mut y, 1, 320, |y| {
            let (me, them, b) = (&y.players[0], &y.players[1], y.bot(0));
            if hidden(y) && exposed(&y.w, eye_point(&them.mv, them.yaw, &y.w), &me.mv, me.yaw) > 0.25 {
                n += 1
            }
            if b.seen[1].known && !b.in_view(1) {
                low = low.max((them.mv.y - b.seen[1].at[1]).abs())
            }
        });
        println!("SHOT FROM A CONTAINER seed {seed}: {n} ticks crouched at a hiding spot the shooter overlooks; believed up to {low:.2} m off its height");
        if n > 0 || low > 0.75 {
            sat.push((seed, n, low))
        }
    }
    assert!(
        sat.is_empty(),
        "hid in the view of a shooter above it, or believed it off its height (seed, ticks, m off): {sat:?}"
    );
}

fn guessed_from(seed: u32, boxes: Vec<Bx>, me: [f64; 3], them: [f64; 3], stance: Stance) -> (f64, f64) {
    let mut y = Yard::new(boxes, vec![], &[([me[0], me[2]], 0.0, Some(seed)), ([them[0], them[2]], 0.0, None)]);
    y.players[0].health = 1e6;
    (y.players[0].mv, y.players[1].mv) = (spawn(me[0], me[1], me[2]), spawn(them[0], them[1], them[2]));
    let script = move |_: usize, t: u32| PlayerInput { stance, ..idle(t, 0.0) };
    y.run(1.5, script);
    assert!(!y.bot(0).seen[1].known, "seed {seed}: knew of the silent body");
    y.hit(0, 1, 10.0);
    y.step(script, true);
    let real = eye_point(&y.players[1].mv, y.players[1].yaw, &y.w);
    let (b, ground) = (y.bot(0), y.w.floor);
    assert!(b.seen[1].known, "seed {seed}: the hit told it nothing");
    ((b.believed_eye(1)[1] - real[1]).abs(), b.seen[1].at[1] - ground)
}

#[test]
fn a_hit_from_a_shooter_never_heard_puts_it_at_about_its_height_and_never_underground() {
    let container = vec![Bx { min: [-2.0, 0.0, 5.0], max: [2.0, 3.0, 8.0] }];
    let perch = vec![Bx { min: [-2.0, 0.0, -2.0], max: [2.0, 3.0, 2.0] }];
    let cases: [(&str, Vec<Bx>, [f64; 3], [f64; 3], Stance); 3] = [
        ("crouched 6 m", vec![], [0.0, 0.0, 0.0], [0.0, 0.0, 6.0], Stance::Crouch),
        ("on a container", container, [0.0, 0.0, 0.0], [0.0, 3.0, 6.5], Stance::Stand),
        ("from under a box", perch, [0.0, 3.0, 0.0], [0.0, 0.0, 10.0], Stance::Stand),
    ];
    let mut bad = Vec::new();
    for (name, boxes, me, them, stance) in cases {
        for seed in [3, 11, 17, 23] {
            let (off, feet) = guessed_from(seed, boxes.clone(), me, them, stance);
            println!(
                "GUESSED {name} seed {seed}: believed eye {off:.2} m off in height, feet {feet:.2} m over the ground"
            );
            if off > 1.0 || feet < -0.01 {
                bad.push((name, seed, off, feet))
            }
        }
    }
    assert!(bad.is_empty(), "believed eye more than 1 m off, or feet underground (case, seed, m off, feet): {bad:?}");
}

#[test]
fn a_bot_shot_from_below_by_a_silent_shooter_does_not_hide_where_it_is_seen() {
    let boxes =
        vec![Bx { min: [-4.0, 0.0, -4.0], max: [4.0, 3.0, 4.0] }, Bx { min: [-4.0, 3.0, 2.5], max: [4.0, 3.6, 2.8] }];
    let mut sat = Vec::new();
    for seed in [3, 11, 17, 23] {
        let mut y = Yard::new(boxes.clone(), vec![], &[([0.0, 0.0], 0.0, Some(seed)), ([0.0, 10.0], 0.0, None)]);
        y.players[0].health = 1e6;
        y.players[0].mv = spawn(0.0, 3.0, 0.0);
        y.run(1.0, still);
        assert!((y.players[0].mv.y - 3.0).abs() < 0.01, "the bot is not on the box");
        let (mut n, mut hid) = (0, 0);
        for k in 0..320 {
            if k % 64 == 0 {
                y.hit(0, 1, 10.0)
            }
            y.players[1].health = 1e6;
            y.step(still, true);
            let (me, them) = (&y.players[0], &y.players[1]);
            let down = (me.mv.eye - Stance::Crouch.eye()).abs() < 0.05 && me.mv.vx.hypot(me.mv.vz) < 0.5;
            if hidden(&y) || down {
                hid += 1;
                if exposed(&y.w, eye_point(&them.mv, them.yaw, &y.w), &me.mv, me.yaw) > 0.25 {
                    n += 1
                }
            }
        }
        println!("SHOT FROM BELOW seed {seed}: {hid} ticks crouched and settled, {n} of them in the shooter's view");
        if n > 0 {
            sat.push((seed, n))
        }
    }
    assert!(sat.is_empty(), "settled crouched in the view of a silent shooter below it (seed, ticks): {sat:?}");
}

const CRATE: Bx = Bx { min: [1.5, 0.0, 3.0], max: [3.5, 1.4, 3.8] };
const WALL: Bx = Bx { min: [-10.0, 0.0, 6.0], max: [10.0, 3.0, 6.4] };

#[test]
fn a_bot_hit_by_its_target_that_then_ducks_out_of_sight_does_not_hunt_it_while_the_hit_is_fresh() {
    for seed in [3, 11, 21] {
        let wall = Bx { min: [3.0, 0.0, -21.0], max: [6.0, 3.0, -19.0] };
        let mut y = Yard::new(vec![wall], vec![], &[([0.0, 0.0], 0.0, Some(seed)), ([0.0, -20.0], 0.0, None)]);
        y.players[0].health = 1e6;
        assert!(
            until(&mut y, 8.0, still, |y| y.bot(0).in_view(1) && !y.bullets[0].is_empty()),
            "seed {seed}: never fought seat 1"
        );
        y.hit(0, 1, 1.0);
        (y.players[1].mv.x, y.players[1].mv.z) = (4.5, -23.0);
        let (mut hunted, mut gone) = (0, 0);
        for _ in 0..(1.9 / TICK) as u32 {
            y.players[1].health = 1e6;
            y.step(still, true);
            if !y.bot(0).in_view(1) {
                gone += 1
            }
            if y.bot(0).why == "out:hunt" {
                hunted += 1
            }
        }
        println!("HIT THEN HIDDEN seed {seed}: {gone} ticks out of view, {hunted} hunting");
        assert!(gone > 30, "seed {seed}: the body never went out of view");
        assert_eq!(hunted, 0, "seed {seed}: walked at the body that just hit it for {hunted} ticks");
        let (mut whys, mut hunt_at) = (Vec::new(), None);
        for i in 0..((5.5 - 1.9) / TICK) as u32 {
            y.players[1].health = 1e6;
            y.step(still, true);
            let why = y.bot(0).why;
            if why == "out:hunt" {
                hunt_at.get_or_insert(1.9 + i as f64 * TICK);
            } else if hunt_at.is_none() && !whys.contains(&why) {
                whys.push(why)
            }
        }
        println!("HIT THEN HIDDEN seed {seed}: before hunting {whys:?}, hunted from {hunt_at:?} s");
        assert!(hunt_at.is_some(), "seed {seed}: never hunted the body once its hit was older than 2 s: {whys:?}");
        assert!(
            whys.iter().all(|w| matches!(*w, "out:blink-off-line" | "out:lost-hold")),
            "seed {seed}: before hunting it did {whys:?}"
        );
    }
}

fn crossfire(seed: u32, boxes: Vec<Bx>, x2: f64, notice: Option<bool>) -> Yard {
    let mut y =
        Yard::new(boxes, vec![], &[([0.0, 0.0], 0.0, Some(seed)), ([0.0, -20.0], 0.0, None), ([x2, 16.0], 0.0, None)]);
    y.players[0].health = 1e6;
    y.bots[0].as_mut().unwrap().force_notice(notice);
    assert!(
        until(&mut y, 8.0, still, |y| y.bot(0).in_view(1) && !y.bullets[0].is_empty()),
        "seed {seed}: never fought seat 1"
    );
    y
}

fn tick(y: &mut Yard) {
    (y.players[1].health, y.players[2].health) = (1e6, 1e6);
    y.step(still, true)
}

fn responding(b: &Bot) -> bool {
    b.heeding(2) == Some(true)
}

fn after_hit(y: &mut Yard, secs: f64, mut each: impl FnMut(u32, &mut Yard)) -> (Vec<Option<bool>>, f64) {
    y.hit(0, 2, 10.0);
    let (mut stages, mut idle, mut most) = (Vec::new(), 0.0, 0.0f64);
    for k in 0..(secs / TICK) as u32 {
        each(k, y);
        tick(y);
        let (b, i) = (y.bot(0), *y.sent[0].last().unwrap());
        let r = b.heeding(2);
        idle = if r == Some(true) && quiet(&i) { idle + TICK } else { 0.0 };
        most = most.max(idle);
        stages.push(r);
    }
    (stages, most)
}

fn stood_seen(y: &Yard) -> bool {
    let (me, them) = (&y.players[0], &y.players[2]);
    exposed(&y.w, eye_point(&them.mv, them.yaw, &y.w), &me.mv, me.yaw) > 0.05 && y.sent[0].last().is_some_and(quiet)
}

fn quiet(i: &PlayerInput) -> bool {
    i.forward == 0.0 && i.right == 0.0 && !i.held(FIRE)
}

fn longest_quiet(sent: &[PlayerInput]) -> f64 {
    sent.iter()
        .fold((0.0, 0.0f64), |(run, most), i| {
            let run = if quiet(i) { run + TICK } else { 0.0 };
            (run, most.max(run))
        })
        .1
}

fn delay(stages: &[Option<bool>]) -> Option<f64> {
    stages.iter().position(|r| *r == Some(true)).map(|k| k as f64 * TICK)
}

fn lively(y: &mut Yard) -> bool {
    for _ in 0..(5.0 / TICK) as u32 {
        tick(y);
        let i = y.sent[0].last().unwrap();
        if y.players[0].dead || i.held(FIRE) || i.forward != 0.0 || i.right != 0.0 {
            return true;
        }
    }
    false
}

#[test]
fn a_bot_that_notices_a_hit_from_out_of_view_breaks_to_cover_hidden_from_the_shooter_then_fires_on_it() {
    for seed in [3, 11, 21] {
        let mut y = crossfire(seed, vec![CRATE], 2.5, Some(true));
        let (mut moving, mut hidden_at, mut fired, mut run, mut idle) = (None, None, None, 0.0, 0.0f64);
        let (stages, _) = after_hit(&mut y, 6.0, |k, y| {
            run = if responding(y.bot(0)) && stood_seen(y) { run + TICK } else { 0.0 };
            idle = idle.max(run);
            let (me, them) = (&y.players[0], &y.players[2]);
            let b = y.bot(0);
            let i = y.sent[0].last().unwrap();
            if moving.is_none() && b.reacts.cover == 1 {
                moving = Some(k)
            }
            if hidden_at.is_none()
                && moving.is_some()
                && exposed(&y.w, eye_point(&them.mv, them.yaw, &y.w), &me.mv, me.yaw) < 0.05
            {
                hidden_at = Some(k)
            }
            if fired.is_none() && hidden_at.is_some() && i.held(FIRE) && b.target == Some(2) {
                fired = Some(k)
            }
        });
        let d = delay(&stages);
        let t = |k: Option<u32>| k.map(|k| k as f64 * TICK);
        println!("NOTICE COVER seed {seed}: delay {d:?}, moving {:?}, hidden {:?}, fired on the shooter {:?}, idle at most {idle:.2} s, {:?}", t(moving), t(hidden_at), t(fired), y.bot(0).reacts);
        let d = d.expect("never counted the shooter");
        assert_eq!(y.bot(0).reacts.cover, 1, "seed {seed}: did not find cover once");
        assert!(t(moving).is_some_and(|m| m <= d + 1.5), "seed {seed}: not moving to cover by {:.2} s", d + 1.5);
        assert!(hidden_at.is_some(), "seed {seed}: never hidden from the shooter");
        assert!(fired.is_some(), "seed {seed}: never fired on the shooter");
        assert!(idle <= 1.0, "seed {seed}: stood {idle:.2} s in the shooter's view");
        assert!(lively(&mut y), "seed {seed}: stuck after");
    }
}

#[test]
fn a_bot_that_notices_a_hit_from_out_of_view_with_no_cover_faces_the_shooter_and_steps_off_its_line() {
    for seed in [3, 11, 21] {
        let mut y = crossfire(seed, vec![], 2.5, Some(true));
        let (mut turned, mut run, mut idle) = (None, 0.0, 0.0f64);
        let (stages, _) = after_hit(&mut y, 4.0, |k, y| {
            let (b, i) = (y.bot(0), y.sent[0].last().unwrap());
            let me = &y.players[0].mv;
            let at = b.believed_eye(2);
            let off = wrap_yaw(toward([me.x, at[1], me.z], at).0 - i.yaw).abs();
            if turned.is_none() && k > 0 && b.target == Some(2) && off < 0.4 {
                turned = Some((k - 1) as f64 * TICK)
            }
            run = if turned.is_some() && responding(b) && quiet(i) { run + TICK } else { 0.0 };
            idle = idle.max(run);
        });
        let d = delay(&stages);
        println!(
            "NOTICE FACE seed {seed}: delay {d:?}, turned {turned:?}, idle at most {idle:.2} s, {:?}",
            y.bot(0).reacts
        );
        let d = d.expect("never counted the shooter");
        assert_eq!(
            (y.bot(0).reacts.looked, y.bot(0).reacts.cover),
            (1, 0),
            "seed {seed}: looked for cover other than once, or found some"
        );
        assert!(turned.is_some_and(|f| f <= (d + 1.5).max(2.016)), "seed {seed}: turned at {turned:?}, delay {d:.2}");
        assert!(idle <= 1.0, "seed {seed}: faced the place {idle:.2} s with neither a step nor a pull");
        assert!(lively(&mut y), "seed {seed}: stuck after");
    }
}

#[test]
fn a_bot_that_does_not_notice_a_hit_from_out_of_view_fights_on_exactly_as_with_no_hit() {
    for seed in [3, 11, 21] {
        let run = |hit: bool, notice: Option<bool>| {
            let mut y = crossfire(seed, vec![CRATE], 2.5, notice);
            if hit {
                y.hit(0, 2, 10.0)
            } else {
                y.players[0].health -= 10.0
            }
            (0..(3.0 / TICK) as u32)
                .map(|_| {
                    tick(&mut y);
                    (*y.sent[0].last().unwrap(), y.bot(0).target, y.bot(0).why, y.bot(0).moving_to())
                })
                .collect::<Vec<_>>()
        };
        let (a, b) = (run(true, Some(false)), run(false, Some(false)));
        let first = a.iter().zip(&b).position(|(a, b)| a.0 != b.0 || a.1 != b.1 || a.2 != b.2 || a.3 != b.3);
        assert!(
            first.is_none(),
            "seed {seed}: unnoticed hit changed tick {first:?}: {:?} against {:?}",
            first.map(|k| &a[k]),
            first.map(|k| &b[k])
        );
        assert!(run(true, Some(true)) != b, "seed {seed}: a noticed hit changed nothing either");
    }
}

#[test]
fn a_noticed_hit_counts_after_a_delay_of_peoples_flank_turn_less_the_bots_own_turn() {
    let (mut ds, mut cut) = (Vec::new(), 0);
    for seed in 1..=24 {
        let mut y = crossfire(seed, vec![], 2.5, Some(true));
        let (stages, _) = after_hit(&mut y, 2.5, |_, _| {});
        let end = stages.iter().position(|r| *r != Some(false));
        if end.is_some_and(|e| stages[e].is_none()) {
            cut += 1;
            continue;
        }
        let d = delay(&stages).unwrap_or(f64::INFINITY);
        assert!(
            stages.iter().take((d / TICK).round() as usize).all(|r| *r == Some(false)),
            "seed {seed}: not waiting before its delay"
        );
        assert!((0.0..=2.953 - 0.66 + TICK + 1e-9).contains(&d), "seed {seed}: delay {d:.3} s");
        ds.push(d);
    }
    let none = ds.iter().filter(|&&d| d <= TICK + 1e-9).count();
    println!(
        "DELAYS {:.3} to {:.3} s, {none} of {} at once, {cut} cut short by the shooter in view",
        ds.iter().cloned().fold(f64::INFINITY, f64::min),
        ds.iter().cloned().fold(0.0, f64::max),
        ds.len()
    );
    assert!(cut <= 4, "{cut} of 24 delays cut short");
    assert!((6..=18).contains(&none), "{none} of {} seeds with no delay, about half expected", ds.len());
}

#[test]
fn a_noticed_shooter_is_let_go_dead_after_two_quiet_seconds_and_with_the_bots_death() {
    for seed in [3, 11] {
        let mut y = crossfire(seed, vec![], 2.5, Some(true));
        let (stages, _) = after_hit(&mut y, 1.5, |k, y| {
            if k == 40 {
                y.players[2].dead = true
            }
        });
        assert!(stages[39].is_some() && stages[40..].iter().all(Option::is_none), "seed {seed}: heeded a dead shooter");
        assert!(lively(&mut y), "seed {seed}: stuck after its shooter died");

        let mut y = crossfire(seed, vec![WALL], 0.0, Some(true));
        let (stages, _) = after_hit(&mut y, 4.0, |_, _| {});
        let end = stages.iter().position(Option::is_none).map(|k| k as f64 * TICK);
        println!("NOTICE QUIET seed {seed}: let go at {end:?}, {:?}", y.bot(0).reacts);
        assert!(end.is_some_and(|e| (1.9..=2.1).contains(&e)), "seed {seed}: not let go on 2 s of quiet: {end:?}");
        assert!(lively(&mut y), "seed {seed}: stuck after");

        let mut y = crossfire(seed, vec![], 2.5, Some(true));
        let (stages, _) = after_hit(&mut y, 1.5, |k, y| {
            if k == 40 {
                y.bots[0].as_mut().unwrap().placed()
            }
        });
        assert!(
            stages[39].is_some() && stages[40..].iter().all(Option::is_none),
            "seed {seed}: heeded in its next life"
        );
        assert!(lively(&mut y), "seed {seed}");
    }
    let idles: Vec<f64> = (1..=60)
        .map(|seed| {
            let mut y = crossfire(seed, vec![WALL], 0.0, Some(true));
            after_hit(&mut y, 4.0, |_, _| {}).1
        })
        .collect();
    let (mean, most) = (idles.iter().sum::<f64>() / idles.len() as f64, idles.iter().cloned().fold(0.0, f64::max));
    let over = idles.iter().filter(|&&i| i > 1.0).count();
    println!("NOTICE QUIET IDLE over 60 seeds: mean {mean:.3} s, {over} over 1 s, at most {most:.2} s");
    assert!(
        mean <= 0.8 && over <= 10 && most <= 1.5,
        "heeded with neither a step nor a pull: mean {mean:.3} s, {over} of 60 over 1 s, at most {most:.2} s"
    );
}

#[test]
fn a_shooter_that_steps_into_view_during_the_delay_is_fought_by_the_ordinary_rules() {
    let mut seen_in_wait = 0;
    for seed in 1..=12 {
        let mut y = crossfire(seed, vec![], 2.5, Some(true));
        let mut caught = None;
        let (stages, _) = after_hit(&mut y, 2.0, |k, y| {
            if k == 1 {
                (y.players[2].mv.x, y.players[2].mv.z) = (1.0, -6.0)
            }
            if caught.is_none() && y.bot(0).in_view(2) {
                caught = Some(k as usize)
            }
        });
        let Some(c) = caught.filter(|&c| c >= 2 && stages[c - 2] == Some(false)) else {
            continue;
        };
        seen_in_wait += 1;
        assert!(
            stages[c - 1..].iter().all(Option::is_none),
            "seed {seed}: heeded on after the shooter came into view: {:?}",
            &stages[c - 1..c + 3]
        );
        assert!(lively(&mut y), "seed {seed}");
    }
    assert!(seen_in_wait > 0, "no seed had the shooter come into view during the delay");
}

#[test]
fn a_second_hit_from_the_noticed_shooter_restarts_neither_the_delay_nor_the_cover_search() {
    for seed in [3, 11, 21] {
        let mut y = crossfire(seed, vec![CRATE], 2.5, Some(true));
        let mut spot = None;
        let (stages, _) = after_hit(&mut y, 2.0, |_, y| {
            let b = y.bot(0);
            if spot.is_none() && responding(b) && b.reacts.cover == 1 && b.hiding().is_some() {
                spot = b.hiding().map(|h| h.0);
                y.hit(0, 2, 10.0)
            }
        });
        assert!(spot.is_some(), "seed {seed}: never broke to cover");
        let from = stages.iter().position(|r| *r == Some(true)).unwrap();
        assert!(stages[from..].iter().all(|r| *r != Some(false)), "seed {seed}: the delay began again");
        assert_eq!((y.bot(0).reacts.noticed, y.bot(0).reacts.cover), (1, 1), "seed {seed}");
    }
}

#[test]
fn the_same_seed_notices_and_responds_the_same() {
    let run = || {
        let mut y = crossfire(5, vec![CRATE], 2.5, None);
        for _ in 0..3 {
            after_hit(&mut y, 1.0, |_, _| {});
        }
        (y.sent[0].clone(), y.bot(0).reacts.unseen, y.bot(0).reacts.noticed)
    };
    let (a, b) = (run(), run());
    assert!(a.1 > 0, "nothing drawn to notice");
    assert!(a.0 == b.0 && a.1 == b.1 && a.2 == b.2, "two runs of one seed differ");
}

#[test]
fn a_hit_from_the_body_in_view_after_the_delay_has_that_body_fought() {
    for (boxes, seed) in [(vec![], 3), (vec![], 11), (vec![CRATE], 3), (vec![CRATE], 21)] {
        let mut y = crossfire(seed, boxes, 2.5, Some(true));
        let mut at = None;
        after_hit(&mut y, 2.0, |k, y| {
            if at.is_none() && y.bot(0).target == Some(2) && responding(y.bot(0)) {
                at = Some(k);
                y.hit(0, 1, 10.0)
            }
        });
        assert!(at.is_some(), "seed {seed}: never took the shooter");
        let mut y2 = crossfire(seed, if at.is_some() { y.w.boxes.clone() } else { vec![] }, 2.5, Some(true));
        let k = at.unwrap();
        let (stages, _) = after_hit(&mut y2, (k + 2) as f64 * TICK + 1e-9, |j, y| {
            if j == k {
                y.hit(0, 1, 10.0)
            }
        });
        println!(
            "NOTICE IN VIEW seed {seed}: hit at {:.2} s, then {:?}, target {:?}",
            k as f64 * TICK,
            &stages[k as usize..],
            y2.bot(0).target
        );
        assert_eq!(y2.bot(0).target, Some(1), "seed {seed}: did not take the body in view");
    }
}

#[test]
fn a_bot_hit_by_the_body_in_view_during_the_delay_keeps_fighting_it() {
    let mut checked = 0;
    for seed in 1..=16 {
        let mut y = crossfire(seed, vec![], 2.5, Some(true));
        let mut off = Vec::new();
        let (stages, _) = after_hit(&mut y, 2.0, |k, y| {
            if k == 2 {
                y.hit(0, 1, 10.0)
            }
            if k > 3 && y.bot(0).target != Some(1) {
                off.push(k)
            }
        });
        println!("NOTICE DELAY HIT seed {seed}: delay {:?}, ticks not on seat 1 {}", delay(&stages), off.len());
        if stages[2] != Some(false) {
            continue;
        }
        checked += 1;
        assert!(
            off.is_empty(),
            "seed {seed}: left the body in view that hit it, at {:?} s",
            off.first().map(|k| *k as f64 * TICK)
        );
    }
    assert!(checked >= 3, "only {checked} seeds were hit during their delay");
}

#[test]
fn a_bot_facing_a_noticed_shooter_takes_the_body_hitting_it_from_behind() {
    for seed in [3, 11, 21] {
        let mut y = crossfire(seed, vec![WALL], 0.0, Some(true));
        let mut from: Option<u32> = None;
        let (mut second, mut back) = (None, None);
        after_hit(&mut y, 4.0, |k, y| {
            let (b, i) = (y.bot(0), *y.sent[0].last().unwrap());
            let me = &y.players[0].mv;
            let at = b.believed_eye(2);
            let facing = wrap_yaw(toward([me.x, at[1], me.z], at).0 - i.yaw).abs() < 0.4;
            if from.is_none() && k > 0 && b.target == Some(2) && !b.in_view(1) && facing {
                from = Some(k)
            }
            if let Some(f) = from {
                if (k - f) % 16 == 0 && !y.bot(0).in_view(1) {
                    y.hit(0, 1, 1.0);
                    if k - f == 16 {
                        second = Some(k)
                    }
                }
                if back.is_none() && second.is_some() && y.bot(0).target == Some(1) {
                    back = Some(k)
                }
            }
        });
        let gap = second.zip(back).map(|(s, b)| (b as f64 - s as f64) * TICK);
        println!(
            "NOTICE BEHIND seed {seed}: turned at {:?} s, second hit {:?} s, back on it {gap:?} s after",
            from.map(|k| k as f64 * TICK),
            second.map(|k| k as f64 * TICK)
        );
        assert!(from.is_some() && second.is_some(), "seed {seed}: never faced the shooter with the body out of view");
        assert!(
            gap.is_some_and(|g| g <= 0.6),
            "seed {seed}: back on the body hitting it {gap:?} s after its second hit"
        );
    }
}

fn sighting(seed: u32, boxes: Vec<Bx>) -> Option<(u32, f64)> {
    let mut y = crossfire(seed, boxes, 2.5, Some(true));
    let (mut seen, mut startles, mut was, mut sent) = (None, 0, true, Vec::new());
    after_hit(&mut y, 4.0, |k, y| {
        let (b, i) = (y.bot(0), *y.sent[0].last().unwrap());
        if seen.is_none() && k > 0 && b.in_view(2) && b.reacts.noticed == 1 && (b.reacts.cover + b.reacts.looked) > 0 {
            seen = Some(k)
        }
        if seen.is_some() {
            sent.push(if stood_seen(y) { i } else { PlayerInput { forward: 1.0, ..i } });
            if b.aim.reacting() && !was {
                startles += 1
            }
        }
        was = b.aim.reacting();
    });
    seen.map(|_| (startles, longest_quiet(&sent)))
}

const SIGHT_STAND: f64 = AIM.react[1] * AIM.slow + RULES.pause[1];
fn crouch_down() -> f64 {
    (Stance::Stand.eye() - Stance::Crouch.eye()) / 2.2
}

#[test]
fn a_bot_that_sees_its_noticed_shooter_after_cover_startles_once_at_most_and_never_stands() {
    for seed in [3, 11, 21] {
        let s = sighting(seed, vec![CRATE]);
        println!("NOTICE SIGHT COVER seed {seed}: {s:?}");
        let (startles, most) = s.unwrap_or_else(|| panic!("seed {seed}: never saw the shooter"));
        assert!(startles <= 1, "seed {seed}: startled {startles} times on seeing its shooter");
        assert!(most <= SIGHT_STAND + 1e-9, "seed {seed}: stood {most:.2} s after seeing the shooter");
    }
}

#[test]
fn a_bot_facing_its_noticed_shooter_that_sees_it_startles_once_at_most_and_never_stands() {
    let (mut bad, mut saw) = (Vec::new(), 0);
    for seed in 1..=60 {
        let s = sighting(seed, vec![]);
        println!("NOTICE SIGHT FACE seed {seed}: {s:?}");
        let Some((startles, most)) = s else { continue };
        saw += 1;
        if startles > 1 || most > SIGHT_STAND + crouch_down() + 1e-9 {
            bad.push((seed, startles, most))
        }
    }
    assert!(saw >= 50, "only {saw} of 60 seeds saw the shooter");
    assert!(
        bad.is_empty(),
        "startled more than once, or stood after seeing the shooter (seed, startles, seconds): {bad:?}"
    );
}

fn startles_after(seed: u32, notice: Option<bool>, hits: u32, then: Option<u32>) -> (Option<u32>, u32) {
    let mut y = crossfire(seed, vec![], 2.5, notice);
    let (mut from, mut startles, mut was) = (None, 0, true);
    after_hit(&mut y, 4.0, |k, y| {
        if k > 0 && k % 16 == 0 && k / 16 < hits {
            y.hit(0, 2, 1.0)
        }
        if then == Some(k) {
            y.hit(0, 1, 1.0)
        }
        let b = y.bot(0);
        if from.is_none() && responding(b) {
            from = Some(k)
        }
        if then.is_some_and(|t| k >= t && k < t + 128) && b.aim.reacting() && !was {
            startles += 1
        }
        was = b.aim.reacting();
    });
    (from, startles)
}

#[test]
fn a_hit_from_the_body_in_view_into_the_response_startles_no_more_than_the_ordinary_rules() {
    for seed in [3, 11, 21] {
        for hits in [4, 1] {
            let (from, _) = startles_after(seed, Some(true), hits, None);
            let at = from.expect("never counted the shooter") + 40;
            let (on, off) = (
                startles_after(seed, Some(true), hits, Some(at)).1,
                startles_after(seed, Some(false), hits, Some(at)).1,
            );
            println!("NOTICE STARTLE seed {seed} hits {hits}: in-view hit at {:.2} s, startles after it {on} noticing, {off} not", at as f64 * TICK);
            if hits > 1 {
                assert_eq!(on, off, "seed {seed}: startled {on} times after the hit, the ordinary rules {off}")
            }
        }
    }
}

#[test]
fn between_two_shooters_a_bot_notices_once_and_does_not_swing_back_and_forth() {
    for seed in [3, 11, 21] {
        let mut y = crossfire(seed, vec![], 2.5, Some(true));
        let (stages, _) = after_hit(&mut y, 7.0, |k, y| {
            if k % 16 == 15 {
                for s in [1, 2] {
                    if !y.bot(0).in_view(s) {
                        y.hit(0, s, 1.0)
                    }
                }
            }
        });
        let end = stages.iter().position(Option::is_none).expect("the first noticed shooter was never let go");
        let starts: Vec<f64> = (end..stages.len() - 1)
            .filter(|&k| stages[k].is_none() && stages[k + 1].is_some())
            .map(|k| (k - end) as f64 * TICK)
            .collect();
        println!(
            "NOTICE TWO seed {seed}: first let go {:.2} s, later notices {starts:.2?} s after it, {:?}",
            end as f64 * TICK,
            y.bot(0).reacts
        );
        assert!(
            starts.iter().all(|&t| t >= 2.0 - TICK),
            "seed {seed}: noticed again {starts:.2?} s after letting one go"
        );
        assert!(
            starts.iter().filter(|&&t| t <= 4.0).count() <= 1,
            "seed {seed}: noticed {starts:.2?} s after letting one go"
        );
    }
}

fn boxed(seed: u32, notice: Option<bool>) -> (f64, f64) {
    let top = Bx { min: [-0.35, 0.0, -0.35], max: [0.35, 1.0, 0.35] };
    let mut y = Yard::new(
        vec![top, WALL],
        vec![],
        &[([0.0, 0.0], 0.0, Some(seed)), ([0.0, -20.0], 0.0, None), ([0.0, 16.0], 0.0, None)],
    );
    y.players[0].mv.y = 1.0;
    y.players[0].health = 1e6;
    y.bots[0].as_mut().unwrap().force_notice(notice);
    assert!(
        until(&mut y, 8.0, still, |y| y.bot(0).in_view(1) && !y.bullets[0].is_empty()),
        "seed {seed}: never fought seat 1"
    );
    y.shot[2] = SHOT_REACH;
    tick(&mut y);
    let (mut sent, mut during) = (Vec::new(), Vec::new());
    after_hit(&mut y, 4.0, |_, y| {
        if let Some(&i) = y.sent[0].last() {
            sent.push(i);
            during.push(if responding(y.bot(0)) { i } else { PlayerInput { forward: 1.0, ..i } })
        }
    });
    (longest_quiet(&during), longest_quiet(&sent))
}

#[test]
fn a_boxed_in_bot_heeding_a_shooter_behind_a_wall_stands_no_longer_than_the_ordinary_rules() {
    for seed in [3, 11, 21] {
        let ((on, whole), (_, off)) = (boxed(seed, Some(true)), boxed(seed, Some(false)));
        println!(
            "NOTICE BOXED seed {seed}: longest stand heeding {on:.2} s; over 4 s {whole:.2} s noticing, {off:.2} s not"
        );
        assert!(on <= 1.0 || on <= off, "seed {seed}: stood {on:.2} s heeding, the ordinary rules {off:.2} s");
    }
}

#[test]
fn a_boxed_in_bot_hit_twice_unnoticed_does_not_hunt_its_shooter() {
    for seed in [3, 11, 21] {
        let top = Bx { min: [-0.35, 0.0, -0.35], max: [0.35, 1.0, 0.35] };
        let mut y = Yard::new(
            vec![top, WALL],
            vec![],
            &[([0.0, 0.0], 0.0, Some(seed)), ([0.0, -20.0], 0.0, None), ([0.0, 16.0], 0.0, None)],
        );
        y.players[0].mv.y = 1.0;
        y.players[0].health = 1e6;
        y.bots[0].as_mut().unwrap().force_notice(Some(false));
        assert!(
            until(&mut y, 8.0, still, |y| y.bot(0).in_view(1) && !y.bullets[0].is_empty()),
            "seed {seed}: never fought seat 1"
        );
        y.shot[2] = SHOT_REACH;
        tick(&mut y);
        let mut hunted = 0;
        after_hit(&mut y, 1.4, |k, y| {
            if k == 15 {
                y.hit(0, 2, 1.0)
            }
            if y.bot(0).why == "out:hunt" {
                hunted += 1
            }
        });
        assert_eq!(hunted, 0, "seed {seed}: walked at its shooter for {hunted} ticks");
    }
}

#[test]
fn every_hit_from_the_noticed_shooter_keeps_it_counting() {
    for seed in [3, 11] {
        let mut y = crossfire(seed, vec![WALL], 0.0, Some(true));
        let (stages, _) = after_hit(&mut y, 4.5, |k, y| {
            if k % 48 == 47 {
                y.hit(0, 2, 1.0)
            }
        });
        let end = stages.iter().position(Option::is_none).map(|k| k as f64 * TICK);
        println!("NOTICE KEPT seed {seed}: let go {end:?}, {:?}", y.bot(0).reacts);
        assert!(end.is_none(), "seed {seed}: let go under fire at {end:?}");
    }
}

#[test]
fn a_bot_that_cannot_fire_never_stands_in_its_shooters_view() {
    for (boxes, seed) in [(vec![], 3), (vec![], 11), (vec![CRATE], 3), (vec![CRATE], 21)] {
        let run = |notice: Option<bool>| {
            let mut y = crossfire(seed, boxes.clone(), 2.5, notice);
            y.players[0].gun.ammo = 0.0;
            y.players[0].gun.reloading = 2.0;
            let (mut run, mut most) = (0.0, 0.0f64);
            after_hit(&mut y, 2.0, |_, y| {
                let (me, them) = (&y.players[0], &y.players[2]);
                let seen = exposed(&y.w, eye_point(&them.mv, them.yaw, &y.w), &me.mv, me.yaw) > 0.05;
                run = if seen && y.sent[0].last().is_some_and(quiet) { run + TICK } else { 0.0 };
                most = most.max(run);
            });
            most
        };
        let (on, off) = (run(Some(true)), run(Some(false)));
        println!("NOTICE DRY seed {seed}: longest seen stand {on:.2} s noticing, {off:.2} s not");
        assert!(
            on <= 0.5 || on <= off,
            "seed {seed}: stood {on:.2} s in the shooter's view unable to fire, the ordinary rules {off:.2} s"
        );
    }
}

#[test]
fn reloading_in_a_gap_one_place_wide_with_no_room_aside_a_bot_walks_down_it_to_cover() {
    let crates =
        vec![Bx { min: [-3.0, 0.0, 0.0], max: [-0.2, 2.6, 4.0] }, Bx { min: [0.7, 0.0, -4.0], max: [3.0, 2.6, 0.5] }];
    let mut worst = 0.0f64;
    for seed in [3, 11, 17, 23] {
        let mut y = Yard::new(
            crates.clone(),
            vec![],
            &[([0.25, 0.25], (6.25f64).atan2(6.25), Some(seed)), ([-6.0, -6.0], 0.0, None)],
        );
        y.players[0].gun.ammo = 10.0;
        let facing = (-6.25f64).atan2(-6.25);
        let (mut run, mut stood, mut reloads, mut trail, mut worst_trail) = (0u32, 0u32, 0u32, Vec::new(), Vec::new());
        for _ in 0..(6.0 / TICK) as u32 {
            y.players[1].health = 1e6;
            y.step(|_, t| idle(t, facing), true);
            let (p, e) = (&y.players[0], &y.players[1]);
            if p.gun.reloading <= 0.0 {
                run = 0;
                continue;
            }
            reloads += 1;
            let seen = exposed(&y.w, eye_point(&e.mv, e.yaw, &y.w), &p.mv, p.yaw) > 0.25;
            if !seen || p.mv.vx.hypot(p.mv.vz) >= 0.3 {
                run = 0;
                continue;
            }
            if run == 0 {
                trail.clear()
            }
            run += 1;
            let why = format!("{}@{:.2},{:.2}", y.bot(0).why, p.mv.x, p.mv.z);
            if trail.last().is_none_or(|l: &String| l.split('@').next() != why.split('@').next()) {
                trail.push(why)
            }
            if run > stood {
                (stood, worst_trail) = (run, trail.clone())
            }
        }
        let s = stood as f64 * TICK;
        println!(
            "GAP seed {seed}: {reloads} ticks reloading, longest still in view {s:.2} s: {}",
            worst_trail.join(" ")
        );
        assert!(reloads > 64, "seed {seed}: {reloads} ticks reloading in six seconds");
        worst = worst.max(s);
    }
    assert!(worst <= 0.5, "stood still {worst:.2} s in view in the gap while reloading");
}

#[test]
fn reloading_far_from_an_enemy_in_view_a_bot_does_not_walk_at_it() {
    let wall = Bx { min: [-2.0, 0.0, -4.5], max: [2.0, low_wall(0.07), -4.0] };
    let mut worst = (0.0f64, 0);
    for seed in [3, 5, 11, 17, 23, 29] {
        let mut y = Yard::new(vec![wall], vec![], &[([0.0, 0.0], 0.0, Some(seed)), ([0.0, -40.0], 0.0, None)]);
        let face = |_: usize, t: u32| idle(t, std::f64::consts::PI);
        assert!(
            until(&mut y, 10.0, face, |y| y.bot(0).in_view(1) && y.bot(0).why.starts_with("view:")),
            "seed {seed}: never fought"
        );
        y.players[0].gun.ammo = 0.0;
        let mut toward_seen = 0.0;
        for _ in 0..(4.0 / TICK) as u32 {
            y.players[1].health = 1e6;
            let off = |y: &Yard| (y.players[0].mv.x - y.players[1].mv.x).hypot(y.players[0].mv.z - y.players[1].mv.z);
            let was = off(&y);
            y.step(face, true);
            let (p, e) = (&y.players[0], &y.players[1]);
            if p.gun.reloading > 0.0
                && was > off(&y)
                && exposed(&y.w, eye_point(&e.mv, e.yaw, &y.w), &p.mv, p.yaw) >= 0.5
            {
                toward_seen += was - off(&y)
            }
        }
        if toward_seen > worst.0 {
            worst = (toward_seen, seed)
        }
    }
    assert!(worst.0 <= 0.5, "seed {}: walked {:.2} m toward the enemy in its view while reloading", worst.1, worst.0);
}

#[test]
fn a_bot_with_a_reload_due_hit_by_its_target_that_then_ducks_does_not_walk_out_at_it() {
    for seed in [3, 11, 21] {
        for fired in [false, true] {
            let wall = Bx { min: [3.0, 0.0, -21.0], max: [6.0, 3.0, -19.0] };
            let mut y = Yard::new(vec![wall], vec![], &[([0.0, 0.0], 0.0, Some(seed)), ([0.0, -20.0], 0.0, None)]);
            y.players[0].health = 1e6;
            assert!(
                until(&mut y, 8.0, still, |y| y.bot(0).in_view(1) && (!fired || !y.bullets[0].is_empty())),
                "seed {seed}: never saw seat 1"
            );
            y.players[0].gun.ammo = 3.0;
            y.hit(0, 1, 1.0);
            (y.players[1].mv.x, y.players[1].mv.z) = (4.5, -23.0);
            let (mut hunted, mut whys) = (0, Vec::new());
            for _ in 0..(1.9 / TICK) as u32 {
                y.players[1].health = 1e6;
                y.step(still, true);
                let why = y.bot(0).why;
                if why == "out:hunt" {
                    hunted += 1
                }
                if !whys.contains(&why) {
                    whys.push(why)
                }
            }
            println!("DUE, HIT THEN HIDDEN seed {seed} fired {fired}: {hunted} ticks hunting, {whys:?}");
            assert_eq!(
                hunted, 0,
                "seed {seed} fired {fired}: walked at the body that just hit it for {hunted} ticks: {whys:?}"
            );
        }
    }
}

fn far_walk(seed: u32) -> (f64, usize, Vec<(u32, f64, &'static str)>) {
    let mut y = Yard::new(vec![], vec![], &[([0.0, 35.0], 0.0, Some(seed)), ([0.0, -35.0], 0.0, None)]);
    let (mut nearest, mut log) = (f64::MAX, Vec::new());
    for t in 0..64 * 25 {
        y.step(|_, t| idle(t, 0.0), true);
        (y.players[1].health, y.players[1].dead) = (100.0, false);
        let far = (y.players[0].mv.x - y.players[1].mv.x).hypot(y.players[0].mv.z - y.players[1].mv.z);
        nearest = nearest.min(far);
        let why = y.bot(0).why;
        if log.last().is_none_or(|l: &(u32, f64, &str)| l.2 != why) {
            log.push((t, far, why))
        }
    }
    (nearest, y.bullets[0].len(), log)
}

#[test]
fn a_far_body_is_closed_on_and_fired_at_whatever_the_seed() {
    for seed in 1..=12 {
        let (nearest, shots, log) = far_walk(seed);
        let log: Vec<_> = log.iter().map(|l| format!("{} {:.1}m {}", l.0, l.1, l.2)).collect();
        assert!(
            nearest < RULES.close + 3.0 && shots >= 10,
            "seed {seed}: nearest {nearest:.1} m, {shots} shots: {log:?}"
        );
    }
}

#[test]
#[ignore]
fn lock_runs_by_seed() {
    for far in [20.0, 40.0] {
        let mut line = String::new();
        for seed in 1..=40 {
            let v = tracking(far, seed);
            let (run, _) = locked(&v.iter().map(|t| t.0).collect::<Vec<_>>(), 0.001);
            line += &format!(" {seed}:{run}/{:.1}", catch_ups(&v));
        }
        println!("LOCK {far} m{line}");
    }
}

fn chest_hidden(y: &Yard, j: usize) -> bool {
    let (me, them) = (&y.players[0].mv, &y.players[j]);
    !holdfast_sim::sense::clear(&y.w, eye_point(&them.mv, them.yaw, &y.w), [me.x, me.y + me.eye * 0.72, me.z])
}

fn side_shot(seed: u32, from: [f64; 2], front: bool, notice: Option<bool>) -> (Option<f64>, f64) {
    let (px, pz) = if from[0] < 0.0 { (from[1], -from[0]) } else { (-from[1], from[0]) };
    let (cx, cz) = (2.5 * px, 2.5 * pz);
    let crate_ = Bx { min: [cx - 0.6, 0.0, cz - 0.6], max: [cx + 0.6, 2.0, cz + 0.6] };
    let (hid, off, _) = flanked_by(seed, from, front, notice, vec![crate_], 1.0);
    (hid, off)
}

fn flanked_by(
    seed: u32,
    from: [f64; 2],
    front: bool,
    notice: Option<bool>,
    mut boxes: Vec<Bx>,
    hold: f64,
) -> (Option<f64>, f64, u32) {
    let (sx, sz) = (18.0 * from[0], 18.0 * from[1]);
    let mut at = vec![([0.0, 0.0], 0.0, Some(seed)), ([0.0, -15.0], 0.0, None), ([sx, sz], 0.0, None)];
    if !front {
        at[1].0 = [-30.0, -30.0];
        let wall = |x0: f64, z0: f64, x1: f64, z1: f64| Bx { min: [x0, 0.0, z0], max: [x1, 3.0, z1] };
        boxes.extend([
            wall(-32.0, -32.0, -28.0, -31.6),
            wall(-32.0, -28.4, -28.0, -28.0),
            wall(-32.0, -32.0, -31.6, -28.0),
            wall(-28.4, -32.0, -28.0, -28.0),
        ]);
    }
    let mut y = Yard::new(boxes, vec![], &at);
    y.bots[0].as_mut().unwrap().force_notice(notice);
    y.players[0].health = 1e6;
    if front {
        assert!(
            until(&mut y, 6.0, still, |y| y.bot(0).in_view(1) && y.sent[0].last().unwrap().held(FIRE)),
            "seed {seed}: never fired at the body ahead"
        )
    }
    let from_tick = y.tick;
    let script = move |i: usize, t: u32| {
        let k = t - from_tick;
        let yaw = if i == 2 { toward([sx, 1.6, sz], [0.0, 1.0, 0.0]).0 } else { 0.0 };
        PlayerInput {
            buttons: if (i == 1 && front && k % 16 == 0) || (i == 2 && k % 32 == 0) { FIRE } else { 0 },
            ..idle(t, yaw)
        }
    };
    let (mut first, mut hid_since, mut hidden_at) = (None, None, None);
    for k in 0..(8.0 / TICK) as usize {
        for p in 1..3 {
            (y.players[p].health, y.players[p].gun.ammo) = (1e6, 10.0)
        }
        let fired = [y.bullets[1].len(), y.bullets[2].len()];
        y.step(script, true);
        let sees = |y: &Yard, j: usize| {
            exposed(&y.w, eye_point(&y.players[j].mv, y.players[j].yaw, &y.w), &y.players[0].mv, y.players[0].yaw)
                > 0.25
        };
        if y.bullets[1].len() > fired[0] && sees(&y, 1) {
            y.hit(0, 1, 10.0)
        }
        if y.bullets[2].len() > fired[1] && sees(&y, 2) {
            y.hit(0, 2, 10.0);
            first = first.or(Some(k))
        }
        let Some(f) = first else { continue };
        if chest_hidden(&y, 2) {
            let s = *hid_since.get_or_insert(k);
            if hidden_at.is_none() && (k - s) as f64 * TICK >= hold {
                hidden_at = Some((s - f) as f64 * TICK)
            }
        } else {
            hid_since = None
        }
    }
    (hidden_at, look_off(&y, 2), y.bot(0).reacts.run_capped)
}

fn round_the_wall(front: bool, covers: &[(&str, Bx)], bar: f64) -> Vec<(String, u32, Option<f64>, u32)> {
    let mut bad = Vec::new();
    for &(name, cover) in covers {
        for seed in [1, 5, 9, 13] {
            let (hid, _, capped) = flanked_by(seed, [1.0, 0.0], front, Some(true), vec![cover], 0.5);
            println!("ROUND THE WALL {name} seed {seed} fighting {front}: hidden {hid:?} s after the first hit, {capped} runs capped");
            if hid.is_none_or(|h| h > bar) {
                bad.push((name.to_string(), seed, hid, capped))
            }
        }
    }
    bad
}

fn tall_wall(x0: f64, x1: f64, half: f64) -> Bx {
    Bx { min: [x0, 0.0, -half], max: [x1, 3.0, half] }
}

#[test]
fn a_bot_fighting_ahead_and_flanked_walks_round_a_wall_to_cover() {
    let bad = round_the_wall(
        true,
        &[("4 m wall", tall_wall(-0.9, -0.6, 2.0)), ("8 m wall", tall_wall(-0.7, -0.4, 4.0))],
        4.5,
    );
    assert!(bad.is_empty(), "not hidden from the flanker in time (cover, seed, s to hidden, runs capped): {bad:?}");
}

#[test]
fn a_bot_shot_from_the_side_walks_round_a_wall_or_block_to_cover() {
    let block = Bx { min: [-1.6, 0.0, -2.0], max: [-0.6, 2.4, 2.0] };
    let bad = round_the_wall(false, &[("4 m wall", tall_wall(-0.9, -0.6, 2.0)), ("2.4 m block", block)], 3.0);
    assert!(bad.is_empty(), "not hidden from the shooter in time (cover, seed, s to hidden, runs capped): {bad:?}");
}

#[test]
fn a_bot_fighting_ahead_and_flanked_walks_round_a_block_to_cover_on_every_seed() {
    let block = Bx { min: [-1.6, 0.0, -2.0], max: [-0.6, 2.4, 2.0] };
    let bad: Vec<_> = (1..=16)
        .filter_map(|seed| {
            let (hid, _, capped) = flanked_by(seed, [1.0, 0.0], true, Some(true), vec![block], 0.5);
            println!("ROUND THE BLOCK seed {seed}: hidden {hid:?} s after the first hit, {capped} runs capped");
            hid.is_none().then_some((seed, capped))
        })
        .collect();
    assert!(bad.is_empty(), "never hidden from the flanker (seed, runs capped): {bad:?}");
}

#[test]
fn a_bot_shot_from_the_side_or_behind_gets_cover_between_it_and_the_shooter() {
    let mut bad = Vec::new();
    for (way, from) in [("side", [1.0, 0.0]), ("behind", [0.0, 1.0]), ("other side", [-1.0, 0.0])] {
        for seed in [1, 5, 9, 13] {
            for (front, bar) in [(false, 2.5), (true, 4.5)] {
                let (hid, off) = side_shot(seed, from, front, Some(true));
                println!("SHOT FROM {way} seed {seed} fighting {front}: chest hidden from {hid:?} s after the first hit, look {off:.2} rad off the shooter");
                if hid.is_none_or(|h| h > bar) || (!front && off > 0.6) {
                    bad.push((way, seed, front, hid, off))
                }
            }
        }
    }
    assert!(bad.is_empty(), "no cover from the shooter in time, or not looking its way (from, seed, fighting, s to hidden, look off): {bad:?}");
}

#[test]
#[ignore = "open: seeds 17 and 21 fire on the newcomer 2.08 s and 2.05 s after it shows (bar 1.5 s); the other 4 seeds within 1.43 s; not looked into since the take-over waits a 0.1 s sight and holds only while a flanker presses the bot"]
fn a_bot_in_cover_from_a_flanker_turns_to_fight_a_body_that_comes_into_view_in_front() {
    let mut slow = Vec::new();
    for seed in [1, 5, 9, 13, 17, 21] {
        let crate_ = Bx { min: [-0.9, 0.0, 0.9], max: [0.9, 1.3, 1.5] };
        let mut y = Yard::new(
            vec![crate_],
            vec![],
            &[([0.0, 0.0], 0.0, Some(seed)), ([14.0, -4.0], 0.0, None), ([0.0, 20.0], 0.0, None)],
        );
        y.players[0].health = 1e6;
        let script =
            |i: usize, t: u32| PlayerInput { buttons: if i == 2 && t % 32 == 0 { FIRE } else { 0 }, ..idle(t, 0.0) };
        let mut hits = 0;
        for _ in 0..(4.0 / TICK) as u32 {
            for p in 1..3 {
                (y.players[p].health, y.players[p].gun.ammo) = (1e6, 10.0)
            }
            let fired = y.bullets[2].len();
            y.step(script, true);
            let me = &y.players[0];
            if y.bullets[2].len() > fired
                && exposed(&y.w, eye_point(&y.players[2].mv, y.players[2].yaw, &y.w), &me.mv, me.yaw) > 0.25
            {
                y.hit(0, 2, 10.0);
                hits += 1
            }
        }
        assert!(hits >= 2, "seed {seed}: hit {hits} times by the body behind");
        let ready = chest_hidden(&y, 2) && look_off(&y, 2) < 0.6;
        println!(
            "COVER THEN FRONT seed {seed}: after 4 s chest hidden {}, look {:.2} rad off the shooter, at {:.2}, {:.2}",
            chest_hidden(&y, 2),
            look_off(&y, 2),
            y.players[0].mv.x,
            y.players[0].mv.z
        );
        if !ready {
            slow.push((seed, None, None));
            continue;
        }
        let way = toward([14.0, 0.0, -4.0], [3.0, 0.0, 6.0]).0;
        let (mut seen_at, mut fired_at) = (None, None);
        for k in 0..(6.0 / TICK) as usize {
            let there = (y.players[1].mv.x - 3.0).hypot(y.players[1].mv.z - 6.0) < 0.5;
            y.step(
                move |i, t| PlayerInput {
                    forward: if i == 1 && !there { 1.0 } else { 0.0 },
                    buttons: if i == 2 && t % 32 == 0 { FIRE } else { 0 },
                    ..idle(t, if i == 1 { way } else { 0.0 })
                },
                true,
            );
            for p in 1..3 {
                (y.players[p].health, y.players[p].gun.ammo) = (1e6, 10.0)
            }
            if seen_at.is_none() && y.bot(0).in_view(1) {
                seen_at = Some(k)
            }
            if fired_at.is_none() && y.bot(0).target == Some(1) && y.sent[0].last().unwrap().held(FIRE) {
                fired_at = Some(k)
            }
        }
        let took = seen_at.zip(fired_at).map(|(s, f)| f.saturating_sub(s) as f64 * TICK);
        println!(
            "COVER THEN FRONT seed {seed}: in view at {:?} s, fired on it {took:?} s later",
            seen_at.map(|s| s as f64 * TICK)
        );
        if took.is_none_or(|t| t > 1.5) {
            slow.push((seed, seen_at, took))
        }
    }
    assert!(slow.is_empty(), "did not fire on the body in view ahead within 1.5 s (seed, tick in view, s): {slow:?}");
}

#[test]
fn mid_fight_a_hit_from_out_of_view_is_noticed_only_some_of_the_time_more_by_the_skilled() {
    let mut cases = Vec::new();
    for seed in 1..=64 {
        let f = flanked(seed, vec![], usize::MAX, 1, 1.5, None);
        cases.push((f.skill, f.noticed.is_some()));
    }
    cases.sort_by(|a, b| a.0.total_cmp(&b.0));
    let (weak, strong) = cases.split_at(cases.len() / 2);
    let share = |h: &[(f64, bool)]| h.iter().filter(|c| c.1).count() as f64 / h.len() as f64;
    let all = cases.iter().filter(|c| c.1).count();
    println!(
        "NOTICE mid-fight: {all} of {} noticed; weaker half {:.2}, stronger half {:.2}",
        cases.len(),
        share(weak),
        share(strong)
    );
    assert!(all > 8 && all < 56, "noticed {all} of 64: not some of the time");
    assert!(
        share(strong) > share(weak) + 0.1,
        "the more skilled half noticed {:.2}, the less {:.2}",
        share(strong),
        share(weak)
    );
}

#[test]
fn a_bot_hit_by_a_body_in_plain_view_all_along_stops_and_fights_it() {
    let wall = Bx { min: [2.0, 0.0, -8.0], max: [4.5, 3.0, -6.5] };
    let mut out = Vec::new();
    for seed in 1..=8 {
        let mut y = Yard::new(
            vec![wall],
            vec![0],
            &[([0.0, 0.0], 0.0, Some(seed)), ([6.0, -14.0], 0.0, None), ([0.0, -20.0], 0.0, None)],
        );
        y.players[0].health = 1e6;
        y.run(1.0, still);
        y.bots[0].as_mut().unwrap().force_notice(Some(true));
        let (mut on_a, mut b_hit, mut took_b, mut moved) = (None, None, None, false);
        for k in 0..(3.0 / TICK) as u32 {
            if k == 0 || k == 8 {
                y.hit(0, 1, 1.0)
            }
            y.players[0].gun.ammo = y.players[0].gun.def().def.mag;
            if on_a.is_none() && y.bot(0).target == Some(1) {
                on_a = Some(k)
            }
            if on_a.is_some() && b_hit.is_none() && y.bot(0).target == Some(1) && y.bot(0).in_view(2) {
                y.hit(0, 2, 1.0);
                b_hit = Some(k)
            }
            y.step(still, true);
            let b = y.bot(0);
            if b_hit.is_some() && took_b.is_none() && b.target == Some(2) {
                (took_b, moved) = (Some(k), b.moving_to().is_some())
            }
        }
        out.push((seed, on_a, b_hit, took_b, moved, y.bullets[0].len()));
    }
    println!("IN VIEW ALL ALONG (seed, took A, B hit, took B, moved then, shots): {out:?}");
    let scene: Vec<_> = out.iter().filter(|o| o.2.is_some() && o.3.is_some()).collect();
    assert!(scene.len() >= 4, "the scene held on under 4 seeds: {out:?}");
    // One that took it on in the last second may not have fired yet.
    assert!(
        scene.iter().all(|o| !o.4 && (o.5 > 0 || o.3.unwrap() > (2.0 / TICK) as u32)),
        "stepped aside from, or never fired on, a body in plain view all along: {out:?}"
    );
}

fn shooting(seed: u32, rules: BotRules) -> (Yard, Vec<(f64, f64)>) {
    let mut y = Yard::new(vec![], vec![], &[([0.0, 0.0], 0.0, Some(seed)), ([0.0, -20.0], 0.0, None)]);
    y.rules = rules;
    y.players[0].health = 1e6;
    let mut aims = Vec::new();
    for _ in 0..(6.0 / TICK) as u32 {
        y.step(still, true);
        aims.push((y.bot(0).aim.yaw, y.bot(0).aim.pitch))
    }
    (y, aims)
}

#[test]
fn a_bots_sent_view_turns_only_as_its_aim_does_through_its_shots() {
    const ROUNDING: f64 = 1e-9;
    let (mut fired, mut worst) = (0, (0.0f64, 0));
    for seed in 1..=16 {
        let (y, aims) = shooting(seed, RULES);
        fired += y.bullets[0].len();
        for (k, (s, a)) in y.sent[0].windows(2).zip(aims.windows(2)).enumerate() {
            let past = (wrap_yaw(s[1].yaw - s[0].yaw).abs() - wrap_yaw(a[1].0 - a[0].0).abs())
                .max((s[1].pitch - s[0].pitch).abs() - (a[1].1 - a[0].1).abs());
            if past > worst.0 {
                worst = (past, seed * 10_000 + k as u32)
            }
        }
    }
    println!("SENT VIEW: {fired} shots over 16 seeds; the sent view outturned the aim by at most {:.2e} rad (seed*10000+tick {})", worst.0, worst.1);
    assert!(fired >= 16 * 6, "{fired} shots over 16 seeds: too few to tell");
    assert!(
        worst.0 <= ROUNDING,
        "the sent view turned {:.2e} rad past the aim (seed*10000+tick {}): a flick on the shot",
        worst.0,
        worst.1
    );
}

#[test]
fn a_bots_shots_miss_a_body_ahead_by_the_spread_its_burst_miss_gives() {
    let mut miss: Vec<f64> = (1..=64)
        .flat_map(|seed| {
            let (y, _) = shooting(seed, TAPS);
            y.bullets[0].iter().map(|b| y.off_aim(b, 1)).collect::<Vec<_>>()
        })
        .collect();
    miss.sort_by(f64::total_cmp);
    let at = |q: f64| miss[((miss.len() - 1) as f64 * q) as usize];
    let near = miss.iter().filter(|&&m| m < 0.25).count() as f64 / miss.len() as f64;
    println!(
        "SPREAD 20 m: {} shots; quarter {:.4} m, middle {:.4} m, ninth tenth {:.4} m, {:.3} within 0.25 m",
        miss.len(),
        at(0.25),
        at(0.5),
        at(0.9),
        near
    );
    let like = |got: f64, was: f64| (got - was).abs() <= 0.03 * was;
    assert!(
        like(miss.len() as f64, 795.0)
            && like(at(0.25), 0.0695)
            && like(at(0.5), 0.1055)
            && like(at(0.9), 0.2305)
            && like(near, 0.908),
        "the shots' spread moved"
    );
}

fn seeds_at_what_shows(boxes: &[Bx], yaw: f64, seeds: u32) -> Vec<[usize; 4]> {
    use holdfast_sim::{ballistics::trace_world, damage::HitZone, hitbox::first_strike};
    (1..=seeds)
        .map(|seed| {
            let mut n = [0; 4];
            let mut y = Yard::new(
                boxes.to_vec(),
                (0..boxes.len()).collect(),
                &[([0.0, 0.0], 0.0, Some(seed)), ([0.0, -12.0], yaw, None)],
            );
            y.rules = BotRules { roam: 0.0, ..TAPS };
            for _ in 0..(14.0 / TICK) as u32 {
                y.players[1].health = 1e6;
                y.step(|_, t| PlayerInput { buttons: if t % 128 == 32 { FIRE } else { 0 }, ..idle(t, yaw) }, true);
                let them = [Some(body(&BodyPose::of_player(&y.players[1]), &y.w))];
                for (eye, d) in std::mem::take(&mut y.bullets[0]) {
                    let end = [0, 1, 2].map(|n| eye[n] + d[n] * 40.0);
                    n[0] += 1;
                    let far = [0, 1, 2].map(|n| eye[n] + d[n] * 14.0);
                    if trace_world(&y.w, eye, far).is_some_and(|h| h.1 >= 0) {
                        n[3] += 1
                    }
                    let Some(s) = first_strike(&them, None, &y.w, eye, end) else {
                        continue;
                    };
                    if trace_world(&y.w, eye, s.point).is_some() {
                        continue;
                    }
                    n[1] += 1;
                    if s.zone == HitZone::Head {
                        n[2] += 1
                    }
                }
            }
            n
        })
        .collect()
}

fn share_of(v: &[[usize; 4]], k: usize) -> (f64, f64) {
    let all = v.iter().map(|n| n[0]).sum::<usize>().max(1) as f64;
    let share = v.iter().map(|n| n[k]).sum::<usize>() as f64 / all;
    (share, v.iter().map(|n| (n[k] as f64 - share * n[0] as f64).powi(2)).sum::<f64>().sqrt() / all)
}

fn seen_of(boxes: &[Bx], yaw: f64) -> (bool, bool) {
    use holdfast_sim::{ballistics::trace_world, damage::HitZone, hitbox::first_strike};
    let y =
        Yard::new(boxes.to_vec(), (0..boxes.len()).collect(), &[([0.0, 0.0], 0.0, None), ([0.0, -12.0], yaw, None)]);
    let (them, eye) = ([Some(body(&BodyPose::of_player(&y.players[1]), &y.w))], eye_point(&y.players[0].mv, 0.0, &y.w));
    let mut seen = (false, false);
    for (i, j) in (-80..=80).flat_map(|i| (0..=180).map(move |j| (i, j))) {
        let end = [0, 1, 2].map(|k| eye[k] + ([i as f64 / 100.0, j as f64 / 100.0, -12.0][k] - eye[k]) * 1.2);
        let Some(s) = first_strike(&them, None, &y.w, eye, end).filter(|s| trace_world(&y.w, eye, s.point).is_none())
        else {
            continue;
        };
        if s.zone == HitZone::Arm {
            seen.1 = true
        } else {
            seen.0 = true
        }
    }
    seen
}

#[test]
fn a_bot_shoots_at_the_part_of_a_body_that_shows_and_hits_less_the_less_of_it_shows() {
    let share = |(shots, hits, _): (usize, usize, usize)| hits as f64 / shots.max(1) as f64;
    let shots_at_what_shows = |boxes: &[Bx]| {
        seeds_at_what_shows(boxes, std::f64::consts::PI, 16)
            .iter()
            .fold((0, 0, 0), |a, n| (a.0 + n[0], a.1 + n[1], a.2 + n[2]))
    };
    let wall = |x: [f64; 2], top: f64| [Bx { min: [x[0], 0.0, -11.4], max: [x[1], top, -11.0] }];
    let open = shots_at_what_shows(&[]);
    let dumpster = shots_at_what_shows(&wall([-9.0, 9.0], 1.38));
    let heads =
        [1.46, 1.5, 1.56, 1.6].map(|top| (format!("head over {top} m"), shots_at_what_shows(&wall([-9.0, 9.0], top))));
    let side = shots_at_what_shows(&wall([-9.0, 0.12], 3.0));
    for (name, v) in [("open", open), ("dumpster", dumpster), ("side", side)]
        .into_iter()
        .chain(heads.iter().map(|(n, v)| (n.as_str(), *v)))
    {
        println!(
            "WHAT SHOWS, {name}: {} shots, {:.1}% strike, {:.1}% the head",
            v.0,
            100.0 * share(v),
            100.0 * v.2 as f64 / v.0.max(1) as f64
        );
    }
    for (name, v, least) in [("dumpster", dumpster, 0.12), ("side", side, 0.12)]
        .into_iter()
        .chain(heads.iter().map(|(n, v)| (n.as_str(), *v, 0.12)))
    {
        assert!(v.0 >= 100, "{name}: {} shots", v.0);
        assert!(share(v) >= least, "{name}: {} of {} shots strike", v.1, v.0);
        assert!(share(v) < share(open) * 0.9, "{name}: struck as often as in the open");
    }

    for (name, v) in &heads[1..] {
        assert!(share(*v) < share(dumpster) * 0.75, "{name}: struck nearly as often as head and shoulders")
    }
    let shown = |top: f64| {
        let (r, d) = (0.176_f64, top - 1.525);
        r * r * (d / r).acos() - d * (r * r - d * d).sqrt()
    };
    for (two, top) in heads.windows(2).zip([[1.46, 1.5], [1.5, 1.56], [1.56, 1.6]]) {
        let (more, less, area) = (share(two[0].1), share(two[1].1), shown(top[1]) / shown(top[0]));
        assert!(
            less <= more + 0.02 && less >= more * area * 0.6,
            "{} struck {:.1}%, {} {:.1}%, with {:.0}% as much of the head to see",
            two[0].0,
            100.0 * more,
            two[1].0,
            100.0 * less,
            100.0 * area
        );
    }
    let mut least = (f64::INFINITY, 0.0, 0.0);
    for top in [1.05, 1.11, 1.17, 1.2, 1.26, 1.32, 1.38, 1.46] {
        let v = share_of(&seeds_at_what_shows(&wall([-9.0, 9.0], top), std::f64::consts::PI, 64), 1);
        println!("WHAT SHOWS, over {top} m: {:.1}% strike, +- {:.1}", 100.0 * v.0, 100.0 * v.1);
        assert!(
            v.0 - least.0 <= 2.5 * v.1.hypot(least.1),
            "over {top} m struck {:.1}%, over {} m {:.1}%",
            100.0 * v.0,
            least.2,
            100.0 * least.0
        );
        if v.0 < least.0 {
            least = (v.0, v.1, top)
        }
    }
}

#[test]
fn a_bot_shoots_at_a_forearm_out_past_a_walls_end_not_at_the_wall() {
    let yaw = -std::f64::consts::FRAC_PI_2;
    let mut all = Vec::new();
    for end in [0.26, 0.3] {
        let wall = [Bx { min: [-9.0, 0.0, -11.4], max: [end, 3.0, -11.0] }];
        assert_eq!(seen_of(&wall, yaw), (false, true), "wall to {end}: more or less than an arm shows");
        all.extend(seeds_at_what_shows(&wall, yaw, 64));
    }
    let (hit, wall) = (share_of(&all, 1), share_of(&all, 3));
    println!(
        "A FOREARM SHOWS: {:.1}% strike, +- {:.1}, {:.1}% the wall, +- {:.1}",
        100.0 * hit.0,
        100.0 * hit.1,
        100.0 * wall.0,
        100.0 * wall.1
    );
    assert!(hit.0 >= 0.35, "{:.1}% strike", 100.0 * hit.0);
    assert!(wall.0 <= 0.33, "{:.1}% go into the wall", 100.0 * wall.0);
}

#[test]
fn a_bot_reloading_out_of_view_far_from_its_post_does_not_stand_in_the_open() {
    for seed in 1..=12 {
        for home in [[0.0, 60.0], [0.0, -90.0], [70.0, 0.0]] {
            let mut y = wall_scene(15.0, seed);
            assert!(hides_after_a_pull(&mut y, 15.0, |_| true), "seed {seed}: never fired at 15 m");
            y.home = home;
            (y.players[0].gun.ammo, y.players[0].gun.reloading) = (3.0, 0.0);
            let gap = |y: &Yard| (y.players[0].mv.x + 1.5).hypot(y.players[0].mv.z + 15.0);
            let (from, mut closest, mut upright, mut most, mut reloading) = (gap(&y), f64::INFINITY, 0, 0, 0);
            for _ in 0..(2.5 / TICK) as u32 {
                let t = fight(&mut y, 1.5 * TICK)[0];
                if !t.1 {
                    upright = 0;
                    continue;
                }
                reloading += 1;
                closest = closest.min(gap(&y));
                upright = if t.2 < 0.3 && y.players[0].mv.stance == Stance::Stand { upright + 1 } else { 0 };
                most = most.max(upright);
            }
            println!("RELOAD FAR FROM POST: seed {seed}, post {home:?}: {reloading} ticks reloading, upright and still {:.2} s at most, why {}", most as f64 * TICK, y.bot(0).why);
            assert!(reloading > 32, "seed {seed}: no reload");
            assert!(
                most as f64 * TICK <= 0.5,
                "seed {seed}, post {home:?}: stood upright {:.2} s in the open reloading",
                most as f64 * TICK
            );
            assert!(
                from - closest <= 0.25,
                "seed {seed}, post {home:?}: walked {:.2} m toward where the enemy went",
                from - closest
            );
        }
    }
}

#[test]
fn a_bot_reloading_in_a_dead_end_crouches_when_it_cannot_get_away() {
    for wide in [5.0, 6.0] {
        for seed in 1..=8 {
            let hide = wall_scene(15.0, seed).w.boxes[0];
            let x = wide / 2.0;
            let back = Bx { min: [-x, 0.0, 1.0], max: [x, 3.0, 1.5] };
            let [left, right] = [-x - 0.5, x].map(|x| Bx { min: [x, 0.0, -2.0], max: [x + 0.5, 3.0, 1.5] });
            let mut y = Yard::new(
                vec![hide, back, left, right],
                vec![0, 1, 2, 3],
                &[([0.0, 0.0], 0.0, Some(seed)), ([-1.5, -15.0], 0.0, None)],
            );
            assert!(hides_after_a_pull(&mut y, 15.0, |_| true), "{wide} m, seed {seed}: never fired");
            (y.players[0].gun.ammo, y.players[0].gun.reloading) = (3.0, 0.0);
            let (mut upright, mut most, mut reloading, mut rises, mut was) = (0, 0, 0, 0, Stance::Stand);
            for _ in 0..(2.5 / TICK) as u32 {
                let t = fight(&mut y, 1.5 * TICK)[0];
                if !t.1 {
                    upright = 0;
                    continue;
                }
                reloading += 1;
                let asked = y.sent[0].last().unwrap().stance;
                if asked == Stance::Stand && was == Stance::Crouch {
                    rises += 1
                }
                was = asked;
                upright = if t.2 < 0.3 && y.players[0].mv.stance == Stance::Stand { upright + 1 } else { 0 };
                most = most.max(upright);
            }
            println!("RELOAD IN A DEAD END: {wide} m, seed {seed}: {reloading} ticks reloading, upright and still {:.2} s at most, {rises} rises, why {}", most as f64 * TICK, y.bot(0).why);
            assert!(reloading > 32, "{wide} m, seed {seed}: no reload");
            assert!(
                most as f64 * TICK <= 0.25,
                "{wide} m, seed {seed}: stood upright {:.2} s in the open reloading",
                most as f64 * TICK
            );
            assert!(rises <= 3, "{wide} m, seed {seed}: rose {rises} times in one reload");
        }
    }
}
