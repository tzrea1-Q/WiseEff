export type SubjectKind = "driver" | "node-type" | "configuration-schema";

export type ImportDiagnostic = {
  subjectHeading: string;
  definitionHeading: string;
  field: string;
  message: string;
  line: number;
};

export type SyntaxDiagnostic = ImportDiagnostic & {
  subjectLine?: number;
  definitionLine?: number;
};

export type Field = { name: string; value: string; line: number; literalDash?: boolean };
export type Definition = {
  heading: string;
  line: number;
  propertyKey: string;
  displayName: string;
  fields: Field[];
  documentation: string;
  documentationLine?: number;
  dtsExamples?: { line: number; clearLine?: number; blocks: { text: string; line: number; contentLine: number }[] };
};
export type Subject = {
  heading: string;
  line: number;
  kind: SubjectKind | null;
  selector: string;
  metadataLines: { text: string; line: number }[];
  definitions: Definition[];
};
export type SyntaxTree = { subjects: Subject[]; diagnostics: SyntaxDiagnostic[]; referenceOnlyDriver?: string };

export type SubjectMatch = {
  subjectId: string;
  canonicalName: string;
  source: "catalog-primary" | "catalog-alias" | "organization-compatible";
};

export type OrganizationImportMatches = {
  rules: ReadonlyMap<string, readonly string[]>;
  selections?: readonly { selector: string; subjectId: string }[];
};

export type ImportEntry = {
  fileName?: string;
  subjectHeading: string;
  definitionHeading: string;
  selector: string;
  propertyKey: string;
  displayName: string;
  match?: SubjectMatch;
  matchCandidates?: SubjectMatch[];
  definitionId?: string;
  operationIndex?: number;
  tightensExistingContract?: boolean;
  outcome: "create" | "revise" | "skip" | "conflict" | "error";
  revisionClass?: "documentation" | "semantic";
  riskClass?: "low" | "high";
  usageSummary?: { policyCount: number | null; projectCount: number; currentValueCount: number };
  diffs?: { field: string; oldValue: unknown; newValue: unknown }[];
  diagnostics: ImportDiagnostic[];
};

export function diagnostic(
  subject: Pick<Subject, "heading">,
  definition: Pick<Definition, "heading"> | null,
  field: string,
  message: string,
  line: number,
): ImportDiagnostic {
  return {
    subjectHeading: subject.heading,
    definitionHeading: definition?.heading ?? "",
    field,
    message,
    line,
  };
}
