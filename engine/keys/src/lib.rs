//! Session keys: whom a key in a page acts for, as signed by that Stellar account.
#![cfg_attr(not(feature = "dev"), no_std)]

extern crate alloc;

use alloc::format;
use alloc::string::String;
use flyby_engine::*;
use thruput_sdk::crypto::{sha256, verify_signature_ed25519};
use thruput_sdk::storage::{Deletable, Map, Value};
use thruput_sdk::*;

thruput_sdk::declare_mock_contract!();

const SECOND: u64 = 1_000_000_000;
/// The longest a key can act, in seconds: 30 days.
pub const LONGEST: u64 = 2_592_000;
/// How old a signature may be when it arrives, and how far ahead a wallet's clock.
pub const FRESH: u64 = 600;
/// What wallets put before a message they sign: SEP-53.
const PREFIX: &str = "Stellar Signed Message:\n";

/// What the owner reads and signs. The SDK writes the same.
pub fn message(place: &str, app: &ContractAddress, key: &ContractAddress, pass: &Pass) -> String {
    let Pass { issued, ends, .. } = pass;
    format!(
        "Let a key in this page act for me.\n\nApp: {}\nKey: {}\nSession: {place}\nSigned: {}\nUntil: {}",
        base58_encode(app),
        base58_encode(key),
        date(*issued),
        date(*ends),
    )
}

/// Such as "2026-12-24 09:05:00 UTC".
fn date(unix: u64) -> String {
    let (days, rest) = (unix / 86_400, unix % 86_400);
    // Counted in years that start in March, so that a leap day comes last.
    let days = days + 719_468;
    let era = days / 146_097;
    let day = days % 146_097;
    let year = (day - day / 1460 + day / 36_524 - day / 146_096) / 365;
    let day = day - (365 * year + year / 4 - year / 100);
    let month = (5 * day + 2) / 153;
    let date = day - (153 * month + 2) / 5 + 1;
    let month = if month < 10 { month + 3 } else { month - 9 };
    let year = year + era * 400 + u64::from(month <= 2);
    let (hour, minute, second) = (rest / 3600, rest / 60 % 60, rest % 60);
    format!("{year}-{month:02}-{date:02} {hour:02}:{minute:02}:{second:02} UTC")
}

#[thruput_sdk::storage]
#[cfg_attr(feature = "dev", derive(Debug))]
pub struct Keys {
    place: Value<types::BytesM<128>>,
    /// By app and key.
    passes: Map<(ContractAddress, ContractAddress), Value<Pass>>,
    /// When an account last signed for an app. Kept after a key is gone, so that
    /// nothing signed before can come back.
    signed: Map<(ContractAddress, [u8; 32]), Value<u64>>,
}

#[contract]
impl FlybyKeys for Keys {
    fn initialize(&mut self, place: types::BytesM<128>) {
        ensure(
            self.place.try_get().none_if_missing().is_none(),
            KeysError::AlreadyInitialized,
        );
        self.place.set_exclusive(&place);
    }

    fn place(&self) -> types::BytesM<128> {
        self.place.get()
    }

    fn allow(&mut self, app: &ContractAddress, pass: &Pass, signature: [u8; 64]) {
        let key = get_caller();
        let now = *get_block_timepoint() / SECOND;
        let fresh = pass.issued <= now + FRESH && now <= pass.issued.saturating_add(FRESH);
        ensure(fresh, KeysError::BadTime);
        let lasts = pass.ends > now && pass.ends <= pass.issued + LONGEST;
        ensure(lasts, KeysError::BadTime);

        let place = self.place.get();
        let place = core::str::from_utf8(place.as_slice()).unwrap_or_default();
        let text = format!("{PREFIX}{}", message(place, app, &key, pass));
        let hash = sha256(text.as_bytes());
        let (account, signature) = (pass.account.into(), signature.into());
        ensure(
            verify_signature_ed25519(&account, &signature, hash.as_slice()),
            KeysError::BadSignature,
        );

        let mut signed = self.signed.at_mut(&(*app, pass.account));
        let last = signed.try_get().none_if_missing().unwrap_or(0);
        ensure(pass.issued > last, KeysError::Replaced);
        signed.set_exclusive(&pass.issued);
        self.passes.at_mut(&(*app, key)).set_exclusive(pass);
        log_event(&PassEvent {
            app: *app,
            key,
            account: pass.account,
            ends: pass.ends,
        });
    }

    fn leave(&mut self, app: &ContractAddress) {
        let key = get_caller();
        let mut slot = self.passes.at_mut(&(*app, key));
        let pass = slot.try_get().none_if_missing();
        let pass = pass.or_throw(KeysError::NoPass);
        slot.delete_exclusive();
        log_event(&PassEvent {
            app: *app,
            key,
            account: pass.account,
            ends: 0,
        });
    }

    fn account(&self, app: &ContractAddress, key: &ContractAddress) -> Option<StellarAddress> {
        let pass = self.passes.at(&(*app, *key)).try_get().none_if_missing()?;
        let last = self.signed.at(&(*app, pass.account)).get();
        let now = *get_block_timepoint() / SECOND;
        (pass.issued == last && now < pass.ends).then_some(StellarAddress::Account(pass.account))
    }
}
