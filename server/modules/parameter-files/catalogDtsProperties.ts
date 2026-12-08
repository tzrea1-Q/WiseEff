import type { Queryable } from "../../shared/database/client";
import { ApiError } from "../../shared/http/errors";
import { PropertyKey, type CatalogSnapshot, type DefinitionRevisionSnapshot } from "../catalog-kernel/interface";
import type { DtsEffectiveConfigSet } from "../dts";
import { readSourceRegistrationAgreement } from "../parameter-bindings/binding";
import {
  nearestAncestorCompatibles, parseCompatibles, rawTextToPayload, resolveObservedSubject,
} from "../parameter-bindings/catalogProjectValueSync";
import { assertCanonicalValueConstraints } from "../parameter-bindings/values/service";
import { CatalogSubjectId } from "../parameter-catalog-contract";
import { isStructuralPropertyKey } from "../parameter-topology/parameterSurface";

/** A DTS property is managed only in the context of its own recognized, registered subject. */
export async function* registeredDtsProperties(
  db: Queryable, organizationId: string, snapshot: CatalogSnapshot, effective: DtsEffectiveConfigSet,
) {
  const registrations = new Map<string, { readonly id: string } | null>();
  for (const node of effective.nodesByLocator.values()) {
    if (node.deleted) continue;
    const compatible = node.properties.get("compatible");
    const subject = resolveObservedSubject(snapshot, {
      compatibles: parseCompatibles(compatible && !compatible.deleted ? compatible.rawText : null),
      nodeName: node.name,
      ownerCompatibles: nearestAncestorCompatibles(effective.nodesByLocator, node.nodeLocator),
    });
    if (!subject) continue;
    let registration = registrations.get(subject.subjectId);
    if (registration === undefined) {
      registration = await readSourceRegistrationAgreement(db, { organizationId, subjectId: subject.subjectId });
      registrations.set(subject.subjectId, registration);
    }
    if (!registration) continue;
    for (const [name, property] of node.properties) {
      if (property.deleted || isStructuralPropertyKey(name)) continue;
      const definition = snapshot.getDefinition({ subjectId: CatalogSubjectId(subject.subjectId), propertyKey: PropertyKey(name) });
      if (definition.status === "found") yield { node, name, property, subject, registration, definition: definition.definition };
    }
  }
}

export function checkDtsPropertyValue(name: string, rawText: string, definition: DefinitionRevisionSnapshot) {
  let payload: ReturnType<typeof rawTextToPayload> | undefined;
  try {
    payload = rawTextToPayload(name, rawText);
    assertCanonicalValueConstraints(definition, payload, true);
    return { ok: true, payload } as const;
  } catch (error) {
    const excerpt = rawText.length > 160 ? rawText.slice(0, 160) + "…" : rawText;
    if (!payload && (error instanceof SyntaxError || error instanceof RangeError)) {
      return { ok: false, code: "dts-property-value", message: `无法解析属性 ${name} 的 DTS 值 ${excerpt}。`,
        rawMessage: error.message.slice(0, 320) } as const;
    }
    if (payload && error instanceof ApiError && error.details.reason === "definition-value-constraint"
      && typeof error.details.constraintMessage === "string") {
      const actual = payload.kind === "boolean" ? `${payload.value}（布尔值）` : excerpt || "空值";
      return { ok: false, code: "definition-value-constraint",
        message: `属性 ${name} 的实际值为 ${actual}。${error.details.constraintMessage}。` } as const;
    }
    throw error;
  }
}
