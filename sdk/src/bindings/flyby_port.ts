// Generated from flyby_port.rv32a - FlybyPort interface v0.1.0
// DO NOT EDIT. Re-run codegen to update.

import * as __gh_protocol from "@thruputchain/protocol";
import * as __gh_protocol_utils from "@thruputchain/protocol/utils";
import * as __gh_contract_spec from "@thruputchain/contract-spec";
import * as __gh_client_contract from "@thruputchain/client/contract";

const __gh_s = __gh_contract_spec.contractSpecString;

const __gh_entrypoints = {
  FlybyPort: {
    v0_1: {
      act: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("9a4b01fa5b653cd1")),
      addToken: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("88bfe7c3d8524b16")),
      commit: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("06405523b704af21")),
      credit: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("9063b48b0538059f")),
      defer: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("06383c20886dc8e5")),
      delegation: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("9e32ed1d2afe5401")),
      initialize: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("1a89db9a36ebdbf7")),
      nextArrival: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("5dd4dea0cc40f514")),
      operator: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("593d1252acae4436")),
      receive: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("1e4d9dc212358433")),
      refuse: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("c26e8533b96fa5df")),
      release: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("fa8fe73f09046522")),
      token: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("af064df4f122fb28")),
    },
  },
} as const;

export namespace flyby_engine {

  export namespace v0_1 {

    export interface Delegation { "engine_app": __gh_protocol.ContractAddress; "app": __gh_codegen.flyby_engine$v0_1$StellarAddress; "key": globalThis.Uint8Array; "commits": bigint; }

    export type PortError = 1n | 2n | 3n | 4n | 5n;

    export type StellarAddress =
      { case: "Account"; value: readonly [__gh_client_contract.FixedBytes<32>] }
      | { case: "Contract"; value: readonly [__gh_client_contract.FixedBytes<32>] };

    export interface ActionEvent extends __gh_client_contract.DecodedContractEvent<
      "ActionEvent",
      { "delegation": bigint },
      { "app": __gh_codegen.flyby_engine$v0_1$StellarAddress; "contract": __gh_codegen.flyby_engine$v0_1$StellarAddress; "data": globalThis.Uint8Array }
    > {}

    export interface ActionEventFilter {
      "delegation"?: __gh_client_contract.ContractEventFilterValue<bigint>;
    }

    export interface CommitEvent extends __gh_client_contract.DecodedContractEvent<
      "CommitEvent",
      { "delegation": bigint },
      { "app": __gh_codegen.flyby_engine$v0_1$StellarAddress; "key": globalThis.Uint8Array; "number": bigint; "state": globalThis.Uint8Array; "release": boolean }
    > {}

    export interface CommitEventFilter {
      "delegation"?: __gh_client_contract.ContractEventFilterValue<bigint>;
    }

    export interface CreditEvent extends __gh_client_contract.DecodedContractEvent<
      "CreditEvent",
      { "arrival": bigint },
      { "stellar": __gh_codegen.flyby_engine$v0_1$StellarAddress; "token": __gh_protocol.ContractAddress; "player": __gh_protocol.ContractAddress; "amount": bigint }
    > {}

    export interface CreditEventFilter {
      "arrival"?: __gh_client_contract.ContractEventFilterValue<bigint>;
    }

    export interface ReceiveEvent extends __gh_client_contract.DecodedContractEvent<
      "ReceiveEvent",
      { "arrival": bigint },
      { "engine_app": __gh_protocol.ContractAddress; "app": __gh_codegen.flyby_engine$v0_1$StellarAddress; "key": globalThis.Uint8Array; "state": __gh_client_contract.FixedBytes<32>; "data": __gh_client_contract.FixedBytes<32> }
    > {}

    export interface ReceiveEventFilter {
      "arrival"?: __gh_client_contract.ContractEventFilterValue<bigint>;
    }

    export interface StateEvent extends __gh_client_contract.DecodedContractEvent<
      "StateEvent",
      { "delegation": bigint },
      { "part": globalThis.Uint8Array }
    > {}

    export interface StateEventFilter {
      "delegation"?: __gh_client_contract.ContractEventFilterValue<bigint>;
    }
  }
}

export namespace FlybyPort {

  export namespace v0_1 {

    export interface ActArgs {
      delegation: bigint;
      contract: __gh_codegen.flyby_engine$v0_1$StellarAddress;
      data: globalThis.Uint8Array;
    }
    export type ActResult = void;

    export interface AddTokenArgs {
      stellar: __gh_codegen.flyby_engine$v0_1$StellarAddress;
      token: __gh_protocol.ContractAddress;
    }
    export type AddTokenResult = void;

    export interface CommitArgs {
      delegation: bigint;
      state: globalThis.Uint8Array;
    }
    export type CommitResult = void;

    export interface CreditArgs {
      arrival: bigint;
      stellar: __gh_codegen.flyby_engine$v0_1$StellarAddress;
      player: __gh_protocol.ContractAddress;
      amount: bigint;
    }
    export type CreditResult = void;

    export interface DeferArgs {
      arrival: bigint;
    }
    export type DeferResult = void;

    export interface DelegationArgs {
      delegation: bigint;
    }
    export type DelegationResult = __gh_codegen.flyby_engine$v0_1$Delegation | null;

    export interface InitializeArgs {
      operator: __gh_protocol.ContractAddress;
    }
    export type InitializeResult = void;

    export type NextArrivalArgs = void;
    export type NextArrivalResult = bigint;

    export type OperatorArgs = void;
    export type OperatorResult = __gh_protocol.ContractAddress;

    export interface ReceiveArgs {
      arrival: bigint;
      engineApp: __gh_protocol.ContractAddress;
      app: __gh_codegen.flyby_engine$v0_1$StellarAddress;
      key: globalThis.Uint8Array;
      state: globalThis.Uint8Array;
      data: globalThis.Uint8Array;
    }
    export type ReceiveResult = void;

    export interface RefuseArgs {
      arrival: bigint;
      app: __gh_codegen.flyby_engine$v0_1$StellarAddress;
      key: globalThis.Uint8Array;
      state: globalThis.Uint8Array;
    }
    export type RefuseResult = void;

    export interface ReleaseArgs {
      delegation: bigint;
      state: globalThis.Uint8Array;
    }
    export type ReleaseResult = void;

    export interface TokenArgs {
      stellar: __gh_codegen.flyby_engine$v0_1$StellarAddress;
    }
    export type TokenResult = __gh_protocol.ContractAddress | null;

    export type DeclaredException =
      {
        kind: "declared";
        name: "PortError";
        selector: 0x4cbf28c557a67615n;
        value: __gh_codegen.flyby_engine$v0_1$PortError;
      };
    export type Exception = __gh_client_contract.ContractException<DeclaredException>;
  }
}

export const spec: __gh_client_contract.ContractSpec = {
  interfaces: [
    {
      name: __gh_s("FlybyPort"),
      vers: __gh_s("0.1.0"),
      throws: [
        { selector: 0x4cbf28c557a67615n, ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("PortError") }, args: [] } } },
      ],
      methods: [
        {
          name: __gh_s("act"),
          args: [
            { name: __gh_s("delegation"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("contract"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
            { name: __gh_s("data"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, max_len: 768n } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("add_token"),
          args: [
            { name: __gh_s("stellar"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
            { name: __gh_s("token"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("commit"),
          args: [
            { name: __gh_s("delegation"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("state"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, max_len: 4096n } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("credit"),
          args: [
            { name: __gh_s("arrival"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("stellar"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
            { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
            { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("defer"),
          args: [
            { name: __gh_s("arrival"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("delegation"),
          args: [
            { name: __gh_s("delegation"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Delegation") }, args: [] } } },
          effect: __gh_client_contract.ContractMethodEffect.EffectReadOnly,
        },
        {
          name: __gh_s("initialize"),
          args: [
            { name: __gh_s("operator"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("next_arrival"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.U64 },
          effect: __gh_client_contract.ContractMethodEffect.EffectReadOnly,
        },
        {
          name: __gh_s("operator"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Address },
          effect: __gh_client_contract.ContractMethodEffect.EffectReadOnly,
        },
        {
          name: __gh_s("receive"),
          args: [
            { name: __gh_s("arrival"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("engine_app"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
            { name: __gh_s("app"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
            { name: __gh_s("key"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, max_len: 128n } } },
            { name: __gh_s("state"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, max_len: 4096n } } },
            { name: __gh_s("data"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, max_len: 768n } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("refuse"),
          args: [
            { name: __gh_s("arrival"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("app"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
            { name: __gh_s("key"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, max_len: 128n } } },
            { name: __gh_s("state"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, max_len: 4096n } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("release"),
          args: [
            { name: __gh_s("delegation"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("state"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, max_len: 4096n } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("token"),
          args: [
            { name: __gh_s("stellar"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Address } },
          effect: __gh_client_contract.ContractMethodEffect.EffectReadOnly,
        },
      ],
    },
  ],
  type_defs: [
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Delegation") },
        type_params: [],
        fields: [
          { name: __gh_s("engine_app"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("app"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
          { name: __gh_s("key"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, max_len: 128n } } },
          { name: __gh_s("commits"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefEnum,
      enum_def: {
        name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("PortError") },
        variants: [
          { name: __gh_s("AlreadyInitialized"), value: 1n },
          { name: __gh_s("NotOperator"), value: 2n },
          { name: __gh_s("WrongArrival"), value: 3n },
          { name: __gh_s("NotYourRecord"), value: 4n },
          { name: __gh_s("UnknownToken"), value: 5n },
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
      name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("ActionEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("b2a6ab83dcc8a151df28b05c6e87109d15f07a2e745cd55860516a850f8585cf")),
      topics: [
        { name: __gh_s("delegation"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
      ],
      fields: [
        { name: __gh_s("app"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
        { name: __gh_s("contract"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
        { name: __gh_s("data"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, max_len: 768n } } },
      ],
    },
    {
      name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("CommitEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("704401225644ae862def95305e5bb567b4f723363a0e8e4ac8d5ce22a7820c1d")),
      topics: [
        { name: __gh_s("delegation"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
      ],
      fields: [
        { name: __gh_s("app"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
        { name: __gh_s("key"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, max_len: 128n } } },
        { name: __gh_s("number"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("state"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, max_len: 768n } } },
        { name: __gh_s("release"), ty: { v: __gh_contract_spec.ContractTypeKind.Bool } },
      ],
    },
    {
      name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("CreditEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("0c4cedee8d43d206f2b60df652320989bc42966f4af84621fd77beeb4cd04ce5")),
      topics: [
        { name: __gh_s("arrival"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
      ],
      fields: [
        { name: __gh_s("stellar"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
        { name: __gh_s("token"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
        { name: __gh_s("player"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
        { name: __gh_s("amount"), ty: { v: __gh_contract_spec.ContractTypeKind.I128 } },
      ],
    },
    {
      name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("ReceiveEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("92fe8f02828507cd67963ec12961452d6046c902f2a95266aeb0ba5939f8053a")),
      topics: [
        { name: __gh_s("arrival"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
      ],
      fields: [
        { name: __gh_s("engine_app"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
        { name: __gh_s("app"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
        { name: __gh_s("key"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, max_len: 128n } } },
        { name: __gh_s("state"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
        { name: __gh_s("data"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
      ],
    },
    {
      name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StateEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("2b89cdf17187f6648961a756ea79f247772aaa7d41688d78b01dab1f47602a81")),
      topics: [
        { name: __gh_s("delegation"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
      ],
      fields: [
        { name: __gh_s("part"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, max_len: 768n } } },
      ],
    },
  ],
};

const __gh_codecs = __gh_client_contract.createContractCodecContext(spec.type_defs);

export const FlybyPort = {
  v0_1: {
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    act: __gh_client_contract.defineContractMethod<
      FlybyPort.v0_1.ActArgs,
      FlybyPort.v0_1.ActResult,
      FlybyPort.v0_1.DeclaredException
    >({
      interfaceName: "FlybyPort",
      interfaceVersion: "0.1.0",
      abiName: "act",
      publicName: "act",
      entrypoint: __gh_entrypoints.FlybyPort.v0_1.act,
      effect: spec.interfaces[0]!.methods[0]!.effect,
      args: [
        {
          abiName: "delegation",
          publicName: "delegation",
          type: spec.interfaces[0]!.methods[0]!.args[0]!.ty,
        },
        {
          abiName: "contract",
          publicName: "contract",
          type: spec.interfaces[0]!.methods[0]!.args[1]!.ty,
        },
        {
          abiName: "data",
          publicName: "data",
          type: spec.interfaces[0]!.methods[0]!.args[2]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[0]!.return_type,
      throws: [
        {
          selector: 0x4cbf28c557a67615n,
          name: "PortError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    addToken: __gh_client_contract.defineContractMethod<
      FlybyPort.v0_1.AddTokenArgs,
      FlybyPort.v0_1.AddTokenResult,
      FlybyPort.v0_1.DeclaredException
    >({
      interfaceName: "FlybyPort",
      interfaceVersion: "0.1.0",
      abiName: "add_token",
      publicName: "addToken",
      entrypoint: __gh_entrypoints.FlybyPort.v0_1.addToken,
      effect: spec.interfaces[0]!.methods[1]!.effect,
      args: [
        {
          abiName: "stellar",
          publicName: "stellar",
          type: spec.interfaces[0]!.methods[1]!.args[0]!.ty,
        },
        {
          abiName: "token",
          publicName: "token",
          type: spec.interfaces[0]!.methods[1]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[1]!.return_type,
      throws: [
        {
          selector: 0x4cbf28c557a67615n,
          name: "PortError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    commit: __gh_client_contract.defineContractMethod<
      FlybyPort.v0_1.CommitArgs,
      FlybyPort.v0_1.CommitResult,
      FlybyPort.v0_1.DeclaredException
    >({
      interfaceName: "FlybyPort",
      interfaceVersion: "0.1.0",
      abiName: "commit",
      publicName: "commit",
      entrypoint: __gh_entrypoints.FlybyPort.v0_1.commit,
      effect: spec.interfaces[0]!.methods[2]!.effect,
      args: [
        {
          abiName: "delegation",
          publicName: "delegation",
          type: spec.interfaces[0]!.methods[2]!.args[0]!.ty,
        },
        {
          abiName: "state",
          publicName: "state",
          type: spec.interfaces[0]!.methods[2]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[2]!.return_type,
      throws: [
        {
          selector: 0x4cbf28c557a67615n,
          name: "PortError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    credit: __gh_client_contract.defineContractMethod<
      FlybyPort.v0_1.CreditArgs,
      FlybyPort.v0_1.CreditResult,
      FlybyPort.v0_1.DeclaredException
    >({
      interfaceName: "FlybyPort",
      interfaceVersion: "0.1.0",
      abiName: "credit",
      publicName: "credit",
      entrypoint: __gh_entrypoints.FlybyPort.v0_1.credit,
      effect: spec.interfaces[0]!.methods[3]!.effect,
      args: [
        {
          abiName: "arrival",
          publicName: "arrival",
          type: spec.interfaces[0]!.methods[3]!.args[0]!.ty,
        },
        {
          abiName: "stellar",
          publicName: "stellar",
          type: spec.interfaces[0]!.methods[3]!.args[1]!.ty,
        },
        {
          abiName: "player",
          publicName: "player",
          type: spec.interfaces[0]!.methods[3]!.args[2]!.ty,
        },
        {
          abiName: "amount",
          publicName: "amount",
          type: spec.interfaces[0]!.methods[3]!.args[3]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[3]!.return_type,
      throws: [
        {
          selector: 0x4cbf28c557a67615n,
          name: "PortError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    defer: __gh_client_contract.defineContractMethod<
      FlybyPort.v0_1.DeferArgs,
      FlybyPort.v0_1.DeferResult,
      FlybyPort.v0_1.DeclaredException
    >({
      interfaceName: "FlybyPort",
      interfaceVersion: "0.1.0",
      abiName: "defer",
      publicName: "defer",
      entrypoint: __gh_entrypoints.FlybyPort.v0_1.defer,
      effect: spec.interfaces[0]!.methods[4]!.effect,
      args: [
        {
          abiName: "arrival",
          publicName: "arrival",
          type: spec.interfaces[0]!.methods[4]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[4]!.return_type,
      throws: [
        {
          selector: 0x4cbf28c557a67615n,
          name: "PortError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: readOnly. Author declaration; not compiler/runtime enforced. */
    delegation: __gh_client_contract.defineContractMethod<
      FlybyPort.v0_1.DelegationArgs,
      FlybyPort.v0_1.DelegationResult,
      FlybyPort.v0_1.DeclaredException
    >({
      interfaceName: "FlybyPort",
      interfaceVersion: "0.1.0",
      abiName: "delegation",
      publicName: "delegation",
      entrypoint: __gh_entrypoints.FlybyPort.v0_1.delegation,
      effect: spec.interfaces[0]!.methods[5]!.effect,
      args: [
        {
          abiName: "delegation",
          publicName: "delegation",
          type: spec.interfaces[0]!.methods[5]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[5]!.return_type,
      throws: [
        {
          selector: 0x4cbf28c557a67615n,
          name: "PortError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    initialize: __gh_client_contract.defineContractMethod<
      FlybyPort.v0_1.InitializeArgs,
      FlybyPort.v0_1.InitializeResult,
      FlybyPort.v0_1.DeclaredException
    >({
      interfaceName: "FlybyPort",
      interfaceVersion: "0.1.0",
      abiName: "initialize",
      publicName: "initialize",
      entrypoint: __gh_entrypoints.FlybyPort.v0_1.initialize,
      effect: spec.interfaces[0]!.methods[6]!.effect,
      args: [
        {
          abiName: "operator",
          publicName: "operator",
          type: spec.interfaces[0]!.methods[6]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[6]!.return_type,
      throws: [
        {
          selector: 0x4cbf28c557a67615n,
          name: "PortError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: readOnly. Author declaration; not compiler/runtime enforced. */
    nextArrival: __gh_client_contract.defineContractMethod<
      FlybyPort.v0_1.NextArrivalArgs,
      FlybyPort.v0_1.NextArrivalResult,
      FlybyPort.v0_1.DeclaredException
    >({
      interfaceName: "FlybyPort",
      interfaceVersion: "0.1.0",
      abiName: "next_arrival",
      publicName: "nextArrival",
      entrypoint: __gh_entrypoints.FlybyPort.v0_1.nextArrival,
      effect: spec.interfaces[0]!.methods[7]!.effect,
      args: [
      ],
      returnType: spec.interfaces[0]!.methods[7]!.return_type,
      throws: [
        {
          selector: 0x4cbf28c557a67615n,
          name: "PortError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: readOnly. Author declaration; not compiler/runtime enforced. */
    operator: __gh_client_contract.defineContractMethod<
      FlybyPort.v0_1.OperatorArgs,
      FlybyPort.v0_1.OperatorResult,
      FlybyPort.v0_1.DeclaredException
    >({
      interfaceName: "FlybyPort",
      interfaceVersion: "0.1.0",
      abiName: "operator",
      publicName: "operator",
      entrypoint: __gh_entrypoints.FlybyPort.v0_1.operator,
      effect: spec.interfaces[0]!.methods[8]!.effect,
      args: [
      ],
      returnType: spec.interfaces[0]!.methods[8]!.return_type,
      throws: [
        {
          selector: 0x4cbf28c557a67615n,
          name: "PortError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    receive: __gh_client_contract.defineContractMethod<
      FlybyPort.v0_1.ReceiveArgs,
      FlybyPort.v0_1.ReceiveResult,
      FlybyPort.v0_1.DeclaredException
    >({
      interfaceName: "FlybyPort",
      interfaceVersion: "0.1.0",
      abiName: "receive",
      publicName: "receive",
      entrypoint: __gh_entrypoints.FlybyPort.v0_1.receive,
      effect: spec.interfaces[0]!.methods[9]!.effect,
      args: [
        {
          abiName: "arrival",
          publicName: "arrival",
          type: spec.interfaces[0]!.methods[9]!.args[0]!.ty,
        },
        {
          abiName: "engine_app",
          publicName: "engineApp",
          type: spec.interfaces[0]!.methods[9]!.args[1]!.ty,
        },
        {
          abiName: "app",
          publicName: "app",
          type: spec.interfaces[0]!.methods[9]!.args[2]!.ty,
        },
        {
          abiName: "key",
          publicName: "key",
          type: spec.interfaces[0]!.methods[9]!.args[3]!.ty,
        },
        {
          abiName: "state",
          publicName: "state",
          type: spec.interfaces[0]!.methods[9]!.args[4]!.ty,
        },
        {
          abiName: "data",
          publicName: "data",
          type: spec.interfaces[0]!.methods[9]!.args[5]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[9]!.return_type,
      throws: [
        {
          selector: 0x4cbf28c557a67615n,
          name: "PortError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    refuse: __gh_client_contract.defineContractMethod<
      FlybyPort.v0_1.RefuseArgs,
      FlybyPort.v0_1.RefuseResult,
      FlybyPort.v0_1.DeclaredException
    >({
      interfaceName: "FlybyPort",
      interfaceVersion: "0.1.0",
      abiName: "refuse",
      publicName: "refuse",
      entrypoint: __gh_entrypoints.FlybyPort.v0_1.refuse,
      effect: spec.interfaces[0]!.methods[10]!.effect,
      args: [
        {
          abiName: "arrival",
          publicName: "arrival",
          type: spec.interfaces[0]!.methods[10]!.args[0]!.ty,
        },
        {
          abiName: "app",
          publicName: "app",
          type: spec.interfaces[0]!.methods[10]!.args[1]!.ty,
        },
        {
          abiName: "key",
          publicName: "key",
          type: spec.interfaces[0]!.methods[10]!.args[2]!.ty,
        },
        {
          abiName: "state",
          publicName: "state",
          type: spec.interfaces[0]!.methods[10]!.args[3]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[10]!.return_type,
      throws: [
        {
          selector: 0x4cbf28c557a67615n,
          name: "PortError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    release: __gh_client_contract.defineContractMethod<
      FlybyPort.v0_1.ReleaseArgs,
      FlybyPort.v0_1.ReleaseResult,
      FlybyPort.v0_1.DeclaredException
    >({
      interfaceName: "FlybyPort",
      interfaceVersion: "0.1.0",
      abiName: "release",
      publicName: "release",
      entrypoint: __gh_entrypoints.FlybyPort.v0_1.release,
      effect: spec.interfaces[0]!.methods[11]!.effect,
      args: [
        {
          abiName: "delegation",
          publicName: "delegation",
          type: spec.interfaces[0]!.methods[11]!.args[0]!.ty,
        },
        {
          abiName: "state",
          publicName: "state",
          type: spec.interfaces[0]!.methods[11]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[11]!.return_type,
      throws: [
        {
          selector: 0x4cbf28c557a67615n,
          name: "PortError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: readOnly. Author declaration; not compiler/runtime enforced. */
    token: __gh_client_contract.defineContractMethod<
      FlybyPort.v0_1.TokenArgs,
      FlybyPort.v0_1.TokenResult,
      FlybyPort.v0_1.DeclaredException
    >({
      interfaceName: "FlybyPort",
      interfaceVersion: "0.1.0",
      abiName: "token",
      publicName: "token",
      entrypoint: __gh_entrypoints.FlybyPort.v0_1.token,
      effect: spec.interfaces[0]!.methods[12]!.effect,
      args: [
        {
          abiName: "stellar",
          publicName: "stellar",
          type: spec.interfaces[0]!.methods[12]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[12]!.return_type,
      throws: [
        {
          selector: 0x4cbf28c557a67615n,
          name: "PortError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export const flyby_engine = {
  v0_1: {
    ActionEvent: __gh_client_contract.defineContractEvent<
      "ActionEvent",
      flyby_engine.v0_1.ActionEvent["topics"],
      flyby_engine.v0_1.ActionEvent["fields"],
      flyby_engine.v0_1.ActionEventFilter
    >({
      name: "ActionEvent",
      signature: spec.events[0]!.signature,
      topics: [
        {
          name: "delegation",
          type: spec.events[0]!.topics[0]!.ty,
          representation: "u64",
        },
      ],
      fields: [
        { name: "app", type: spec.events[0]!.fields[0]!.ty },
        { name: "contract", type: spec.events[0]!.fields[1]!.ty },
        { name: "data", type: spec.events[0]!.fields[2]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    CommitEvent: __gh_client_contract.defineContractEvent<
      "CommitEvent",
      flyby_engine.v0_1.CommitEvent["topics"],
      flyby_engine.v0_1.CommitEvent["fields"],
      flyby_engine.v0_1.CommitEventFilter
    >({
      name: "CommitEvent",
      signature: spec.events[1]!.signature,
      topics: [
        {
          name: "delegation",
          type: spec.events[1]!.topics[0]!.ty,
          representation: "u64",
        },
      ],
      fields: [
        { name: "app", type: spec.events[1]!.fields[0]!.ty },
        { name: "key", type: spec.events[1]!.fields[1]!.ty },
        { name: "number", type: spec.events[1]!.fields[2]!.ty },
        { name: "state", type: spec.events[1]!.fields[3]!.ty },
        { name: "release", type: spec.events[1]!.fields[4]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    CreditEvent: __gh_client_contract.defineContractEvent<
      "CreditEvent",
      flyby_engine.v0_1.CreditEvent["topics"],
      flyby_engine.v0_1.CreditEvent["fields"],
      flyby_engine.v0_1.CreditEventFilter
    >({
      name: "CreditEvent",
      signature: spec.events[2]!.signature,
      topics: [
        {
          name: "arrival",
          type: spec.events[2]!.topics[0]!.ty,
          representation: "u64",
        },
      ],
      fields: [
        { name: "stellar", type: spec.events[2]!.fields[0]!.ty },
        { name: "token", type: spec.events[2]!.fields[1]!.ty },
        { name: "player", type: spec.events[2]!.fields[2]!.ty },
        { name: "amount", type: spec.events[2]!.fields[3]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    PortError: {
      "AlreadyInitialized": 1n,
      "NotOperator": 2n,
      "WrongArrival": 3n,
      "NotYourRecord": 4n,
      "UnknownToken": 5n,
    },
    ReceiveEvent: __gh_client_contract.defineContractEvent<
      "ReceiveEvent",
      flyby_engine.v0_1.ReceiveEvent["topics"],
      flyby_engine.v0_1.ReceiveEvent["fields"],
      flyby_engine.v0_1.ReceiveEventFilter
    >({
      name: "ReceiveEvent",
      signature: spec.events[3]!.signature,
      topics: [
        {
          name: "arrival",
          type: spec.events[3]!.topics[0]!.ty,
          representation: "u64",
        },
      ],
      fields: [
        { name: "engine_app", type: spec.events[3]!.fields[0]!.ty },
        { name: "app", type: spec.events[3]!.fields[1]!.ty },
        { name: "key", type: spec.events[3]!.fields[2]!.ty },
        { name: "state", type: spec.events[3]!.fields[3]!.ty },
        { name: "data", type: spec.events[3]!.fields[4]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    StateEvent: __gh_client_contract.defineContractEvent<
      "StateEvent",
      flyby_engine.v0_1.StateEvent["topics"],
      flyby_engine.v0_1.StateEvent["fields"],
      flyby_engine.v0_1.StateEventFilter
    >({
      name: "StateEvent",
      signature: spec.events[4]!.signature,
      topics: [
        {
          name: "delegation",
          type: spec.events[4]!.topics[0]!.ty,
          representation: "u64",
        },
      ],
      fields: [
        { name: "part", type: spec.events[4]!.fields[0]!.ty },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export type FlybyPortEvent = flyby_engine.v0_1.ActionEvent | flyby_engine.v0_1.CommitEvent | flyby_engine.v0_1.CreditEvent | flyby_engine.v0_1.ReceiveEvent | flyby_engine.v0_1.StateEvent;

export function decodeEvent(__gh_event: { topics: globalThis.Uint8Array[]; data: globalThis.Uint8Array }): FlybyPortEvent | null {
  return flyby_engine.v0_1.ActionEvent.decode(__gh_event) ?? flyby_engine.v0_1.CommitEvent.decode(__gh_event) ?? flyby_engine.v0_1.CreditEvent.decode(__gh_event) ?? flyby_engine.v0_1.ReceiveEvent.decode(__gh_event) ?? flyby_engine.v0_1.StateEvent.decode(__gh_event);
}

// The types the namespaces above refer to, under names no declaration can capture.
export namespace __gh_codegen {
  export type flyby_engine$v0_1$Delegation = flyby_engine.v0_1.Delegation;
  export type flyby_engine$v0_1$PortError = flyby_engine.v0_1.PortError;
  export type flyby_engine$v0_1$StellarAddress = flyby_engine.v0_1.StellarAddress;
}
