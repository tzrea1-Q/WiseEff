import ts from "typescript";
import type { UiViolation } from "./check-ui-standards";

const provider = "src/components/design-system/DesignProvider.tsx";
const surfaces = new Set([
  "src/features/agent/XiaozeApprovalCardContent.tsx",
  "src/features/agent/XiaozeChatHeader.tsx",
  "src/features/agent/XiaozeConversation.tsx",
  "src/features/agent/XiaozeThreadHistoryPanel.tsx",
  "src/features/agent/XiaozePromptDebugPanel.tsx",
  "src/features/agent/XiaozeTurnReasoningPanel.tsx",
  "src/features/agent/XiaozeWelcomePanel.tsx",
  "src/features/account/ApiAuthPage.tsx",
  "src/features/account/ProfileDialog.tsx",
  "src/components/admin/DataTable.tsx",
  "src/components/ColumnFilter.tsx",
  "src/components/MultiSelectDropdown.tsx",
  "src/components/RiskPicker.tsx",
  "src/components/WorkbenchSheet.tsx",
  "src/DebuggingAdminPage.tsx",
  "src/LogAdminPage.tsx",
  "src/NodeDebuggingPage.tsx",
  "src/OrganizationPage.tsx",
  "src/ParametersPage.tsx",
  "src/ProjectParameterInitializationWizard.tsx",
  "src/UserPermissionsPage.tsx",
  "src/components/LocalDeviceBridgePanel.tsx",
  "src/components/LocalDeviceBridgeToolsPanel.tsx",
  "src/components/LocalDeviceBridgeWizard.tsx",
  "src/components/NodeOperationHistoryPanel.tsx",
  "src/components/ParameterDraftDialog.tsx",
  "src/components/ParameterImportWizard/ImportReviewCard.tsx",
  "src/components/ParameterImportWizard/ParameterImportWizard.tsx",
  "src/components/ParameterImportWizard/steps/PasteImportContentDialog.tsx",
  "src/components/ParameterImportWizard/steps/StepBatchPreview.tsx",
  "src/components/ParameterImportWizard/steps/StepConfirmApply.tsx",
  "src/components/ParameterImportWizard/steps/StepParseReport.tsx",
  "src/components/ParameterImportWizard/steps/StepRowReview.tsx",
  "src/components/ParameterImportWizard/steps/StepSourceAndProject.tsx",
  "src/components/ParameterTablePager.tsx",
  "src/components/ParametersTable.tsx",
  "src/components/admin/ArchiveDebugNodeDialog.tsx",
  "src/components/admin/AuditEventDetailDialog.tsx",
  "src/components/admin/AuditEventDetailPanel.tsx",
  "src/components/admin/AuditRelatedTimeline.tsx",
  "src/components/admin/AuditTimeline.tsx",
  "src/components/admin/AuditWorkspace.tsx",
  "src/components/admin/DebugModuleDeletionDialog.tsx",
  "src/components/admin/DebugModuleManagementDialog.tsx",
  "src/components/admin/DebugModuleMoveDialog.tsx",
  "src/components/admin/DebugNodeCatalogImportDialog.tsx",
  "src/components/admin/DebugNodeEditorDialog.tsx",
  "src/components/admin/DebugNodeLibraryTable.tsx",
  "src/components/admin/DriverUploadSummaryDialog.tsx",
  "src/components/admin/LogRecordDrawer.tsx",
  "src/components/admin/MemberDetailsDialog.tsx",
  "src/components/admin/MemberOidcIdentityPanel.tsx",
  "src/components/admin/MemberOrganizationRolesPanel.tsx",
  "src/components/admin/ModuleCreateDialog.tsx",
  "src/components/admin/ModuleDefinitionForm.tsx",
  "src/components/admin/ModuleEditDialog.tsx",
  "src/components/admin/OrganizationBridgePanel.tsx",
  "src/components/admin/PageInsightBar.tsx",
  "src/components/admin/ProjectAdminFormDialog.tsx",
  "src/components/admin/ProjectAdminTable.tsx",
  "src/components/admin/ProjectDeletionPreviewDialog.tsx",
  "src/components/admin/ReloadConfigurationAdminPanel.tsx",
  "src/components/admin/TimeWindowSelect.tsx",
  "src/components/common/FileDropZone.tsx",
  "src/components/common/ImportDialog.tsx",
  "src/components/design-system/DetailDrawer.tsx",
  "src/components/design-system/FormDialog.tsx",
  "src/components/design-system/ListFilters.tsx",
  "src/components/notifications/NotificationPanel.tsx",
  "src/components/parameter-admin-next/CanonicalDriverDiscovery.tsx",
  "src/components/parameter-admin-next/CanonicalSubjectPlacementPanel.tsx",
  "src/components/parameter-admin-next/ModuleStructureExport.tsx",
  "src/components/parameter-admin-next/ModuleStructureImport.tsx",
  "src/components/parameter-admin-next/ModuleStructureImportError.tsx",
  "src/components/parameter-admin-next/ParamAdminEmptyState.tsx",
  "src/components/parameter-admin-next/ProjectDefinitionRevisionsPanel.tsx",
  "src/components/parameter-admin-next/ProjectReviewRolesPanel.tsx",
  "src/components/parameter-admin-next/ProjectValueBulkImportAction.tsx",
  "src/components/parameter-admin-next/ProjectsOperationsPanel.tsx",
  "src/components/parameter-admin-next/SubjectRecognitionDialog.tsx",
  "src/components/parameter-topology/ApiProjectTopologyWorkspace.tsx",
  "src/components/parameter-topology/BindingDetailPanel.tsx",
  "src/components/parameter-topology/DtsBindingCompareDialog.tsx",
  "src/components/parameter-topology/DtsBindingDetailDialog.tsx",
  "src/components/parameter-topology/DtsBindingDraftTray.tsx",
  "src/components/parameter-topology/DtsBindingHistoryDiffDialog.tsx",
  "src/components/parameter-topology/DtsNodeEnablementDialog.tsx",
  "src/components/parameter-topology/DtsParameterWorkbench.tsx",
  "src/components/parameter-topology/DtsParameterWorkbenchTable.tsx",
  "src/components/parameter-topology/FieldInfoTip.tsx",
  "src/components/parameter-topology/JsonBindingPanel.tsx",
  "src/components/parameter-topology/ModuleAttributionRowActions.tsx",
  "src/components/parameter-topology/ModuleAttributionTree.tsx",
  "src/components/parameter-topology/ModuleMoveDialog.tsx",
  "src/components/parameter-topology/ParameterModuleMappingPanel.tsx",
  "src/components/parameter-topology/ParameterSpecDetail.tsx",
  "src/components/parameter-topology/ProjectTopologyWorkspace.tsx",
  "src/components/parameter-topology/UnclassifiedRootViewDialog.tsx",
  "src/components/parameter-topology/ValueShapeFields.tsx",
  "src/components/parameters/ParameterInspectorDialog.tsx",
  "src/components/parameters/StructuredValueEditor.tsx",
  "src/components/project-configuration-workbench/ProjectConfigurationWorkbench.tsx",
  "src/components/project-configuration-workbench/ProjectSourcePathsDialog.tsx",
  "src/components/project-configuration-workbench/SharedMemberPendingOperations.tsx",
  "src/components/project-configuration-workbench/WorkbenchBaselineDialogs.tsx",
  "src/components/project-configuration-workbench/WorkbenchBaselineDock.tsx",
  "src/components/project-configuration-workbench/WorkbenchCandidateList.tsx",
  "src/components/project-configuration-workbench/WorkbenchCandidateSourceReviewDialog.tsx",
  "src/components/project-configuration-workbench/WorkbenchCanonicalConflictDecision.tsx",
  "src/components/project-configuration-workbench/WorkbenchCanonicalManualSyncDialog.tsx",
  "src/components/project-configuration-workbench/WorkbenchCommandBar.tsx",
  "src/components/project-configuration-workbench/WorkbenchConfigurationFilesDialog.tsx",
  "src/components/project-configuration-workbench/WorkbenchConflictArbitrationDock.tsx",
  "src/components/project-configuration-workbench/WorkbenchCorrectionDialog.tsx",
  "src/components/project-configuration-workbench/WorkbenchDriverDiscovery.tsx",
  "src/components/project-configuration-workbench/WorkbenchEffectiveConfiguration.tsx",
  "src/components/project-configuration-workbench/WorkbenchIncludeResolutions.tsx",
  "src/components/project-configuration-workbench/WorkbenchInitialPinPicker.tsx",
  "src/components/project-configuration-workbench/WorkbenchInitialPinsDialog.tsx",
  "src/components/project-configuration-workbench/WorkbenchInitialSourceDialog.tsx",
  "src/components/project-configuration-workbench/WorkbenchInspectorPanel.tsx",
  "src/components/project-configuration-workbench/WorkbenchJsonRegistrationFields.tsx",
  "src/components/project-configuration-workbench/WorkbenchMemberAdditionDialog.tsx",
  "src/components/project-configuration-workbench/WorkbenchMemberRemovalDialog.tsx",
  "src/components/project-configuration-workbench/WorkbenchPackageImportDialog.tsx",
  "src/components/project-configuration-workbench/WorkbenchPlatformBaselineDialog.tsx",
  "src/components/project-configuration-workbench/WorkbenchProjectSourcesDialog.tsx",
  "src/components/project-configuration-workbench/WorkbenchPropertyDefinition.tsx",
  "src/components/project-configuration-workbench/WorkbenchReleaseReadiness.tsx",
  "src/components/project-configuration-workbench/WorkbenchRevisionGate.tsx",
  "src/components/project-configuration-workbench/WorkbenchSetRootDialog.tsx",
  "src/components/project-configuration-workbench/WorkbenchSetupGate.tsx",
  "src/components/project-configuration-workbench/WorkbenchShellChrome.tsx",
  "src/components/project-configuration-workbench/WorkbenchSourceCanvas.tsx",
  "src/components/project-configuration-workbench/WorkbenchSourceEditingPane.tsx",
  "src/components/project-configuration-workbench/WorkbenchSourceRollbackDialog.tsx",
  "src/components/project-configuration-workbench/WorkbenchSourceTree.tsx",
  "src/components/project-configuration-workbench/WorkbenchTaskDock.tsx",
  "src/features/dts-reload/DtsReloadCandidateEditDialog.tsx",
  "src/features/dts-reload/DtsReloadCandidateTable.tsx",
  "src/features/dts-reload/DtsReloadPage.tsx",
  "src/features/dts-reload/dtsReloadPresentation.tsx",
  "src/features/knowledge/KnowledgeAdminPage.tsx",
  "src/features/knowledge/KnowledgeBatchDialog.tsx",
  "src/features/knowledge/KnowledgeEntryDetailDialog.tsx",
  "src/features/knowledge/KnowledgeEntryEditorDialog.tsx",
  "src/features/knowledge/KnowledgeFileUploadDialog.tsx",
  "src/features/knowledge/KnowledgeImportDialog.tsx",
  "src/features/knowledge/KnowledgePage.tsx",
  "src/features/knowledge/KnowledgePagination.tsx",
  "src/features/knowledge/KnowledgeParameterReferenceChips.tsx",
  "src/features/knowledge/KnowledgeRevisionsDialog.tsx",
  "src/features/knowledge/badges.tsx",
  "src/features/log-analysis/AnalysisTrace.tsx",
  "src/features/log-analysis/LogAdminOverview.tsx",
  "src/features/log-analysis/LogDeletionPreviewDialog.tsx",
  "src/features/log-analysis/LogFileDrawer.tsx",
  "src/features/log-analysis/LogsPage.tsx",
  "src/features/log-analysis/RelatedKnowledgeSection.tsx",
  "src/features/log-analysis/SignalsTab.tsx",
  "src/features/log-analysis/SourceEvidence.tsx",
  "src/features/log-skills/AnalysisCaseDialog.tsx",
  "src/features/log-skills/AnalysisCasesSection.tsx",
  "src/features/log-skills/CreateSkillDialog.tsx",
  "src/features/log-skills/DecodingSection.tsx",
  "src/features/log-skills/ExtractorBuilder.tsx",
  "src/features/log-skills/FileApplicabilitySection.tsx",
  "src/features/log-skills/FormatProfileForm.tsx",
  "src/features/log-skills/FrameEditor.tsx",
  "src/features/log-skills/IntegrationCredentials.tsx",
  "src/features/log-skills/IntegrationSection.tsx",
  "src/features/log-skills/KnowledgeSection.tsx",
  "src/features/log-skills/ParseTestsSection.tsx",
  "src/features/log-skills/ParsingSection.tsx",
  "src/features/log-skills/SignalsSection.tsx",
  "src/features/log-skills/SkillDeletionDialog.tsx",
  "src/features/log-skills/SkillDryRunDrawer.tsx",
  "src/features/log-skills/SkillIdentityDialog.tsx",
  "src/features/log-skills/SkillPackageDialogs.tsx",
  "src/features/log-skills/SkillSamplePane.tsx",
  "src/features/log-skills/SkillWebhookEditor.tsx",
  "src/features/log-skills/SkillWorkspace.tsx",
  "src/features/log-skills/SourceSnapshots.tsx",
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
  "src/features/parameter-catalog-governance/DefinitionDraftPicker.tsx",
  "src/features/parameter-catalog-governance/DefinitionFields.tsx",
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
  "src/features/parameter-home/components/ProjectDestinationDialog.tsx",
  "src/features/parameter-review/CanonicalBatchSubmitDialog.tsx",
  "src/features/parameter-review/CanonicalMemberRemovalReviewPanel.tsx",
  "src/features/parameter-review/CanonicalMemberRemovalSubmitDialog.tsx",
  "src/features/parameter-review/CanonicalProjectValueReviewPanel.tsx",
  "src/features/parameter-review/ParameterChangesPage.tsx",
  "src/features/parameter-review/ParameterReviewPage.tsx",
  "src/features/parameter-review/ParameterSubmissionsPage.tsx",
  "src/features/parameter-review/ReviewInboxActions.tsx",
  "src/features/parameter-review/ReviewProvenance.tsx",
  "src/features/parameter-review/SourceRevisionReviewPanel.tsx",
  "src/features/parameter-review/reviewUi.tsx",
  "src/features/product-feedback/FeedbackAdminDrawer.tsx",
  "src/features/product-feedback/FeedbackAdminPage.tsx",
  "src/features/product-feedback/FeedbackAttachments.tsx",
  "src/features/product-feedback/FeedbackCenterPage.tsx",
  "src/features/product-feedback/FeedbackDialog.tsx",
  "src/features/product-feedback/FeedbackProgressTimeline.tsx",
  "src/features/product-feedback/MyFeedbackView.tsx",
  "src/features/shared-dtsi/PlatformConfigEditor.tsx",
  "src/features/shared-dtsi/PlatformConfigPage.tsx",
  "src/features/shared-dtsi/SharedDtsiDependencies.tsx",
  "src/features/shared-dtsi/SharedDtsiDiagnostics.tsx",
  "src/features/shared-dtsi/SharedDtsiLifecycle.tsx",
  "src/features/shared-dtsi/SharedDtsiPage.tsx",
  "src/features/shared-dtsi/SharedDtsiPlatformIncludes.tsx",
  "src/features/shared-dtsi/SharedDtsiProjectUsages.tsx",
  "src/features/shared-dtsi/SharedDtsiSubjectCreation.tsx",
  // Historical dialog fixtures still exercise the same controlled fields.
  "src/test/retired-debugging/ArchiveDebugParameterDialog.tsx",
  "src/test/retired-debugging/CreateDebugParameterDialog.tsx",
  "src/test/retired-debugging/DebugParameterBindingsDialog.tsx",
  "src/test/retired-debugging/DebugParameterDefinitionDialog.tsx",
  "src/features/workflow-publication/WorkflowPublicationPage.tsx"
]);

const components = new Set([
  "Button", "Checkbox", "Input", "InputNumber", "Radio", "Select", "Switch", "Form",
  "Table", "Tag", "Pagination", "Descriptions", "Steps", "Progress", "Tabs",
  "Alert", "Empty", "Result", "Skeleton", "Spin", "Flex", "Space", "Divider"
]);

const tooltipSurfaces = new Set([
  "src/features/log-skills/SkillWorkspace.tsx",
  "src/components/parameter-topology/FieldInfoTip.tsx",
  "src/features/shared-dtsi/SharedDtsiPage.tsx"
]);

// Each dense editor maps one native toggle over its bytes or visible lines.
const selectionButtons = new Map([
  ["src/features/log-skills/FrameEditor.tsx", "skill-frame-byte"],
  ["src/features/log-skills/SkillSamplePane.tsx", "skill-sample-line skill-sample-line--selectable"]
]);

// Keep the provider off the app entry and out of unrelated feature modules.
// Disallow deep imports, global resets and a second primitive family on migrated surfaces.
export function scanDesignSystem(file: string, content: string): UiViolation[] {
  const surface = surfaces.has(file);
  const violations: UiViolation[] = [];
  if (file.endsWith(".css")) {
    for (const match of content.matchAll(/@import\s+(?:url\(\s*)?["']?~?shadcn\//gi)) {
      violations.push({ rule: "design-system", file, line: content.slice(0, match.index).split("\n").length, detail: "Retired shadcn stylesheet" });
    }
    for (const match of content.matchAll(/@import\s+(?:url\(\s*)?["']?~?antd\//gi)) {
      violations.push({ rule: "design-system", file, line: content.slice(0, match.index).split("\n").length, detail: "Global Ant stylesheet" });
    }
    return violations;
  }
  if (!surface && !/antd|shadcn|DesignProvider|\\/.test(content)) return violations;
  const source = ts.createSourceFile(file, content, ts.ScriptTarget.Latest, true);
  const report = (node: ts.Node, detail: string) => {
    violations.push({ rule: "design-system", file, line: source.getLineAndCharacterOfPosition(node.getStart()).line + 1, detail });
  };
  let hasProvider = false;
  let hasFilePicker = false;
  let selectionClass = selectionButtons.get(file);
  function visit(node: ts.Node) {
    const specifier = ts.isImportDeclaration(node) || ts.isExportDeclaration(node) ? node.moduleSpecifier :
      ts.isCallExpression(node) && (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
        (ts.isIdentifier(node.expression) && node.expression.text === "require")) ? node.arguments[0] : undefined;
    if (specifier && ts.isStringLiteralLike(specifier)) {
      const name = specifier.text;
      if (/^shadcn(?:\/|$)/.test(name)) report(specifier, "Retired shadcn import");
      const designTest = file.startsWith("src/components/design-system/") && file.endsWith(".test.tsx");
      if (/^antd(?:\/|$)/.test(name)) {
        if (surface && name === "antd" && ts.isImportDeclaration(node)) {
          const clause = node.importClause;
          const bindings = clause?.namedBindings;
          if (clause?.name || !bindings || !ts.isNamedImports(bindings) ||
              bindings.elements.some(item => {
                const control = (item.propertyName ?? item.name).text;
                if (control === "Tooltip" && tooltipSurfaces.has(file)) return false;
                return !item.isTypeOnly && !components.has(control);
              })) {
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
      // The shared OS field pins type after any forwarded props. A second
      // input or a spread that can override its type is still a violation.
      const attributes = node.attributes.properties;
      const last = attributes.at(-1);
      const sharedPicker = file === "src/components/common/FileDropZone.tsx" &&
        last && ts.isJsxAttribute(last) && last.name.getText(source) === "type" &&
        last.initializer && ts.isStringLiteral(last.initializer) && last.initializer.text === "file";
      const memberPicker = file === "src/features/organization/UserImportDialog.tsx" &&
        !attributes.some(ts.isJsxSpreadAttribute) &&
        attributes.some(prop => ts.isJsxAttribute(prop) && prop.name.getText(source) === "hidden" && !prop.initializer) &&
        attributes.some(prop => ts.isJsxAttribute(prop) && prop.name.getText(source) === "type" &&
          prop.initializer && ts.isStringLiteral(prop.initializer) && prop.initializer.text === "file");
      const picker = tag === "input" && !hasFilePicker && (sharedPicker || memberPicker);
      if (picker) hasFilePicker = true;
      const literal = (name: string, value: string) => attributes.some(prop => ts.isJsxAttribute(prop) &&
        prop.name.getText(source) === name && prop.initializer && ts.isStringLiteral(prop.initializer) && prop.initializer.text === value);
      const selection = tag === "button" && selectionClass !== undefined && !attributes.some(ts.isJsxSpreadAttribute) &&
        literal("type", "button") && literal("className", selectionClass) && attributes.some(prop =>
          ts.isJsxAttribute(prop) && prop.name.getText(source) === "aria-pressed" && prop.initializer && ts.isJsxExpression(prop.initializer));
      if (selection) selectionClass = undefined;
      // Definition previews intentionally retain semantic tables with ProjectTree row groups.
      if ((!picker && !selection && ["button", "input", "textarea"].includes(tag)) ||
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
