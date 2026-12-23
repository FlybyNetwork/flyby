// Generated from predict.rv32a - FlybyApp interface v0.1.0
// Generated from predict.rv32a - FlybyTick interface v0.1.0
// Generated from predict.rv32a - Predict interface v0.1.0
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
  Predict: {
    v0_1: {
      claim: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("e0b4745f9bced737")),
      initialize: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("6d4f406264986170")),
      market: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("25356271d4c5f2a7")),
      pots: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("48e027dc43b31a2e")),
      result: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("99641345e59ba731")),
      stake: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("de712c3ee11de714")),
      stakeOf: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("6f43425299306593")),
      wake: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("0d866ae74388cc5a")),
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

export namespace predict {

  export namespace v0_1 {

    export interface Closed { "outcome": __gh_codegen.predict$v0_1$Outcome; "start": bigint; "end": bigint; "up": bigint; "down": bigint; }

    export interface Config { "port": __gh_protocol.ContractAddress; "home": __gh_codegen.flyby_engine$v0_1$StellarAddress; "tasks": __gh_protocol.ContractAddress; "token": __gh_protocol.ContractAddress; "feed": __gh_protocol.ContractAddress; }

    export interface Market { "id": bigint; "open": bigint; "turned": bigint; "start": bigint | null; }

    export type Outcome = 0n | 1n | 2n;

    export type PredictError = 1n | 2n | 3n | 4n | 5n | 6n | 7n | 8n;

    export interface ClosedEvent extends __gh_client_contract.DecodedContractEvent<
      "ClosedEvent",
      { "round": bigint },
      { "closed": __gh_codegen.predict$v0_1$Closed }
    > {}

    export interface ClosedEventFilter {
      "round"?: __gh_client_contract.ContractEventFilterValue<bigint>;
    }

    export interface StakeEvent extends __gh_client_contract.DecodedContractEvent<
      "StakeEvent",
      { "round": bigint },
      { "player": __gh_protocol.ContractAddress; "up": boolean; "amount": bigint }
    > {}

    export interface StakeEventFilter {
      "round"?: __gh_client_contract.ContractEventFilterValue<bigint>;
    }

    export interface TurnEvent extends __gh_client_contract.DecodedContractEvent<
      "TurnEvent",
      {  },
      { "market": __gh_codegen.predict$v0_1$Market }
    > {}

    export type TurnEventFilter = globalThis.Record<string, never>;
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

export namespace Predict {

  export namespace v0_1 {

    export interface ClaimArgs {
      round: bigint;
    }
    export type ClaimResult = void;

    export interface InitializeArgs {
      config: __gh_codegen.predict$v0_1$Config;
    }
    export type InitializeResult = void;

    export type MarketArgs = void;
    export type MarketResult = __gh_codegen.predict$v0_1$Market | null;

    export interface PotsArgs {
      round: bigint;
    }
    export type PotsResult = readonly [bigint, bigint];

    export interface ResultArgs {
      round: bigint;
    }
    export type ResultResult = __gh_codegen.predict$v0_1$Closed | null;

    export interface StakeArgs {
      round: bigint;
      up: boolean;
      amount: bigint;
    }
    export type StakeResult = void;

    export interface StakeOfArgs {
      round: bigint;
      player: __gh_protocol.ContractAddress;
    }
    export type StakeOfResult = readonly [bigint, bigint];

    export type WakeArgs = void;
    export type WakeResult = void;

    export type DeclaredException =
      {
        kind: "declared";
        name: "PredictError";
        selector: 0x8811a93af32e118bn;
        value: __gh_codegen.predict$v0_1$PredictError;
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
      name: __gh_s("Predict"),
      vers: __gh_s("0.1.0"),
      throws: [
        { selector: 0x8811a93af32e118bn, ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("predict"), major: __gh_s("0.1"), module_path: __gh_s("predict"), declared: __gh_s("PredictError") }, args: [] } } },
      ],
      methods: [
        {
          name: __gh_s("claim"),
          args: [
            { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("initialize"),
          args: [
            { name: __gh_s("config"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("predict"), major: __gh_s("0.1"), module_path: __gh_s("predict"), declared: __gh_s("Config") }, args: [] } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("market"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("predict"), major: __gh_s("0.1"), module_path: __gh_s("predict"), declared: __gh_s("Market") }, args: [] } } },
          effect: null,
        },
        {
          name: __gh_s("pots"),
          args: [
            { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Tuple, tuple: [{ v: __gh_contract_spec.ContractTypeKind.I128 }, { v: __gh_contract_spec.ContractTypeKind.I128 }] },
          effect: null,
        },
        {
          name: __gh_s("result"),
          args: [
            { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("predict"), major: __gh_s("0.1"), module_path: __gh_s("predict"), declared: __gh_s("Closed") }, args: [] } } },
          effect: null,
        },
        {
          name: __gh_s("stake"),
          args: [
            { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("up"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
            { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("stake_of"),
          args: [
            { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Tuple, tuple: [{ v: __gh_contract_spec.ContractTypeKind.I128 }, { v: __gh_contract_spec.ContractTypeKind.I128 }] },
          effect: null,
        },
        {
          name: __gh_s("wake"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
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
        name: { crate_name: __gh_s("predict"), major: __gh_s("0.1"), module_path: __gh_s("predict"), declared: __gh_s("Closed") },
        type_params: [],
        fields: [
          { name: __gh_s("outcome"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("predict"), major: __gh_s("0.1"), module_path: __gh_s("predict"), declared: __gh_s("Outcome") }, args: [] } } },
          { name: __gh_s("start"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("end"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("up"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("down"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("predict"), major: __gh_s("0.1"), module_path: __gh_s("predict"), declared: __gh_s("Config") },
        type_params: [],
        fields: [
          { name: __gh_s("port"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("home"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
          { name: __gh_s("tasks"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("token"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("feed"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("predict"), major: __gh_s("0.1"), module_path: __gh_s("predict"), declared: __gh_s("Market") },
        type_params: [],
        fields: [
          { name: __gh_s("id"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("open"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("turned"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("start"), ty: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.U64 } } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefEnum,
      enum_def: {
        name: { crate_name: __gh_s("predict"), major: __gh_s("0.1"), module_path: __gh_s("predict"), declared: __gh_s("Outcome") },
        variants: [
          { name: __gh_s("Up"), value: 0n },
          { name: __gh_s("Down"), value: 1n },
          { name: __gh_s("Void"), value: 2n },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefEnum,
      enum_def: {
        name: { crate_name: __gh_s("predict"), major: __gh_s("0.1"), module_path: __gh_s("predict"), declared: __gh_s("PredictError") },
        variants: [
          { name: __gh_s("AlreadyInitialized"), value: 1n },
          { name: __gh_s("NotAllowed"), value: 2n },
          { name: __gh_s("Stranger"), value: 3n },
          { name: __gh_s("WrongMarket"), value: 4n },
          { name: __gh_s("Closed"), value: 5n },
          { name: __gh_s("BadAmount"), value: 6n },
          { name: __gh_s("NotOver"), value: 7n },
          { name: __gh_s("NothingToClaim"), value: 8n },
        ],
      },
    },
  ],
  events: [
    {
      name: { crate_name: __gh_s("predict"), major: __gh_s("0.1"), module_path: __gh_s("predict"), declared: __gh_s("ClosedEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("2905be3214ded02aed307d041ad275b267ec71b57477e4e40daef8d1f4f44203")),
      topics: [
        { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
      ],
      fields: [
        { name: __gh_s("closed"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("predict"), major: __gh_s("0.1"), module_path: __gh_s("predict"), declared: __gh_s("Closed") }, args: [] } } },
      ],
    },
    {
      name: { crate_name: __gh_s("predict"), major: __gh_s("0.1"), module_path: __gh_s("predict"), declared: __gh_s("StakeEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("25a2e0fab3870cbe370e45c6957058ad48cf55065540966469c5c74175518f4b")),
      topics: [
        { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
      ],
      fields: [
        { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
        { name: __gh_s("up"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
        { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
      ],
    },
    {
      name: { crate_name: __gh_s("predict"), major: __gh_s("0.1"), module_path: __gh_s("predict"), declared: __gh_s("TurnEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("32b5db7a2c9419cf99f9b0ab99a5fc7e9ffd6a6b10528fddf867975eb5a958c0")),
      topics: [
      ],
      fields: [
        { name: __gh_s("market"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("predict"), major: __gh_s("0.1"), module_path: __gh_s("predict"), declared: __gh_s("Market") }, args: [] } } },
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

export const Predict = {
  v0_1: {
    claim: __gh_client_contract.defineContractMethod<
      Predict.v0_1.ClaimArgs,
      Predict.v0_1.ClaimResult,
      Predict.v0_1.DeclaredException
    >({
      interfaceName: "Predict",
      interfaceVersion: "0.1.0",
      abiName: "claim",
      publicName: "claim",
      entrypoint: __gh_entrypoints.Predict.v0_1.claim,
      effect: spec.interfaces[2]!.methods[0]!.effect,
      args: [
        {
          abiName: "round",
          publicName: "round",
          type: spec.interfaces[2]!.methods[0]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[2]!.methods[0]!.return_type,
      throws: [
        {
          selector: 0x8811a93af32e118bn,
          name: "PredictError",
          type: spec.interfaces[2]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    initialize: __gh_client_contract.defineContractMethod<
      Predict.v0_1.InitializeArgs,
      Predict.v0_1.InitializeResult,
      Predict.v0_1.DeclaredException
    >({
      interfaceName: "Predict",
      interfaceVersion: "0.1.0",
      abiName: "initialize",
      publicName: "initialize",
      entrypoint: __gh_entrypoints.Predict.v0_1.initialize,
      effect: spec.interfaces[2]!.methods[1]!.effect,
      args: [
        {
          abiName: "config",
          publicName: "config",
          type: spec.interfaces[2]!.methods[1]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[2]!.methods[1]!.return_type,
      throws: [
        {
          selector: 0x8811a93af32e118bn,
          name: "PredictError",
          type: spec.interfaces[2]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    market: __gh_client_contract.defineContractMethod<
      Predict.v0_1.MarketArgs,
      Predict.v0_1.MarketResult,
      Predict.v0_1.DeclaredException
    >({
      interfaceName: "Predict",
      interfaceVersion: "0.1.0",
      abiName: "market",
      publicName: "market",
      entrypoint: __gh_entrypoints.Predict.v0_1.market,
      effect: spec.interfaces[2]!.methods[2]!.effect,
      args: [
      ],
      returnType: spec.interfaces[2]!.methods[2]!.return_type,
      throws: [
        {
          selector: 0x8811a93af32e118bn,
          name: "PredictError",
          type: spec.interfaces[2]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    pots: __gh_client_contract.defineContractMethod<
      Predict.v0_1.PotsArgs,
      Predict.v0_1.PotsResult,
      Predict.v0_1.DeclaredException
    >({
      interfaceName: "Predict",
      interfaceVersion: "0.1.0",
      abiName: "pots",
      publicName: "pots",
      entrypoint: __gh_entrypoints.Predict.v0_1.pots,
      effect: spec.interfaces[2]!.methods[3]!.effect,
      args: [
        {
          abiName: "round",
          publicName: "round",
          type: spec.interfaces[2]!.methods[3]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[2]!.methods[3]!.return_type,
      throws: [
        {
          selector: 0x8811a93af32e118bn,
          name: "PredictError",
          type: spec.interfaces[2]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    result: __gh_client_contract.defineContractMethod<
      Predict.v0_1.ResultArgs,
      Predict.v0_1.ResultResult,
      Predict.v0_1.DeclaredException
    >({
      interfaceName: "Predict",
      interfaceVersion: "0.1.0",
      abiName: "result",
      publicName: "result",
      entrypoint: __gh_entrypoints.Predict.v0_1.result,
      effect: spec.interfaces[2]!.methods[4]!.effect,
      args: [
        {
          abiName: "round",
          publicName: "round",
          type: spec.interfaces[2]!.methods[4]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[2]!.methods[4]!.return_type,
      throws: [
        {
          selector: 0x8811a93af32e118bn,
          name: "PredictError",
          type: spec.interfaces[2]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    stake: __gh_client_contract.defineContractMethod<
      Predict.v0_1.StakeArgs,
      Predict.v0_1.StakeResult,
      Predict.v0_1.DeclaredException
    >({
      interfaceName: "Predict",
      interfaceVersion: "0.1.0",
      abiName: "stake",
      publicName: "stake",
      entrypoint: __gh_entrypoints.Predict.v0_1.stake,
      effect: spec.interfaces[2]!.methods[5]!.effect,
      args: [
        {
          abiName: "round",
          publicName: "round",
          type: spec.interfaces[2]!.methods[5]!.args[0]!.ty,
        },
        {
          abiName: "up",
          publicName: "up",
          type: spec.interfaces[2]!.methods[5]!.args[1]!.ty,
        },
        {
          abiName: "amount",
          publicName: "amount",
          type: spec.interfaces[2]!.methods[5]!.args[2]!.ty,
        },
      ],
      returnType: spec.interfaces[2]!.methods[5]!.return_type,
      throws: [
        {
          selector: 0x8811a93af32e118bn,
          name: "PredictError",
          type: spec.interfaces[2]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    stakeOf: __gh_client_contract.defineContractMethod<
      Predict.v0_1.StakeOfArgs,
      Predict.v0_1.StakeOfResult,
      Predict.v0_1.DeclaredException
    >({
      interfaceName: "Predict",
      interfaceVersion: "0.1.0",
      abiName: "stake_of",
      publicName: "stakeOf",
      entrypoint: __gh_entrypoints.Predict.v0_1.stakeOf,
      effect: spec.interfaces[2]!.methods[6]!.effect,
      args: [
        {
          abiName: "round",
          publicName: "round",
          type: spec.interfaces[2]!.methods[6]!.args[0]!.ty,
        },
        {
          abiName: "player",
          publicName: "player",
          type: spec.interfaces[2]!.methods[6]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[2]!.methods[6]!.return_type,
      throws: [
        {
          selector: 0x8811a93af32e118bn,
          name: "PredictError",
          type: spec.interfaces[2]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    wake: __gh_client_contract.defineContractMethod<
      Predict.v0_1.WakeArgs,
      Predict.v0_1.WakeResult,
      Predict.v0_1.DeclaredException
    >({
      interfaceName: "Predict",
      interfaceVersion: "0.1.0",
      abiName: "wake",
      publicName: "wake",
      entrypoint: __gh_entrypoints.Predict.v0_1.wake,
      effect: spec.interfaces[2]!.methods[7]!.effect,
      args: [
      ],
      returnType: spec.interfaces[2]!.methods[7]!.return_type,
      throws: [
        {
          selector: 0x8811a93af32e118bn,
          name: "PredictError",
          type: spec.interfaces[2]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export const predict = {
  v0_1: {
    ClosedEvent: __gh_client_contract.defineContractEvent<
      "ClosedEvent",
      predict.v0_1.ClosedEvent["topics"],
      predict.v0_1.ClosedEvent["fields"],
      predict.v0_1.ClosedEventFilter
    >({
      name: "ClosedEvent",
      signature: spec.events[0]!.signature,
      topics: [
        {
          name: "round",
          type: spec.events[0]!.topics[0]!.ty,
          representation: "u64",
        },
      ],
      fields: [
        { name: "closed", type: spec.events[0]!.fields[0]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    Outcome: {
      "Up": 0n,
      "Down": 1n,
      "Void": 2n,
    },
    PredictError: {
      "AlreadyInitialized": 1n,
      "NotAllowed": 2n,
      "Stranger": 3n,
      "WrongMarket": 4n,
      "Closed": 5n,
      "BadAmount": 6n,
      "NotOver": 7n,
      "NothingToClaim": 8n,
    },
    StakeEvent: __gh_client_contract.defineContractEvent<
      "StakeEvent",
      predict.v0_1.StakeEvent["topics"],
      predict.v0_1.StakeEvent["fields"],
      predict.v0_1.StakeEventFilter
    >({
      name: "StakeEvent",
      signature: spec.events[1]!.signature,
      topics: [
        {
          name: "round",
          type: spec.events[1]!.topics[0]!.ty,
          representation: "u64",
        },
      ],
      fields: [
        { name: "player", type: spec.events[1]!.fields[0]!.ty },
        { name: "up", type: spec.events[1]!.fields[1]!.ty },
        { name: "amount", type: spec.events[1]!.fields[2]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    TurnEvent: __gh_client_contract.defineContractEvent<
      "TurnEvent",
      predict.v0_1.TurnEvent["topics"],
      predict.v0_1.TurnEvent["fields"],
      predict.v0_1.TurnEventFilter
    >({
      name: "TurnEvent",
      signature: spec.events[2]!.signature,
      topics: [
      ],
      fields: [
        { name: "market", type: spec.events[2]!.fields[0]!.ty },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export type FlybyAppEvent = predict.v0_1.ClosedEvent | predict.v0_1.StakeEvent | predict.v0_1.TurnEvent;

export function decodeEvent(__gh_event: { topics: globalThis.Uint8Array[]; data: globalThis.Uint8Array }): FlybyAppEvent | null {
  return predict.v0_1.ClosedEvent.decode(__gh_event) ?? predict.v0_1.StakeEvent.decode(__gh_event) ?? predict.v0_1.TurnEvent.decode(__gh_event);
}

// The types the namespaces above refer to, under names no declaration can capture.
export namespace __gh_codegen {
  export type flyby_engine$v0_1$StellarAddress = flyby_engine.v0_1.StellarAddress;
  export type predict$v0_1$Closed = predict.v0_1.Closed;
  export type predict$v0_1$Config = predict.v0_1.Config;
  export type predict$v0_1$Market = predict.v0_1.Market;
  export type predict$v0_1$Outcome = predict.v0_1.Outcome;
  export type predict$v0_1$PredictError = predict.v0_1.PredictError;
}
