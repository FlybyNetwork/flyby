// Generated from coinflip.rv32a - Coinflip interface v0.1.0
// Generated from coinflip.rv32a - FlybyApp interface v0.1.0
// Generated from coinflip.rv32a - FlybyRandomApp interface v0.1.0
// Generated from coinflip.rv32a - FlybyTick interface v0.1.0
// DO NOT EDIT. Re-run codegen to update.

import * as __gh_protocol from "@thruputchain/protocol";
import * as __gh_protocol_utils from "@thruputchain/protocol/utils";
import * as __gh_contract_spec from "@thruputchain/contract-spec";
import * as __gh_client_contract from "@thruputchain/client/contract";

const __gh_s = __gh_contract_spec.contractSpecString;

const __gh_entrypoints = {
  Coinflip: {
    v0_1: {
      bank: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("7ecdbc804410918c")),
      count: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("c8f96165ae120273")),
      ends: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("60811fc971bd21a9")),
      flip: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("fee23085ea8e5658")),
      fund: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("a1eb00a6b48c443b")),
      giveBack: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("ec2062dedffe4af8")),
      initialize: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("07d984c9b1873b53")),
      leave: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("2c39d2d267a89f47")),
      look: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("b7249e8ddd1a59c1")),
      meet: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("e38c75269c3a427e")),
      save: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("17b937d205a1f14e")),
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
  FlybyTick: {
    v0_1: {
      flybyTick: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("ae15cfbfbd8e4d8b")),
    },
  },
} as const;

export namespace coinflip {

  export namespace v0_1 {

    export type CoinflipError = 1n | 2n | 3n | 4n | 5n | 6n | 7n | 8n | 9n | 10n;

    export interface Config { "port": __gh_protocol.ContractAddress; "home": __gh_codegen.flyby_engine$v0_1$StellarAddress; "tasks": __gh_protocol.ContractAddress; "random": __gh_protocol.ContractAddress; "token": __gh_protocol.ContractAddress; }

    export interface Count { "flips": bigint; "heads": bigint; "staked": bigint; "hash": __gh_client_contract.FixedBytes<32>; "saved": bigint; "sent": bigint; }

    export interface Flip { "player": __gh_codegen.coinflip$v0_1$Player; "rival": __gh_codegen.coinflip$v0_1$Player | null; "stake": bigint; "heads": boolean; "at": bigint; "tag": bigint; }

    export interface Look { "is_open": boolean; "most": bigint; "seats": __gh_codegen.coinflip$v0_1$Seat[]; "flip": __gh_codegen.coinflip$v0_1$Flip | null; }

    export interface Player { "address": __gh_protocol.ContractAddress; "hash": __gh_client_contract.FixedBytes<32>; }

    export interface Seat { "player": __gh_protocol.ContractAddress; "stake": bigint; "heads": boolean; }

    export interface CountEvent extends __gh_client_contract.DecodedContractEvent<
      "CountEvent",
      {  },
      { "flip": __gh_codegen.coinflip$v0_1$Flip; "number": bigint; "value": __gh_client_contract.FixedBytes<32>; "before": __gh_client_contract.FixedBytes<32> }
    > {}

    export type CountEventFilter = globalThis.Record<string, never>;

    export interface LandEvent extends __gh_client_contract.DecodedContractEvent<
      "LandEvent",
      { "player": __gh_protocol.ContractAddress },
      { "flip": __gh_codegen.coinflip$v0_1$Flip; "heads": boolean | null; "won": boolean | null }
    > {}

    export interface LandEventFilter {
      "player"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
    }

    export interface SeatEvent extends __gh_client_contract.DecodedContractEvent<
      "SeatEvent",
      { "player": __gh_protocol.ContractAddress },
      { "stake": bigint; "heads": boolean; "is_taken": boolean }
    > {}

    export interface SeatEventFilter {
      "player"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
    }

    export interface TossEvent extends __gh_client_contract.DecodedContractEvent<
      "TossEvent",
      { "player": __gh_protocol.ContractAddress },
      { "flip": __gh_codegen.coinflip$v0_1$Flip }
    > {}

    export interface TossEventFilter {
      "player"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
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

export namespace Coinflip {

  export namespace v0_1 {

    export type BankArgs = void;
    export type BankResult = bigint;

    export type CountArgs = void;
    export type CountResult = __gh_codegen.coinflip$v0_1$Count | null;

    export interface EndsArgs {
      player: __gh_protocol.ContractAddress;
    }
    export type EndsResult = bigint | null;

    export interface FlipArgs {
      heads: boolean;
      stake: bigint;
      hash: __gh_client_contract.FixedBytes<32>;
      waits: boolean;
    }
    export type FlipResult = void;

    export interface FundArgs {
      amount: bigint;
    }
    export type FundResult = void;

    export interface GiveBackArgs {
      player: __gh_protocol.ContractAddress;
    }
    export type GiveBackResult = void;

    export interface InitializeArgs {
      config: __gh_codegen.coinflip$v0_1$Config;
    }
    export type InitializeResult = void;

    export interface LeaveArgs {
      heads: boolean;
      stake: bigint;
    }
    export type LeaveResult = void;

    export interface LookArgs {
      player: __gh_protocol.ContractAddress;
      stakes: bigint[];
    }
    export type LookResult = __gh_codegen.coinflip$v0_1$Look;

    export interface MeetArgs {
      stake: bigint;
    }
    export type MeetResult = void;

    export type SaveArgs = void;
    export type SaveResult = void;

    export type DeclaredException =
      {
        kind: "declared";
        name: "CoinflipError";
        selector: 0x9f90bdf8c1b9eb8dn;
        value: __gh_codegen.coinflip$v0_1$CoinflipError;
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
      name: __gh_s("Coinflip"),
      vers: __gh_s("0.1.0"),
      throws: [
        { selector: 0x9f90bdf8c1b9eb8dn, ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("coinflip"), major: __gh_s("0.1"), module_path: __gh_s("coinflip"), declared: __gh_s("CoinflipError") }, args: [] } } },
      ],
      methods: [
        {
          name: __gh_s("bank"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.I128 },
          effect: null,
        },
        {
          name: __gh_s("count"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("coinflip"), major: __gh_s("0.1"), module_path: __gh_s("coinflip"), declared: __gh_s("Count") }, args: [] } } },
          effect: null,
        },
        {
          name: __gh_s("ends"),
          args: [
            { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          effect: null,
        },
        {
          name: __gh_s("flip"),
          args: [
            { name: __gh_s("heads"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
            { name: __gh_s("stake"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
            { name: __gh_s("hash"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
            { name: __gh_s("waits"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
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
          name: __gh_s("give_back"),
          args: [
            { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("initialize"),
          args: [
            { name: __gh_s("config"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("coinflip"), major: __gh_s("0.1"), module_path: __gh_s("coinflip"), declared: __gh_s("Config") }, args: [] } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("leave"),
          args: [
            { name: __gh_s("heads"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
            { name: __gh_s("stake"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("look"),
          args: [
            { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
            { name: __gh_s("stakes"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.I128 }, max_len: 4294967295n } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("coinflip"), major: __gh_s("0.1"), module_path: __gh_s("coinflip"), declared: __gh_s("Look") }, args: [] } },
          effect: null,
        },
        {
          name: __gh_s("meet"),
          args: [
            { name: __gh_s("stake"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("save"),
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
  ],
  type_defs: [
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefEnum,
      enum_def: {
        name: { crate_name: __gh_s("coinflip"), major: __gh_s("0.1"), module_path: __gh_s("coinflip"), declared: __gh_s("CoinflipError") },
        variants: [
          { name: __gh_s("AlreadyInitialized"), value: 1n },
          { name: __gh_s("NotAllowed"), value: 2n },
          { name: __gh_s("Stranger"), value: 3n },
          { name: __gh_s("NotHere"), value: 4n },
          { name: __gh_s("BadStake"), value: 5n },
          { name: __gh_s("InTheAir"), value: 6n },
          { name: __gh_s("SeatTaken"), value: 7n },
          { name: __gh_s("BankTooSmall"), value: 8n },
          { name: __gh_s("NobodyWaits"), value: 9n },
          { name: __gh_s("NotLost"), value: 10n },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("coinflip"), major: __gh_s("0.1"), module_path: __gh_s("coinflip"), declared: __gh_s("Config") },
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
        name: { crate_name: __gh_s("coinflip"), major: __gh_s("0.1"), module_path: __gh_s("coinflip"), declared: __gh_s("Count") },
        type_params: [],
        fields: [
          { name: __gh_s("flips"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("heads"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("staked"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("hash"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
          { name: __gh_s("saved"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("sent"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("coinflip"), major: __gh_s("0.1"), module_path: __gh_s("coinflip"), declared: __gh_s("Flip") },
        type_params: [],
        fields: [
          { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("coinflip"), major: __gh_s("0.1"), module_path: __gh_s("coinflip"), declared: __gh_s("Player") }, args: [] } } },
          { name: __gh_s("rival"), ty: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("coinflip"), major: __gh_s("0.1"), module_path: __gh_s("coinflip"), declared: __gh_s("Player") }, args: [] } } } },
          { name: __gh_s("stake"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("heads"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
          { name: __gh_s("at"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("tag"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("coinflip"), major: __gh_s("0.1"), module_path: __gh_s("coinflip"), declared: __gh_s("Look") },
        type_params: [],
        fields: [
          { name: __gh_s("is_open"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
          { name: __gh_s("most"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("seats"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("coinflip"), major: __gh_s("0.1"), module_path: __gh_s("coinflip"), declared: __gh_s("Seat") }, args: [] } }, max_len: 4294967295n } } },
          { name: __gh_s("flip"), ty: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("coinflip"), major: __gh_s("0.1"), module_path: __gh_s("coinflip"), declared: __gh_s("Flip") }, args: [] } } } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("coinflip"), major: __gh_s("0.1"), module_path: __gh_s("coinflip"), declared: __gh_s("Player") },
        type_params: [],
        fields: [
          { name: __gh_s("address"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("hash"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("coinflip"), major: __gh_s("0.1"), module_path: __gh_s("coinflip"), declared: __gh_s("Seat") },
        type_params: [],
        fields: [
          { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("stake"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("heads"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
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
      name: { crate_name: __gh_s("coinflip"), major: __gh_s("0.1"), module_path: __gh_s("coinflip"), declared: __gh_s("CountEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("4c589efa1d76f1276f1df7e972f7c9292e2e27f8dede10db6e387c676a18a4aa")),
      topics: [
      ],
      fields: [
        { name: __gh_s("flip"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("coinflip"), major: __gh_s("0.1"), module_path: __gh_s("coinflip"), declared: __gh_s("Flip") }, args: [] } } },
        { name: __gh_s("number"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("value"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
        { name: __gh_s("before"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
      ],
    },
    {
      name: { crate_name: __gh_s("coinflip"), major: __gh_s("0.1"), module_path: __gh_s("coinflip"), declared: __gh_s("LandEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("5de30af4242c355352a09d6256bb9f39b334d951c3a34558ff10962cdb818f13")),
      topics: [
        { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
      fields: [
        { name: __gh_s("flip"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("coinflip"), major: __gh_s("0.1"), module_path: __gh_s("coinflip"), declared: __gh_s("Flip") }, args: [] } } },
        { name: __gh_s("heads"), ty: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Bool } } },
        { name: __gh_s("won"), ty: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Bool } } },
      ],
    },
    {
      name: { crate_name: __gh_s("coinflip"), major: __gh_s("0.1"), module_path: __gh_s("coinflip"), declared: __gh_s("SeatEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("6f5074506a6ed8d236c765fda77454615cc934ae4a07bb0cbce041d425f6202c")),
      topics: [
        { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
      fields: [
        { name: __gh_s("stake"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
        { name: __gh_s("heads"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
        { name: __gh_s("is_taken"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
      ],
    },
    {
      name: { crate_name: __gh_s("coinflip"), major: __gh_s("0.1"), module_path: __gh_s("coinflip"), declared: __gh_s("TossEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("ddc35a33eb67448424811c7544b1f4b1a6c2f0d5b8bac922fb87f786308fc5d5")),
      topics: [
        { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
      fields: [
        { name: __gh_s("flip"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("coinflip"), major: __gh_s("0.1"), module_path: __gh_s("coinflip"), declared: __gh_s("Flip") }, args: [] } } },
      ],
    },
  ],
};

const __gh_codecs = __gh_client_contract.createContractCodecContext(spec.type_defs);

export const Coinflip = {
  v0_1: {
    bank: __gh_client_contract.defineContractMethod<
      Coinflip.v0_1.BankArgs,
      Coinflip.v0_1.BankResult,
      Coinflip.v0_1.DeclaredException
    >({
      interfaceName: "Coinflip",
      interfaceVersion: "0.1.0",
      abiName: "bank",
      publicName: "bank",
      entrypoint: __gh_entrypoints.Coinflip.v0_1.bank,
      effect: spec.interfaces[0]!.methods[0]!.effect,
      args: [
      ],
      returnType: spec.interfaces[0]!.methods[0]!.return_type,
      throws: [
        {
          selector: 0x9f90bdf8c1b9eb8dn,
          name: "CoinflipError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    count: __gh_client_contract.defineContractMethod<
      Coinflip.v0_1.CountArgs,
      Coinflip.v0_1.CountResult,
      Coinflip.v0_1.DeclaredException
    >({
      interfaceName: "Coinflip",
      interfaceVersion: "0.1.0",
      abiName: "count",
      publicName: "count",
      entrypoint: __gh_entrypoints.Coinflip.v0_1.count,
      effect: spec.interfaces[0]!.methods[1]!.effect,
      args: [
      ],
      returnType: spec.interfaces[0]!.methods[1]!.return_type,
      throws: [
        {
          selector: 0x9f90bdf8c1b9eb8dn,
          name: "CoinflipError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    ends: __gh_client_contract.defineContractMethod<
      Coinflip.v0_1.EndsArgs,
      Coinflip.v0_1.EndsResult,
      Coinflip.v0_1.DeclaredException
    >({
      interfaceName: "Coinflip",
      interfaceVersion: "0.1.0",
      abiName: "ends",
      publicName: "ends",
      entrypoint: __gh_entrypoints.Coinflip.v0_1.ends,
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
          selector: 0x9f90bdf8c1b9eb8dn,
          name: "CoinflipError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    flip: __gh_client_contract.defineContractMethod<
      Coinflip.v0_1.FlipArgs,
      Coinflip.v0_1.FlipResult,
      Coinflip.v0_1.DeclaredException
    >({
      interfaceName: "Coinflip",
      interfaceVersion: "0.1.0",
      abiName: "flip",
      publicName: "flip",
      entrypoint: __gh_entrypoints.Coinflip.v0_1.flip,
      effect: spec.interfaces[0]!.methods[3]!.effect,
      args: [
        {
          abiName: "heads",
          publicName: "heads",
          type: spec.interfaces[0]!.methods[3]!.args[0]!.ty,
        },
        {
          abiName: "stake",
          publicName: "stake",
          type: spec.interfaces[0]!.methods[3]!.args[1]!.ty,
        },
        {
          abiName: "hash",
          publicName: "hash",
          type: spec.interfaces[0]!.methods[3]!.args[2]!.ty,
        },
        {
          abiName: "waits",
          publicName: "waits",
          type: spec.interfaces[0]!.methods[3]!.args[3]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[3]!.return_type,
      throws: [
        {
          selector: 0x9f90bdf8c1b9eb8dn,
          name: "CoinflipError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    fund: __gh_client_contract.defineContractMethod<
      Coinflip.v0_1.FundArgs,
      Coinflip.v0_1.FundResult,
      Coinflip.v0_1.DeclaredException
    >({
      interfaceName: "Coinflip",
      interfaceVersion: "0.1.0",
      abiName: "fund",
      publicName: "fund",
      entrypoint: __gh_entrypoints.Coinflip.v0_1.fund,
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
          selector: 0x9f90bdf8c1b9eb8dn,
          name: "CoinflipError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    giveBack: __gh_client_contract.defineContractMethod<
      Coinflip.v0_1.GiveBackArgs,
      Coinflip.v0_1.GiveBackResult,
      Coinflip.v0_1.DeclaredException
    >({
      interfaceName: "Coinflip",
      interfaceVersion: "0.1.0",
      abiName: "give_back",
      publicName: "giveBack",
      entrypoint: __gh_entrypoints.Coinflip.v0_1.giveBack,
      effect: spec.interfaces[0]!.methods[5]!.effect,
      args: [
        {
          abiName: "player",
          publicName: "player",
          type: spec.interfaces[0]!.methods[5]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[5]!.return_type,
      throws: [
        {
          selector: 0x9f90bdf8c1b9eb8dn,
          name: "CoinflipError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    initialize: __gh_client_contract.defineContractMethod<
      Coinflip.v0_1.InitializeArgs,
      Coinflip.v0_1.InitializeResult,
      Coinflip.v0_1.DeclaredException
    >({
      interfaceName: "Coinflip",
      interfaceVersion: "0.1.0",
      abiName: "initialize",
      publicName: "initialize",
      entrypoint: __gh_entrypoints.Coinflip.v0_1.initialize,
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
          selector: 0x9f90bdf8c1b9eb8dn,
          name: "CoinflipError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    leave: __gh_client_contract.defineContractMethod<
      Coinflip.v0_1.LeaveArgs,
      Coinflip.v0_1.LeaveResult,
      Coinflip.v0_1.DeclaredException
    >({
      interfaceName: "Coinflip",
      interfaceVersion: "0.1.0",
      abiName: "leave",
      publicName: "leave",
      entrypoint: __gh_entrypoints.Coinflip.v0_1.leave,
      effect: spec.interfaces[0]!.methods[7]!.effect,
      args: [
        {
          abiName: "heads",
          publicName: "heads",
          type: spec.interfaces[0]!.methods[7]!.args[0]!.ty,
        },
        {
          abiName: "stake",
          publicName: "stake",
          type: spec.interfaces[0]!.methods[7]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[7]!.return_type,
      throws: [
        {
          selector: 0x9f90bdf8c1b9eb8dn,
          name: "CoinflipError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    look: __gh_client_contract.defineContractMethod<
      Coinflip.v0_1.LookArgs,
      Coinflip.v0_1.LookResult,
      Coinflip.v0_1.DeclaredException
    >({
      interfaceName: "Coinflip",
      interfaceVersion: "0.1.0",
      abiName: "look",
      publicName: "look",
      entrypoint: __gh_entrypoints.Coinflip.v0_1.look,
      effect: spec.interfaces[0]!.methods[8]!.effect,
      args: [
        {
          abiName: "player",
          publicName: "player",
          type: spec.interfaces[0]!.methods[8]!.args[0]!.ty,
        },
        {
          abiName: "stakes",
          publicName: "stakes",
          type: spec.interfaces[0]!.methods[8]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[8]!.return_type,
      throws: [
        {
          selector: 0x9f90bdf8c1b9eb8dn,
          name: "CoinflipError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    meet: __gh_client_contract.defineContractMethod<
      Coinflip.v0_1.MeetArgs,
      Coinflip.v0_1.MeetResult,
      Coinflip.v0_1.DeclaredException
    >({
      interfaceName: "Coinflip",
      interfaceVersion: "0.1.0",
      abiName: "meet",
      publicName: "meet",
      entrypoint: __gh_entrypoints.Coinflip.v0_1.meet,
      effect: spec.interfaces[0]!.methods[9]!.effect,
      args: [
        {
          abiName: "stake",
          publicName: "stake",
          type: spec.interfaces[0]!.methods[9]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[9]!.return_type,
      throws: [
        {
          selector: 0x9f90bdf8c1b9eb8dn,
          name: "CoinflipError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    save: __gh_client_contract.defineContractMethod<
      Coinflip.v0_1.SaveArgs,
      Coinflip.v0_1.SaveResult,
      Coinflip.v0_1.DeclaredException
    >({
      interfaceName: "Coinflip",
      interfaceVersion: "0.1.0",
      abiName: "save",
      publicName: "save",
      entrypoint: __gh_entrypoints.Coinflip.v0_1.save,
      effect: spec.interfaces[0]!.methods[10]!.effect,
      args: [
      ],
      returnType: spec.interfaces[0]!.methods[10]!.return_type,
      throws: [
        {
          selector: 0x9f90bdf8c1b9eb8dn,
          name: "CoinflipError",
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
      effect: spec.interfaces[3]!.methods[0]!.effect,
      args: [
        {
          abiName: "tag",
          publicName: "tag",
          type: spec.interfaces[3]!.methods[0]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[3]!.methods[0]!.return_type,
      throws: [
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export const coinflip = {
  v0_1: {
    CoinflipError: {
      "AlreadyInitialized": 1n,
      "NotAllowed": 2n,
      "Stranger": 3n,
      "NotHere": 4n,
      "BadStake": 5n,
      "InTheAir": 6n,
      "SeatTaken": 7n,
      "BankTooSmall": 8n,
      "NobodyWaits": 9n,
      "NotLost": 10n,
    },
    CountEvent: __gh_client_contract.defineContractEvent<
      "CountEvent",
      coinflip.v0_1.CountEvent["topics"],
      coinflip.v0_1.CountEvent["fields"],
      coinflip.v0_1.CountEventFilter
    >({
      name: "CountEvent",
      signature: spec.events[0]!.signature,
      topics: [
      ],
      fields: [
        { name: "flip", type: spec.events[0]!.fields[0]!.ty },
        { name: "number", type: spec.events[0]!.fields[1]!.ty },
        { name: "value", type: spec.events[0]!.fields[2]!.ty },
        { name: "before", type: spec.events[0]!.fields[3]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    LandEvent: __gh_client_contract.defineContractEvent<
      "LandEvent",
      coinflip.v0_1.LandEvent["topics"],
      coinflip.v0_1.LandEvent["fields"],
      coinflip.v0_1.LandEventFilter
    >({
      name: "LandEvent",
      signature: spec.events[1]!.signature,
      topics: [
        {
          name: "player",
          type: spec.events[1]!.topics[0]!.ty,
          representation: "address",
        },
      ],
      fields: [
        { name: "flip", type: spec.events[1]!.fields[0]!.ty },
        { name: "heads", type: spec.events[1]!.fields[1]!.ty },
        { name: "won", type: spec.events[1]!.fields[2]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    SeatEvent: __gh_client_contract.defineContractEvent<
      "SeatEvent",
      coinflip.v0_1.SeatEvent["topics"],
      coinflip.v0_1.SeatEvent["fields"],
      coinflip.v0_1.SeatEventFilter
    >({
      name: "SeatEvent",
      signature: spec.events[2]!.signature,
      topics: [
        {
          name: "player",
          type: spec.events[2]!.topics[0]!.ty,
          representation: "address",
        },
      ],
      fields: [
        { name: "stake", type: spec.events[2]!.fields[0]!.ty },
        { name: "heads", type: spec.events[2]!.fields[1]!.ty },
        { name: "is_taken", type: spec.events[2]!.fields[2]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    TossEvent: __gh_client_contract.defineContractEvent<
      "TossEvent",
      coinflip.v0_1.TossEvent["topics"],
      coinflip.v0_1.TossEvent["fields"],
      coinflip.v0_1.TossEventFilter
    >({
      name: "TossEvent",
      signature: spec.events[3]!.signature,
      topics: [
        {
          name: "player",
          type: spec.events[3]!.topics[0]!.ty,
          representation: "address",
        },
      ],
      fields: [
        { name: "flip", type: spec.events[3]!.fields[0]!.ty },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export type CoinflipEvent = coinflip.v0_1.CountEvent | coinflip.v0_1.LandEvent | coinflip.v0_1.SeatEvent | coinflip.v0_1.TossEvent;

export function decodeEvent(__gh_event: { topics: globalThis.Uint8Array[]; data: globalThis.Uint8Array }): CoinflipEvent | null {
  return coinflip.v0_1.CountEvent.decode(__gh_event) ?? coinflip.v0_1.LandEvent.decode(__gh_event) ?? coinflip.v0_1.SeatEvent.decode(__gh_event) ?? coinflip.v0_1.TossEvent.decode(__gh_event);
}

// The types the namespaces above refer to, under names no declaration can capture.
export namespace __gh_codegen {
  export type coinflip$v0_1$CoinflipError = coinflip.v0_1.CoinflipError;
  export type coinflip$v0_1$Config = coinflip.v0_1.Config;
  export type coinflip$v0_1$Count = coinflip.v0_1.Count;
  export type coinflip$v0_1$Flip = coinflip.v0_1.Flip;
  export type coinflip$v0_1$Look = coinflip.v0_1.Look;
  export type coinflip$v0_1$Player = coinflip.v0_1.Player;
  export type coinflip$v0_1$Seat = coinflip.v0_1.Seat;
  export type flyby_engine$v0_1$StellarAddress = flyby_engine.v0_1.StellarAddress;
}
