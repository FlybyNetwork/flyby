// Generated from tapline.rv32a - Tapline interface v0.1.0
// DO NOT EDIT. Re-run codegen to update.

import * as __gh_protocol from "@thruputchain/protocol";
import * as __gh_protocol_utils from "@thruputchain/protocol/utils";
import * as __gh_contract_spec from "@thruputchain/contract-spec";
import * as __gh_client_contract from "@thruputchain/client/contract";

const __gh_s = __gh_contract_spec.contractSpecString;

const __gh_entrypoints = {
  Tapline: {
    v0_1: {
      board: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("785065468a1a16f0")),
      close: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("72d513776671f789")),
      config: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("caa4f2fbf9e4250d")),
      free: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("6d0fc166becc075c")),
      fund: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("fc69204fd78e8c93")),
      initialize: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("2f25a6a48d297763")),
      open: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("2b1a0e217a4995ee")),
      room: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("e79a814fb20f5075")),
      settle: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("9c1dc3fce1da8067")),
      tap: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("f126e30446fb3687")),
      tapOf: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("1caab249e78e103a")),
      withdraw: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("ee873d03fdfacbc7")),
    },
  },
} as const;

export namespace tapline {

  export namespace v0_1 {

    export interface Config { "owner": __gh_protocol.ContractAddress; "token": __gh_protocol.ContractAddress; "feed": __gh_protocol.ContractAddress; "row": bigint; "more": bigint; "lead": bigint; "least_stake": bigint; }

    export interface Tap { "stake": bigint; "payout": bigint; }

    export type TaplineError = 1n | 2n | 3n | 4n | 5n | 6n | 7n | 8n | 9n | 10n | 11n | 12n | 13n | 14n | 15n | 16n;

    export interface CloseEvent extends __gh_client_contract.DecodedContractEvent<
      "CloseEvent",
      {  },
      { "column": bigint }
    > {}

    export type CloseEventFilter = globalThis.Record<string, never>;

    export interface OpenEvent extends __gh_client_contract.DecodedContractEvent<
      "OpenEvent",
      {  },
      { "column": bigint }
    > {}

    export type OpenEventFilter = globalThis.Record<string, never>;

    export interface SettleEvent extends __gh_client_contract.DecodedContractEvent<
      "SettleEvent",
      { "player": __gh_protocol.ContractAddress },
      { "column": bigint; "row": bigint; "stake": bigint; "paid": bigint }
    > {}

    export interface SettleEventFilter {
      "player"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
    }

    export interface TapEvent extends __gh_client_contract.DecodedContractEvent<
      "TapEvent",
      { "player": __gh_protocol.ContractAddress },
      { "column": bigint; "row": bigint; "stake": bigint; "payout": bigint }
    > {}

    export interface TapEventFilter {
      "player"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
    }
  }
}

export namespace Tapline {

  export namespace v0_1 {

    export interface BoardArgs {
      column: bigint;
      columns: bigint;
      row: bigint;
      rows: bigint;
    }
    export type BoardResult = bigint[];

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
      lead: bigint;
      leastStake: bigint;
    }
    export type InitializeResult = void;

    export interface OpenArgs {
      column: bigint;
    }
    export type OpenResult = void;

    export interface RoomArgs {
      column: bigint;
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
            { name: __gh_s("row"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("rows"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U32 }, max_len: 4294967295n } },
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
            { name: __gh_s("lead"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("least_stake"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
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
          name: __gh_s("room"),
          args: [
            { name: __gh_s("column"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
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
          { name: __gh_s("lead"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("least_stake"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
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
          { name: __gh_s("OddsMoved"), value: 8n },
          { name: __gh_s("StakeTooSmall"), value: 9n },
          { name: __gh_s("StakeTooLarge"), value: 10n },
          { name: __gh_s("ColumnFull"), value: 11n },
          { name: __gh_s("AlreadyTapped"), value: 12n },
          { name: __gh_s("NoTap"), value: 13n },
          { name: __gh_s("TooEarly"), value: 14n },
          { name: __gh_s("PoolTooSmall"), value: 15n },
          { name: __gh_s("LosingFast"), value: 16n },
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
        { name: __gh_s("payout"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
      ],
    },
  ],
};

const __gh_codecs = __gh_client_contract.createContractCodecContext(spec.type_defs);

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
      effect: spec.interfaces[0]!.methods[0]!.effect,
      args: [
        {
          abiName: "column",
          publicName: "column",
          type: spec.interfaces[0]!.methods[0]!.args[0]!.ty,
        },
        {
          abiName: "columns",
          publicName: "columns",
          type: spec.interfaces[0]!.methods[0]!.args[1]!.ty,
        },
        {
          abiName: "row",
          publicName: "row",
          type: spec.interfaces[0]!.methods[0]!.args[2]!.ty,
        },
        {
          abiName: "rows",
          publicName: "rows",
          type: spec.interfaces[0]!.methods[0]!.args[3]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[0]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[0]!.throws[0]!.ty,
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
      effect: spec.interfaces[0]!.methods[1]!.effect,
      args: [
        {
          abiName: "column",
          publicName: "column",
          type: spec.interfaces[0]!.methods[1]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[1]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[0]!.throws[0]!.ty,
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
      effect: spec.interfaces[0]!.methods[2]!.effect,
      args: [
      ],
      returnType: spec.interfaces[0]!.methods[2]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[0]!.throws[0]!.ty,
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
      effect: spec.interfaces[0]!.methods[3]!.effect,
      args: [
      ],
      returnType: spec.interfaces[0]!.methods[3]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[0]!.throws[0]!.ty,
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
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[0]!.throws[0]!.ty,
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
      effect: spec.interfaces[0]!.methods[5]!.effect,
      args: [
        {
          abiName: "owner",
          publicName: "owner",
          type: spec.interfaces[0]!.methods[5]!.args[0]!.ty,
        },
        {
          abiName: "token",
          publicName: "token",
          type: spec.interfaces[0]!.methods[5]!.args[1]!.ty,
        },
        {
          abiName: "feed",
          publicName: "feed",
          type: spec.interfaces[0]!.methods[5]!.args[2]!.ty,
        },
        {
          abiName: "row",
          publicName: "row",
          type: spec.interfaces[0]!.methods[5]!.args[3]!.ty,
        },
        {
          abiName: "more",
          publicName: "more",
          type: spec.interfaces[0]!.methods[5]!.args[4]!.ty,
        },
        {
          abiName: "lead",
          publicName: "lead",
          type: spec.interfaces[0]!.methods[5]!.args[5]!.ty,
        },
        {
          abiName: "least_stake",
          publicName: "leastStake",
          type: spec.interfaces[0]!.methods[5]!.args[6]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[5]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[0]!.throws[0]!.ty,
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
      effect: spec.interfaces[0]!.methods[6]!.effect,
      args: [
        {
          abiName: "column",
          publicName: "column",
          type: spec.interfaces[0]!.methods[6]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[6]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[0]!.throws[0]!.ty,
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
      effect: spec.interfaces[0]!.methods[7]!.effect,
      args: [
        {
          abiName: "column",
          publicName: "column",
          type: spec.interfaces[0]!.methods[7]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[7]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[0]!.throws[0]!.ty,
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
      effect: spec.interfaces[0]!.methods[8]!.effect,
      args: [
        {
          abiName: "column",
          publicName: "column",
          type: spec.interfaces[0]!.methods[8]!.args[0]!.ty,
        },
        {
          abiName: "row",
          publicName: "row",
          type: spec.interfaces[0]!.methods[8]!.args[1]!.ty,
        },
        {
          abiName: "player",
          publicName: "player",
          type: spec.interfaces[0]!.methods[8]!.args[2]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[8]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[0]!.throws[0]!.ty,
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
      effect: spec.interfaces[0]!.methods[9]!.effect,
      args: [
        {
          abiName: "column",
          publicName: "column",
          type: spec.interfaces[0]!.methods[9]!.args[0]!.ty,
        },
        {
          abiName: "row",
          publicName: "row",
          type: spec.interfaces[0]!.methods[9]!.args[1]!.ty,
        },
        {
          abiName: "stake",
          publicName: "stake",
          type: spec.interfaces[0]!.methods[9]!.args[2]!.ty,
        },
        {
          abiName: "least",
          publicName: "least",
          type: spec.interfaces[0]!.methods[9]!.args[3]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[9]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[0]!.throws[0]!.ty,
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
      effect: spec.interfaces[0]!.methods[10]!.effect,
      args: [
        {
          abiName: "column",
          publicName: "column",
          type: spec.interfaces[0]!.methods[10]!.args[0]!.ty,
        },
        {
          abiName: "row",
          publicName: "row",
          type: spec.interfaces[0]!.methods[10]!.args[1]!.ty,
        },
        {
          abiName: "player",
          publicName: "player",
          type: spec.interfaces[0]!.methods[10]!.args[2]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[10]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[0]!.throws[0]!.ty,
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
      effect: spec.interfaces[0]!.methods[11]!.effect,
      args: [
        {
          abiName: "amount",
          publicName: "amount",
          type: spec.interfaces[0]!.methods[11]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[11]!.return_type,
      throws: [
        {
          selector: 0x24166f923cdae47n,
          name: "TaplineError",
          type: spec.interfaces[0]!.throws[0]!.ty,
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
    OpenEvent: __gh_client_contract.defineContractEvent<
      "OpenEvent",
      tapline.v0_1.OpenEvent["topics"],
      tapline.v0_1.OpenEvent["fields"],
      tapline.v0_1.OpenEventFilter
    >({
      name: "OpenEvent",
      signature: spec.events[1]!.signature,
      topics: [
      ],
      fields: [
        { name: "column", type: spec.events[1]!.fields[0]!.ty },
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
      signature: spec.events[2]!.signature,
      topics: [
        {
          name: "player",
          type: spec.events[2]!.topics[0]!.ty,
          representation: "address",
        },
      ],
      fields: [
        { name: "column", type: spec.events[2]!.fields[0]!.ty },
        { name: "row", type: spec.events[2]!.fields[1]!.ty },
        { name: "stake", type: spec.events[2]!.fields[2]!.ty },
        { name: "paid", type: spec.events[2]!.fields[3]!.ty },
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
        { name: "payout", type: spec.events[3]!.fields[3]!.ty },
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
      "OddsMoved": 8n,
      "StakeTooSmall": 9n,
      "StakeTooLarge": 10n,
      "ColumnFull": 11n,
      "AlreadyTapped": 12n,
      "NoTap": 13n,
      "TooEarly": 14n,
      "PoolTooSmall": 15n,
      "LosingFast": 16n,
    },
  },
} as const;

export type TaplineEvent = tapline.v0_1.CloseEvent | tapline.v0_1.OpenEvent | tapline.v0_1.SettleEvent | tapline.v0_1.TapEvent;

export function decodeEvent(__gh_event: { topics: globalThis.Uint8Array[]; data: globalThis.Uint8Array }): TaplineEvent | null {
  return tapline.v0_1.CloseEvent.decode(__gh_event) ?? tapline.v0_1.OpenEvent.decode(__gh_event) ?? tapline.v0_1.SettleEvent.decode(__gh_event) ?? tapline.v0_1.TapEvent.decode(__gh_event);
}

// The types the namespaces above refer to, under names no declaration can capture.
export namespace __gh_codegen {
  export type tapline$v0_1$Config = tapline.v0_1.Config;
  export type tapline$v0_1$Tap = tapline.v0_1.Tap;
  export type tapline$v0_1$TaplineError = tapline.v0_1.TaplineError;
}
