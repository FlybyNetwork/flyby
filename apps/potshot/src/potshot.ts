// Generated from potshot.rv32a - FlybyApp interface v0.1.0
// Generated from potshot.rv32a - Potshot interface v0.1.0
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
  Potshot: {
    v0_1: {
      arena: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("896584e57cebeb89")),
      end: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("a524819b59580d88")),
      fighters: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("795348a79b161918")),
      fire: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("bbe9ee005d011ca3")),
      initialize: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("cd3c115a16c418fc")),
      join: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("862f40a6f0a5635b")),
      leave: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("ef09a16756c297d9")),
      reload: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("a216046e1830b6fc")),
      round: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("e63a1691ebd646a7")),
      spawn: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("38e16f41b4341da1")),
      standings: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("cfe866fede7cf1a4")),
      step: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("376b1d1158d93ba9")),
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

export namespace potshot {

  export namespace v0_1 {

    export interface Config { "port": __gh_protocol.ContractAddress; "home": __gh_codegen.flyby_engine$v0_1$StellarAddress; }

    export interface Fighter { "seat": bigint; "player": __gh_protocol.ContractAddress; "pose": __gh_codegen.potshot$v0_1$Pose; "alive": boolean; "away": bigint; "safe": boolean; "health": bigint; "rounds": bigint; "kills": bigint; "deaths": bigint; }

    export interface Hit { "seat": bigint; "head": boolean; "health": bigint; }

    export interface Pose { "at": __gh_codegen.potshot$v0_1$arena$Point; "yaw": bigint; "pitch": bigint; }

    export type PotshotError = 1n | 2n | 3n | 4n | 5n | 6n | 7n | 8n | 9n | 10n | 11n | 12n;

    export interface Round { "number": bigint; "starts": bigint; "ends": bigint; }

    export interface Winner { "player": __gh_protocol.ContractAddress; "wins": bigint; }

    export interface RoundEvent extends __gh_client_contract.DecodedContractEvent<
      "RoundEvent",
      {  },
      { "round": __gh_codegen.potshot$v0_1$Round; "winner": __gh_protocol.ContractAddress | null }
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
      { "seat": bigint; "time": bigint; "from": __gh_codegen.potshot$v0_1$arena$Point; "to": __gh_codegen.potshot$v0_1$arena$Point; "hit": __gh_codegen.potshot$v0_1$Hit | null }
    > {}

    export type ShotEventFilter = globalThis.Record<string, never>;

    export interface SpawnEvent extends __gh_client_contract.DecodedContractEvent<
      "SpawnEvent",
      {  },
      { "seat": bigint; "round": bigint; "life": bigint; "time": bigint; "at": __gh_codegen.potshot$v0_1$arena$Point }
    > {}

    export type SpawnEventFilter = globalThis.Record<string, never>;

    export interface StepEvent extends __gh_client_contract.DecodedContractEvent<
      "StepEvent",
      {  },
      { "seat": bigint; "time": bigint; "pose": __gh_codegen.potshot$v0_1$Pose }
    > {}

    export type StepEventFilter = globalThis.Record<string, never>;

    export namespace arena {

      export interface Block { "low": __gh_codegen.potshot$v0_1$arena$Point; "high": __gh_codegen.potshot$v0_1$arena$Point; }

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

export namespace Potshot {

  export namespace v0_1 {

    export type ArenaArgs = void;
    export type ArenaResult = __gh_codegen.potshot$v0_1$arena$Block[];

    export type EndArgs = void;
    export type EndResult = void;

    export type FightersArgs = void;
    export type FightersResult = __gh_codegen.potshot$v0_1$Fighter[];

    export interface FireArgs {
      seat: bigint;
      at: __gh_codegen.potshot$v0_1$arena$Point;
      ray: __gh_codegen.potshot$v0_1$arena$Point;
      seen: bigint;
    }
    export type FireResult = void;

    export interface InitializeArgs {
      config: __gh_codegen.potshot$v0_1$Config;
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

    export interface ReloadArgs {
      seat: bigint;
    }
    export type ReloadResult = void;

    export type RoundArgs = void;
    export type RoundResult = __gh_codegen.potshot$v0_1$Round;

    export interface SpawnArgs {
      seat: bigint;
    }
    export type SpawnResult = void;

    export type StandingsArgs = void;
    export type StandingsResult = __gh_codegen.potshot$v0_1$Winner[];

    export interface StepArgs {
      seat: bigint;
      path: __gh_codegen.potshot$v0_1$arena$Point[];
      yaw: bigint;
      pitch: bigint;
    }
    export type StepResult = void;

    export type DeclaredException =
      {
        kind: "declared";
        name: "PotshotError";
        selector: 0xddf74f7bf8a65381n;
        value: __gh_codegen.potshot$v0_1$PotshotError;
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
      name: __gh_s("Potshot"),
      vers: __gh_s("0.1.0"),
      throws: [
        { selector: 0xddf74f7bf8a65381n, ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot"), declared: __gh_s("PotshotError") }, args: [] } } },
      ],
      methods: [
        {
          name: __gh_s("arena"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot::arena"), declared: __gh_s("Block") }, args: [] } }, max_len: 4294967295n } },
          effect: null,
        },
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
          return_type: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot"), declared: __gh_s("Fighter") }, args: [] } }, max_len: 4294967295n } },
          effect: null,
        },
        {
          name: __gh_s("fire"),
          args: [
            { name: __gh_s("seat"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
            { name: __gh_s("at"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot::arena"), declared: __gh_s("Point") }, args: [] } } },
            { name: __gh_s("ray"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot::arena"), declared: __gh_s("Point") }, args: [] } } },
            { name: __gh_s("seen"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("initialize"),
          args: [
            { name: __gh_s("config"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot"), declared: __gh_s("Config") }, args: [] } } },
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
          name: __gh_s("reload"),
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
          return_type: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot"), declared: __gh_s("Round") }, args: [] } },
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
          return_type: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot"), declared: __gh_s("Winner") }, args: [] } }, max_len: 4294967295n } },
          effect: null,
        },
        {
          name: __gh_s("step"),
          args: [
            { name: __gh_s("seat"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
            { name: __gh_s("path"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot::arena"), declared: __gh_s("Point") }, args: [] } }, max_len: 4294967295n } } },
            { name: __gh_s("yaw"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
            { name: __gh_s("pitch"), ty: { v: __gh_contract_spec.ContractTypeKind.I32 } },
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
        name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot"), declared: __gh_s("Config") },
        type_params: [],
        fields: [
          { name: __gh_s("port"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("home"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot"), declared: __gh_s("Fighter") },
        type_params: [],
        fields: [
          { name: __gh_s("seat"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("pose"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot"), declared: __gh_s("Pose") }, args: [] } } },
          { name: __gh_s("alive"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
          { name: __gh_s("away"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("safe"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
          { name: __gh_s("health"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("rounds"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("kills"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("deaths"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot"), declared: __gh_s("Hit") },
        type_params: [],
        fields: [
          { name: __gh_s("seat"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("head"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
          { name: __gh_s("health"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot"), declared: __gh_s("Pose") },
        type_params: [],
        fields: [
          { name: __gh_s("at"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot::arena"), declared: __gh_s("Point") }, args: [] } } },
          { name: __gh_s("yaw"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("pitch"), ty: { v: __gh_contract_spec.ContractTypeKind.I32 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefEnum,
      enum_def: {
        name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot"), declared: __gh_s("PotshotError") },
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
        name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot"), declared: __gh_s("Round") },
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
        name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot"), declared: __gh_s("Winner") },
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
        name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot::arena"), declared: __gh_s("Block") },
        type_params: [],
        fields: [
          { name: __gh_s("low"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot::arena"), declared: __gh_s("Point") }, args: [] } } },
          { name: __gh_s("high"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot::arena"), declared: __gh_s("Point") }, args: [] } } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot::arena"), declared: __gh_s("Point") },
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
      name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot"), declared: __gh_s("RoundEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("0f8089d5c5b313d0d5f5f5d49203a97b506afcf1b52a0b6c7fa4bd9940dc0d2d")),
      topics: [
      ],
      fields: [
        { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot"), declared: __gh_s("Round") }, args: [] } } },
        { name: __gh_s("winner"), ty: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Address } } },
      ],
    },
    {
      name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot"), declared: __gh_s("SeatEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("4c966a5a77bf671f4379ad528d1e1b2cfbf2b65dc643828d05264a5986aee260")),
      topics: [
      ],
      fields: [
        { name: __gh_s("seat"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Address } } },
      ],
    },
    {
      name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot"), declared: __gh_s("ShotEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("31e383371afee6270dbfebab2e97c09d555c76e5931c45aba6a962776f8f67ff")),
      topics: [
      ],
      fields: [
        { name: __gh_s("seat"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        { name: __gh_s("time"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("from"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot::arena"), declared: __gh_s("Point") }, args: [] } } },
        { name: __gh_s("to"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot::arena"), declared: __gh_s("Point") }, args: [] } } },
        { name: __gh_s("hit"), ty: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot"), declared: __gh_s("Hit") }, args: [] } } } },
      ],
    },
    {
      name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot"), declared: __gh_s("SpawnEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("ade95571f2194d7a893167896c5ee9ee89ba5bd86176ac9aeec78100b452d105")),
      topics: [
      ],
      fields: [
        { name: __gh_s("seat"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        { name: __gh_s("life"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        { name: __gh_s("time"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("at"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot::arena"), declared: __gh_s("Point") }, args: [] } } },
      ],
    },
    {
      name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot"), declared: __gh_s("StepEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("1bd0b696ccfdef1fb45dd73066df335b6f3bb297744651fb5f8364146d16a20e")),
      topics: [
      ],
      fields: [
        { name: __gh_s("seat"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        { name: __gh_s("time"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("pose"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("potshot"), major: __gh_s("0.1"), module_path: __gh_s("potshot"), declared: __gh_s("Pose") }, args: [] } } },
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

export const Potshot = {
  v0_1: {
    arena: __gh_client_contract.defineContractMethod<
      Potshot.v0_1.ArenaArgs,
      Potshot.v0_1.ArenaResult,
      Potshot.v0_1.DeclaredException
    >({
      interfaceName: "Potshot",
      interfaceVersion: "0.1.0",
      abiName: "arena",
      publicName: "arena",
      entrypoint: __gh_entrypoints.Potshot.v0_1.arena,
      effect: spec.interfaces[1]!.methods[0]!.effect,
      args: [
      ],
      returnType: spec.interfaces[1]!.methods[0]!.return_type,
      throws: [
        {
          selector: 0xddf74f7bf8a65381n,
          name: "PotshotError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    end: __gh_client_contract.defineContractMethod<
      Potshot.v0_1.EndArgs,
      Potshot.v0_1.EndResult,
      Potshot.v0_1.DeclaredException
    >({
      interfaceName: "Potshot",
      interfaceVersion: "0.1.0",
      abiName: "end",
      publicName: "end",
      entrypoint: __gh_entrypoints.Potshot.v0_1.end,
      effect: spec.interfaces[1]!.methods[1]!.effect,
      args: [
      ],
      returnType: spec.interfaces[1]!.methods[1]!.return_type,
      throws: [
        {
          selector: 0xddf74f7bf8a65381n,
          name: "PotshotError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    fighters: __gh_client_contract.defineContractMethod<
      Potshot.v0_1.FightersArgs,
      Potshot.v0_1.FightersResult,
      Potshot.v0_1.DeclaredException
    >({
      interfaceName: "Potshot",
      interfaceVersion: "0.1.0",
      abiName: "fighters",
      publicName: "fighters",
      entrypoint: __gh_entrypoints.Potshot.v0_1.fighters,
      effect: spec.interfaces[1]!.methods[2]!.effect,
      args: [
      ],
      returnType: spec.interfaces[1]!.methods[2]!.return_type,
      throws: [
        {
          selector: 0xddf74f7bf8a65381n,
          name: "PotshotError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    fire: __gh_client_contract.defineContractMethod<
      Potshot.v0_1.FireArgs,
      Potshot.v0_1.FireResult,
      Potshot.v0_1.DeclaredException
    >({
      interfaceName: "Potshot",
      interfaceVersion: "0.1.0",
      abiName: "fire",
      publicName: "fire",
      entrypoint: __gh_entrypoints.Potshot.v0_1.fire,
      effect: spec.interfaces[1]!.methods[3]!.effect,
      args: [
        {
          abiName: "seat",
          publicName: "seat",
          type: spec.interfaces[1]!.methods[3]!.args[0]!.ty,
        },
        {
          abiName: "at",
          publicName: "at",
          type: spec.interfaces[1]!.methods[3]!.args[1]!.ty,
        },
        {
          abiName: "ray",
          publicName: "ray",
          type: spec.interfaces[1]!.methods[3]!.args[2]!.ty,
        },
        {
          abiName: "seen",
          publicName: "seen",
          type: spec.interfaces[1]!.methods[3]!.args[3]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[3]!.return_type,
      throws: [
        {
          selector: 0xddf74f7bf8a65381n,
          name: "PotshotError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    initialize: __gh_client_contract.defineContractMethod<
      Potshot.v0_1.InitializeArgs,
      Potshot.v0_1.InitializeResult,
      Potshot.v0_1.DeclaredException
    >({
      interfaceName: "Potshot",
      interfaceVersion: "0.1.0",
      abiName: "initialize",
      publicName: "initialize",
      entrypoint: __gh_entrypoints.Potshot.v0_1.initialize,
      effect: spec.interfaces[1]!.methods[4]!.effect,
      args: [
        {
          abiName: "config",
          publicName: "config",
          type: spec.interfaces[1]!.methods[4]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[4]!.return_type,
      throws: [
        {
          selector: 0xddf74f7bf8a65381n,
          name: "PotshotError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    join: __gh_client_contract.defineContractMethod<
      Potshot.v0_1.JoinArgs,
      Potshot.v0_1.JoinResult,
      Potshot.v0_1.DeclaredException
    >({
      interfaceName: "Potshot",
      interfaceVersion: "0.1.0",
      abiName: "join",
      publicName: "join",
      entrypoint: __gh_entrypoints.Potshot.v0_1.join,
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
          selector: 0xddf74f7bf8a65381n,
          name: "PotshotError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    leave: __gh_client_contract.defineContractMethod<
      Potshot.v0_1.LeaveArgs,
      Potshot.v0_1.LeaveResult,
      Potshot.v0_1.DeclaredException
    >({
      interfaceName: "Potshot",
      interfaceVersion: "0.1.0",
      abiName: "leave",
      publicName: "leave",
      entrypoint: __gh_entrypoints.Potshot.v0_1.leave,
      effect: spec.interfaces[1]!.methods[6]!.effect,
      args: [
        {
          abiName: "seat",
          publicName: "seat",
          type: spec.interfaces[1]!.methods[6]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[6]!.return_type,
      throws: [
        {
          selector: 0xddf74f7bf8a65381n,
          name: "PotshotError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    reload: __gh_client_contract.defineContractMethod<
      Potshot.v0_1.ReloadArgs,
      Potshot.v0_1.ReloadResult,
      Potshot.v0_1.DeclaredException
    >({
      interfaceName: "Potshot",
      interfaceVersion: "0.1.0",
      abiName: "reload",
      publicName: "reload",
      entrypoint: __gh_entrypoints.Potshot.v0_1.reload,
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
          selector: 0xddf74f7bf8a65381n,
          name: "PotshotError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    round: __gh_client_contract.defineContractMethod<
      Potshot.v0_1.RoundArgs,
      Potshot.v0_1.RoundResult,
      Potshot.v0_1.DeclaredException
    >({
      interfaceName: "Potshot",
      interfaceVersion: "0.1.0",
      abiName: "round",
      publicName: "round",
      entrypoint: __gh_entrypoints.Potshot.v0_1.round,
      effect: spec.interfaces[1]!.methods[8]!.effect,
      args: [
      ],
      returnType: spec.interfaces[1]!.methods[8]!.return_type,
      throws: [
        {
          selector: 0xddf74f7bf8a65381n,
          name: "PotshotError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    spawn: __gh_client_contract.defineContractMethod<
      Potshot.v0_1.SpawnArgs,
      Potshot.v0_1.SpawnResult,
      Potshot.v0_1.DeclaredException
    >({
      interfaceName: "Potshot",
      interfaceVersion: "0.1.0",
      abiName: "spawn",
      publicName: "spawn",
      entrypoint: __gh_entrypoints.Potshot.v0_1.spawn,
      effect: spec.interfaces[1]!.methods[9]!.effect,
      args: [
        {
          abiName: "seat",
          publicName: "seat",
          type: spec.interfaces[1]!.methods[9]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[9]!.return_type,
      throws: [
        {
          selector: 0xddf74f7bf8a65381n,
          name: "PotshotError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    standings: __gh_client_contract.defineContractMethod<
      Potshot.v0_1.StandingsArgs,
      Potshot.v0_1.StandingsResult,
      Potshot.v0_1.DeclaredException
    >({
      interfaceName: "Potshot",
      interfaceVersion: "0.1.0",
      abiName: "standings",
      publicName: "standings",
      entrypoint: __gh_entrypoints.Potshot.v0_1.standings,
      effect: spec.interfaces[1]!.methods[10]!.effect,
      args: [
      ],
      returnType: spec.interfaces[1]!.methods[10]!.return_type,
      throws: [
        {
          selector: 0xddf74f7bf8a65381n,
          name: "PotshotError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    step: __gh_client_contract.defineContractMethod<
      Potshot.v0_1.StepArgs,
      Potshot.v0_1.StepResult,
      Potshot.v0_1.DeclaredException
    >({
      interfaceName: "Potshot",
      interfaceVersion: "0.1.0",
      abiName: "step",
      publicName: "step",
      entrypoint: __gh_entrypoints.Potshot.v0_1.step,
      effect: spec.interfaces[1]!.methods[11]!.effect,
      args: [
        {
          abiName: "seat",
          publicName: "seat",
          type: spec.interfaces[1]!.methods[11]!.args[0]!.ty,
        },
        {
          abiName: "path",
          publicName: "path",
          type: spec.interfaces[1]!.methods[11]!.args[1]!.ty,
        },
        {
          abiName: "yaw",
          publicName: "yaw",
          type: spec.interfaces[1]!.methods[11]!.args[2]!.ty,
        },
        {
          abiName: "pitch",
          publicName: "pitch",
          type: spec.interfaces[1]!.methods[11]!.args[3]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[11]!.return_type,
      throws: [
        {
          selector: 0xddf74f7bf8a65381n,
          name: "PotshotError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export const potshot = {
  v0_1: {
    PotshotError: {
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
      potshot.v0_1.RoundEvent["topics"],
      potshot.v0_1.RoundEvent["fields"],
      potshot.v0_1.RoundEventFilter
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
      potshot.v0_1.SeatEvent["topics"],
      potshot.v0_1.SeatEvent["fields"],
      potshot.v0_1.SeatEventFilter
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
      potshot.v0_1.ShotEvent["topics"],
      potshot.v0_1.ShotEvent["fields"],
      potshot.v0_1.ShotEventFilter
    >({
      name: "ShotEvent",
      signature: spec.events[2]!.signature,
      topics: [
      ],
      fields: [
        { name: "seat", type: spec.events[2]!.fields[0]!.ty },
        { name: "time", type: spec.events[2]!.fields[1]!.ty },
        { name: "from", type: spec.events[2]!.fields[2]!.ty },
        { name: "to", type: spec.events[2]!.fields[3]!.ty },
        { name: "hit", type: spec.events[2]!.fields[4]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    SpawnEvent: __gh_client_contract.defineContractEvent<
      "SpawnEvent",
      potshot.v0_1.SpawnEvent["topics"],
      potshot.v0_1.SpawnEvent["fields"],
      potshot.v0_1.SpawnEventFilter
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
      ],
      codecs: __gh_codecs,
    }),
    StepEvent: __gh_client_contract.defineContractEvent<
      "StepEvent",
      potshot.v0_1.StepEvent["topics"],
      potshot.v0_1.StepEvent["fields"],
      potshot.v0_1.StepEventFilter
    >({
      name: "StepEvent",
      signature: spec.events[4]!.signature,
      topics: [
      ],
      fields: [
        { name: "seat", type: spec.events[4]!.fields[0]!.ty },
        { name: "time", type: spec.events[4]!.fields[1]!.ty },
        { name: "pose", type: spec.events[4]!.fields[2]!.ty },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export type FlybyAppEvent = potshot.v0_1.RoundEvent | potshot.v0_1.SeatEvent | potshot.v0_1.ShotEvent | potshot.v0_1.SpawnEvent | potshot.v0_1.StepEvent;

export function decodeEvent(__gh_event: { topics: globalThis.Uint8Array[]; data: globalThis.Uint8Array }): FlybyAppEvent | null {
  return potshot.v0_1.RoundEvent.decode(__gh_event) ?? potshot.v0_1.SeatEvent.decode(__gh_event) ?? potshot.v0_1.ShotEvent.decode(__gh_event) ?? potshot.v0_1.SpawnEvent.decode(__gh_event) ?? potshot.v0_1.StepEvent.decode(__gh_event);
}

// The types the namespaces above refer to, under names no declaration can capture.
export namespace __gh_codegen {
  export type flyby_engine$v0_1$StellarAddress = flyby_engine.v0_1.StellarAddress;
  export type potshot$v0_1$Config = potshot.v0_1.Config;
  export type potshot$v0_1$Fighter = potshot.v0_1.Fighter;
  export type potshot$v0_1$Hit = potshot.v0_1.Hit;
  export type potshot$v0_1$Pose = potshot.v0_1.Pose;
  export type potshot$v0_1$PotshotError = potshot.v0_1.PotshotError;
  export type potshot$v0_1$Round = potshot.v0_1.Round;
  export type potshot$v0_1$Winner = potshot.v0_1.Winner;
  export type potshot$v0_1$arena$Block = potshot.v0_1.arena.Block;
  export type potshot$v0_1$arena$Point = potshot.v0_1.arena.Point;
}
