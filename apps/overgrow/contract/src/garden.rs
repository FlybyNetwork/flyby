//! The rules of growth, free of storage and callers.

pub const SIDE: usize = 24;
pub const CELLS: usize = SIDE * SIDE;
pub const SEATS: usize = 8;

/// Zero is bare ground; a plant is its owner's seat plus one.
pub type Garden = [u8; CELLS];

fn around(cell: usize) -> impl Iterator<Item = usize> {
    let (x, y) = ((cell % SIDE) as i32, (cell / SIDE) as i32);
    let side = 0..SIDE as i32;
    (0..9)
        .filter(|i| *i != 4)
        .map(move |i| (x + i % 3 - 1, y + i / 3 - 1))
        .filter(move |(x, y)| side.contains(x) && side.contains(y))
        .map(|(x, y)| y as usize * SIDE + x as usize)
}

/// A seed takes its cell and the eight around it, whoever had them.
pub fn plant(garden: &mut Garden, cell: usize, seat: usize) {
    garden[cell] = seat as u8 + 1;
    for near in around(cell) {
        garden[near] = seat as u8 + 1;
    }
}

/// Every cell looks at one random neighbour. A plant there moves in: always
/// onto bare ground, and onto another plant only if it outnumbers it nearby.
pub fn grow(garden: &Garden, value: &[u8; 32]) -> Garden {
    let mut random = u64::from_be_bytes(value[..8].try_into().unwrap()) | 1;
    let mut next = *garden;
    for (cell, now) in next.iter_mut().enumerate() {
        random ^= random << 13;
        random ^= random >> 7;
        random ^= random << 17;
        // The high bits; the low ones repeat too soon.
        let pick = (random >> 40) as usize;
        let Some(comer) = around(cell).nth(pick % 8).map(|near| garden[near]) else {
            continue;
        };
        if comer == 0 || comer == *now {
            continue;
        }
        let count = |who: u8| around(cell).filter(|near| garden[*near] == who).count();
        if *now == 0 || count(comer) > count(*now) {
            *now = comer;
        }
    }
    next
}

/// How many cells each seat holds.
pub fn sizes(garden: &Garden) -> [u32; SEATS] {
    let mut sizes = [0; SEATS];
    for plant in garden.iter().filter(|plant| **plant > 0) {
        sizes[*plant as usize - 1] += 1;
    }
    sizes
}

/// The seat that holds the most, unless two share the lead.
pub fn leader(garden: &Garden) -> Option<usize> {
    let sizes = sizes(garden);
    let most = *sizes.iter().max()?;
    let mut leaders = (0..SEATS).filter(|seat| sizes[*seat] == most);
    leaders
        .next()
        .filter(|_| most > 0 && leaders.next().is_none())
}
