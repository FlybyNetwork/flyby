//! The rules as WebAssembly: raw exports over linear memory, no bindings crate.
#[cfg(test)]
extern crate self as holdfast_sim;
mod accuracy;
#[cfg(any(feature = "bots", test))]
mod aim;
#[cfg(any(feature = "bots", test))]
mod area;
mod attachments;
mod ballistics;
mod body_state;
#[cfg(any(feature = "bots", test))]
mod bot;
#[cfg(any(feature = "bots", test))]
mod bot_host;
mod box_index;
mod damage;
mod deathmatch;
mod fmath;
mod gait;
mod gun;
#[cfg(any(feature = "bots", test))]
mod hear;
mod hitbox;
mod input;
mod material;
mod movement;
#[cfg(any(feature = "bots", test))]
mod nav;
mod player;
mod port;
mod pow;
mod recoil;
mod rng;
#[cfg(any(feature = "bots", test))]
mod sense;
mod terrain;
#[cfg(test)]
mod tests;
mod town_kit;
mod twist;
mod weapons;
mod world;

use core::ptr::addr_of_mut;
use movement::{spawn, Bx, Capsule, Stance, World};

static mut WORLD: Option<World> = None;
static mut SCRATCH: Vec<f64> = Vec::new();

unsafe fn scratch() -> &'static mut Vec<f64> {
    &mut *addr_of_mut!(SCRATCH)
}
unsafe fn world() -> &'static World {
    (*addr_of_mut!(WORLD)).as_ref().expect("hf_world_load first")
}
unsafe fn have_world() -> bool {
    (*addr_of_mut!(WORLD)).is_some()
}

pub(crate) const OK: i32 = 0;
pub(crate) const E_NO_WORLD: i32 = -1;
pub(crate) const E_RANGE: i32 = -2;
pub(crate) const E_WEAPON: i32 = -3;
pub(crate) const E_TRAVERSE: i32 = -4;
pub(crate) const E_STANCE: i32 = -5;
pub(crate) const E_LAYOUT: i32 = -6;
pub(crate) const E_CLASS: i32 = -7;
pub(crate) const E_VALUE: i32 = -8;
pub(crate) const E_DATA: i32 = -9;
pub(crate) const E_NO_MATCH: i32 = -11;
pub(crate) const E_NO_INPUT: i32 = -12;

fn has(i: usize, len: usize, have: usize) -> bool {
    i < have / len
}
fn has_range(from: usize, to: usize, len: usize, have: usize) -> bool {
    from <= to && to <= have / len
}
fn zeroed<T: Clone + Default>(n: usize, len: usize) -> Option<Vec<T>> {
    let total = n.checked_mul(len)?;
    let mut v = Vec::new();
    v.try_reserve_exact(total).ok()?;
    v.resize(total, T::default());
    Some(v)
}

fn whole(v: f64) -> bool {
    v >= 0.0 && v.is_finite() && v.fract() == 0.0
}
fn index_ok(v: f64, n: usize) -> bool {
    v >= 0.0 && v < n as f64 && v == v.trunc()
}

fn check_player(a: &[f64]) -> i32 {
    if a[player::VERSION_AT] != player::LAYOUT_VERSION as f64 {
        return E_LAYOUT;
    }
    if a[player::GUN_AT] != weapons::WARDEN as f64 {
        return E_WEAPON;
    }
    if !player::sound(a) {
        return E_VALUE;
    }
    if !index_ok(a[6], 2) {
        return E_STANCE;
    }
    if !index_ok(a[17], 5)
        || (a[17] >= 2.0 && !a[20].is_finite())
        || (a[17] == 1.0 && !index_ok(a[18], movement::TRAVERSALS.len()))
    {
        return E_TRAVERSE;
    }
    OK
}

pub(crate) fn world_from_flat(a: &[f64]) -> Option<World> {
    let mut f = terrain::Flat::new(a);
    let floor = f.next();
    let terrain = terrain::terrain_from(&mut f);
    let boxes: Vec<Bx> = (0..f.count(6))
        .map(|_| Bx { min: [f.next(), f.next(), f.next()], max: [f.next(), f.next(), f.next()] })
        .collect();
    let sheer: Vec<f64> = (0..f.count(1)).map(|_| f.next()).collect();
    if !sheer.iter().enumerate().all(|(k, &v)| index_ok(v, boxes.len()) && (k == 0 || v > sheer[k - 1])) {
        return None;
    }
    let body_only: Vec<f64> = (0..f.count(1)).map(|_| f.next()).collect();
    if !body_only.iter().enumerate().all(|(k, &v)| index_ok(v, boxes.len()) && (k == 0 || v > body_only[k - 1])) {
        return None;
    }
    let capsules: Vec<Capsule> = (0..f.count(7))
        .map(|_| Capsule { a: [f.next(), f.next(), f.next()], b: [f.next(), f.next(), f.next()], r: f.next() })
        .collect();
    if !capsules.iter().all(|c| c.a.iter().chain(&c.b).all(|v| v.is_finite()) && c.r > 0.0 && c.r.is_finite()) {
        return None;
    }
    let sheer = sheer.into_iter().map(|v| v as usize).collect();
    let body_only: Vec<usize> = body_only.into_iter().map(|v| v as usize).collect();
    let named = !f.done();
    let materials: Vec<f64> = if named { (0..f.count(1)).map(|_| f.next()).collect() } else { Vec::new() };
    if (named && materials.len() != boxes.len()) || !materials.iter().all(|&v| index_ok(v, material::MATERIALS.len())) {
        return None;
    }
    let materials = materials.into_iter().map(|v| v as u8).collect();
    let hollow: Vec<f64> = if named && !f.done() { (0..f.count(1)).map(|_| f.next()).collect() } else { Vec::new() };
    if !hollow.iter().enumerate().all(|(k, &v)| index_ok(v, boxes.len()) && (k == 0 || v > hollow[k - 1])) {
        return None;
    }
    let hollow = hollow.into_iter().map(|v| v as usize).collect();
    let ladders: Vec<[f64; 7]> = if named && !f.done() {
        (0..f.count(7)).map(|_| core::array::from_fn(|_| f.next())).collect()
    } else {
        Vec::new()
    };
    if !ladders.iter().flatten().all(|v| v.is_finite()) {
        return None;
    }
    let shot_only: Vec<f64> = if named && !f.done() { (0..f.count(1)).map(|_| f.next()).collect() } else { Vec::new() };
    if !shot_only.iter().enumerate().all(|(k, &v)| index_ok(v, boxes.len()) && (k == 0 || v > shot_only[k - 1])) {
        return None;
    }
    let shot_only: Vec<usize> = shot_only.into_iter().map(|v| v as usize).collect();
    if shot_only.iter().any(|i| body_only.binary_search(i).is_ok()) {
        return None;
    }
    if f.bad || !f.done() {
        None
    } else {
        Some(World {
            sea: terrain.as_ref().and_then(|t| t.grid.as_ref()).map(|_| movement::SEA),
            boxes,
            floor,
            terrain,
            sheer,
            body_only,
            shot_only,
            capsules,
            materials,
            hollow,
            ladders,
            ..Default::default()
        })
    }
}

#[no_mangle]
pub unsafe extern "C" fn hf_alloc(n: usize) -> *mut f64 {
    if scratch().len() == n {
        scratch().fill(0.0)
    } else {
        let Some(v) = zeroed(n, 1) else {
            return core::ptr::null_mut();
        };
        *scratch() = v
    }
    scratch().as_mut_ptr()
}
#[no_mangle]
pub unsafe extern "C" fn hf_world_load(n: usize) -> i32 {
    if n > scratch().len() {
        return E_RANGE;
    }
    match world_from_flat(&scratch()[..n]) {
        Some(w) => load_world(w),
        None => E_DATA,
    }
}

#[no_mangle]
pub unsafe extern "C" fn hf_gait(
    x: f64,
    y: f64,
    z: f64,
    vx: f64,
    vz: f64,
    stance: u32,
    grounded: u32,
    sprinting: u32,
    yaw: f64,
) -> f64 {
    if !have_world() || stance > 1 {
        return f64::NAN;
    }
    let mut s = spawn(x, y, z);
    (s.vx, s.vz, s.grounded, s.sprinting) = (vx, vz, grounded != 0, sprinting != 0);
    s.stance = [Stance::Stand, Stance::Crouch][stance as usize];
    movement::gait(world(), &s, yaw)
}

static mut IO: [f64; 128] = [0.0; 128];
unsafe fn io() -> &'static mut [f64; 128] {
    &mut *addr_of_mut!(IO)
}

#[no_mangle]
pub unsafe extern "C" fn hf_io() -> *mut f64 {
    io().as_mut_ptr()
}

static mut PLAYERS: Vec<f64> = Vec::new();
static mut PINPUTS: Vec<u8> = Vec::new();
static mut POUT: Vec<f64> = Vec::new();
static mut PSTATUS: Vec<f64> = Vec::new();
static mut MATCH: Option<u32> = None;
type Shown = (f64, gait::Gait);
static mut PSHOWN: Vec<Shown> = Vec::new();
unsafe fn pshown() -> &'static mut Vec<Shown> {
    &mut *addr_of_mut!(PSHOWN)
}
unsafe fn players() -> &'static mut Vec<f64> {
    &mut *addr_of_mut!(PLAYERS)
}
unsafe fn pinputs() -> &'static mut Vec<u8> {
    &mut *addr_of_mut!(PINPUTS)
}
unsafe fn pout() -> &'static mut Vec<f64> {
    &mut *addr_of_mut!(POUT)
}
unsafe fn pstatus() -> &'static mut Vec<f64> {
    &mut *addr_of_mut!(PSTATUS)
}

#[no_mangle]
pub extern "C" fn hf_layout_version() -> u32 {
    player::LAYOUT_VERSION
}
#[no_mangle]
pub extern "C" fn hf_rules_version() -> u32 {
    player::RULES_VERSION
}
#[no_mangle]
pub unsafe extern "C" fn hf_world_hash() -> u32 {
    if have_world() {
        world::world_hash(world())
    } else {
        0
    }
}
#[no_mangle]
pub unsafe extern "C" fn hf_match(seed: u32, _wrap_yaw: u32) {
    clear_players();
    *addr_of_mut!(MATCH) = Some(seed)
}
unsafe fn clear_players() {
    players().fill(0.0);
    pshown().fill(Shown::default());
    pinputs().fill(input::CLEARED);
    ballistics::clear_bullets(bullets());
    pout().fill(0.0);
    for b in pout().chunks_mut(player::OUT_LEN) {
        b[player::OUT_LEN - 1] = -1.0
    }
    for b in pstatus().chunks_mut(STATUS_LEN) {
        b.copy_from_slice(&[E_RANGE as f64, -1.0])
    }
}
#[no_mangle]
pub unsafe extern "C" fn hf_pl_alloc(n: usize) -> *mut f64 {
    let (Some(pl), Some(pi), Some(po), Some(ps)) = (
        zeroed(n, player::PLAYER_LEN),
        zeroed(n, input::INPUT_BYTES),
        zeroed(n, player::OUT_LEN),
        zeroed(n, STATUS_LEN),
    ) else {
        return core::ptr::null_mut();
    };
    let Some(sh) = zeroed(n, 1) else {
        return core::ptr::null_mut();
    };
    (*players(), *pinputs(), *pout(), *pstatus(), *pshown()) = (pl, pi, po, ps, sh);
    unwritten(0, n);
    *addr_of_mut!(PCOUNT) = n;
    *addr_of_mut!(MATCH) = None;
    let _ = weapons::gun_def(false, false);
    players().as_mut_ptr()
}
unsafe fn unwritten(from: usize, to: usize) {
    clear_inputs(from, to);
    for b in pout()[from * player::OUT_LEN..to * player::OUT_LEN].chunks_mut(player::OUT_LEN) {
        b[player::OUT_LEN - 1] = -1.0
    }
    for b in pstatus()[from * STATUS_LEN..to * STATUS_LEN].chunks_mut(STATUS_LEN) {
        b.copy_from_slice(&[E_RANGE as f64, -1.0])
    }
}
#[no_mangle]
pub unsafe extern "C" fn hf_pl_blocks() -> *mut f64 {
    players().as_mut_ptr()
}
#[no_mangle]
pub unsafe extern "C" fn hf_pl_inputs() -> *mut u8 {
    pinputs().as_mut_ptr()
}
#[no_mangle]
pub unsafe extern "C" fn hf_pl_out() -> *mut f64 {
    pout().as_mut_ptr()
}
pub(crate) const STATUS_LEN: usize = 2;
#[no_mangle]
pub unsafe extern "C" fn hf_pl_status() -> *mut f64 {
    pstatus().as_mut_ptr()
}
static mut PCOUNT: usize = 0;
#[no_mangle]
pub unsafe extern "C" fn hf_pl_count() -> usize {
    *addr_of_mut!(PCOUNT)
}
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn hf_pl_spawn(
    i: usize,
    id: f64,
    x: f64,
    y: f64,
    z: f64,
    weapon: usize,
    _suppressor: u32,
    dot: u32,
    rounds: f64,
    _endless: u32,
    life_shots: f64,
) -> i32 {
    if !has(i, player::PLAYER_LEN, players().len()) {
        return E_RANGE;
    }
    if weapon != weapons::WARDEN {
        return E_WEAPON;
    }
    if !whole(life_shots) || !whole(rounds) {
        return E_VALUE;
    }
    let p = player::Player { life_shots, ..player::player_spawn(id, x, y, z, dot != 0) };
    let block = &mut players()[i * player::PLAYER_LEN..(i + 1) * player::PLAYER_LEN];
    block.fill(0.0);
    player::store_player(&p, block);
    block[player::POOLS_AT + weapons::CALIBRE] = rounds;
    pshown()[i] = (p.shown_aim, p.shown_gait);
    clear_inputs(i, i + 1);
    OK
}
unsafe fn clear_inputs(from: usize, to: usize) {
    pinputs()[from * input::INPUT_BYTES..to * input::INPUT_BYTES].fill(input::CLEARED)
}
#[no_mangle]
pub unsafe extern "C" fn hf_pl_step(from: usize, to: usize) -> i32 {
    if !have_world() {
        return E_NO_WORLD;
    }
    if !has_range(from, to, player::PLAYER_LEN, players().len()) {
        return E_RANGE;
    }
    let Some(seed) = *addr_of_mut!(MATCH) else {
        return E_NO_MATCH;
    };
    let m = player::Match { world: world(), seed };
    let (pl, inp, out, status, shown) = (players(), pinputs(), pout(), pstatus(), pshown());
    let mut t = player::PlayerTick::default();
    let mut refused = 0;
    for i in from..to {
        let (block, packed) = (
            &mut pl[i * player::PLAYER_LEN..(i + 1) * player::PLAYER_LEN],
            &mut inp[i * input::INPUT_BYTES..(i + 1) * input::INPUT_BYTES],
        );
        let st = &mut status[i * STATUS_LEN..(i + 1) * STATUS_LEN];
        if packed.iter().all(|&b| b == input::CLEARED) {
            st.copy_from_slice(&[E_NO_INPUT as f64, -1.0]);
            refused += 1;
            continue;
        }
        let ob = &mut out[i * player::OUT_LEN..(i + 1) * player::OUT_LEN];
        let stamp = input::packed_tick(packed) as f64;
        let mut e = check_player(block);
        if e == OK {
            let mut p = player::Player { shown_aim: shown[i].0, shown_gait: shown[i].1, ..player::load_player(block) };
            if player::player_step(&mut p, packed, &m, &mut t) {
                player::store_player(&p, block);
                shown[i] = (p.shown_aim, p.shown_gait);
                player::store_tick(&t, ob);
            } else {
                e = E_STANCE
            }
        }
        packed.fill(input::CLEARED);
        st.copy_from_slice(&[e as f64, stamp]);
        if e != OK {
            refused += 1;
            ob.fill(f64::NAN);
            ob[player::OUT_LEN - 1] = stamp;
        }
    }
    refused
}
#[no_mangle]
pub unsafe extern "C" fn hf_pl_hit(i: usize, damage: f64) -> i32 {
    if !has(i, player::PLAYER_LEN, players().len()) {
        return E_RANGE;
    }
    if !damage.is_finite() {
        return E_VALUE;
    }
    let block = &mut players()[i * player::PLAYER_LEN..(i + 1) * player::PLAYER_LEN];
    let e = check_player(block);
    if e != OK {
        return e;
    }
    let mut p = player::load_player(block);
    let was = p.dead;
    if !player::apply_hit(&mut p, damage) {
        return E_VALUE;
    }
    player::store_player(&p, block);
    (p.dead && !was) as i32
}
#[no_mangle]
pub unsafe extern "C" fn hf_pl_left(i: usize, health: f64, armor: f64, carrier: f64, state: f64) -> i32 {
    if !has(i, player::PLAYER_LEN, players().len()) {
        return E_RANGE;
    }
    if !index_ok(state, player::LEFT_DEAD as usize + 1) {
        return E_VALUE;
    }
    let block = &mut players()[i * player::PLAYER_LEN..(i + 1) * player::PLAYER_LEN];
    let e = check_player(block);
    if e != OK {
        return e;
    }
    let mut p = player::load_player(block);
    player::Left { health, armor, carrier, state: state as u8 }.put(&mut p);
    let mut next = [0.0; player::PLAYER_LEN];
    next.copy_from_slice(block);
    player::store_player(&p, &mut next);
    let e = check_player(&next);
    if e == OK {
        block.copy_from_slice(&next)
    }
    e
}
#[no_mangle]
pub unsafe extern "C" fn hf_pl_shown(i: usize, _pushing: u32) -> i32 {
    if !have_world() {
        return E_NO_WORLD;
    }
    if !has(i, player::PLAYER_LEN, players().len()) {
        return E_RANGE;
    }
    let block = &players()[i * player::PLAYER_LEN..(i + 1) * player::PLAYER_LEN];
    let e = check_player(block);
    if e != OK {
        return e;
    }
    let mut p = player::Player { shown_aim: pshown()[i].0, shown_gait: pshown()[i].1, ..player::load_player(block) };
    player::step_shown(&mut p, world());
    pshown()[i] = (p.shown_aim, p.shown_gait);
    OK
}
unsafe fn player_body(i: usize) -> Result<hitbox::Body, i32> {
    if !have_world() {
        return Err(E_NO_WORLD);
    }
    if !has(i, player::PLAYER_LEN, players().len()) {
        return Err(E_RANGE);
    }
    let block = &players()[i * player::PLAYER_LEN..(i + 1) * player::PLAYER_LEN];
    let e = check_player(block);
    if e != OK {
        return Err(e);
    }
    let p = player::Player { shown_aim: pshown()[i].0, shown_gait: pshown()[i].1, ..player::load_player(block) };
    if p.dead {
        return Err(0);
    }
    Ok(hitbox::body(&hitbox::BodyPose::of_player(&p), world()))
}
unsafe fn write_body(b: &hitbox::Body) -> i32 {
    const _: () = assert!(hitbox::SHAPES * 8 <= 128);
    for (k, sh) in b.shapes.iter().enumerate() {
        let (a, c) = (sh.cap.a, sh.cap.b);
        io()[k * 8..k * 8 + 8].copy_from_slice(&[a[0], a[1], a[2], c[0], c[1], c[2], sh.cap.r, sh.zone as u8 as f64]);
    }
    hitbox::SHAPES as i32
}
#[no_mangle]
pub unsafe extern "C" fn hf_body_at(
    x: f64,
    y: f64,
    z: f64,
    eye: f64,
    _lean: f64,
    yaw: f64,
    _weapon: f64,
    aim: f64,
    pitch: f64,
    swim: f64,
    swim_pitch: f64,
    climb: f64,
    climb_t: f64,
    gaited: u32,
    hips: f64,
    step: f64,
) -> i32 {
    if !have_world() {
        return E_NO_WORLD;
    }
    write_body(&drawn_body([x, y, z, eye, yaw, aim, pitch, swim, swim_pitch, climb, climb_t], gaited, [hips, step]))
}
unsafe fn drawn_gait() -> gait::Gait {
    gait::Gait::unpack(&core::array::from_fn(|k| io()[k]))
}
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn hf_show_gait(
    x: f64,
    y: f64,
    z: f64,
    vx: f64,
    vz: f64,
    stance: u32,
    grounded: u32,
    sprinting: u32,
    _pushing: u32,
    yaw: f64,
    dt: f64,
) -> i32 {
    if !have_world() {
        return E_NO_WORLD;
    }
    let s = movement::MoveState {
        vx,
        vz,
        stance: Stance::from_index(stance as f64),
        grounded: grounded != 0,
        sprinting: sprinting != 0,
        ..spawn(x, y, z)
    };
    let g = drawn_gait().step(world(), &s, yaw, dt);
    io()[..gait::LEN].copy_from_slice(&g.pack());
    g.stride() as i32
}
unsafe fn drawn_body(
    [x, y, z, eye, yaw, aim, pitch, swim, swim_pitch, climb, climb_t]: [f64; 11],
    gaited: u32,
    hips: [f64; 2],
) -> hitbox::Body {
    let climb = if climb < 1.0 {
        None
    } else if index_ok(climb - 1.0, movement::TRAVERSALS.len()) {
        movement::Traversing { kind: climb as usize - 1, t: climb_t, ..Default::default() }.followed()
    } else {
        Some((usize::MAX, f64::NAN))
    };
    hitbox::body(
        &hitbox::BodyPose {
            x,
            y,
            z,
            eye,
            yaw,
            aim,
            pitch,
            swim: [swim, swim_pitch],
            climb,
            gait: if gaited != 0 { drawn_gait() } else { gait::Gait::default() },
            hips: body_state::BodyState::unpack(hips),
        },
        world(),
    )
}
unsafe fn met(b: hitbox::Body, o: [f64; 3], d: [f64; 3], reach: f64) -> f64 {
    let to = [o[0] + d[0] * reach, o[1] + d[1] * reach, o[2] + d[2] * reach];
    ballistics::fired_strike(&[Some(b)], None, world(), o, to).map_or(f64::INFINITY, |s| s.t * reach)
}
#[no_mangle]
pub unsafe extern "C" fn hf_body_met(
    x: f64,
    y: f64,
    z: f64,
    eye: f64,
    _lean: f64,
    yaw: f64,
    _weapon: f64,
    aim: f64,
    pitch: f64,
    swim: f64,
    swim_pitch: f64,
    climb: f64,
    climb_t: f64,
    ox: f64,
    oy: f64,
    oz: f64,
    dx: f64,
    dy: f64,
    dz: f64,
    reach: f64,
    gaited: u32,
    hips: f64,
    step: f64,
) -> f64 {
    if !have_world() {
        return f64::INFINITY;
    }
    met(
        drawn_body([x, y, z, eye, yaw, aim, pitch, swim, swim_pitch, climb, climb_t], gaited, [hips, step]),
        [ox, oy, oz],
        [dx, dy, dz],
        reach,
    )
}
#[no_mangle]
pub unsafe extern "C" fn hf_pl_met(i: usize, ox: f64, oy: f64, oz: f64, dx: f64, dy: f64, dz: f64, reach: f64) -> f64 {
    player_body(i).map_or(f64::INFINITY, |b| met(b, [ox, oy, oz], [dx, dy, dz], reach))
}

#[no_mangle]
pub extern "C" fn hf_show_aim(shown: f64, aiming: u32, _prone: u32, dt: f64) -> f64 {
    hitbox::show_aim(shown, aiming != 0, dt)
}
/// A body on its feet is drawn facing its view.
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub extern "C" fn hf_show_yaw(
    _shown: f64,
    yaw: f64,
    _stance: u32,
    _eye: f64,
    _since: f64,
    _from_prone: u32,
    _vx: f64,
    _vz: f64,
    _grounded: u32,
    _dt: f64,
) -> f64 {
    yaw
}
/// The gun with the fittings of `dot`: the red dot's 1 plus twice the grip's bit.
fn fitted(dot: u32) -> &'static weapons::WeaponDef {
    &weapons::gun_def(dot & 1 == 1, dot >> 1 == attachments::GRIP_BIT).def
}
#[no_mangle]
pub extern "C" fn hf_ease_aim(ads: f64, aiming: u32, dt: f64, weapon: usize, _suppressor: u32, dot: u32) -> f64 {
    if weapon != weapons::WARDEN {
        return f64::NAN;
    }
    player::ease_aim(ads, aiming != 0, dt, fitted(dot).ads_time)
}
/// The page reads every gun on its list; the ones that are not in the game are all zeros.
#[no_mangle]
pub unsafe extern "C" fn hf_weapon(i: usize) -> i32 {
    if i >= weapons::GUNS {
        return E_WEAPON;
    }
    let w = &weapons::BARE;
    io()[..8].copy_from_slice(&if i == weapons::WARDEN {
        [
            weapons::CLASS as f64,
            w.mode as u8 as f64,
            w.mag,
            w.rpm,
            w.ads_zoom,
            w.reload,
            w.reload_empty,
            weapons::CALIBRE as f64,
        ]
    } else {
        [0.0; 8]
    });
    OK
}
#[no_mangle]
pub unsafe extern "C" fn hf_fit(i: usize, _suppressor: u32, dot: u32) -> i32 {
    if i != weapons::WARDEN {
        return E_WEAPON;
    }
    let d = fitted(dot);
    io()[..6].copy_from_slice(&[0.0, 0.0, d.mag, d.reload, d.reload_empty, d.ads_time]);
    OK
}
/// The page's nine factors of the attachment whose name is in io, of which the rules use the first and the
/// sixth, and its bit in a block's fittings.
#[no_mangle]
pub unsafe extern "C" fn hf_attachment(n: usize) -> i32 {
    if n > 64 || !io()[..n].iter().map(|c| *c as u16).eq(attachments::GRIP_KEY.encode_utf16()) {
        return E_RANGE;
    }
    let g = attachments::GRIP;
    io()[..10].copy_from_slice(&[
        g.recoil,
        1.0,
        1.0,
        1.0,
        1.0,
        g.ads_time,
        1.0,
        1.0,
        1.0,
        attachments::GRIP_BIT as f64,
    ]);
    OK
}

static mut BULLETS: Vec<f64> = Vec::new();
unsafe fn bullets() -> &'static mut Vec<f64> {
    &mut *addr_of_mut!(BULLETS)
}
#[no_mangle]
pub unsafe extern "C" fn hf_bullets(n: usize) -> *mut f64 {
    let Some(mut v) = zeroed(n, ballistics::BULLET_LEN) else {
        return core::ptr::null_mut();
    };
    ballistics::clear_bullets(&mut v);
    *bullets() = v;
    bullets().as_mut_ptr()
}
#[no_mangle]
#[allow(clippy::too_many_arguments)]
pub unsafe extern "C" fn hf_shoot(i: usize, x: f64, y: f64, z: f64, dx: f64, dy: f64, dz: f64, class: usize) -> i32 {
    if class != weapons::CLASS {
        return E_CLASS;
    }
    if !has(i, ballistics::BULLET_LEN, bullets().len()) {
        return E_RANGE;
    }
    let b = ballistics::shoot(x, y, z, dx, dy, dz, ballistics::ROUND);
    ballistics::store_bullet(&b, &mut bullets()[i * ballistics::BULLET_LEN..]);
    OK
}
#[no_mangle]
pub unsafe extern "C" fn hf_advance(i: usize, dt: f64) -> i32 {
    if !have_world() {
        return E_NO_WORLD;
    }
    if !has(i, ballistics::BULLET_LEN, bullets().len()) {
        return E_RANGE;
    }
    let block = &mut bullets()[i * ballistics::BULLET_LEN..(i + 1) * ballistics::BULLET_LEN];
    let mut b = ballistics::load_bullet(block);
    let mut passes = ballistics::Passes::default();
    let hit = ballistics::advance_through(&mut b, dt, world(), &mut passes);
    ballistics::store_bullet(&b, block);
    let out = io();
    out[10] = b.kept();
    out[11] = passes.n as f64;
    for (k, p) in passes.at[..passes.n].iter().enumerate() {
        out[12 + 7 * k..19 + 7 * k].copy_from_slice(&[
            p.entry[0],
            p.entry[1],
            p.entry[2],
            p.exit[0],
            p.exit[1],
            p.exit[2],
            p.material as f64,
        ]);
    }
    let s = passes.surface;
    out[40..44].copy_from_slice(&[
        s.is_some() as u8 as f64,
        s.map_or(0.0, |s| s[0]),
        s.map_or(0.0, |s| s[1]),
        s.map_or(0.0, |s| s[2]),
    ]);
    match hit {
        Some(h) => {
            io()[..10].copy_from_slice(&[
                h.x,
                h.y,
                h.z,
                h.nx,
                h.ny,
                h.nz,
                h.distance,
                h.time,
                h.box_ as f64,
                material::struck(world(), h.box_).map_or(-1.0, f64::from),
            ]);
            1
        }
        None => 0,
    }
}

#[no_mangle]
pub unsafe extern "C" fn hf_world_test() -> i32 {
    load_world(world::build_world(world::test_world_spec()))
}
pub(crate) unsafe fn load_world(w: movement::World) -> i32 {
    let n = w.boxes.len() as i32;
    w.box_index();
    w.capsule_index();
    *addr_of_mut!(WORLD) = Some(w);
    *addr_of_mut!(MATCH) = None;
    clear_players();
    n
}
