// Generated from tapline.rv32a - FlybyApp interface v0.1.0
// Generated from tapline.rv32a - Tapline interface v0.1.0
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
  Tapline: {
    v0_1: {
      board: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("785065468a1a16f0")),
      book: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("66aa69a15aed7dba")),
      close: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("72d513776671f789")),
      config: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("caa4f2fbf9e4250d")),
      free: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("6d0fc166becc075c")),
      fund: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("fc69204fd78e8c93")),
      initialize: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("2f25a6a48d297763")),
      isTold: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("098da5eb0fbce2e4")),
      keep: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("163624319934012f")),
      land: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("4102f242be562d8b")),
      limit: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("8a75d3850b0a4651")),
      limited: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("65eeeacb24c8b552")),
      open: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("2b1a0e217a4995ee")),
      report: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("684c825d3df72f66")),
      room: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("e79a814fb20f5075")),
      settle: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("9c1dc3fce1da8067")),
      tap: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("f126e30446fb3687")),
      tapOf: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("1caab249e78e103a")),
      totals: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("19ca78551852693b")),
      withdraw: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("ee873d03fdfacbc7")),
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

export namespace tapline {

  export namespace v0_1 {

    export interface Book { "port": __gh_protocol.ContractAddress; "home": __gh_codegen.flyby_engine$v0_1$StellarAddress; }

    export interface Config { "owner": __gh_protocol.ContractAddress; "token": __gh_protocol.ContractAddress; "feed": __gh_protocol.ContractAddress; "row": bigint; "more": bigint; "thin": bigint; "likely": bigint; "jumpy": bigint; "most": bigint; "wild": bigint; "cut": bigint; "wildest": bigint; "apart": bigint; "lead": bigint; "least_stake": bigint; "most_payout": bigint; }

    export interface Line { "height": bigint; "row": bigint; "pays": bigint[]; }

    export interface Place { "column": bigint; "row": bigint; "player": __gh_protocol.ContractAddress; }

    export interface Tap { "stake": bigint; "payout": bigint; "height": bigint; "waits": __gh_codegen.tapline$v0_1$Wait[]; }

    export type TaplineError = 1n | 2n | 3n | 4n | 5n | 6n | 7n | 8n | 9n | 10n | 11n | 12n | 13n | 14n | 15n | 16n | 17n | 18n | 19n;

    export interface Totals { "taps": bigint; "staked": bigint; "paid": bigint; "back": bigint; "held": bigint; "owed": bigint; "since": bigint; }

    export interface Wait { "stake": bigint; "payout": bigint; "least": bigint; "came": bigint; "is_above": boolean; }

    export interface CloseEvent extends __gh_client_contract.DecodedContractEvent<
      "CloseEvent",
      {  },
      { "column": bigint }
    > {}

    export type CloseEventFilter = globalThis.Record<string, never>;

    export interface LandEvent extends __gh_client_contract.DecodedContractEvent<
      "LandEvent",
      { "player": __gh_protocol.ContractAddress },
      { "column": bigint; "row": bigint; "stake": bigint; "payout": bigint }
    > {}

    export interface LandEventFilter {
      "player"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
    }

    export interface OpenEvent extends __gh_client_contract.DecodedContractEvent<
      "OpenEvent",
      {  },
      { "column": bigint }
    > {}

    export type OpenEventFilter = globalThis.Record<string, never>;

    export interface SettleEvent extends __gh_client_contract.DecodedContractEvent<
      "SettleEvent",
      { "player": __gh_protocol.ContractAddress },
      { "column": bigint; "row": bigint; "stake": bigint; "paid": bigint; "height": bigint; "counted": boolean }
    > {}

    export interface SettleEventFilter {
      "player"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
    }

    export interface TapEvent extends __gh_client_contract.DecodedContractEvent<
      "TapEvent",
      { "player": __gh_protocol.ContractAddress },
      { "column": bigint; "row": bigint; "stake": bigint; "height": bigint }
    > {}

    export interface TapEventFilter {
      "player"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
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

export namespace Tapline {

  export namespace v0_1 {

    export interface BoardArgs {
      column: bigint;
      columns: bigint;
      middle: bigint;
      rows: bigint;
    }
    export type BoardResult = __gh_codegen.tapline$v0_1$Line[];

    export type BookArgs = void;
    export type BookResult = __gh_codegen.tapline$v0_1$Book | null;

    export interface CloseArgs {
      column: bigint;
    }
    export type CloseResult = void;

    export type ConfigArgs = void;
    export type ConfigResult = __gh_codegen.tapline$v0_1$Config;

    export type FreeArgs = void;
    export type FreeResult = bigint;

    export interface FundArgs {
      amount: bigint;
    }
    export type FundResult = void;

    export interface InitializeArgs {
      owner: __gh_protocol.ContractAddress;
      token: __gh_protocol.ContractAddress;
      feed: __gh_protocol.ContractAddress;
      row: bigint;
      more: bigint;
      thin: bigint;
      likely: bigint;
      jumpy: bigint;
      most: bigint;
      wild: bigint;
      cut: bigint;
      wildest: bigint;
      apart: bigint;
      lead: bigint;
      leastStake: bigint;
      mostPayout: bigint;
    }
    export type InitializeResult = void;

    export type IsToldArgs = void;
    export type IsToldResult = boolean;

    export interface KeepArgs {
      book: __gh_codegen.tapline$v0_1$Book;
    }
    export type KeepResult = void;

    export interface LandArgs {
      taps: __gh_codegen.tapline$v0_1$Place[];
    }
    export type LandResult = void;

    export interface LimitArgs {
      most: bigint;
    }
    export type LimitResult = void;

    export type LimitedArgs = void;
    export type LimitedResult = bigint | null;

    export interface OpenArgs {
      column: bigint;
    }
    export type OpenResult = void;

    export type ReportArgs = void;
    export type ReportResult = void;

    export interface RoomArgs {
      column: bigint;
      isAbove: boolean;
    }
    export type RoomResult = bigint | null;

    export interface SettleArgs {
      column: bigint;
      row: bigint;
      player: __gh_protocol.ContractAddress;
    }
    export type SettleResult = void;

    export interface TapArgs {
      column: bigint;
      row: bigint;
      stake: bigint;
      least: bigint;
    }
    export type TapResult = void;

    export interface TapOfArgs {
      column: bigint;
      row: bigint;
      player: __gh_protocol.ContractAddress;
    }
    export type TapOfResult = __gh_codegen.tapline$v0_1$Tap | null;

    export type TotalsArgs = void;
    export type TotalsResult = __gh_codegen.tapline$v0_1$Totals;

    export interface WithdrawArgs {
      amount: bigint;
    }
    export type WithdrawResult = void;

    export type DeclaredException =
      {
        kind: "declared";
        name: "TaplineError";
        selector: 0x24166f923cdae47n;
        value: __gh_codegen.tapline$v0_1$TaplineError;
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
      name: __gh_s("Tapline"),
      vers: __gh_s("0.1.0"),
      throws: [
        { selector: 0x24166f923cdae47n, ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("tapline"), major: __gh_s("0.1"), module_path: __gh_s("tapline"), declared: __gh_s("TaplineError") }, args: [] } } },
      ],
      methods: [
        {
          name: __gh_s("board"),
          args: [
            { name: __gh_s("column"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("columns"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
            { name: __gh_s("middle"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("rows"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("tapline"), major: __gh_s("0.1"), module_path: __gh_s("tapline"), declared: __gh_s("Line") }, args: [] } }, max_len: 4294967295n } },
          effect: null,
        },
        {
          name: __gh_s("book"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("tapline"), major: __gh_s("0.1"), module_path: __gh_s("tapline"), declared: __gh_s("Book") }, args: [] } } },
          effect: null,
        },
        {
          name: __gh_s("close"),
          args: [
            { name: __gh_s("column"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("config"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("tapline"), major: __gh_s("0.1"), module_path: __gh_s("tapline"), declared: __gh_s("Config") }, args: [] } },
          effect: null,
        },
        {
          name: __gh_s("free"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.I128 },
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
            { name: __gh_s("owner"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
            { name: __gh_s("token"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
            { name: __gh_s("feed"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
            { name: __gh_s("row"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("more"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("thin"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("likely"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("jumpy"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("most"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("wild"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("cut"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("wildest"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("apart"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("lead"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("least_stake"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
            { name: __gh_s("most_payout"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("is_told"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Bool },
          effect: null,
        },
        {
          name: __gh_s("keep"),
          args: [
            { name: __gh_s("book"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("tapline"), major: __gh_s("0.1"), module_path: __gh_s("tapline"), declared: __gh_s("Book") }, args: [] } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("land"),
          args: [
            { name: __gh_s("taps"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("tapline"), major: __gh_s("0.1"), module_path: __gh_s("tapline"), declared: __gh_s("Place") }, args: [] } }, max_len: 4294967295n } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("limit"),
          args: [
            { name: __gh_s("most"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("limited"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          effect: null,
        },
        {
          name: __gh_s("open"),
          args: [
            { name: __gh_s("column"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("report"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("room"),
          args: [
            { name: __gh_s("column"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("is_above"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          effect: null,
        },
        {
          name: __gh_s("settle"),
          args: [
            { name: __gh_s("column"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("row"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("tap"),
          args: [
            { name: __gh_s("column"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("row"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("stake"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
            { name: __gh_s("least"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("tap_of"),
          args: [
            { name: __gh_s("column"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("row"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("tapline"), major: __gh_s("0.1"), module_path: __gh_s("tapline"), declared: __gh_s("Tap") }, args: [] } } },
          effect: null,
        },
        {
          name: __gh_s("totals"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("tapline"), major: __gh_s("0.1"), module_path: __gh_s("tapline"), declared: __gh_s("Totals") }, args: [] } },
          effect: null,
        },
        {
          name: __gh_s("withdraw"),
          args: [
            { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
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
        name: { crate_name: __gh_s("tapline"), major: __gh_s("0.1"), module_path: __gh_s("tapline"), declared: __gh_s("Book") },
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
        name: { crate_name: __gh_s("tapline"), major: __gh_s("0.1"), module_path: __gh_s("tapline"), declared: __gh_s("Config") },
        type_params: [],
        fields: [
          { name: __gh_s("owner"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("token"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("feed"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("row"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("more"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("thin"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("likely"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("jumpy"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("most"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("wild"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("cut"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("wildest"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("apart"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("lead"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("least_stake"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("most_payout"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("tapline"), major: __gh_s("0.1"), module_path: __gh_s("tapline"), declared: __gh_s("Line") },
        type_params: [],
        fields: [
          { name: __gh_s("height"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("row"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("pays"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U32 }, max_len: 4294967295n } } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("tapline"), major: __gh_s("0.1"), module_path: __gh_s("tapline"), declared: __gh_s("Place") },
        type_params: [],
        fields: [
          { name: __gh_s("column"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("row"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("tapline"), major: __gh_s("0.1"), module_path: __gh_s("tapline"), declared: __gh_s("Tap") },
        type_params: [],
        fields: [
          { name: __gh_s("stake"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("payout"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("height"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("waits"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("tapline"), major: __gh_s("0.1"), module_path: __gh_s("tapline"), declared: __gh_s("Wait") }, args: [] } }, max_len: 4294967295n } } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefEnum,
      enum_def: {
        name: { crate_name: __gh_s("tapline"), major: __gh_s("0.1"), module_path: __gh_s("tapline"), declared: __gh_s("TaplineError") },
        variants: [
          { name: __gh_s("AlreadyInitialized"), value: 1n },
          { name: __gh_s("NotOwner"), value: 2n },
          { name: __gh_s("BadAmount"), value: 3n },
          { name: __gh_s("Paused"), value: 4n },
          { name: __gh_s("ColumnClosed"), value: 5n },
          { name: __gh_s("ColumnAlreadyOpen"), value: 6n },
          { name: __gh_s("NotOnSale"), value: 7n },
          { name: __gh_s("TooMany"), value: 8n },
          { name: __gh_s("StakeTooSmall"), value: 9n },
          { name: __gh_s("StakeTooLarge"), value: 10n },
          { name: __gh_s("OddsMoved"), value: 11n },
          { name: __gh_s("BetTooLarge"), value: 12n },
          { name: __gh_s("NoTap"), value: 13n },
          { name: __gh_s("TooEarly"), value: 14n },
          { name: __gh_s("PoolTooSmall"), value: 15n },
          { name: __gh_s("LosingFast"), value: 16n },
          { name: __gh_s("NotAllowed"), value: 17n },
          { name: __gh_s("Stranger"), value: 18n },
          { name: __gh_s("WrongRecord"), value: 19n },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("tapline"), major: __gh_s("0.1"), module_path: __gh_s("tapline"), declared: __gh_s("Totals") },
        type_params: [],
        fields: [
          { name: __gh_s("taps"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("staked"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("paid"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("back"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("held"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("owed"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("since"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("tapline"), major: __gh_s("0.1"), module_path: __gh_s("tapline"), declared: __gh_s("Wait") },
        type_params: [],
        fields: [
          { name: __gh_s("stake"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("payout"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("least"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("came"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("is_above"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
        ],
      },
    },
  ],
  events: [
    {
      name: { crate_name: __gh_s("tapline"), major: __gh_s("0.1"), module_path: __gh_s("tapline"), declared: __gh_s("CloseEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("18fa849bcdf514f72b9cc6c1e4c443845810ea271c58fc1330eba5d775c473d9")),
      topics: [
      ],
      fields: [
        { name: __gh_s("column"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
      ],
    },
    {
      name: { crate_name: __gh_s("tapline"), major: __gh_s("0.1"), module_path: __gh_s("tapline"), declared: __gh_s("LandEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("4be5cd680ee50a9487f2b756115533e58873bb3d550fb8162e96d994e38c1719")),
      topics: [
        { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
      fields: [
        { name: __gh_s("column"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("row"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("stake"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
        { name: __gh_s("payout"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
      ],
    },
    {
      name: { crate_name: __gh_s("tapline"), major: __gh_s("0.1"), module_path: __gh_s("tapline"), declared: __gh_s("OpenEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("b914eaadcf85b01b7f1afe0a7de6e3678025d1bb1023a5cf20d04755e7736b4c")),
      topics: [
      ],
      fields: [
        { name: __gh_s("column"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
      ],
    },
    {
      name: { crate_name: __gh_s("tapline"), major: __gh_s("0.1"), module_path: __gh_s("tapline"), declared: __gh_s("SettleEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("6ced31070b3afc7f8e075515cb20675ccc90db2669c9c60bd53c1daac08d1a46")),
      topics: [
        { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
      fields: [
        { name: __gh_s("column"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("row"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("stake"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
        { name: __gh_s("paid"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
        { name: __gh_s("height"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("counted"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
      ],
    },
    {
      name: { crate_name: __gh_s("tapline"), major: __gh_s("0.1"), module_path: __gh_s("tapline"), declared: __gh_s("TapEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("fd1908e4ce9dc5ad1826195d16ea955a127e160507624fb26f31c97af2fee7e4")),
      topics: [
        { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
      fields: [
        { name: __gh_s("column"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("row"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("stake"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
        { name: __gh_s("height"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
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

export const Tapline = {
  v0_1: {
    board: __gh_client_contract.defineContractMethod<
      Tapline.v0_1.BoardArgs,
      Tapline.v0_1.BoardResult,
      Tapline.v0_1.DeclaredException
    >({
      interfaceName: "Tapline",
      interfaceVersion: "0.1.0",
      abiName: "board",
      publicName: "board",
      entrypoint: __gh_entrypoints.Tapline.v0_1.board,
      effect: spec.interfaces[1]!.methods[0]!.effect,
      args: [
        {
          abiName: "column",
          publicName: "column",
          type: spec.interfaces[1]!.methods[0]!.args[0]!.ty,
        },
        {
          abiName: "columns",
          publicName: "columns",
          type: spec.interfaces[1]!.methods[0]!.args[1]!.ty,
        },
        {
          abiName: "middle",
          publicName: "middle",
          type: spec.interfaces[1]!.methods[0]!.args[2]!.ty,
        },
        {
          abiName: "rows",
          publicName: "rows",
          type: spec.interfaces[1]!.methods[0]!.args[3]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[0]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    book: __gh_client_contract.defineContractMethod<
      Tapline.v0_1.BookArgs,
      Tapline.v0_1.BookResult,
      Tapline.v0_1.DeclaredException
    >({
      interfaceName: "Tapline",
      interfaceVersion: "0.1.0",
      abiName: "book",
      publicName: "book",
      entrypoint: __gh_entrypoints.Tapline.v0_1.book,
      effect: spec.interfaces[1]!.methods[1]!.effect,
      args: [
      ],
      returnType: spec.interfaces[1]!.methods[1]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    close: __gh_client_contract.defineContractMethod<
      Tapline.v0_1.CloseArgs,
      Tapline.v0_1.CloseResult,
      Tapline.v0_1.DeclaredException
    >({
      interfaceName: "Tapline",
      interfaceVersion: "0.1.0",
      abiName: "close",
      publicName: "close",
      entrypoint: __gh_entrypoints.Tapline.v0_1.close,
      effect: spec.interfaces[1]!.methods[2]!.effect,
      args: [
        {
          abiName: "column",
          publicName: "column",
          type: spec.interfaces[1]!.methods[2]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[2]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    config: __gh_client_contract.defineContractMethod<
      Tapline.v0_1.ConfigArgs,
      Tapline.v0_1.ConfigResult,
      Tapline.v0_1.DeclaredException
    >({
      interfaceName: "Tapline",
      interfaceVersion: "0.1.0",
      abiName: "config",
      publicName: "config",
      entrypoint: __gh_entrypoints.Tapline.v0_1.config,
      effect: spec.interfaces[1]!.methods[3]!.effect,
      args: [
      ],
      returnType: spec.interfaces[1]!.methods[3]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    free: __gh_client_contract.defineContractMethod<
      Tapline.v0_1.FreeArgs,
      Tapline.v0_1.FreeResult,
      Tapline.v0_1.DeclaredException
    >({
      interfaceName: "Tapline",
      interfaceVersion: "0.1.0",
      abiName: "free",
      publicName: "free",
      entrypoint: __gh_entrypoints.Tapline.v0_1.free,
      effect: spec.interfaces[1]!.methods[4]!.effect,
      args: [
      ],
      returnType: spec.interfaces[1]!.methods[4]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    fund: __gh_client_contract.defineContractMethod<
      Tapline.v0_1.FundArgs,
      Tapline.v0_1.FundResult,
      Tapline.v0_1.DeclaredException
    >({
      interfaceName: "Tapline",
      interfaceVersion: "0.1.0",
      abiName: "fund",
      publicName: "fund",
      entrypoint: __gh_entrypoints.Tapline.v0_1.fund,
      effect: spec.interfaces[1]!.methods[5]!.effect,
      args: [
        {
          abiName: "amount",
          publicName: "amount",
          type: spec.interfaces[1]!.methods[5]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[5]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    initialize: __gh_client_contract.defineContractMethod<
      Tapline.v0_1.InitializeArgs,
      Tapline.v0_1.InitializeResult,
      Tapline.v0_1.DeclaredException
    >({
      interfaceName: "Tapline",
      interfaceVersion: "0.1.0",
      abiName: "initialize",
      publicName: "initialize",
      entrypoint: __gh_entrypoints.Tapline.v0_1.initialize,
      effect: spec.interfaces[1]!.methods[6]!.effect,
      args: [
        {
          abiName: "owner",
          publicName: "owner",
          type: spec.interfaces[1]!.methods[6]!.args[0]!.ty,
        },
        {
          abiName: "token",
          publicName: "token",
          type: spec.interfaces[1]!.methods[6]!.args[1]!.ty,
        },
        {
          abiName: "feed",
          publicName: "feed",
          type: spec.interfaces[1]!.methods[6]!.args[2]!.ty,
        },
        {
          abiName: "row",
          publicName: "row",
          type: spec.interfaces[1]!.methods[6]!.args[3]!.ty,
        },
        {
          abiName: "more",
          publicName: "more",
          type: spec.interfaces[1]!.methods[6]!.args[4]!.ty,
        },
        {
          abiName: "thin",
          publicName: "thin",
          type: spec.interfaces[1]!.methods[6]!.args[5]!.ty,
        },
        {
          abiName: "likely",
          publicName: "likely",
          type: spec.interfaces[1]!.methods[6]!.args[6]!.ty,
        },
        {
          abiName: "jumpy",
          publicName: "jumpy",
          type: spec.interfaces[1]!.methods[6]!.args[7]!.ty,
        },
        {
          abiName: "most",
          publicName: "most",
          type: spec.interfaces[1]!.methods[6]!.args[8]!.ty,
        },
        {
          abiName: "wild",
          publicName: "wild",
          type: spec.interfaces[1]!.methods[6]!.args[9]!.ty,
        },
        {
          abiName: "cut",
          publicName: "cut",
          type: spec.interfaces[1]!.methods[6]!.args[10]!.ty,
        },
        {
          abiName: "wildest",
          publicName: "wildest",
          type: spec.interfaces[1]!.methods[6]!.args[11]!.ty,
        },
        {
          abiName: "apart",
          publicName: "apart",
          type: spec.interfaces[1]!.methods[6]!.args[12]!.ty,
        },
        {
          abiName: "lead",
          publicName: "lead",
          type: spec.interfaces[1]!.methods[6]!.args[13]!.ty,
        },
        {
          abiName: "least_stake",
          publicName: "leastStake",
          type: spec.interfaces[1]!.methods[6]!.args[14]!.ty,
        },
        {
          abiName: "most_payout",
          publicName: "mostPayout",
          type: spec.interfaces[1]!.methods[6]!.args[15]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[6]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    isTold: __gh_client_contract.defineContractMethod<
      Tapline.v0_1.IsToldArgs,
      Tapline.v0_1.IsToldResult,
      Tapline.v0_1.DeclaredException
    >({
      interfaceName: "Tapline",
      interfaceVersion: "0.1.0",
      abiName: "is_told",
      publicName: "isTold",
      entrypoint: __gh_entrypoints.Tapline.v0_1.isTold,
      effect: spec.interfaces[1]!.methods[7]!.effect,
      args: [
      ],
      returnType: spec.interfaces[1]!.methods[7]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    keep: __gh_client_contract.defineContractMethod<
      Tapline.v0_1.KeepArgs,
      Tapline.v0_1.KeepResult,
      Tapline.v0_1.DeclaredException
    >({
      interfaceName: "Tapline",
      interfaceVersion: "0.1.0",
      abiName: "keep",
      publicName: "keep",
      entrypoint: __gh_entrypoints.Tapline.v0_1.keep,
      effect: spec.interfaces[1]!.methods[8]!.effect,
      args: [
        {
          abiName: "book",
          publicName: "book",
          type: spec.interfaces[1]!.methods[8]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[8]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    land: __gh_client_contract.defineContractMethod<
      Tapline.v0_1.LandArgs,
      Tapline.v0_1.LandResult,
      Tapline.v0_1.DeclaredException
    >({
      interfaceName: "Tapline",
      interfaceVersion: "0.1.0",
      abiName: "land",
      publicName: "land",
      entrypoint: __gh_entrypoints.Tapline.v0_1.land,
      effect: spec.interfaces[1]!.methods[9]!.effect,
      args: [
        {
          abiName: "taps",
          publicName: "taps",
          type: spec.interfaces[1]!.methods[9]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[9]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    limit: __gh_client_contract.defineContractMethod<
      Tapline.v0_1.LimitArgs,
      Tapline.v0_1.LimitResult,
      Tapline.v0_1.DeclaredException
    >({
      interfaceName: "Tapline",
      interfaceVersion: "0.1.0",
      abiName: "limit",
      publicName: "limit",
      entrypoint: __gh_entrypoints.Tapline.v0_1.limit,
      effect: spec.interfaces[1]!.methods[10]!.effect,
      args: [
        {
          abiName: "most",
          publicName: "most",
          type: spec.interfaces[1]!.methods[10]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[10]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    limited: __gh_client_contract.defineContractMethod<
      Tapline.v0_1.LimitedArgs,
      Tapline.v0_1.LimitedResult,
      Tapline.v0_1.DeclaredException
    >({
      interfaceName: "Tapline",
      interfaceVersion: "0.1.0",
      abiName: "limited",
      publicName: "limited",
      entrypoint: __gh_entrypoints.Tapline.v0_1.limited,
      effect: spec.interfaces[1]!.methods[11]!.effect,
      args: [
      ],
      returnType: spec.interfaces[1]!.methods[11]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    open: __gh_client_contract.defineContractMethod<
      Tapline.v0_1.OpenArgs,
      Tapline.v0_1.OpenResult,
      Tapline.v0_1.DeclaredException
    >({
      interfaceName: "Tapline",
      interfaceVersion: "0.1.0",
      abiName: "open",
      publicName: "open",
      entrypoint: __gh_entrypoints.Tapline.v0_1.open,
      effect: spec.interfaces[1]!.methods[12]!.effect,
      args: [
        {
          abiName: "column",
          publicName: "column",
          type: spec.interfaces[1]!.methods[12]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[12]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    report: __gh_client_contract.defineContractMethod<
      Tapline.v0_1.ReportArgs,
      Tapline.v0_1.ReportResult,
      Tapline.v0_1.DeclaredException
    >({
      interfaceName: "Tapline",
      interfaceVersion: "0.1.0",
      abiName: "report",
      publicName: "report",
      entrypoint: __gh_entrypoints.Tapline.v0_1.report,
      effect: spec.interfaces[1]!.methods[13]!.effect,
      args: [
      ],
      returnType: spec.interfaces[1]!.methods[13]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    room: __gh_client_contract.defineContractMethod<
      Tapline.v0_1.RoomArgs,
      Tapline.v0_1.RoomResult,
      Tapline.v0_1.DeclaredException
    >({
      interfaceName: "Tapline",
      interfaceVersion: "0.1.0",
      abiName: "room",
      publicName: "room",
      entrypoint: __gh_entrypoints.Tapline.v0_1.room,
      effect: spec.interfaces[1]!.methods[14]!.effect,
      args: [
        {
          abiName: "column",
          publicName: "column",
          type: spec.interfaces[1]!.methods[14]!.args[0]!.ty,
        },
        {
          abiName: "is_above",
          publicName: "isAbove",
          type: spec.interfaces[1]!.methods[14]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[14]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    settle: __gh_client_contract.defineContractMethod<
      Tapline.v0_1.SettleArgs,
      Tapline.v0_1.SettleResult,
      Tapline.v0_1.DeclaredException
    >({
      interfaceName: "Tapline",
      interfaceVersion: "0.1.0",
      abiName: "settle",
      publicName: "settle",
      entrypoint: __gh_entrypoints.Tapline.v0_1.settle,
      effect: spec.interfaces[1]!.methods[15]!.effect,
      args: [
        {
          abiName: "column",
          publicName: "column",
          type: spec.interfaces[1]!.methods[15]!.args[0]!.ty,
        },
        {
          abiName: "row",
          publicName: "row",
          type: spec.interfaces[1]!.methods[15]!.args[1]!.ty,
        },
        {
          abiName: "player",
          publicName: "player",
          type: spec.interfaces[1]!.methods[15]!.args[2]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[15]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    tap: __gh_client_contract.defineContractMethod<
      Tapline.v0_1.TapArgs,
      Tapline.v0_1.TapResult,
      Tapline.v0_1.DeclaredException
    >({
      interfaceName: "Tapline",
      interfaceVersion: "0.1.0",
      abiName: "tap",
      publicName: "tap",
      entrypoint: __gh_entrypoints.Tapline.v0_1.tap,
      effect: spec.interfaces[1]!.methods[16]!.effect,
      args: [
        {
          abiName: "column",
          publicName: "column",
          type: spec.interfaces[1]!.methods[16]!.args[0]!.ty,
        },
        {
          abiName: "row",
          publicName: "row",
          type: spec.interfaces[1]!.methods[16]!.args[1]!.ty,
        },
        {
          abiName: "stake",
          publicName: "stake",
          type: spec.interfaces[1]!.methods[16]!.args[2]!.ty,
        },
        {
          abiName: "least",
          publicName: "least",
          type: spec.interfaces[1]!.methods[16]!.args[3]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[16]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    tapOf: __gh_client_contract.defineContractMethod<
      Tapline.v0_1.TapOfArgs,
      Tapline.v0_1.TapOfResult,
      Tapline.v0_1.DeclaredException
    >({
      interfaceName: "Tapline",
      interfaceVersion: "0.1.0",
      abiName: "tap_of",
      publicName: "tapOf",
      entrypoint: __gh_entrypoints.Tapline.v0_1.tapOf,
      effect: spec.interfaces[1]!.methods[17]!.effect,
      args: [
        {
          abiName: "column",
          publicName: "column",
          type: spec.interfaces[1]!.methods[17]!.args[0]!.ty,
        },
        {
          abiName: "row",
          publicName: "row",
          type: spec.interfaces[1]!.methods[17]!.args[1]!.ty,
        },
        {
          abiName: "player",
          publicName: "player",
          type: spec.interfaces[1]!.methods[17]!.args[2]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[17]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    totals: __gh_client_contract.defineContractMethod<
      Tapline.v0_1.TotalsArgs,
      Tapline.v0_1.TotalsResult,
      Tapline.v0_1.DeclaredException
    >({
      interfaceName: "Tapline",
      interfaceVersion: "0.1.0",
      abiName: "totals",
      publicName: "totals",
      entrypoint: __gh_entrypoints.Tapline.v0_1.totals,
      effect: spec.interfaces[1]!.methods[18]!.effect,
      args: [
      ],
      returnType: spec.interfaces[1]!.methods[18]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    withdraw: __gh_client_contract.defineContractMethod<
      Tapline.v0_1.WithdrawArgs,
      Tapline.v0_1.WithdrawResult,
      Tapline.v0_1.DeclaredException
    >({
      interfaceName: "Tapline",
      interfaceVersion: "0.1.0",
      abiName: "withdraw",
      publicName: "withdraw",
      entrypoint: __gh_entrypoints.Tapline.v0_1.withdraw,
      effect: spec.interfaces[1]!.methods[19]!.effect,
      args: [
        {
          abiName: "amount",
          publicName: "amount",
          type: spec.interfaces[1]!.methods[19]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[19]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export const tapline = {
  v0_1: {
    CloseEvent: __gh_client_contract.defineContractEvent<
      "CloseEvent",
      tapline.v0_1.CloseEvent["topics"],
      tapline.v0_1.CloseEvent["fields"],
      tapline.v0_1.CloseEventFilter
    >({
      name: "CloseEvent",
      signature: spec.events[0]!.signature,
      topics: [
      ],
      fields: [
        { name: "column", type: spec.events[0]!.fields[0]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    LandEvent: __gh_client_contract.defineContractEvent<
      "LandEvent",
      tapline.v0_1.LandEvent["topics"],
      tapline.v0_1.LandEvent["fields"],
      tapline.v0_1.LandEventFilter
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
        { name: "column", type: spec.events[1]!.fields[0]!.ty },
        { name: "row", type: spec.events[1]!.fields[1]!.ty },
        { name: "stake", type: spec.events[1]!.fields[2]!.ty },
        { name: "payout", type: spec.events[1]!.fields[3]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    OpenEvent: __gh_client_contract.defineContractEvent<
      "OpenEvent",
      tapline.v0_1.OpenEvent["topics"],
      tapline.v0_1.OpenEvent["fields"],
      tapline.v0_1.OpenEventFilter
    >({
      name: "OpenEvent",
      signature: spec.events[2]!.signature,
      topics: [
      ],
      fields: [
        { name: "column", type: spec.events[2]!.fields[0]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    SettleEvent: __gh_client_contract.defineContractEvent<
      "SettleEvent",
      tapline.v0_1.SettleEvent["topics"],
      tapline.v0_1.SettleEvent["fields"],
      tapline.v0_1.SettleEventFilter
    >({
      name: "SettleEvent",
      signature: spec.events[3]!.signature,
      topics: [
        {
          name: "player",
          type: spec.events[3]!.topics[0]!.ty,
          representation: "address",
        },
      ],
      fields: [
        { name: "column", type: spec.events[3]!.fields[0]!.ty },
        { name: "row", type: spec.events[3]!.fields[1]!.ty },
        { name: "stake", type: spec.events[3]!.fields[2]!.ty },
        { name: "paid", type: spec.events[3]!.fields[3]!.ty },
        { name: "height", type: spec.events[3]!.fields[4]!.ty },
        { name: "counted", type: spec.events[3]!.fields[5]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    TapEvent: __gh_client_contract.defineContractEvent<
      "TapEvent",
      tapline.v0_1.TapEvent["topics"],
      tapline.v0_1.TapEvent["fields"],
      tapline.v0_1.TapEventFilter
    >({
      name: "TapEvent",
      signature: spec.events[4]!.signature,
      topics: [
        {
          name: "player",
          type: spec.events[4]!.topics[0]!.ty,
          representation: "address",
        },
      ],
      fields: [
        { name: "column", type: spec.events[4]!.fields[0]!.ty },
        { name: "row", type: spec.events[4]!.fields[1]!.ty },
        { name: "stake", type: spec.events[4]!.fields[2]!.ty },
        { name: "height", type: spec.events[4]!.fields[3]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    TaplineError: {
      "AlreadyInitialized": 1n,
      "NotOwner": 2n,
      "BadAmount": 3n,
      "Paused": 4n,
      "ColumnClosed": 5n,
      "ColumnAlreadyOpen": 6n,
      "NotOnSale": 7n,
      "TooMany": 8n,
      "StakeTooSmall": 9n,
      "StakeTooLarge": 10n,
      "OddsMoved": 11n,
      "BetTooLarge": 12n,
      "NoTap": 13n,
      "TooEarly": 14n,
      "PoolTooSmall": 15n,
      "LosingFast": 16n,
      "NotAllowed": 17n,
      "Stranger": 18n,
      "WrongRecord": 19n,
    },
  },
} as const;

export type FlybyAppEvent = tapline.v0_1.CloseEvent | tapline.v0_1.LandEvent | tapline.v0_1.OpenEvent | tapline.v0_1.SettleEvent | tapline.v0_1.TapEvent;

export function decodeEvent(__gh_event: { topics: globalThis.Uint8Array[]; data: globalThis.Uint8Array }): FlybyAppEvent | null {
  return tapline.v0_1.CloseEvent.decode(__gh_event) ?? tapline.v0_1.LandEvent.decode(__gh_event) ?? tapline.v0_1.OpenEvent.decode(__gh_event) ?? tapline.v0_1.SettleEvent.decode(__gh_event) ?? tapline.v0_1.TapEvent.decode(__gh_event);
}

// The types the namespaces above refer to, under names no declaration can capture.
export namespace __gh_codegen {
  export type flyby_engine$v0_1$StellarAddress = flyby_engine.v0_1.StellarAddress;
  export type tapline$v0_1$Book = tapline.v0_1.Book;
  export type tapline$v0_1$Config = tapline.v0_1.Config;
  export type tapline$v0_1$Line = tapline.v0_1.Line;
  export type tapline$v0_1$Place = tapline.v0_1.Place;
  export type tapline$v0_1$Tap = tapline.v0_1.Tap;
  export type tapline$v0_1$TaplineError = tapline.v0_1.TaplineError;
  export type tapline$v0_1$Totals = tapline.v0_1.Totals;
  export type tapline$v0_1$Wait = tapline.v0_1.Wait;
}
