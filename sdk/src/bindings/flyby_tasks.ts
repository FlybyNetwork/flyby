// Generated from flyby_tasks.rv32a - FlybyTasks interface v0.1.0
// DO NOT EDIT. Re-run codegen to update.

import * as __gh_protocol from "@thruputchain/protocol";
import * as __gh_protocol_utils from "@thruputchain/protocol/utils";
import * as __gh_contract_spec from "@thruputchain/contract-spec";
import * as __gh_client_contract from "@thruputchain/client/contract";

const __gh_s = __gh_contract_spec.contractSpecString;

const __gh_entrypoints = {
  FlybyTasks: {
    v0_1: {
      cancel: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("df15c47733c30821")),
      run: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("95a3a5f2a02ac666")),
      schedule: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("a0148d2673bba2eb")),
      task: __gh_protocol.contractEntrypointID(__gh_protocol_utils.fromHex("27a869344f881f7d")),
    },
  },
} as const;

export namespace flyby_engine {

  export namespace v0_1 {

    export interface Task { "every_ms": bigint; "left": bigint; "due": bigint; }

    export type TaskError = 1n | 2n | 3n;

    export interface TaskEvent extends __gh_client_contract.DecodedContractEvent<
      "TaskEvent",
      { "app": __gh_protocol.ContractAddress },
      { "tag": bigint; "task": __gh_codegen.flyby_engine$v0_1$Task | null }
    > {}

    export interface TaskEventFilter {
      "app"?: __gh_client_contract.ContractEventFilterValue<__gh_protocol.ContractAddress>;
    }
  }
}

export namespace FlybyTasks {

  export namespace v0_1 {

    export interface CancelArgs {
      tag: bigint;
    }
    export type CancelResult = void;

    export interface RunArgs {
      app: __gh_protocol.ContractAddress;
      tag: bigint;
    }
    export type RunResult = void;

    export interface ScheduleArgs {
      tag: bigint;
      everyMs: bigint;
      times: bigint;
    }
    export type ScheduleResult = void;

    export interface TaskArgs {
      app: __gh_protocol.ContractAddress;
      tag: bigint;
    }
    export type TaskResult = __gh_codegen.flyby_engine$v0_1$Task | null;

    export type DeclaredException =
      {
        kind: "declared";
        name: "TaskError";
        selector: 0xf44ad99fe531def4n;
        value: __gh_codegen.flyby_engine$v0_1$TaskError;
      };
    export type Exception = __gh_client_contract.ContractException<DeclaredException>;
  }
}

export const spec: __gh_client_contract.ContractSpec = {
  interfaces: [
    {
      name: __gh_s("FlybyTasks"),
      vers: __gh_s("0.1.0"),
      throws: [
        { selector: 0xf44ad99fe531def4n, ty: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("TaskError") }, args: [] } } },
      ],
      methods: [
        {
          name: __gh_s("cancel"),
          args: [
            { name: __gh_s("tag"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("run"),
          args: [
            { name: __gh_s("app"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
            { name: __gh_s("tag"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("schedule"),
          args: [
            { name: __gh_s("tag"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
            { name: __gh_s("every_ms"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
            { name: __gh_s("times"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Void },
          effect: __gh_client_contract.ContractMethodEffect.EffectStateChanging,
        },
        {
          name: __gh_s("task"),
          args: [
            { name: __gh_s("app"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
            { name: __gh_s("tag"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
          ],
          return_type: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Task") }, args: [] } } },
          effect: __gh_client_contract.ContractMethodEffect.EffectReadOnly,
        },
      ],
    },
  ],
  type_defs: [
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefStruct,
      struct_def: {
        name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Task") },
        type_params: [],
        fields: [
          { name: __gh_s("every_ms"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("left"), ty: { v: __gh_contract_spec.ContractTypeKind.U32 } },
          { name: __gh_s("due"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        ],
      },
    },
    {
      v: __gh_contract_spec.ContractTypeDefKind.TypeDefEnum,
      enum_def: {
        name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("TaskError") },
        variants: [
          { name: __gh_s("TooOften"), value: 1n },
          { name: __gh_s("NoTask"), value: 2n },
          { name: __gh_s("NotDue"), value: 3n },
        ],
      },
    },
  ],
  events: [
    {
      name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("TaskEvent") },
      signature: __gh_protocol.topic(__gh_protocol_utils.fromHex("d5484ded7e30dc0aee856e004e1d7e150da6c96c65962864d05b9d120df4a8b0")),
      topics: [
        { name: __gh_s("app"), ty: { v: __gh_contract_spec.ContractTypeKind.Address } },
      ],
      fields: [
        { name: __gh_s("tag"), ty: { v: __gh_contract_spec.ContractTypeKind.U64 } },
        { name: __gh_s("task"), ty: { v: __gh_contract_spec.ContractTypeKind.Option, option_inner: { v: __gh_contract_spec.ContractTypeKind.Named, named: { name: { crate_name: __gh_s("flyby-engine"), major: __gh_s("0.1"), module_path: __gh_s("flyby_engine"), declared: __gh_s("Task") }, args: [] } } } },
      ],
    },
  ],
};

const __gh_codecs = __gh_client_contract.createContractCodecContext(spec.type_defs);

export const FlybyTasks = {
  v0_1: {
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    cancel: __gh_client_contract.defineContractMethod<
      FlybyTasks.v0_1.CancelArgs,
      FlybyTasks.v0_1.CancelResult,
      FlybyTasks.v0_1.DeclaredException
    >({
      interfaceName: "FlybyTasks",
      interfaceVersion: "0.1.0",
      abiName: "cancel",
      publicName: "cancel",
      entrypoint: __gh_entrypoints.FlybyTasks.v0_1.cancel,
      effect: spec.interfaces[0]!.methods[0]!.effect,
      args: [
        {
          abiName: "tag",
          publicName: "tag",
          type: spec.interfaces[0]!.methods[0]!.args[0]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[0]!.return_type,
      throws: [
        {
          selector: 0xf44ad99fe531def4n,
          name: "TaskError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    run: __gh_client_contract.defineContractMethod<
      FlybyTasks.v0_1.RunArgs,
      FlybyTasks.v0_1.RunResult,
      FlybyTasks.v0_1.DeclaredException
    >({
      interfaceName: "FlybyTasks",
      interfaceVersion: "0.1.0",
      abiName: "run",
      publicName: "run",
      entrypoint: __gh_entrypoints.FlybyTasks.v0_1.run,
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
      ],
      returnType: spec.interfaces[0]!.methods[1]!.return_type,
      throws: [
        {
          selector: 0xf44ad99fe531def4n,
          name: "TaskError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: stateChanging. Author declaration; not compiler/runtime enforced. */
    schedule: __gh_client_contract.defineContractMethod<
      FlybyTasks.v0_1.ScheduleArgs,
      FlybyTasks.v0_1.ScheduleResult,
      FlybyTasks.v0_1.DeclaredException
    >({
      interfaceName: "FlybyTasks",
      interfaceVersion: "0.1.0",
      abiName: "schedule",
      publicName: "schedule",
      entrypoint: __gh_entrypoints.FlybyTasks.v0_1.schedule,
      effect: spec.interfaces[0]!.methods[2]!.effect,
      args: [
        {
          abiName: "tag",
          publicName: "tag",
          type: spec.interfaces[0]!.methods[2]!.args[0]!.ty,
        },
        {
          abiName: "every_ms",
          publicName: "everyMs",
          type: spec.interfaces[0]!.methods[2]!.args[1]!.ty,
        },
        {
          abiName: "times",
          publicName: "times",
          type: spec.interfaces[0]!.methods[2]!.args[2]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[2]!.return_type,
      throws: [
        {
          selector: 0xf44ad99fe531def4n,
          name: "TaskError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
    /** Declared effect: readOnly. Author declaration; not compiler/runtime enforced. */
    task: __gh_client_contract.defineContractMethod<
      FlybyTasks.v0_1.TaskArgs,
      FlybyTasks.v0_1.TaskResult,
      FlybyTasks.v0_1.DeclaredException
    >({
      interfaceName: "FlybyTasks",
      interfaceVersion: "0.1.0",
      abiName: "task",
      publicName: "task",
      entrypoint: __gh_entrypoints.FlybyTasks.v0_1.task,
      effect: spec.interfaces[0]!.methods[3]!.effect,
      args: [
        {
          abiName: "app",
          publicName: "app",
          type: spec.interfaces[0]!.methods[3]!.args[0]!.ty,
        },
        {
          abiName: "tag",
          publicName: "tag",
          type: spec.interfaces[0]!.methods[3]!.args[1]!.ty,
        },
      ],
      returnType: spec.interfaces[0]!.methods[3]!.return_type,
      throws: [
        {
          selector: 0xf44ad99fe531def4n,
          name: "TaskError",
          type: spec.interfaces[0]!.throws[0]!.ty,
        },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export const flyby_engine = {
  v0_1: {
    TaskError: {
      "TooOften": 1n,
      "NoTask": 2n,
      "NotDue": 3n,
    },
    TaskEvent: __gh_client_contract.defineContractEvent<
      "TaskEvent",
      flyby_engine.v0_1.TaskEvent["topics"],
      flyby_engine.v0_1.TaskEvent["fields"],
      flyby_engine.v0_1.TaskEventFilter
    >({
      name: "TaskEvent",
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
        { name: "task", type: spec.events[0]!.fields[1]!.ty },
      ],
      codecs: __gh_codecs,
    }),
  },
} as const;

export type FlybyTasksEvent = flyby_engine.v0_1.TaskEvent;

export function decodeEvent(__gh_event: { topics: globalThis.Uint8Array[]; data: globalThis.Uint8Array }): FlybyTasksEvent | null {
  return flyby_engine.v0_1.TaskEvent.decode(__gh_event);
}

// The types the namespaces above refer to, under names no declaration can capture.
export namespace __gh_codegen {
  export type flyby_engine$v0_1$Task = flyby_engine.v0_1.Task;
  export type flyby_engine$v0_1$TaskError = flyby_engine.v0_1.TaskError;
}
