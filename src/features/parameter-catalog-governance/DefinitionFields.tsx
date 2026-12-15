import { useId } from "react";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { Checkbox, Input } from "antd";
import { SelectControl } from "@/components/common/SelectControl";
import type { CatalogSubjectResponse } from "@/infrastructure/http/parameterCatalogDtos";
import { catalogSubjectTypeLabel } from "../parameter-catalog/catalogPresentation";
import type { ContentDraft } from "./DefinitionRevisionReview";
import { DefinitionValueSchemaFields } from "./DefinitionValueSchemaFields";
import { DtsExamplesEditor } from "./DtsExamplesEditor";
import { publicationCopy, publicationSupportedUnits, type PublicationDraft, type PublicationValueSchema } from "./publicationState";

export function DefinitionTextField({ label, value, onChange, placeholder, rows, required, disabled, invalid, errorId, maxLength, list }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  rows?: number;
  required?: boolean;
  invalid?: boolean;
  errorId?: string;
  maxLength?: number;
  list?: string;
  disabled: boolean;
}) {
  const control = {
    className: "definition-editor__text",
    "aria-label": label,
    "aria-required": required,
    "aria-invalid": invalid,
    "aria-describedby": invalid ? errorId : undefined,
    status: invalid ? "error" as const : undefined,
    maxLength,
    value,
    disabled,
    placeholder,
    onChange: (event: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange(event.target.value)
  };
  return (
    <label className={rows ? "definition-editor__field definition-editor__field--full" : "definition-editor__field"}>
      <span className="definition-editor__field-label">
        {label}{required ? <span className="definition-editor__required" aria-hidden="true">*</span> : null}
      </span>
      {rows ? <Input.TextArea {...control} rows={rows} /> : <Input {...control} list={list} />}
    </label>
  );
}

type Subject = CatalogSubjectResponse["item"];

function subjectOption(subject: Subject, create: boolean) {
  const type = catalogSubjectTypeLabel(subject.type);
  const aliases = subject.formalAliases?.filter(item => item.status === "active").map(item => item.selector) ?? subject.aliases;
  const alias = subject.registration.status !== "unregistered" ? subject.registration.displayAlias : undefined;
  const name = [subject.canonicalName, alias].filter(Boolean).join(" · ");
  return {
    value: subject.id,
    label: create ? type + " · " + name : name,
    searchText: [
      type, subject.type, subject.canonicalType, ...aliases, ...(subject.recognitionSelectors ?? []),
    ].filter(Boolean).join("\n"),
  };
}

export function DefinitionFields({
  create = false, subjects, subjectId, unavailableName, onSubjectChange, propertyKey, onKeyChange,
  content, onChange, schema, schemaError, disabled, hadDtsExamples, invalidField, errorId,
}: {
  create?: boolean;
  subjects: readonly Subject[];
  subjectId: string;
  unavailableName?: string;
  onSubjectChange: (id: string) => void;
  propertyKey: string;
  onKeyChange: (value: string) => void;
  content: ContentDraft;
  onChange: (patch: Partial<ContentDraft>) => void;
  schema?: PublicationValueSchema;
  schemaError: string;
  disabled: boolean;
  hadDtsExamples?: boolean;
  invalidField?: keyof PublicationDraft;
  errorId?: string;
}) {
  const id = useId();
  const subjectLabel = create ? publicationCopy.subject : "主体";
  const subject = subjects.find(item => item.id === subjectId);
  const kind = subject?.canonicalType ?? subject?.type;
  const dts = kind === "driver" || kind === "node-type";
  const field = (key: keyof PublicationDraft) => ({ disabled, invalid: invalidField === key, errorId });

  return <DesignProvider><div className="definition-editor__card">
    <section className="definition-editor__fields" aria-label="基本信息">
      <h3 className="definition-editor__card-title definition-editor__field--full">基本信息</h3>
      <div className="definition-editor__field">
        <label className="definition-editor__field-label" htmlFor={id}>
          {subjectLabel}<span className="definition-editor__required" aria-hidden="true">*</span>
        </label>
        <SelectControl id={id} searchInPopup ariaLabel={subjectLabel} ariaRequired
          value={subjectId} disabled={disabled} onValueChange={onSubjectChange}
          ariaInvalid={invalidField === "subjectId"} ariaDescribedBy={invalidField === "subjectId" ? errorId : undefined}
          options={[
            ...(create ? [{ value: "", label: "选择主体" }] : []),
            ...(subjectId && !subject ? [{ value: subjectId, disabled: true,
              label: (unavailableName || (create ? "原主体" : subjectId)) + (create ? "（当前不可编写）" : "（当前不可用）") }] : []),
            ...subjects.map(item => subjectOption(item, create))
          ]} />
      </div>
      <DefinitionTextField label="属性键" required {...field("propertyKey")} value={propertyKey} onChange={onKeyChange} />
      <DefinitionTextField label={create ? publicationCopy.displayName : "显示名"} required {...field("displayName")}
        value={content.displayName} onChange={displayName => onChange({ displayName })} />
      <DefinitionTextField label="单位" {...field("unit")} placeholder="例如 mA、us、℃" list={id + "-units"}
        value={content.unit} onChange={unit => onChange({ unit })} />
      <datalist id={id + "-units"}>{publicationSupportedUnits.map(unit => <option key={unit} value={unit} />)}</datalist>
    </section>
    <section className="definition-editor__fields" aria-label="取值类型与约束">
      <h3 className="definition-editor__card-title definition-editor__field--full">取值类型与约束</h3>
      <DefinitionValueSchemaFields draft={content.schema} disabled={disabled}
        onChange={next => { if (next) onChange({ schema: next }); }} />
      {schemaError && <p className="definition-editor__field--full definition-editor__error" role="alert">{schemaError}</p>}
    </section>
    <section className="definition-editor__fields" aria-label="参数文档">
      <h3 className="definition-editor__card-title definition-editor__field--full">参数文档</h3>
      <DefinitionTextField label="简述" {...field("description")} rows={1} maxLength={512}
        placeholder="用一句话概括参数用途" value={content.description} onChange={description => onChange({ description })} />
      <DefinitionTextField label="说明" {...field("documentation")} rows={2}
        placeholder="填写工程含义、硬件接口与约束要求" value={content.documentation} onChange={documentation => onChange({ documentation })} />
    </section>
    <section className="definition-editor__fields" aria-label="参数示例">
      <h3 className="definition-editor__card-title definition-editor__field--full">参数示例</h3>
      <DefinitionTextField label={publicationCopy.examples} rows={3} {...field("examples")}
        placeholder={publicationCopy.examplesPlaceholder} value={content.examples} onChange={examples => onChange({ examples })} />
      {dts && <DtsExamplesEditor examples={content.dtsExamples} propertyKey={propertyKey} schema={schema} disabled={disabled}
        onChange={items => onChange({ dtsExamples: items.length || hadDtsExamples ? items : undefined })} />}
    </section>
    {dts && <section className="definition-editor__fields" aria-label="调试能力">
      <h3 className="definition-editor__card-title definition-editor__field--full">调试能力</h3>
      <Checkbox className="definition-editor__field--full" disabled={disabled} checked={content.supportsDtsHotReload === true}
        onChange={event => onChange({ supportsDtsHotReload: event.target.checked })}>
        {publicationCopy.supportsDtsHotReload}
      </Checkbox>
    </section>}
  </div></DesignProvider>;
}
