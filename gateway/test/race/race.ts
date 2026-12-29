// Generated from race.rv32a - Race interface v0.1.0
// DO NOT EDIT. Re-run codegen to update.

import * as __gh_protocol from "@thruputchain/protocol";
import * as __gh_protocol_utils from "@thruputchain/protocol/utils";
import * as __gh_contract_spec from "@thruputchain/contract-spec";
import * as __gh_client_contract from "@thruputchain/client/contract";

const __gh_s = __gh_contract_spec.contractSpecString;

const __gh_entrypoints = {
  Race: {
    v0_1: {
      put: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("41a39f6fd26f8e93")),
      take: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("c5cd8bd62adc1e53")),
    },
  },
} as const;

export namespace Race {

  export namespace v0_1 {

    export interface PutArgs {
      lane: bigint;
    }
    export type PutResult = void;

    export interface TakeArgs {
      lane: bigint;
    }
    export type TakeResult = void;

    export type DeclaredException = never;
    export type Exception = __gh_client_contract.ContractException<DeclaredException>;
  }
}

export const spec: __gh_client_contract.ContractSpec = {
  interfaces: [
    {
      name: __gh_s("Race"),
      vers: __gh_s("0.1.0"),
      throws: [
      ],
      methods: [
        {
          name: __gh_s("put"),
          args: [
            { name: __gh_s("lane"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
        {
          name: __gh_s("take"),
          args: [
            { name: __gh_s("lane"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: null,
        },
      ],
    },
  ],
  type_defs: [
  ],
  events: [
  ],
};

const __gh_codecs = __gh_client_contract.createContractCodecContext(spec.type_defs);

export const Race = {
  v0_1: {
    put: __gh_client_contract.defineContractMethod<
      Race.v0_1.PutArgs,
      Race.v0_1.PutResult,
      Race.v0_1.DeclaredException
    >({
      interfaceName: "Race",
      interfaceVersion: "0.1.0",
      abiName: "put",
      publicName: "put",
      entrypoint: __gh_entrypoints.Race.v0_1.put,
      effect: spec.interfaces[0]!.methods[0]!.effect,
      args: [
        {
          abiName: "lane",
          publicName: "lane",
          type: spec.interfaces[0]!.methods[0]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[0]!.return_type,
      throws: [
      ],
      codecs: __gh_codecs,
    }),
    take: __gh_client_contract.defineContractMethod<
      Race.v0_1.TakeArgs,
      Race.v0_1.TakeResult,
      Race.v0_1.DeclaredException
    >({
      interfaceName: "Race",
      interfaceVersion: "0.1.0",
      abiName: "take",
      publicName: "take",
      entrypoint: __gh_entrypoints.Race.v0_1.take,
      effect: spec.interfaces[0]!.methods[1]!.effect,
      args: [
        {
          abiName: "lane",
          publicName: "lane",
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
