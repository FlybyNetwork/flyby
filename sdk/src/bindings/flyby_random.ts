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
      request: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("647e9247fa0bcf75")),
      round: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("91ab31916cd2d6c8")),
      turn: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("5efe386d141772db")),
    },
  },
} as const;

export namespace flyby_engine {

  export namespace v0_1 {

    export type RandomError = 1n | 2n | 3n | 4n | 5n | 6n | 7n;

    export interface Round { "number": bigint; "commitment": __gh_client_contract.FixedBytes<32>; }

    export interface RandomEvent extends __gh_client_contract.DecodedContractEvent<
      "RandomEvent",
      { "app": __gh_protocol.ContractAddress },
      { "tag": bigint; "round": bigint; "secret": __gh_client_contract.FixedBytes<32>; "value": __gh_client_contract.FixedBytes<32> }
    > {}

    export interface RandomEventFilter {
      "app"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
    }

    export interface RandomRequestEvent extends __gh_client_contract.DecodedContractEvent<
      "RandomRequestEvent",
      { "app": __gh_protocol.ContractAddress },
      { "tag": bigint; "seed": __gh_client_contract.FixedBytes<32>; "round": __gh_codegen.flyby_engine$v0_1$Round }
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
      secret: __gh_client_contract.FixedBytes<32>;
    }
    export type FulfilResult = void;

    export interface InitializeArgs {
      operator: __gh_protocol.ContractAddress;
      commitment: __gh_client_contract.FixedBytes<32>;
    }
    export type InitializeResult = void;

    export interface RequestArgs {
      tag: bigint;
      seed: __gh_client_contract.FixedBytes<32>;
    }
    export type RequestResult = void;

    export type RoundArgs = void;
    export type RoundResult = __gh_codegen.flyby_engine$v0_1$Round;

    export interface TurnArgs {
      number: bigint;
      commitment: __gh_client_contract.FixedBytes<32>;
    }
    export type TurnResult = void;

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
            { name: __gh_s("secret"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("initialize"),
          args: [
            { name: __gh_s("operator"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
            { name: __gh_s("commitment"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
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
        {
          name: __gh_s("round"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Round") }, args: [] } },
          effect: __gh_client_contract.ContractMethodEffect.EffectReadOnly,
        },
        {
          name: __gh_s("turn"),
          args: [
            { name: __gh_s("number"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("commitment"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
      ],
    },
  ],
  type_defs: [
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefEnum,
      enum_def: {
        name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("RandomError") },
        variants: [
          { name: __gh_s("AlreadyInitialized"), value: 1n },
          { name: __gh_s("NotOperator"), value: 2n },
          { name: __gh_s("AlreadyAsked"), value: 3n },
          { name: __gh_s("NoRequest"), value: 4n },
          { name: __gh_s("RoundOpen"), value: 5n },
          { name: __gh_s("WrongSecret"), value: 6n },
          { name: __gh_s("WrongRound"), value: 7n },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Round") },
        type_params: [],
        fields: [
          { name: __gh_s("number"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("commitment"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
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
        { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("secret"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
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
        { name: __gh_s("seed"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
        { name: __gh_s("round"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Round") }, args: [] } } },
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
          abiName: "secret",
          publicName: "secret",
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
          abiName: "operator",
          publicName: "operator",
          type: spec.interfaces[0]!.methods[1]!.args[0]!.ty,
        },
        {
          abiName: "commitment",
          publicName: "commitment",
          type: spec.interfaces[0]!.methods[1]!.args[1]!.ty,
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
      effect: spec.interfaces[0]!.methods[2]!.effect,
      args: [
        {
          abiName: "tag",
          publicName: "tag",
          type: spec.interfaces[0]!.methods[2]!.args[0]!.ty,
        },
        {
          abiName: "seed",
          publicName: "seed",
          type: spec.interfaces[0]!.methods[2]!.args[1]!.ty,
        },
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
    /** Declared effect: readOnly. Author declaration; not compiler/runtime enforced. */
    round: __gh_client_contract.defineContractMethod<
      FlybyRandom.v0_1.RoundArgs,
      FlybyRandom.v0_1.RoundResult,
      FlybyRandom.v0_1.DeclaredException
    >({
      interfaceName: "FlybyRandom",
      interfaceVersion: "0.1.0",
      abiName: "round",
      publicName: "round",
      entrypoint: __gh_entrypoints.FlybyRandom.v0_1.round,
      effect: spec.interfaces[0]!.methods[3]!.effect,
      args: [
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
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    turn: __gh_client_contract.defineContractMethod<
      FlybyRandom.v0_1.TurnArgs,
      FlybyRandom.v0_1.TurnResult,
      FlybyRandom.v0_1.DeclaredException
    >({
      interfaceName: "FlybyRandom",
      interfaceVersion: "0.1.0",
      abiName: "turn",
      publicName: "turn",
      entrypoint: __gh_entrypoints.FlybyRandom.v0_1.turn,
      effect: spec.interfaces[0]!.methods[4]!.effect,
      args: [
        {
          abiName: "number",
          publicName: "number",
          type: spec.interfaces[0]!.methods[4]!.args[0]!.ty,
        },
        {
          abiName: "commitment",
          publicName: "commitment",
          type: spec.interfaces[0]!.methods[4]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[4]!.return_type,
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
      "NotOperator": 2n,
      "AlreadyAsked": 3n,
      "NoRequest": 4n,
      "RoundOpen": 5n,
      "WrongSecret": 6n,
      "WrongRound": 7n,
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
        { name: "round", type: spec.events[0]!.fields[1]!.ty },
        { name: "secret", type: spec.events[0]!.fields[2]!.ty },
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
        { name: "seed", type: spec.events[1]!.fields[1]!.ty },
        { name: "round", type: spec.events[1]!.fields[2]!.ty },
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
  export type flyby_engine$v0_1$RandomError = flyby_engine.v0_1.RandomError;
  export type flyby_engine$v0_1$Round = flyby_engine.v0_1.Round;
}
