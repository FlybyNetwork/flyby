//! What an operator's owner may do, and the way out for players, at the same time.

use super::*;

#[test]
fn nothing_an_owner_does_keeps_anyone_in_a_silent_session() {
    let w = world();
    let op = w.operator(1, 1);
    let home = Address::generate(&w.env);
    w.put(op, 0, 600);
    w.put(op, 1, 400);
    let next = Address::generate(&w.env);
    w.hub.set_limit(&op, &w.token, &0);
    w.hub.offer_owner(&op, &next);
    let from = w.hub.request_closing(&op);
    assert_eq!(from, w.env.ledger().sequence() + DAY);
    // Neither puts it off, though the pause goes on for longer.
    let until = w.hub.pause(&op, &MOST_PAUSE);
    w.hub.accept_owner(&op);
    assert_eq!(w.hub.request_closing(&op), from);
    w.wait(DAY);
    assert!(until > w.env.ledger().sequence());
    assert_eq!(w.pay_player(op, 0, &home, 600), Err(Some(Error::Paused)));
    w.hub.close(&op);
    // All at once, however little the limit lets go.
    assert_eq!(w.leave(op, 0, &home), Ok(600));
    assert_eq!(w.leave(op, 1, &home), Ok(400));
    assert_eq!(w.leave(op, 0, &home), Err(Some(Error::NothingDue)));
    assert_eq!(w.balance(&w.hub.address), 0);
}

#[test]
fn a_pause_is_not_silence() {
    let w = world();
    let op = w.operator(1, 1);
    let home = Address::generate(&w.env);
    w.put(op, 0, 100);
    w.put(op, 1, 100);
    let early = Err(Ok(Error::TooEarly));
    w.hub.pause(&op, &MOST_PAUSE);
    w.wait(MOST_PAUSE - 1);
    // Nobody asked, so nothing ran out.
    assert_eq!(w.hub.try_close(&op), early);
    let from = w.hub.request_closing(&op);
    w.hub.set_limit(&op, &w.token, &1000);
    // It answers as ever, also at the last moment of a pause.
    let paused = Err(Some(Error::Paused));
    assert_eq!(w.pay_player(op, 1, &home, 100), paused);
    assert_eq!(w.post(op, 1, &[(0, -40), (1, 40)]), Ok(()));
    w.wait(DAY);
    assert!(w.env.ledger().sequence() >= from);
    assert_eq!(w.hub.try_close(&op), early);
    assert_eq!(w.pay_player(op, 1, &home, 140), Ok(140));
    w.check_books(op);
}

#[test]
fn what_a_limit_holds_back_is_paid_once_by_cash_out_or_way_out() {
    let w = world();
    let op = w.operator(1, 1);
    let (cash, home) = (Address::generate(&w.env), Address::generate(&w.env));
    w.put(op, 0, 1000);
    w.hub.set_limit(&op, &w.token, &0);
    assert_eq!(w.pay_player(op, 0, &cash, 600), Ok(100));
    assert_eq!(w.due(op, 0), 900);
    w.check_books(op);
    w.close(op);
    assert_eq!(w.pay_player(op, 0, &cash, 600), Ok(90));
    assert_eq!(w.leave(op, 0, &home), Ok(810));
    w.wait(DAY + 1);
    let nothing_left = Err(Some(Error::Underfunded));
    assert_eq!(w.pay_player(op, 0, &cash, 600), nothing_left);
    assert_eq!((w.balance(&cash), w.balance(&home)), (190, 810));
}
