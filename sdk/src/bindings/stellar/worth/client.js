import { Spec, Client as ContractClient } from '@stellar/stellar-sdk/contract';
export class Client extends ContractClient {
    options;
    constructor(options) {
        super(new Spec(["AAAABAAAAB9UaGUgZmlyc3QgZm91ciBhcmUgdGhlIGd1YXJkJ3MuAAAAAAAAAAAFRXJyb3IAAAAAAAAFAAAAOEZld2VyIHRoYW4gdGhyZWUgb3JhY2xlcyBoYXZlIGEgcHJpY2UgdGhhdCBpcyBub3Qgc3RhbGUuAAAABlRvb0ZldwAAAAAAAQAAAClUaHJlZSBoYXZlIG9uZSwgYnV0IG5vdCB0aHJlZSB0aGF0IGFncmVlLgAAAAAAAAVBcGFydAAAAAAAAAIAAAAiVGhlIGd1YXJkIGRvZXMgbm90IGhhdmUgdGhlIGFzc2V0LgAAAAAAB1Vua25vd24AAAAAAwAAACtUaGUgZ3VhcmQgY291bGQgbm90IGFzayBvbmUgb2YgaXRzIG9yYWNsZXMuAAAAAAZGYWlsZWQAAAAAAAQAAAAoVGhlIGFtb3VudCB0aW1lcyB0aGUgcHJpY2UgZG9lcyBub3QgZml0LgAAAAhUb29MYXJnZQAAAAU=", "AAAABQAAAAAAAAAAAAAABVdvcnRoAAAAAAAAAQAAAAV3b3J0aAAAAAAAAAMAAAAAAAAABWFzc2V0AAAAAAAAEQAAAAEAAAAAAAAABmFtb3VudAAAAAAACwAAAAAAAAAAAAAAB2RvbGxhcnMAAAAACwAAAAAAAAAC", "AAAAAAAAADJJbiBkb2xsYXJzLCB3aXRoIGFzIG1hbnkgZGVjaW1hbHMgYXMgYGFtb3VudGAgaGFzLgAAAAAABXdvcnRoAAAAAAAAAgAAAAAAAAAFYXNzZXQAAAAAAAARAAAAAAAAAAZhbW91bnQAAAAAAAsAAAABAAAD6QAAAAsAAAfQAAAABUVycm9yAAAA", "AAAAAAAAAEFGaXhlZCBoZXJlLCBhcyB3aG9ldmVyIGNvdWxkIHBpY2sgdGhlIGd1YXJkIGNvdWxkIHBpY2sgdGhlIHByaWNlLgAAAAAAAA1fX2NvbnN0cnVjdG9yAAAAAAAAAQAAAAAAAAAFZ3VhcmQAAAAAAAATAAAAAA=="]), options);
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
