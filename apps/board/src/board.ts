// Generated from board.rv32a - Board interface v0.1.0
// Generated from board.rv32a - FlybyApp interface v0.1.0
// Generated from board.rv32a - FlybyTick interface v0.1.0
// DO NOT EDIT. Re-run codegen to update.

import * as __gh_protocol from "@thruputchain/protocol";
import * as __gh_protocol_utils from "@thruputchain/protocol/utils";
import * as __gh_contract_spec from "@thruputchain/contract-spec";
import * as __gh_client_contract from "@thruputchain/client/contract";

const __gh_s = __gh_contract_spec.contractSpecString;

const __gh_entrypoints = {
  Board: {
    v0_1: {
      board: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("bcc38d5b590134fb")),
      initialize: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("78489af87f8f61d8")),
      press: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("e5d3cc8ecbeb570b")),
    },
  },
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
} as const;

export namespace board {

  export namespace v0_1 {

    export type BoardError = 1n | 2n | 3n | 4n | 5n;

    export interface Config { "port": __gh_protocol.ContractAddress; "home": __gh_codegen.flyby_engine$v0_1$StellarAddress; "tasks": __gh_protocol.ContractAddress; }

    export interface View { "round": bigint; "red": bigint; "blue": bigint; "red_rounds": bigint; "blue_rounds": bigint; "ms_left": bigint | null; "lead": bigint; }

    export interface ChangedEvent extends __gh_client_contract.DecodedContractEvent<
      "ChangedEvent",
      { "delegation": bigint },
      {  }
    > {}

    export interface ChangedEventFilter {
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

export namespace Board {

  export namespace v0_1 {

    export interface BoardArgs {
      delegation: bigint;
    }
    export type BoardResult = __gh_codegen.board$v0_1$View | null;

    export interface InitializeArgs {
      config: __gh_codegen.board$v0_1$Config;
    }
    export type InitializeResult = void;

    export interface PressArgs {
      delegation: bigint;
      round: bigint;
      blue: boolean;
    }
    export type PressResult = void;

    export type DeclaredException =
      {
        kind: "declared";
        name: "BoardError";
        selector: 0xd87440cbe7ce813en;
        value: __gh_codegen.board$v0_1$BoardError;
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

export const spec: __gh_client_contract.ContractSpec = {
  interfaces: [
    {
      name: __gh_s("Board"),
      vers: __gh_s("0.1.0"),
      throws: [
        { selector: 0xd87440cbe7ce813en, ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("board"), major: __gh_s("0.1"), module_path: __gh_s("board"), declared: __gh_s("BoardError") }, args: [] } } },
      ],
      methods: [
        {
          name: __gh_s("board"),
          args: [
            { name: __gh_s("delegation"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("board"), major: __gh_s("0.1"), module_path: __gh_s("board"), declared: __gh_s("View") }, args: [] } } },
          effect: null,
        },
        {
          name: __gh_s("initialize"),
          args: [
            { name: __gh_s("config"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("board"), major: __gh_s("0.1"), module_path: __gh_s("board"), declared: __gh_s("Config") }, args: [] } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("press"),
          args: [
            { name: __gh_s("delegation"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
            { name: __gh_s("blue"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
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
  ],
  type_defs: [
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefEnum,
      enum_def: {
        name: { crate_name: __gh_s("board"), major: __gh_s("0.1"), module_path: __gh_s("board"), declared: __gh_s("BoardError") },
        variants: [
          { name: __gh_s("AlreadyInitialized"), value: 1n },
          { name: __gh_s("Stranger"), value: 2n },
          { name: __gh_s("NotAllowed"), value: 3n },
          { name: __gh_s("NotHere"), value: 4n },
          { name: __gh_s("BadState"), value: 5n },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("board"), major: __gh_s("0.1"), module_path: __gh_s("board"), declared: __gh_s("Config") },
        type_params: [],
        fields: [
          { name: __gh_s("port"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("home"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
          { name: __gh_s("tasks"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("board"), major: __gh_s("0.1"), module_path: __gh_s("board"), declared: __gh_s("View") },
        type_params: [],
        fields: [
          { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("red"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("blue"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("red_rounds"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("blue_rounds"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("ms_left"), ty: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.U64 } } },
          { name: __gh_s("lead"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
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
      name: { crate_name: __gh_s("board"), major: __gh_s("0.1"), module_path: __gh_s("board"), declared: __gh_s("ChangedEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("f727de7dd78f21ec7712a1bd8f3545ef404998712389ed593272dda4c325ab55")),
      topics: [
        { name: __gh_s("delegation"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
      ],
      fields: [
      ],
    },
  ],
};

const __gh_codecs = __gh_client_contract.createContractCodecContext(spec.type_defs);

export const Board = {
  v0_1: {
    board: __gh_client_contract.defineContractMethod<
      Board.v0_1.BoardArgs,
      Board.v0_1.BoardResult,
      Board.v0_1.DeclaredException
    >({
      interfaceName: "Board",
      interfaceVersion: "0.1.0",
      abiName: "board",
      publicName: "board",
      entrypoint: __gh_entrypoints.Board.v0_1.board,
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
          selector: 0xd87440cbe7ce813en,
          name: "BoardError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    initialize: __gh_client_contract.defineContractMethod<
      Board.v0_1.InitializeArgs,
      Board.v0_1.InitializeResult,
      Board.v0_1.DeclaredException
    >({
      interfaceName: "Board",
      interfaceVersion: "0.1.0",
      abiName: "initialize",
      publicName: "initialize",
      entrypoint: __gh_entrypoints.Board.v0_1.initialize,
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
          selector: 0xd87440cbe7ce813en,
          name: "BoardError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    press: __gh_client_contract.defineContractMethod<
      Board.v0_1.PressArgs,
      Board.v0_1.PressResult,
      Board.v0_1.DeclaredException
    >({
      interfaceName: "Board",
      interfaceVersion: "0.1.0",
      abiName: "press",
      publicName: "press",
      entrypoint: __gh_entrypoints.Board.v0_1.press,
      effect: spec.interfaces[0]!.methods[2]!.effect,
      args: [
        {
          abiName: "delegation",
          publicName: "delegation",
          type: spec.interfaces[0]!.methods[2]!.args[0]!.ty,
        },
        {
          abiName: "round",
          publicName: "round",
          type: spec.interfaces[0]!.methods[2]!.args[1]!.ty,
        },
        {
          abiName: "blue",
          publicName: "blue",
          type: spec.interfaces[0]!.methods[2]!.args[2]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[2]!.return_type,
      throws: [
        {
          selector: 0xd87440cbe7ce813en,
          name: "BoardError",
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
      effect: spec.interfaces[2]!.methods[0]!.effect,
      args: [
        {
          abiName: "tag",
          publicName: "tag",
          type: spec.interfaces[2]!.methods[0]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[2]!.methods[0]!.return_type,
      throws: [
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export const board = {
  v0_1: {
    BoardError: {
      "AlreadyInitialized": 1n,
      "Stranger": 2n,
      "NotAllowed": 3n,
      "NotHere": 4n,
      "BadState": 5n,
    },
    ChangedEvent: __gh_client_contract.defineContractEvent<
      "ChangedEvent",
      board.v0_1.ChangedEvent["topics"],
      board.v0_1.ChangedEvent["fields"],
      board.v0_1.ChangedEventFilter
    >({
      name: "ChangedEvent",
      signature: spec.events[0]!.signature,
      topics: [
        {
          name: "delegation",
          type: spec.events[0]!.topics[0]!.ty,
          representation: "u64",
        },
      ],
      fields: [
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export type BoardEvent = board.v0_1.ChangedEvent;

export function decodeEvent(__gh_event: { topics: globalThis.Uint8Array[]; data: globalThis.Uint8Array }): BoardEvent | null {
  return board.v0_1.ChangedEvent.decode(__gh_event);
}

// The types the namespaces above refer to, under names no declaration can capture.
export namespace __gh_codegen {
  export type board$v0_1$BoardError = board.v0_1.BoardError;
  export type board$v0_1$Config = board.v0_1.Config;
  export type board$v0_1$View = board.v0_1.View;
  export type flyby_engine$v0_1$StellarAddress = flyby_engine.v0_1.StellarAddress;
}
