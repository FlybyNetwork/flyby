// Generated from offer.rv32a - FlybyApp interface v0.1.0
// Generated from offer.rv32a - Offer interface v0.1.0
// DO NOT EDIT. Re-run codegen to update.

import * as __gh_protocol from "@thruputchain/protocol";
import * as __gh_protocol_utils from "@thruputchain/protocol/utils";
import * as __gh_contract_spec from "@thruputchain/contract-spec";
import * as __gh_client_contract from "@thruputchain/client/contract";

const __gh_s = __gh_contract_spec.contractSpecString;

const __gh_entrypoints = {
  FlybyApp: {
    v0_1: {
      flybyReceive: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("cfeea54a3b0857b7")),
      flybyRelease: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("309a240177029fe7")),
    },
  },
  Offer: {
    v0_1: {
      commit: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("7d52abc450e25023")),
      initialize: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("da9852f6c0e6e0a0")),
      prices: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("bbe9c677b3a7bda7")),
      updtPrice: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("9457eb74c5090034")),
    },
  },
} as const;

export namespace flyby_engine {

  export namespace v0_1 {

    export type StellarAddress =
      { case: "Account"; value: readonly [__gh_client_contract.FixedBytes<32>] }
      | { case: "Contract"; value: readonly [__gh_client_contract.FixedBytes<32>] };
  }
}

export namespace offer {

  export namespace v0_1 {

    export interface Config { "port": __gh_protocol.ContractAddress; "home": __gh_codegen.flyby_engine$v0_1$StellarAddress; }

    export type OfferError = 1n | 2n | 3n | 4n | 5n | 6n;

    export namespace record {

      export interface Prices { "sell_price": bigint; "buy_price": bigint; }
    }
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

export namespace Offer {

  export namespace v0_1 {

    export interface CommitArgs {
      delegation: bigint;
    }
    export type CommitResult = void;

    export interface InitializeArgs {
      config: __gh_codegen.offer$v0_1$Config;
    }
    export type InitializeResult = void;

    export interface PricesArgs {
      delegation: bigint;
    }
    export type PricesResult = __gh_codegen.offer$v0_1$record$Prices | null;

    export interface UpdtPriceArgs {
      delegation: bigint;
      prices: __gh_codegen.offer$v0_1$record$Prices;
    }
    export type UpdtPriceResult = void;

    export type DeclaredException =
      {
        kind: "declared";
        name: "OfferError";
        selector: 0x7c6152884da2e6bfn;
        value: __gh_codegen.offer$v0_1$OfferError;
      };
    export type Exception = __gh_client_contract.ContractException<DeclaredException>;
  }
}

export const spec: __gh_client_contract.ContractSpec = {
  interfaces: [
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
      name: __gh_s("Offer"),
      vers: __gh_s("0.1.0"),
      throws: [
        { selector: 0x7c6152884da2e6bfn, ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("offer"), major: __gh_s("0.1"), module_path: __gh_s("offer"), declared: __gh_s("OfferError") }, args: [] } } },
      ],
      methods: [
        {
          name: __gh_s("commit"),
          args: [
            { name: __gh_s("delegation"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("initialize"),
          args: [
            { name: __gh_s("config"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("offer"), major: __gh_s("0.1"), module_path: __gh_s("offer"), declared: __gh_s("Config") }, args: [] } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("prices"),
          args: [
            { name: __gh_s("delegation"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("offer"), major: __gh_s("0.1"), module_path: __gh_s("offer::record"), declared: __gh_s("Prices") }, args: [] } } },
          effect: null,
        },
        {
          name: __gh_s("updt_price"),
          args: [
            { name: __gh_s("delegation"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("prices"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("offer"), major: __gh_s("0.1"), module_path: __gh_s("offer::record"), declared: __gh_s("Prices") }, args: [] } } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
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
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("offer"), major: __gh_s("0.1"), module_path: __gh_s("offer"), declared: __gh_s("Config") },
        type_params: [],
        fields: [
          { name: __gh_s("port"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
          { name: __gh_s("home"), ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("StellarAddress") }, args: [] } } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefEnum,
      enum_def: {
        name: { crate_name: __gh_s("offer"), major: __gh_s("0.1"), module_path: __gh_s("offer"), declared: __gh_s("OfferError") },
        variants: [
          { name: __gh_s("AlreadyInitialized"), value: 1n },
          { name: __gh_s("Stranger"), value: 2n },
          { name: __gh_s("NotAllowed"), value: 3n },
          { name: __gh_s("NotHere"), value: 4n },
          { name: __gh_s("BadState"), value: 5n },
          { name: __gh_s("ZeroPrice"), value: 6n },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("offer"), major: __gh_s("0.1"), module_path: __gh_s("offer::record"), declared: __gh_s("Prices") },
        type_params: [],
        fields: [
          { name: __gh_s("sell_price"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("buy_price"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
        ],
      },
    },
  ],
  events: [
  ],
};

const __gh_codecs = __gh_client_contract.createContractCodecContext(spec.type_defs);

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
      effect: spec.interfaces[0]!.methods[0]!.effect,
      args: [
        {
          abiName: "delegation",
          publicName: "delegation",
          type: spec.interfaces[0]!.methods[0]!.args[0]!.ty,
        },
        {
          abiName: "app",
          publicName: "app",
          type: spec.interfaces[0]!.methods[0]!.args[1]!.ty,
        },
        {
          abiName: "key",
          publicName: "key",
          type: spec.interfaces[0]!.methods[0]!.args[2]!.ty,
        },
        {
          abiName: "state",
          publicName: "state",
          type: spec.interfaces[0]!.methods[0]!.args[3]!.ty,
        },
        {
          abiName: "data",
          publicName: "data",
          type: spec.interfaces[0]!.methods[0]!.args[4]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[0]!.return_type,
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
      effect: spec.interfaces[0]!.methods[1]!.effect,
      args: [
        {
          abiName: "delegation",
          publicName: "delegation",
          type: spec.interfaces[0]!.methods[1]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[1]!.return_type,
      throws: [
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export const Offer = {
  v0_1: {
    commit: __gh_client_contract.defineContractMethod<
      Offer.v0_1.CommitArgs,
      Offer.v0_1.CommitResult,
      Offer.v0_1.DeclaredException
    >({
      interfaceName: "Offer",
      interfaceVersion: "0.1.0",
      abiName: "commit",
      publicName: "commit",
      entrypoint: __gh_entrypoints.Offer.v0_1.commit,
      effect: spec.interfaces[1]!.methods[0]!.effect,
      args: [
        {
          abiName: "delegation",
          publicName: "delegation",
          type: spec.interfaces[1]!.methods[0]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[0]!.return_type,
      throws: [
        {
          selector: 0x7c6152884da2e6bfn,
          name: "OfferError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    initialize: __gh_client_contract.defineContractMethod<
      Offer.v0_1.InitializeArgs,
      Offer.v0_1.InitializeResult,
      Offer.v0_1.DeclaredException
    >({
      interfaceName: "Offer",
      interfaceVersion: "0.1.0",
      abiName: "initialize",
      publicName: "initialize",
      entrypoint: __gh_entrypoints.Offer.v0_1.initialize,
      effect: spec.interfaces[1]!.methods[1]!.effect,
      args: [
        {
          abiName: "config",
          publicName: "config",
          type: spec.interfaces[1]!.methods[1]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[1]!.return_type,
      throws: [
        {
          selector: 0x7c6152884da2e6bfn,
          name: "OfferError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    prices: __gh_client_contract.defineContractMethod<
      Offer.v0_1.PricesArgs,
      Offer.v0_1.PricesResult,
      Offer.v0_1.DeclaredException
    >({
      interfaceName: "Offer",
      interfaceVersion: "0.1.0",
      abiName: "prices",
      publicName: "prices",
      entrypoint: __gh_entrypoints.Offer.v0_1.prices,
      effect: spec.interfaces[1]!.methods[2]!.effect,
      args: [
        {
          abiName: "delegation",
          publicName: "delegation",
          type: spec.interfaces[1]!.methods[2]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[2]!.return_type,
      throws: [
        {
          selector: 0x7c6152884da2e6bfn,
          name: "OfferError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    updtPrice: __gh_client_contract.defineContractMethod<
      Offer.v0_1.UpdtPriceArgs,
      Offer.v0_1.UpdtPriceResult,
      Offer.v0_1.DeclaredException
    >({
      interfaceName: "Offer",
      interfaceVersion: "0.1.0",
      abiName: "updt_price",
      publicName: "updtPrice",
      entrypoint: __gh_entrypoints.Offer.v0_1.updtPrice,
      effect: spec.interfaces[1]!.methods[3]!.effect,
      args: [
        {
          abiName: "delegation",
          publicName: "delegation",
          type: spec.interfaces[1]!.methods[3]!.args[0]!.ty,
        },
        {
          abiName: "prices",
          publicName: "prices",
          type: spec.interfaces[1]!.methods[3]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[1]!.methods[3]!.return_type,
      throws: [
        {
          selector: 0x7c6152884da2e6bfn,
          name: "OfferError",
          type: spec.interfaces[1]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export const offer = {
  v0_1: {
    OfferError: {
      "AlreadyInitialized": 1n,
      "Stranger": 2n,
      "NotAllowed": 3n,
      "NotHere": 4n,
      "BadState": 5n,
      "ZeroPrice": 6n,
    },
  },
} as const;

// The types the namespaces above refer to, under names no declaration can capture.
export namespace __gh_codegen {
  export type flyby_engine$v0_1$StellarAddress = flyby_engine.v0_1.StellarAddress;
  export type offer$v0_1$Config = offer.v0_1.Config;
  export type offer$v0_1$OfferError = offer.v0_1.OfferError;
  export type offer$v0_1$record$Prices = offer.v0_1.record.Prices;
}
