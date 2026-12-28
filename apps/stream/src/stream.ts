// Generated from stream.rv32a - FlybyApp interface v0.1.0
// Generated from stream.rv32a - FlybyTick interface v0.1.0
// Generated from stream.rv32a - Streams interface v0.1.0
// DO NOT EDIT. Re-run codegen to update.

import * as __gh_protocol from "@thruputchain/protocol";
import * as __gh_protocol_utils from "@thruputchain/protocol/utils";
import * as __gh_contract_spec from "@thruputchain/contract-spec";
import * as __gh_client_contract from "@thruputchain/client/contract";

const __gh_s = __gh_contract_spec.contractSpecString;

const __gh_entrypoints = {
  FlybyApp: {
    v0_1: {
      flybyReceive: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("cfeea54a3b0857b7")),
      flybyRelease: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("309a240177029fe7")),
    },
  },
  FlybyTick: {
    v0_1: {
      flybyTick: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("ae15cfbfbd8e4d8b")),
    },
  },
  Streams: {
    v0_1: {
      close: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("3bd8d042bb72664c")),
      collect: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("73b7e1d6390c044c")),
      fund: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("fc035a3b07577ca1")),
      initialize: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("f02331b5bea71a97")),
      pause: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("811142c1e67a9eee")),
      stream: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("76ef3333963a0815")),
    },
  },
} as const;

export namespace flyby_engine {

  export namespace v0_1 {

    export type StellarAddress =
      { case: "Account"; value: readonly [__gh_client_contract.FixedBytes<32>] }
      | { case: "Contract"; value: readonly [__gh_client_contract.FixedBytes<32>] };
  }
}

export namespace stream {

  export namespace v0_1 {

    export interface Config { "port": __gh_protocol.ContractAddress; "home": __gh_codegen.flyby_engine$v0_1$StellarAddress; "tasks": __gh_protocol.ContractAddress; "token": __gh_protocol.ContractAddress; }

    export interface Stream { "payer": __gh_codegen.flyby_engine$v0_1$StellarAddress; "to": __gh_codegen.flyby_engine$v0_1$StellarAddress; "per_second": bigint; "ends": bigint; "time": bigint; "from": __gh_protocol.ContractAddress; "left": bigint; "owed": bigint; "paid": bigint; "since": bigint; "paused": bigint | null; "over": boolean; }

    export type StreamError = 1n | 2n | 3n | 4n | 5n | 6n | 7n | 8n | 9n;

    export interface CollectEvent extends __gh_client_contract.DecodedContractEvent<
      "CollectEvent",
      { "stream": bigint },
      { "amount": bigint }
    > {}

    export interface CollectEventFilter {
      "stream"?: __gh_client_contract.ContractEventFilterValue<bigint>;
    }

    export interface FundEvent extends __gh_client_contract.DecodedContractEvent<
      "FundEvent",
      { "stream": bigint },
      { "amount": bigint }
    > {}

    export interface FundEventFilter {
      "stream"?: __gh_client_contract.ContractEventFilterValue<bigint>;
    }

    export interface OverEvent extends __gh_client_contract.DecodedContractEvent<
      "OverEvent",
      { "stream": bigint },
      { "earned": bigint; "returned": bigint }
    > {}

    export interface OverEventFilter {
      "stream"?: __gh_client_contract.ContractEventFilterValue<bigint>;
    }

    export interface PauseEvent extends __gh_client_contract.DecodedContractEvent<
      "PauseEvent",
      { "stream": bigint },
      { "paused": boolean }
    > {}

    export interface PauseEventFilter {
      "stream"?: __gh_client_contract.ContractEventFilterValue<bigint>;
    }
  }
}

export namespace FlybyApp {

  export namespace v0_1 {

    export interface FlybyReceiveArgs {
      delegation: bigint;
      app: __gh_codegen.flyby_engine$v0_1$StellarAddress;
      key: globalThis.Uint8Array;
      state: globalThis.Uint8Array;
      data: globalThis.Uint8Array;
    }
    export type FlybyReceiveResult = void;

    export interface FlybyReleaseArgs {
      delegation: bigint;
    }
    export type FlybyReleaseResult = void;

    export type DeclaredException = never;
    export type Exception = __gh_client_contract.ContractException<DeclaredException>;
  }
}

export namespace FlybyTick {

  export namespace v0_1 {

    export interface FlybyTickArgs {
      tag: bigint;
    }
    export type FlybyTickResult = boolean;

    export type DeclaredException = never;
    export type Exception = __gh_client_contract.ContractException<DeclaredException>;
  }
}

export namespace Streams {

  export namespace v0_1 {

    export interface CloseArgs {
      id: bigint;
    }
    export type CloseResult = void;

    export interface CollectArgs {
      id: bigint;
    }
    export type CollectResult = void;

    export interface FundArgs {
      id: bigint;
      amount: bigint;
    }
    export type FundResult = void;

    export interface InitializeArgs {
      config: __gh_codegen.stream$v0_1$Config;
    }
    export type InitializeResult = void;

    export interface PauseArgs {
      id: bigint;
      paused: boolean;
    }
    export type PauseResult = void;

    export interface StreamArgs {
      id: bigint;
    }
    export type StreamResult = __gh_codegen.stream$v0_1$Stream | null;

    export type DeclaredException =
      {
        kind: "declared";
        name: "StreamError";
        selector: 0x98786a28f3e8096dn;
        value: __gh_codegen.stream$v0_1$StreamError;
      };
    export type Exception = __gh_client_contract.ContractException<DeclaredException>;
  }
}

export const spec: __gh_client_contract.ContractSpec = {
  interfaces: [
    {
      name: __gh_s("FlybyApp"),
      vers: __gh_s("0.1.0"),
      throws: [
      ],
      methods: [
        {
          name: __gh_s("flyby_receive"),
          args: [
            { name: __gh_s("delegation"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("app"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
            { name: __gh_s("key"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, max_len: 128n } } },
            { name: __gh_s("state"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, max_len: 4096n } } },
            { name: __gh_s("data"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, max_len: 768n } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("flyby_release"),
          args: [
            { name: __gh_s("delegation"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
      ],
    },
    {
      name: __gh_s("FlybyTick"),
      vers: __gh_s("0.1.0"),
      throws: [
      ],
      methods: [
        {
          name: __gh_s("flyby_tick"),
          args: [
            { name: __gh_s("tag"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Bool },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
      ],
    },
    {
      name: __gh_s("Streams"),
      vers: __gh_s("0.1.0"),
      throws: [
        { selector: 0x98786a28f3e8096dn, ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("stream"), major: __gh_s("0.1"), module_path: __gh_s("stream"), declared: __gh_s("StreamError") }, args: [] } } },
      ],
      methods: [
        {
          name: __gh_s("close"),
          args: [
            { name: __gh_s("id"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("collect"),
          args: [
            { name: __gh_s("id"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("fund"),
          args: [
            { name: __gh_s("id"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("initialize"),
          args: [
            { name: __gh_s("config"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("stream"), major: __gh_s("0.1"), module_path: __gh_s("stream"), declared: __gh_s("Config") }, args: [] } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("pause"),
          args: [
            { name: __gh_s("id"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("paused"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("stream"),
          args: [
            { name: __gh_s("id"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("stream"), major: __gh_s("0.1"), module_path: __gh_s("stream"), declared: __gh_s("Stream") }, args: [] } } },
          effect: null,
        },
      ],
    },
  ],
  type_defs: [
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefUnion,
      union_def: {
        name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") },
        type_params: [],
        cases: [
          {
            name: __gh_s("Account"),
            discriminant: 0n,
            case_type: { v: __gh_contract_spec.ContractUnionCaseKind.UnionCaseTuple, tuple: [{ v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } }] },
          },
          {
            name: __gh_s("Contract"),
            discriminant: 1n,
            case_type: { v: __gh_contract_spec.ContractUnionCaseKind.UnionCaseTuple, tuple: [{ v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } }] },
          },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("stream"), major: __gh_s("0.1"), module_path: __gh_s("stream"), declared: __gh_s("Config") },
        type_params: [],
        fields: [
          { name: __gh_s("port"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("home"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
          { name: __gh_s("tasks"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("token"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("stream"), major: __gh_s("0.1"), module_path: __gh_s("stream"), declared: __gh_s("Stream") },
        type_params: [],
        fields: [
          { name: __gh_s("payer"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
          { name: __gh_s("to"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
          { name: __gh_s("per_second"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("ends"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("time"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("from"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("left"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("owed"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("paid"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("since"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("paused"), ty: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.U64 } } },
          { name: __gh_s("over"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefEnum,
      enum_def: {
        name: { crate_name: __gh_s("stream"), major: __gh_s("0.1"), module_path: __gh_s("stream"), declared: __gh_s("StreamError") },
        variants: [
          { name: __gh_s("AlreadyInitialized"), value: 1n },
          { name: __gh_s("NotAllowed"), value: 2n },
          { name: __gh_s("Stranger"), value: 3n },
          { name: __gh_s("NotHere"), value: 4n },
          { name: __gh_s("BadTerms"), value: 5n },
          { name: __gh_s("BadAmount"), value: 6n },
          { name: __gh_s("TooLate"), value: 7n },
          { name: __gh_s("TooLittle"), value: 8n },
          { name: __gh_s("NotOver"), value: 9n },
        ],
      },
    },
  ],
  events: [
    {
      name: { crate_name: __gh_s("stream"), major: __gh_s("0.1"), module_path: __gh_s("stream"), declared: __gh_s("CollectEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("050ef34c91dd43084712d7d618ca550babba837b332343a6d3fca937e8c7d9bb")),
      topics: [
        { name: __gh_s("stream"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
      ],
      fields: [
        { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
      ],
    },
    {
      name: { crate_name: __gh_s("stream"), major: __gh_s("0.1"), module_path: __gh_s("stream"), declared: __gh_s("FundEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("e00ce6f368fd6086810310aee12364cf6cc59f36c97bf50ab89296c1d5232c06")),
      topics: [
        { name: __gh_s("stream"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
      ],
      fields: [
        { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
      ],
    },
    {
      name: { crate_name: __gh_s("stream"), major: __gh_s("0.1"), module_path: __gh_s("stream"), declared: __gh_s("OverEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("15d394f4cbe9fff0073bb8b25ecacbfa7d3f8d1da0047c1b3c883d7255d9b370")),
      topics: [
        { name: __gh_s("stream"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
      ],
      fields: [
        { name: __gh_s("earned"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
        { name: __gh_s("returned"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
      ],
    },
    {
      name: { crate_name: __gh_s("stream"), major: __gh_s("0.1"), module_path: __gh_s("stream"), declared: __gh_s("PauseEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("1b2a1224f59064a08314a639ea69e51751c823c76996285facd4942fcd803b9c")),
      topics: [
        { name: __gh_s("stream"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
      ],
      fields: [
        { name: __gh_s("paused"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
      ],
    },
  ],
};

const __gh_codecs = __gh_client_contract.createContractCodecContext(spec.type_defs);

export const FlybyApp = {
  v0_1: {
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    flybyReceive: __gh_client_contract.defineContractMethod<
      FlybyApp.v0_1.FlybyReceiveArgs,
      FlybyApp.v0_1.FlybyReceiveResult,
      FlybyApp.v0_1.DeclaredException
    >({
      interfaceName: "FlybyApp",
      interfaceVersion: "0.1.0",
      abiName: "flyby_receive",
      publicName: "flybyReceive",
      entrypoint: __gh_entrypoints.FlybyApp.v0_1.flybyReceive,
      effect: spec.interfaces[0]!.methods[0]!.effect,
      args: [
        {
          abiName: "delegation",
          publicName: "delegation",
          type: spec.interfaces[0]!.methods[0]!.args[0]!.ty,
        },
        {
          abiName: "app",
          publicName: "app",
          type: spec.interfaces[0]!.methods[0]!.args[1]!.ty,
        },
        {
          abiName: "key",
          publicName: "key",
          type: spec.interfaces[0]!.methods[0]!.args[2]!.ty,
        },
        {
          abiName: "state",
          publicName: "state",
          type: spec.interfaces[0]!.methods[0]!.args[3]!.ty,
        },
        {
          abiName: "data",
          publicName: "data",
          type: spec.interfaces[0]!.methods[0]!.args[4]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[0]!.return_type,
      throws: [
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    flybyRelease: __gh_client_contract.defineContractMethod<
      FlybyApp.v0_1.FlybyReleaseArgs,
      FlybyApp.v0_1.FlybyReleaseResult,
      FlybyApp.v0_1.DeclaredException
    >({
      interfaceName: "FlybyApp",
      interfaceVersion: "0.1.0",
      abiName: "flyby_release",
      publicName: "flybyRelease",
      entrypoint: __gh_entrypoints.FlybyApp.v0_1.flybyRelease,
      effect: spec.interfaces[0]!.methods[1]!.effect,
      args: [
        {
          abiName: "delegation",
          publicName: "delegation",
          type: spec.interfaces[0]!.methods[1]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[1]!.return_type,
      throws: [
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export const FlybyTick = {
  v0_1: {
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    flybyTick: __gh_client_contract.defineContractMethod<
      FlybyTick.v0_1.FlybyTickArgs,
      FlybyTick.v0_1.FlybyTickResult,
      FlybyTick.v0_1.DeclaredException
    >({
      interfaceName: "FlybyTick",
      interfaceVersion: "0.1.0",
      abiName: "flyby_tick",
      publicName: "flybyTick",
      entrypoint: __gh_entrypoints.FlybyTick.v0_1.flybyTick,
      effect: spec.interfaces[1]!.methods[0]!.effect,
      args: [
        {
          abiName: "tag",
          publicName: "tag",
          type: spec.interfaces[1]!.methods[0]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[0]!.return_type,
      throws: [
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export const Streams = {
  v0_1: {
    close: __gh_client_contract.defineContractMethod<
      Streams.v0_1.CloseArgs,
      Streams.v0_1.CloseResult,
      Streams.v0_1.DeclaredException
    >({
      interfaceName: "Streams",
      interfaceVersion: "0.1.0",
      abiName: "close",
      publicName: "close",
      entrypoint: __gh_entrypoints.Streams.v0_1.close,
      effect: spec.interfaces[2]!.methods[0]!.effect,
      args: [
        {
          abiName: "id",
          publicName: "id",
          type: spec.interfaces[2]!.methods[0]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[2]!.methods[0]!.return_type,
      throws: [
        {
          selector: 0x98786a28f3e8096dn,
          name: "StreamError",
          type: spec.interfaces[2]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    collect: __gh_client_contract.defineContractMethod<
      Streams.v0_1.CollectArgs,
      Streams.v0_1.CollectResult,
      Streams.v0_1.DeclaredException
    >({
      interfaceName: "Streams",
      interfaceVersion: "0.1.0",
      abiName: "collect",
      publicName: "collect",
      entrypoint: __gh_entrypoints.Streams.v0_1.collect,
      effect: spec.interfaces[2]!.methods[1]!.effect,
      args: [
        {
          abiName: "id",
          publicName: "id",
          type: spec.interfaces[2]!.methods[1]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[2]!.methods[1]!.return_type,
      throws: [
        {
          selector: 0x98786a28f3e8096dn,
          name: "StreamError",
          type: spec.interfaces[2]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    fund: __gh_client_contract.defineContractMethod<
      Streams.v0_1.FundArgs,
      Streams.v0_1.FundResult,
      Streams.v0_1.DeclaredException
    >({
      interfaceName: "Streams",
      interfaceVersion: "0.1.0",
      abiName: "fund",
      publicName: "fund",
      entrypoint: __gh_entrypoints.Streams.v0_1.fund,
      effect: spec.interfaces[2]!.methods[2]!.effect,
      args: [
        {
          abiName: "id",
          publicName: "id",
          type: spec.interfaces[2]!.methods[2]!.args[0]!.ty,
        },
        {
          abiName: "amount",
          publicName: "amount",
          type: spec.interfaces[2]!.methods[2]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[2]!.methods[2]!.return_type,
      throws: [
        {
          selector: 0x98786a28f3e8096dn,
          name: "StreamError",
          type: spec.interfaces[2]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    initialize: __gh_client_contract.defineContractMethod<
      Streams.v0_1.InitializeArgs,
      Streams.v0_1.InitializeResult,
      Streams.v0_1.DeclaredException
    >({
      interfaceName: "Streams",
      interfaceVersion: "0.1.0",
      abiName: "initialize",
      publicName: "initialize",
      entrypoint: __gh_entrypoints.Streams.v0_1.initialize,
      effect: spec.interfaces[2]!.methods[3]!.effect,
      args: [
        {
          abiName: "config",
          publicName: "config",
          type: spec.interfaces[2]!.methods[3]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[2]!.methods[3]!.return_type,
      throws: [
        {
          selector: 0x98786a28f3e8096dn,
          name: "StreamError",
          type: spec.interfaces[2]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    pause: __gh_client_contract.defineContractMethod<
      Streams.v0_1.PauseArgs,
      Streams.v0_1.PauseResult,
      Streams.v0_1.DeclaredException
    >({
      interfaceName: "Streams",
      interfaceVersion: "0.1.0",
      abiName: "pause",
      publicName: "pause",
      entrypoint: __gh_entrypoints.Streams.v0_1.pause,
      effect: spec.interfaces[2]!.methods[4]!.effect,
      args: [
        {
          abiName: "id",
          publicName: "id",
          type: spec.interfaces[2]!.methods[4]!.args[0]!.ty,
        },
        {
          abiName: "paused",
          publicName: "paused",
          type: spec.interfaces[2]!.methods[4]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[2]!.methods[4]!.return_type,
      throws: [
        {
          selector: 0x98786a28f3e8096dn,
          name: "StreamError",
          type: spec.interfaces[2]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    stream: __gh_client_contract.defineContractMethod<
      Streams.v0_1.StreamArgs,
      Streams.v0_1.StreamResult,
      Streams.v0_1.DeclaredException
    >({
      interfaceName: "Streams",
      interfaceVersion: "0.1.0",
      abiName: "stream",
      publicName: "stream",
      entrypoint: __gh_entrypoints.Streams.v0_1.stream,
      effect: spec.interfaces[2]!.methods[5]!.effect,
      args: [
        {
          abiName: "id",
          publicName: "id",
          type: spec.interfaces[2]!.methods[5]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[2]!.methods[5]!.return_type,
      throws: [
        {
          selector: 0x98786a28f3e8096dn,
          name: "StreamError",
          type: spec.interfaces[2]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export const stream = {
  v0_1: {
    CollectEvent: __gh_client_contract.defineContractEvent<
      "CollectEvent",
      stream.v0_1.CollectEvent["topics"],
      stream.v0_1.CollectEvent["fields"],
      stream.v0_1.CollectEventFilter
    >({
      name: "CollectEvent",
      signature: spec.events[0]!.signature,
      topics: [
        {
          name: "stream",
          type: spec.events[0]!.topics[0]!.ty,
          representation: "u64",
        },
      ],
      fields: [
        { name: "amount", type: spec.events[0]!.fields[0]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    FundEvent: __gh_client_contract.defineContractEvent<
      "FundEvent",
      stream.v0_1.FundEvent["topics"],
      stream.v0_1.FundEvent["fields"],
      stream.v0_1.FundEventFilter
    >({
      name: "FundEvent",
      signature: spec.events[1]!.signature,
      topics: [
        {
          name: "stream",
          type: spec.events[1]!.topics[0]!.ty,
          representation: "u64",
        },
      ],
      fields: [
        { name: "amount", type: spec.events[1]!.fields[0]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    OverEvent: __gh_client_contract.defineContractEvent<
      "OverEvent",
      stream.v0_1.OverEvent["topics"],
      stream.v0_1.OverEvent["fields"],
      stream.v0_1.OverEventFilter
    >({
      name: "OverEvent",
      signature: spec.events[2]!.signature,
      topics: [
        {
          name: "stream",
          type: spec.events[2]!.topics[0]!.ty,
          representation: "u64",
        },
      ],
      fields: [
        { name: "earned", type: spec.events[2]!.fields[0]!.ty },
        { name: "returned", type: spec.events[2]!.fields[1]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    PauseEvent: __gh_client_contract.defineContractEvent<
      "PauseEvent",
      stream.v0_1.PauseEvent["topics"],
      stream.v0_1.PauseEvent["fields"],
      stream.v0_1.PauseEventFilter
    >({
      name: "PauseEvent",
      signature: spec.events[3]!.signature,
      topics: [
        {
          name: "stream",
          type: spec.events[3]!.topics[0]!.ty,
          representation: "u64",
        },
      ],
      fields: [
        { name: "paused", type: spec.events[3]!.fields[0]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    StreamError: {
      "AlreadyInitialized": 1n,
      "NotAllowed": 2n,
      "Stranger": 3n,
      "NotHere": 4n,
      "BadTerms": 5n,
      "BadAmount": 6n,
      "TooLate": 7n,
      "TooLittle": 8n,
      "NotOver": 9n,
    },
  },
} as const;

export type FlybyAppEvent = stream.v0_1.CollectEvent | stream.v0_1.FundEvent | stream.v0_1.OverEvent | stream.v0_1.PauseEvent;

export function decodeEvent(__gh_event: { topics: globalThis.Uint8Array[]; data: globalThis.Uint8Array }): FlybyAppEvent | null {
  return stream.v0_1.CollectEvent.decode(__gh_event) ?? stream.v0_1.FundEvent.decode(__gh_event) ?? stream.v0_1.OverEvent.decode(__gh_event) ?? stream.v0_1.PauseEvent.decode(__gh_event);
}

// The types the namespaces above refer to, under names no declaration can capture.
export namespace __gh_codegen {
  export type flyby_engine$v0_1$StellarAddress = flyby_engine.v0_1.StellarAddress;
  export type stream$v0_1$Config = stream.v0_1.Config;
  export type stream$v0_1$Stream = stream.v0_1.Stream;
  export type stream$v0_1$StreamError = stream.v0_1.StreamError;
}
