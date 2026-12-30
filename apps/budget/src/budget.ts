// Generated from budget.rv32a - Budgets interface v0.1.0
// Generated from budget.rv32a - FlybyApp interface v0.1.0
// Generated from budget.rv32a - FlybyTick interface v0.1.0
// DO NOT EDIT. Re-run codegen to update.

import * as __gh_protocol from "@thruputchain/protocol";
import * as __gh_protocol_utils from "@thruputchain/protocol/utils";
import * as __gh_contract_spec from "@thruputchain/contract-spec";
import * as __gh_client_contract from "@thruputchain/client/contract";

const __gh_s = __gh_contract_spec.contractSpecString;

const __gh_entrypoints = {
  Budgets: {
    v0_1: {
      budget: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("19f451644809c613")),
      close: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("2807cc0f94b0ca88")),
      fund: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("bc9ec16f5fc7f298")),
      initialize: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("3824bdac4efb57fb")),
      pay: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("5b00b0f3b004dbe7")),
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

export namespace budget {

  export namespace v0_1 {

    export interface Budget { "owner": __gh_codegen.flyby_engine$v0_1$StellarAddress; "programs": __gh_codegen.budget$v0_1$Program[]; "ends": bigint; "time": bigint; "total": bigint; "from": __gh_protocol.ContractAddress; "left": bigint; "spent": bigint; "over": boolean; "returned": bigint; "over_in": bigint; }

    export type BudgetError = 1n | 2n | 3n | 4n | 5n | 6n | 7n | 8n | 9n | 10n | 11n | 12n | 13n;

    export interface Config { "port": __gh_protocol.ContractAddress; "home": __gh_codegen.flyby_engine$v0_1$StellarAddress; "tasks": __gh_protocol.ContractAddress; "token": __gh_protocol.ContractAddress; }

    export interface Program { "agent": __gh_protocol.ContractAddress; "to": __gh_protocol.ContractAddress; "per_minute": bigint; "full_at": bigint; "spent": bigint; "order": bigint; }

    export interface FundEvent extends __gh_client_contract.DecodedContractEvent<
      "FundEvent",
      { "budget": bigint; "agent": __gh_protocol.ContractAddress },
      { "amount": bigint }
    > {}

    export interface FundEventFilter {
      "budget"?: __gh_client_contract.ContractEventFilterValue<bigint>;
      "agent"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
    }

    export interface OverEvent extends __gh_client_contract.DecodedContractEvent<
      "OverEvent",
      { "budget": bigint },
      { "spent": bigint; "returned": bigint }
    > {}

    export interface OverEventFilter {
      "budget"?: __gh_client_contract.ContractEventFilterValue<bigint>;
    }

    export interface PayEvent extends __gh_client_contract.DecodedContractEvent<
      "PayEvent",
      { "budget": bigint; "to": __gh_protocol.ContractAddress },
      { "agent": __gh_protocol.ContractAddress; "amount": bigint; "order": bigint }
    > {}

    export interface PayEventFilter {
      "budget"?: __gh_client_contract.ContractEventFilterValue<bigint>;
      "to"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
    }

    export interface StopEvent extends __gh_client_contract.DecodedContractEvent<
      "StopEvent",
      { "budget": bigint; "agent": __gh_protocol.ContractAddress },
      {  }
    > {}

    export interface StopEventFilter {
      "budget"?: __gh_client_contract.ContractEventFilterValue<bigint>;
      "agent"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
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

export namespace Budgets {

  export namespace v0_1 {

    export interface BudgetArgs {
      id: bigint;
    }
    export type BudgetResult = __gh_codegen.budget$v0_1$Budget | null;

    export interface CloseArgs {
      id: bigint;
    }
    export type CloseResult = void;

    export interface FundArgs {
      id: bigint;
      amount: bigint;
    }
    export type FundResult = void;

    export interface InitializeArgs {
      config: __gh_codegen.budget$v0_1$Config;
    }
    export type InitializeResult = void;

    export interface PayArgs {
      id: bigint;
      amount: bigint;
      order: bigint;
    }
    export type PayResult = void;

    export type DeclaredException =
      {
        kind: "declared";
        name: "BudgetError";
        selector: 0x1db470e03ff8c09dn;
        value: __gh_codegen.budget$v0_1$BudgetError;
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
      name: __gh_s("Budgets"),
      vers: __gh_s("0.1.0"),
      throws: [
        { selector: 0x1db470e03ff8c09dn, ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("budget"), major: __gh_s("0.1"), module_path: __gh_s("budget"), declared: __gh_s("BudgetError") }, args: [] } } },
      ],
      methods: [
        {
          name: __gh_s("budget"),
          args: [
            { name: __gh_s("id"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("budget"), major: __gh_s("0.1"), module_path: __gh_s("budget"), declared: __gh_s("Budget") }, args: [] } } },
          effect: null,
        },
        {
          name: __gh_s("close"),
          args: [
            { name: __gh_s("id"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("fund"),
          args: [
            { name: __gh_s("id"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("initialize"),
          args: [
            { name: __gh_s("config"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("budget"), major: __gh_s("0.1"), module_path: __gh_s("budget"), declared: __gh_s("Config") }, args: [] } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("pay"),
          args: [
            { name: __gh_s("id"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
            { name: __gh_s("order"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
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
        name: { crate_name: __gh_s("budget"), major: __gh_s("0.1"), module_path: __gh_s("budget"), declared: __gh_s("Budget") },
        type_params: [],
        fields: [
          { name: __gh_s("owner"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
          { name: __gh_s("programs"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("budget"), major: __gh_s("0.1"), module_path: __gh_s("budget"), declared: __gh_s("Program") }, args: [] } }, max_len: 4294967295n } } },
          { name: __gh_s("ends"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("time"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("total"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("from"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("left"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("spent"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("over"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
          { name: __gh_s("returned"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("over_in"), ty: { v: __gh_contract_spec.ContractTypeKind.I64 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefEnum,
      enum_def: {
        name: { crate_name: __gh_s("budget"), major: __gh_s("0.1"), module_path: __gh_s("budget"), declared: __gh_s("BudgetError") },
        variants: [
          { name: __gh_s("AlreadyInitialized"), value: 1n },
          { name: __gh_s("NotAllowed"), value: 2n },
          { name: __gh_s("Stranger"), value: 3n },
          { name: __gh_s("NotHere"), value: 4n },
          { name: __gh_s("BadTerms"), value: 5n },
          { name: __gh_s("BadAmount"), value: 6n },
          { name: __gh_s("TooLate"), value: 7n },
          { name: __gh_s("TooFast"), value: 8n },
          { name: __gh_s("NotEnough"), value: 9n },
          { name: __gh_s("NotOver"), value: 10n },
          { name: __gh_s("TooMuch"), value: 11n },
          { name: __gh_s("OrderPaid"), value: 12n },
          { name: __gh_s("Stopped"), value: 13n },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("budget"), major: __gh_s("0.1"), module_path: __gh_s("budget"), declared: __gh_s("Config") },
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
        name: { crate_name: __gh_s("budget"), major: __gh_s("0.1"), module_path: __gh_s("budget"), declared: __gh_s("Program") },
        type_params: [],
        fields: [
          { name: __gh_s("agent"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("to"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("per_minute"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("full_at"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("spent"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          { name: __gh_s("order"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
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
      name: { crate_name: __gh_s("budget"), major: __gh_s("0.1"), module_path: __gh_s("budget"), declared: __gh_s("FundEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("86620e8354f5c4c7c16ebfed0148d20c817fd04641b6805889335069ff5c9b36")),
      topics: [
        { name: __gh_s("budget"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("agent"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
      fields: [
        { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
      ],
    },
    {
      name: { crate_name: __gh_s("budget"), major: __gh_s("0.1"), module_path: __gh_s("budget"), declared: __gh_s("OverEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("764a0858b6ae7b962d85f8c3e8f07d1a9019fb109d259f35a319b116dedd7fff")),
      topics: [
        { name: __gh_s("budget"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
      ],
      fields: [
        { name: __gh_s("spent"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
        { name: __gh_s("returned"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
      ],
    },
    {
      name: { crate_name: __gh_s("budget"), major: __gh_s("0.1"), module_path: __gh_s("budget"), declared: __gh_s("PayEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("728549afcfe09a7edbdf1cd2688497f1c249172addef5fd63b0352061cbe45e8")),
      topics: [
        { name: __gh_s("budget"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("to"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
      fields: [
        { name: __gh_s("agent"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
        { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
        { name: __gh_s("order"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
      ],
    },
    {
      name: { crate_name: __gh_s("budget"), major: __gh_s("0.1"), module_path: __gh_s("budget"), declared: __gh_s("StopEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("5d5b02c02605af6e7ed43fc85f843bd60d48a8d4f1d0ca1014596b571a0f79f8")),
      topics: [
        { name: __gh_s("budget"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("agent"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
      fields: [
      ],
    },
  ],
};

const __gh_codecs = __gh_client_contract.createContractCodecContext(spec.type_defs);

export const Budgets = {
  v0_1: {
    budget: __gh_client_contract.defineContractMethod<
      Budgets.v0_1.BudgetArgs,
      Budgets.v0_1.BudgetResult,
      Budgets.v0_1.DeclaredException
    >({
      interfaceName: "Budgets",
      interfaceVersion: "0.1.0",
      abiName: "budget",
      publicName: "budget",
      entrypoint: __gh_entrypoints.Budgets.v0_1.budget,
      effect: spec.interfaces[0]!.methods[0]!.effect,
      args: [
        {
          abiName: "id",
          publicName: "id",
          type: spec.interfaces[0]!.methods[0]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[0]!.return_type,
      throws: [
        {
          selector: 0x1db470e03ff8c09dn,
          name: "BudgetError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    close: __gh_client_contract.defineContractMethod<
      Budgets.v0_1.CloseArgs,
      Budgets.v0_1.CloseResult,
      Budgets.v0_1.DeclaredException
    >({
      interfaceName: "Budgets",
      interfaceVersion: "0.1.0",
      abiName: "close",
      publicName: "close",
      entrypoint: __gh_entrypoints.Budgets.v0_1.close,
      effect: spec.interfaces[0]!.methods[1]!.effect,
      args: [
        {
          abiName: "id",
          publicName: "id",
          type: spec.interfaces[0]!.methods[1]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[1]!.return_type,
      throws: [
        {
          selector: 0x1db470e03ff8c09dn,
          name: "BudgetError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    fund: __gh_client_contract.defineContractMethod<
      Budgets.v0_1.FundArgs,
      Budgets.v0_1.FundResult,
      Budgets.v0_1.DeclaredException
    >({
      interfaceName: "Budgets",
      interfaceVersion: "0.1.0",
      abiName: "fund",
      publicName: "fund",
      entrypoint: __gh_entrypoints.Budgets.v0_1.fund,
      effect: spec.interfaces[0]!.methods[2]!.effect,
      args: [
        {
          abiName: "id",
          publicName: "id",
          type: spec.interfaces[0]!.methods[2]!.args[0]!.ty,
        },
        {
          abiName: "amount",
          publicName: "amount",
          type: spec.interfaces[0]!.methods[2]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[2]!.return_type,
      throws: [
        {
          selector: 0x1db470e03ff8c09dn,
          name: "BudgetError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    initialize: __gh_client_contract.defineContractMethod<
      Budgets.v0_1.InitializeArgs,
      Budgets.v0_1.InitializeResult,
      Budgets.v0_1.DeclaredException
    >({
      interfaceName: "Budgets",
      interfaceVersion: "0.1.0",
      abiName: "initialize",
      publicName: "initialize",
      entrypoint: __gh_entrypoints.Budgets.v0_1.initialize,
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
          selector: 0x1db470e03ff8c09dn,
          name: "BudgetError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    pay: __gh_client_contract.defineContractMethod<
      Budgets.v0_1.PayArgs,
      Budgets.v0_1.PayResult,
      Budgets.v0_1.DeclaredException
    >({
      interfaceName: "Budgets",
      interfaceVersion: "0.1.0",
      abiName: "pay",
      publicName: "pay",
      entrypoint: __gh_entrypoints.Budgets.v0_1.pay,
      effect: spec.interfaces[0]!.methods[4]!.effect,
      args: [
        {
          abiName: "id",
          publicName: "id",
          type: spec.interfaces[0]!.methods[4]!.args[0]!.ty,
        },
        {
          abiName: "amount",
          publicName: "amount",
          type: spec.interfaces[0]!.methods[4]!.args[1]!.ty,
        },
        {
          abiName: "order",
          publicName: "order",
          type: spec.interfaces[0]!.methods[4]!.args[2]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[4]!.return_type,
      throws: [
        {
          selector: 0x1db470e03ff8c09dn,
          name: "BudgetError",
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

export const budget = {
  v0_1: {
    BudgetError: {
      "AlreadyInitialized": 1n,
      "NotAllowed": 2n,
      "Stranger": 3n,
      "NotHere": 4n,
      "BadTerms": 5n,
      "BadAmount": 6n,
      "TooLate": 7n,
      "TooFast": 8n,
      "NotEnough": 9n,
      "NotOver": 10n,
      "TooMuch": 11n,
      "OrderPaid": 12n,
      "Stopped": 13n,
    },
    FundEvent: __gh_client_contract.defineContractEvent<
      "FundEvent",
      budget.v0_1.FundEvent["topics"],
      budget.v0_1.FundEvent["fields"],
      budget.v0_1.FundEventFilter
    >({
      name: "FundEvent",
      signature: spec.events[0]!.signature,
      topics: [
        {
          name: "budget",
          type: spec.events[0]!.topics[0]!.ty,
          representation: "u64",
        },
        {
          name: "agent",
          type: spec.events[0]!.topics[1]!.ty,
          representation: "address",
        },
      ],
      fields: [
        { name: "amount", type: spec.events[0]!.fields[0]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    OverEvent: __gh_client_contract.defineContractEvent<
      "OverEvent",
      budget.v0_1.OverEvent["topics"],
      budget.v0_1.OverEvent["fields"],
      budget.v0_1.OverEventFilter
    >({
      name: "OverEvent",
      signature: spec.events[1]!.signature,
      topics: [
        {
          name: "budget",
          type: spec.events[1]!.topics[0]!.ty,
          representation: "u64",
        },
      ],
      fields: [
        { name: "spent", type: spec.events[1]!.fields[0]!.ty },
        { name: "returned", type: spec.events[1]!.fields[1]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    PayEvent: __gh_client_contract.defineContractEvent<
      "PayEvent",
      budget.v0_1.PayEvent["topics"],
      budget.v0_1.PayEvent["fields"],
      budget.v0_1.PayEventFilter
    >({
      name: "PayEvent",
      signature: spec.events[2]!.signature,
      topics: [
        {
          name: "budget",
          type: spec.events[2]!.topics[0]!.ty,
          representation: "u64",
        },
        {
          name: "to",
          type: spec.events[2]!.topics[1]!.ty,
          representation: "address",
        },
      ],
      fields: [
        { name: "agent", type: spec.events[2]!.fields[0]!.ty },
        { name: "amount", type: spec.events[2]!.fields[1]!.ty },
        { name: "order", type: spec.events[2]!.fields[2]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    StopEvent: __gh_client_contract.defineContractEvent<
      "StopEvent",
      budget.v0_1.StopEvent["topics"],
      budget.v0_1.StopEvent["fields"],
      budget.v0_1.StopEventFilter
    >({
      name: "StopEvent",
      signature: spec.events[3]!.signature,
      topics: [
        {
          name: "budget",
          type: spec.events[3]!.topics[0]!.ty,
          representation: "u64",
        },
        {
          name: "agent",
          type: spec.events[3]!.topics[1]!.ty,
          representation: "address",
        },
      ],
      fields: [
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export type BudgetsEvent = budget.v0_1.FundEvent | budget.v0_1.OverEvent | budget.v0_1.PayEvent | budget.v0_1.StopEvent;

export function decodeEvent(__gh_event: { topics: globalThis.Uint8Array[]; data: globalThis.Uint8Array }): BudgetsEvent | null {
  return budget.v0_1.FundEvent.decode(__gh_event) ?? budget.v0_1.OverEvent.decode(__gh_event) ?? budget.v0_1.PayEvent.decode(__gh_event) ?? budget.v0_1.StopEvent.decode(__gh_event);
}

// The types the namespaces above refer to, under names no declaration can capture.
export namespace __gh_codegen {
  export type budget$v0_1$Budget = budget.v0_1.Budget;
  export type budget$v0_1$BudgetError = budget.v0_1.BudgetError;
  export type budget$v0_1$Config = budget.v0_1.Config;
  export type budget$v0_1$Program = budget.v0_1.Program;
  export type flyby_engine$v0_1$StellarAddress = flyby_engine.v0_1.StellarAddress;
}
