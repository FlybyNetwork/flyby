// Generated from auction.rv32a - Auction interface v0.1.0
// Generated from auction.rv32a - FlybyApp interface v0.1.0
// Generated from auction.rv32a - FlybyTick interface v0.1.0
// DO NOT EDIT. Re-run codegen to update.

import * as __gh_protocol from "@thruputchain/protocol";
import * as __gh_protocol_utils from "@thruputchain/protocol/utils";
import * as __gh_contract_spec from "@thruputchain/contract-spec";
import * as __gh_client_contract from "@thruputchain/client/contract";

const __gh_s = __gh_contract_spec.contractSpecString;

const __gh_entrypoints = {
  Auction: {
    v0_1: {
      bid: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("d12259ea3dcbb732")),
      bidOf: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("1399a6e9037c304d")),
      bidders: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("8dd3967e67d9b9e0")),
      initialize: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("672bb0d15692b93e")),
      open: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("3deef53db922e450")),
      openAll: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("80b94a873b0a761f")),
      readWith: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("53b4b9bf222a7042")),
      reader: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("31f5e196157545a2")),
      sale: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("4c735698272dab1c")),
      settle: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("26244ba7ef5de0be")),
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

export namespace auction {

  export namespace v0_1 {

    export type AuctionError = 1n | 2n | 3n | 4n | 5n | 6n | 7n | 8n | 9n | 10n | 11n;

    export interface Best { "bidder": __gh_protocol.ContractAddress; "buyer": __gh_codegen.flyby_engine$v0_1$StellarAddress; "amount": bigint; "at": bigint; }

    export interface Bid { "seal": __gh_client_contract.FixedBytes<32>; "buyer": __gh_codegen.flyby_engine$v0_1$StellarAddress; "at": bigint; "copy": globalThis.Uint8Array; }

    export interface Config { "port": __gh_protocol.ContractAddress; "home": __gh_codegen.flyby_engine$v0_1$StellarAddress; "tasks": __gh_protocol.ContractAddress; "token": __gh_protocol.ContractAddress; }

    export interface Opened { "bidder": __gh_protocol.ContractAddress; "amount": bigint; "salt": __gh_client_contract.FixedBytes<32>; }

    export interface Reader { "key": __gh_client_contract.FixedBytes<32>; "at": bigint; "since": bigint; }

    export interface Sale { "seller": __gh_codegen.flyby_engine$v0_1$StellarAddress; "least": bigint; "top": bigint; "ends": bigint; "closes": bigint; "best": __gh_codegen.auction$v0_1$Best | null; "kept": bigint; "stalls": bigint; "over": boolean; "is_off": boolean; }

    export interface BidEvent extends __gh_client_contract.DecodedContractEvent<
      "BidEvent",
      { "auction": bigint },
      { "bidder": __gh_protocol.ContractAddress; "seal": __gh_client_contract.FixedBytes<32>; "copy": globalThis.Uint8Array }
    > {}

    export interface BidEventFilter {
      "auction"?: __gh_client_contract.ContractEventFilterValue<bigint>;
    }

    export interface OpenEvent extends __gh_client_contract.DecodedContractEvent<
      "OpenEvent",
      { "auction": bigint },
      { "bidder": __gh_protocol.ContractAddress; "amount": bigint }
    > {}

    export interface OpenEventFilter {
      "auction"?: __gh_client_contract.ContractEventFilterValue<bigint>;
    }

    export interface OverEvent extends __gh_client_contract.DecodedContractEvent<
      "OverEvent",
      { "auction": bigint },
      { "best": __gh_codegen.auction$v0_1$Best | null }
    > {}

    export interface OverEventFilter {
      "auction"?: __gh_client_contract.ContractEventFilterValue<bigint>;
    }

    export interface RefuseEvent extends __gh_client_contract.DecodedContractEvent<
      "RefuseEvent",
      { "auction": bigint },
      { "bidder": __gh_protocol.ContractAddress; "kept": bigint }
    > {}

    export interface RefuseEventFilter {
      "auction"?: __gh_client_contract.ContractEventFilterValue<bigint>;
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

export namespace Auction {

  export namespace v0_1 {

    export interface BidArgs {
      auction: bigint;
      seal: __gh_client_contract.FixedBytes<32>;
      copy: globalThis.Uint8Array;
      buyer: __gh_codegen.flyby_engine$v0_1$StellarAddress;
    }
    export type BidResult = void;

    export interface BidOfArgs {
      auction: bigint;
      bidder: __gh_protocol.ContractAddress;
    }
    export type BidOfResult = __gh_codegen.auction$v0_1$Bid | null;

    export interface BiddersArgs {
      auction: bigint;
      page: bigint;
    }
    export type BiddersResult = __gh_protocol.ContractAddress[];

    export interface InitializeArgs {
      config: __gh_codegen.auction$v0_1$Config;
    }
    export type InitializeResult = void;

    export interface OpenArgs {
      auction: bigint;
      bidder: __gh_protocol.ContractAddress;
      amount: bigint;
      salt: __gh_client_contract.FixedBytes<32>;
    }
    export type OpenResult = void;

    export interface OpenAllArgs {
      auction: bigint;
      bids: __gh_codegen.auction$v0_1$Opened[];
    }
    export type OpenAllResult = void;

    export interface ReadWithArgs {
      key: __gh_client_contract.FixedBytes<32>;
      here: boolean;
    }
    export type ReadWithResult = void;

    export type ReaderArgs = void;
    export type ReaderResult = __gh_codegen.auction$v0_1$Reader | null;

    export interface SaleArgs {
      auction: bigint;
    }
    export type SaleResult = __gh_codegen.auction$v0_1$Sale | null;

    export interface SettleArgs {
      auction: bigint;
    }
    export type SettleResult = void;

    export type DeclaredException =
      {
        kind: "declared";
        name: "AuctionError";
        selector: 0x4ee6f5a6bf67f86dn;
        value: __gh_codegen.auction$v0_1$AuctionError;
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
      name: __gh_s("Auction"),
      vers: __gh_s("0.1.0"),
      throws: [
        { selector: 0x4ee6f5a6bf67f86dn, ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("auction"), major: __gh_s("0.1"), module_path: __gh_s("auction"), declared: __gh_s("AuctionError") }, args: [] } } },
      ],
      methods: [
        {
          name: __gh_s("bid"),
          args: [
            { name: __gh_s("auction"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("seal"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
            { name: __gh_s("copy"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, max_len: 96n } } },
            { name: __gh_s("buyer"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("bid_of"),
          args: [
            { name: __gh_s("auction"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("bidder"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("auction"), major: __gh_s("0.1"), module_path: __gh_s("auction"), declared: __gh_s("Bid") }, args: [] } } },
          effect: null,
        },
        {
          name: __gh_s("bidders"),
          args: [
            { name: __gh_s("auction"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("page"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Address }, max_len: 4294967295n } },
          effect: null,
        },
        {
          name: __gh_s("initialize"),
          args: [
            { name: __gh_s("config"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("auction"), major: __gh_s("0.1"), module_path: __gh_s("auction"), declared: __gh_s("Config") }, args: [] } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("open"),
          args: [
            { name: __gh_s("auction"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("bidder"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
            { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
            { name: __gh_s("salt"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("open_all"),
          args: [
            { name: __gh_s("auction"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("bids"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("auction"), major: __gh_s("0.1"), module_path: __gh_s("auction"), declared: __gh_s("Opened") }, args: [] } }, max_len: 4294967295n } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("read_with"),
          args: [
            { name: __gh_s("key"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
            { name: __gh_s("here"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("reader"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("auction"), major: __gh_s("0.1"), module_path: __gh_s("auction"), declared: __gh_s("Reader") }, args: [] } } },
          effect: null,
        },
        {
          name: __gh_s("sale"),
          args: [
            { name: __gh_s("auction"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("auction"), major: __gh_s("0.1"), module_path: __gh_s("auction"), declared: __gh_s("Sale") }, args: [] } } },
          effect: null,
        },
        {
          name: __gh_s("settle"),
          args: [
            { name: __gh_s("auction"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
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
        name: { crate_name: __gh_s("auction"), major: __gh_s("0.1"), module_path: __gh_s("auction"), declared: __gh_s("AuctionError") },
        variants: [
          { name: __gh_s("AlreadyInitialized"), value: 1n },
          { name: __gh_s("NotAllowed"), value: 2n },
          { name: __gh_s("Stranger"), value: 3n },
          { name: __gh_s("NotHere"), value: 4n },
          { name: __gh_s("BadState"), value: 5n },
          { name: __gh_s("WrongTime"), value: 6n },
          { name: __gh_s("AlreadyBid"), value: 7n },
          { name: __gh_s("NoBid"), value: 8n },
          { name: __gh_s("WrongSeal"), value: 9n },
          { name: __gh_s("BadAmount"), value: 10n },
          { name: __gh_s("Full"), value: 11n },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("auction"), major: __gh_s("0.1"), module_path: __gh_s("auction"), declared: __gh_s("Best") },
        type_params: [],
        fields: [
          { name: __gh_s("bidder"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("buyer"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
          { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("at"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("auction"), major: __gh_s("0.1"), module_path: __gh_s("auction"), declared: __gh_s("Bid") },
        type_params: [],
        fields: [
          { name: __gh_s("seal"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
          { name: __gh_s("buyer"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
          { name: __gh_s("at"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("copy"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, max_len: 96n } } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("auction"), major: __gh_s("0.1"), module_path: __gh_s("auction"), declared: __gh_s("Config") },
        type_params: [],
        fields: [
          { name: __gh_s("port"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("home"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
          { name: __gh_s("tasks"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("token"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("auction"), major: __gh_s("0.1"), module_path: __gh_s("auction"), declared: __gh_s("Opened") },
        type_params: [],
        fields: [
          { name: __gh_s("bidder"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("salt"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("auction"), major: __gh_s("0.1"), module_path: __gh_s("auction"), declared: __gh_s("Reader") },
        type_params: [],
        fields: [
          { name: __gh_s("key"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
          { name: __gh_s("at"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("since"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("auction"), major: __gh_s("0.1"), module_path: __gh_s("auction"), declared: __gh_s("Sale") },
        type_params: [],
        fields: [
          { name: __gh_s("seller"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
          { name: __gh_s("least"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("top"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("ends"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("closes"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("best"), ty: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("auction"), major: __gh_s("0.1"), module_path: __gh_s("auction"), declared: __gh_s("Best") }, args: [] } } } },
          { name: __gh_s("kept"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("stalls"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("over"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
          { name: __gh_s("is_off"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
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
      name: { crate_name: __gh_s("auction"), major: __gh_s("0.1"), module_path: __gh_s("auction"), declared: __gh_s("BidEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("d176221ffbcd8d48aef0345169cf83ae6c735ecdfe1631daf493396ea7d1a2bf")),
      topics: [
        { name: __gh_s("auction"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
      ],
      fields: [
        { name: __gh_s("bidder"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
        { name: __gh_s("seal"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
        { name: __gh_s("copy"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, max_len: 96n } } },
      ],
    },
    {
      name: { crate_name: __gh_s("auction"), major: __gh_s("0.1"), module_path: __gh_s("auction"), declared: __gh_s("OpenEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("2aa956d1674fc36366678505425c011d32f06b73b4e0e181b765402bd1df2d53")),
      topics: [
        { name: __gh_s("auction"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
      ],
      fields: [
        { name: __gh_s("bidder"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
        { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
      ],
    },
    {
      name: { crate_name: __gh_s("auction"), major: __gh_s("0.1"), module_path: __gh_s("auction"), declared: __gh_s("OverEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("e3e9eaace5cc09f24afe185bcc330a5bc183df725eb9c5843011c94990510467")),
      topics: [
        { name: __gh_s("auction"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
      ],
      fields: [
        { name: __gh_s("best"), ty: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("auction"), major: __gh_s("0.1"), module_path: __gh_s("auction"), declared: __gh_s("Best") }, args: [] } } } },
      ],
    },
    {
      name: { crate_name: __gh_s("auction"), major: __gh_s("0.1"), module_path: __gh_s("auction"), declared: __gh_s("RefuseEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("6988135f60194bb4635773fcf3c4c4c55456b7d1a7e6edefc1c9000f95b18606")),
      topics: [
        { name: __gh_s("auction"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
      ],
      fields: [
        { name: __gh_s("bidder"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
        { name: __gh_s("kept"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
      ],
    },
  ],
};

const __gh_codecs = __gh_client_contract.createContractCodecContext(spec.type_defs);

export const Auction = {
  v0_1: {
    bid: __gh_client_contract.defineContractMethod<
      Auction.v0_1.BidArgs,
      Auction.v0_1.BidResult,
      Auction.v0_1.DeclaredException
    >({
      interfaceName: "Auction",
      interfaceVersion: "0.1.0",
      abiName: "bid",
      publicName: "bid",
      entrypoint: __gh_entrypoints.Auction.v0_1.bid,
      effect: spec.interfaces[0]!.methods[0]!.effect,
      args: [
        {
          abiName: "auction",
          publicName: "auction",
          type: spec.interfaces[0]!.methods[0]!.args[0]!.ty,
        },
        {
          abiName: "seal",
          publicName: "seal",
          type: spec.interfaces[0]!.methods[0]!.args[1]!.ty,
        },
        {
          abiName: "copy",
          publicName: "copy",
          type: spec.interfaces[0]!.methods[0]!.args[2]!.ty,
        },
        {
          abiName: "buyer",
          publicName: "buyer",
          type: spec.interfaces[0]!.methods[0]!.args[3]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[0]!.return_type,
      throws: [
        {
          selector: 0x4ee6f5a6bf67f86dn,
          name: "AuctionError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    bidOf: __gh_client_contract.defineContractMethod<
      Auction.v0_1.BidOfArgs,
      Auction.v0_1.BidOfResult,
      Auction.v0_1.DeclaredException
    >({
      interfaceName: "Auction",
      interfaceVersion: "0.1.0",
      abiName: "bid_of",
      publicName: "bidOf",
      entrypoint: __gh_entrypoints.Auction.v0_1.bidOf,
      effect: spec.interfaces[0]!.methods[1]!.effect,
      args: [
        {
          abiName: "auction",
          publicName: "auction",
          type: spec.interfaces[0]!.methods[1]!.args[0]!.ty,
        },
        {
          abiName: "bidder",
          publicName: "bidder",
          type: spec.interfaces[0]!.methods[1]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[1]!.return_type,
      throws: [
        {
          selector: 0x4ee6f5a6bf67f86dn,
          name: "AuctionError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    bidders: __gh_client_contract.defineContractMethod<
      Auction.v0_1.BiddersArgs,
      Auction.v0_1.BiddersResult,
      Auction.v0_1.DeclaredException
    >({
      interfaceName: "Auction",
      interfaceVersion: "0.1.0",
      abiName: "bidders",
      publicName: "bidders",
      entrypoint: __gh_entrypoints.Auction.v0_1.bidders,
      effect: spec.interfaces[0]!.methods[2]!.effect,
      args: [
        {
          abiName: "auction",
          publicName: "auction",
          type: spec.interfaces[0]!.methods[2]!.args[0]!.ty,
        },
        {
          abiName: "page",
          publicName: "page",
          type: spec.interfaces[0]!.methods[2]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[2]!.return_type,
      throws: [
        {
          selector: 0x4ee6f5a6bf67f86dn,
          name: "AuctionError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    initialize: __gh_client_contract.defineContractMethod<
      Auction.v0_1.InitializeArgs,
      Auction.v0_1.InitializeResult,
      Auction.v0_1.DeclaredException
    >({
      interfaceName: "Auction",
      interfaceVersion: "0.1.0",
      abiName: "initialize",
      publicName: "initialize",
      entrypoint: __gh_entrypoints.Auction.v0_1.initialize,
      effect: spec.interfaces[0]!.methods[3]!.effect,
      args: [
        {
          abiName: "config",
          publicName: "config",
          type: spec.interfaces[0]!.methods[3]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[3]!.return_type,
      throws: [
        {
          selector: 0x4ee6f5a6bf67f86dn,
          name: "AuctionError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    open: __gh_client_contract.defineContractMethod<
      Auction.v0_1.OpenArgs,
      Auction.v0_1.OpenResult,
      Auction.v0_1.DeclaredException
    >({
      interfaceName: "Auction",
      interfaceVersion: "0.1.0",
      abiName: "open",
      publicName: "open",
      entrypoint: __gh_entrypoints.Auction.v0_1.open,
      effect: spec.interfaces[0]!.methods[4]!.effect,
      args: [
        {
          abiName: "auction",
          publicName: "auction",
          type: spec.interfaces[0]!.methods[4]!.args[0]!.ty,
        },
        {
          abiName: "bidder",
          publicName: "bidder",
          type: spec.interfaces[0]!.methods[4]!.args[1]!.ty,
        },
        {
          abiName: "amount",
          publicName: "amount",
          type: spec.interfaces[0]!.methods[4]!.args[2]!.ty,
        },
        {
          abiName: "salt",
          publicName: "salt",
          type: spec.interfaces[0]!.methods[4]!.args[3]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[4]!.return_type,
      throws: [
        {
          selector: 0x4ee6f5a6bf67f86dn,
          name: "AuctionError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    openAll: __gh_client_contract.defineContractMethod<
      Auction.v0_1.OpenAllArgs,
      Auction.v0_1.OpenAllResult,
      Auction.v0_1.DeclaredException
    >({
      interfaceName: "Auction",
      interfaceVersion: "0.1.0",
      abiName: "open_all",
      publicName: "openAll",
      entrypoint: __gh_entrypoints.Auction.v0_1.openAll,
      effect: spec.interfaces[0]!.methods[5]!.effect,
      args: [
        {
          abiName: "auction",
          publicName: "auction",
          type: spec.interfaces[0]!.methods[5]!.args[0]!.ty,
        },
        {
          abiName: "bids",
          publicName: "bids",
          type: spec.interfaces[0]!.methods[5]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[5]!.return_type,
      throws: [
        {
          selector: 0x4ee6f5a6bf67f86dn,
          name: "AuctionError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    readWith: __gh_client_contract.defineContractMethod<
      Auction.v0_1.ReadWithArgs,
      Auction.v0_1.ReadWithResult,
      Auction.v0_1.DeclaredException
    >({
      interfaceName: "Auction",
      interfaceVersion: "0.1.0",
      abiName: "read_with",
      publicName: "readWith",
      entrypoint: __gh_entrypoints.Auction.v0_1.readWith,
      effect: spec.interfaces[0]!.methods[6]!.effect,
      args: [
        {
          abiName: "key",
          publicName: "key",
          type: spec.interfaces[0]!.methods[6]!.args[0]!.ty,
        },
        {
          abiName: "here",
          publicName: "here",
          type: spec.interfaces[0]!.methods[6]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[6]!.return_type,
      throws: [
        {
          selector: 0x4ee6f5a6bf67f86dn,
          name: "AuctionError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    reader: __gh_client_contract.defineContractMethod<
      Auction.v0_1.ReaderArgs,
      Auction.v0_1.ReaderResult,
      Auction.v0_1.DeclaredException
    >({
      interfaceName: "Auction",
      interfaceVersion: "0.1.0",
      abiName: "reader",
      publicName: "reader",
      entrypoint: __gh_entrypoints.Auction.v0_1.reader,
      effect: spec.interfaces[0]!.methods[7]!.effect,
      args: [
      ],
      returnType: spec.interfaces[0]!.methods[7]!.return_type,
      throws: [
        {
          selector: 0x4ee6f5a6bf67f86dn,
          name: "AuctionError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    sale: __gh_client_contract.defineContractMethod<
      Auction.v0_1.SaleArgs,
      Auction.v0_1.SaleResult,
      Auction.v0_1.DeclaredException
    >({
      interfaceName: "Auction",
      interfaceVersion: "0.1.0",
      abiName: "sale",
      publicName: "sale",
      entrypoint: __gh_entrypoints.Auction.v0_1.sale,
      effect: spec.interfaces[0]!.methods[8]!.effect,
      args: [
        {
          abiName: "auction",
          publicName: "auction",
          type: spec.interfaces[0]!.methods[8]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[8]!.return_type,
      throws: [
        {
          selector: 0x4ee6f5a6bf67f86dn,
          name: "AuctionError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    settle: __gh_client_contract.defineContractMethod<
      Auction.v0_1.SettleArgs,
      Auction.v0_1.SettleResult,
      Auction.v0_1.DeclaredException
    >({
      interfaceName: "Auction",
      interfaceVersion: "0.1.0",
      abiName: "settle",
      publicName: "settle",
      entrypoint: __gh_entrypoints.Auction.v0_1.settle,
      effect: spec.interfaces[0]!.methods[9]!.effect,
      args: [
        {
          abiName: "auction",
          publicName: "auction",
          type: spec.interfaces[0]!.methods[9]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[9]!.return_type,
      throws: [
        {
          selector: 0x4ee6f5a6bf67f86dn,
          name: "AuctionError",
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

export const auction = {
  v0_1: {
    AuctionError: {
      "AlreadyInitialized": 1n,
      "NotAllowed": 2n,
      "Stranger": 3n,
      "NotHere": 4n,
      "BadState": 5n,
      "WrongTime": 6n,
      "AlreadyBid": 7n,
      "NoBid": 8n,
      "WrongSeal": 9n,
      "BadAmount": 10n,
      "Full": 11n,
    },
    BidEvent: __gh_client_contract.defineContractEvent<
      "BidEvent",
      auction.v0_1.BidEvent["topics"],
      auction.v0_1.BidEvent["fields"],
      auction.v0_1.BidEventFilter
    >({
      name: "BidEvent",
      signature: spec.events[0]!.signature,
      topics: [
        {
          name: "auction",
          type: spec.events[0]!.topics[0]!.ty,
          representation: "u64",
        },
      ],
      fields: [
        { name: "bidder", type: spec.events[0]!.fields[0]!.ty },
        { name: "seal", type: spec.events[0]!.fields[1]!.ty },
        { name: "copy", type: spec.events[0]!.fields[2]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    OpenEvent: __gh_client_contract.defineContractEvent<
      "OpenEvent",
      auction.v0_1.OpenEvent["topics"],
      auction.v0_1.OpenEvent["fields"],
      auction.v0_1.OpenEventFilter
    >({
      name: "OpenEvent",
      signature: spec.events[1]!.signature,
      topics: [
        {
          name: "auction",
          type: spec.events[1]!.topics[0]!.ty,
          representation: "u64",
        },
      ],
      fields: [
        { name: "bidder", type: spec.events[1]!.fields[0]!.ty },
        { name: "amount", type: spec.events[1]!.fields[1]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    OverEvent: __gh_client_contract.defineContractEvent<
      "OverEvent",
      auction.v0_1.OverEvent["topics"],
      auction.v0_1.OverEvent["fields"],
      auction.v0_1.OverEventFilter
    >({
      name: "OverEvent",
      signature: spec.events[2]!.signature,
      topics: [
        {
          name: "auction",
          type: spec.events[2]!.topics[0]!.ty,
          representation: "u64",
        },
      ],
      fields: [
        { name: "best", type: spec.events[2]!.fields[0]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    RefuseEvent: __gh_client_contract.defineContractEvent<
      "RefuseEvent",
      auction.v0_1.RefuseEvent["topics"],
      auction.v0_1.RefuseEvent["fields"],
      auction.v0_1.RefuseEventFilter
    >({
      name: "RefuseEvent",
      signature: spec.events[3]!.signature,
      topics: [
        {
          name: "auction",
          type: spec.events[3]!.topics[0]!.ty,
          representation: "u64",
        },
      ],
      fields: [
        { name: "bidder", type: spec.events[3]!.fields[0]!.ty },
        { name: "kept", type: spec.events[3]!.fields[1]!.ty },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export type AuctionEvent = auction.v0_1.BidEvent | auction.v0_1.OpenEvent | auction.v0_1.OverEvent | auction.v0_1.RefuseEvent;

export function decodeEvent(__gh_event: { topics: globalThis.Uint8Array[]; data: globalThis.Uint8Array }): AuctionEvent | null {
  return auction.v0_1.BidEvent.decode(__gh_event) ?? auction.v0_1.OpenEvent.decode(__gh_event) ?? auction.v0_1.OverEvent.decode(__gh_event) ?? auction.v0_1.RefuseEvent.decode(__gh_event);
}

// The types the namespaces above refer to, under names no declaration can capture.
export namespace __gh_codegen {
  export type auction$v0_1$AuctionError = auction.v0_1.AuctionError;
  export type auction$v0_1$Best = auction.v0_1.Best;
  export type auction$v0_1$Bid = auction.v0_1.Bid;
  export type auction$v0_1$Config = auction.v0_1.Config;
  export type auction$v0_1$Opened = auction.v0_1.Opened;
  export type auction$v0_1$Reader = auction.v0_1.Reader;
  export type auction$v0_1$Sale = auction.v0_1.Sale;
  export type flyby_engine$v0_1$StellarAddress = flyby_engine.v0_1.StellarAddress;
}
