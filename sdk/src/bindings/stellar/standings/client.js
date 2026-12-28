import { Spec, Client as ContractClient } from '@stellar/stellar-sdk/contract';
export class Client extends ContractClient {
    options;
    constructor(options) {
        super(new Spec(["AAAABAAAAAAAAAAAAAAABUVycm9yAAAAAAAAAgAAACZUaGUgcm9vbSBpcyBhbHJlYWR5IGF3YXkgb24gYSBzZXNzaW9uLgAAAAAABE9wZW4AAAABAAAAAAAAAAhCYWRTdGF0ZQAAAAI=", "AAAAAQAAAAAAAAAAAAAABldpbm5lcgAAAAAAAgAAACNUaGUgcGxheWVyJ3MgYWRkcmVzcyBvbiB0aGUgZW5naW5lLgAAAAAGcGxheWVyAAAAAAPuAAAAIAAAAAAAAAAEd2lucwAAAAQ=", "AAAAAAAAABxIYW5kcyB0aGUgcm9vbSB0byBhIHNlc3Npb24uAAAABG9wZW4AAAACAAAAAAAAAAhvcGVyYXRvcgAAAAQAAAAAAAAACmVuZ2luZV9hcHAAAAAAA+4AAAAgAAAAAQAAA+kAAAAGAAAH0AAAAAVFcnJvcgAAAA==", "AAAAAAAAAChBc2tzIHRoZSBzZXNzaW9uIHRvIGJyaW5nIHRoZSByb29tIGhvbWUuAAAABWNsb3NlAAAAAAAAAAAAAAEAAAAE", "AAAAAAAAAD9UYWtlcyB0aGUgcm9vbSBiYWNrIGZyb20gYSBzZXNzaW9uIHRoYXQgZGlkIG5vdCBhbnN3ZXIgYGNsb3NlYC4AAAAACHJvbGxiYWNrAAAAAAAAAAA=", "AAAAAAAAADxUaGUgYmVzdCBwbGF5ZXJzLCBiZXN0IGZpcnN0LCBhcyBvZiB0aGUgbGFzdCBmaW5pc2hlZCByb3VuZC4AAAAJc3RhbmRpbmdzAAAAAAAAAAAAAAEAAAPpAAAD6gAAB9AAAAAGV2lubmVyAAAAAAfQAAAABUVycm9yAAAA", "AAAAAAAAAAAAAAANX19jb25zdHJ1Y3RvcgAAAAAAAAIAAAAAAAAAA2h1YgAAAAATAAAAAAAAAARob3N0AAAAEwAAAAA=", "AAAAAAAAAAAAAAAQZmx5YnlfdW5kZWxlZ2F0ZQAAAAIAAAAAAAAAA2tleQAAAAAOAAAAAAAAAAVzdGF0ZQAAAAAAAA4AAAABAAAD6QAAAAIAAAfQAAAABUVycm9yAAAA"]), options);
        this.options = options;
    }
    static deploy(args, options) {
        return ContractClient.deploy(args, options);
    }
    fromJson = {
        open: this.txFromJson, close: this.txFromJson, rollback: this.txFromJson, standings: this.txFromJson, flyby_undelegate: this.txFromJson
    };
    /** @deprecated Use fromJson instead. */
    fromJSON = this.fromJson;
}
