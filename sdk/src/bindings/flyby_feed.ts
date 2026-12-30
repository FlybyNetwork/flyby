// Generated from flyby_feed.rv32a - FlybyFeed interface v0.1.0
// Generated from flyby_feed.rv32a - FlybyMoments interface v0.1.0
// DO NOT EDIT. Re-run codegen to update.

import * as __gh_protocol from "@thruputchain/protocol";
import * as __gh_protocol_utils from "@thruputchain/protocol/utils";
import * as __gh_contract_spec from "@thruputchain/contract-spec";
import * as __gh_client_contract from "@thruputchain/client/contract";

const __gh_s = __gh_contract_spec.contractSpecString;

const __gh_entrypoints = {
  FlybyFeed: {
    v0_1: {
      initialize: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("f85d14cc2f3cd012")),
      push: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("b0300750cb273b60")),
      quote: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("f741261727408345")),
      range: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("64120411606c0f6a")),
    },
  },
  FlybyMoments: {
    v0_1: {
      first: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("94db0a3152faaf45")),
      pushApart: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("3855bae24b13db13")),
      seenSince: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("fad19ae155a8e3f5")),
    },
  },
} as const;

export namespace flyby_engine {

  export namespace v0_1 {

    export type FeedError = 1n | 2n | 3n | 4n;

    export interface Moment { "quote": __gh_codegen.flyby_engine$v0_1$Quote; "low": bigint; "high": bigint; "apart": boolean; "seen": bigint; }

    export interface Quote { "price": bigint; "at": bigint; "since": bigint; "fast": bigint; "slow": bigint; }

    export interface Range { "low": bigint; "high": bigint; "complete": boolean; }

    export interface PriceEvent extends __gh_client_contract.DecodedContractEvent<
      "PriceEvent",
      {  },
      { "price": bigint; "at": bigint }
    > {}

    export type PriceEventFilter = globalThis.Record<string, never>;
  }
}

export namespace FlybyFeed {

  export namespace v0_1 {

    export interface InitializeArgs {
      keeper: __gh_protocol.ContractAddress;
    }
    export type InitializeResult = void;

    export interface PushArgs {
      price: bigint;
      seen: bigint;
      until: bigint;
    }
    export type PushResult = void;

    export type QuoteArgs = void;
    export type QuoteResult = __gh_codegen.flyby_engine$v0_1$Quote | null;

    export interface RangeArgs {
      from: bigint;
      seconds: bigint;
    }
    export type RangeResult = __gh_codegen.flyby_engine$v0_1$Range | null;

    export type DeclaredException =
      {
        kind: "declared";
        name: "FeedError";
        selector: 0x407d25135e662335n;
        value: __gh_codegen.flyby_engine$v0_1$FeedError;
      };
    export type Exception = __gh_client_contract.ContractException<DeclaredException>;
  }
}

export namespace FlybyMoments {

  export namespace v0_1 {

    export interface FirstArgs {
      at: bigint;
    }
    export type FirstResult = __gh_codegen.flyby_engine$v0_1$Moment | null;

    export interface PushApartArgs {
      price: bigint;
      seen: bigint;
      until: bigint;
    }
    export type PushApartResult = void;

    export interface SeenSinceArgs {
      at: bigint;
    }
    export type SeenSinceResult = __gh_codegen.flyby_engine$v0_1$Moment | null;

    export type DeclaredException = never;
    export type Exception = __gh_client_contract.ContractException<DeclaredException>;
  }
}

export const spec: __gh_client_contract.ContractSpec = {
  interfaces: [
    {
      name: __gh_s("FlybyFeed"),
      vers: __gh_s("0.1.0"),
      throws: [
        { selector: 0x407d25135e662335n, ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("FeedError") }, args: [] } } },
      ],
      methods: [
        {
          name: __gh_s("initialize"),
          args: [
            { name: __gh_s("keeper"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("push"),
          args: [
            { name: __gh_s("price"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("seen"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("until"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("quote"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Quote") }, args: [] } } },
          effect: __gh_client_contract.ContractMethodEffect.EffectReadOnly,
        },
        {
          name: __gh_s("range"),
          args: [
            { name: __gh_s("from"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("seconds"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Range") }, args: [] } } },
          effect: __gh_client_contract.ContractMethodEffect.EffectReadOnly,
        },
      ],
    },
    {
      name: __gh_s("FlybyMoments"),
      vers: __gh_s("0.1.0"),
      throws: [
      ],
      methods: [
        {
          name: __gh_s("first"),
          args: [
            { name: __gh_s("at"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Moment") }, args: [] } } },
          effect: __gh_client_contract.ContractMethodEffect.EffectReadOnly,
        },
        {
          name: __gh_s("push_apart"),
          args: [
            { name: __gh_s("price"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("seen"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("until"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("seen_since"),
          args: [
            { name: __gh_s("at"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Moment") }, args: [] } } },
          effect: __gh_client_contract.ContractMethodEffect.EffectReadOnly,
        },
      ],
    },
  ],
  type_defs: [
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefEnum,
      enum_def: {
        name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("FeedError") },
        variants: [
          { name: __gh_s("AlreadyInitialized"), value: 1n },
          { name: __gh_s("NotKeeper"), value: 2n },
          { name: __gh_s("BadPrice"), value: 3n },
          { name: __gh_s("TooLate"), value: 4n },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Moment") },
        type_params: [],
        fields: [
          { name: __gh_s("quote"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Quote") }, args: [] } } },
          { name: __gh_s("low"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("high"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("apart"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
          { name: __gh_s("seen"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Quote") },
        type_params: [],
        fields: [
          { name: __gh_s("price"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("at"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("since"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("fast"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("slow"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Range") },
        type_params: [],
        fields: [
          { name: __gh_s("low"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("high"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("complete"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
        ],
      },
    },
  ],
  events: [
    {
      name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("PriceEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("cc8affd99a9d420672445faff013e04842b8eb4d989c0d3e38de6858c527f59d")),
      topics: [
      ],
      fields: [
        { name: __gh_s("price"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("at"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
      ],
    },
  ],
};

const __gh_codecs = __gh_client_contract.createContractCodecContext(spec.type_defs);

export const FlybyFeed = {
  v0_1: {
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    initialize: __gh_client_contract.defineContractMethod<
      FlybyFeed.v0_1.InitializeArgs,
      FlybyFeed.v0_1.InitializeResult,
      FlybyFeed.v0_1.DeclaredException
    >({
      interfaceName: "FlybyFeed",
      interfaceVersion: "0.1.0",
      abiName: "initialize",
      publicName: "initialize",
      entrypoint: __gh_entrypoints.FlybyFeed.v0_1.initialize,
      effect: spec.interfaces[0]!.methods[0]!.effect,
      args: [
        {
          abiName: "keeper",
          publicName: "keeper",
          type: spec.interfaces[0]!.methods[0]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[0]!.return_type,
      throws: [
        {
          selector: 0x407d25135e662335n,
          name: "FeedError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    push: __gh_client_contract.defineContractMethod<
      FlybyFeed.v0_1.PushArgs,
      FlybyFeed.v0_1.PushResult,
      FlybyFeed.v0_1.DeclaredException
    >({
      interfaceName: "FlybyFeed",
      interfaceVersion: "0.1.0",
      abiName: "push",
      publicName: "push",
      entrypoint: __gh_entrypoints.FlybyFeed.v0_1.push,
      effect: spec.interfaces[0]!.methods[1]!.effect,
      args: [
        {
          abiName: "price",
          publicName: "price",
          type: spec.interfaces[0]!.methods[1]!.args[0]!.ty,
        },
        {
          abiName: "seen",
          publicName: "seen",
          type: spec.interfaces[0]!.methods[1]!.args[1]!.ty,
        },
        {
          abiName: "until",
          publicName: "until",
          type: spec.interfaces[0]!.methods[1]!.args[2]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[1]!.return_type,
      throws: [
        {
          selector: 0x407d25135e662335n,
          name: "FeedError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: readOnly. Author declaration; not compiler/runtime enforced. */
    quote: __gh_client_contract.defineContractMethod<
      FlybyFeed.v0_1.QuoteArgs,
      FlybyFeed.v0_1.QuoteResult,
      FlybyFeed.v0_1.DeclaredException
    >({
      interfaceName: "FlybyFeed",
      interfaceVersion: "0.1.0",
      abiName: "quote",
      publicName: "quote",
      entrypoint: __gh_entrypoints.FlybyFeed.v0_1.quote,
      effect: spec.interfaces[0]!.methods[2]!.effect,
      args: [
      ],
      returnType: spec.interfaces[0]!.methods[2]!.return_type,
      throws: [
        {
          selector: 0x407d25135e662335n,
          name: "FeedError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: readOnly. Author declaration; not compiler/runtime enforced. */
    range: __gh_client_contract.defineContractMethod<
      FlybyFeed.v0_1.RangeArgs,
      FlybyFeed.v0_1.RangeResult,
      FlybyFeed.v0_1.DeclaredException
    >({
      interfaceName: "FlybyFeed",
      interfaceVersion: "0.1.0",
      abiName: "range",
      publicName: "range",
      entrypoint: __gh_entrypoints.FlybyFeed.v0_1.range,
      effect: spec.interfaces[0]!.methods[3]!.effect,
      args: [
        {
          abiName: "from",
          publicName: "from",
          type: spec.interfaces[0]!.methods[3]!.args[0]!.ty,
        },
        {
          abiName: "seconds",
          publicName: "seconds",
          type: spec.interfaces[0]!.methods[3]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[3]!.return_type,
      throws: [
        {
          selector: 0x407d25135e662335n,
          name: "FeedError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export const FlybyMoments = {
  v0_1: {
    /** Declared effect: readOnly. Author declaration; not compiler/runtime enforced. */
    first: __gh_client_contract.defineContractMethod<
      FlybyMoments.v0_1.FirstArgs,
      FlybyMoments.v0_1.FirstResult,
      FlybyMoments.v0_1.DeclaredException
    >({
      interfaceName: "FlybyMoments",
      interfaceVersion: "0.1.0",
      abiName: "first",
      publicName: "first",
      entrypoint: __gh_entrypoints.FlybyMoments.v0_1.first,
      effect: spec.interfaces[1]!.methods[0]!.effect,
      args: [
        {
          abiName: "at",
          publicName: "at",
          type: spec.interfaces[1]!.methods[0]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[0]!.return_type,
      throws: [
      ],
      codecs: __gh_codecs,
    }),
    pushApart: __gh_client_contract.defineContractMethod<
      FlybyMoments.v0_1.PushApartArgs,
      FlybyMoments.v0_1.PushApartResult,
      FlybyMoments.v0_1.DeclaredException
    >({
      interfaceName: "FlybyMoments",
      interfaceVersion: "0.1.0",
      abiName: "push_apart",
      publicName: "pushApart",
      entrypoint: __gh_entrypoints.FlybyMoments.v0_1.pushApart,
      effect: spec.interfaces[1]!.methods[1]!.effect,
      args: [
        {
          abiName: "price",
          publicName: "price",
          type: spec.interfaces[1]!.methods[1]!.args[0]!.ty,
        },
        {
          abiName: "seen",
          publicName: "seen",
          type: spec.interfaces[1]!.methods[1]!.args[1]!.ty,
        },
        {
          abiName: "until",
          publicName: "until",
          type: spec.interfaces[1]!.methods[1]!.args[2]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[1]!.return_type,
      throws: [
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: readOnly. Author declaration; not compiler/runtime enforced. */
    seenSince: __gh_client_contract.defineContractMethod<
      FlybyMoments.v0_1.SeenSinceArgs,
      FlybyMoments.v0_1.SeenSinceResult,
      FlybyMoments.v0_1.DeclaredException
    >({
      interfaceName: "FlybyMoments",
      interfaceVersion: "0.1.0",
      abiName: "seen_since",
      publicName: "seenSince",
      entrypoint: __gh_entrypoints.FlybyMoments.v0_1.seenSince,
      effect: spec.interfaces[1]!.methods[2]!.effect,
      args: [
        {
          abiName: "at",
          publicName: "at",
          type: spec.interfaces[1]!.methods[2]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[2]!.return_type,
      throws: [
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export const flyby_engine = {
  v0_1: {
    FeedError: {
      "AlreadyInitialized": 1n,
      "NotKeeper": 2n,
      "BadPrice": 3n,
      "TooLate": 4n,
    },
    PriceEvent: __gh_client_contract.defineContractEvent<
      "PriceEvent",
      flyby_engine.v0_1.PriceEvent["topics"],
      flyby_engine.v0_1.PriceEvent["fields"],
      flyby_engine.v0_1.PriceEventFilter
    >({
      name: "PriceEvent",
      signature: spec.events[0]!.signature,
      topics: [
      ],
      fields: [
        { name: "price", type: spec.events[0]!.fields[0]!.ty },
        { name: "at", type: spec.events[0]!.fields[1]!.ty },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export type FlybyFeedEvent = flyby_engine.v0_1.PriceEvent;

export function decodeEvent(__gh_event: { topics: globalThis.Uint8Array[]; data: globalThis.Uint8Array }): FlybyFeedEvent | null {
  return flyby_engine.v0_1.PriceEvent.decode(__gh_event);
}

// The types the namespaces above refer to, under names no declaration can capture.
export namespace __gh_codegen {
  export type flyby_engine$v0_1$FeedError = flyby_engine.v0_1.FeedError;
  export type flyby_engine$v0_1$Moment = flyby_engine.v0_1.Moment;
  export type flyby_engine$v0_1$Quote = flyby_engine.v0_1.Quote;
  export type flyby_engine$v0_1$Range = flyby_engine.v0_1.Range;
}
