import { Spec, Client as ContractClient } from '@stellar/stellar-sdk/contract';
export class Client extends ContractClient {
    options;
    constructor(options) {
        super(new Spec(["AAAAAgAAAAAAAAAAAAAABUFzc2V0AAAAAAAAAgAAAAEAAAAAAAAAB1N0ZWxsYXIAAAAAAQAAABMAAAABAAAAAAAAAAVPdGhlcgAAAAAAAAEAAAAR", "AAAABAAAAAAAAAAAAAAABUVycm9yAAAAAAAAAwAAAEpPbmUgb2YgdGhlIG9yYWNsZXMgZG9lcyBub3QgaGF2ZSB0aGUgYXNzZXQsIG9yIG5vIHByaWNlIGFib3ZlIHplcm8gZm9yIGl0LgAAAAAAB05vUHJpY2UAAAAAAQAAAAAAAAAGVG9vT2xkAAAAAAACAAAAG1RoZSB0d28gYXJlIG92ZXIgMTAlIGFwYXJ0LgAAAAAIRGlzYWdyZWUAAAAD", "AAAABQAAAAAAAAAAAAAABVdvcnRoAAAAAAAAAQAAAAV3b3J0aAAAAAAAAAMAAAAAAAAABWFzc2V0AAAAAAAH0AAAAAVBc3NldAAAAAAAAAEAAAAAAAAABmFtb3VudAAAAAAACwAAAAAAAAAAAAAAB2RvbGxhcnMAAAAACwAAAAAAAAAC", "AAAAAAAAADJJbiBkb2xsYXJzLCB3aXRoIGFzIG1hbnkgZGVjaW1hbHMgYXMgYGFtb3VudGAgaGFzLgAAAAAABXdvcnRoAAAAAAAAAgAAAAAAAAAFYXNzZXQAAAAAAAfQAAAABUFzc2V0AAAAAAAAAAAAAAZhbW91bnQAAAAAAAsAAAABAAAD6QAAAAsAAAfQAAAABUVycm9yAAAA", "AAAAAAAAAENGaXhlZCBoZXJlLCBhcyB3aG9ldmVyIGNvdWxkIHBpY2sgdGhlIG9yYWNsZXMgY291bGQgcGljayB0aGUgcHJpY2UuAAAAAA1fX2NvbnN0cnVjdG9yAAAAAAAAAgAAAAAAAAAGb3JhY2xlAAAAAAATAAAAAAAAAAZzZWNvbmQAAAAAABMAAAAA"]), options);
        this.options = options;
    }
    static deploy(args, options) {
        return ContractClient.deploy(args, options);
    }
    fromJson = {
        worth: this.txFromJson
    };
    /** @deprecated Use fromJson instead. */
    fromJSON = this.fromJson;
    /**
     * Parse a raw contract event (topics + data) into a typed {@link ContractEvent}.
     */
    parseEvent(topics, data) {
        return this.spec.parseEvent(topics, data);
    }
    /**
     * Build a topics filter row for the "Worth" event, for use in `Api.EventFilter.topics` when calling `server.getEvents`. Omitted fields match any value.
     */
    worthEventFilter(topicValues) {
        return this.spec.eventTopicFilter("Worth", topicValues);
    }
}
