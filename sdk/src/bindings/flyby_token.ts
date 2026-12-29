// Generated from flyby_token.rv32a - ERC20 interface v0.1.83
// Generated from flyby_token.rv32a - FlybyToken interface v0.1.0
// DO NOT EDIT. Re-run codegen to update.

import * as __gh_protocol from "@thruputchain/protocol";
import * as __gh_protocol_utils from "@thruputchain/protocol/utils";
import * as __gh_contract_spec from "@thruputchain/contract-spec";
import * as __gh_client_contract from "@thruputchain/client/contract";

const __gh_s = __gh_contract_spec.contractSpecString;

const __gh_entrypoints = {
  ERC20: {
    v0_1: {
      adjustAllowance: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("d5acf88949a80342")),
      allowance: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("d296058ebcf260cb")),
      deleteAllowance: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("dafe89d86eaf8ddf")),
      deleteBalance: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("2924d916f07d51aa")),
      getBalance: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("b921b642d31d7dac")),
      getBalanceOf: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("41ac95d6e06e2620")),
      initialize: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("18944c3aa4944671")),
      mint: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("f3f3bd9dede066a3")),
      totalSupply: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("2cbfcd0cb5c3f962")),
      transfer: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("63285b3523f9dc3f")),
      transferFrom: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("695be60513fcc294")),
    },
  },
  FlybyToken: {
    v0_1: {
      exit: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("4fd1c471b84d9773")),
      holdFor: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("7d7b41de8ed3dba2")),
      holdTimes: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("3655577b05e84844")),
      payOut: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("081ec4f8c9dd0ee3")),
    },
  },
} as const;

export namespace flyby_engine {

  export namespace v0_1 {

    export type StellarAddress =
      { case: "Account"; value: readonly [__gh_client_contract.FixedBytes<32>] }
      | { case: "Contract"; value: readonly [__gh_client_contract.FixedBytes<32>] };

    export interface ExitEvent extends __gh_client_contract.DecodedContractEvent<
      "ExitEvent",
      { "player": __gh_protocol.ContractAddress },
      { "to": __gh_codegen.flyby_engine$v0_1$StellarAddress; "amount": bigint; "total": bigint }
    > {}

    export interface ExitEventFilter {
      "player"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
    }

    export interface HoldEvent extends __gh_client_contract.DecodedContractEvent<
      "HoldEvent",
      { "holder": __gh_protocol.ContractAddress; "player": __gh_protocol.ContractAddress },
      { "id": bigint; "amount": bigint }
    > {}

    export interface HoldEventFilter {
      "holder"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
      "player"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
    }

    export interface HoldTimesEvent extends __gh_client_contract.DecodedContractEvent<
      "HoldTimesEvent",
      { "holder": __gh_protocol.ContractAddress },
      { "id": bigint; "times": bigint }
    > {}

    export interface HoldTimesEventFilter {
      "holder"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
    }
  }
}

export namespace thruput_erc20_if {

  export namespace v0_1 {

    export namespace error {

      export type ERC20Error = 1n | 2n | 3n | 4n | 5n | 100n;
    }

    export namespace events {

      export interface AllowanceChangeEvent extends __gh_client_contract.DecodedContractEvent<
        "AllowanceChangeEvent",
        { "owner": __gh_protocol.ContractAddress; "spender": __gh_protocol.ContractAddress },
        { "difference": bigint }
      > {}

      export interface AllowanceChangeEventFilter {
        "owner"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
        "spender"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
      }

      export interface AllowanceDeleteEvent extends __gh_client_contract.DecodedContractEvent<
        "AllowanceDeleteEvent",
        { "owner": __gh_protocol.ContractAddress; "spender": __gh_protocol.ContractAddress },
        { "removed": bigint }
      > {}

      export interface AllowanceDeleteEventFilter {
        "owner"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
        "spender"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
      }

      export interface MintEvent extends __gh_client_contract.DecodedContractEvent<
        "MintEvent",
        { "to": __gh_protocol.ContractAddress },
        { "amount": bigint }
      > {}

      export interface MintEventFilter {
        "to"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
      }

      export interface TransferEvent extends __gh_client_contract.DecodedContractEvent<
        "TransferEvent",
        { "from": __gh_protocol.ContractAddress; "to": __gh_protocol.ContractAddress },
        { "amount": bigint }
      > {}

      export interface TransferEventFilter {
        "from"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
        "to"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
      }
    }
  }
}

export namespace ERC20 {

  export namespace v0_1 {

    export interface AdjustAllowanceArgs {
      spender: __gh_protocol.ContractAddress;
      difference: bigint;
    }
    export type AdjustAllowanceResult = void;

    export interface AllowanceArgs {
      owner: __gh_protocol.ContractAddress;
      spender: __gh_protocol.ContractAddress;
    }
    export type AllowanceResult = bigint;

    export interface DeleteAllowanceArgs {
      spender: __gh_protocol.ContractAddress;
    }
    export type DeleteAllowanceResult = void;

    export type DeleteBalanceArgs = void;
    export type DeleteBalanceResult = void;

    export type GetBalanceArgs = void;
    export type GetBalanceResult = bigint;

    export interface GetBalanceOfArgs {
      addr: __gh_protocol.ContractAddress;
    }
    export type GetBalanceOfResult = bigint;

    export interface InitializeArgs {
      administrator: __gh_protocol.ContractAddress;
    }
    export type InitializeResult = void;

    export interface MintArgs {
      receiver: __gh_protocol.ContractAddress;
      amount: bigint;
    }
    export type MintResult = void;

    export type TotalSupplyArgs = void;
    export type TotalSupplyResult = bigint;

    export interface TransferArgs {
      receiver: __gh_protocol.ContractAddress;
      amount: bigint;
    }
    export type TransferResult = void;

    export interface TransferFromArgs {
      owner: __gh_protocol.ContractAddress;
      receiver: __gh_protocol.ContractAddress;
      amount: bigint;
    }
    export type TransferFromResult = void;

    export type DeclaredException =
      {
        kind: "declared";
        name: "ERC20Error";
        selector: 0xf63c8b1f5e7e2fe0n;
        value: __gh_codegen.thruput_erc20_if$v0_1$error$ERC20Error;
      };
    export type Exception = __gh_client_contract.ContractException<DeclaredException>;
  }
}

export namespace FlybyToken {

  export namespace v0_1 {

    export interface ExitArgs {
      to: __gh_codegen.flyby_engine$v0_1$StellarAddress;
      amount: bigint;
    }
    export type ExitResult = void;

    export interface HoldForArgs {
      id: bigint;
      player: __gh_protocol.ContractAddress;
      amount: bigint;
    }
    export type HoldForResult = void;

    export interface HoldTimesArgs {
      id: bigint;
      times: bigint;
    }
    export type HoldTimesResult = void;

    export interface PayOutArgs {
      to: __gh_codegen.flyby_engine$v0_1$StellarAddress;
      amount: bigint;
    }
    export type PayOutResult = void;

    export type DeclaredException = never;
    export type Exception = __gh_client_contract.ContractException<DeclaredException>;
  }
}

export const spec: __gh_client_contract.ContractSpec = {
  interfaces: [
    {
      name: __gh_s("ERC20"),
      vers: __gh_s("0.1.83"),
      throws: [
        { selector: 0xf63c8b1f5e7e2fe0n, ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("thruput-erc20-if"), major: __gh_s("0.1"), module_path: __gh_s("thruput_erc20_if::error"), declared: __gh_s("ERC20Error") }, args: [] } } },
      ],
      methods: [
        {
          name: __gh_s("adjust_allowance"),
          args: [
            { name: __gh_s("spender"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
            { name: __gh_s("difference"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("allowance"),
          args: [
            { name: __gh_s("owner"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
            { name: __gh_s("spender"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.I128 },
          effect: __gh_client_contract.ContractMethodEffect.EffectReadOnly,
        },
        {
          name: __gh_s("delete_allowance"),
          args: [
            { name: __gh_s("spender"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("delete_balance"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("get_balance"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.I128 },
          effect: __gh_client_contract.ContractMethodEffect.EffectReadOnly,
        },
        {
          name: __gh_s("get_balance_of"),
          args: [
            { name: __gh_s("addr"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.I128 },
          effect: __gh_client_contract.ContractMethodEffect.EffectReadOnly,
        },
        {
          name: __gh_s("initialize"),
          args: [
            { name: __gh_s("administrator"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("mint"),
          args: [
            { name: __gh_s("receiver"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
            { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("total_supply"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.I128 },
          effect: __gh_client_contract.ContractMethodEffect.EffectReadOnly,
        },
        {
          name: __gh_s("transfer"),
          args: [
            { name: __gh_s("receiver"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
            { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("transfer_from"),
          args: [
            { name: __gh_s("owner"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
            { name: __gh_s("receiver"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
            { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
      ],
    },
    {
      name: __gh_s("FlybyToken"),
      vers: __gh_s("0.1.0"),
      throws: [
      ],
      methods: [
        {
          name: __gh_s("exit"),
          args: [
            { name: __gh_s("to"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
            { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("hold_for"),
          args: [
            { name: __gh_s("id"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
            { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("hold_times"),
          args: [
            { name: __gh_s("id"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("times"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("pay_out"),
          args: [
            { name: __gh_s("to"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
            { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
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
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefEnum,
      enum_def: {
        name: { crate_name: __gh_s("thruput-erc20-if"), major: __gh_s("0.1"), module_path: __gh_s("thruput_erc20_if::error"), declared: __gh_s("ERC20Error") },
        variants: [
          { name: __gh_s("AlreadyInitialized"), value: 1n },
          { name: __gh_s("MustBeContractOwner"), value: 2n },
          { name: __gh_s("TooLarge"), value: 3n },
          { name: __gh_s("BalanceNotZero"), value: 4n },
          { name: __gh_s("NegativeAmount"), value: 5n },
          { name: __gh_s("Internal"), value: 100n },
        ],
      },
    },
  ],
  events: [
    {
      name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("ExitEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("cf6c179d8ca431aa046efbce76712e5faa444fbb6fcc78efde97488be3526ffa")),
      topics: [
        { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
      fields: [
        { name: __gh_s("to"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
        { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
        { name: __gh_s("total"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
      ],
    },
    {
      name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("HoldEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("02a820ba8c7286160f6b6b4a5343b0fa5bce4c6d67dde3889c69a893703b9823")),
      topics: [
        { name: __gh_s("holder"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
        { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
      fields: [
        { name: __gh_s("id"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
      ],
    },
    {
      name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("HoldTimesEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("f5b78c24f570741d959165983ab8a165847eea7205559698c82eac65343964e0")),
      topics: [
        { name: __gh_s("holder"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
      fields: [
        { name: __gh_s("id"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("times"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
      ],
    },
    {
      name: { crate_name: __gh_s("thruput-erc20-if"), major: __gh_s("0.1"), module_path: __gh_s("thruput_erc20_if::events"), declared: __gh_s("AllowanceChangeEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("b607e0e1095d9b516d05fdb9ed63e6717aec2740bda162dd0d6336d4a19335f7")),
      topics: [
        { name: __gh_s("owner"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
        { name: __gh_s("spender"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
      fields: [
        { name: __gh_s("difference"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
      ],
    },
    {
      name: { crate_name: __gh_s("thruput-erc20-if"), major: __gh_s("0.1"), module_path: __gh_s("thruput_erc20_if::events"), declared: __gh_s("AllowanceDeleteEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("9384f33409fa51703bb4dc8d7f5b87e469840866bde189d8a263c7b3be110872")),
      topics: [
        { name: __gh_s("owner"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
        { name: __gh_s("spender"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
      fields: [
        { name: __gh_s("removed"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
      ],
    },
    {
      name: { crate_name: __gh_s("thruput-erc20-if"), major: __gh_s("0.1"), module_path: __gh_s("thruput_erc20_if::events"), declared: __gh_s("MintEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("4e939db8b4598c749291f2b23802902094b3e6e5b0c4de6995429e25493287fc")),
      topics: [
        { name: __gh_s("to"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
      fields: [
        { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
      ],
    },
    {
      name: { crate_name: __gh_s("thruput-erc20-if"), major: __gh_s("0.1"), module_path: __gh_s("thruput_erc20_if::events"), declared: __gh_s("TransferEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("5229153abd7aabc422c9e2217845f087f3819787d3d72375155f4c65f2089cce")),
      topics: [
        { name: __gh_s("from"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
        { name: __gh_s("to"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
      fields: [
        { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
      ],
    },
  ],
};

const __gh_codecs = __gh_client_contract.createContractCodecContext(spec.type_defs);

export const ERC20 = {
  v0_1: {
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    adjustAllowance: __gh_client_contract.defineContractMethod<
      ERC20.v0_1.AdjustAllowanceArgs,
      ERC20.v0_1.AdjustAllowanceResult,
      ERC20.v0_1.DeclaredException
    >({
      interfaceName: "ERC20",
      interfaceVersion: "0.1.83",
      abiName: "adjust_allowance",
      publicName: "adjustAllowance",
      entrypoint: __gh_entrypoints.ERC20.v0_1.adjustAllowance,
      effect: spec.interfaces[0]!.methods[0]!.effect,
      args: [
        {
          abiName: "spender",
          publicName: "spender",
          type: spec.interfaces[0]!.methods[0]!.args[0]!.ty,
        },
        {
          abiName: "difference",
          publicName: "difference",
          type: spec.interfaces[0]!.methods[0]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[0]!.return_type,
      throws: [
        {
          selector: 0xf63c8b1f5e7e2fe0n,
          name: "ERC20Error",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: readOnly. Author declaration; not compiler/runtime enforced. */
    allowance: __gh_client_contract.defineContractMethod<
      ERC20.v0_1.AllowanceArgs,
      ERC20.v0_1.AllowanceResult,
      ERC20.v0_1.DeclaredException
    >({
      interfaceName: "ERC20",
      interfaceVersion: "0.1.83",
      abiName: "allowance",
      publicName: "allowance",
      entrypoint: __gh_entrypoints.ERC20.v0_1.allowance,
      effect: spec.interfaces[0]!.methods[1]!.effect,
      args: [
        {
          abiName: "owner",
          publicName: "owner",
          type: spec.interfaces[0]!.methods[1]!.args[0]!.ty,
        },
        {
          abiName: "spender",
          publicName: "spender",
          type: spec.interfaces[0]!.methods[1]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[1]!.return_type,
      throws: [
        {
          selector: 0xf63c8b1f5e7e2fe0n,
          name: "ERC20Error",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    deleteAllowance: __gh_client_contract.defineContractMethod<
      ERC20.v0_1.DeleteAllowanceArgs,
      ERC20.v0_1.DeleteAllowanceResult,
      ERC20.v0_1.DeclaredException
    >({
      interfaceName: "ERC20",
      interfaceVersion: "0.1.83",
      abiName: "delete_allowance",
      publicName: "deleteAllowance",
      entrypoint: __gh_entrypoints.ERC20.v0_1.deleteAllowance,
      effect: spec.interfaces[0]!.methods[2]!.effect,
      args: [
        {
          abiName: "spender",
          publicName: "spender",
          type: spec.interfaces[0]!.methods[2]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[2]!.return_type,
      throws: [
        {
          selector: 0xf63c8b1f5e7e2fe0n,
          name: "ERC20Error",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    deleteBalance: __gh_client_contract.defineContractMethod<
      ERC20.v0_1.DeleteBalanceArgs,
      ERC20.v0_1.DeleteBalanceResult,
      ERC20.v0_1.DeclaredException
    >({
      interfaceName: "ERC20",
      interfaceVersion: "0.1.83",
      abiName: "delete_balance",
      publicName: "deleteBalance",
      entrypoint: __gh_entrypoints.ERC20.v0_1.deleteBalance,
      effect: spec.interfaces[0]!.methods[3]!.effect,
      args: [
      ],
      returnType: spec.interfaces[0]!.methods[3]!.return_type,
      throws: [
        {
          selector: 0xf63c8b1f5e7e2fe0n,
          name: "ERC20Error",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: readOnly. Author declaration; not compiler/runtime enforced. */
    getBalance: __gh_client_contract.defineContractMethod<
      ERC20.v0_1.GetBalanceArgs,
      ERC20.v0_1.GetBalanceResult,
      ERC20.v0_1.DeclaredException
    >({
      interfaceName: "ERC20",
      interfaceVersion: "0.1.83",
      abiName: "get_balance",
      publicName: "getBalance",
      entrypoint: __gh_entrypoints.ERC20.v0_1.getBalance,
      effect: spec.interfaces[0]!.methods[4]!.effect,
      args: [
      ],
      returnType: spec.interfaces[0]!.methods[4]!.return_type,
      throws: [
        {
          selector: 0xf63c8b1f5e7e2fe0n,
          name: "ERC20Error",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: readOnly. Author declaration; not compiler/runtime enforced. */
    getBalanceOf: __gh_client_contract.defineContractMethod<
      ERC20.v0_1.GetBalanceOfArgs,
      ERC20.v0_1.GetBalanceOfResult,
      ERC20.v0_1.DeclaredException
    >({
      interfaceName: "ERC20",
      interfaceVersion: "0.1.83",
      abiName: "get_balance_of",
      publicName: "getBalanceOf",
      entrypoint: __gh_entrypoints.ERC20.v0_1.getBalanceOf,
      effect: spec.interfaces[0]!.methods[5]!.effect,
      args: [
        {
          abiName: "addr",
          publicName: "addr",
          type: spec.interfaces[0]!.methods[5]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[5]!.return_type,
      throws: [
        {
          selector: 0xf63c8b1f5e7e2fe0n,
          name: "ERC20Error",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    initialize: __gh_client_contract.defineContractMethod<
      ERC20.v0_1.InitializeArgs,
      ERC20.v0_1.InitializeResult,
      ERC20.v0_1.DeclaredException
    >({
      interfaceName: "ERC20",
      interfaceVersion: "0.1.83",
      abiName: "initialize",
      publicName: "initialize",
      entrypoint: __gh_entrypoints.ERC20.v0_1.initialize,
      effect: spec.interfaces[0]!.methods[6]!.effect,
      args: [
        {
          abiName: "administrator",
          publicName: "administrator",
          type: spec.interfaces[0]!.methods[6]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[6]!.return_type,
      throws: [
        {
          selector: 0xf63c8b1f5e7e2fe0n,
          name: "ERC20Error",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    mint: __gh_client_contract.defineContractMethod<
      ERC20.v0_1.MintArgs,
      ERC20.v0_1.MintResult,
      ERC20.v0_1.DeclaredException
    >({
      interfaceName: "ERC20",
      interfaceVersion: "0.1.83",
      abiName: "mint",
      publicName: "mint",
      entrypoint: __gh_entrypoints.ERC20.v0_1.mint,
      effect: spec.interfaces[0]!.methods[7]!.effect,
      args: [
        {
          abiName: "receiver",
          publicName: "receiver",
          type: spec.interfaces[0]!.methods[7]!.args[0]!.ty,
        },
        {
          abiName: "amount",
          publicName: "amount",
          type: spec.interfaces[0]!.methods[7]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[7]!.return_type,
      throws: [
        {
          selector: 0xf63c8b1f5e7e2fe0n,
          name: "ERC20Error",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: readOnly. Author declaration; not compiler/runtime enforced. */
    totalSupply: __gh_client_contract.defineContractMethod<
      ERC20.v0_1.TotalSupplyArgs,
      ERC20.v0_1.TotalSupplyResult,
      ERC20.v0_1.DeclaredException
    >({
      interfaceName: "ERC20",
      interfaceVersion: "0.1.83",
      abiName: "total_supply",
      publicName: "totalSupply",
      entrypoint: __gh_entrypoints.ERC20.v0_1.totalSupply,
      effect: spec.interfaces[0]!.methods[8]!.effect,
      args: [
      ],
      returnType: spec.interfaces[0]!.methods[8]!.return_type,
      throws: [
        {
          selector: 0xf63c8b1f5e7e2fe0n,
          name: "ERC20Error",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    transfer: __gh_client_contract.defineContractMethod<
      ERC20.v0_1.TransferArgs,
      ERC20.v0_1.TransferResult,
      ERC20.v0_1.DeclaredException
    >({
      interfaceName: "ERC20",
      interfaceVersion: "0.1.83",
      abiName: "transfer",
      publicName: "transfer",
      entrypoint: __gh_entrypoints.ERC20.v0_1.transfer,
      effect: spec.interfaces[0]!.methods[9]!.effect,
      args: [
        {
          abiName: "receiver",
          publicName: "receiver",
          type: spec.interfaces[0]!.methods[9]!.args[0]!.ty,
        },
        {
          abiName: "amount",
          publicName: "amount",
          type: spec.interfaces[0]!.methods[9]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[9]!.return_type,
      throws: [
        {
          selector: 0xf63c8b1f5e7e2fe0n,
          name: "ERC20Error",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    transferFrom: __gh_client_contract.defineContractMethod<
      ERC20.v0_1.TransferFromArgs,
      ERC20.v0_1.TransferFromResult,
      ERC20.v0_1.DeclaredException
    >({
      interfaceName: "ERC20",
      interfaceVersion: "0.1.83",
      abiName: "transfer_from",
      publicName: "transferFrom",
      entrypoint: __gh_entrypoints.ERC20.v0_1.transferFrom,
      effect: spec.interfaces[0]!.methods[10]!.effect,
      args: [
        {
          abiName: "owner",
          publicName: "owner",
          type: spec.interfaces[0]!.methods[10]!.args[0]!.ty,
        },
        {
          abiName: "receiver",
          publicName: "receiver",
          type: spec.interfaces[0]!.methods[10]!.args[1]!.ty,
        },
        {
          abiName: "amount",
          publicName: "amount",
          type: spec.interfaces[0]!.methods[10]!.args[2]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[10]!.return_type,
      throws: [
        {
          selector: 0xf63c8b1f5e7e2fe0n,
          name: "ERC20Error",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export const FlybyToken = {
  v0_1: {
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    exit: __gh_client_contract.defineContractMethod<
      FlybyToken.v0_1.ExitArgs,
      FlybyToken.v0_1.ExitResult,
      FlybyToken.v0_1.DeclaredException
    >({
      interfaceName: "FlybyToken",
      interfaceVersion: "0.1.0",
      abiName: "exit",
      publicName: "exit",
      entrypoint: __gh_entrypoints.FlybyToken.v0_1.exit,
      effect: spec.interfaces[1]!.methods[0]!.effect,
      args: [
        {
          abiName: "to",
          publicName: "to",
          type: spec.interfaces[1]!.methods[0]!.args[0]!.ty,
        },
        {
          abiName: "amount",
          publicName: "amount",
          type: spec.interfaces[1]!.methods[0]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[0]!.return_type,
      throws: [
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    holdFor: __gh_client_contract.defineContractMethod<
      FlybyToken.v0_1.HoldForArgs,
      FlybyToken.v0_1.HoldForResult,
      FlybyToken.v0_1.DeclaredException
    >({
      interfaceName: "FlybyToken",
      interfaceVersion: "0.1.0",
      abiName: "hold_for",
      publicName: "holdFor",
      entrypoint: __gh_entrypoints.FlybyToken.v0_1.holdFor,
      effect: spec.interfaces[1]!.methods[1]!.effect,
      args: [
        {
          abiName: "id",
          publicName: "id",
          type: spec.interfaces[1]!.methods[1]!.args[0]!.ty,
        },
        {
          abiName: "player",
          publicName: "player",
          type: spec.interfaces[1]!.methods[1]!.args[1]!.ty,
        },
        {
          abiName: "amount",
          publicName: "amount",
          type: spec.interfaces[1]!.methods[1]!.args[2]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[1]!.return_type,
      throws: [
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    holdTimes: __gh_client_contract.defineContractMethod<
      FlybyToken.v0_1.HoldTimesArgs,
      FlybyToken.v0_1.HoldTimesResult,
      FlybyToken.v0_1.DeclaredException
    >({
      interfaceName: "FlybyToken",
      interfaceVersion: "0.1.0",
      abiName: "hold_times",
      publicName: "holdTimes",
      entrypoint: __gh_entrypoints.FlybyToken.v0_1.holdTimes,
      effect: spec.interfaces[1]!.methods[2]!.effect,
      args: [
        {
          abiName: "id",
          publicName: "id",
          type: spec.interfaces[1]!.methods[2]!.args[0]!.ty,
        },
        {
          abiName: "times",
          publicName: "times",
          type: spec.interfaces[1]!.methods[2]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[2]!.return_type,
      throws: [
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    payOut: __gh_client_contract.defineContractMethod<
      FlybyToken.v0_1.PayOutArgs,
      FlybyToken.v0_1.PayOutResult,
      FlybyToken.v0_1.DeclaredException
    >({
      interfaceName: "FlybyToken",
      interfaceVersion: "0.1.0",
      abiName: "pay_out",
      publicName: "payOut",
      entrypoint: __gh_entrypoints.FlybyToken.v0_1.payOut,
      effect: spec.interfaces[1]!.methods[3]!.effect,
      args: [
        {
          abiName: "to",
          publicName: "to",
          type: spec.interfaces[1]!.methods[3]!.args[0]!.ty,
        },
        {
          abiName: "amount",
          publicName: "amount",
          type: spec.interfaces[1]!.methods[3]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[3]!.return_type,
      throws: [
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export const flyby_engine = {
  v0_1: {
    ExitEvent: __gh_client_contract.defineContractEvent<
      "ExitEvent",
      flyby_engine.v0_1.ExitEvent["topics"],
      flyby_engine.v0_1.ExitEvent["fields"],
      flyby_engine.v0_1.ExitEventFilter
    >({
      name: "ExitEvent",
      signature: spec.events[0]!.signature,
      topics: [
        {
          name: "player",
          type: spec.events[0]!.topics[0]!.ty,
          representation: "address",
        },
      ],
      fields: [
        { name: "to", type: spec.events[0]!.fields[0]!.ty },
        { name: "amount", type: spec.events[0]!.fields[1]!.ty },
        { name: "total", type: spec.events[0]!.fields[2]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    HoldEvent: __gh_client_contract.defineContractEvent<
      "HoldEvent",
      flyby_engine.v0_1.HoldEvent["topics"],
      flyby_engine.v0_1.HoldEvent["fields"],
      flyby_engine.v0_1.HoldEventFilter
    >({
      name: "HoldEvent",
      signature: spec.events[1]!.signature,
      topics: [
        {
          name: "holder",
          type: spec.events[1]!.topics[0]!.ty,
          representation: "address",
        },
        {
          name: "player",
          type: spec.events[1]!.topics[1]!.ty,
          representation: "address",
        },
      ],
      fields: [
        { name: "id", type: spec.events[1]!.fields[0]!.ty },
        { name: "amount", type: spec.events[1]!.fields[1]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    HoldTimesEvent: __gh_client_contract.defineContractEvent<
      "HoldTimesEvent",
      flyby_engine.v0_1.HoldTimesEvent["topics"],
      flyby_engine.v0_1.HoldTimesEvent["fields"],
      flyby_engine.v0_1.HoldTimesEventFilter
    >({
      name: "HoldTimesEvent",
      signature: spec.events[2]!.signature,
      topics: [
        {
          name: "holder",
          type: spec.events[2]!.topics[0]!.ty,
          representation: "address",
        },
      ],
      fields: [
        { name: "id", type: spec.events[2]!.fields[0]!.ty },
        { name: "times", type: spec.events[2]!.fields[1]!.ty },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export const thruput_erc20_if = {
  v0_1: {
    error: {
      ERC20Error: {
        "AlreadyInitialized": 1n,
        "MustBeContractOwner": 2n,
        "TooLarge": 3n,
        "BalanceNotZero": 4n,
        "NegativeAmount": 5n,
        "Internal": 100n,
      },
    },
    events: {
      AllowanceChangeEvent: __gh_client_contract.defineContractEvent<
        "AllowanceChangeEvent",
        thruput_erc20_if.v0_1.events.AllowanceChangeEvent["topics"],
        thruput_erc20_if.v0_1.events.AllowanceChangeEvent["fields"],
        thruput_erc20_if.v0_1.events.AllowanceChangeEventFilter
      >({
        name: "AllowanceChangeEvent",
        signature: spec.events[3]!.signature,
        topics: [
          {
            name: "owner",
            type: spec.events[3]!.topics[0]!.ty,
            representation: "address",
          },
          {
            name: "spender",
            type: spec.events[3]!.topics[1]!.ty,
            representation: "address",
          },
        ],
        fields: [
          { name: "difference", type: spec.events[3]!.fields[0]!.ty },
        ],
        codecs: __gh_codecs,
      }),
      AllowanceDeleteEvent: __gh_client_contract.defineContractEvent<
        "AllowanceDeleteEvent",
        thruput_erc20_if.v0_1.events.AllowanceDeleteEvent["topics"],
        thruput_erc20_if.v0_1.events.AllowanceDeleteEvent["fields"],
        thruput_erc20_if.v0_1.events.AllowanceDeleteEventFilter
      >({
        name: "AllowanceDeleteEvent",
        signature: spec.events[4]!.signature,
        topics: [
          {
            name: "owner",
            type: spec.events[4]!.topics[0]!.ty,
            representation: "address",
          },
          {
            name: "spender",
            type: spec.events[4]!.topics[1]!.ty,
            representation: "address",
          },
        ],
        fields: [
          { name: "removed", type: spec.events[4]!.fields[0]!.ty },
        ],
        codecs: __gh_codecs,
      }),
      MintEvent: __gh_client_contract.defineContractEvent<
        "MintEvent",
        thruput_erc20_if.v0_1.events.MintEvent["topics"],
        thruput_erc20_if.v0_1.events.MintEvent["fields"],
        thruput_erc20_if.v0_1.events.MintEventFilter
      >({
        name: "MintEvent",
        signature: spec.events[5]!.signature,
        topics: [
          {
            name: "to",
            type: spec.events[5]!.topics[0]!.ty,
            representation: "address",
          },
        ],
        fields: [
          { name: "amount", type: spec.events[5]!.fields[0]!.ty },
        ],
        codecs: __gh_codecs,
      }),
      TransferEvent: __gh_client_contract.defineContractEvent<
        "TransferEvent",
        thruput_erc20_if.v0_1.events.TransferEvent["topics"],
        thruput_erc20_if.v0_1.events.TransferEvent["fields"],
        thruput_erc20_if.v0_1.events.TransferEventFilter
      >({
        name: "TransferEvent",
        signature: spec.events[6]!.signature,
        topics: [
          {
            name: "from",
            type: spec.events[6]!.topics[0]!.ty,
            representation: "address",
          },
          {
            name: "to",
            type: spec.events[6]!.topics[1]!.ty,
            representation: "address",
          },
        ],
        fields: [
          { name: "amount", type: spec.events[6]!.fields[0]!.ty },
        ],
        codecs: __gh_codecs,
      }),
    },
  },
} as const;

export type ERC20Event = flyby_engine.v0_1.ExitEvent | flyby_engine.v0_1.HoldEvent | flyby_engine.v0_1.HoldTimesEvent | thruput_erc20_if.v0_1.events.AllowanceChangeEvent | thruput_erc20_if.v0_1.events.AllowanceDeleteEvent | thruput_erc20_if.v0_1.events.MintEvent | thruput_erc20_if.v0_1.events.TransferEvent;

export function decodeEvent(__gh_event: { topics: globalThis.Uint8Array[]; data: globalThis.Uint8Array }): ERC20Event | null {
  return flyby_engine.v0_1.ExitEvent.decode(__gh_event) ?? flyby_engine.v0_1.HoldEvent.decode(__gh_event) ?? flyby_engine.v0_1.HoldTimesEvent.decode(__gh_event) ?? thruput_erc20_if.v0_1.events.AllowanceChangeEvent.decode(__gh_event) ?? thruput_erc20_if.v0_1.events.AllowanceDeleteEvent.decode(__gh_event) ?? thruput_erc20_if.v0_1.events.MintEvent.decode(__gh_event) ?? thruput_erc20_if.v0_1.events.TransferEvent.decode(__gh_event);
}

// The types the namespaces above refer to, under names no declaration can capture.
export namespace __gh_codegen {
  export type flyby_engine$v0_1$StellarAddress = flyby_engine.v0_1.StellarAddress;
  export type thruput_erc20_if$v0_1$error$ERC20Error = thruput_erc20_if.v0_1.error.ERC20Error;
}
