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
      bring: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("330dba146c8d7147")),
      fulfil: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("c32657149c74574f")),
      initialize: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("f743ba47dbdd21f9")),
      key: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("231e6527c7e64563")),
      open: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("70bd8bb4eb7b0243")),
      put: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("81eba3153b1a8e0e")),
      request: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("647e9247fa0bcf75")),
      requestLedger: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("2faa7bfd7a402603")),
      requestSealed: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("cea36658bf19e763")),
      sealed: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("a95faab7cc254401")),
      takeBack: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("443f724ef55168bc")),
      validators: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("d77d3140dcb0e6ac")),
    },
  },
} as const;

export namespace flyby_engine {

  export namespace v0_1 {

    export interface Answer { "value": __gh_client_contract.FixedBytes<32>; "at": bigint; }

    export interface Ledger { "transactions": __gh_client_contract.FixedBytes<32>; "closed": bigint; "closed_ms": bigint; "validator": __gh_client_contract.FixedBytes<32>; "signature": __gh_client_contract.FixedBytes<64>; }

    export interface Proof { "point": __gh_client_contract.FixedBytes<32>; "challenge": __gh_client_contract.FixedBytes<16>; "response": __gh_client_contract.FixedBytes<32>; }

    export type RandomError = 1n | 2n | 3n | 4n | 5n | 6n | 7n | 8n | 9n;

    export interface Sealed { "terms": __gh_client_contract.FixedBytes<32>; "hashes": __gh_client_contract.FixedBytes<32>[]; "secrets": (__gh_client_contract.FixedBytes<32> | null)[]; "answer": __gh_codegen.flyby_engine$v0_1$Answer | null; }

    export interface Validators { "network": __gh_client_contract.FixedBytes<32>; "keys": __gh_client_contract.FixedBytes<32>[]; }

    export interface RandomEvent extends __gh_client_contract.DecodedContractEvent<
      "RandomEvent",
      { "app": __gh_protocol.ContractAddress },
      { "tag": bigint; "count": bigint; "proof": __gh_codegen.flyby_engine$v0_1$Proof; "value": __gh_client_contract.FixedBytes<32> }
    > {}

    export interface RandomEventFilter {
      "app"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
    }

    export interface RandomLedgerEvent extends __gh_client_contract.DecodedContractEvent<
      "RandomLedgerEvent",
      { "app": __gh_protocol.ContractAddress },
      { "tag": bigint; "count": bigint; "ledger": __gh_codegen.flyby_engine$v0_1$Ledger; "value": __gh_client_contract.FixedBytes<32> }
    > {}

    export interface RandomLedgerEventFilter {
      "app"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
    }

    export interface RandomOpenEvent extends __gh_client_contract.DecodedContractEvent<
      "RandomOpenEvent",
      { "app": __gh_protocol.ContractAddress },
      { "tag": bigint; "count": bigint; "place": bigint; "secret": __gh_client_contract.FixedBytes<32>; "value": __gh_client_contract.FixedBytes<32> | null }
    > {}

    export interface RandomOpenEventFilter {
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

    export interface RandomSealEvent extends __gh_client_contract.DecodedContractEvent<
      "RandomSealEvent",
      { "app": __gh_protocol.ContractAddress },
      { "tag": bigint; "count": bigint; "terms": __gh_client_contract.FixedBytes<32>; "hashes": __gh_client_contract.FixedBytes<32>[] }
    > {}

    export interface RandomSealEventFilter {
      "app"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
    }

    export interface RandomTakenEvent extends __gh_client_contract.DecodedContractEvent<
      "RandomTakenEvent",
      { "app": __gh_protocol.ContractAddress },
      { "tag": bigint; "count": bigint; "sealed": __gh_codegen.flyby_engine$v0_1$Sealed }
    > {}

    export interface RandomTakenEventFilter {
      "app"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
    }
  }
}

export namespace FlybyRandom {

  export namespace v0_1 {

    export interface BringArgs {
      app: __gh_protocol.ContractAddress;
      tag: bigint;
      ledger: __gh_codegen.flyby_engine$v0_1$Ledger;
    }
    export type BringResult = void;

    export interface FulfilArgs {
      app: __gh_protocol.ContractAddress;
      tag: bigint;
      proof: __gh_codegen.flyby_engine$v0_1$Proof;
    }
    export type FulfilResult = void;

    export interface InitializeArgs {
      key: __gh_client_contract.FixedBytes<32>;
      stellar: __gh_codegen.flyby_engine$v0_1$Validators;
    }
    export type InitializeResult = void;

    export type KeyArgs = void;
    export type KeyResult = __gh_client_contract.FixedBytes<32>;

    export interface OpenArgs {
      app: __gh_protocol.ContractAddress;
      tag: bigint;
      place: bigint;
      secret: __gh_client_contract.FixedBytes<32>;
    }
    export type OpenResult = void;

    export interface PutArgs {
      app: __gh_protocol.ContractAddress;
      tag: bigint;
      place: bigint;
      secret: __gh_client_contract.FixedBytes<32>;
    }
    export type PutResult = void;

    export interface RequestArgs {
      tag: bigint;
      seed: __gh_client_contract.FixedBytes<32>;
    }
    export type RequestResult = void;

    export interface RequestLedgerArgs {
      tag: bigint;
      terms: __gh_client_contract.FixedBytes<32>;
    }
    export type RequestLedgerResult = void;

    export interface RequestSealedArgs {
      tag: bigint;
      terms: __gh_client_contract.FixedBytes<32>;
      hashes: __gh_client_contract.FixedBytes<32>[];
    }
    export type RequestSealedResult = void;

    export interface SealedArgs {
      app: __gh_protocol.ContractAddress;
      tag: bigint;
    }
    export type SealedResult = __gh_codegen.flyby_engine$v0_1$Sealed | null;

    export interface TakeBackArgs {
      tag: bigint;
    }
    export type TakeBackResult = __gh_codegen.flyby_engine$v0_1$Sealed;

    export type ValidatorsArgs = void;
    export type ValidatorsResult = __gh_codegen.flyby_engine$v0_1$Validators;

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
          name: __gh_s("bring"),
          args: [
            { name: __gh_s("app"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
            { name: __gh_s("tag"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("ledger"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Ledger") }, args: [] } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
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
            { name: __gh_s("stellar"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Validators") }, args: [] } } },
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
          name: __gh_s("open"),
          args: [
            { name: __gh_s("app"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
            { name: __gh_s("tag"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("place"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
            { name: __gh_s("secret"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("put"),
          args: [
            { name: __gh_s("app"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
            { name: __gh_s("tag"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("place"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
            { name: __gh_s("secret"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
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
          name: __gh_s("request_ledger"),
          args: [
            { name: __gh_s("tag"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("terms"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("request_sealed"),
          args: [
            { name: __gh_s("tag"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("terms"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
            { name: __gh_s("hashes"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } }, max_len: 4294967295n } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("sealed"),
          args: [
            { name: __gh_s("app"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
            { name: __gh_s("tag"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Sealed") }, args: [] } } },
          effect: __gh_client_contract.ContractMethodEffect.EffectReadOnly,
        },
        {
          name: __gh_s("take_back"),
          args: [
            { name: __gh_s("tag"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Sealed") }, args: [] } },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("validators"),
          args: [
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Validators") }, args: [] } },
          effect: __gh_client_contract.ContractMethodEffect.EffectReadOnly,
        },
      ],
    },
  ],
  type_defs: [
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Answer") },
        type_params: [],
        fields: [
          { name: __gh_s("value"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
          { name: __gh_s("at"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Ledger") },
        type_params: [],
        fields: [
          { name: __gh_s("transactions"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
          { name: __gh_s("closed"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("closed_ms"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          { name: __gh_s("validator"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
          { name: __gh_s("signature"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 64n } } },
        ],
      },
    },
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
          { name: __gh_s("BadSeal"), value: 6n },
          { name: __gh_s("NotAnswered"), value: 7n },
          { name: __gh_s("WrongSecret"), value: 8n },
          { name: __gh_s("WrongLedger"), value: 9n },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Sealed") },
        type_params: [],
        fields: [
          { name: __gh_s("terms"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
          { name: __gh_s("hashes"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } }, max_len: 4294967295n } } },
          { name: __gh_s("secrets"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } }, max_len: 4294967295n } } },
          { name: __gh_s("answer"), ty: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Answer") }, args: [] } } } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Validators") },
        type_params: [],
        fields: [
          { name: __gh_s("network"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
          { name: __gh_s("keys"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } }, max_len: 4294967295n } } },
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
      name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("RandomLedgerEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("2d53045a7a5ca36dd1d3a91d05ddc4bb25afff28c37410cc9015d5416b09d5c4")),
      topics: [
        { name: __gh_s("app"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
      fields: [
        { name: __gh_s("tag"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("count"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("ledger"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Ledger") }, args: [] } } },
        { name: __gh_s("value"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
      ],
    },
    {
      name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("RandomOpenEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("c0cc9ffc8cb38754c57c0410d347c581cd1c18a1e6c953b89557475e3e3e993f")),
      topics: [
        { name: __gh_s("app"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
      fields: [
        { name: __gh_s("tag"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("count"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("place"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        { name: __gh_s("secret"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
        { name: __gh_s("value"), ty: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } } },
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
    {
      name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("RandomSealEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("05bb72927c7afa2596a955b40fb666988a8ee42d18904d6a954fc6f5ea0ae3dc")),
      topics: [
        { name: __gh_s("app"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
      fields: [
        { name: __gh_s("tag"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("count"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("terms"), ty: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } } },
        { name: __gh_s("hashes"), ty: { v: __gh_contract_spec.ContractTypeKind.Vector, vector: { element: { v: __gh_contract_spec.ContractTypeKind.Array, array: { element: { v: __gh_contract_spec.ContractTypeKind.U8 }, len: 32n } }, max_len: 4294967295n } } },
      ],
    },
    {
      name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("RandomTakenEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("3f17e60881b9bfe24fbfd0f54b335b9c44d262421dc937cc2011288836a07561")),
      topics: [
        { name: __gh_s("app"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
      fields: [
        { name: __gh_s("tag"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("count"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("sealed"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Sealed") }, args: [] } } },
      ],
    },
  ],
};

const __gh_codecs = __gh_client_contract.createContractCodecContext(spec.type_defs);

export const FlybyRandom = {
  v0_1: {
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    bring: __gh_client_contract.defineContractMethod<
      FlybyRandom.v0_1.BringArgs,
      FlybyRandom.v0_1.BringResult,
      FlybyRandom.v0_1.DeclaredException
    >({
      interfaceName: "FlybyRandom",
      interfaceVersion: "0.1.0",
      abiName: "bring",
      publicName: "bring",
      entrypoint: __gh_entrypoints.FlybyRandom.v0_1.bring,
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
          abiName: "ledger",
          publicName: "ledger",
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
      effect: spec.interfaces[0]!.methods[1]!.effect,
      args: [
        {
          abiName: "app",
          publicName: "app",
          type: spec.interfaces[0]!.methods[1]!.args[0]!.ty,
        },
        {
          abiName: "tag",
          publicName: "tag",
          type: spec.interfaces[0]!.methods[1]!.args[1]!.ty,
        },
        {
          abiName: "proof",
          publicName: "proof",
          type: spec.interfaces[0]!.methods[1]!.args[2]!.ty,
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
      effect: spec.interfaces[0]!.methods[2]!.effect,
      args: [
        {
          abiName: "key",
          publicName: "key",
          type: spec.interfaces[0]!.methods[2]!.args[0]!.ty,
        },
        {
          abiName: "stellar",
          publicName: "stellar",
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
    open: __gh_client_contract.defineContractMethod<
      FlybyRandom.v0_1.OpenArgs,
      FlybyRandom.v0_1.OpenResult,
      FlybyRandom.v0_1.DeclaredException
    >({
      interfaceName: "FlybyRandom",
      interfaceVersion: "0.1.0",
      abiName: "open",
      publicName: "open",
      entrypoint: __gh_entrypoints.FlybyRandom.v0_1.open,
      effect: spec.interfaces[0]!.methods[4]!.effect,
      args: [
        {
          abiName: "app",
          publicName: "app",
          type: spec.interfaces[0]!.methods[4]!.args[0]!.ty,
        },
        {
          abiName: "tag",
          publicName: "tag",
          type: spec.interfaces[0]!.methods[4]!.args[1]!.ty,
        },
        {
          abiName: "place",
          publicName: "place",
          type: spec.interfaces[0]!.methods[4]!.args[2]!.ty,
        },
        {
          abiName: "secret",
          publicName: "secret",
          type: spec.interfaces[0]!.methods[4]!.args[3]!.ty,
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
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    put: __gh_client_contract.defineContractMethod<
      FlybyRandom.v0_1.PutArgs,
      FlybyRandom.v0_1.PutResult,
      FlybyRandom.v0_1.DeclaredException
    >({
      interfaceName: "FlybyRandom",
      interfaceVersion: "0.1.0",
      abiName: "put",
      publicName: "put",
      entrypoint: __gh_entrypoints.FlybyRandom.v0_1.put,
      effect: spec.interfaces[0]!.methods[5]!.effect,
      args: [
        {
          abiName: "app",
          publicName: "app",
          type: spec.interfaces[0]!.methods[5]!.args[0]!.ty,
        },
        {
          abiName: "tag",
          publicName: "tag",
          type: spec.interfaces[0]!.methods[5]!.args[1]!.ty,
        },
        {
          abiName: "place",
          publicName: "place",
          type: spec.interfaces[0]!.methods[5]!.args[2]!.ty,
        },
        {
          abiName: "secret",
          publicName: "secret",
          type: spec.interfaces[0]!.methods[5]!.args[3]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[5]!.return_type,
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
      effect: spec.interfaces[0]!.methods[6]!.effect,
      args: [
        {
          abiName: "tag",
          publicName: "tag",
          type: spec.interfaces[0]!.methods[6]!.args[0]!.ty,
        },
        {
          abiName: "seed",
          publicName: "seed",
          type: spec.interfaces[0]!.methods[6]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[6]!.return_type,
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
    requestLedger: __gh_client_contract.defineContractMethod<
      FlybyRandom.v0_1.RequestLedgerArgs,
      FlybyRandom.v0_1.RequestLedgerResult,
      FlybyRandom.v0_1.DeclaredException
    >({
      interfaceName: "FlybyRandom",
      interfaceVersion: "0.1.0",
      abiName: "request_ledger",
      publicName: "requestLedger",
      entrypoint: __gh_entrypoints.FlybyRandom.v0_1.requestLedger,
      effect: spec.interfaces[0]!.methods[7]!.effect,
      args: [
        {
          abiName: "tag",
          publicName: "tag",
          type: spec.interfaces[0]!.methods[7]!.args[0]!.ty,
        },
        {
          abiName: "terms",
          publicName: "terms",
          type: spec.interfaces[0]!.methods[7]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[7]!.return_type,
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
    requestSealed: __gh_client_contract.defineContractMethod<
      FlybyRandom.v0_1.RequestSealedArgs,
      FlybyRandom.v0_1.RequestSealedResult,
      FlybyRandom.v0_1.DeclaredException
    >({
      interfaceName: "FlybyRandom",
      interfaceVersion: "0.1.0",
      abiName: "request_sealed",
      publicName: "requestSealed",
      entrypoint: __gh_entrypoints.FlybyRandom.v0_1.requestSealed,
      effect: spec.interfaces[0]!.methods[8]!.effect,
      args: [
        {
          abiName: "tag",
          publicName: "tag",
          type: spec.interfaces[0]!.methods[8]!.args[0]!.ty,
        },
        {
          abiName: "terms",
          publicName: "terms",
          type: spec.interfaces[0]!.methods[8]!.args[1]!.ty,
        },
        {
          abiName: "hashes",
          publicName: "hashes",
          type: spec.interfaces[0]!.methods[8]!.args[2]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[8]!.return_type,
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
    sealed: __gh_client_contract.defineContractMethod<
      FlybyRandom.v0_1.SealedArgs,
      FlybyRandom.v0_1.SealedResult,
      FlybyRandom.v0_1.DeclaredException
    >({
      interfaceName: "FlybyRandom",
      interfaceVersion: "0.1.0",
      abiName: "sealed",
      publicName: "sealed",
      entrypoint: __gh_entrypoints.FlybyRandom.v0_1.sealed,
      effect: spec.interfaces[0]!.methods[9]!.effect,
      args: [
        {
          abiName: "app",
          publicName: "app",
          type: spec.interfaces[0]!.methods[9]!.args[0]!.ty,
        },
        {
          abiName: "tag",
          publicName: "tag",
          type: spec.interfaces[0]!.methods[9]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[9]!.return_type,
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
    takeBack: __gh_client_contract.defineContractMethod<
      FlybyRandom.v0_1.TakeBackArgs,
      FlybyRandom.v0_1.TakeBackResult,
      FlybyRandom.v0_1.DeclaredException
    >({
      interfaceName: "FlybyRandom",
      interfaceVersion: "0.1.0",
      abiName: "take_back",
      publicName: "takeBack",
      entrypoint: __gh_entrypoints.FlybyRandom.v0_1.takeBack,
      effect: spec.interfaces[0]!.methods[10]!.effect,
      args: [
        {
          abiName: "tag",
          publicName: "tag",
          type: spec.interfaces[0]!.methods[10]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[10]!.return_type,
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
    validators: __gh_client_contract.defineContractMethod<
      FlybyRandom.v0_1.ValidatorsArgs,
      FlybyRandom.v0_1.ValidatorsResult,
      FlybyRandom.v0_1.DeclaredException
    >({
      interfaceName: "FlybyRandom",
      interfaceVersion: "0.1.0",
      abiName: "validators",
      publicName: "validators",
      entrypoint: __gh_entrypoints.FlybyRandom.v0_1.validators,
      effect: spec.interfaces[0]!.methods[11]!.effect,
      args: [
      ],
      returnType: spec.interfaces[0]!.methods[11]!.return_type,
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
      "BadSeal": 6n,
      "NotAnswered": 7n,
      "WrongSecret": 8n,
      "WrongLedger": 9n,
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
    RandomLedgerEvent: __gh_client_contract.defineContractEvent<
      "RandomLedgerEvent",
      flyby_engine.v0_1.RandomLedgerEvent["topics"],
      flyby_engine.v0_1.RandomLedgerEvent["fields"],
      flyby_engine.v0_1.RandomLedgerEventFilter
    >({
      name: "RandomLedgerEvent",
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
        { name: "ledger", type: spec.events[1]!.fields[2]!.ty },
        { name: "value", type: spec.events[1]!.fields[3]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    RandomOpenEvent: __gh_client_contract.defineContractEvent<
      "RandomOpenEvent",
      flyby_engine.v0_1.RandomOpenEvent["topics"],
      flyby_engine.v0_1.RandomOpenEvent["fields"],
      flyby_engine.v0_1.RandomOpenEventFilter
    >({
      name: "RandomOpenEvent",
      signature: spec.events[2]!.signature,
      topics: [
        {
          name: "app",
          type: spec.events[2]!.topics[0]!.ty,
          representation: "address",
        },
      ],
      fields: [
        { name: "tag", type: spec.events[2]!.fields[0]!.ty },
        { name: "count", type: spec.events[2]!.fields[1]!.ty },
        { name: "place", type: spec.events[2]!.fields[2]!.ty },
        { name: "secret", type: spec.events[2]!.fields[3]!.ty },
        { name: "value", type: spec.events[2]!.fields[4]!.ty },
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
      signature: spec.events[3]!.signature,
      topics: [
        {
          name: "app",
          type: spec.events[3]!.topics[0]!.ty,
          representation: "address",
        },
      ],
      fields: [
        { name: "tag", type: spec.events[3]!.fields[0]!.ty },
        { name: "count", type: spec.events[3]!.fields[1]!.ty },
        { name: "seed", type: spec.events[3]!.fields[2]!.ty },
        { name: "key", type: spec.events[3]!.fields[3]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    RandomSealEvent: __gh_client_contract.defineContractEvent<
      "RandomSealEvent",
      flyby_engine.v0_1.RandomSealEvent["topics"],
      flyby_engine.v0_1.RandomSealEvent["fields"],
      flyby_engine.v0_1.RandomSealEventFilter
    >({
      name: "RandomSealEvent",
      signature: spec.events[4]!.signature,
      topics: [
        {
          name: "app",
          type: spec.events[4]!.topics[0]!.ty,
          representation: "address",
        },
      ],
      fields: [
        { name: "tag", type: spec.events[4]!.fields[0]!.ty },
        { name: "count", type: spec.events[4]!.fields[1]!.ty },
        { name: "terms", type: spec.events[4]!.fields[2]!.ty },
        { name: "hashes", type: spec.events[4]!.fields[3]!.ty },
      ],
      codecs: __gh_codecs,
    }),
    RandomTakenEvent: __gh_client_contract.defineContractEvent<
      "RandomTakenEvent",
      flyby_engine.v0_1.RandomTakenEvent["topics"],
      flyby_engine.v0_1.RandomTakenEvent["fields"],
      flyby_engine.v0_1.RandomTakenEventFilter
    >({
      name: "RandomTakenEvent",
      signature: spec.events[5]!.signature,
      topics: [
        {
          name: "app",
          type: spec.events[5]!.topics[0]!.ty,
          representation: "address",
        },
      ],
      fields: [
        { name: "tag", type: spec.events[5]!.fields[0]!.ty },
        { name: "count", type: spec.events[5]!.fields[1]!.ty },
        { name: "sealed", type: spec.events[5]!.fields[2]!.ty },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export type FlybyRandomEvent = flyby_engine.v0_1.RandomEvent | flyby_engine.v0_1.RandomLedgerEvent | flyby_engine.v0_1.RandomOpenEvent | flyby_engine.v0_1.RandomRequestEvent | flyby_engine.v0_1.RandomSealEvent | flyby_engine.v0_1.RandomTakenEvent;

export function decodeEvent(__gh_event: { topics: globalThis.Uint8Array[]; data: globalThis.Uint8Array }): FlybyRandomEvent | null {
  return flyby_engine.v0_1.RandomEvent.decode(__gh_event) ?? flyby_engine.v0_1.RandomLedgerEvent.decode(__gh_event) ?? flyby_engine.v0_1.RandomOpenEvent.decode(__gh_event) ?? flyby_engine.v0_1.RandomRequestEvent.decode(__gh_event) ?? flyby_engine.v0_1.RandomSealEvent.decode(__gh_event) ?? flyby_engine.v0_1.RandomTakenEvent.decode(__gh_event);
}

// The types the namespaces above refer to, under names no declaration can capture.
export namespace __gh_codegen {
  export type flyby_engine$v0_1$Answer = flyby_engine.v0_1.Answer;
  export type flyby_engine$v0_1$Ledger = flyby_engine.v0_1.Ledger;
  export type flyby_engine$v0_1$Proof = flyby_engine.v0_1.Proof;
  export type flyby_engine$v0_1$RandomError = flyby_engine.v0_1.RandomError;
  export type flyby_engine$v0_1$Sealed = flyby_engine.v0_1.Sealed;
  export type flyby_engine$v0_1$Validators = flyby_engine.v0_1.Validators;
}
