import { operatorFeedback } from "./prompt-feedback";
import { authoredMachineForCaller } from "./authored-machine";
import { browserMachineDefinition } from "./browser-machine";
import type { BusinessUnit } from "./models";
import type { ProductionUnitContract } from "./production-architecture";

type Delivery = Pick<ProductionUnitContract, "unitId" | "primaryMachineId" | "outputs">;
type Machine = BusinessUnit | Pick<BusinessUnit, "id" | "kind" | "businessSystemId">;

/** Both a draft and a frozen run use the effective output requirements, including downstream ports. */
export function primaryMachineReadiness(systemId: string, contract: Delivery, machine?: Machine) {
  const { unitId, primaryMachineId } = contract;
  const required = [...new Set(contract.outputs.flatMap(port => port.required && port.artifactKind ? [port.artifactKind] : []))];
  const unavailable = (reason: string, message: string) => ({
    unitId, primaryMachineId, ready: false as const, reason, required,
    message: operatorFeedback("machine-binding", { unitId, primaryMachineId, message }),
  });
  const bound = machine?.id === primaryMachineId && machine.businessSystemId === systemId
    && "metadata" in machine && machine.status === "ready" ? machine : undefined;
  const definition = bound && authoredMachineForCaller(bound, systemId);
  const browser = bound && browserMachineDefinition(bound);
  if (!definition && !browser) {
    return unavailable("primary-machine-unavailable", operatorFeedback("machine-publish"));
  }
  // Browser calls return page observations. Only authored calls record products.
  // Older same-system entrypoints can return products without a productKinds restriction.
  const tools = definition?.tools;
  const missing = browser ? required : tools?.length && tools.every(tool => tool.productKinds?.length)
    ? required.filter(kind => !tools.some(tool => tool.productKinds?.includes(kind))) : [];
  if (missing.length) {
    return unavailable("primary-machine-products-missing",
      operatorFeedback("machine-products", { missing: missing.join(", ") }));
  }
  return { unitId, primaryMachineId, ready: true as const, required };
}
