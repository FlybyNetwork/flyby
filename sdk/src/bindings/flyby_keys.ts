// Generated from flyby_keys.rv32a - FlybyKeys interface v0.1.0
// DO NOT EDIT. Re-run codegen to update.

import * as __gh_protocol from "@thruputchain/protocol";
import * as __gh_protocol_utils from "@thruputchain/protocol/utils";
import * as __gh_contract_spec from "@thruputchain/contract-spec";
import * as __gh_client_contract from "@thruputchain/client/contract";

const __gh_s = __gh_contract_spec.contractSpecString;

const __gh_entrypoints = {
  FlybyKeys: {
    v0_1: {
      account: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("4d616800951bd8b4")),
      allow: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("f72332ca585f854a")),
      initialize: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("92ed0921fa0927bb")),
      leave: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("9123e5ee11c515d1")),
      place: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("8d43879c39ba8f86")),
    },
  },
} as const;

export namespace flyby_engine {

  export namespace v0_1 {

    export type KeysError = 1n | 2n | 3n | 4n | 5n;

    export interface Pass { "account": __gh_client_contract.FixedBytes<32>; "issued": bigint; "ends": bigint; }

    export type StellarAddress =
      { case: "Account"; value: readonly [__gh_client_contract.FixedBytes<32>] }
      | { case: "Contract"; value: readonly [__gh_client_contract.FixedBytes<32>] };

    export interface PassEvent extends __gh_client_contract.DecodedContractEvent<
      "PassEvent",
      { "app": __gh_protocol.ContractAddress; "key": __gh_protocol.ContractAddress },
      { "account": __gh_client_contract.FixedBytes<32>; "ends": bigint }
    > {}

    export interface PassEventFilter {
      "app"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
      "key"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
    }
  }
}

export namespace FlybyKeys {

  export namespace v0_1 {

    export interface AccountArgs {
      app: __gh_protocol.ContractAddress;
      key: __gh_protocol.ContractAddress;
    }
    export type AccountResult = __gh_codegen.flyby_engine$v0_1$StellarAddress | null;

    export interface AllowArgs {
      app: __gh_protocol.ContractAddress;
      pass: __gh_codegen.flyby_engine$v0_1$Pass;
      signature: __gh_client_contract.FixedBytes<64>;
    }
    export type AllowResult = void;

    export interface InitializeArgs {
      place: globalThis.Uint8Array;
    }
    export type InitializeResult = void;

    export interface LeaveArgs {
      app: __gh_protocol.ContractAddress;
    }
    export type LeaveResult = void;

    export type PlaceArgs = void;
    export type PlaceResult = globalThis.Uint8Array;

    export type DeclaredException =
      {
        kind: "declared";
        name: "KeysError";
        selector: 0xcd878b3911d288e3n;
        value: __gh_codegen.flyby_engine$v0_1$KeysError;
      };
    export type Exception = __gh_client_contract.ContractException<DeclaredException>;
  }
}

export const spec: __gh_client_contract.ContractSpec = {
  interfaces: [
    {
      name: __gh_s("FlybyKeys"),
      vers: __gh_s("0.1.0"),
      throws: [
        { selector: 0xcd878b3911d288e3n, ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("KeysError") }, args: [] } } },
      ],
      methods: [
        {
          name: __gh_s("account"),
          args: [
            { name: __gh_s("app"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
            { name: __gh_s("key"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
          effect: __gh_client_contract.ContractMethodEffect.EffectReadOnly,
        },
        {
          name: __gh_s("allow"),
          args: [
            { name: __gh_s("app"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
            { name: __gh_s("pass"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Pass") }, args: [] } } },
            { name: __gh_s("signature"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 64n } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("initialize"),
          args: [
            { name: __gh_s("place"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, max_len: 128n } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("leave"),
          args: [
            { name: __gh_s("app"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("place"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, max_len: 128n } },
          effect: __gh_client_contract.ContractMethodEffect.EffectReadOnly,
        },
      ],
    },
  ],
  type_defs: [
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefEnum,
      enum_def: {
        name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("KeysError") },
        variants: [
          { name: __gh_s("AlreadyInitialized"), value: 1n },
          { name: __gh_s("BadTime"), value: 2n },
          { name: __gh_s("BadSignature"), value: 3n },
          { name: __gh_s("Replaced"), value: 4n },
          { name: __gh_s("NoPass"), value: 5n },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Pass") },
        type_params: [],
        fields: [
          { name: __gh_s("account"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
          { name: __gh_s("issued"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("ends"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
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
      name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("PassEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("c0b4767bc77ea043347ec3d829e9374286e3547355bef37d1c39d9cc6e9d07fe")),
      topics: [
        { name: __gh_s("app"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
        { name: __gh_s("key"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
      fields: [
        { name: __gh_s("account"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
        { name: __gh_s("ends"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
      ],
    },
  ],
};

const __gh_codecs = __gh_client_contract.createContractCodecContext(spec.type_defs);

export const FlybyKeys = {
  v0_1: {
    /** Declared effect: readOnly. Author declaration; not compiler/runtime enforced. */
    account: __gh_client_contract.defineContractMethod<
      FlybyKeys.v0_1.AccountArgs,
      FlybyKeys.v0_1.AccountResult,
      FlybyKeys.v0_1.DeclaredException
    >({
      interfaceName: "FlybyKeys",
      interfaceVersion: "0.1.0",
      abiName: "account",
      publicName: "account",
      entrypoint: __gh_entrypoints.FlybyKeys.v0_1.account,
      effect: spec.interfaces[0]!.methods[0]!.effect,
      args: [
        {
          abiName: "app",
          publicName: "app",
          type: spec.interfaces[0]!.methods[0]!.args[0]!.ty,
        },
        {
          abiName: "key",
          publicName: "key",
          type: spec.interfaces[0]!.methods[0]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[0]!.return_type,
      throws: [
        {
          selector: 0xcd878b3911d288e3n,
          name: "KeysError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    allow: __gh_client_contract.defineContractMethod<
      FlybyKeys.v0_1.AllowArgs,
      FlybyKeys.v0_1.AllowResult,
      FlybyKeys.v0_1.DeclaredException
    >({
      interfaceName: "FlybyKeys",
      interfaceVersion: "0.1.0",
      abiName: "allow",
      publicName: "allow",
      entrypoint: __gh_entrypoints.FlybyKeys.v0_1.allow,
      effect: spec.interfaces[0]!.methods[1]!.effect,
      args: [
        {
          abiName: "app",
          publicName: "app",
          type: spec.interfaces[0]!.methods[1]!.args[0]!.ty,
        },
        {
          abiName: "pass",
          publicName: "pass",
          type: spec.interfaces[0]!.methods[1]!.args[1]!.ty,
        },
        {
          abiName: "signature",
          publicName: "signature",
          type: spec.interfaces[0]!.methods[1]!.args[2]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[1]!.return_type,
      throws: [
        {
          selector: 0xcd878b3911d288e3n,
          name: "KeysError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    initialize: __gh_client_contract.defineContractMethod<
      FlybyKeys.v0_1.InitializeArgs,
      FlybyKeys.v0_1.InitializeResult,
      FlybyKeys.v0_1.DeclaredException
    >({
      interfaceName: "FlybyKeys",
      interfaceVersion: "0.1.0",
      abiName: "initialize",
      publicName: "initialize",
      entrypoint: __gh_entrypoints.FlybyKeys.v0_1.initialize,
      effect: spec.interfaces[0]!.methods[2]!.effect,
      args: [
        {
          abiName: "place",
          publicName: "place",
          type: spec.interfaces[0]!.methods[2]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[2]!.return_type,
      throws: [
        {
          selector: 0xcd878b3911d288e3n,
          name: "KeysError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    leave: __gh_client_contract.defineContractMethod<
      FlybyKeys.v0_1.LeaveArgs,
      FlybyKeys.v0_1.LeaveResult,
      FlybyKeys.v0_1.DeclaredException
    >({
      interfaceName: "FlybyKeys",
      interfaceVersion: "0.1.0",
      abiName: "leave",
      publicName: "leave",
      entrypoint: __gh_entrypoints.FlybyKeys.v0_1.leave,
      effect: spec.interfaces[0]!.methods[3]!.effect,
      args: [
        {
          abiName: "app",
          publicName: "app",
          type: spec.interfaces[0]!.methods[3]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[3]!.return_type,
      throws: [
        {
          selector: 0xcd878b3911d288e3n,
          name: "KeysError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: readOnly. Author declaration; not compiler/runtime enforced. */
    place: __gh_client_contract.defineContractMethod<
      FlybyKeys.v0_1.PlaceArgs,
      FlybyKeys.v0_1.PlaceResult,
      FlybyKeys.v0_1.DeclaredException
    >({
      interfaceName: "FlybyKeys",
      interfaceVersion: "0.1.0",
      abiName: "place",
      publicName: "place",
      entrypoint: __gh_entrypoints.FlybyKeys.v0_1.place,
      effect: spec.interfaces[0]!.methods[4]!.effect,
      args: [
      ],
      returnType: spec.interfaces[0]!.methods[4]!.return_type,
      throws: [
        {
          selector: 0xcd878b3911d288e3n,
          name: "KeysError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export const flyby_engine = {
  v0_1: {
    KeysError: {
      "AlreadyInitialized": 1n,
      "BadTime": 2n,
      "BadSignature": 3n,
      "Replaced": 4n,
      "NoPass": 5n,
    },
    PassEvent: __gh_client_contract.defineContractEvent<
      "PassEvent",
      flyby_engine.v0_1.PassEvent["topics"],
      flyby_engine.v0_1.PassEvent["fields"],
      flyby_engine.v0_1.PassEventFilter
    >({
      name: "PassEvent",
      signature: spec.events[0]!.signature,
      topics: [
        {
          name: "app",
          type: spec.events[0]!.topics[0]!.ty,
          representation: "address",
        },
        {
          name: "key",
          type: spec.events[0]!.topics[1]!.ty,
          representation: "address",
        },
      ],
      fields: [
        { name: "account", type: spec.events[0]!.fields[0]!.ty },
        { name: "ends", type: spec.events[0]!.fields[1]!.ty },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export type FlybyKeysEvent = flyby_engine.v0_1.PassEvent;

export function decodeEvent(__gh_event: { topics: globalThis.Uint8Array[]; data: globalThis.Uint8Array }): FlybyKeysEvent | null {
  return flyby_engine.v0_1.PassEvent.decode(__gh_event);
}

// The types the namespaces above refer to, under names no declaration can capture.
export namespace __gh_codegen {
  export type flyby_engine$v0_1$KeysError = flyby_engine.v0_1.KeysError;
  export type flyby_engine$v0_1$Pass = flyby_engine.v0_1.Pass;
  export type flyby_engine$v0_1$StellarAddress = flyby_engine.v0_1.StellarAddress;
}
