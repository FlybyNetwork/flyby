// Generated from outgrow.rv32a - FlybyApp interface v0.1.0
// Generated from outgrow.rv32a - FlybyTick interface v0.1.0
// Generated from outgrow.rv32a - Outgrow interface v0.1.0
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
  Outgrow: {
    v0_1: {
      books: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("4407367b950d8de4")),
      collect: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("06537ab96b32d4f7")),
      endOf: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("3209d9ab081fd31f")),
      enter: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("6ca87104d973ca12")),
      give: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("87641ff840e37485")),
      ground: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("eadfa2ff452c48ba")),
      initialize: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("9e530bb9f72a9315")),
      leave: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("154c297174319b35")),
      owedTo: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("582041387f311ac4")),
      round: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("db843eab2f70bad2")),
      seatOf: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("7b236a4b61c0b111")),
      sitters: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("e7e4957f76d7b49a")),
      standings: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("1efcad8199f74eba")),
      steer: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("04471d4df205a6b7")),
      wake: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("9b33392073364da2")),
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

export namespace outgrow {

  export namespace v0_1 {

    export interface Books { "arena": bigint; "dots": bigint; "waiting": bigint; "owed": bigint; }

    export interface Config { "port": __gh_protocol.ContractAddress; "home": __gh_codegen.flyby_engine$v0_1$StellarAddress; "rounds": __gh_codegen.flyby_engine$v0_1$StellarAddress; "tasks": __gh_protocol.ContractAddress; "token": __gh_protocol.ContractAddress; "house": __gh_protocol.ContractAddress; "bots": __gh_protocol.ContractAddress[]; }

    export interface End { "life": bigint; "out": __gh_codegen.outgrow$v0_1$arena$Out; "eater": __gh_protocol.ContractAddress | null; }

    export type OutgrowError = 1n | 2n | 3n | 4n | 5n | 6n | 7n | 8n | 9n;

    export interface Seat { "player": __gh_protocol.ContractAddress; "life": bigint; "aim": __gh_codegen.outgrow$v0_1$arena$Spot; "splits": bigint; "shots": bigint; "leaves": boolean; "call": bigint; "at": bigint; }

    export interface Sitter { "player": __gh_protocol.ContractAddress; "life": bigint; "is_in": boolean; }

    export interface Winner { "player": __gh_protocol.ContractAddress; "worth": bigint; }

    export interface OutEvent extends __gh_client_contract.DecodedContractEvent<
      "OutEvent",
      {  },
      { "out": __gh_codegen.outgrow$v0_1$arena$Out; "player": __gh_protocol.ContractAddress }
    > {}

    export type OutEventFilter = globalThis.Record<string, never>;

    export interface RoundEvent extends __gh_client_contract.DecodedContractEvent<
      "RoundEvent",
      {  },
      { "round": bigint; "ends": bigint; "is_over": boolean; "winner": __gh_codegen.outgrow$v0_1$Winner | null }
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

      export interface Out { "seat": bigint; "why": __gh_codegen.outgrow$v0_1$arena$Why; "by": bigint; "worth": bigint; }

      export interface Spot { "x": bigint; "y": bigint; }

      export type Why = 0n | 1n | 2n | 3n;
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

export namespace Outgrow {

  export namespace v0_1 {

    export type BooksArgs = void;
    export type BooksResult = __gh_codegen.outgrow$v0_1$Books;

    export interface CollectArgs {
      player: __gh_protocol.ContractAddress;
    }
    export type CollectResult = void;

    export interface EndOfArgs {
      player: __gh_protocol.ContractAddress;
    }
    export type EndOfResult = __gh_codegen.outgrow$v0_1$End | null;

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
      config: __gh_codegen.outgrow$v0_1$Config;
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
    export type SeatOfResult = __gh_codegen.outgrow$v0_1$Seat | null;

    export type SittersArgs = void;
    export type SittersResult = (__gh_codegen.outgrow$v0_1$Sitter | null)[];

    export type StandingsArgs = void;
    export type StandingsResult = __gh_codegen.outgrow$v0_1$Winner[];

    export interface SteerArgs {
      seat: bigint;
      life: bigint;
      call: bigint;
      aim: __gh_codegen.outgrow$v0_1$arena$Spot;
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
        name: "OutgrowError";
        selector: 0x1d6b121bc827346bn;
        value: __gh_codegen.outgrow$v0_1$OutgrowError;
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
      name: __gh_s("Outgrow"),
      vers: __gh_s("0.1.0"),
      throws: [
        { selector: 0x1d6b121bc827346bn, ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("outgrow"), major: __gh_s("0.1"), module_path: __gh_s("outgrow"), declared: __gh_s("OutgrowError") }, args: [] } } },
      ],
      methods: [
        {
          name: __gh_s("books"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("outgrow"), major: __gh_s("0.1"), module_path: __gh_s("outgrow"), declared: __gh_s("Books") }, args: [] } },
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
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("outgrow"), major: __gh_s("0.1"), module_path: __gh_s("outgrow"), declared: __gh_s("End") }, args: [] } } },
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
            { name: __gh_s("config"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("outgrow"), major: __gh_s("0.1"), module_path: __gh_s("outgrow"), declared: __gh_s("Config") }, args: [] } } },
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
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("outgrow"), major: __gh_s("0.1"), module_path: __gh_s("outgrow"), declared: __gh_s("Seat") }, args: [] } } },
          effect: null,
        },
        {
          name: __gh_s("sitters"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("outgrow"), major: __gh_s("0.1"), module_path: __gh_s("outgrow"), declared: __gh_s("Sitter") }, args: [] } } }, max_len: 4294967295n } },
          effect: null,
        },
        {
          name: __gh_s("standings"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("outgrow"), major: __gh_s("0.1"), module_path: __gh_s("outgrow"), declared: __gh_s("Winner") }, args: [] } }, max_len: 4294967295n } },
          effect: null,
        },
        {
          name: __gh_s("steer"),
          args: [
            { name: __gh_s("seat"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
            { name: __gh_s("life"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
            { name: __gh_s("call"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
            { name: __gh_s("aim"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("outgrow"), major: __gh_s("0.1"), module_path: __gh_s("outgrow::arena"), declared: __gh_s("Spot") }, args: [] } } },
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
        name: { crate_name: __gh_s("outgrow"), major: __gh_s("0.1"), module_path: __gh_s("outgrow"), declared: __gh_s("Books") },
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
        name: { crate_name: __gh_s("outgrow"), major: __gh_s("0.1"), module_path: __gh_s("outgrow"), declared: __gh_s("Config") },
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
        name: { crate_name: __gh_s("outgrow"), major: __gh_s("0.1"), module_path: __gh_s("outgrow"), declared: __gh_s("End") },
        type_params: [],
        fields: [
          { name: __gh_s("life"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("out"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("outgrow"), major: __gh_s("0.1"), module_path: __gh_s("outgrow::arena"), declared: __gh_s("Out") }, args: [] } } },
          { name: __gh_s("eater"), ty: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Address } } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefEnum,
      enum_def: {
        name: { crate_name: __gh_s("outgrow"), major: __gh_s("0.1"), module_path: __gh_s("outgrow"), declared: __gh_s("OutgrowError") },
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
        name: { crate_name: __gh_s("outgrow"), major: __gh_s("0.1"), module_path: __gh_s("outgrow"), declared: __gh_s("Seat") },
        type_params: [],
        fields: [
          { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("life"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("aim"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("outgrow"), major: __gh_s("0.1"), module_path: __gh_s("outgrow::arena"), declared: __gh_s("Spot") }, args: [] } } },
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
        name: { crate_name: __gh_s("outgrow"), major: __gh_s("0.1"), module_path: __gh_s("outgrow"), declared: __gh_s("Sitter") },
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
        name: { crate_name: __gh_s("outgrow"), major: __gh_s("0.1"), module_path: __gh_s("outgrow"), declared: __gh_s("Winner") },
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
        name: { crate_name: __gh_s("outgrow"), major: __gh_s("0.1"), module_path: __gh_s("outgrow::arena"), declared: __gh_s("Out") },
        type_params: [],
        fields: [
          { name: __gh_s("seat"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("why"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("outgrow"), major: __gh_s("0.1"), module_path: __gh_s("outgrow::arena"), declared: __gh_s("Why") }, args: [] } } },
          { name: __gh_s("by"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("worth"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("outgrow"), major: __gh_s("0.1"), module_path: __gh_s("outgrow::arena"), declared: __gh_s("Spot") },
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
        name: { crate_name: __gh_s("outgrow"), major: __gh_s("0.1"), module_path: __gh_s("outgrow::arena"), declared: __gh_s("Why") },
        variants: [
          { name: __gh_s("Eaten"), value: 0n },
          { name: __gh_s("Left"), value: 1n },
          { name: __gh_s("Over"), value: 2n },
          { name: __gh_s("Back"), value: 3n },
        ],
      },
    },
  ],
  events: [
    {
      name: { crate_name: __gh_s("outgrow"), major: __gh_s("0.1"), module_path: __gh_s("outgrow"), declared: __gh_s("OutEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("278d3dac8c72b7adf0307adf54e684d8182704b2af0bfbe76523c166b539f07d")),
      topics: [
      ],
      fields: [
        { name: __gh_s("out"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("outgrow"), major: __gh_s("0.1"), module_path: __gh_s("outgrow::arena"), declared: __gh_s("Out") }, args: [] } } },
        { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
    },
    {
      name: { crate_name: __gh_s("outgrow"), major: __gh_s("0.1"), module_path: __gh_s("outgrow"), declared: __gh_s("RoundEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("6f1bece85cf9a245fffad245e8c8d3c4f2095b2e810ce854c7dafa89a4410e4b")),
      topics: [
      ],
      fields: [
        { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        { name: __gh_s("ends"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("is_over"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
        { name: __gh_s("winner"), ty: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("outgrow"), major: __gh_s("0.1"), module_path: __gh_s("outgrow"), declared: __gh_s("Winner") }, args: [] } } } },
      ],
    },
    {
      name: { crate_name: __gh_s("outgrow"), major: __gh_s("0.1"), module_path: __gh_s("outgrow"), declared: __gh_s("SeatEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("90f9396d23e53c5c82eeff057fa05266294467d20234c82ef9d85a31f0467c73")),
      topics: [
      ],
      fields: [
        { name: __gh_s("seat"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        { name: __gh_s("life"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
    },
    {
      name: { crate_name: __gh_s("outgrow"), major: __gh_s("0.1"), module_path: __gh_s("outgrow"), declared: __gh_s("StepEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("791c23884fa4393c32814fc5b81ff204d4db721f2c0bd042b4442caccdadcfbe")),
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

export const Outgrow = {
  v0_1: {
    books: __gh_client_contract.defineContractMethod<
      Outgrow.v0_1.BooksArgs,
      Outgrow.v0_1.BooksResult,
      Outgrow.v0_1.DeclaredException
    >({
      interfaceName: "Outgrow",
      interfaceVersion: "0.1.0",
      abiName: "books",
      publicName: "books",
      entrypoint: __gh_entrypoints.Outgrow.v0_1.books,
      effect: spec.interfaces[2]!.methods[0]!.effect,
      args: [
      ],
      returnType: spec.interfaces[2]!.methods[0]!.return_type,
      throws: [
        {
          selector: 0x1d6b121bc827346bn,
          name: "OutgrowError",
          type: spec.interfaces[2]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    collect: __gh_client_contract.defineContractMethod<
      Outgrow.v0_1.CollectArgs,
      Outgrow.v0_1.CollectResult,
      Outgrow.v0_1.DeclaredException
    >({
      interfaceName: "Outgrow",
      interfaceVersion: "0.1.0",
      abiName: "collect",
      publicName: "collect",
      entrypoint: __gh_entrypoints.Outgrow.v0_1.collect,
      effect: spec.interfaces[2]!.methods[1]!.effect,
      args: [
        {
          abiName: "player",
          publicName: "player",
          type: spec.interfaces[2]!.methods[1]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[2]!.methods[1]!.return_type,
      throws: [
        {
          selector: 0x1d6b121bc827346bn,
          name: "OutgrowError",
          type: spec.interfaces[2]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    endOf: __gh_client_contract.defineContractMethod<
      Outgrow.v0_1.EndOfArgs,
      Outgrow.v0_1.EndOfResult,
      Outgrow.v0_1.DeclaredException
    >({
      interfaceName: "Outgrow",
      interfaceVersion: "0.1.0",
      abiName: "end_of",
      publicName: "endOf",
      entrypoint: __gh_entrypoints.Outgrow.v0_1.endOf,
      effect: spec.interfaces[2]!.methods[2]!.effect,
      args: [
        {
          abiName: "player",
          publicName: "player",
          type: spec.interfaces[2]!.methods[2]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[2]!.methods[2]!.return_type,
      throws: [
        {
          selector: 0x1d6b121bc827346bn,
          name: "OutgrowError",
          type: spec.interfaces[2]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    enter: __gh_client_contract.defineContractMethod<
      Outgrow.v0_1.EnterArgs,
      Outgrow.v0_1.EnterResult,
      Outgrow.v0_1.DeclaredException
    >({
      interfaceName: "Outgrow",
      interfaceVersion: "0.1.0",
      abiName: "enter",
      publicName: "enter",
      entrypoint: __gh_entrypoints.Outgrow.v0_1.enter,
      effect: spec.interfaces[2]!.methods[3]!.effect,
      args: [
        {
          abiName: "seat",
          publicName: "seat",
          type: spec.interfaces[2]!.methods[3]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[2]!.methods[3]!.return_type,
      throws: [
        {
          selector: 0x1d6b121bc827346bn,
          name: "OutgrowError",
          type: spec.interfaces[2]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    give: __gh_client_contract.defineContractMethod<
      Outgrow.v0_1.GiveArgs,
      Outgrow.v0_1.GiveResult,
      Outgrow.v0_1.DeclaredException
    >({
      interfaceName: "Outgrow",
      interfaceVersion: "0.1.0",
      abiName: "give",
      publicName: "give",
      entrypoint: __gh_entrypoints.Outgrow.v0_1.give,
      effect: spec.interfaces[2]!.methods[4]!.effect,
      args: [
        {
          abiName: "amount",
          publicName: "amount",
          type: spec.interfaces[2]!.methods[4]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[2]!.methods[4]!.return_type,
      throws: [
        {
          selector: 0x1d6b121bc827346bn,
          name: "OutgrowError",
          type: spec.interfaces[2]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    ground: __gh_client_contract.defineContractMethod<
      Outgrow.v0_1.GroundArgs,
      Outgrow.v0_1.GroundResult,
      Outgrow.v0_1.DeclaredException
    >({
      interfaceName: "Outgrow",
      interfaceVersion: "0.1.0",
      abiName: "ground",
      publicName: "ground",
      entrypoint: __gh_entrypoints.Outgrow.v0_1.ground,
      effect: spec.interfaces[2]!.methods[5]!.effect,
      args: [
        {
          abiName: "half",
          publicName: "half",
          type: spec.interfaces[2]!.methods[5]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[2]!.methods[5]!.return_type,
      throws: [
        {
          selector: 0x1d6b121bc827346bn,
          name: "OutgrowError",
          type: spec.interfaces[2]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    initialize: __gh_client_contract.defineContractMethod<
      Outgrow.v0_1.InitializeArgs,
      Outgrow.v0_1.InitializeResult,
      Outgrow.v0_1.DeclaredException
    >({
      interfaceName: "Outgrow",
      interfaceVersion: "0.1.0",
      abiName: "initialize",
      publicName: "initialize",
      entrypoint: __gh_entrypoints.Outgrow.v0_1.initialize,
      effect: spec.interfaces[2]!.methods[6]!.effect,
      args: [
        {
          abiName: "config",
          publicName: "config",
          type: spec.interfaces[2]!.methods[6]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[2]!.methods[6]!.return_type,
      throws: [
        {
          selector: 0x1d6b121bc827346bn,
          name: "OutgrowError",
          type: spec.interfaces[2]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    leave: __gh_client_contract.defineContractMethod<
      Outgrow.v0_1.LeaveArgs,
      Outgrow.v0_1.LeaveResult,
      Outgrow.v0_1.DeclaredException
    >({
      interfaceName: "Outgrow",
      interfaceVersion: "0.1.0",
      abiName: "leave",
      publicName: "leave",
      entrypoint: __gh_entrypoints.Outgrow.v0_1.leave,
      effect: spec.interfaces[2]!.methods[7]!.effect,
      args: [
      ],
      returnType: spec.interfaces[2]!.methods[7]!.return_type,
      throws: [
        {
          selector: 0x1d6b121bc827346bn,
          name: "OutgrowError",
          type: spec.interfaces[2]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    owedTo: __gh_client_contract.defineContractMethod<
      Outgrow.v0_1.OwedToArgs,
      Outgrow.v0_1.OwedToResult,
      Outgrow.v0_1.DeclaredException
    >({
      interfaceName: "Outgrow",
      interfaceVersion: "0.1.0",
      abiName: "owed_to",
      publicName: "owedTo",
      entrypoint: __gh_entrypoints.Outgrow.v0_1.owedTo,
      effect: spec.interfaces[2]!.methods[8]!.effect,
      args: [
        {
          abiName: "player",
          publicName: "player",
          type: spec.interfaces[2]!.methods[8]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[2]!.methods[8]!.return_type,
      throws: [
        {
          selector: 0x1d6b121bc827346bn,
          name: "OutgrowError",
          type: spec.interfaces[2]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    round: __gh_client_contract.defineContractMethod<
      Outgrow.v0_1.RoundArgs,
      Outgrow.v0_1.RoundResult,
      Outgrow.v0_1.DeclaredException
    >({
      interfaceName: "Outgrow",
      interfaceVersion: "0.1.0",
      abiName: "round",
      publicName: "round",
      entrypoint: __gh_entrypoints.Outgrow.v0_1.round,
      effect: spec.interfaces[2]!.methods[9]!.effect,
      args: [
      ],
      returnType: spec.interfaces[2]!.methods[9]!.return_type,
      throws: [
        {
          selector: 0x1d6b121bc827346bn,
          name: "OutgrowError",
          type: spec.interfaces[2]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    seatOf: __gh_client_contract.defineContractMethod<
      Outgrow.v0_1.SeatOfArgs,
      Outgrow.v0_1.SeatOfResult,
      Outgrow.v0_1.DeclaredException
    >({
      interfaceName: "Outgrow",
      interfaceVersion: "0.1.0",
      abiName: "seat_of",
      publicName: "seatOf",
      entrypoint: __gh_entrypoints.Outgrow.v0_1.seatOf,
      effect: spec.interfaces[2]!.methods[10]!.effect,
      args: [
        {
          abiName: "seat",
          publicName: "seat",
          type: spec.interfaces[2]!.methods[10]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[2]!.methods[10]!.return_type,
      throws: [
        {
          selector: 0x1d6b121bc827346bn,
          name: "OutgrowError",
          type: spec.interfaces[2]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    sitters: __gh_client_contract.defineContractMethod<
      Outgrow.v0_1.SittersArgs,
      Outgrow.v0_1.SittersResult,
      Outgrow.v0_1.DeclaredException
    >({
      interfaceName: "Outgrow",
      interfaceVersion: "0.1.0",
      abiName: "sitters",
      publicName: "sitters",
      entrypoint: __gh_entrypoints.Outgrow.v0_1.sitters,
      effect: spec.interfaces[2]!.methods[11]!.effect,
      args: [
      ],
      returnType: spec.interfaces[2]!.methods[11]!.return_type,
      throws: [
        {
          selector: 0x1d6b121bc827346bn,
          name: "OutgrowError",
          type: spec.interfaces[2]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    standings: __gh_client_contract.defineContractMethod<
      Outgrow.v0_1.StandingsArgs,
      Outgrow.v0_1.StandingsResult,
      Outgrow.v0_1.DeclaredException
    >({
      interfaceName: "Outgrow",
      interfaceVersion: "0.1.0",
      abiName: "standings",
      publicName: "standings",
      entrypoint: __gh_entrypoints.Outgrow.v0_1.standings,
      effect: spec.interfaces[2]!.methods[12]!.effect,
      args: [
      ],
      returnType: spec.interfaces[2]!.methods[12]!.return_type,
      throws: [
        {
          selector: 0x1d6b121bc827346bn,
          name: "OutgrowError",
          type: spec.interfaces[2]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    steer: __gh_client_contract.defineContractMethod<
      Outgrow.v0_1.SteerArgs,
      Outgrow.v0_1.SteerResult,
      Outgrow.v0_1.DeclaredException
    >({
      interfaceName: "Outgrow",
      interfaceVersion: "0.1.0",
      abiName: "steer",
      publicName: "steer",
      entrypoint: __gh_entrypoints.Outgrow.v0_1.steer,
      effect: spec.interfaces[2]!.methods[13]!.effect,
      args: [
        {
          abiName: "seat",
          publicName: "seat",
          type: spec.interfaces[2]!.methods[13]!.args[0]!.ty,
        },
        {
          abiName: "life",
          publicName: "life",
          type: spec.interfaces[2]!.methods[13]!.args[1]!.ty,
        },
        {
          abiName: "call",
          publicName: "call",
          type: spec.interfaces[2]!.methods[13]!.args[2]!.ty,
        },
        {
          abiName: "aim",
          publicName: "aim",
          type: spec.interfaces[2]!.methods[13]!.args[3]!.ty,
        },
        {
          abiName: "splits",
          publicName: "splits",
          type: spec.interfaces[2]!.methods[13]!.args[4]!.ty,
        },
        {
          abiName: "shots",
          publicName: "shots",
          type: spec.interfaces[2]!.methods[13]!.args[5]!.ty,
        },
        {
          abiName: "leaves",
          publicName: "leaves",
          type: spec.interfaces[2]!.methods[13]!.args[6]!.ty,
        },
      ],
      returnType: spec.interfaces[2]!.methods[13]!.return_type,
      throws: [
        {
          selector: 0x1d6b121bc827346bn,
          name: "OutgrowError",
          type: spec.interfaces[2]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    wake: __gh_client_contract.defineContractMethod<
      Outgrow.v0_1.WakeArgs,
      Outgrow.v0_1.WakeResult,
      Outgrow.v0_1.DeclaredException
    >({
      interfaceName: "Outgrow",
      interfaceVersion: "0.1.0",
      abiName: "wake",
      publicName: "wake",
      entrypoint: __gh_entrypoints.Outgrow.v0_1.wake,
      effect: spec.interfaces[2]!.methods[14]!.effect,
      args: [
      ],
      returnType: spec.interfaces[2]!.methods[14]!.return_type,
      throws: [
        {
          selector: 0x1d6b121bc827346bn,
          name: "OutgrowError",
          type: spec.interfaces[2]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export const outgrow = {
  v0_1: {
    OutEvent: __gh_client_contract.defineContractEvent<
      "OutEvent",
      outgrow.v0_1.OutEvent["topics"],
      outgrow.v0_1.OutEvent["fields"],
      outgrow.v0_1.OutEventFilter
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
    OutgrowError: {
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
    RoundEvent: __gh_client_contract.defineContractEvent<
      "RoundEvent",
      outgrow.v0_1.RoundEvent["topics"],
      outgrow.v0_1.RoundEvent["fields"],
      outgrow.v0_1.RoundEventFilter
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
      outgrow.v0_1.SeatEvent["topics"],
      outgrow.v0_1.SeatEvent["fields"],
      outgrow.v0_1.SeatEventFilter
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
      outgrow.v0_1.StepEvent["topics"],
      outgrow.v0_1.StepEvent["fields"],
      outgrow.v0_1.StepEventFilter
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

export type FlybyAppEvent = outgrow.v0_1.OutEvent | outgrow.v0_1.RoundEvent | outgrow.v0_1.SeatEvent | outgrow.v0_1.StepEvent;

export function decodeEvent(__gh_event: { topics: globalThis.Uint8Array[]; data: globalThis.Uint8Array }): FlybyAppEvent | null {
  return outgrow.v0_1.OutEvent.decode(__gh_event) ?? outgrow.v0_1.RoundEvent.decode(__gh_event) ?? outgrow.v0_1.SeatEvent.decode(__gh_event) ?? outgrow.v0_1.StepEvent.decode(__gh_event);
}

// The types the namespaces above refer to, under names no declaration can capture.
export namespace __gh_codegen {
  export type flyby_engine$v0_1$StellarAddress = flyby_engine.v0_1.StellarAddress;
  export type outgrow$v0_1$Books = outgrow.v0_1.Books;
  export type outgrow$v0_1$Config = outgrow.v0_1.Config;
  export type outgrow$v0_1$End = outgrow.v0_1.End;
  export type outgrow$v0_1$OutgrowError = outgrow.v0_1.OutgrowError;
  export type outgrow$v0_1$Seat = outgrow.v0_1.Seat;
  export type outgrow$v0_1$Sitter = outgrow.v0_1.Sitter;
  export type outgrow$v0_1$Winner = outgrow.v0_1.Winner;
  export type outgrow$v0_1$arena$Out = outgrow.v0_1.arena.Out;
  export type outgrow$v0_1$arena$Spot = outgrow.v0_1.arena.Spot;
  export type outgrow$v0_1$arena$Why = outgrow.v0_1.arena.Why;
}
