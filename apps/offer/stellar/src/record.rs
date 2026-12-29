//! What goes to the session and back: the prices, and the rule they follow. Both contracts compile this file.

super::record! {
    pub struct Prices {
        pub sell_price: u32,
        pub buy_price: u32,
    }
}

pub fn allowed(sell_price: u32, buy_price: u32) -> bool {
    sell_price != 0 && buy_price != 0
}
