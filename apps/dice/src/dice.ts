// Generated from dice.rv32a - Dice interface v0.1.0
// Generated from dice.rv32a - FlybyApp interface v0.1.0
// Generated from dice.rv32a - FlybyRandomApp interface v0.1.0
// DO NOT EDIT. Re-run codegen to update.

import * as __gh_protocol from "@thruputchain/protocol";
import * as __gh_protocol_utils from "@thruputchain/protocol/utils";
import * as __gh_contract_spec from "@thruputchain/contract-spec";
import * as __gh_client_contract from "@thruputchain/client/contract";

const __gh_s = __gh_contract_spec.contractSpecString;

const __gh_entrypoints = {
  Dice: {
    v0_1: {
      bank: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("7f94e440b4aa5a7f")),
      initialize: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("521d6d63cc04dfe3")),
      play: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("639350e07fa97e09")),
      roll: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("39af71ddc739994d")),
      unroll: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("1d19be530dde1145")),
    },
  },
  FlybyApp: {
    v0_1: {
      flybyReceive: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("cfeea54a3b0857b7")),
      flybyRelease: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("309a240177029fe7")),
    },
  },
  FlybyRandomApp: {
    v0_1: {
      flybyRandom: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("9aaacdcf4a800fdf")),
    },
  },
} as const;

export namespace dice {

  export namespace v0_1 {

    export interface Config { "port": __gh_protocol.ContractAddress; "home": __gh_codegen.flyby_engine$v0_1$StellarAddress; "random": __gh_protocol.ContractAddress; }

    export type DiceError = 1n | 2n | 3n | 4n | 5n | 6n | 7n | 8n;

    export interface Game { "player": __gh_protocol.ContractAddress; "user": globalThis.Uint8Array; "score": bigint; "best": bigint; "turns": bigint; "round": bigint; "pot": bigint; "rolling": boolean; "rolled": bigint; }

    export interface RollEvent extends __gh_client_contract.DecodedContractEvent<
      "RollEvent",
      { "delegation": bigint },
      { "face": bigint; "pot": bigint; "lost": bigint }
    > {}

    export interface RollEventFilter {
      "delegation"?: __gh_client_contract.ContractEventFilterValue<bigint>;
    }
  }
}

export namespace flyby_engine {

  export namespace v0_1 {

    export type StellarAddress =
      { case: "Account"; value: readonly [__gh_client_contract.FixedBytes<32>] }
      | { case: "Contract"; value: readonly [__gh_client_contract.FixedBytes<32>] };
  }
}

export namespace Dice {

  export namespace v0_1 {

    export interface BankArgs {
      delegation: bigint;
    }
    export type BankResult = void;

    export interface InitializeArgs {
      config: __gh_codegen.dice$v0_1$Config;
    }
    export type InitializeResult = void;

    export interface PlayArgs {
      delegation: bigint;
    }
    export type PlayResult = __gh_codegen.dice$v0_1$Game | null;

    export interface RollArgs {
      delegation: bigint;
      hash: __gh_client_contract.FixedBytes<32>;
    }
    export type RollResult = void;

    export interface UnrollArgs {
      delegation: bigint;
    }
    export type UnrollResult = void;

    export type DeclaredException =
      {
        kind: "declared";
        name: "DiceError";
        selector: 0xcf73b5362a74ea6dn;
        value: __gh_codegen.dice$v0_1$DiceError;
      };
    export type Exception = __gh_client_contract.ContractException<DeclaredException>;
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

export namespace FlybyRandomApp {

  export namespace v0_1 {

    export interface FlybyRandomArgs {
      tag: bigint;
      value: __gh_client_contract.FixedBytes<32>;
    }
    export type FlybyRandomResult = void;

    export type DeclaredException = never;
    export type Exception = __gh_client_contract.ContractException<DeclaredException>;
  }
}

export const spec: __gh_client_contract.ContractSpec = {
  interfaces: [
    {
      name: __gh_s("Dice"),
      vers: __gh_s("0.1.0"),
      throws: [
        { selector: 0xcf73b5362a74ea6dn, ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("dice"), major: __gh_s("0.1"), module_path: __gh_s("dice"), declared: __gh_s("DiceError") }, args: [] } } },
      ],
      methods: [
        {
          name: __gh_s("bank"),
          args: [
            { name: __gh_s("delegation"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("initialize"),
          args: [
            { name: __gh_s("config"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("dice"), major: __gh_s("0.1"), module_path: __gh_s("dice"), declared: __gh_s("Config") }, args: [] } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("play"),
          args: [
            { name: __gh_s("delegation"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("dice"), major: __gh_s("0.1"), module_path: __gh_s("dice"), declared: __gh_s("Game") }, args: [] } } },
          effect: null,
        },
        {
          name: __gh_s("roll"),
          args: [
            { name: __gh_s("delegation"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("hash"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("unroll"),
          args: [
            { name: __gh_s("delegation"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
      ],
    },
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
      name: __gh_s("FlybyRandomApp"),
      vers: __gh_s("0.1.0"),
      throws: [
      ],
      methods: [
        {
          name: __gh_s("flyby_random"),
          args: [
            { name: __gh_s("tag"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("value"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
      ],
    },
  ],
  type_defs: [
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("dice"), major: __gh_s("0.1"), module_path: __gh_s("dice"), declared: __gh_s("Config") },
        type_params: [],
        fields: [
          { name: __gh_s("port"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("home"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
          { name: __gh_s("random"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefEnum,
      enum_def: {
        name: { crate_name: __gh_s("dice"), major: __gh_s("0.1"), module_path: __gh_s("dice"), declared: __gh_s("DiceError") },
        variants: [
          { name: __gh_s("AlreadyInitialized"), value: 1n },
          { name: __gh_s("NotAllowed"), value: 2n },
          { name: __gh_s("Stranger"), value: 3n },
          { name: __gh_s("NotHere"), value: 4n },
          { name: __gh_s("BadState"), value: 5n },
          { name: __gh_s("StillRolling"), value: 6n },
          { name: __gh_s("NothingToBank"), value: 7n },
          { name: __gh_s("NotLost"), value: 8n },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("dice"), major: __gh_s("0.1"), module_path: __gh_s("dice"), declared: __gh_s("Game") },
        type_params: [],
        fields: [
          { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("user"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, max_len: 128n } } },
          { name: __gh_s("score"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("best"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("turns"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("pot"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("rolling"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
          { name: __gh_s("rolled"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        ],
      },
    },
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
  ],
  events: [
    {
      name: { crate_name: __gh_s("dice"), major: __gh_s("0.1"), module_path: __gh_s("dice"), declared: __gh_s("RollEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("f0795a369c67394b91d67c11724dd762a5e9585f211c2fc7bf4e86770b522f62")),
      topics: [
        { name: __gh_s("delegation"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
      ],
      fields: [
        { name: __gh_s("face"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        { name: __gh_s("pot"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        { name: __gh_s("lost"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
      ],
    },
  ],
};

const __gh_codecs = __gh_client_contract.createContractCodecContext(spec.type_defs);

export const Dice = {
  v0_1: {
    bank: __gh_client_contract.defineContractMethod<
      Dice.v0_1.BankArgs,
      Dice.v0_1.BankResult,
      Dice.v0_1.DeclaredException
    >({
      interfaceName: "Dice",
      interfaceVersion: "0.1.0",
      abiName: "bank",
      publicName: "bank",
      entrypoint: __gh_entrypoints.Dice.v0_1.bank,
      effect: spec.interfaces[0]!.methods[0]!.effect,
      args: [
        {
          abiName: "delegation",
          publicName: "delegation",
          type: spec.interfaces[0]!.methods[0]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[0]!.return_type,
      throws: [
        {
          selector: 0xcf73b5362a74ea6dn,
          name: "DiceError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    initialize: __gh_client_contract.defineContractMethod<
      Dice.v0_1.InitializeArgs,
      Dice.v0_1.InitializeResult,
      Dice.v0_1.DeclaredException
    >({
      interfaceName: "Dice",
      interfaceVersion: "0.1.0",
      abiName: "initialize",
      publicName: "initialize",
      entrypoint: __gh_entrypoints.Dice.v0_1.initialize,
      effect: spec.interfaces[0]!.methods[1]!.effect,
      args: [
        {
          abiName: "config",
          publicName: "config",
          type: spec.interfaces[0]!.methods[1]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[1]!.return_type,
      throws: [
        {
          selector: 0xcf73b5362a74ea6dn,
          name: "DiceError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    play: __gh_client_contract.defineContractMethod<
      Dice.v0_1.PlayArgs,
      Dice.v0_1.PlayResult,
      Dice.v0_1.DeclaredException
    >({
      interfaceName: "Dice",
      interfaceVersion: "0.1.0",
      abiName: "play",
      publicName: "play",
      entrypoint: __gh_entrypoints.Dice.v0_1.play,
      effect: spec.interfaces[0]!.methods[2]!.effect,
      args: [
        {
          abiName: "delegation",
          publicName: "delegation",
          type: spec.interfaces[0]!.methods[2]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[2]!.return_type,
      throws: [
        {
          selector: 0xcf73b5362a74ea6dn,
          name: "DiceError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    roll: __gh_client_contract.defineContractMethod<
      Dice.v0_1.RollArgs,
      Dice.v0_1.RollResult,
      Dice.v0_1.DeclaredException
    >({
      interfaceName: "Dice",
      interfaceVersion: "0.1.0",
      abiName: "roll",
      publicName: "roll",
      entrypoint: __gh_entrypoints.Dice.v0_1.roll,
      effect: spec.interfaces[0]!.methods[3]!.effect,
      args: [
        {
          abiName: "delegation",
          publicName: "delegation",
          type: spec.interfaces[0]!.methods[3]!.args[0]!.ty,
        },
        {
          abiName: "hash",
          publicName: "hash",
          type: spec.interfaces[0]!.methods[3]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[3]!.return_type,
      throws: [
        {
          selector: 0xcf73b5362a74ea6dn,
          name: "DiceError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    unroll: __gh_client_contract.defineContractMethod<
      Dice.v0_1.UnrollArgs,
      Dice.v0_1.UnrollResult,
      Dice.v0_1.DeclaredException
    >({
      interfaceName: "Dice",
      interfaceVersion: "0.1.0",
      abiName: "unroll",
      publicName: "unroll",
      entrypoint: __gh_entrypoints.Dice.v0_1.unroll,
      effect: spec.interfaces[0]!.methods[4]!.effect,
      args: [
        {
          abiName: "delegation",
          publicName: "delegation",
          type: spec.interfaces[0]!.methods[4]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[4]!.return_type,
      throws: [
        {
          selector: 0xcf73b5362a74ea6dn,
          name: "DiceError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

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
      effect: spec.interfaces[1]!.methods[0]!.effect,
      args: [
        {
          abiName: "delegation",
          publicName: "delegation",
          type: spec.interfaces[1]!.methods[0]!.args[0]!.ty,
        },
        {
          abiName: "app",
          publicName: "app",
          type: spec.interfaces[1]!.methods[0]!.args[1]!.ty,
        },
        {
          abiName: "key",
          publicName: "key",
          type: spec.interfaces[1]!.methods[0]!.args[2]!.ty,
        },
        {
          abiName: "state",
          publicName: "state",
          type: spec.interfaces[1]!.methods[0]!.args[3]!.ty,
        },
        {
          abiName: "data",
          publicName: "data",
          type: spec.interfaces[1]!.methods[0]!.args[4]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[0]!.return_type,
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
      effect: spec.interfaces[1]!.methods[1]!.effect,
      args: [
        {
          abiName: "delegation",
          publicName: "delegation",
          type: spec.interfaces[1]!.methods[1]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[1]!.return_type,
      throws: [
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export const FlybyRandomApp = {
  v0_1: {
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    flybyRandom: __gh_client_contract.defineContractMethod<
      FlybyRandomApp.v0_1.FlybyRandomArgs,
      FlybyRandomApp.v0_1.FlybyRandomResult,
      FlybyRandomApp.v0_1.DeclaredException
    >({
      interfaceName: "FlybyRandomApp",
      interfaceVersion: "0.1.0",
      abiName: "flyby_random",
      publicName: "flybyRandom",
      entrypoint: __gh_entrypoints.FlybyRandomApp.v0_1.flybyRandom,
      effect: spec.interfaces[2]!.methods[0]!.effect,
      args: [
        {
          abiName: "tag",
          publicName: "tag",
          type: spec.interfaces[2]!.methods[0]!.args[0]!.ty,
        },
        {
          abiName: "value",
          publicName: "value",
          type: spec.interfaces[2]!.methods[0]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[2]!.methods[0]!.return_type,
      throws: [
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export const dice = {
  v0_1: {
    DiceError: {
      "AlreadyInitialized": 1n,
      "NotAllowed": 2n,
      "Stranger": 3n,
      "NotHere": 4n,
      "BadState": 5n,
      "StillRolling": 6n,
      "NothingToBank": 7n,
      "NotLost": 8n,
    },
    RollEvent: __gh_client_contract.defineContractEvent<
      "RollEvent",
      dice.v0_1.RollEvent["topics"],
      dice.v0_1.RollEvent["fields"],
      dice.v0_1.RollEventFilter
    >({
      name: "RollEvent",
      signature: spec.events[0]!.signature,
      topics: [
        {
          name: "delegation",
          type: spec.events[0]!.topics[0]!.ty,
          representation: "u64",
        },
      ],
      fields: [
        { name: "face", type: spec.events[0]!.fields[0]!.ty },
        { name: "pot", type: spec.events[0]!.fields[1]!.ty },
        { name: "lost", type: spec.events[0]!.fields[2]!.ty },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export type DiceEvent = dice.v0_1.RollEvent;

export function decodeEvent(__gh_event: { topics: globalThis.Uint8Array[]; data: globalThis.Uint8Array }): DiceEvent | null {
  return dice.v0_1.RollEvent.decode(__gh_event);
}

// The types the namespaces above refer to, under names no declaration can capture.
export namespace __gh_codegen {
  export type dice$v0_1$Config = dice.v0_1.Config;
  export type dice$v0_1$DiceError = dice.v0_1.DiceError;
  export type dice$v0_1$Game = dice.v0_1.Game;
  export type flyby_engine$v0_1$StellarAddress = flyby_engine.v0_1.StellarAddress;
}
