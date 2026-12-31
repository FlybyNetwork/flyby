//! What goes to the session and back, and what a round adds up. Both contracts compile this file.

super::record! {
    /// How many rounds each side won, and how many nobody did. This is what Stellar keeps.
    pub struct Rounds {
        pub red: u32,
        pub blue: u32,
        pub even: u32,
    }
}

super::record! {
    /// The presses of the round that is on. Only the session has them.
    pub struct Presses {
        pub red: u32,
        pub blue: u32,
    }
}

impl Rounds {
    /// The round that is on or comes next, from 1.
    pub fn number(&self) -> u32 {
        self.red + self.blue + self.even + 1
    }
}
