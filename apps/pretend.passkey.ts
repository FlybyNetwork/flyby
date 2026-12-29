// Passkeys and an account of one, for tests.

export const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

/** An account that this site made, as Stellar's test network had it on 28 December 2026: its state, its one rule, and the call that made it. */
export const REAL = {
  state: "AAAAEwAAAADFFNNepn6uqb/B+zMnhUwMBhEbwd3r1P4hfFBMEAS54QAAAAEAAAADAAAAEAAAAAEAAAABAAAADwAAAAVDb3VudAAAAAAAAAMAAAABAAAAEAAAAAEAAAABAAAADwAAAAZOZXh0SWQAAAAAAAMAAAABAAAAEAAAAAEAAAABAAAADwAAAAxOZXh0U2lnbmVySWQAAAADAAAAAQ==",
  made: "AAAAAwAAAAAAAAAAAAAAAAB+Onv0YiEAygRM9ujrPPTXBqU7uGocHhF/RUOMZXXLNBBHnghw2EGZ4G6AZgp4Zr2mRKp/gDr0/IEhx0W2dWUAAAAAxRTTXqZ+rqm/wfszJ4VMDAYRG8Hd69T+IXxQTBAEueEAAAACAAAAEAAAAAEAAAABAAAAEAAAAAEAAAADAAAADwAAAAhFeHRlcm5hbAAAABIAAAABvkUg8H7m3ggRgNo/CI7GqXXawtX6Y8x9asE/hN0z8ocAAAANAAAAYQTnQEz/iqyUw3aAKgm2Mid60OKw+9IfzLNWwq/1iprXfXSCjeB5rfJeOksTmW+HQ6FpTkJW0WsR3bSbLlYzeGuTkeW9FF7vHRcwtu3MPb9y+D6uq4HolAU2+Z864rklTuUAAAAAAAARAAAAAQAAAAA=",
  address: "CBQ7K36D4NIFTSIYIPNK4HHX7N3ELJXQJNW2ZQRIK64RN6PIXEXREZ67",
  rule: "AAAAEQAAAAEAAAAIAAAADwAAAAxjb250ZXh0X3R5cGUAAAAQAAAAAQAAAAEAAAAPAAAAB0RlZmF1bHQAAAAADwAAAAJpZAAAAAAAAwAAAAAAAAAPAAAABG5hbWUAAAAOAAAACG11bHRpc2lnAAAADwAAAAhwb2xpY2llcwAAABAAAAABAAAAAAAAAA8AAAAKcG9saWN5X2lkcwAAAAAAEAAAAAEAAAAAAAAADwAAAApzaWduZXJfaWRzAAAAAAAQAAAAAQAAAAEAAAADAAAAAAAAAA8AAAAHc2lnbmVycwAAAAAQAAAAAQAAAAEAAAAQAAAAAQAAAAMAAAAPAAAACEV4dGVybmFsAAAAEgAAAAG+RSDwfubeCBGA2j8IjsapddrC1fpjzH1qwT+E3TPyhwAAAA0AAABhBOdATP+KrJTDdoAqCbYyJ3rQ4rD70h/Ms1bCr/WKmtd9dIKN4Hmt8l46SxOZb4dDoWlOQlbRaxHdtJsuVjN4a5OR5b0UXu8dFzC27cw9v3L4Pq6rgeiUBTb5nzriuSVO5QAAAAAAAA8AAAALdmFsaWRfdW50aWwAAAAAAQ==",
};

/** A passkey as a device makes it. */
export async function device(id = crypto.getRandomValues(new Uint8Array(16))) {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const publicKey = new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey));
  const der = (number: Uint8Array) => {
    let digits = number.slice(number.findIndex(Boolean));
    if (digits[0]! & 0x80) digits = Uint8Array.from([0, ...digits]);
    return [2, digits.length, ...digits];
  };
  const answers = async () => {
    const data = crypto.getRandomValues(new Uint8Array(37));
    const about = new TextEncoder().encode('{"type":"webauthn.get"}');
    const signed = Uint8Array.from([...data, ...new Uint8Array(await crypto.subtle.digest("SHA-256", about))]);
    const plain = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, signed));
    const both = [...der(plain.slice(0, 32)), ...der(plain.slice(32))];
    return { credentialId: text(id), rawResponse: { response: { authenticatorData: text(data), clientDataJSON: text(about), signature: text(Uint8Array.from([48, both.length, ...both])) } } };
  };
  return { id, publicKey, signer: Uint8Array.from([...publicKey, ...id]), answers };
}
