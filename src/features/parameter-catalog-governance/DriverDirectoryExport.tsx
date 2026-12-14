import { useEffect, useRef, useState } from "react";
import { Button } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import type { CatalogSubjectResponse, ParameterCatalogRepository } from "@/application/ports/ParameterCatalogRepository";
import { WiseEffApiError } from "@/infrastructure/http/apiClient";
import { catalogFailureReason } from "@/infrastructure/http/parameterCatalogClient";
import { subjectIdsForModule, type CatalogModule } from "../parameter-catalog/catalogModuleScope";

function documentName(name: string, used: Set<string>): string {
  // Reserve room for the extension and a collision suffix within a 255-byte filename.
  const portable = name.replace(/^driver:/u, "").normalize("NFC").replace(/[^\p{L}\p{N}._,@+-]/gu, "_");
  let stem = Array.from(portable).slice(0, 58).join("").replace(/^\.+|\.+$/gu, "") || "driver";
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/iu.test(stem)) stem = "_" + stem;
  let candidate = stem + ".md";
  for (let suffix = 2; used.has(candidate.toLowerCase()); suffix++) {
    candidate = `${stem}-${suffix}.md`;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

export function DriverDirectoryExport({ subjects, modules, moduleId, catalogReleaseId, catalogReleaseDigest, latestCatalogHref, exportDocument }: {
  subjects: readonly CatalogSubjectResponse["item"][];
  modules: readonly CatalogModule[];
  moduleId: string | null;
  catalogReleaseId: string;
  catalogReleaseDigest: string;
  latestCatalogHref: string;
  exportDocument: NonNullable<ParameterCatalogRepository["exportRevisionDocument"]>;
}) {
  const request = useRef<AbortController | null>(null);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState<"" | "drift" | "failed">("");
  useEffect(() => () => { request.current?.abort(); }, []);

  async function download() {
    if (request.current) return;
    const scoped = moduleId ? subjectIdsForModule(subjects, moduleId, modules) : null;
    const drivers = subjects.filter(subject => (subject.canonicalType ?? subject.type) === "driver" && (!scoped || scoped.has(subject.id)));
    setError("");
    if (!drivers.length) {
      setMessage("该目录下没有可导出的驱动。");
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setPending(true);
    setMessage("正在读取驱动参数…");
    try {
      const { default: JSZip } = await import("jszip");
      const zip = new JSZip();
      const used = new Set<string>();
      let readOnly = 0;
      for (const driver of drivers) {
        if (controller.signal.aborted) return;
        const { item } = await exportDocument({ driverSubjectId: driver.id, catalogReleaseDigest }, { catalogReleaseId });
        if (controller.signal.aborted) return;
        zip.file(documentName(driver.canonicalName, used), item.document);
        readOnly += item.skipped.length;
        setMessage(`已读取 ${used.size} / ${drivers.length} 个驱动`);
      }
      const blob = await zip.generateAsync({ type: "blob", compression: "DEFLATE" });
      if (controller.signal.aborted) return;
      const url = URL.createObjectURL(blob);
      try {
        const link = document.createElement("a");
        link.href = url;
        link.download = "驱动参数.zip";
        link.click();
      } finally {
        URL.revokeObjectURL(url);
      }
      setMessage(`已导出 ${drivers.length} 份驱动文档。` + (readOnly ? `其中 ${readOnly} 条参数仅供查阅。` : ""));
    } catch (failure) {
      if (controller.signal.aborted) return;
      setMessage("");
      setError(failure instanceof WiseEffApiError && catalogFailureReason(failure) === "release-drift" ? "drift" : "failed");
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setPending(false);
    }
  }

  return <DesignProvider>
    <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={pending} onClick={() => void download()}>
      {moduleId ? "导出本目录驱动参数" : "导出全目录驱动参数"}
    </Button>
    {message && <span className="parameter-catalog__export-feedback" role="status">{message}</span>}
    {error && <span className="parameter-catalog__export-feedback" role="alert">
      {error === "drift" ? <>目录版本已变化，请<a href={latestCatalogHref}>载入最新目录</a>后重新导出。</> : "驱动参数导出失败，请重试。"}
    </span>}
  </DesignProvider>;
}
