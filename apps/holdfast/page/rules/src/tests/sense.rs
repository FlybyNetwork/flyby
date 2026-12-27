use holdfast_sim::movement::{spawn, Bx, MoveState, Stance, World, TICK};
use holdfast_sim::sense::{clear, exposed, look, Seen, SENSE};
use holdfast_sim::terrain::{test_hills, Grid, TerrainSpec};

fn open() -> World {
    World { boxes: vec![], floor: 0.0, terrain: None, ..Default::default() }
}
fn bx(min: [f64; 3], max: [f64; 3]) -> Bx {
    Bx { min, max }
}
fn world(boxes: Vec<Bx>) -> World {
    World { boxes, floor: 0.0, terrain: None, ..Default::default() }
}
const EYE: [f64; 3] = [0.0, 1.62, 0.0];
fn notices(w: &World, body: &MoveState, yaw: f64, quickness: f64) -> Option<f64> {
    let mut s = Seen::default();
    (1..=640)
        .find(|_| {
            look(&mut s, w, EYE, yaw, 0.0, body, 0.0, &Default::default(), &SENSE, quickness, TICK);
            s.known
        })
        .map(|t| f64::from(t) * TICK)
}

#[test]
fn nothing_is_seen_at_once_and_far_or_at_the_edge_takes_longer() {
    let w = open();
    let (near, far) = (
        notices(&w, &spawn(0.0, 0.0, -10.0), 0.0, 1.0).unwrap(),
        notices(&w, &spawn(0.0, 0.0, -300.0), 0.0, 1.0).unwrap(),
    );
    assert!(near >= 0.2 && near < 0.35 && far > 1.2 && far < 1.7, "near {near} s, far {far} s");
    let edge = notices(&w, &spawn(0.0, 0.0, -10.0), 0.9, 1.0).unwrap();
    assert!(edge > near * 3.0, "at the edge of the view {edge} s");
    assert_eq!(notices(&w, &spawn(0.0, 0.0, -10.0), 1.2, 1.0), None, "outside the view");
    assert_eq!(notices(&w, &spawn(0.0, 0.0, 10.0), 0.0, 1.0), None, "behind");
    assert_eq!(notices(&w, &spawn(0.0, 0.0, -400.0), 0.0, 1.0), None, "too far");
    let slow = notices(&w, &spawn(0.0, 0.0, -10.0), 0.0, 0.5).unwrap();
    assert!((slow / near - 2.0).abs() < 0.2, "half as quick: {slow} s against {near} s");
}

#[test]
fn a_body_running_at_the_side_of_the_view_is_noticed_sooner() {
    let w = open();
    let mut run = spawn(0.0, 0.0, -30.0);
    run.vx = 4.0;
    let still = spawn(0.0, 0.0, -30.0);
    let (a, b) = (notices(&w, &still, 0.8, 1.0).unwrap(), notices(&w, &run, 0.8, 1.0).unwrap());
    assert!(b < a * 0.6 && b > 0.4, "at the side: running {b} s, standing {a} s");
    let mut walk = run;
    walk.vx = 2.0;
    let c = notices(&w, &walk, 0.8, 1.0).unwrap();
    assert!(c < a && c > b, "walking {c} s between running {b} s and standing {a} s");
    assert_eq!(notices(&w, &run, 0.0, 1.0), notices(&w, &still, 0.0, 1.0), "straight ahead");
    let (mut far_run, far_still) = (spawn(0.0, 0.0, -300.0), spawn(0.0, 0.0, -300.0));
    far_run.vx = 4.0;
    assert_eq!(notices(&w, &far_run, 0.5, 1.0), notices(&w, &far_still, 0.5, 1.0), "far off");
}

#[test]
fn a_wall_hides_a_body_and_a_low_one_hides_part_of_it() {
    let body = spawn(0.0, 0.0, -10.0);
    let wall = World { boxes: vec![Bx { min: [-3.0, 0.0, -6.0], max: [3.0, 3.0, -5.0] }], ..open() };
    assert_eq!((exposed(&wall, EYE, &body, 0.0), notices(&wall, &body, 0.0, 1.0)), (0.0, None));
    let low = World { boxes: vec![Bx { min: [-3.0, 0.0, -9.5], max: [3.0, 1.2, -9.0] }], ..open() };
    let part = exposed(&low, EYE, &body, 0.0);
    assert!(part > 0.0 && part < 1.0, "over a low wall {part} of the body shows");
    assert!(notices(&low, &body, 0.0, 1.0).unwrap() > notices(&open(), &body, 0.0, 1.0).unwrap());
}

#[test]
fn a_ridge_of_land_hides_what_is_behind_it() {
    let n = 41;
    let h: Vec<f64> = (0..n * n)
        .map(|k| {
            let z = (k / n) as f64 * 2.0 - 40.0;
            (4.0 - (z + 20.0).abs()).max(0.0)
        })
        .collect();
    let w = World {
        boxes: vec![],
        floor: 0.0,
        terrain: Some(TerrainSpec { grid: Some(Grid::new(-40.0, -40.0, 2.0, n, n, h)), ..test_hills() }),
        ..Default::default()
    };
    assert!(
        !clear(&w, EYE, [0.0, 1.0, -35.0])
            && clear(&w, EYE, [0.0, 1.0, -10.0])
            && clear(&w, [0.0, 6.0, 0.0], [0.0, 6.0, -35.0])
    );
    for k in 0..200 {
        let end = -24.0 - 0.37 * f64::from(k);
        assert!(
            !clear(&w, [0.0, 3.5, 0.0], [0.0, 3.5, end]) && !clear(&w, [0.3, 3.5, 0.0], [-0.4, 3.5, end]),
            "to {end}"
        );
        assert!(clear(&w, [0.0, 4.1, 0.0], [0.0, 4.1, end]));
    }
    assert!(!clear(&w, [0.0, 3.0, -19.0], [0.0, 3.0, -20.9]) && !clear(&w, [0.0, 3.9, -19.9], [0.0, 3.9, -20.1]));
}

#[test]
fn a_body_gone_from_view_is_remembered_where_it_was_and_then_forgotten() {
    let (w, mut s, mut body) = (
        World { boxes: vec![Bx { min: [5.0, 0.0, -11.0], max: [9.0, 3.0, -9.0] }], ..open() },
        Seen::default(),
        spawn(0.0, 0.0, -10.0),
    );
    for _ in 0..64 {
        look(&mut s, &w, EYE, 0.0, 0.0, &body, 0.0, &Default::default(), &SENSE, 1.0, TICK)
    }
    assert!(s.known);
    body.x = 7.0;
    body.z = -14.0;
    for _ in 0..128 {
        look(&mut s, &w, EYE, 0.0, 0.0, &body, 0.0, &Default::default(), &SENSE, 1.0, TICK)
    }
    assert!(s.known && s.at == [0.0, 0.0, -10.0] && (s.age - 2.0).abs() < 0.02, "{s:?}");
    for _ in 0..300 {
        look(&mut s, &w, EYE, 0.0, 0.0, &body, 0.0, &Default::default(), &SENSE, 1.0, TICK)
    }
    assert!(!s.known && s.notice == 0.0);
    let mut s = Seen::default();
    for _ in 0..8 {
        look(&mut s, &open(), EYE, 0.0, 0.0, &spawn(0.0, 0.0, -10.0), 0.0, &Default::default(), &SENSE, 1.0, TICK)
    }
    assert!(!s.known && s.notice > 0.3);
    for _ in 0..64 {
        look(&mut s, &w, EYE, 0.0, 0.0, &body, 0.0, &Default::default(), &SENSE, 1.0, TICK)
    }
    assert_eq!(s.notice, 0.0);
}

#[test]
fn cover_is_the_nearest_place_hidden_from_the_threat_with_somewhere_to_shoot_from() {
    use holdfast_sim::nav::{Nav, NAV};
    use holdfast_sim::sense::cover;
    let w = World {
        boxes: vec![
            Bx { min: [4.0, 0.0, -1.0], max: [10.0, 3.0, 0.0] },
            Bx { min: [-6.0, 0.0, -1.0], max: [-4.0, 1.5, 0.0] },
        ],
        ..open()
    };
    let nav = Nav::build(&w, -15.0, 15.0, -15.0, 15.0, &NAV);
    let threat = [0.0, 1.62, -12.0];
    let from = nav.at(-3.0, 0.0, 5.0).unwrap();
    let c = cover(&nav, &w, from, threat, 30.0).expect("cover");
    let (hide, peek) = (nav.places[c.hide as usize], nav.places[c.peek as usize]);
    assert!(hide.x < -3.9 && hide.x > -6.1 && hide.z > 0.0 && hide.z < 4.5 && c.peek == c.hide, "{hide:?} {peek:?}");
    assert!(
        !clear(&w, threat, [hide.x, hide.y + Stance::Crouch.eye() + 0.15, hide.z])
            && clear(&w, threat, [peek.x, peek.y + 1.62, peek.z])
    );
    let w = World { boxes: vec![w.boxes[0]], ..open() };
    let nav = Nav::build(&w, -15.0, 15.0, -15.0, 15.0, &NAV);
    let c = cover(&nav, &w, nav.at(0.0, 0.0, 5.0).unwrap(), threat, 30.0).expect("cover");
    let (hide, peek) = (nav.places[c.hide as usize], nav.places[c.peek as usize]);
    assert!(
        c.peek != c.hide
            && hide.x > 3.9
            && hide.x < 6.5
            && hide.z > 0.0
            && (peek.x - hide.x).hypot(peek.z - hide.z) < 0.8,
        "{hide:?} {peek:?}"
    );
    for side in [-0.3, 0.3] {
        for h in [0.2, 0.6, 1.2] {
            assert!(!clear(&w, threat, [hide.x + side, h, hide.z]), "shows at {side} {h}: {hide:?}")
        }
    }
    assert_eq!(cover(&nav, &w, nav.at(0.0, 0.0, 5.0).unwrap(), threat, 2.0), None, "nothing within two metres");
    let bare = open();
    assert_eq!(cover(&Nav::build(&bare, -15.0, 15.0, -15.0, 15.0, &NAV), &bare, 0, threat, 30.0), None);
}

#[test]
fn a_body_half_out_is_seen_and_one_seen_before_is_not_found_anywhere_at_once() {
    let w = world(vec![bx([4.0, 0.0, -1.0], [10.0, 3.0, 0.0])]);
    let eye = [0.0, 1.62, -12.0];
    let sliver = spawn(4.9, 0.0, 2.25);
    assert!((0..3).all(|k| !clear(&w, eye, [4.9, [0.2, 0.97, 1.62][k], 2.25])), "the test's own middle");
    let share = exposed(&w, eye, &sliver, 0.0);
    assert!(share > 0.0 && share < 0.5, "{share}");
    assert_eq!(exposed(&open(), eye, &sliver, 0.0), 1.0);
    assert_eq!(exposed(&w, eye, &spawn(6.0, 0.0, 2.25), 0.0), 0.0);
    let corner = world(vec![bx([0.0, 0.0, -11.0], [6.0, 3.0, -9.0])]);
    let looker = [-1.0, 1.62, 0.0];
    let peeker = spawn(0.59, 0.0, -14.0);
    assert_eq!(exposed(&corner, looker, &peeker, 0.0), 0.0);
    let half_out = spawn(0.25, 0.0, -14.0);
    assert!(exposed(&corner, looker, &half_out, 0.0) > 0.6, "half out");
    let open = open();
    let mut s = Seen::default();
    for _ in 0..64 {
        look(&mut s, &open, EYE, 0.0, 0.0, &spawn(0.0, 0.0, -10.0), 0.0, &Default::default(), &SENSE, 1.0, TICK)
    }
    assert!(s.known);
    let blind = world(vec![bx([-50.0, 0.0, -6.0], [50.0, 3.0, -5.0])]);
    for _ in 0..128 {
        look(&mut s, &blind, EYE, 0.0, 0.0, &spawn(0.0, 0.0, -10.0), 0.0, &Default::default(), &SENSE, 1.0, TICK)
    }
    let far = spawn(40.0, 0.0, -60.0);
    look(&mut s, &open, EYE, 0.0, 0.0, &far, 0.0, &Default::default(), &SENSE, 1.0, TICK);
    assert!(s.known && s.at == [0.0, 0.0, -10.0], "still believed where it was: {s:?}");
    let ticks = (1..640)
        .find(|_| {
            look(&mut s, &open, EYE, 0.0, 0.0, &far, 0.0, &Default::default(), &SENSE, 1.0, TICK);
            s.at[0] == 40.0
        })
        .expect("found again");
    let mut fresh = Seen::default();
    let unknown = (1..640)
        .find(|_| {
            look(&mut fresh, &open, EYE, 0.0, 0.0, &far, 0.0, &Default::default(), &SENSE, 1.0, TICK);
            fresh.known
        })
        .unwrap();
    assert!(ticks > 3 && ticks + 1 == unknown, "{ticks} ticks, {unknown} for a stranger");
    let again = |x: f64| {
        let mut s = Seen::default();
        for _ in 0..64 {
            look(&mut s, &open, EYE, 0.0, 0.0, &spawn(0.0, 0.0, -10.0), 0.0, &Default::default(), &SENSE, 1.0, TICK)
        }
        for _ in 0..64 {
            look(&mut s, &blind, EYE, 0.0, 0.0, &spawn(0.0, 0.0, -10.0), 0.0, &Default::default(), &SENSE, 1.0, TICK)
        }
        (1..640)
            .find(|_| {
                look(&mut s, &open, EYE, 0.0, 0.0, &spawn(x, 0.0, -10.0), 0.0, &Default::default(), &SENSE, 1.0, TICK);
                s.at[0] == x && s.age == 0.0
            })
            .expect("found again")
    };
    let mut fresh = Seen::default();
    let stranger = (1..640)
        .find(|_| {
            look(
                &mut fresh,
                &open,
                EYE,
                0.0,
                0.0,
                &spawn(6.0, 0.0, -10.0),
                0.0,
                &Default::default(),
                &SENSE,
                1.0,
                TICK,
            );
            fresh.known
        })
        .unwrap();
    let (here, aside) = (again(2.0), again(6.0));
    assert!(
        here >= 6 && here < aside && aside == stranger,
        "{here} ticks where it was, {aside} aside, {stranger} for a stranger"
    );
    let mut s = Seen::default();
    for _ in 0..64 {
        look(&mut s, &open, EYE, 0.0, 0.0, &spawn(0.0, 0.0, -10.0), 0.0, &Default::default(), &SENSE, 1.0, TICK)
    }
    look(&mut s, &blind, EYE, 0.0, 0.0, &spawn(0.0, 0.0, -10.0), 0.0, &Default::default(), &SENSE, 1.0, TICK);
    assert!(s.known && s.notice > 0.9 && s.notice < 1.0, "{s:?}");
    look(&mut s, &open, EYE, 0.0, 0.0, &spawn(0.2, 0.0, -10.0), 0.0, &Default::default(), &SENSE, 1.0, TICK);
    assert!(s.notice == 1.0 && s.at[0] == 0.2 && s.age == 0.0, "{s:?}");
    for _ in 0..21 {
        look(&mut s, &blind, EYE, 0.0, 0.0, &spawn(0.2, 0.0, -10.0), 0.0, &Default::default(), &SENSE, 1.0, TICK)
    }
    look(&mut s, &open, EYE, 0.0, 0.0, &spawn(8.2, 0.0, -10.0), 0.0, &Default::default(), &SENSE, 1.0, TICK);
    assert!(s.notice < 0.2 && s.at[0] == 0.2, "{s:?}");
    let mut s = Seen::default();
    let quickest = (1..640)
        .find(|_| {
            look(&mut s, &open, EYE, 0.0, 0.0, &spawn(0.0, 0.0, -10.0), 0.0, &Default::default(), &SENSE, 50.0, TICK);
            s.known
        })
        .unwrap();
    assert!(quickest >= 6, "{quickest} ticks");
    let mut s = Seen::default();
    for _ in 0..64 {
        look(&mut s, &open, EYE, 0.0, 0.0, &spawn(0.0, 0.0, -10.0), 0.0, &Default::default(), &SENSE, 1.0, TICK)
    }
    for _ in 0..64 {
        look(&mut s, &blind, EYE, 0.0, 0.0, &spawn(0.0, 0.0, -10.0), 0.0, &Default::default(), &SENSE, 1.0, TICK)
    }
    for _ in 0..(64.0 * (SENSE.forget - 1.0)) as usize + 1 {
        look(&mut s, &open, EYE, 0.0, 0.0, &far, 0.0, &Default::default(), &SENSE, 0.01, TICK)
    }
    assert!(!s.known && s.notice > 0.0 && s.notice < 1.0, "{s:?}");
}

#[test]
fn glimpses_in_different_places_do_not_add_up_and_a_body_in_view_is_not_forgotten() {
    let open = open();
    let blind = world(vec![bx([-200.0, 0.0, -6.0], [200.0, 3.0, -5.0])]);
    let known = || {
        let mut s = Seen::default();
        for _ in 0..64 {
            look(&mut s, &open, EYE, 0.0, 0.0, &spawn(0.0, 0.0, -10.0), 0.0, &Default::default(), &SENSE, 1.0, TICK)
        }
        assert!(s.known);
        s
    };
    let finds = |s: &mut Seen, body: &MoveState| {
        (1..=1280)
            .find(|_| {
                look(s, &open, EYE, 0.0, 0.0, body, 0.0, &Default::default(), &SENSE, 1.0, TICK);
                s.known && s.at[0] == body.x
            })
            .expect("found")
    };
    let (left, right) = (spawn(-60.0, 0.0, -150.0), spawn(60.0, 0.0, -150.0));
    let mut s = known();
    for _ in 0..64 {
        look(&mut s, &blind, EYE, 0.0, 0.0, &left, 0.0, &Default::default(), &SENSE, 1.0, TICK)
    }
    let alone = finds(&mut s, &right);
    let mut s = known();
    for _ in 0..64 {
        look(&mut s, &blind, EYE, 0.0, 0.0, &left, 0.0, &Default::default(), &SENSE, 1.0, TICK)
    }
    for _ in 0..(alone - 2) {
        look(&mut s, &open, EYE, 0.0, 0.0, &left, 0.0, &Default::default(), &SENSE, 1.0, TICK)
    }
    assert!(s.at[0] == 0.0, "not yet found at the glimpse: {s:?}");
    for _ in 0..64 {
        look(&mut s, &blind, EYE, 0.0, 0.0, &left, 0.0, &Default::default(), &SENSE, 1.0, TICK)
    }
    assert_eq!(finds(&mut s, &right), alone);
    let mut low = spawn(100.0, 0.0, -250.0);
    low.stance = Stance::Crouch;
    low.eye = Stance::Crouch.eye();
    let stranger = finds(&mut Seen::default(), &low);
    let mut s = known();
    for _ in 0..352 {
        look(&mut s, &blind, EYE, 0.0, 0.0, &low, 0.0, &Default::default(), &SENSE, 1.0, TICK)
    }
    let again = finds(&mut s, &low);
    assert_eq!(again, stranger);
}

#[test]
fn the_time_to_notice_a_still_crouched_body_is_pinned() {
    let (wall, open) = (world(vec![bx([-2.0, 0.0, -9.0], [2.0, 0.5, -8.5])]), open());
    let mut got = vec![];
    let stance = Stance::Crouch;
    for (w, z, yaw) in [(&open, -10.0, 0.0), (&open, -10.0, 0.6), (&open, -120.0, 0.0), (&wall, -10.0, 0.0)] {
        let mut body = spawn(0.0, 0.0, z);
        (body.stance, body.eye) = (stance, stance.eye());
        got.push(notices(w, &body, yaw, 1.0).map(|t| (t / TICK).round() as u32));
    }

    assert_eq!(got, [Some(36), Some(108), Some(69), Some(54)], "ticks to notice");
}
