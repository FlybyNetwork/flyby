use super::*;
use flyby_hub::testutils::TestHub;
use soroban_sdk::testutils::{Address as _, Ledger as _};

struct World {
    chain: Env,
    hub: TestHub,
    house: AuctionClient<'static>,
    seller: Address,
}

fn world() -> World {
    let chain = Env::default();
    chain.mock_all_auths();
    let hub = TestHub::new(&chain);
    let owner = Address::generate(&chain);
    let house = chain.register(Auction, (hub.hub.address.clone(), owner));
    let house = AuctionClient::new(&chain, &house);
    house.set_session(&hub.operator, &BytesN::from_array(&chain, &[9; 32]));
    World {
        seller: Address::generate(&chain),
        chain,
        hub,
        house,
    }
}

impl World {
    fn open(&self) -> u64 {
        self.house
            .open(&self.seller, &self.title("A lamp"), &10_000)
    }

    fn title(&self, title: &str) -> String {
        String::from_str(&self.chain, title)
    }

    fn end(&self, id: u64, state: &Bytes) -> bool {
        let auction = self.house.lot(&id).auction;
        let (app, key) = (&self.house.address, &key(&self.chain, id));
        self.hub.commit(app, key, auction, 1, state, true, None)
    }

    fn sold(&self, buyer: &Address, price: i128) -> Bytes {
        let mut state = Bytes::from_array(&self.chain, &price.to_be_bytes());
        state.append(&buyer.clone().to_xdr(&self.chain));
        state
    }
}

#[test]
fn a_lot_is_sold_once() {
    let w = world();
    let (lamp, second) = (w.open(), w.open());
    assert_eq!((lamp, second), (0, 1));
    assert!(!w.house.lot(&lamp).over);
    let buyer = Address::generate(&w.chain);
    assert!(w.end(lamp, &w.sold(&buyer, 500)));
    let lot = w.house.lot(&lamp);
    assert!(lot.over);
    assert_eq!((lot.buyer, lot.price), (Some(buyer), 500));
    assert!(!w.end(lamp, &w.sold(&w.seller, 1)));
    assert!(w.end(second, &Bytes::new(&w.chain)));
    let lot = w.house.lot(&second);
    assert!(lot.over && lot.buyer.is_none());
}

#[test]
fn a_silent_session_cannot_keep_a_lot() {
    let w = world();
    let lamp = w.open();
    let ready = w.house.cancel(&lamp);
    assert!(w.house.try_rollback(&lamp).is_err());
    w.chain.ledger().set_sequence_number(ready);
    w.house.rollback(&lamp);
    assert!(w.house.lot(&lamp).over);
    assert!(!w.end(lamp, &w.sold(&w.seller, 1)));
    assert_eq!(w.house.lot(&lamp).buyer, None);
}

#[test]
fn lots_come_in_pages() {
    let w = world();
    for _ in 0..23 {
        w.open();
    }
    assert_eq!(w.house.page(&0).len(), 20);
    assert_eq!(w.house.page(&20).len(), 3);
    assert_eq!(w.house.page(&23).len(), 0);
    assert_eq!(w.house.page(&u64::MAX).len(), 0);
}

#[test]
fn odd_lots_and_strangers_are_refused() {
    let w = world();
    let lamp = w.open();
    let open = |title: &str, ms: u32| w.house.try_open(&w.seller, &w.title(title), &ms).is_err();
    assert!(open("", 10_000));
    assert!(open(core::str::from_utf8(&[b'a'; 81]).unwrap(), 10_000));
    assert!(open("Too short", 9_999));
    assert!(open("Too long", 86_400_001));
    w.chain.set_auths(&[]);
    assert!(open("Not mine", 10_000));
    assert!(w.house.try_cancel(&lamp).is_err());
    assert!(w.house.try_rollback(&lamp).is_err());
    let state = w.sold(&w.seller, 1);
    assert!(w
        .house
        .try_flyby_undelegate(&key(&w.chain, lamp), &state)
        .is_err());
}
