// Generated from overgrow.rv32a - FlybyApp interface v0.1.0
// Generated from overgrow.rv32a - FlybyRandomApp interface v0.1.0
// Generated from overgrow.rv32a - FlybyTick interface v0.1.0
// Generated from overgrow.rv32a - Overgrow interface v0.1.0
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
  FlybyRandomApp: {
    v0_1: {
      flybyRandom: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("9aaacdcf4a800fdf")),
    },
  },
  FlybyTick: {
    v0_1: {
      flybyTick: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("ae15cfbfbd8e4d8b")),
    },
  },
  Overgrow: {
    v0_1: {
      board: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("c907376235d9140a")),
      initialize: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("e49f9b224d69f37a")),
      join: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("8012d4982dd6122a")),
      plant: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("e436d598fbcb4ed7")),
      players: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("6870ec3f143854d6")),
      standings: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("cfe9434c9a09d202")),
      wake: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("ede790f36d740ef5")),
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

export namespace overgrow {

  export namespace v0_1 {

    export interface Board { "round": bigint; "step": bigint; "cells": globalThis.Uint8Array; }

    export interface Config { "port": __gh_protocol.ContractAddress; "home": __gh_codegen.flyby_engine$v0_1$StellarAddress; "tasks": __gh_protocol.ContractAddress; "random": __gh_protocol.ContractAddress; }

    export type OvergrowError = 1n | 2n | 3n | 4n | 5n | 6n | 7n | 8n | 9n | 10n;

    export interface Winner { "player": __gh_protocol.ContractAddress; "wins": bigint; }

    export interface GrowEvent extends __gh_client_contract.DecodedContractEvent<
      "GrowEvent",
      {  },
      { "board": __gh_codegen.overgrow$v0_1$Board }
    > {}

    export type GrowEventFilter = globalThis.Record<string, never>;

    export interface RoundEvent extends __gh_client_contract.DecodedContractEvent<
      "RoundEvent",
      {  },
      { "round": bigint; "winner": __gh_protocol.ContractAddress | null }
    > {}

    export type RoundEventFilter = globalThis.Record<string, never>;

    export interface SeatEvent extends __gh_client_contract.DecodedContractEvent<
      "SeatEvent",
      {  },
      { "seat": bigint; "player": __gh_protocol.ContractAddress | null }
    > {}

    export type SeatEventFilter = globalThis.Record<string, never>;

    export interface SeedEvent extends __gh_client_contract.DecodedContractEvent<
      "SeedEvent",
      {  },
      { "seat": bigint; "cell": bigint }
    > {}

    export type SeedEventFilter = globalThis.Record<string, never>;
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

export namespace Overgrow {

  export namespace v0_1 {

    export type BoardArgs = void;
    export type BoardResult = __gh_codegen.overgrow$v0_1$Board;

    export interface InitializeArgs {
      config: __gh_codegen.overgrow$v0_1$Config;
    }
    export type InitializeResult = void;

    export interface JoinArgs {
      seat: bigint;
    }
    export type JoinResult = void;

    export interface PlantArgs {
      seat: bigint;
      cell: bigint;
    }
    export type PlantResult = void;

    export type PlayersArgs = void;
    export type PlayersResult = (__gh_protocol.ContractAddress | null)[];

    export type StandingsArgs = void;
    export type StandingsResult = __gh_codegen.overgrow$v0_1$Winner[];

    export type WakeArgs = void;
    export type WakeResult = void;

    export type DeclaredException =
      {
        kind: "declared";
        name: "OvergrowError";
        selector: 0x103ee14118fd8bdan;
        value: __gh_codegen.overgrow$v0_1$OvergrowError;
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
            { name: __gh_s("data"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, max_len: 1024n } } },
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
      name: __gh_s("Overgrow"),
      vers: __gh_s("0.1.0"),
      throws: [
        { selector: 0x103ee14118fd8bdan, ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("overgrow"), major: __gh_s("0.1"), module_path: __gh_s("overgrow"), declared: __gh_s("OvergrowError") }, args: [] } } },
      ],
      methods: [
        {
          name: __gh_s("board"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("overgrow"), major: __gh_s("0.1"), module_path: __gh_s("overgrow"), declared: __gh_s("Board") }, args: [] } },
          effect: null,
        },
        {
          name: __gh_s("initialize"),
          args: [
            { name: __gh_s("config"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("overgrow"), major: __gh_s("0.1"), module_path: __gh_s("overgrow"), declared: __gh_s("Config") }, args: [] } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("join"),
          args: [
            { name: __gh_s("seat"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("plant"),
          args: [
            { name: __gh_s("seat"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
            { name: __gh_s("cell"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("players"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Address } }, max_len: 4294967295n } },
          effect: null,
        },
        {
          name: __gh_s("standings"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("overgrow"), major: __gh_s("0.1"), module_path: __gh_s("overgrow"), declared: __gh_s("Winner") }, args: [] } }, max_len: 4294967295n } },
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
        name: { crate_name: __gh_s("overgrow"), major: __gh_s("0.1"), module_path: __gh_s("overgrow"), declared: __gh_s("Board") },
        type_params: [],
        fields: [
          { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("step"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("cells"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, max_len: 576n } } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("overgrow"), major: __gh_s("0.1"), module_path: __gh_s("overgrow"), declared: __gh_s("Config") },
        type_params: [],
        fields: [
          { name: __gh_s("port"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("home"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
          { name: __gh_s("tasks"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("random"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefEnum,
      enum_def: {
        name: { crate_name: __gh_s("overgrow"), major: __gh_s("0.1"), module_path: __gh_s("overgrow"), declared: __gh_s("OvergrowError") },
        variants: [
          { name: __gh_s("AlreadyInitialized"), value: 1n },
          { name: __gh_s("NotAllowed"), value: 2n },
          { name: __gh_s("Stranger"), value: 3n },
          { name: __gh_s("WrongRoom"), value: 4n },
          { name: __gh_s("BadState"), value: 5n },
          { name: __gh_s("SeatTaken"), value: 6n },
          { name: __gh_s("AlreadySeated"), value: 7n },
          { name: __gh_s("OutsideGarden"), value: 8n },
          { name: __gh_s("TooSoon"), value: 9n },
          { name: __gh_s("RoundOver"), value: 10n },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("overgrow"), major: __gh_s("0.1"), module_path: __gh_s("overgrow"), declared: __gh_s("Winner") },
        type_params: [],
        fields: [
          { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("wins"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        ],
      },
    },
  ],
  events: [
    {
      name: { crate_name: __gh_s("overgrow"), major: __gh_s("0.1"), module_path: __gh_s("overgrow"), declared: __gh_s("GrowEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("2479248118197eb9614e69b7a585b8127272020b333abdee95880409b5fae061")),
      topics: [
      ],
      fields: [
        { name: __gh_s("board"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("overgrow"), major: __gh_s("0.1"), module_path: __gh_s("overgrow"), declared: __gh_s("Board") }, args: [] } } },
      ],
    },
    {
      name: { crate_name: __gh_s("overgrow"), major: __gh_s("0.1"), module_path: __gh_s("overgrow"), declared: __gh_s("RoundEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("e61825e8d68b1e1bdf37e3bba44d8e1652a37beb60b51d4ff3520d630e6da933")),
      topics: [
      ],
      fields: [
        { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        { name: __gh_s("winner"), ty: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Address } } },
      ],
    },
    {
      name: { crate_name: __gh_s("overgrow"), major: __gh_s("0.1"), module_path: __gh_s("overgrow"), declared: __gh_s("SeatEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("0593dc9dc1eecccc948b1f7ad5119d0db8c5d1848dbbcae68f6da0187747898c")),
      topics: [
      ],
      fields: [
        { name: __gh_s("seat"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Address } } },
      ],
    },
    {
      name: { crate_name: __gh_s("overgrow"), major: __gh_s("0.1"), module_path: __gh_s("overgrow"), declared: __gh_s("SeedEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("da6dfb57b5f7fe61f806d322990adf8d7bd63336b06ba499896bbd05d3a02d9f")),
      topics: [
      ],
      fields: [
        { name: __gh_s("seat"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        { name: __gh_s("cell"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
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
      effect: spec.interfaces[1]!.methods[0]!.effect,
      args: [
        {
          abiName: "tag",
          publicName: "tag",
          type: spec.interfaces[1]!.methods[0]!.args[0]!.ty,
        },
        {
          abiName: "value",
          publicName: "value",
          type: spec.interfaces[1]!.methods[0]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[0]!.return_type,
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

export const Overgrow = {
  v0_1: {
    board: __gh_client_contract.defineContractMethod<
      Overgrow.v0_1.BoardArgs,
      Overgrow.v0_1.BoardResult,
      Overgrow.v0_1.DeclaredException
    >({
      interfaceName: "Overgrow",
      interfaceVersion: "0.1.0",
      abiName: "board",
      publicName: "board",
      entrypoint: __gh_entrypoints.Overgrow.v0_1.board,
      effect: spec.interfaces[3]!.methods[0]!.effect,
      args: [
      ],
      returnType: spec.interfaces[3]!.methods[0]!.return_type,
      throws: [
        {
          selector: 0x103ee14118fd8bdan,
          name: "OvergrowError",
          type: spec.interfaces[3]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    initialize: __gh_client_contract.defineContractMethod<
      Overgrow.v0_1.InitializeArgs,
      Overgrow.v0_1.InitializeResult,
      Overgrow.v0_1.DeclaredException
    >({
      interfaceName: "Overgrow",
      interfaceVersion: "0.1.0",
      abiName: "initialize",
      publicName: "initialize",
      entrypoint: __gh_entrypoints.Overgrow.v0_1.initialize,
      effect: spec.interfaces[3]!.methods[1]!.effect,
      args: [
        {
          abiName: "config",
          publicName: "config",
          type: spec.interfaces[3]!.methods[1]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[3]!.methods[1]!.return_type,
      throws: [
        {
          selector: 0x103ee14118fd8bdan,
          name: "OvergrowError",
          type: spec.interfaces[3]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    join: __gh_client_contract.defineContractMethod<
      Overgrow.v0_1.JoinArgs,
      Overgrow.v0_1.JoinResult,
      Overgrow.v0_1.DeclaredException
    >({
      interfaceName: "Overgrow",
      interfaceVersion: "0.1.0",
      abiName: "join",
      publicName: "join",
      entrypoint: __gh_entrypoints.Overgrow.v0_1.join,
      effect: spec.interfaces[3]!.methods[2]!.effect,
      args: [
        {
          abiName: "seat",
          publicName: "seat",
          type: spec.interfaces[3]!.methods[2]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[3]!.methods[2]!.return_type,
      throws: [
        {
          selector: 0x103ee14118fd8bdan,
          name: "OvergrowError",
          type: spec.interfaces[3]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    plant: __gh_client_contract.defineContractMethod<
      Overgrow.v0_1.PlantArgs,
      Overgrow.v0_1.PlantResult,
      Overgrow.v0_1.DeclaredException
    >({
      interfaceName: "Overgrow",
      interfaceVersion: "0.1.0",
      abiName: "plant",
      publicName: "plant",
      entrypoint: __gh_entrypoints.Overgrow.v0_1.plant,
      effect: spec.interfaces[3]!.methods[3]!.effect,
      args: [
        {
          abiName: "seat",
          publicName: "seat",
          type: spec.interfaces[3]!.methods[3]!.args[0]!.ty,
        },
        {
          abiName: "cell",
          publicName: "cell",
          type: spec.interfaces[3]!.methods[3]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[3]!.methods[3]!.return_type,
      throws: [
        {
          selector: 0x103ee14118fd8bdan,
          name: "OvergrowError",
          type: spec.interfaces[3]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    players: __gh_client_contract.defineContractMethod<
      Overgrow.v0_1.PlayersArgs,
      Overgrow.v0_1.PlayersResult,
      Overgrow.v0_1.DeclaredException
    >({
      interfaceName: "Overgrow",
      interfaceVersion: "0.1.0",
      abiName: "players",
      publicName: "players",
      entrypoint: __gh_entrypoints.Overgrow.v0_1.players,
      effect: spec.interfaces[3]!.methods[4]!.effect,
      args: [
      ],
      returnType: spec.interfaces[3]!.methods[4]!.return_type,
      throws: [
        {
          selector: 0x103ee14118fd8bdan,
          name: "OvergrowError",
          type: spec.interfaces[3]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    standings: __gh_client_contract.defineContractMethod<
      Overgrow.v0_1.StandingsArgs,
      Overgrow.v0_1.StandingsResult,
      Overgrow.v0_1.DeclaredException
    >({
      interfaceName: "Overgrow",
      interfaceVersion: "0.1.0",
      abiName: "standings",
      publicName: "standings",
      entrypoint: __gh_entrypoints.Overgrow.v0_1.standings,
      effect: spec.interfaces[3]!.methods[5]!.effect,
      args: [
      ],
      returnType: spec.interfaces[3]!.methods[5]!.return_type,
      throws: [
        {
          selector: 0x103ee14118fd8bdan,
          name: "OvergrowError",
          type: spec.interfaces[3]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    wake: __gh_client_contract.defineContractMethod<
      Overgrow.v0_1.WakeArgs,
      Overgrow.v0_1.WakeResult,
      Overgrow.v0_1.DeclaredException
    >({
      interfaceName: "Overgrow",
      interfaceVersion: "0.1.0",
      abiName: "wake",
      publicName: "wake",
      entrypoint: __gh_entrypoints.Overgrow.v0_1.wake,
      effect: spec.interfaces[3]!.methods[6]!.effect,
      args: [
      ],
      returnType: spec.interfaces[3]!.methods[6]!.return_type,
      throws: [
        {
          selector: 0x103ee14118fd8bdan,
          name: "OvergrowError",
          type: spec.interfaces[3]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export const overgrow = {
  v0_1: {
    GrowEvent: __gh_client_contract.defineContractEvent<
      "GrowEvent",
      overgrow.v0_1.GrowEvent["topics"],
      overgrow.v0_1.GrowEvent["fields"],
      overgrow.v0_1.GrowEventFilter
    >({
      name: "GrowEvent",
      signature: spec.events[0]!.signature,
      topics: [
      ],
      fields: [
        { name: "board", type: spec.events[0]!.fields[0]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    OvergrowError: {
      "AlreadyInitialized": 1n,
      "NotAllowed": 2n,
      "Stranger": 3n,
      "WrongRoom": 4n,
      "BadState": 5n,
      "SeatTaken": 6n,
      "AlreadySeated": 7n,
      "OutsideGarden": 8n,
      "TooSoon": 9n,
      "RoundOver": 10n,
    },
    RoundEvent: __gh_client_contract.defineContractEvent<
      "RoundEvent",
      overgrow.v0_1.RoundEvent["topics"],
      overgrow.v0_1.RoundEvent["fields"],
      overgrow.v0_1.RoundEventFilter
    >({
      name: "RoundEvent",
      signature: spec.events[1]!.signature,
      topics: [
      ],
      fields: [
        { name: "round", type: spec.events[1]!.fields[0]!.ty },
        { name: "winner", type: spec.events[1]!.fields[1]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    SeatEvent: __gh_client_contract.defineContractEvent<
      "SeatEvent",
      overgrow.v0_1.SeatEvent["topics"],
      overgrow.v0_1.SeatEvent["fields"],
      overgrow.v0_1.SeatEventFilter
    >({
      name: "SeatEvent",
      signature: spec.events[2]!.signature,
      topics: [
      ],
      fields: [
        { name: "seat", type: spec.events[2]!.fields[0]!.ty },
        { name: "player", type: spec.events[2]!.fields[1]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    SeedEvent: __gh_client_contract.defineContractEvent<
      "SeedEvent",
      overgrow.v0_1.SeedEvent["topics"],
      overgrow.v0_1.SeedEvent["fields"],
      overgrow.v0_1.SeedEventFilter
    >({
      name: "SeedEvent",
      signature: spec.events[3]!.signature,
      topics: [
      ],
      fields: [
        { name: "seat", type: spec.events[3]!.fields[0]!.ty },
        { name: "cell", type: spec.events[3]!.fields[1]!.ty },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export type FlybyAppEvent = overgrow.v0_1.GrowEvent | overgrow.v0_1.RoundEvent | overgrow.v0_1.SeatEvent | overgrow.v0_1.SeedEvent;

export function decodeEvent(__gh_event: { topics: globalThis.Uint8Array[]; data: globalThis.Uint8Array }): FlybyAppEvent | null {
  return overgrow.v0_1.GrowEvent.decode(__gh_event) ?? overgrow.v0_1.RoundEvent.decode(__gh_event) ?? overgrow.v0_1.SeatEvent.decode(__gh_event) ?? overgrow.v0_1.SeedEvent.decode(__gh_event);
}

// The types the namespaces above refer to, under names no declaration can capture.
export namespace __gh_codegen {
  export type flyby_engine$v0_1$StellarAddress = flyby_engine.v0_1.StellarAddress;
  export type overgrow$v0_1$Board = overgrow.v0_1.Board;
  export type overgrow$v0_1$Config = overgrow.v0_1.Config;
  export type overgrow$v0_1$OvergrowError = overgrow.v0_1.OvergrowError;
  export type overgrow$v0_1$Winner = overgrow.v0_1.Winner;
}
