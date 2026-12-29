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
            .open(&self.seller, &self.title("A lamp"), &LEAST, &10_000)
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
fn every_honest_end_passes_the_check() {
    let w = world();
    let buyers = [
        Address::generate(&w.chain),
        w.house.address.clone(),
        w.seller.clone(),
        // An account's address is longer than a contract's.
        Address::from_str(
            &w.chain,
            "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF",
        ),
    ];
    for top in [LEAST, 1 << 50, i128::MAX] {
        // A bid is above zero and at most `top`: the session's contract opens no other.
        for price in [1, LEAST - 1, LEAST, top] {
            for buyer in &buyers {
                let id = w.house.open(&w.seller, &w.title("A lamp"), &top, &10_000);
                assert!(w.end(id, &w.sold(buyer, price)));
                assert_eq!(w.house.lot(&id).price, price);
            }
        }
        let id = w.house.open(&w.seller, &w.title("A lamp"), &top, &10_000);
        // Also after the seller called it off, and however late.
        w.house.cancel(&id);
        w.chain.ledger().with_mut(|l| l.sequence_number += 100_000);
        assert!(w.end(id, &Bytes::new(&w.chain)));
        assert_eq!(w.house.lot(&id).buyer, None);
    }
}

#[test]
fn a_sale_against_the_signed_terms_is_refused_and_the_honest_one_still_lands() {
    let w = world();
    let lamp = w.open();
    let buyer = Address::generate(&w.chain);
    for price in [LEAST + 1, i128::MAX, 0, -1, i128::MIN] {
        assert!(!w.end(lamp, &w.sold(&buyer, price)));
    }
    let good = w.sold(&buyer, LEAST);
    for bad in [good.slice(..15), good.slice(..16), good.slice(..20)] {
        assert!(!w.end(lamp, &bad));
    }
    assert!(!w.house.lot(&lamp).over);
    assert!(w.end(lamp, &good));
    assert_eq!(w.house.lot(&lamp).buyer, Some(buyer));
}

#[test]
fn a_lot_says_whose_session_it_went_to() {
    let w = world();
    let lamp = w.open();
    let other = w.hub.hub.register_operator(
        &Address::generate(&w.chain),
        &soroban_sdk::vec![&w.chain, BytesN::from_array(&w.chain, &[7; 32])],
        &1,
    );
    w.house
        .set_session(&other, &BytesN::from_array(&w.chain, &[8; 32]));
    let vase = w.open();
    let (lamp, vase) = (w.house.lot(&lamp), w.house.lot(&vase));
    // The number alone would lead to the other one.
    assert_eq!(lamp.auction, vase.auction);
    assert_eq!((lamp.operator, vase.operator), (w.hub.operator, other));
}

#[test]
fn a_seller_cannot_take_back_a_lot_that_may_have_been_paid_for() {
    let w = world();
    let lamp = w.open();
    let ready = w.house.cancel(&lamp);
    w.chain.ledger().set_sequence_number(ready + 1);
    // However late it comes, what the session made of it counts.
    assert!(!w.house.lot(&lamp).over);
    assert!(w.end(lamp, &w.sold(&w.seller, 1)));
    assert_eq!(w.house.lot(&lamp).buyer, Some(w.seller.clone()));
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
    let offer = |title: &str, top: i128, ms: u32| {
        let opened = w.house.try_open(&w.seller, &w.title(title), &top, &ms);
        opened.is_err()
    };
    let open = |title: &str, ms: u32| offer(title, LEAST, ms);
    assert!(open("", 10_000));
    assert!(open(core::str::from_utf8(&[b'a'; 81]).unwrap(), 10_000));
    assert!(open("Too short", 9_999));
    assert!(open("Too long", 3_600_001));
    assert!(offer("Too cheap", LEAST - 1, 10_000));
    assert!(!offer("Just right", LEAST, 10_000));
    w.chain.set_auths(&[]);
    assert!(open("Not mine", 10_000));
    assert!(w.house.try_cancel(&lamp).is_err());
    let state = w.sold(&w.seller, 1);
    assert!(w
        .house
        .try_flyby_undelegate(&key(&w.chain, lamp), &state)
        .is_err());
}
