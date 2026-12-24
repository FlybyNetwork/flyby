// Generated from flyby_random.rv32a - FlybyRandom interface v0.1.0
// DO NOT EDIT. Re-run codegen to update.

import * as __gh_protocol from "@thruputchain/protocol";
import * as __gh_protocol_utils from "@thruputchain/protocol/utils";
import * as __gh_contract_spec from "@thruputchain/contract-spec";
import * as __gh_client_contract from "@thruputchain/client/contract";

const __gh_s = __gh_contract_spec.contractSpecString;

const __gh_entrypoints = {
  FlybyRandom: {
    v0_1: {
      fulfil: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("c32657149c74574f")),
      initialize: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("f743ba47dbdd21f9")),
      key: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("231e6527c7e64563")),
      request: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("647e9247fa0bcf75")),
    },
  },
} as const;

export namespace flyby_engine {

  export namespace v0_1 {

    export interface Proof { "point": __gh_client_contract.FixedBytes<32>; "challenge": __gh_client_contract.FixedBytes<16>; "response": __gh_client_contract.FixedBytes<32>; }

    export type RandomError = 1n | 2n | 3n | 4n | 5n;

    export interface RandomEvent extends __gh_client_contract.DecodedContractEvent<
      "RandomEvent",
      { "app": __gh_protocol.ContractAddress },
      { "tag": bigint; "count": bigint; "proof": __gh_codegen.flyby_engine$v0_1$Proof; "value": __gh_client_contract.FixedBytes<32> }
    > {}

    export interface RandomEventFilter {
      "app"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
    }

    export interface RandomRequestEvent extends __gh_client_contract.DecodedContractEvent<
      "RandomRequestEvent",
      { "app": __gh_protocol.ContractAddress },
      { "tag": bigint; "count": bigint; "seed": __gh_client_contract.FixedBytes<32>; "key": __gh_client_contract.FixedBytes<32> }
    > {}

    export interface RandomRequestEventFilter {
      "app"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
    }
  }
}

export namespace FlybyRandom {

  export namespace v0_1 {

    export interface FulfilArgs {
      app: __gh_protocol.ContractAddress;
      tag: bigint;
      proof: __gh_codegen.flyby_engine$v0_1$Proof;
    }
    export type FulfilResult = void;

    export interface InitializeArgs {
      key: __gh_client_contract.FixedBytes<32>;
    }
    export type InitializeResult = void;

    export type KeyArgs = void;
    export type KeyResult = __gh_client_contract.FixedBytes<32>;

    export interface RequestArgs {
      tag: bigint;
      seed: __gh_client_contract.FixedBytes<32>;
    }
    export type RequestResult = void;

    export type DeclaredException =
      {
        kind: "declared";
        name: "RandomError";
        selector: 0x1a9d00dcafc40f66n;
        value: __gh_codegen.flyby_engine$v0_1$RandomError;
      };
    export type Exception = __gh_client_contract.ContractException<DeclaredException>;
  }
}

export const spec: __gh_client_contract.ContractSpec = {
  interfaces: [
    {
      name: __gh_s("FlybyRandom"),
      vers: __gh_s("0.1.0"),
      throws: [
        { selector: 0x1a9d00dcafc40f66n, ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("RandomError") }, args: [] } } },
      ],
      methods: [
        {
          name: __gh_s("fulfil"),
          args: [
            { name: __gh_s("app"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
            { name: __gh_s("tag"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("proof"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Proof") }, args: [] } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("initialize"),
          args: [
            { name: __gh_s("key"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("key"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } },
          effect: __gh_client_contract.ContractMethodEffect.EffectReadOnly,
        },
        {
          name: __gh_s("request"),
          args: [
            { name: __gh_s("tag"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("seed"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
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
        name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Proof") },
        type_params: [],
        fields: [
          { name: __gh_s("point"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
          { name: __gh_s("challenge"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 16n } } },
          { name: __gh_s("response"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefEnum,
      enum_def: {
        name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("RandomError") },
        variants: [
          { name: __gh_s("AlreadyInitialized"), value: 1n },
          { name: __gh_s("AlreadyAsked"), value: 2n },
          { name: __gh_s("NoRequest"), value: 3n },
          { name: __gh_s("WrongProof"), value: 4n },
          { name: __gh_s("WrongKey"), value: 5n },
        ],
      },
    },
  ],
  events: [
    {
      name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("RandomEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("3202a550c6407ea0879ba176ef37b80f832a91fa257401c36bed3fa185618c2e")),
      topics: [
        { name: __gh_s("app"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
      fields: [
        { name: __gh_s("tag"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("count"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("proof"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Proof") }, args: [] } } },
        { name: __gh_s("value"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
      ],
    },
    {
      name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("RandomRequestEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("aba37b4423bb3f5147f5fef8836808f4243d738c07e277bc9dc9b13ae6588b6d")),
      topics: [
        { name: __gh_s("app"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
      fields: [
        { name: __gh_s("tag"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("count"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("seed"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
        { name: __gh_s("key"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
      ],
    },
  ],
};

const __gh_codecs = __gh_client_contract.createContractCodecContext(spec.type_defs);

export const FlybyRandom = {
  v0_1: {
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    fulfil: __gh_client_contract.defineContractMethod<
      FlybyRandom.v0_1.FulfilArgs,
      FlybyRandom.v0_1.FulfilResult,
      FlybyRandom.v0_1.DeclaredException
    >({
      interfaceName: "FlybyRandom",
      interfaceVersion: "0.1.0",
      abiName: "fulfil",
      publicName: "fulfil",
      entrypoint: __gh_entrypoints.FlybyRandom.v0_1.fulfil,
      effect: spec.interfaces[0]!.methods[0]!.effect,
      args: [
        {
          abiName: "app",
          publicName: "app",
          type: spec.interfaces[0]!.methods[0]!.args[0]!.ty,
        },
        {
          abiName: "tag",
          publicName: "tag",
          type: spec.interfaces[0]!.methods[0]!.args[1]!.ty,
        },
        {
          abiName: "proof",
          publicName: "proof",
          type: spec.interfaces[0]!.methods[0]!.args[2]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[0]!.return_type,
      throws: [
        {
          selector: 0x1a9d00dcafc40f66n,
          name: "RandomError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    initialize: __gh_client_contract.defineContractMethod<
      FlybyRandom.v0_1.InitializeArgs,
      FlybyRandom.v0_1.InitializeResult,
      FlybyRandom.v0_1.DeclaredException
    >({
      interfaceName: "FlybyRandom",
      interfaceVersion: "0.1.0",
      abiName: "initialize",
      publicName: "initialize",
      entrypoint: __gh_entrypoints.FlybyRandom.v0_1.initialize,
      effect: spec.interfaces[0]!.methods[1]!.effect,
      args: [
        {
          abiName: "key",
          publicName: "key",
          type: spec.interfaces[0]!.methods[1]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[1]!.return_type,
      throws: [
        {
          selector: 0x1a9d00dcafc40f66n,
          name: "RandomError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: readOnly. Author declaration; not compiler/runtime enforced. */
    key: __gh_client_contract.defineContractMethod<
      FlybyRandom.v0_1.KeyArgs,
      FlybyRandom.v0_1.KeyResult,
      FlybyRandom.v0_1.DeclaredException
    >({
      interfaceName: "FlybyRandom",
      interfaceVersion: "0.1.0",
      abiName: "key",
      publicName: "key",
      entrypoint: __gh_entrypoints.FlybyRandom.v0_1.key,
      effect: spec.interfaces[0]!.methods[2]!.effect,
      args: [
      ],
      returnType: spec.interfaces[0]!.methods[2]!.return_type,
      throws: [
        {
          selector: 0x1a9d00dcafc40f66n,
          name: "RandomError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    request: __gh_client_contract.defineContractMethod<
      FlybyRandom.v0_1.RequestArgs,
      FlybyRandom.v0_1.RequestResult,
      FlybyRandom.v0_1.DeclaredException
    >({
      interfaceName: "FlybyRandom",
      interfaceVersion: "0.1.0",
      abiName: "request",
      publicName: "request",
      entrypoint: __gh_entrypoints.FlybyRandom.v0_1.request,
      effect: spec.interfaces[0]!.methods[3]!.effect,
      args: [
        {
          abiName: "tag",
          publicName: "tag",
          type: spec.interfaces[0]!.methods[3]!.args[0]!.ty,
        },
        {
          abiName: "seed",
          publicName: "seed",
          type: spec.interfaces[0]!.methods[3]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[3]!.return_type,
      throws: [
        {
          selector: 0x1a9d00dcafc40f66n,
          name: "RandomError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export const flyby_engine = {
  v0_1: {
    RandomError: {
      "AlreadyInitialized": 1n,
      "AlreadyAsked": 2n,
      "NoRequest": 3n,
      "WrongProof": 4n,
      "WrongKey": 5n,
    },
    RandomEvent: __gh_client_contract.defineContractEvent<
      "RandomEvent",
      flyby_engine.v0_1.RandomEvent["topics"],
      flyby_engine.v0_1.RandomEvent["fields"],
      flyby_engine.v0_1.RandomEventFilter
    >({
      name: "RandomEvent",
      signature: spec.events[0]!.signature,
      topics: [
        {
          name: "app",
          type: spec.events[0]!.topics[0]!.ty,
          representation: "address",
        },
      ],
      fields: [
        { name: "tag", type: spec.events[0]!.fields[0]!.ty },
        { name: "count", type: spec.events[0]!.fields[1]!.ty },
        { name: "proof", type: spec.events[0]!.fields[2]!.ty },
        { name: "value", type: spec.events[0]!.fields[3]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    RandomRequestEvent: __gh_client_contract.defineContractEvent<
      "RandomRequestEvent",
      flyby_engine.v0_1.RandomRequestEvent["topics"],
      flyby_engine.v0_1.RandomRequestEvent["fields"],
      flyby_engine.v0_1.RandomRequestEventFilter
    >({
      name: "RandomRequestEvent",
      signature: spec.events[1]!.signature,
      topics: [
        {
          name: "app",
          type: spec.events[1]!.topics[0]!.ty,
          representation: "address",
        },
      ],
      fields: [
        { name: "tag", type: spec.events[1]!.fields[0]!.ty },
        { name: "count", type: spec.events[1]!.fields[1]!.ty },
        { name: "seed", type: spec.events[1]!.fields[2]!.ty },
        { name: "key", type: spec.events[1]!.fields[3]!.ty },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export type FlybyRandomEvent = flyby_engine.v0_1.RandomEvent | flyby_engine.v0_1.RandomRequestEvent;

export function decodeEvent(__gh_event: { topics: globalThis.Uint8Array[]; data: globalThis.Uint8Array }): FlybyRandomEvent | null {
  return flyby_engine.v0_1.RandomEvent.decode(__gh_event) ?? flyby_engine.v0_1.RandomRequestEvent.decode(__gh_event);
}

// The types the namespaces above refer to, under names no declaration can capture.
export namespace __gh_codegen {
  export type flyby_engine$v0_1$Proof = flyby_engine.v0_1.Proof;
  export type flyby_engine$v0_1$RandomError = flyby_engine.v0_1.RandomError;
}
