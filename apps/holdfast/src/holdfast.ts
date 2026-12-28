// Generated from holdfast.rv32a - FlybyApp interface v0.1.0
// Generated from holdfast.rv32a - Holdfast interface v0.1.0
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
  Holdfast: {
    v0_1: {
      end: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("aaf5f3b497294960")),
      fighters: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("23ca88a210eebb25")),
      fire: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("e9707b6cc664d0f1")),
      initialize: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("e2e3650b1c93ea9d")),
      join: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("a503d8dbf7f198e3")),
      leave: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("5f6a5e10c676945d")),
      round: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("71631afa9de50051")),
      spawn: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("89bee2914a2af392")),
      standings: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("891c89b109c19696")),
      step: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("9e270d3b18b603ef")),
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

export namespace holdfast {

  export namespace v0_1 {

    export interface Config { "port": __gh_protocol.ContractAddress; "home": __gh_codegen.flyby_engine$v0_1$StellarAddress; "bots": __gh_protocol.ContractAddress[]; }

    export interface Fighter { "seat": bigint; "player": __gh_protocol.ContractAddress; "pose": __gh_codegen.holdfast$v0_1$Pose; "told": bigint; "shot": __gh_codegen.holdfast$v0_1$Mark | null; "alive": boolean; "away": bigint; "safe": boolean; "health": bigint; "armor": bigint; "hurt": bigint; "rounds": bigint; "kills": bigint; "deaths": bigint; }

    export interface Hit { "seat": bigint; "zone": bigint; "damage": bigint; "health": bigint; "armor": bigint; }

    export type HoldfastError = 1n | 2n | 3n | 4n | 5n | 6n | 7n | 8n | 9n | 10n | 11n | 12n;

    export interface Mark { "time": bigint; "at": __gh_codegen.holdfast$v0_1$arena$Point; "crouched": boolean; }

    export interface Pose { "at": __gh_codegen.holdfast$v0_1$arena$Point; "yaw": bigint; "pitch": bigint; "stance": bigint; }

    export interface Round { "number": bigint; "starts": bigint; "ends": bigint; }

    export interface Winner { "player": __gh_protocol.ContractAddress; "wins": bigint; }

    export interface RoundEvent extends __gh_client_contract.DecodedContractEvent<
      "RoundEvent",
      {  },
      { "round": __gh_codegen.holdfast$v0_1$Round; "winner": __gh_protocol.ContractAddress | null }
    > {}

    export type RoundEventFilter = globalThis.Record<string, never>;

    export interface SeatEvent extends __gh_client_contract.DecodedContractEvent<
      "SeatEvent",
      {  },
      { "seat": bigint; "player": __gh_protocol.ContractAddress | null }
    > {}

    export type SeatEventFilter = globalThis.Record<string, never>;

    export interface ShotEvent extends __gh_client_contract.DecodedContractEvent<
      "ShotEvent",
      {  },
      { "seat": bigint; "time": bigint; "from": __gh_codegen.holdfast$v0_1$arena$Point; "stance": bigint; "to": __gh_codegen.holdfast$v0_1$arena$Point; "hit": __gh_codegen.holdfast$v0_1$Hit | null; "rounds": bigint }
    > {}

    export type ShotEventFilter = globalThis.Record<string, never>;

    export interface SpawnEvent extends __gh_client_contract.DecodedContractEvent<
      "SpawnEvent",
      {  },
      { "seat": bigint; "round": bigint; "life": bigint; "time": bigint; "at": __gh_codegen.holdfast$v0_1$arena$Point; "yaw": bigint }
    > {}

    export type SpawnEventFilter = globalThis.Record<string, never>;

    export interface StepEvent extends __gh_client_contract.DecodedContractEvent<
      "StepEvent",
      {  },
      { "seat": bigint; "time": bigint; "pose": __gh_codegen.holdfast$v0_1$Pose; "told": bigint }
    > {}

    export type StepEventFilter = globalThis.Record<string, never>;

    export namespace arena {

      export interface Point { "x": bigint; "y": bigint; "z": bigint; }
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

export namespace Holdfast {

  export namespace v0_1 {

    export type EndArgs = void;
    export type EndResult = void;

    export type FightersArgs = void;
    export type FightersResult = __gh_codegen.holdfast$v0_1$Fighter[];

    export interface FireArgs {
      seat: bigint;
      path: __gh_codegen.holdfast$v0_1$arena$Point[];
      ray: __gh_codegen.holdfast$v0_1$arena$Point;
      seen: bigint;
      stance: bigint;
    }
    export type FireResult = void;

    export interface InitializeArgs {
      config: __gh_codegen.holdfast$v0_1$Config;
    }
    export type InitializeResult = void;

    export interface JoinArgs {
      seat: bigint;
    }
    export type JoinResult = void;

    export interface LeaveArgs {
      seat: bigint;
    }
    export type LeaveResult = void;

    export type RoundArgs = void;
    export type RoundResult = __gh_codegen.holdfast$v0_1$Round;

    export interface SpawnArgs {
      seat: bigint;
    }
    export type SpawnResult = void;

    export type StandingsArgs = void;
    export type StandingsResult = __gh_codegen.holdfast$v0_1$Winner[];

    export interface StepArgs {
      seat: bigint;
      first: bigint;
      path: __gh_codegen.holdfast$v0_1$arena$Point[];
      yaw: bigint;
      pitch: bigint;
      stance: bigint;
      loaded: bigint;
    }
    export type StepResult = void;

    export type DeclaredException =
      {
        kind: "declared";
        name: "HoldfastError";
        selector: 0xf8a0f91d4dd1869fn;
        value: __gh_codegen.holdfast$v0_1$HoldfastError;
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
      name: __gh_s("Holdfast"),
      vers: __gh_s("0.1.0"),
      throws: [
        { selector: 0xf8a0f91d4dd1869fn, ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast"), declared: __gh_s("HoldfastError") }, args: [] } } },
      ],
      methods: [
        {
          name: __gh_s("end"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("fighters"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast"), declared: __gh_s("Fighter") }, args: [] } }, max_len: 4294967295n } },
          effect: null,
        },
        {
          name: __gh_s("fire"),
          args: [
            { name: __gh_s("seat"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
            { name: __gh_s("path"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast::arena"), declared: __gh_s("Point") }, args: [] } }, max_len: 4294967295n } } },
            { name: __gh_s("ray"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast::arena"), declared: __gh_s("Point") }, args: [] } } },
            { name: __gh_s("seen"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("stance"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("initialize"),
          args: [
            { name: __gh_s("config"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast"), declared: __gh_s("Config") }, args: [] } } },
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
          name: __gh_s("leave"),
          args: [
            { name: __gh_s("seat"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("round"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast"), declared: __gh_s("Round") }, args: [] } },
          effect: null,
        },
        {
          name: __gh_s("spawn"),
          args: [
            { name: __gh_s("seat"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("standings"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast"), declared: __gh_s("Winner") }, args: [] } }, max_len: 4294967295n } },
          effect: null,
        },
        {
          name: __gh_s("step"),
          args: [
            { name: __gh_s("seat"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
            { name: __gh_s("first"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
            { name: __gh_s("path"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast::arena"), declared: __gh_s("Point") }, args: [] } }, max_len: 4294967295n } } },
            { name: __gh_s("yaw"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
            { name: __gh_s("pitch"), ty: { v: __gh_contract_spec.ContractTypeKind.I32 } },
            { name: __gh_s("stance"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
            { name: __gh_s("loaded"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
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
        name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast"), declared: __gh_s("Config") },
        type_params: [],
        fields: [
          { name: __gh_s("port"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("home"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
          { name: __gh_s("bots"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Address }, max_len: 4294967295n } } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast"), declared: __gh_s("Fighter") },
        type_params: [],
        fields: [
          { name: __gh_s("seat"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("pose"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast"), declared: __gh_s("Pose") }, args: [] } } },
          { name: __gh_s("told"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("shot"), ty: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast"), declared: __gh_s("Mark") }, args: [] } } } },
          { name: __gh_s("alive"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
          { name: __gh_s("away"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("safe"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
          { name: __gh_s("health"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("armor"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("hurt"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("rounds"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("kills"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("deaths"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast"), declared: __gh_s("Hit") },
        type_params: [],
        fields: [
          { name: __gh_s("seat"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("zone"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("damage"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("health"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("armor"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefEnum,
      enum_def: {
        name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast"), declared: __gh_s("HoldfastError") },
        variants: [
          { name: __gh_s("AlreadyInitialized"), value: 1n },
          { name: __gh_s("NotAllowed"), value: 2n },
          { name: __gh_s("Stranger"), value: 3n },
          { name: __gh_s("WrongRoom"), value: 4n },
          { name: __gh_s("BadState"), value: 5n },
          { name: __gh_s("SeatTaken"), value: 6n },
          { name: __gh_s("AlreadySeated"), value: 7n },
          { name: __gh_s("Down"), value: 8n },
          { name: __gh_s("TooSoon"), value: 9n },
          { name: __gh_s("BadStep"), value: 10n },
          { name: __gh_s("NotReady"), value: 11n },
          { name: __gh_s("RoundOver"), value: 12n },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast"), declared: __gh_s("Mark") },
        type_params: [],
        fields: [
          { name: __gh_s("time"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("at"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast::arena"), declared: __gh_s("Point") }, args: [] } } },
          { name: __gh_s("crouched"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast"), declared: __gh_s("Pose") },
        type_params: [],
        fields: [
          { name: __gh_s("at"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast::arena"), declared: __gh_s("Point") }, args: [] } } },
          { name: __gh_s("yaw"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("pitch"), ty: { v: __gh_contract_spec.ContractTypeKind.I32 } },
          { name: __gh_s("stance"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast"), declared: __gh_s("Round") },
        type_params: [],
        fields: [
          { name: __gh_s("number"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("starts"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("ends"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast"), declared: __gh_s("Winner") },
        type_params: [],
        fields: [
          { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("wins"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast::arena"), declared: __gh_s("Point") },
        type_params: [],
        fields: [
          { name: __gh_s("x"), ty: { v: __gh_contract_spec.ContractTypeKind.I32 } },
          { name: __gh_s("y"), ty: { v: __gh_contract_spec.ContractTypeKind.I32 } },
          { name: __gh_s("z"), ty: { v: __gh_contract_spec.ContractTypeKind.I32 } },
        ],
      },
    },
  ],
  events: [
    {
      name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast"), declared: __gh_s("RoundEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("5cad15d594e0e844818b03ddcc6180a9250f3f7dcea7b5f330b70bc95769fa6d")),
      topics: [
      ],
      fields: [
        { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast"), declared: __gh_s("Round") }, args: [] } } },
        { name: __gh_s("winner"), ty: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Address } } },
      ],
    },
    {
      name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast"), declared: __gh_s("SeatEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("b314ac96640664da39de79b5ffb2aac1ac6db55f32049914eb41a4912cb94e49")),
      topics: [
      ],
      fields: [
        { name: __gh_s("seat"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Address } } },
      ],
    },
    {
      name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast"), declared: __gh_s("ShotEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("6e18b06db01781fc5dfceade908942bf5c1d72753a3d090b16f0fbc593384aff")),
      topics: [
      ],
      fields: [
        { name: __gh_s("seat"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        { name: __gh_s("time"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("from"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast::arena"), declared: __gh_s("Point") }, args: [] } } },
        { name: __gh_s("stance"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        { name: __gh_s("to"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast::arena"), declared: __gh_s("Point") }, args: [] } } },
        { name: __gh_s("hit"), ty: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast"), declared: __gh_s("Hit") }, args: [] } } } },
        { name: __gh_s("rounds"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
      ],
    },
    {
      name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast"), declared: __gh_s("SpawnEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("4dbce06716a927ac771c68d6557e5b7aa69ca2c104922697594b5322e98b9452")),
      topics: [
      ],
      fields: [
        { name: __gh_s("seat"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        { name: __gh_s("life"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        { name: __gh_s("time"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("at"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast::arena"), declared: __gh_s("Point") }, args: [] } } },
        { name: __gh_s("yaw"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
      ],
    },
    {
      name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast"), declared: __gh_s("StepEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("0c87505bf285db48c152bc13a1482c4be0a0d0f46292f7edf1a6d12fbd647b31")),
      topics: [
      ],
      fields: [
        { name: __gh_s("seat"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        { name: __gh_s("time"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("pose"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("holdfast"), major: __gh_s("0.1"), module_path: __gh_s("holdfast"), declared: __gh_s("Pose") }, args: [] } } },
        { name: __gh_s("told"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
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

export const Holdfast = {
  v0_1: {
    end: __gh_client_contract.defineContractMethod<
      Holdfast.v0_1.EndArgs,
      Holdfast.v0_1.EndResult,
      Holdfast.v0_1.DeclaredException
    >({
      interfaceName: "Holdfast",
      interfaceVersion: "0.1.0",
      abiName: "end",
      publicName: "end",
      entrypoint: __gh_entrypoints.Holdfast.v0_1.end,
      effect: spec.interfaces[1]!.methods[0]!.effect,
      args: [
      ],
      returnType: spec.interfaces[1]!.methods[0]!.return_type,
      throws: [
        {
          selector: 0xf8a0f91d4dd1869fn,
          name: "HoldfastError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    fighters: __gh_client_contract.defineContractMethod<
      Holdfast.v0_1.FightersArgs,
      Holdfast.v0_1.FightersResult,
      Holdfast.v0_1.DeclaredException
    >({
      interfaceName: "Holdfast",
      interfaceVersion: "0.1.0",
      abiName: "fighters",
      publicName: "fighters",
      entrypoint: __gh_entrypoints.Holdfast.v0_1.fighters,
      effect: spec.interfaces[1]!.methods[1]!.effect,
      args: [
      ],
      returnType: spec.interfaces[1]!.methods[1]!.return_type,
      throws: [
        {
          selector: 0xf8a0f91d4dd1869fn,
          name: "HoldfastError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    fire: __gh_client_contract.defineContractMethod<
      Holdfast.v0_1.FireArgs,
      Holdfast.v0_1.FireResult,
      Holdfast.v0_1.DeclaredException
    >({
      interfaceName: "Holdfast",
      interfaceVersion: "0.1.0",
      abiName: "fire",
      publicName: "fire",
      entrypoint: __gh_entrypoints.Holdfast.v0_1.fire,
      effect: spec.interfaces[1]!.methods[2]!.effect,
      args: [
        {
          abiName: "seat",
          publicName: "seat",
          type: spec.interfaces[1]!.methods[2]!.args[0]!.ty,
        },
        {
          abiName: "path",
          publicName: "path",
          type: spec.interfaces[1]!.methods[2]!.args[1]!.ty,
        },
        {
          abiName: "ray",
          publicName: "ray",
          type: spec.interfaces[1]!.methods[2]!.args[2]!.ty,
        },
        {
          abiName: "seen",
          publicName: "seen",
          type: spec.interfaces[1]!.methods[2]!.args[3]!.ty,
        },
        {
          abiName: "stance",
          publicName: "stance",
          type: spec.interfaces[1]!.methods[2]!.args[4]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[2]!.return_type,
      throws: [
        {
          selector: 0xf8a0f91d4dd1869fn,
          name: "HoldfastError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    initialize: __gh_client_contract.defineContractMethod<
      Holdfast.v0_1.InitializeArgs,
      Holdfast.v0_1.InitializeResult,
      Holdfast.v0_1.DeclaredException
    >({
      interfaceName: "Holdfast",
      interfaceVersion: "0.1.0",
      abiName: "initialize",
      publicName: "initialize",
      entrypoint: __gh_entrypoints.Holdfast.v0_1.initialize,
      effect: spec.interfaces[1]!.methods[3]!.effect,
      args: [
        {
          abiName: "config",
          publicName: "config",
          type: spec.interfaces[1]!.methods[3]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[3]!.return_type,
      throws: [
        {
          selector: 0xf8a0f91d4dd1869fn,
          name: "HoldfastError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    join: __gh_client_contract.defineContractMethod<
      Holdfast.v0_1.JoinArgs,
      Holdfast.v0_1.JoinResult,
      Holdfast.v0_1.DeclaredException
    >({
      interfaceName: "Holdfast",
      interfaceVersion: "0.1.0",
      abiName: "join",
      publicName: "join",
      entrypoint: __gh_entrypoints.Holdfast.v0_1.join,
      effect: spec.interfaces[1]!.methods[4]!.effect,
      args: [
        {
          abiName: "seat",
          publicName: "seat",
          type: spec.interfaces[1]!.methods[4]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[4]!.return_type,
      throws: [
        {
          selector: 0xf8a0f91d4dd1869fn,
          name: "HoldfastError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    leave: __gh_client_contract.defineContractMethod<
      Holdfast.v0_1.LeaveArgs,
      Holdfast.v0_1.LeaveResult,
      Holdfast.v0_1.DeclaredException
    >({
      interfaceName: "Holdfast",
      interfaceVersion: "0.1.0",
      abiName: "leave",
      publicName: "leave",
      entrypoint: __gh_entrypoints.Holdfast.v0_1.leave,
      effect: spec.interfaces[1]!.methods[5]!.effect,
      args: [
        {
          abiName: "seat",
          publicName: "seat",
          type: spec.interfaces[1]!.methods[5]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[5]!.return_type,
      throws: [
        {
          selector: 0xf8a0f91d4dd1869fn,
          name: "HoldfastError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    round: __gh_client_contract.defineContractMethod<
      Holdfast.v0_1.RoundArgs,
      Holdfast.v0_1.RoundResult,
      Holdfast.v0_1.DeclaredException
    >({
      interfaceName: "Holdfast",
      interfaceVersion: "0.1.0",
      abiName: "round",
      publicName: "round",
      entrypoint: __gh_entrypoints.Holdfast.v0_1.round,
      effect: spec.interfaces[1]!.methods[6]!.effect,
      args: [
      ],
      returnType: spec.interfaces[1]!.methods[6]!.return_type,
      throws: [
        {
          selector: 0xf8a0f91d4dd1869fn,
          name: "HoldfastError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    spawn: __gh_client_contract.defineContractMethod<
      Holdfast.v0_1.SpawnArgs,
      Holdfast.v0_1.SpawnResult,
      Holdfast.v0_1.DeclaredException
    >({
      interfaceName: "Holdfast",
      interfaceVersion: "0.1.0",
      abiName: "spawn",
      publicName: "spawn",
      entrypoint: __gh_entrypoints.Holdfast.v0_1.spawn,
      effect: spec.interfaces[1]!.methods[7]!.effect,
      args: [
        {
          abiName: "seat",
          publicName: "seat",
          type: spec.interfaces[1]!.methods[7]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[7]!.return_type,
      throws: [
        {
          selector: 0xf8a0f91d4dd1869fn,
          name: "HoldfastError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    standings: __gh_client_contract.defineContractMethod<
      Holdfast.v0_1.StandingsArgs,
      Holdfast.v0_1.StandingsResult,
      Holdfast.v0_1.DeclaredException
    >({
      interfaceName: "Holdfast",
      interfaceVersion: "0.1.0",
      abiName: "standings",
      publicName: "standings",
      entrypoint: __gh_entrypoints.Holdfast.v0_1.standings,
      effect: spec.interfaces[1]!.methods[8]!.effect,
      args: [
      ],
      returnType: spec.interfaces[1]!.methods[8]!.return_type,
      throws: [
        {
          selector: 0xf8a0f91d4dd1869fn,
          name: "HoldfastError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    step: __gh_client_contract.defineContractMethod<
      Holdfast.v0_1.StepArgs,
      Holdfast.v0_1.StepResult,
      Holdfast.v0_1.DeclaredException
    >({
      interfaceName: "Holdfast",
      interfaceVersion: "0.1.0",
      abiName: "step",
      publicName: "step",
      entrypoint: __gh_entrypoints.Holdfast.v0_1.step,
      effect: spec.interfaces[1]!.methods[9]!.effect,
      args: [
        {
          abiName: "seat",
          publicName: "seat",
          type: spec.interfaces[1]!.methods[9]!.args[0]!.ty,
        },
        {
          abiName: "first",
          publicName: "first",
          type: spec.interfaces[1]!.methods[9]!.args[1]!.ty,
        },
        {
          abiName: "path",
          publicName: "path",
          type: spec.interfaces[1]!.methods[9]!.args[2]!.ty,
        },
        {
          abiName: "yaw",
          publicName: "yaw",
          type: spec.interfaces[1]!.methods[9]!.args[3]!.ty,
        },
        {
          abiName: "pitch",
          publicName: "pitch",
          type: spec.interfaces[1]!.methods[9]!.args[4]!.ty,
        },
        {
          abiName: "stance",
          publicName: "stance",
          type: spec.interfaces[1]!.methods[9]!.args[5]!.ty,
        },
        {
          abiName: "loaded",
          publicName: "loaded",
          type: spec.interfaces[1]!.methods[9]!.args[6]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[9]!.return_type,
      throws: [
        {
          selector: 0xf8a0f91d4dd1869fn,
          name: "HoldfastError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export const holdfast = {
  v0_1: {
    HoldfastError: {
      "AlreadyInitialized": 1n,
      "NotAllowed": 2n,
      "Stranger": 3n,
      "WrongRoom": 4n,
      "BadState": 5n,
      "SeatTaken": 6n,
      "AlreadySeated": 7n,
      "Down": 8n,
      "TooSoon": 9n,
      "BadStep": 10n,
      "NotReady": 11n,
      "RoundOver": 12n,
    },
    RoundEvent: __gh_client_contract.defineContractEvent<
      "RoundEvent",
      holdfast.v0_1.RoundEvent["topics"],
      holdfast.v0_1.RoundEvent["fields"],
      holdfast.v0_1.RoundEventFilter
    >({
      name: "RoundEvent",
      signature: spec.events[0]!.signature,
      topics: [
      ],
      fields: [
        { name: "round", type: spec.events[0]!.fields[0]!.ty },
        { name: "winner", type: spec.events[0]!.fields[1]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    SeatEvent: __gh_client_contract.defineContractEvent<
      "SeatEvent",
      holdfast.v0_1.SeatEvent["topics"],
      holdfast.v0_1.SeatEvent["fields"],
      holdfast.v0_1.SeatEventFilter
    >({
      name: "SeatEvent",
      signature: spec.events[1]!.signature,
      topics: [
      ],
      fields: [
        { name: "seat", type: spec.events[1]!.fields[0]!.ty },
        { name: "player", type: spec.events[1]!.fields[1]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    ShotEvent: __gh_client_contract.defineContractEvent<
      "ShotEvent",
      holdfast.v0_1.ShotEvent["topics"],
      holdfast.v0_1.ShotEvent["fields"],
      holdfast.v0_1.ShotEventFilter
    >({
      name: "ShotEvent",
      signature: spec.events[2]!.signature,
      topics: [
      ],
      fields: [
        { name: "seat", type: spec.events[2]!.fields[0]!.ty },
        { name: "time", type: spec.events[2]!.fields[1]!.ty },
        { name: "from", type: spec.events[2]!.fields[2]!.ty },
        { name: "stance", type: spec.events[2]!.fields[3]!.ty },
        { name: "to", type: spec.events[2]!.fields[4]!.ty },
        { name: "hit", type: spec.events[2]!.fields[5]!.ty },
        { name: "rounds", type: spec.events[2]!.fields[6]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    SpawnEvent: __gh_client_contract.defineContractEvent<
      "SpawnEvent",
      holdfast.v0_1.SpawnEvent["topics"],
      holdfast.v0_1.SpawnEvent["fields"],
      holdfast.v0_1.SpawnEventFilter
    >({
      name: "SpawnEvent",
      signature: spec.events[3]!.signature,
      topics: [
      ],
      fields: [
        { name: "seat", type: spec.events[3]!.fields[0]!.ty },
        { name: "round", type: spec.events[3]!.fields[1]!.ty },
        { name: "life", type: spec.events[3]!.fields[2]!.ty },
        { name: "time", type: spec.events[3]!.fields[3]!.ty },
        { name: "at", type: spec.events[3]!.fields[4]!.ty },
        { name: "yaw", type: spec.events[3]!.fields[5]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    StepEvent: __gh_client_contract.defineContractEvent<
      "StepEvent",
      holdfast.v0_1.StepEvent["topics"],
      holdfast.v0_1.StepEvent["fields"],
      holdfast.v0_1.StepEventFilter
    >({
      name: "StepEvent",
      signature: spec.events[4]!.signature,
      topics: [
      ],
      fields: [
        { name: "seat", type: spec.events[4]!.fields[0]!.ty },
        { name: "time", type: spec.events[4]!.fields[1]!.ty },
        { name: "pose", type: spec.events[4]!.fields[2]!.ty },
        { name: "told", type: spec.events[4]!.fields[3]!.ty },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export type FlybyAppEvent = holdfast.v0_1.RoundEvent | holdfast.v0_1.SeatEvent | holdfast.v0_1.ShotEvent | holdfast.v0_1.SpawnEvent | holdfast.v0_1.StepEvent;

export function decodeEvent(__gh_event: { topics: globalThis.Uint8Array[]; data: globalThis.Uint8Array }): FlybyAppEvent | null {
  return holdfast.v0_1.RoundEvent.decode(__gh_event) ?? holdfast.v0_1.SeatEvent.decode(__gh_event) ?? holdfast.v0_1.ShotEvent.decode(__gh_event) ?? holdfast.v0_1.SpawnEvent.decode(__gh_event) ?? holdfast.v0_1.StepEvent.decode(__gh_event);
}

// The types the namespaces above refer to, under names no declaration can capture.
export namespace __gh_codegen {
  export type flyby_engine$v0_1$StellarAddress = flyby_engine.v0_1.StellarAddress;
  export type holdfast$v0_1$Config = holdfast.v0_1.Config;
  export type holdfast$v0_1$Fighter = holdfast.v0_1.Fighter;
  export type holdfast$v0_1$Hit = holdfast.v0_1.Hit;
  export type holdfast$v0_1$HoldfastError = holdfast.v0_1.HoldfastError;
  export type holdfast$v0_1$Mark = holdfast.v0_1.Mark;
  export type holdfast$v0_1$Pose = holdfast.v0_1.Pose;
  export type holdfast$v0_1$Round = holdfast.v0_1.Round;
  export type holdfast$v0_1$Winner = holdfast.v0_1.Winner;
  export type holdfast$v0_1$arena$Point = holdfast.v0_1.arena.Point;
}
