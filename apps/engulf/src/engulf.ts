// Generated from engulf.rv32a - Engulf interface v0.1.0
// Generated from engulf.rv32a - FlybyApp interface v0.1.0
// Generated from engulf.rv32a - FlybyTick interface v0.1.0
// DO NOT EDIT. Re-run codegen to update.

import * as __gh_protocol from "@thruputchain/protocol";
import * as __gh_protocol_utils from "@thruputchain/protocol/utils";
import * as __gh_contract_spec from "@thruputchain/contract-spec";
import * as __gh_client_contract from "@thruputchain/client/contract";

const __gh_s = __gh_contract_spec.contractSpecString;

const __gh_entrypoints = {
  Engulf: {
    v0_1: {
      books: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("e50093dd5a91c914")),
      collect: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("2b42a16c9ec0d381")),
      endOf: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("b582e870add636d7")),
      enter: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("4ece2b05db69ae8f")),
      give: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("891bb49ac5a605ac")),
      ground: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("949ffdf85addc2b6")),
      initialize: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("a753d2225192df02")),
      leave: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("4428f640874fa4aa")),
      owedTo: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("bddf1d665eb4ab9e")),
      round: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("19f3136003bf3edd")),
      seatOf: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("a9050152dd47a60a")),
      sitters: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("db2af0579552685d")),
      standings: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("2efde1b604a3bbe4")),
      steer: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("ede66250ecb6e68a")),
      wake: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("f0b0688add4c5b19")),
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

export namespace engulf {

  export namespace v0_1 {

    export interface Books { "arena": bigint; "dots": bigint; "waiting": bigint; "owed": bigint; }

    export interface Config { "port": __gh_protocol.ContractAddress; "home": __gh_codegen.flyby_engine$v0_1$StellarAddress; "rounds": __gh_codegen.flyby_engine$v0_1$StellarAddress; "tasks": __gh_protocol.ContractAddress; "token": __gh_protocol.ContractAddress; "house": __gh_protocol.ContractAddress; "bots": __gh_protocol.ContractAddress[]; }

    export interface End { "life": bigint; "out": __gh_codegen.engulf$v0_1$arena$Out; "eater": __gh_protocol.ContractAddress | null; }

    export type EngulfError = 1n | 2n | 3n | 4n | 5n | 6n | 7n | 8n | 9n;

    export interface Seat { "player": __gh_protocol.ContractAddress; "life": bigint; "aim": __gh_codegen.engulf$v0_1$arena$Spot; "splits": bigint; "shots": bigint; "leaves": boolean; "call": bigint; "at": bigint; }

    export interface Sitter { "player": __gh_protocol.ContractAddress; "life": bigint; "is_in": boolean; }

    export interface Winner { "player": __gh_protocol.ContractAddress; "worth": bigint; }

    export interface OutEvent extends __gh_client_contract.DecodedContractEvent<
      "OutEvent",
      {  },
      { "out": __gh_codegen.engulf$v0_1$arena$Out; "player": __gh_protocol.ContractAddress }
    > {}

    export type OutEventFilter = globalThis.Record<string, never>;

    export interface RoundEvent extends __gh_client_contract.DecodedContractEvent<
      "RoundEvent",
      {  },
      { "round": bigint; "ends": bigint; "is_over": boolean; "winner": __gh_codegen.engulf$v0_1$Winner | null }
    > {}

    export type RoundEventFilter = globalThis.Record<string, never>;

    export interface SeatEvent extends __gh_client_contract.DecodedContractEvent<
      "SeatEvent",
      {  },
      { "seat": bigint; "life": bigint; "player": __gh_protocol.ContractAddress }
    > {}

    export type SeatEventFilter = globalThis.Record<string, never>;

    export interface StepEvent extends __gh_client_contract.DecodedContractEvent<
      "StepEvent",
      {  },
      { "time": bigint; "is_last": boolean; "data": globalThis.Uint8Array }
    > {}

    export type StepEventFilter = globalThis.Record<string, never>;

    export namespace arena {

      export interface Out { "seat": bigint; "why": __gh_codegen.engulf$v0_1$arena$Why; "by": bigint; "worth": bigint; }

      export interface Spot { "x": bigint; "y": bigint; }

      export type Why = 0n | 1n | 2n | 3n;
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

export namespace Engulf {

  export namespace v0_1 {

    export type BooksArgs = void;
    export type BooksResult = __gh_codegen.engulf$v0_1$Books;

    export interface CollectArgs {
      player: __gh_protocol.ContractAddress;
    }
    export type CollectResult = void;

    export interface EndOfArgs {
      player: __gh_protocol.ContractAddress;
    }
    export type EndOfResult = __gh_codegen.engulf$v0_1$End | null;

    export interface EnterArgs {
      seat: bigint;
    }
    export type EnterResult = void;

    export interface GiveArgs {
      amount: bigint;
    }
    export type GiveResult = void;

    export interface GroundArgs {
      half: bigint;
    }
    export type GroundResult = globalThis.Uint8Array;

    export interface InitializeArgs {
      config: __gh_codegen.engulf$v0_1$Config;
    }
    export type InitializeResult = void;

    export type LeaveArgs = void;
    export type LeaveResult = void;

    export interface OwedToArgs {
      player: __gh_protocol.ContractAddress;
    }
    export type OwedToResult = bigint;

    export type RoundArgs = void;
    export type RoundResult = readonly [bigint, bigint, boolean];

    export interface SeatOfArgs {
      seat: bigint;
    }
    export type SeatOfResult = __gh_codegen.engulf$v0_1$Seat | null;

    export type SittersArgs = void;
    export type SittersResult = (__gh_codegen.engulf$v0_1$Sitter | null)[];

    export type StandingsArgs = void;
    export type StandingsResult = __gh_codegen.engulf$v0_1$Winner[];

    export interface SteerArgs {
      seat: bigint;
      life: bigint;
      call: bigint;
      aim: __gh_codegen.engulf$v0_1$arena$Spot;
      splits: bigint;
      shots: bigint;
      leaves: boolean;
    }
    export type SteerResult = void;

    export type WakeArgs = void;
    export type WakeResult = void;

    export type DeclaredException =
      {
        kind: "declared";
        name: "EngulfError";
        selector: 0xcc10ab21b9a03317n;
        value: __gh_codegen.engulf$v0_1$EngulfError;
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
      name: __gh_s("Engulf"),
      vers: __gh_s("0.1.0"),
      throws: [
        { selector: 0xcc10ab21b9a03317n, ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("engulf"), major: __gh_s("0.1"), module_path: __gh_s("engulf"), declared: __gh_s("EngulfError") }, args: [] } } },
      ],
      methods: [
        {
          name: __gh_s("books"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("engulf"), major: __gh_s("0.1"), module_path: __gh_s("engulf"), declared: __gh_s("Books") }, args: [] } },
          effect: null,
        },
        {
          name: __gh_s("collect"),
          args: [
            { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("end_of"),
          args: [
            { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("engulf"), major: __gh_s("0.1"), module_path: __gh_s("engulf"), declared: __gh_s("End") }, args: [] } } },
          effect: null,
        },
        {
          name: __gh_s("enter"),
          args: [
            { name: __gh_s("seat"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("give"),
          args: [
            { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("ground"),
          args: [
            { name: __gh_s("half"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, max_len: 1000n } },
          effect: null,
        },
        {
          name: __gh_s("initialize"),
          args: [
            { name: __gh_s("config"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("engulf"), major: __gh_s("0.1"), module_path: __gh_s("engulf"), declared: __gh_s("Config") }, args: [] } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("leave"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("owed_to"),
          args: [
            { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.I128 },
          effect: null,
        },
        {
          name: __gh_s("round"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Tuple, tuple: [{ v: __gh_contract_spec.ContractTypeKind.U32 }, { v: __gh_contract_spec.ContractTypeKind.U64 }, { v: __gh_contract_spec.ContractTypeKind.Bool }] },
          effect: null,
        },
        {
          name: __gh_s("seat_of"),
          args: [
            { name: __gh_s("seat"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("engulf"), major: __gh_s("0.1"), module_path: __gh_s("engulf"), declared: __gh_s("Seat") }, args: [] } } },
          effect: null,
        },
        {
          name: __gh_s("sitters"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("engulf"), major: __gh_s("0.1"), module_path: __gh_s("engulf"), declared: __gh_s("Sitter") }, args: [] } } }, max_len: 4294967295n } },
          effect: null,
        },
        {
          name: __gh_s("standings"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("engulf"), major: __gh_s("0.1"), module_path: __gh_s("engulf"), declared: __gh_s("Winner") }, args: [] } }, max_len: 4294967295n } },
          effect: null,
        },
        {
          name: __gh_s("steer"),
          args: [
            { name: __gh_s("seat"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
            { name: __gh_s("life"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
            { name: __gh_s("call"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
            { name: __gh_s("aim"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("engulf"), major: __gh_s("0.1"), module_path: __gh_s("engulf::arena"), declared: __gh_s("Spot") }, args: [] } } },
            { name: __gh_s("splits"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
            { name: __gh_s("shots"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
            { name: __gh_s("leaves"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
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
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("engulf"), major: __gh_s("0.1"), module_path: __gh_s("engulf"), declared: __gh_s("Books") },
        type_params: [],
        fields: [
          { name: __gh_s("arena"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("dots"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("waiting"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("owed"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("engulf"), major: __gh_s("0.1"), module_path: __gh_s("engulf"), declared: __gh_s("Config") },
        type_params: [],
        fields: [
          { name: __gh_s("port"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("home"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
          { name: __gh_s("rounds"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
          { name: __gh_s("tasks"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("token"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("house"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("bots"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Address }, max_len: 4294967295n } } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("engulf"), major: __gh_s("0.1"), module_path: __gh_s("engulf"), declared: __gh_s("End") },
        type_params: [],
        fields: [
          { name: __gh_s("life"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("out"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("engulf"), major: __gh_s("0.1"), module_path: __gh_s("engulf::arena"), declared: __gh_s("Out") }, args: [] } } },
          { name: __gh_s("eater"), ty: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Address } } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefEnum,
      enum_def: {
        name: { crate_name: __gh_s("engulf"), major: __gh_s("0.1"), module_path: __gh_s("engulf"), declared: __gh_s("EngulfError") },
        variants: [
          { name: __gh_s("AlreadyInitialized"), value: 1n },
          { name: __gh_s("NotAllowed"), value: 2n },
          { name: __gh_s("Stranger"), value: 3n },
          { name: __gh_s("WrongRoom"), value: 4n },
          { name: __gh_s("BadState"), value: 5n },
          { name: __gh_s("SeatTaken"), value: 6n },
          { name: __gh_s("AlreadyIn"), value: 7n },
          { name: __gh_s("NothingOwed"), value: 8n },
          { name: __gh_s("NotStopped"), value: 9n },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("engulf"), major: __gh_s("0.1"), module_path: __gh_s("engulf"), declared: __gh_s("Seat") },
        type_params: [],
        fields: [
          { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("life"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("aim"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("engulf"), major: __gh_s("0.1"), module_path: __gh_s("engulf::arena"), declared: __gh_s("Spot") }, args: [] } } },
          { name: __gh_s("splits"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("shots"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("leaves"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
          { name: __gh_s("call"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("at"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("engulf"), major: __gh_s("0.1"), module_path: __gh_s("engulf"), declared: __gh_s("Sitter") },
        type_params: [],
        fields: [
          { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("life"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("is_in"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("engulf"), major: __gh_s("0.1"), module_path: __gh_s("engulf"), declared: __gh_s("Winner") },
        type_params: [],
        fields: [
          { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("worth"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("engulf"), major: __gh_s("0.1"), module_path: __gh_s("engulf::arena"), declared: __gh_s("Out") },
        type_params: [],
        fields: [
          { name: __gh_s("seat"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("why"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("engulf"), major: __gh_s("0.1"), module_path: __gh_s("engulf::arena"), declared: __gh_s("Why") }, args: [] } } },
          { name: __gh_s("by"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("worth"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("engulf"), major: __gh_s("0.1"), module_path: __gh_s("engulf::arena"), declared: __gh_s("Spot") },
        type_params: [],
        fields: [
          { name: __gh_s("x"), ty: { v: __gh_contract_spec.ContractTypeKind.I32 } },
          { name: __gh_s("y"), ty: { v: __gh_contract_spec.ContractTypeKind.I32 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefEnum,
      enum_def: {
        name: { crate_name: __gh_s("engulf"), major: __gh_s("0.1"), module_path: __gh_s("engulf::arena"), declared: __gh_s("Why") },
        variants: [
          { name: __gh_s("Eaten"), value: 0n },
          { name: __gh_s("Left"), value: 1n },
          { name: __gh_s("Over"), value: 2n },
          { name: __gh_s("Back"), value: 3n },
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
      name: { crate_name: __gh_s("engulf"), major: __gh_s("0.1"), module_path: __gh_s("engulf"), declared: __gh_s("OutEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("a15dc75e1006a620c8c921c7a35d7eeb68beaf91ad89649bbb2bcc6270f163aa")),
      topics: [
      ],
      fields: [
        { name: __gh_s("out"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("engulf"), major: __gh_s("0.1"), module_path: __gh_s("engulf::arena"), declared: __gh_s("Out") }, args: [] } } },
        { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
    },
    {
      name: { crate_name: __gh_s("engulf"), major: __gh_s("0.1"), module_path: __gh_s("engulf"), declared: __gh_s("RoundEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("4e8d164fabbb5fb991431cbf1812a76da97267236ce325daf8596fbcac11ec96")),
      topics: [
      ],
      fields: [
        { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        { name: __gh_s("ends"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("is_over"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
        { name: __gh_s("winner"), ty: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("engulf"), major: __gh_s("0.1"), module_path: __gh_s("engulf"), declared: __gh_s("Winner") }, args: [] } } } },
      ],
    },
    {
      name: { crate_name: __gh_s("engulf"), major: __gh_s("0.1"), module_path: __gh_s("engulf"), declared: __gh_s("SeatEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("618ef184101e7720b6bd69ec283935d7dcb353633f51894a95758b2376433dff")),
      topics: [
      ],
      fields: [
        { name: __gh_s("seat"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        { name: __gh_s("life"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
    },
    {
      name: { crate_name: __gh_s("engulf"), major: __gh_s("0.1"), module_path: __gh_s("engulf"), declared: __gh_s("StepEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("1f2953f92b4f518e48167b14926f7f6f91309741daa700345bda435fcbfd7c05")),
      topics: [
      ],
      fields: [
        { name: __gh_s("time"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("is_last"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
        { name: __gh_s("data"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, max_len: 896n } } },
      ],
    },
  ],
};

const __gh_codecs = __gh_client_contract.createContractCodecContext(spec.type_defs);

export const Engulf = {
  v0_1: {
    books: __gh_client_contract.defineContractMethod<
      Engulf.v0_1.BooksArgs,
      Engulf.v0_1.BooksResult,
      Engulf.v0_1.DeclaredException
    >({
      interfaceName: "Engulf",
      interfaceVersion: "0.1.0",
      abiName: "books",
      publicName: "books",
      entrypoint: __gh_entrypoints.Engulf.v0_1.books,
      effect: spec.interfaces[0]!.methods[0]!.effect,
      args: [
      ],
      returnType: spec.interfaces[0]!.methods[0]!.return_type,
      throws: [
        {
          selector: 0xcc10ab21b9a03317n,
          name: "EngulfError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    collect: __gh_client_contract.defineContractMethod<
      Engulf.v0_1.CollectArgs,
      Engulf.v0_1.CollectResult,
      Engulf.v0_1.DeclaredException
    >({
      interfaceName: "Engulf",
      interfaceVersion: "0.1.0",
      abiName: "collect",
      publicName: "collect",
      entrypoint: __gh_entrypoints.Engulf.v0_1.collect,
      effect: spec.interfaces[0]!.methods[1]!.effect,
      args: [
        {
          abiName: "player",
          publicName: "player",
          type: spec.interfaces[0]!.methods[1]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[1]!.return_type,
      throws: [
        {
          selector: 0xcc10ab21b9a03317n,
          name: "EngulfError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    endOf: __gh_client_contract.defineContractMethod<
      Engulf.v0_1.EndOfArgs,
      Engulf.v0_1.EndOfResult,
      Engulf.v0_1.DeclaredException
    >({
      interfaceName: "Engulf",
      interfaceVersion: "0.1.0",
      abiName: "end_of",
      publicName: "endOf",
      entrypoint: __gh_entrypoints.Engulf.v0_1.endOf,
      effect: spec.interfaces[0]!.methods[2]!.effect,
      args: [
        {
          abiName: "player",
          publicName: "player",
          type: spec.interfaces[0]!.methods[2]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[2]!.return_type,
      throws: [
        {
          selector: 0xcc10ab21b9a03317n,
          name: "EngulfError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    enter: __gh_client_contract.defineContractMethod<
      Engulf.v0_1.EnterArgs,
      Engulf.v0_1.EnterResult,
      Engulf.v0_1.DeclaredException
    >({
      interfaceName: "Engulf",
      interfaceVersion: "0.1.0",
      abiName: "enter",
      publicName: "enter",
      entrypoint: __gh_entrypoints.Engulf.v0_1.enter,
      effect: spec.interfaces[0]!.methods[3]!.effect,
      args: [
        {
          abiName: "seat",
          publicName: "seat",
          type: spec.interfaces[0]!.methods[3]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[3]!.return_type,
      throws: [
        {
          selector: 0xcc10ab21b9a03317n,
          name: "EngulfError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    give: __gh_client_contract.defineContractMethod<
      Engulf.v0_1.GiveArgs,
      Engulf.v0_1.GiveResult,
      Engulf.v0_1.DeclaredException
    >({
      interfaceName: "Engulf",
      interfaceVersion: "0.1.0",
      abiName: "give",
      publicName: "give",
      entrypoint: __gh_entrypoints.Engulf.v0_1.give,
      effect: spec.interfaces[0]!.methods[4]!.effect,
      args: [
        {
          abiName: "amount",
          publicName: "amount",
          type: spec.interfaces[0]!.methods[4]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[4]!.return_type,
      throws: [
        {
          selector: 0xcc10ab21b9a03317n,
          name: "EngulfError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    ground: __gh_client_contract.defineContractMethod<
      Engulf.v0_1.GroundArgs,
      Engulf.v0_1.GroundResult,
      Engulf.v0_1.DeclaredException
    >({
      interfaceName: "Engulf",
      interfaceVersion: "0.1.0",
      abiName: "ground",
      publicName: "ground",
      entrypoint: __gh_entrypoints.Engulf.v0_1.ground,
      effect: spec.interfaces[0]!.methods[5]!.effect,
      args: [
        {
          abiName: "half",
          publicName: "half",
          type: spec.interfaces[0]!.methods[5]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[5]!.return_type,
      throws: [
        {
          selector: 0xcc10ab21b9a03317n,
          name: "EngulfError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    initialize: __gh_client_contract.defineContractMethod<
      Engulf.v0_1.InitializeArgs,
      Engulf.v0_1.InitializeResult,
      Engulf.v0_1.DeclaredException
    >({
      interfaceName: "Engulf",
      interfaceVersion: "0.1.0",
      abiName: "initialize",
      publicName: "initialize",
      entrypoint: __gh_entrypoints.Engulf.v0_1.initialize,
      effect: spec.interfaces[0]!.methods[6]!.effect,
      args: [
        {
          abiName: "config",
          publicName: "config",
          type: spec.interfaces[0]!.methods[6]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[6]!.return_type,
      throws: [
        {
          selector: 0xcc10ab21b9a03317n,
          name: "EngulfError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    leave: __gh_client_contract.defineContractMethod<
      Engulf.v0_1.LeaveArgs,
      Engulf.v0_1.LeaveResult,
      Engulf.v0_1.DeclaredException
    >({
      interfaceName: "Engulf",
      interfaceVersion: "0.1.0",
      abiName: "leave",
      publicName: "leave",
      entrypoint: __gh_entrypoints.Engulf.v0_1.leave,
      effect: spec.interfaces[0]!.methods[7]!.effect,
      args: [
      ],
      returnType: spec.interfaces[0]!.methods[7]!.return_type,
      throws: [
        {
          selector: 0xcc10ab21b9a03317n,
          name: "EngulfError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    owedTo: __gh_client_contract.defineContractMethod<
      Engulf.v0_1.OwedToArgs,
      Engulf.v0_1.OwedToResult,
      Engulf.v0_1.DeclaredException
    >({
      interfaceName: "Engulf",
      interfaceVersion: "0.1.0",
      abiName: "owed_to",
      publicName: "owedTo",
      entrypoint: __gh_entrypoints.Engulf.v0_1.owedTo,
      effect: spec.interfaces[0]!.methods[8]!.effect,
      args: [
        {
          abiName: "player",
          publicName: "player",
          type: spec.interfaces[0]!.methods[8]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[8]!.return_type,
      throws: [
        {
          selector: 0xcc10ab21b9a03317n,
          name: "EngulfError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    round: __gh_client_contract.defineContractMethod<
      Engulf.v0_1.RoundArgs,
      Engulf.v0_1.RoundResult,
      Engulf.v0_1.DeclaredException
    >({
      interfaceName: "Engulf",
      interfaceVersion: "0.1.0",
      abiName: "round",
      publicName: "round",
      entrypoint: __gh_entrypoints.Engulf.v0_1.round,
      effect: spec.interfaces[0]!.methods[9]!.effect,
      args: [
      ],
      returnType: spec.interfaces[0]!.methods[9]!.return_type,
      throws: [
        {
          selector: 0xcc10ab21b9a03317n,
          name: "EngulfError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    seatOf: __gh_client_contract.defineContractMethod<
      Engulf.v0_1.SeatOfArgs,
      Engulf.v0_1.SeatOfResult,
      Engulf.v0_1.DeclaredException
    >({
      interfaceName: "Engulf",
      interfaceVersion: "0.1.0",
      abiName: "seat_of",
      publicName: "seatOf",
      entrypoint: __gh_entrypoints.Engulf.v0_1.seatOf,
      effect: spec.interfaces[0]!.methods[10]!.effect,
      args: [
        {
          abiName: "seat",
          publicName: "seat",
          type: spec.interfaces[0]!.methods[10]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[10]!.return_type,
      throws: [
        {
          selector: 0xcc10ab21b9a03317n,
          name: "EngulfError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    sitters: __gh_client_contract.defineContractMethod<
      Engulf.v0_1.SittersArgs,
      Engulf.v0_1.SittersResult,
      Engulf.v0_1.DeclaredException
    >({
      interfaceName: "Engulf",
      interfaceVersion: "0.1.0",
      abiName: "sitters",
      publicName: "sitters",
      entrypoint: __gh_entrypoints.Engulf.v0_1.sitters,
      effect: spec.interfaces[0]!.methods[11]!.effect,
      args: [
      ],
      returnType: spec.interfaces[0]!.methods[11]!.return_type,
      throws: [
        {
          selector: 0xcc10ab21b9a03317n,
          name: "EngulfError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    standings: __gh_client_contract.defineContractMethod<
      Engulf.v0_1.StandingsArgs,
      Engulf.v0_1.StandingsResult,
      Engulf.v0_1.DeclaredException
    >({
      interfaceName: "Engulf",
      interfaceVersion: "0.1.0",
      abiName: "standings",
      publicName: "standings",
      entrypoint: __gh_entrypoints.Engulf.v0_1.standings,
      effect: spec.interfaces[0]!.methods[12]!.effect,
      args: [
      ],
      returnType: spec.interfaces[0]!.methods[12]!.return_type,
      throws: [
        {
          selector: 0xcc10ab21b9a03317n,
          name: "EngulfError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    steer: __gh_client_contract.defineContractMethod<
      Engulf.v0_1.SteerArgs,
      Engulf.v0_1.SteerResult,
      Engulf.v0_1.DeclaredException
    >({
      interfaceName: "Engulf",
      interfaceVersion: "0.1.0",
      abiName: "steer",
      publicName: "steer",
      entrypoint: __gh_entrypoints.Engulf.v0_1.steer,
      effect: spec.interfaces[0]!.methods[13]!.effect,
      args: [
        {
          abiName: "seat",
          publicName: "seat",
          type: spec.interfaces[0]!.methods[13]!.args[0]!.ty,
        },
        {
          abiName: "life",
          publicName: "life",
          type: spec.interfaces[0]!.methods[13]!.args[1]!.ty,
        },
        {
          abiName: "call",
          publicName: "call",
          type: spec.interfaces[0]!.methods[13]!.args[2]!.ty,
        },
        {
          abiName: "aim",
          publicName: "aim",
          type: spec.interfaces[0]!.methods[13]!.args[3]!.ty,
        },
        {
          abiName: "splits",
          publicName: "splits",
          type: spec.interfaces[0]!.methods[13]!.args[4]!.ty,
        },
        {
          abiName: "shots",
          publicName: "shots",
          type: spec.interfaces[0]!.methods[13]!.args[5]!.ty,
        },
        {
          abiName: "leaves",
          publicName: "leaves",
          type: spec.interfaces[0]!.methods[13]!.args[6]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[13]!.return_type,
      throws: [
        {
          selector: 0xcc10ab21b9a03317n,
          name: "EngulfError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    wake: __gh_client_contract.defineContractMethod<
      Engulf.v0_1.WakeArgs,
      Engulf.v0_1.WakeResult,
      Engulf.v0_1.DeclaredException
    >({
      interfaceName: "Engulf",
      interfaceVersion: "0.1.0",
      abiName: "wake",
      publicName: "wake",
      entrypoint: __gh_entrypoints.Engulf.v0_1.wake,
      effect: spec.interfaces[0]!.methods[14]!.effect,
      args: [
      ],
      returnType: spec.interfaces[0]!.methods[14]!.return_type,
      throws: [
        {
          selector: 0xcc10ab21b9a03317n,
          name: "EngulfError",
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

export const engulf = {
  v0_1: {
    EngulfError: {
      "AlreadyInitialized": 1n,
      "NotAllowed": 2n,
      "Stranger": 3n,
      "WrongRoom": 4n,
      "BadState": 5n,
      "SeatTaken": 6n,
      "AlreadyIn": 7n,
      "NothingOwed": 8n,
      "NotStopped": 9n,
    },
    OutEvent: __gh_client_contract.defineContractEvent<
      "OutEvent",
      engulf.v0_1.OutEvent["topics"],
      engulf.v0_1.OutEvent["fields"],
      engulf.v0_1.OutEventFilter
    >({
      name: "OutEvent",
      signature: spec.events[0]!.signature,
      topics: [
      ],
      fields: [
        { name: "out", type: spec.events[0]!.fields[0]!.ty },
        { name: "player", type: spec.events[0]!.fields[1]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    RoundEvent: __gh_client_contract.defineContractEvent<
      "RoundEvent",
      engulf.v0_1.RoundEvent["topics"],
      engulf.v0_1.RoundEvent["fields"],
      engulf.v0_1.RoundEventFilter
    >({
      name: "RoundEvent",
      signature: spec.events[1]!.signature,
      topics: [
      ],
      fields: [
        { name: "round", type: spec.events[1]!.fields[0]!.ty },
        { name: "ends", type: spec.events[1]!.fields[1]!.ty },
        { name: "is_over", type: spec.events[1]!.fields[2]!.ty },
        { name: "winner", type: spec.events[1]!.fields[3]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    SeatEvent: __gh_client_contract.defineContractEvent<
      "SeatEvent",
      engulf.v0_1.SeatEvent["topics"],
      engulf.v0_1.SeatEvent["fields"],
      engulf.v0_1.SeatEventFilter
    >({
      name: "SeatEvent",
      signature: spec.events[2]!.signature,
      topics: [
      ],
      fields: [
        { name: "seat", type: spec.events[2]!.fields[0]!.ty },
        { name: "life", type: spec.events[2]!.fields[1]!.ty },
        { name: "player", type: spec.events[2]!.fields[2]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    StepEvent: __gh_client_contract.defineContractEvent<
      "StepEvent",
      engulf.v0_1.StepEvent["topics"],
      engulf.v0_1.StepEvent["fields"],
      engulf.v0_1.StepEventFilter
    >({
      name: "StepEvent",
      signature: spec.events[3]!.signature,
      topics: [
      ],
      fields: [
        { name: "time", type: spec.events[3]!.fields[0]!.ty },
        { name: "is_last", type: spec.events[3]!.fields[1]!.ty },
        { name: "data", type: spec.events[3]!.fields[2]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    arena: {
      Why: {
        "Eaten": 0n,
        "Left": 1n,
        "Over": 2n,
        "Back": 3n,
      },
    },
  },
} as const;

export type EngulfEvent = engulf.v0_1.OutEvent | engulf.v0_1.RoundEvent | engulf.v0_1.SeatEvent | engulf.v0_1.StepEvent;

export function decodeEvent(__gh_event: { topics: globalThis.Uint8Array[]; data: globalThis.Uint8Array }): EngulfEvent | null {
  return engulf.v0_1.OutEvent.decode(__gh_event) ?? engulf.v0_1.RoundEvent.decode(__gh_event) ?? engulf.v0_1.SeatEvent.decode(__gh_event) ?? engulf.v0_1.StepEvent.decode(__gh_event);
}

// The types the namespaces above refer to, under names no declaration can capture.
export namespace __gh_codegen {
  export type engulf$v0_1$Books = engulf.v0_1.Books;
  export type engulf$v0_1$Config = engulf.v0_1.Config;
  export type engulf$v0_1$End = engulf.v0_1.End;
  export type engulf$v0_1$EngulfError = engulf.v0_1.EngulfError;
  export type engulf$v0_1$Seat = engulf.v0_1.Seat;
  export type engulf$v0_1$Sitter = engulf.v0_1.Sitter;
  export type engulf$v0_1$Winner = engulf.v0_1.Winner;
  export type engulf$v0_1$arena$Out = engulf.v0_1.arena.Out;
  export type engulf$v0_1$arena$Spot = engulf.v0_1.arena.Spot;
  export type engulf$v0_1$arena$Why = engulf.v0_1.arena.Why;
  export type flyby_engine$v0_1$StellarAddress = flyby_engine.v0_1.StellarAddress;
}
