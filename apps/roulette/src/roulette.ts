// Generated from roulette.rv32a - FlybyApp interface v0.1.0
// Generated from roulette.rv32a - FlybyRandomApp interface v0.1.0
// Generated from roulette.rv32a - FlybyTick interface v0.1.0
// Generated from roulette.rv32a - Roulette interface v0.1.0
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
  Roulette: {
    v0_1: {
      ball: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("039501ce4c80f603")),
      bank: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("508839805076bde8")),
      bet: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("86c4892dd01b174b")),
      betsOf: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("5681905274a7dcd3")),
      clear: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("c1e8a7f2cd8de759")),
      collect: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("e8da8389f52d333d")),
      fund: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("37f2261b29a34600")),
      initialize: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("63ebb194da9fba7e")),
      laid: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("2063d6b355533b69")),
      owed: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("a160f4a199c2d9af")),
      spin: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("4095427194528483")),
      table: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("de1833d0c9b85bb3")),
      takeBack: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("476755a7a8418ad2")),
      void: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("e50599c7943ebb3d")),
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

export namespace roulette {

  export namespace v0_1 {

    export interface Ball { "stage": __gh_codegen.roulette$v0_1$Stage; "number": bigint; }

    export interface Bet { "spot": bigint; "amount": bigint; }

    export interface Config { "port": __gh_protocol.ContractAddress; "home": __gh_codegen.flyby_engine$v0_1$StellarAddress; "tasks": __gh_protocol.ContractAddress; "random": __gh_protocol.ContractAddress; "token": __gh_protocol.ContractAddress; }

    export interface Laid { "round": bigint; "pots": bigint[]; "players": bigint; }

    export interface Left { "player": __gh_protocol.ContractAddress; "spots": bigint[]; }

    export type RouletteError = 1n | 2n | 3n | 4n | 5n | 6n | 7n | 8n | 9n | 10n | 11n | 12n;

    export type Stage = 0n | 1n | 2n | 3n;

    export interface BackEvent extends __gh_client_contract.DecodedContractEvent<
      "BackEvent",
      { "round": bigint },
      { "player": __gh_protocol.ContractAddress; "spot": bigint; "amount": bigint }
    > {}

    export interface BackEventFilter {
      "round"?: __gh_client_contract.ContractEventFilterValue<bigint>;
    }

    export interface BallEvent extends __gh_client_contract.DecodedContractEvent<
      "BallEvent",
      { "round": bigint },
      { "ball": __gh_codegen.roulette$v0_1$Ball; "staked": bigint; "paid": bigint }
    > {}

    export interface BallEventFilter {
      "round"?: __gh_client_contract.ContractEventFilterValue<bigint>;
    }

    export interface BetEvent extends __gh_client_contract.DecodedContractEvent<
      "BetEvent",
      { "round": bigint },
      { "player": __gh_protocol.ContractAddress; "spot": bigint; "amount": bigint }
    > {}

    export interface BetEventFilter {
      "round"?: __gh_client_contract.ContractEventFilterValue<bigint>;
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

export namespace Roulette {

  export namespace v0_1 {

    export interface BallArgs {
      round: bigint;
    }
    export type BallResult = __gh_codegen.roulette$v0_1$Ball | null;

    export type BankArgs = void;
    export type BankResult = bigint;

    export interface BetArgs {
      round: bigint;
      bets: __gh_codegen.roulette$v0_1$Bet[];
    }
    export type BetResult = void;

    export interface BetsOfArgs {
      round: bigint;
      player: __gh_protocol.ContractAddress;
    }
    export type BetsOfResult = bigint[];

    export interface ClearArgs {
      round: bigint;
      left: __gh_codegen.roulette$v0_1$Left[];
    }
    export type ClearResult = void;

    export interface CollectArgs {
      round: bigint;
      spots: bigint[];
    }
    export type CollectResult = void;

    export interface FundArgs {
      amount: bigint;
    }
    export type FundResult = void;

    export interface InitializeArgs {
      config: __gh_codegen.roulette$v0_1$Config;
    }
    export type InitializeResult = void;

    export interface LaidArgs {
      round: bigint;
    }
    export type LaidResult = __gh_codegen.roulette$v0_1$Laid;

    export type OwedArgs = void;
    export type OwedResult = bigint;

    export interface SpinArgs {
      round: bigint;
    }
    export type SpinResult = void;

    export type TableArgs = void;
    export type TableResult = globalThis.Uint8Array | null;

    export interface TakeBackArgs {
      round: bigint;
      spot: bigint;
      amount: bigint;
    }
    export type TakeBackResult = void;

    export interface VoidArgs {
      round: bigint;
    }
    export type VoidResult = void;

    export type DeclaredException =
      {
        kind: "declared";
        name: "RouletteError";
        selector: 0xe171e9dc90329a97n;
        value: __gh_codegen.roulette$v0_1$RouletteError;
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
      name: __gh_s("Roulette"),
      vers: __gh_s("0.1.0"),
      throws: [
        { selector: 0xe171e9dc90329a97n, ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("roulette"), major: __gh_s("0.1"), module_path: __gh_s("roulette"), declared: __gh_s("RouletteError") }, args: [] } } },
      ],
      methods: [
        {
          name: __gh_s("ball"),
          args: [
            { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("roulette"), major: __gh_s("0.1"), module_path: __gh_s("roulette"), declared: __gh_s("Ball") }, args: [] } } },
          effect: null,
        },
        {
          name: __gh_s("bank"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.I128 },
          effect: null,
        },
        {
          name: __gh_s("bet"),
          args: [
            { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("bets"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("roulette"), major: __gh_s("0.1"), module_path: __gh_s("roulette"), declared: __gh_s("Bet") }, args: [] } }, max_len: 4294967295n } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("bets_of"),
          args: [
            { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.I128 }, max_len: 4294967295n } },
          effect: null,
        },
        {
          name: __gh_s("clear"),
          args: [
            { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("left"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("roulette"), major: __gh_s("0.1"), module_path: __gh_s("roulette"), declared: __gh_s("Left") }, args: [] } }, max_len: 4294967295n } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("collect"),
          args: [
            { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("spots"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U32 }, max_len: 4294967295n } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("fund"),
          args: [
            { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("initialize"),
          args: [
            { name: __gh_s("config"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("roulette"), major: __gh_s("0.1"), module_path: __gh_s("roulette"), declared: __gh_s("Config") }, args: [] } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("laid"),
          args: [
            { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("roulette"), major: __gh_s("0.1"), module_path: __gh_s("roulette"), declared: __gh_s("Laid") }, args: [] } },
          effect: null,
        },
        {
          name: __gh_s("owed"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.I128 },
          effect: null,
        },
        {
          name: __gh_s("spin"),
          args: [
            { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("table"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, max_len: 4096n } } },
          effect: null,
        },
        {
          name: __gh_s("take_back"),
          args: [
            { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("spot"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
            { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("void"),
          args: [
            { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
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
        name: { crate_name: __gh_s("roulette"), major: __gh_s("0.1"), module_path: __gh_s("roulette"), declared: __gh_s("Ball") },
        type_params: [],
        fields: [
          { name: __gh_s("stage"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("roulette"), major: __gh_s("0.1"), module_path: __gh_s("roulette"), declared: __gh_s("Stage") }, args: [] } } },
          { name: __gh_s("number"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("roulette"), major: __gh_s("0.1"), module_path: __gh_s("roulette"), declared: __gh_s("Bet") },
        type_params: [],
        fields: [
          { name: __gh_s("spot"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("roulette"), major: __gh_s("0.1"), module_path: __gh_s("roulette"), declared: __gh_s("Config") },
        type_params: [],
        fields: [
          { name: __gh_s("port"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("home"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
          { name: __gh_s("tasks"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("random"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("token"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("roulette"), major: __gh_s("0.1"), module_path: __gh_s("roulette"), declared: __gh_s("Laid") },
        type_params: [],
        fields: [
          { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("pots"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.I128 }, max_len: 4294967295n } } },
          { name: __gh_s("players"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("roulette"), major: __gh_s("0.1"), module_path: __gh_s("roulette"), declared: __gh_s("Left") },
        type_params: [],
        fields: [
          { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("spots"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U32 }, max_len: 4294967295n } } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefEnum,
      enum_def: {
        name: { crate_name: __gh_s("roulette"), major: __gh_s("0.1"), module_path: __gh_s("roulette"), declared: __gh_s("RouletteError") },
        variants: [
          { name: __gh_s("AlreadyInitialized"), value: 1n },
          { name: __gh_s("NotAllowed"), value: 2n },
          { name: __gh_s("Stranger"), value: 3n },
          { name: __gh_s("WrongTable"), value: 4n },
          { name: __gh_s("Closed"), value: 5n },
          { name: __gh_s("BadAmount"), value: 6n },
          { name: __gh_s("NoSuchSpot"), value: 7n },
          { name: __gh_s("BankTooSmall"), value: 8n },
          { name: __gh_s("NotNow"), value: 9n },
          { name: __gh_s("NothingToCollect"), value: 10n },
          { name: __gh_s("TooMuch"), value: 11n },
          { name: __gh_s("SpotFull"), value: 12n },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefEnum,
      enum_def: {
        name: { crate_name: __gh_s("roulette"), major: __gh_s("0.1"), module_path: __gh_s("roulette"), declared: __gh_s("Stage") },
        variants: [
          { name: __gh_s("Waiting"), value: 0n },
          { name: __gh_s("Rolling"), value: 1n },
          { name: __gh_s("Landed"), value: 2n },
          { name: __gh_s("Void"), value: 3n },
        ],
      },
    },
  ],
  events: [
    {
      name: { crate_name: __gh_s("roulette"), major: __gh_s("0.1"), module_path: __gh_s("roulette"), declared: __gh_s("BackEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("8dd762d552d54dc5c2c629ffddefb00b641b6576893a2895d72055919a744ee8")),
      topics: [
        { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
      ],
      fields: [
        { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
        { name: __gh_s("spot"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
      ],
    },
    {
      name: { crate_name: __gh_s("roulette"), major: __gh_s("0.1"), module_path: __gh_s("roulette"), declared: __gh_s("BallEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("bc99afb59c668b0af1fbbacefce2847803a301e265038a1eec484bb69e01e7d6")),
      topics: [
        { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
      ],
      fields: [
        { name: __gh_s("ball"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("roulette"), major: __gh_s("0.1"), module_path: __gh_s("roulette"), declared: __gh_s("Ball") }, args: [] } } },
        { name: __gh_s("staked"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
        { name: __gh_s("paid"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
      ],
    },
    {
      name: { crate_name: __gh_s("roulette"), major: __gh_s("0.1"), module_path: __gh_s("roulette"), declared: __gh_s("BetEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("76a7912fecc22b402d9719a4a2c2b4995eeb5a5112854920322bcc5d6ac2a3ed")),
      topics: [
        { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
      ],
      fields: [
        { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
        { name: __gh_s("spot"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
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

export const Roulette = {
  v0_1: {
    ball: __gh_client_contract.defineContractMethod<
      Roulette.v0_1.BallArgs,
      Roulette.v0_1.BallResult,
      Roulette.v0_1.DeclaredException
    >({
      interfaceName: "Roulette",
      interfaceVersion: "0.1.0",
      abiName: "ball",
      publicName: "ball",
      entrypoint: __gh_entrypoints.Roulette.v0_1.ball,
      effect: spec.interfaces[3]!.methods[0]!.effect,
      args: [
        {
          abiName: "round",
          publicName: "round",
          type: spec.interfaces[3]!.methods[0]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[3]!.methods[0]!.return_type,
      throws: [
        {
          selector: 0xe171e9dc90329a97n,
          name: "RouletteError",
          type: spec.interfaces[3]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    bank: __gh_client_contract.defineContractMethod<
      Roulette.v0_1.BankArgs,
      Roulette.v0_1.BankResult,
      Roulette.v0_1.DeclaredException
    >({
      interfaceName: "Roulette",
      interfaceVersion: "0.1.0",
      abiName: "bank",
      publicName: "bank",
      entrypoint: __gh_entrypoints.Roulette.v0_1.bank,
      effect: spec.interfaces[3]!.methods[1]!.effect,
      args: [
      ],
      returnType: spec.interfaces[3]!.methods[1]!.return_type,
      throws: [
        {
          selector: 0xe171e9dc90329a97n,
          name: "RouletteError",
          type: spec.interfaces[3]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    bet: __gh_client_contract.defineContractMethod<
      Roulette.v0_1.BetArgs,
      Roulette.v0_1.BetResult,
      Roulette.v0_1.DeclaredException
    >({
      interfaceName: "Roulette",
      interfaceVersion: "0.1.0",
      abiName: "bet",
      publicName: "bet",
      entrypoint: __gh_entrypoints.Roulette.v0_1.bet,
      effect: spec.interfaces[3]!.methods[2]!.effect,
      args: [
        {
          abiName: "round",
          publicName: "round",
          type: spec.interfaces[3]!.methods[2]!.args[0]!.ty,
        },
        {
          abiName: "bets",
          publicName: "bets",
          type: spec.interfaces[3]!.methods[2]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[3]!.methods[2]!.return_type,
      throws: [
        {
          selector: 0xe171e9dc90329a97n,
          name: "RouletteError",
          type: spec.interfaces[3]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    betsOf: __gh_client_contract.defineContractMethod<
      Roulette.v0_1.BetsOfArgs,
      Roulette.v0_1.BetsOfResult,
      Roulette.v0_1.DeclaredException
    >({
      interfaceName: "Roulette",
      interfaceVersion: "0.1.0",
      abiName: "bets_of",
      publicName: "betsOf",
      entrypoint: __gh_entrypoints.Roulette.v0_1.betsOf,
      effect: spec.interfaces[3]!.methods[3]!.effect,
      args: [
        {
          abiName: "round",
          publicName: "round",
          type: spec.interfaces[3]!.methods[3]!.args[0]!.ty,
        },
        {
          abiName: "player",
          publicName: "player",
          type: spec.interfaces[3]!.methods[3]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[3]!.methods[3]!.return_type,
      throws: [
        {
          selector: 0xe171e9dc90329a97n,
          name: "RouletteError",
          type: spec.interfaces[3]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    clear: __gh_client_contract.defineContractMethod<
      Roulette.v0_1.ClearArgs,
      Roulette.v0_1.ClearResult,
      Roulette.v0_1.DeclaredException
    >({
      interfaceName: "Roulette",
      interfaceVersion: "0.1.0",
      abiName: "clear",
      publicName: "clear",
      entrypoint: __gh_entrypoints.Roulette.v0_1.clear,
      effect: spec.interfaces[3]!.methods[4]!.effect,
      args: [
        {
          abiName: "round",
          publicName: "round",
          type: spec.interfaces[3]!.methods[4]!.args[0]!.ty,
        },
        {
          abiName: "left",
          publicName: "left",
          type: spec.interfaces[3]!.methods[4]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[3]!.methods[4]!.return_type,
      throws: [
        {
          selector: 0xe171e9dc90329a97n,
          name: "RouletteError",
          type: spec.interfaces[3]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    collect: __gh_client_contract.defineContractMethod<
      Roulette.v0_1.CollectArgs,
      Roulette.v0_1.CollectResult,
      Roulette.v0_1.DeclaredException
    >({
      interfaceName: "Roulette",
      interfaceVersion: "0.1.0",
      abiName: "collect",
      publicName: "collect",
      entrypoint: __gh_entrypoints.Roulette.v0_1.collect,
      effect: spec.interfaces[3]!.methods[5]!.effect,
      args: [
        {
          abiName: "round",
          publicName: "round",
          type: spec.interfaces[3]!.methods[5]!.args[0]!.ty,
        },
        {
          abiName: "spots",
          publicName: "spots",
          type: spec.interfaces[3]!.methods[5]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[3]!.methods[5]!.return_type,
      throws: [
        {
          selector: 0xe171e9dc90329a97n,
          name: "RouletteError",
          type: spec.interfaces[3]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    fund: __gh_client_contract.defineContractMethod<
      Roulette.v0_1.FundArgs,
      Roulette.v0_1.FundResult,
      Roulette.v0_1.DeclaredException
    >({
      interfaceName: "Roulette",
      interfaceVersion: "0.1.0",
      abiName: "fund",
      publicName: "fund",
      entrypoint: __gh_entrypoints.Roulette.v0_1.fund,
      effect: spec.interfaces[3]!.methods[6]!.effect,
      args: [
        {
          abiName: "amount",
          publicName: "amount",
          type: spec.interfaces[3]!.methods[6]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[3]!.methods[6]!.return_type,
      throws: [
        {
          selector: 0xe171e9dc90329a97n,
          name: "RouletteError",
          type: spec.interfaces[3]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    initialize: __gh_client_contract.defineContractMethod<
      Roulette.v0_1.InitializeArgs,
      Roulette.v0_1.InitializeResult,
      Roulette.v0_1.DeclaredException
    >({
      interfaceName: "Roulette",
      interfaceVersion: "0.1.0",
      abiName: "initialize",
      publicName: "initialize",
      entrypoint: __gh_entrypoints.Roulette.v0_1.initialize,
      effect: spec.interfaces[3]!.methods[7]!.effect,
      args: [
        {
          abiName: "config",
          publicName: "config",
          type: spec.interfaces[3]!.methods[7]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[3]!.methods[7]!.return_type,
      throws: [
        {
          selector: 0xe171e9dc90329a97n,
          name: "RouletteError",
          type: spec.interfaces[3]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    laid: __gh_client_contract.defineContractMethod<
      Roulette.v0_1.LaidArgs,
      Roulette.v0_1.LaidResult,
      Roulette.v0_1.DeclaredException
    >({
      interfaceName: "Roulette",
      interfaceVersion: "0.1.0",
      abiName: "laid",
      publicName: "laid",
      entrypoint: __gh_entrypoints.Roulette.v0_1.laid,
      effect: spec.interfaces[3]!.methods[8]!.effect,
      args: [
        {
          abiName: "round",
          publicName: "round",
          type: spec.interfaces[3]!.methods[8]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[3]!.methods[8]!.return_type,
      throws: [
        {
          selector: 0xe171e9dc90329a97n,
          name: "RouletteError",
          type: spec.interfaces[3]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    owed: __gh_client_contract.defineContractMethod<
      Roulette.v0_1.OwedArgs,
      Roulette.v0_1.OwedResult,
      Roulette.v0_1.DeclaredException
    >({
      interfaceName: "Roulette",
      interfaceVersion: "0.1.0",
      abiName: "owed",
      publicName: "owed",
      entrypoint: __gh_entrypoints.Roulette.v0_1.owed,
      effect: spec.interfaces[3]!.methods[9]!.effect,
      args: [
      ],
      returnType: spec.interfaces[3]!.methods[9]!.return_type,
      throws: [
        {
          selector: 0xe171e9dc90329a97n,
          name: "RouletteError",
          type: spec.interfaces[3]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    spin: __gh_client_contract.defineContractMethod<
      Roulette.v0_1.SpinArgs,
      Roulette.v0_1.SpinResult,
      Roulette.v0_1.DeclaredException
    >({
      interfaceName: "Roulette",
      interfaceVersion: "0.1.0",
      abiName: "spin",
      publicName: "spin",
      entrypoint: __gh_entrypoints.Roulette.v0_1.spin,
      effect: spec.interfaces[3]!.methods[10]!.effect,
      args: [
        {
          abiName: "round",
          publicName: "round",
          type: spec.interfaces[3]!.methods[10]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[3]!.methods[10]!.return_type,
      throws: [
        {
          selector: 0xe171e9dc90329a97n,
          name: "RouletteError",
          type: spec.interfaces[3]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    table: __gh_client_contract.defineContractMethod<
      Roulette.v0_1.TableArgs,
      Roulette.v0_1.TableResult,
      Roulette.v0_1.DeclaredException
    >({
      interfaceName: "Roulette",
      interfaceVersion: "0.1.0",
      abiName: "table",
      publicName: "table",
      entrypoint: __gh_entrypoints.Roulette.v0_1.table,
      effect: spec.interfaces[3]!.methods[11]!.effect,
      args: [
      ],
      returnType: spec.interfaces[3]!.methods[11]!.return_type,
      throws: [
        {
          selector: 0xe171e9dc90329a97n,
          name: "RouletteError",
          type: spec.interfaces[3]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    takeBack: __gh_client_contract.defineContractMethod<
      Roulette.v0_1.TakeBackArgs,
      Roulette.v0_1.TakeBackResult,
      Roulette.v0_1.DeclaredException
    >({
      interfaceName: "Roulette",
      interfaceVersion: "0.1.0",
      abiName: "take_back",
      publicName: "takeBack",
      entrypoint: __gh_entrypoints.Roulette.v0_1.takeBack,
      effect: spec.interfaces[3]!.methods[12]!.effect,
      args: [
        {
          abiName: "round",
          publicName: "round",
          type: spec.interfaces[3]!.methods[12]!.args[0]!.ty,
        },
        {
          abiName: "spot",
          publicName: "spot",
          type: spec.interfaces[3]!.methods[12]!.args[1]!.ty,
        },
        {
          abiName: "amount",
          publicName: "amount",
          type: spec.interfaces[3]!.methods[12]!.args[2]!.ty,
        },
      ],
      returnType: spec.interfaces[3]!.methods[12]!.return_type,
      throws: [
        {
          selector: 0xe171e9dc90329a97n,
          name: "RouletteError",
          type: spec.interfaces[3]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    void: __gh_client_contract.defineContractMethod<
      Roulette.v0_1.VoidArgs,
      Roulette.v0_1.VoidResult,
      Roulette.v0_1.DeclaredException
    >({
      interfaceName: "Roulette",
      interfaceVersion: "0.1.0",
      abiName: "void",
      publicName: "void",
      entrypoint: __gh_entrypoints.Roulette.v0_1.void,
      effect: spec.interfaces[3]!.methods[13]!.effect,
      args: [
        {
          abiName: "round",
          publicName: "round",
          type: spec.interfaces[3]!.methods[13]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[3]!.methods[13]!.return_type,
      throws: [
        {
          selector: 0xe171e9dc90329a97n,
          name: "RouletteError",
          type: spec.interfaces[3]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export const roulette = {
  v0_1: {
    BackEvent: __gh_client_contract.defineContractEvent<
      "BackEvent",
      roulette.v0_1.BackEvent["topics"],
      roulette.v0_1.BackEvent["fields"],
      roulette.v0_1.BackEventFilter
    >({
      name: "BackEvent",
      signature: spec.events[0]!.signature,
      topics: [
        {
          name: "round",
          type: spec.events[0]!.topics[0]!.ty,
          representation: "u64",
        },
      ],
      fields: [
        { name: "player", type: spec.events[0]!.fields[0]!.ty },
        { name: "spot", type: spec.events[0]!.fields[1]!.ty },
        { name: "amount", type: spec.events[0]!.fields[2]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    BallEvent: __gh_client_contract.defineContractEvent<
      "BallEvent",
      roulette.v0_1.BallEvent["topics"],
      roulette.v0_1.BallEvent["fields"],
      roulette.v0_1.BallEventFilter
    >({
      name: "BallEvent",
      signature: spec.events[1]!.signature,
      topics: [
        {
          name: "round",
          type: spec.events[1]!.topics[0]!.ty,
          representation: "u64",
        },
      ],
      fields: [
        { name: "ball", type: spec.events[1]!.fields[0]!.ty },
        { name: "staked", type: spec.events[1]!.fields[1]!.ty },
        { name: "paid", type: spec.events[1]!.fields[2]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    BetEvent: __gh_client_contract.defineContractEvent<
      "BetEvent",
      roulette.v0_1.BetEvent["topics"],
      roulette.v0_1.BetEvent["fields"],
      roulette.v0_1.BetEventFilter
    >({
      name: "BetEvent",
      signature: spec.events[2]!.signature,
      topics: [
        {
          name: "round",
          type: spec.events[2]!.topics[0]!.ty,
          representation: "u64",
        },
      ],
      fields: [
        { name: "player", type: spec.events[2]!.fields[0]!.ty },
        { name: "spot", type: spec.events[2]!.fields[1]!.ty },
        { name: "amount", type: spec.events[2]!.fields[2]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    RouletteError: {
      "AlreadyInitialized": 1n,
      "NotAllowed": 2n,
      "Stranger": 3n,
      "WrongTable": 4n,
      "Closed": 5n,
      "BadAmount": 6n,
      "NoSuchSpot": 7n,
      "BankTooSmall": 8n,
      "NotNow": 9n,
      "NothingToCollect": 10n,
      "TooMuch": 11n,
      "SpotFull": 12n,
    },
    Stage: {
      "Waiting": 0n,
      "Rolling": 1n,
      "Landed": 2n,
      "Void": 3n,
    },
  },
} as const;

export type FlybyAppEvent = roulette.v0_1.BackEvent | roulette.v0_1.BallEvent | roulette.v0_1.BetEvent;

export function decodeEvent(__gh_event: { topics: globalThis.Uint8Array[]; data: globalThis.Uint8Array }): FlybyAppEvent | null {
  return roulette.v0_1.BackEvent.decode(__gh_event) ?? roulette.v0_1.BallEvent.decode(__gh_event) ?? roulette.v0_1.BetEvent.decode(__gh_event);
}

// The types the namespaces above refer to, under names no declaration can capture.
export namespace __gh_codegen {
  export type flyby_engine$v0_1$StellarAddress = flyby_engine.v0_1.StellarAddress;
  export type roulette$v0_1$Ball = roulette.v0_1.Ball;
  export type roulette$v0_1$Bet = roulette.v0_1.Bet;
  export type roulette$v0_1$Config = roulette.v0_1.Config;
  export type roulette$v0_1$Laid = roulette.v0_1.Laid;
  export type roulette$v0_1$Left = roulette.v0_1.Left;
  export type roulette$v0_1$RouletteError = roulette.v0_1.RouletteError;
  export type roulette$v0_1$Stage = roulette.v0_1.Stage;
}
