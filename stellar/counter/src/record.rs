//! The record that goes to the session and back, and its rule. Both contracts compile this file.

super::record! {
    pub struct Count {
        pub total: u64,
    }
}

impl Count {
    pub fn new() -> Self {
        Self { total: 0 }
    }

    pub fn add(&mut self, amount: u64) {
        self.total += amount;
    }
}
