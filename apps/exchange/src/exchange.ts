// Generated from exchange.rv32a - Exchange interface v0.1.0
// Generated from exchange.rv32a - FlybyApp interface v0.1.0
// DO NOT EDIT. Re-run codegen to update.

import * as __gh_protocol from "@thruputchain/protocol";
import * as __gh_protocol_utils from "@thruputchain/protocol/utils";
import * as __gh_contract_spec from "@thruputchain/contract-spec";
import * as __gh_client_contract from "@thruputchain/client/contract";

const __gh_s = __gh_contract_spec.contractSpecString;

const __gh_entrypoints = {
  Exchange: {
    v0_1: {
      cancel: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("5c750cede6ebbbb5")),
      config: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("c163fbec41b6c0fa")),
      depth: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("70a69558bede12de")),
      initialize: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("d542927a5c180291")),
      kept: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("cbed2fc0337aec1b")),
      link: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("0ba53f34294126a6")),
      orders: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("e845ce3124f6c60e")),
      place: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("5c13b91b5d3bd4a9")),
      save: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("25c6180f5c3dedc6")),
    },
  },
  FlybyApp: {
    v0_1: {
      flybyReceive: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("cfeea54a3b0857b7")),
      flybyRelease: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("309a240177029fe7")),
    },
  },
} as const;

export namespace exchange {

  export namespace v0_1 {

    export interface Config { "base": __gh_protocol.ContractAddress; "quote": __gh_protocol.ContractAddress; "lot": bigint; "least": bigint; "feed": __gh_protocol.ContractAddress; }

    export interface Depth { "bids": __gh_codegen.exchange$v0_1$Level[]; "asks": __gh_codegen.exchange$v0_1$Level[]; }

    export type ExchangeError = 1n | 2n | 3n | 4n | 5n | 6n | 7n | 8n | 9n | 10n;

    export interface Kept { "tally": __gh_codegen.exchange$v0_1$Tally; "record": __gh_codegen.exchange$v0_1$Record | null; }

    export interface Level { "price": bigint; "lots": bigint; }

    export interface Link { "port": __gh_protocol.ContractAddress; "home": __gh_codegen.flyby_engine$v0_1$StellarAddress; }

    export interface NewOrder { "buy": boolean; "price": bigint; "lots": bigint; "rest": boolean; "until": bigint; }

    export interface Order { "id": bigint; "owner": __gh_protocol.ContractAddress; "price": bigint; "lots": bigint; "until": bigint; }

    export interface Orders { "bids": __gh_codegen.exchange$v0_1$Order[]; "asks": __gh_codegen.exchange$v0_1$Order[]; }

    export interface Placed { "id": bigint; "traded": bigint; "quote": bigint; "open": bigint; }

    export interface Record { "delegation": bigint; "saved": bigint; }

    export interface Tally { "trades": bigint; "last": bigint; "at": bigint; "from": bigint; "high": bigint; "low": bigint; "lots": bigint; }

    export interface BookEvent extends __gh_client_contract.DecodedContractEvent<
      "BookEvent",
      { "owner": __gh_protocol.ContractAddress },
      {  }
    > {}

    export interface BookEventFilter {
      "owner"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
    }

    export interface PushedOutEvent extends __gh_client_contract.DecodedContractEvent<
      "PushedOutEvent",
      { "owner": __gh_protocol.ContractAddress },
      { "order": bigint; "lots": bigint }
    > {}

    export interface PushedOutEventFilter {
      "owner"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
    }

    export interface TradeEvent extends __gh_client_contract.DecodedContractEvent<
      "TradeEvent",
      { "maker": __gh_protocol.ContractAddress; "taker": __gh_protocol.ContractAddress },
      { "order": bigint; "buy": boolean; "price": bigint; "lots": bigint }
    > {}

    export interface TradeEventFilter {
      "maker"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
      "taker"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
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

export namespace Exchange {

  export namespace v0_1 {

    export interface CancelArgs {
      order: bigint;
    }
    export type CancelResult = void;

    export type ConfigArgs = void;
    export type ConfigResult = __gh_codegen.exchange$v0_1$Config;

    export type DepthArgs = void;
    export type DepthResult = __gh_codegen.exchange$v0_1$Depth;

    export interface InitializeArgs {
      base: __gh_protocol.ContractAddress;
      quote: __gh_protocol.ContractAddress;
      lot: bigint;
      least: bigint;
      feed: __gh_protocol.ContractAddress;
      link: __gh_codegen.exchange$v0_1$Link;
    }
    export type InitializeResult = void;

    export type KeptArgs = void;
    export type KeptResult = __gh_codegen.exchange$v0_1$Kept;

    export type LinkArgs = void;
    export type LinkResult = __gh_codegen.exchange$v0_1$Link;

    export interface OrdersArgs {
      owner: __gh_protocol.ContractAddress;
    }
    export type OrdersResult = __gh_codegen.exchange$v0_1$Orders;

    export interface PlaceArgs {
      orders: __gh_codegen.exchange$v0_1$NewOrder[];
      replace: boolean;
    }
    export type PlaceResult = __gh_codegen.exchange$v0_1$Placed[];

    export type SaveArgs = void;
    export type SaveResult = void;

    export type DeclaredException =
      {
        kind: "declared";
        name: "ExchangeError";
        selector: 0x246bce7148037263n;
        value: __gh_codegen.exchange$v0_1$ExchangeError;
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

export const spec: __gh_client_contract.ContractSpec = {
  interfaces: [
    {
      name: __gh_s("Exchange"),
      vers: __gh_s("0.1.0"),
      throws: [
        { selector: 0x246bce7148037263n, ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("exchange"), major: __gh_s("0.1"), module_path: __gh_s("exchange"), declared: __gh_s("ExchangeError") }, args: [] } } },
      ],
      methods: [
        {
          name: __gh_s("cancel"),
          args: [
            { name: __gh_s("order"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("config"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("exchange"), major: __gh_s("0.1"), module_path: __gh_s("exchange"), declared: __gh_s("Config") }, args: [] } },
          effect: null,
        },
        {
          name: __gh_s("depth"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("exchange"), major: __gh_s("0.1"), module_path: __gh_s("exchange"), declared: __gh_s("Depth") }, args: [] } },
          effect: null,
        },
        {
          name: __gh_s("initialize"),
          args: [
            { name: __gh_s("base"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
            { name: __gh_s("quote"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
            { name: __gh_s("lot"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("least"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("feed"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
            { name: __gh_s("link"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("exchange"), major: __gh_s("0.1"), module_path: __gh_s("exchange"), declared: __gh_s("Link") }, args: [] } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("kept"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("exchange"), major: __gh_s("0.1"), module_path: __gh_s("exchange"), declared: __gh_s("Kept") }, args: [] } },
          effect: null,
        },
        {
          name: __gh_s("link"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("exchange"), major: __gh_s("0.1"), module_path: __gh_s("exchange"), declared: __gh_s("Link") }, args: [] } },
          effect: null,
        },
        {
          name: __gh_s("orders"),
          args: [
            { name: __gh_s("owner"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("exchange"), major: __gh_s("0.1"), module_path: __gh_s("exchange"), declared: __gh_s("Orders") }, args: [] } },
          effect: null,
        },
        {
          name: __gh_s("place"),
          args: [
            { name: __gh_s("orders"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("exchange"), major: __gh_s("0.1"), module_path: __gh_s("exchange"), declared: __gh_s("NewOrder") }, args: [] } }, max_len: 4294967295n } } },
            { name: __gh_s("replace"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("exchange"), major: __gh_s("0.1"), module_path: __gh_s("exchange"), declared: __gh_s("Placed") }, args: [] } }, max_len: 4294967295n } },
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
  ],
  type_defs: [
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("exchange"), major: __gh_s("0.1"), module_path: __gh_s("exchange"), declared: __gh_s("Config") },
        type_params: [],
        fields: [
          { name: __gh_s("base"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("quote"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("lot"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("least"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("feed"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("exchange"), major: __gh_s("0.1"), module_path: __gh_s("exchange"), declared: __gh_s("Depth") },
        type_params: [],
        fields: [
          { name: __gh_s("bids"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("exchange"), major: __gh_s("0.1"), module_path: __gh_s("exchange"), declared: __gh_s("Level") }, args: [] } }, max_len: 4294967295n } } },
          { name: __gh_s("asks"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("exchange"), major: __gh_s("0.1"), module_path: __gh_s("exchange"), declared: __gh_s("Level") }, args: [] } }, max_len: 4294967295n } } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefEnum,
      enum_def: {
        name: { crate_name: __gh_s("exchange"), major: __gh_s("0.1"), module_path: __gh_s("exchange"), declared: __gh_s("ExchangeError") },
        variants: [
          { name: __gh_s("AlreadyInitialized"), value: 1n },
          { name: __gh_s("BadConfig"), value: 2n },
          { name: __gh_s("BadPrice"), value: 3n },
          { name: __gh_s("OrderTooSmall"), value: 4n },
          { name: __gh_s("OrderTooLarge"), value: 5n },
          { name: __gh_s("TooManyOrders"), value: 6n },
          { name: __gh_s("NoOrder"), value: 7n },
          { name: __gh_s("NotAllowed"), value: 8n },
          { name: __gh_s("WrongRecord"), value: 9n },
          { name: __gh_s("TooSoon"), value: 10n },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("exchange"), major: __gh_s("0.1"), module_path: __gh_s("exchange"), declared: __gh_s("Kept") },
        type_params: [],
        fields: [
          { name: __gh_s("tally"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("exchange"), major: __gh_s("0.1"), module_path: __gh_s("exchange"), declared: __gh_s("Tally") }, args: [] } } },
          { name: __gh_s("record"), ty: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("exchange"), major: __gh_s("0.1"), module_path: __gh_s("exchange"), declared: __gh_s("Record") }, args: [] } } } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("exchange"), major: __gh_s("0.1"), module_path: __gh_s("exchange"), declared: __gh_s("Level") },
        type_params: [],
        fields: [
          { name: __gh_s("price"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("lots"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("exchange"), major: __gh_s("0.1"), module_path: __gh_s("exchange"), declared: __gh_s("Link") },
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
        name: { crate_name: __gh_s("exchange"), major: __gh_s("0.1"), module_path: __gh_s("exchange"), declared: __gh_s("NewOrder") },
        type_params: [],
        fields: [
          { name: __gh_s("buy"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
          { name: __gh_s("price"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("lots"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("rest"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
          { name: __gh_s("until"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("exchange"), major: __gh_s("0.1"), module_path: __gh_s("exchange"), declared: __gh_s("Order") },
        type_params: [],
        fields: [
          { name: __gh_s("id"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("owner"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("price"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("lots"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("until"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("exchange"), major: __gh_s("0.1"), module_path: __gh_s("exchange"), declared: __gh_s("Orders") },
        type_params: [],
        fields: [
          { name: __gh_s("bids"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("exchange"), major: __gh_s("0.1"), module_path: __gh_s("exchange"), declared: __gh_s("Order") }, args: [] } }, max_len: 4294967295n } } },
          { name: __gh_s("asks"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("exchange"), major: __gh_s("0.1"), module_path: __gh_s("exchange"), declared: __gh_s("Order") }, args: [] } }, max_len: 4294967295n } } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("exchange"), major: __gh_s("0.1"), module_path: __gh_s("exchange"), declared: __gh_s("Placed") },
        type_params: [],
        fields: [
          { name: __gh_s("id"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("traded"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("quote"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("open"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("exchange"), major: __gh_s("0.1"), module_path: __gh_s("exchange"), declared: __gh_s("Record") },
        type_params: [],
        fields: [
          { name: __gh_s("delegation"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("saved"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("exchange"), major: __gh_s("0.1"), module_path: __gh_s("exchange"), declared: __gh_s("Tally") },
        type_params: [],
        fields: [
          { name: __gh_s("trades"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("last"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("at"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("from"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("high"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("low"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("lots"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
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
      name: { crate_name: __gh_s("exchange"), major: __gh_s("0.1"), module_path: __gh_s("exchange"), declared: __gh_s("BookEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("6c4fc96fddf56521676cebc7ed123b36f111c2ea766d33ee27a5f3c3f8a7fcff")),
      topics: [
        { name: __gh_s("owner"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
      fields: [
      ],
    },
    {
      name: { crate_name: __gh_s("exchange"), major: __gh_s("0.1"), module_path: __gh_s("exchange"), declared: __gh_s("PushedOutEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("660afb1e611a66263588e36ccc9b0a614ddffa601ef494cdd829660f84bbf089")),
      topics: [
        { name: __gh_s("owner"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
      fields: [
        { name: __gh_s("order"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("lots"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
      ],
    },
    {
      name: { crate_name: __gh_s("exchange"), major: __gh_s("0.1"), module_path: __gh_s("exchange"), declared: __gh_s("TradeEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("885a92e5e1a937149c69e74d3197ea0d27df3c5425e0ad7e9752ad418d3419eb")),
      topics: [
        { name: __gh_s("maker"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
        { name: __gh_s("taker"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
      fields: [
        { name: __gh_s("order"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("buy"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
        { name: __gh_s("price"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("lots"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
      ],
    },
  ],
};

const __gh_codecs = __gh_client_contract.createContractCodecContext(spec.type_defs);

export const Exchange = {
  v0_1: {
    cancel: __gh_client_contract.defineContractMethod<
      Exchange.v0_1.CancelArgs,
      Exchange.v0_1.CancelResult,
      Exchange.v0_1.DeclaredException
    >({
      interfaceName: "Exchange",
      interfaceVersion: "0.1.0",
      abiName: "cancel",
      publicName: "cancel",
      entrypoint: __gh_entrypoints.Exchange.v0_1.cancel,
      effect: spec.interfaces[0]!.methods[0]!.effect,
      args: [
        {
          abiName: "order",
          publicName: "order",
          type: spec.interfaces[0]!.methods[0]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[0]!.return_type,
      throws: [
        {
          selector: 0x246bce7148037263n,
          name: "ExchangeError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    config: __gh_client_contract.defineContractMethod<
      Exchange.v0_1.ConfigArgs,
      Exchange.v0_1.ConfigResult,
      Exchange.v0_1.DeclaredException
    >({
      interfaceName: "Exchange",
      interfaceVersion: "0.1.0",
      abiName: "config",
      publicName: "config",
      entrypoint: __gh_entrypoints.Exchange.v0_1.config,
      effect: spec.interfaces[0]!.methods[1]!.effect,
      args: [
      ],
      returnType: spec.interfaces[0]!.methods[1]!.return_type,
      throws: [
        {
          selector: 0x246bce7148037263n,
          name: "ExchangeError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    depth: __gh_client_contract.defineContractMethod<
      Exchange.v0_1.DepthArgs,
      Exchange.v0_1.DepthResult,
      Exchange.v0_1.DeclaredException
    >({
      interfaceName: "Exchange",
      interfaceVersion: "0.1.0",
      abiName: "depth",
      publicName: "depth",
      entrypoint: __gh_entrypoints.Exchange.v0_1.depth,
      effect: spec.interfaces[0]!.methods[2]!.effect,
      args: [
      ],
      returnType: spec.interfaces[0]!.methods[2]!.return_type,
      throws: [
        {
          selector: 0x246bce7148037263n,
          name: "ExchangeError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    initialize: __gh_client_contract.defineContractMethod<
      Exchange.v0_1.InitializeArgs,
      Exchange.v0_1.InitializeResult,
      Exchange.v0_1.DeclaredException
    >({
      interfaceName: "Exchange",
      interfaceVersion: "0.1.0",
      abiName: "initialize",
      publicName: "initialize",
      entrypoint: __gh_entrypoints.Exchange.v0_1.initialize,
      effect: spec.interfaces[0]!.methods[3]!.effect,
      args: [
        {
          abiName: "base",
          publicName: "base",
          type: spec.interfaces[0]!.methods[3]!.args[0]!.ty,
        },
        {
          abiName: "quote",
          publicName: "quote",
          type: spec.interfaces[0]!.methods[3]!.args[1]!.ty,
        },
        {
          abiName: "lot",
          publicName: "lot",
          type: spec.interfaces[0]!.methods[3]!.args[2]!.ty,
        },
        {
          abiName: "least",
          publicName: "least",
          type: spec.interfaces[0]!.methods[3]!.args[3]!.ty,
        },
        {
          abiName: "feed",
          publicName: "feed",
          type: spec.interfaces[0]!.methods[3]!.args[4]!.ty,
        },
        {
          abiName: "link",
          publicName: "link",
          type: spec.interfaces[0]!.methods[3]!.args[5]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[3]!.return_type,
      throws: [
        {
          selector: 0x246bce7148037263n,
          name: "ExchangeError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    kept: __gh_client_contract.defineContractMethod<
      Exchange.v0_1.KeptArgs,
      Exchange.v0_1.KeptResult,
      Exchange.v0_1.DeclaredException
    >({
      interfaceName: "Exchange",
      interfaceVersion: "0.1.0",
      abiName: "kept",
      publicName: "kept",
      entrypoint: __gh_entrypoints.Exchange.v0_1.kept,
      effect: spec.interfaces[0]!.methods[4]!.effect,
      args: [
      ],
      returnType: spec.interfaces[0]!.methods[4]!.return_type,
      throws: [
        {
          selector: 0x246bce7148037263n,
          name: "ExchangeError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    link: __gh_client_contract.defineContractMethod<
      Exchange.v0_1.LinkArgs,
      Exchange.v0_1.LinkResult,
      Exchange.v0_1.DeclaredException
    >({
      interfaceName: "Exchange",
      interfaceVersion: "0.1.0",
      abiName: "link",
      publicName: "link",
      entrypoint: __gh_entrypoints.Exchange.v0_1.link,
      effect: spec.interfaces[0]!.methods[5]!.effect,
      args: [
      ],
      returnType: spec.interfaces[0]!.methods[5]!.return_type,
      throws: [
        {
          selector: 0x246bce7148037263n,
          name: "ExchangeError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    orders: __gh_client_contract.defineContractMethod<
      Exchange.v0_1.OrdersArgs,
      Exchange.v0_1.OrdersResult,
      Exchange.v0_1.DeclaredException
    >({
      interfaceName: "Exchange",
      interfaceVersion: "0.1.0",
      abiName: "orders",
      publicName: "orders",
      entrypoint: __gh_entrypoints.Exchange.v0_1.orders,
      effect: spec.interfaces[0]!.methods[6]!.effect,
      args: [
        {
          abiName: "owner",
          publicName: "owner",
          type: spec.interfaces[0]!.methods[6]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[6]!.return_type,
      throws: [
        {
          selector: 0x246bce7148037263n,
          name: "ExchangeError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    place: __gh_client_contract.defineContractMethod<
      Exchange.v0_1.PlaceArgs,
      Exchange.v0_1.PlaceResult,
      Exchange.v0_1.DeclaredException
    >({
      interfaceName: "Exchange",
      interfaceVersion: "0.1.0",
      abiName: "place",
      publicName: "place",
      entrypoint: __gh_entrypoints.Exchange.v0_1.place,
      effect: spec.interfaces[0]!.methods[7]!.effect,
      args: [
        {
          abiName: "orders",
          publicName: "orders",
          type: spec.interfaces[0]!.methods[7]!.args[0]!.ty,
        },
        {
          abiName: "replace",
          publicName: "replace",
          type: spec.interfaces[0]!.methods[7]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[7]!.return_type,
      throws: [
        {
          selector: 0x246bce7148037263n,
          name: "ExchangeError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    save: __gh_client_contract.defineContractMethod<
      Exchange.v0_1.SaveArgs,
      Exchange.v0_1.SaveResult,
      Exchange.v0_1.DeclaredException
    >({
      interfaceName: "Exchange",
      interfaceVersion: "0.1.0",
      abiName: "save",
      publicName: "save",
      entrypoint: __gh_entrypoints.Exchange.v0_1.save,
      effect: spec.interfaces[0]!.methods[8]!.effect,
      args: [
      ],
      returnType: spec.interfaces[0]!.methods[8]!.return_type,
      throws: [
        {
          selector: 0x246bce7148037263n,
          name: "ExchangeError",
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

export const exchange = {
  v0_1: {
    BookEvent: __gh_client_contract.defineContractEvent<
      "BookEvent",
      exchange.v0_1.BookEvent["topics"],
      exchange.v0_1.BookEvent["fields"],
      exchange.v0_1.BookEventFilter
    >({
      name: "BookEvent",
      signature: spec.events[0]!.signature,
      topics: [
        {
          name: "owner",
          type: spec.events[0]!.topics[0]!.ty,
          representation: "address",
        },
      ],
      fields: [
      ],
      codecs: __gh_codecs,
    }),
    ExchangeError: {
      "AlreadyInitialized": 1n,
      "BadConfig": 2n,
      "BadPrice": 3n,
      "OrderTooSmall": 4n,
      "OrderTooLarge": 5n,
      "TooManyOrders": 6n,
      "NoOrder": 7n,
      "NotAllowed": 8n,
      "WrongRecord": 9n,
      "TooSoon": 10n,
    },
    PushedOutEvent: __gh_client_contract.defineContractEvent<
      "PushedOutEvent",
      exchange.v0_1.PushedOutEvent["topics"],
      exchange.v0_1.PushedOutEvent["fields"],
      exchange.v0_1.PushedOutEventFilter
    >({
      name: "PushedOutEvent",
      signature: spec.events[1]!.signature,
      topics: [
        {
          name: "owner",
          type: spec.events[1]!.topics[0]!.ty,
          representation: "address",
        },
      ],
      fields: [
        { name: "order", type: spec.events[1]!.fields[0]!.ty },
        { name: "lots", type: spec.events[1]!.fields[1]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    TradeEvent: __gh_client_contract.defineContractEvent<
      "TradeEvent",
      exchange.v0_1.TradeEvent["topics"],
      exchange.v0_1.TradeEvent["fields"],
      exchange.v0_1.TradeEventFilter
    >({
      name: "TradeEvent",
      signature: spec.events[2]!.signature,
      topics: [
        {
          name: "maker",
          type: spec.events[2]!.topics[0]!.ty,
          representation: "address",
        },
        {
          name: "taker",
          type: spec.events[2]!.topics[1]!.ty,
          representation: "address",
        },
      ],
      fields: [
        { name: "order", type: spec.events[2]!.fields[0]!.ty },
        { name: "buy", type: spec.events[2]!.fields[1]!.ty },
        { name: "price", type: spec.events[2]!.fields[2]!.ty },
        { name: "lots", type: spec.events[2]!.fields[3]!.ty },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export type ExchangeEvent = exchange.v0_1.BookEvent | exchange.v0_1.PushedOutEvent | exchange.v0_1.TradeEvent;

export function decodeEvent(__gh_event: { topics: globalThis.Uint8Array[]; data: globalThis.Uint8Array }): ExchangeEvent | null {
  return exchange.v0_1.BookEvent.decode(__gh_event) ?? exchange.v0_1.PushedOutEvent.decode(__gh_event) ?? exchange.v0_1.TradeEvent.decode(__gh_event);
}

// The types the namespaces above refer to, under names no declaration can capture.
export namespace __gh_codegen {
  export type exchange$v0_1$Config = exchange.v0_1.Config;
  export type exchange$v0_1$Depth = exchange.v0_1.Depth;
  export type exchange$v0_1$ExchangeError = exchange.v0_1.ExchangeError;
  export type exchange$v0_1$Kept = exchange.v0_1.Kept;
  export type exchange$v0_1$Level = exchange.v0_1.Level;
  export type exchange$v0_1$Link = exchange.v0_1.Link;
  export type exchange$v0_1$NewOrder = exchange.v0_1.NewOrder;
  export type exchange$v0_1$Order = exchange.v0_1.Order;
  export type exchange$v0_1$Orders = exchange.v0_1.Orders;
  export type exchange$v0_1$Placed = exchange.v0_1.Placed;
  export type exchange$v0_1$Record = exchange.v0_1.Record;
  export type exchange$v0_1$Tally = exchange.v0_1.Tally;
  export type flyby_engine$v0_1$StellarAddress = flyby_engine.v0_1.StellarAddress;
}
