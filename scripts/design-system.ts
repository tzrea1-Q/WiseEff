import ts from "typescript";
import type { UiViolation } from "./check-ui-standards";

const provider = "src/components/design-system/DesignProvider.tsx";
const surfaces = new Set([
  "src/OrganizationPage.tsx",
  "src/UserPermissionsPage.tsx",
  "src/components/ParameterImportWizard/ImportReviewCard.tsx",
  "src/components/ParameterImportWizard/ParameterImportWizard.tsx",
  "src/components/ParameterImportWizard/steps/PasteImportContentDialog.tsx",
  "src/components/ParameterImportWizard/steps/StepBatchPreview.tsx",
  "src/components/ParameterImportWizard/steps/StepConfirmApply.tsx",
  "src/components/ParameterImportWizard/steps/StepParseReport.tsx",
  "src/components/ParameterImportWizard/steps/StepRowReview.tsx",
  "src/components/ParameterImportWizard/steps/StepSourceAndProject.tsx",
  "src/components/ParameterTablePager.tsx",
  "src/components/admin/MemberDetailsDialog.tsx",
  "src/components/admin/MemberOidcIdentityPanel.tsx",
  "src/components/admin/MemberOrganizationRolesPanel.tsx",
  "src/components/admin/ProjectAdminFormDialog.tsx",
  "src/components/admin/ProjectAdminTable.tsx",
  "src/components/admin/ProjectDeletionPreviewDialog.tsx",
  "src/components/design-system/DetailDrawer.tsx",
  "src/components/design-system/FormDialog.tsx",
  "src/components/design-system/ListFilters.tsx",
  "src/components/parameter-admin-next/CanonicalDriverDiscovery.tsx",
  "src/components/parameter-admin-next/CanonicalSubjectPlacementPanel.tsx",
  "src/components/parameter-admin-next/ModuleStructureExport.tsx",
  "src/components/parameter-admin-next/ModuleStructureImport.tsx",
  "src/components/parameter-admin-next/ModuleStructureImportError.tsx",
  "src/components/parameter-admin-next/ProjectDefinitionRevisionsPanel.tsx",
  "src/components/parameter-admin-next/ProjectReviewRolesPanel.tsx",
  "src/components/parameter-admin-next/ProjectValueBulkImportAction.tsx",
  "src/components/parameter-admin-next/ProjectsOperationsPanel.tsx",
  "src/components/parameter-admin-next/SubjectRecognitionDialog.tsx",
  "src/components/parameter-topology/DtsParameterWorkbench.tsx",
  "src/components/parameter-topology/DtsParameterWorkbenchTable.tsx",
  "src/components/parameter-topology/ModuleAttributionRowActions.tsx",
  "src/components/parameter-topology/ModuleAttributionTree.tsx",
  "src/components/parameter-topology/ModuleMoveDialog.tsx",
  "src/components/parameter-topology/ParameterModuleMappingPanel.tsx",
  "src/features/organization/AccountTransferDialog.tsx",
  "src/features/organization/ExperienceRegistrationSettings.tsx",
  "src/features/organization/InvitationAcceptancePage.tsx",
  "src/features/organization/OrganizationAdministratorControls.tsx",
  "src/features/organization/OrganizationAssetHandoverPanel.tsx",
  "src/features/organization/OrganizationDeletionPreviewDialog.tsx",
  "src/features/organization/OrganizationErasureDialog.tsx",
  "src/features/organization/OrganizationInvitationsPage.tsx",
  "src/features/organization/OrganizationOverviewPanel.tsx",
  "src/features/organization/OrganizationProjectBulkGrants.tsx",
  "src/features/organization/OrganizationProjectHandoverPanel.tsx",
  "src/features/organization/OrganizationProjectsPanel.tsx",
  "src/features/organization/OrganizationTeamsPage.tsx",
  "src/features/organization/OrganizationWorkspace.tsx",
  "src/features/organization/PlatformOrganizationsPage.tsx",
  "src/features/organization/UserImportDialog.tsx",
  "src/features/parameter-catalog-governance/BatchRegistrationTable.tsx",
  "src/features/parameter-catalog-governance/CatalogOrganizationSurface.tsx",
  "src/features/parameter-catalog-governance/ClaimedOwnerPublicationDialog.tsx",
  "src/features/parameter-catalog-governance/DefinitionEditorBody.tsx",
  "src/features/parameter-catalog-governance/DefinitionImportDialog.tsx",
  "src/features/parameter-catalog-governance/DefinitionLifecycleDialog.tsx",
  "src/features/parameter-catalog-governance/DefinitionRevisionReview.tsx",
  "src/features/parameter-catalog-governance/DefinitionValueSchemaFields.tsx",
  "src/features/parameter-catalog-governance/DriverDirectoryExport.tsx",
  "src/features/parameter-catalog-governance/DtsExamplesEditor.tsx",
  "src/features/parameter-catalog-governance/ProposalPanel.tsx",
  "src/features/parameter-catalog-governance/PublicationDialog.tsx",
  "src/features/parameter-catalog-governance/RegistrationDialog.tsx",
  "src/features/parameter-catalog-governance/RegistrationLifecycleDialog.tsx",
  "src/features/parameter-catalog-governance/RegistrationOwnerDialog.tsx",
  "src/features/parameter-catalog-governance/ReviewQueue.tsx",
  "src/features/parameter-catalog-governance/ReviewResolutionDialog.tsx",
  "src/features/parameter-catalog-governance/SubjectIdentityPublicationDialog.tsx",
  "src/features/parameter-catalog/CatalogPage.tsx",
  "src/features/parameter-catalog/DefinitionBatchBar.tsx",
  "src/features/parameter-catalog/DefinitionDeletionDialog.tsx",
  "src/features/parameter-catalog/DefinitionTable.tsx",
  "src/features/parameter-catalog/ProjectComparison.tsx",
  "src/features/parameter-catalog/ProjectConfigurations.tsx",
  "src/features/product-feedback/FeedbackAdminPage.tsx",
  "src/features/workflow-publication/WorkflowPublicationPage.tsx"
]);

const components = new Set([
  "Button", "Checkbox", "Input", "InputNumber", "Radio", "Select", "Switch", "Form",
  "Table", "Tag", "Pagination", "Descriptions", "Steps", "Progress", "Tabs",
  "Alert", "Empty", "Result", "Skeleton", "Spin", "Flex", "Space", "Divider"
]);

// Keep the provider off the app entry and out of unrelated feature modules.
// Disallow deep imports, global resets and a second primitive family on migrated surfaces.
export function scanDesignSystem(file: string, content: string): UiViolation[] {
  const surface = surfaces.has(file);
  const violations: UiViolation[] = [];
  if (file.endsWith(".css")) {
    for (const match of content.matchAll(/@import\s+(?:url\(\s*)?["']?~?antd\//gi)) {
      violations.push({ rule: "design-system", file, line: content.slice(0, match.index).split("\n").length, detail: "Global Ant stylesheet" });
    }
    return violations;
  }
  if (!surface && !/antd|DesignProvider|\\/.test(content)) return violations;
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
  const report = (node: ts.Node, detail: string) => {
    violations.push({ rule: "design-system", file, line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, detail });
  };
  let hasProvider = false;
  let hasFilePicker = false;
  function visit(node: ts.Node) {
    const specifier = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier :
      ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require")) ? node.arguments[0] : undefined;
    if (specifier && ts.isStringLiteralLike(specifier)) {
      const name = specifier.text;
      const designTest = file.startsWith("src/components/design-system/") && file.endsWith(".test.tsx");
      if (/^antd(?:\/|$)/.test(name)) {
        if (surface && name === "antd" && ts.isImportDeclaration(node)) {
          const clause = node.importClause;
          const bindings = clause?.namedBindings;
          if (clause?.name || !bindings || !ts.isNamedImports(bindings) ||
              bindings.elements.some(item => !item.isTypeOnly && !components.has((item.propertyName ?? item.name).text))) {
            report(specifier, "Use named approved controls only");
          }
        } else if (!((name === "antd" && (file === provider || designTest)) ||
            (name === "antd/locale/zh_CN" && file === provider))) {
          report(specifier, "Out-of-scope import " + name);
        }
      }
      if (/\/DesignProvider(?:\.[jt]sx?)?$/.test(name) && !surface && !designTest) report(specifier, "Out-of-scope provider");
      if (surface && /\/ui\/(button|input|textarea|table|select|badge|dialog|sheet)(?:\.[jt]sx?)?$/.test(name)) {
        report(specifier, "Mixed controls " + name);
      }
    }
    if (surface && (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node))) {
      const tag = node.tagName.getText(source);
      if (tag === "DesignProvider" && ts.isJsxOpeningElement(node)) hasProvider = true;
      // Only the hidden OS picker behind the XLSX import button is native.
      const attributes = node.attributes.properties;
      const picker = tag === "input" && !hasFilePicker && file === "src/features/organization/UserImportDialog.tsx" &&
        !attributes.some(ts.isJsxSpreadAttribute) &&
        attributes.some(prop => ts.isJsxAttribute(prop) && prop.name.getText(source) === "hidden" && !prop.initializer) &&
        attributes.some(prop => ts.isJsxAttribute(prop) && prop.name.getText(source) === "type" &&
          prop.initializer && ts.isStringLiteral(prop.initializer) && prop.initializer.text === "file");
      if (picker) hasFilePicker = true;
      // Definition previews intentionally retain semantic tables with ProjectTree row groups.
      if ((!picker && ["button", "input", "textarea"].includes(tag)) ||
          (tag === "table" && file.endsWith("/ProjectReviewRolesPanel.tsx"))) {
        report(node, "Native control " + tag);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
  if (surface && !hasProvider) report(source, "Missing DesignProvider");
  return violations;
}
