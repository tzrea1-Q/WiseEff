import { Button } from "antd";
import { DesignProvider } from "@/components/design-system/DesignProvider";
import { actionStyle } from "@/components/design-system/actionStyle";
import { useScopeChanged } from "@/hooks/useScopeKey";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { useProjectPath } from "@/components/common/ProjectTree";
import { ConfirmDialog } from "@/components/common/ConfirmDialog";
import type { createMemberAdditionIntentClient, MemberAdditionIntent } from "@/infrastructure/http/memberAdditionIntentClient";
import { currentSharedOperationSession } from "@/application/project-configuration/sharedOperationSession";
import "./workbench-member-addition-dialog.css";

export function SharedMemberPendingOperations({client,scope,refresh,onResolved,focus,onClearFocus}:{client:ReturnType<typeof createMemberAdditionIntentClient>;scope:string;refresh:number;onResolved:()=>void;focus?:{projectId:string;configSetId:string};onClearFocus?:()=>void}){
  const projectPath = useProjectPath();
  const focusKey=JSON.stringify(focus??null);
  const [page,setPage]=useState(0),[reload,setReload]=useState(0),[loaded,setLoaded]=useState<{scope:string;focusKey:string;page:number;items:MemberAdditionIntent[];total:number}|null>(null);
  const [error,setError]=useState(""),[selected,setSelected]=useState<MemberAdditionIntent|null>(null),[busy,setBusy]=useState(false),[actionError,setActionError]=useState("");
  const viewKey=JSON.stringify([scope,focusKey,page]);
  // Returning to the same configuration must not revive a prior stop or acknowledgement.
  const view = useMemo(() => ({ client, viewKey }), [client, viewKey]);
  const active = useRef<typeof view | null>(null);
  useLayoutEffect(() => {
    active.current = view;
    return () => { active.current = null; };
  }, [view]);
  if (useScopeChanged(scope)) setPage(0);
  if (useScopeChanged(view)) {
    setSelected(null);
    setBusy(false);
    setActionError("");
    setLoaded(null);
  }
  if (useScopeChanged(client, scope, page, reload, refresh, focus, focusKey)) setError("");
  useEffect(() => {
    let current = true;
    const session = currentSharedOperationSession();
    const request = focus ? client.target(focus.projectId, focus.configSetId) : client.list(page * 50);
    void request.then(result => {
      if (!current || active.current !== view || session !== currentSharedOperationSession()) return;
      if (!focus && page > 0 && result.items.length === 0) setPage(Math.max(0, Math.ceil(result.total / 50) - 1));
      else setLoaded({ scope, focusKey, page, ...result });
    }).catch(() => {
      if (current && active.current === view && session === currentSharedOperationSession()) setError("无法读取待核对操作，请重试。");
    });
    return () => { current = false; };
  }, [client, scope, page, reload, refresh, focus, focusKey, view]);
  const list=loaded?.scope===scope&&loaded.focusKey===focusKey&&loaded.page===page?loaded:null;
  if (!error && (!list || (!focus && !list.items.length))) return null;
  const act=async(item:MemberAdditionIntent,action:"stop"|"ack")=>{
    if(busy)return;const started=view,session=currentSharedOperationSession();setBusy(true);setActionError("");
    try{
      const result=action==="stop"?await client.stop(item):await client.acknowledge(item);
      if(active.current!==started||session!==currentSharedOperationSession())return;
      if(action==="stop")setSelected(result);else setSelected(null);
      setReload(value=>value+1);onResolved();
    }catch{if(active.current===started&&session===currentSharedOperationSession())setActionError("无法确认操作结果，请稍后重试。");}
    finally{if(active.current===started&&session===currentSharedOperationSession())setBusy(false);}
  };
  return <DesignProvider>
    <section className="shared-member-pending" aria-label="待核对操作">
      {error ? <>
        <p role="alert">{error}</p>
        <Button {...actionStyle("outline")} htmlType="button" onClick={() => setReload(value => value + 1)}>重试</Button>
      </> : !list?.items.length ? <>
        <p>此配置没有待核对操作。</p>
        <Button {...actionStyle("outline")} htmlType="button" onClick={onClearFocus}>查看全部</Button>
      </> : <>
        <h2>待核对操作</h2>
        {focus ? <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={onClearFocus}>查看全部</Button> : null}
        <ul>{list.items.map(item => <li key={item.id}>
          <span>{projectPath(item.projectId, item.projectName)} · {item.configSetName === "default" ? "默认配置" : item.configSetName}：</span>
          <span>{item.status === "pending" ? "结果尚未确认" : item.status === "applied" ? "已应用" : "已停止"}</span>{" "}
          <Button {...actionStyle("outline", "sm")} htmlType="button" onClick={() => { setActionError(""); setSelected(item); }}>核对</Button>
        </li>)}</ul>
        {!focus && list.total > 50 ? <nav aria-label="待核对操作分页">
          <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={page === 0} onClick={() => setPage(value => value - 1)}>上一页</Button>
          <span>{page + 1} / {Math.ceil(list.total / 50)}</span>
          <Button {...actionStyle("outline", "sm")} htmlType="button" disabled={(page + 1) * 50 >= list.total} onClick={() => setPage(value => value + 1)}>下一页</Button>
        </nav> : null}
        {selected ? <ConfirmDialog open title="核对操作" description={<>
          <p>{projectPath(selected.projectId, selected.projectName)} · {selected.configSetName === "default" ? "默认配置" : selected.configSetName}</p>
          <p>{selected.status === "pending" ? "操作结果尚未确认。停止后，即使原请求仍在途中，也不会再执行；如果已经应用，会显示实际结果。"
            : selected.status === "applied" ? "操作已应用。" : "操作已停止，不会再执行。"}</p>
        </>} confirmLabel={selected.status === "pending" ? "确认停止" : "知道了"} cancelLabel="稍后处理"
          pending={busy} pendingLabel="正在核对…" error={actionError} onCancel={() => setSelected(null)}
          onConfirm={() => void act(selected, selected.status === "pending" ? "stop" : "ack")} /> : null}
      </>}
    </section>
  </DesignProvider>;
}
