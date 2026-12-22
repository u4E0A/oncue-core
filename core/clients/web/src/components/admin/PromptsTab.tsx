import { useCallback, useEffect, useRef, useState } from "react";
import { Check, History, RotateCcw } from "lucide-react";
import { useAsyncRunner } from "../../hooks/useAsyncRunner";
import { adminApi } from "../../lib/adminApi";
import type { AdminPromptItem } from "../../lib/types";
import { useUIStore } from "../../store/uiStore";
import { InlineConfirm } from "../ui/InlineConfirm";
import { formatDateTime } from "./adminShared";

interface PromptsTabProps {
  syncTick?: number;
  onPromptMutated?: () => void;
}

export function PromptsTab({ syncTick = 0, onPromptMutated }: PromptsTabProps) {
  const pushToast = useUIStore((s) => s.pushToast);
  const { busy: savingPrompt, run } = useAsyncRunner("操作 Prompt 失败");
  const [prompts, setPrompts] = useState<AdminPromptItem[]>([]);
  const [promptsLoading, setPromptsLoading] = useState(true);
  const [selectedPromptKey, setSelectedPromptKey] = useState("ingest_extract");
  const [promptDraft, setPromptDraft] = useState("");
  const [promptNote, setPromptNote] = useState("");
  const [showPromptHistory, setShowPromptHistory] = useState(true);

  const selectedPrompt =
    prompts.find((p) => p.prompt_key === selectedPromptKey) ?? prompts[0] ?? null;
  const promptDirty =
    selectedPrompt !== null && promptDraft.trim() !== selectedPrompt.active_content.trim();

  const dirtyRef = useRef(promptDirty);
  dirtyRef.current = promptDirty;
  const selectedKeyRef = useRef(selectedPromptKey);
  selectedKeyRef.current = selectedPromptKey;
  const initializedRef = useRef(false);

  const cancelledRef = useRef(false);
  useEffect(() => {
    cancelledRef.current = false;
    return () => {
      cancelledRef.current = true;
    };
  }, []);

  const loadPrompts = useCallback(async (preserveDirty: boolean) => {
    setPromptsLoading((prev) => (initializedRef.current ? prev : true));
    try {
      const res = await adminApi.listPrompts();
      if (cancelledRef.current) return;
      setPrompts(res.items);
      const current =
        res.items.find((p) => p.prompt_key === selectedKeyRef.current) || res.items[0];
      if (current) {
        setSelectedPromptKey(current.prompt_key);
        if (!preserveDirty || !dirtyRef.current || !initializedRef.current) {
          setPromptDraft(current.active_content);
        }
      }
      initializedRef.current = true;
    } catch {
      if (!cancelledRef.current && !initializedRef.current) {
        pushToast({ message: "加载 Prompt 策略失败", tone: "warn" });
      }
    } finally {
      if (!cancelledRef.current) setPromptsLoading(false);
    }
  }, [pushToast]);

  useEffect(() => {
    void loadPrompts(initializedRef.current);
  }, [loadPrompts, syncTick]);

  const applyUpdatedPrompt = (updated: AdminPromptItem) => {
    setPrompts((prev) => prev.map((p) => (p.prompt_key === updated.prompt_key ? updated : p)));
    setSelectedPromptKey(updated.prompt_key);
    setPromptDraft(updated.active_content);
    setPromptNote("");
    onPromptMutated?.();
  };

  const handleSavePrompt = async () => {
    if (!selectedPrompt || !promptDraft.trim()) return;
    await run(
      async () => {
        const res = await adminApi.updatePrompt(selectedPrompt.prompt_key, {
          content: promptDraft,
          change_note: promptNote.trim(),
        });
        applyUpdatedPrompt(res.prompt);
        pushToast({
          message: `已保存 ${selectedPrompt.prompt_key} v${res.prompt.active_version}（立即生效）`,
          tone: "success",
        });
      },
      { errorFallback: "保存 Prompt 失败" }
    );
  };

  const handleRollbackPrompt = async (version?: number) => {
    if (!selectedPrompt) return;
    await run(
      async () => {
        const res = await adminApi.rollbackPrompt(selectedPrompt.prompt_key, version ?? 0);
        applyUpdatedPrompt(res.prompt);
        pushToast({
          message: version ? `已回滚至 v${version}` : "已恢复内置多语言默认模板",
          tone: "success",
        });
      },
      { errorFallback: "回滚失败" }
    );
  };

  return (
    <div className="flex flex-col gap-4 text-xs">
      <div className="rounded-lg border border-[#E5E7EB] bg-[#F8F9FA] px-4 py-3">
        <div className="font-semibold text-[#111827]">数据库版本化 Prompt 策略</div>
        <p className="mt-0.5 text-[#6B7280]">
          所有 LangGraph 提取与规划节点直接读取此处生效的版本，保存或回滚后热更新生效，无需重启服务。
        </p>
      </div>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[260px_1fr]">
        <div className="flex flex-col gap-1.5 rounded-lg border border-[#E5E7EB] bg-[#F8F9FA] p-2">
          {prompts.length === 0 ? (
            <div className="px-3 py-6 text-center text-[#9CA3AF]">
              {promptsLoading ? "加载 Prompt 策略中…" : "暂无可配置模板"}
            </div>
          ) : (
            prompts.map((item) => {
              const active = selectedPrompt?.prompt_key === item.prompt_key;
              return (
                <button
                  key={item.prompt_key}
                  type="button"
                  onClick={() => {
                    setSelectedPromptKey(item.prompt_key);
                    setPromptDraft(item.active_content);
                    setPromptNote("");
                  }}
                  className={`flex flex-col gap-1 rounded-md px-3 py-2 text-left transition-colors ${
                    active
                      ? "border border-[#D1D5DB] bg-white shadow-2xs"
                      : "border border-transparent hover:bg-white/70"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate font-medium text-[#111827]">{item.title}</span>
                    <span
                      className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                        item.is_override
                          ? "bg-[#FEF3C7] text-[#92400E]"
                          : "bg-[#E5E7EB]/70 text-[#4B5563]"
                      }`}
                    >
                      {item.is_override ? `自定义 v${item.active_version}` : "内置默认"}
                    </span>
                  </div>
                  <div className="flex items-center justify-between text-[10px] text-[#6B7280]">
                    <code className="font-mono-num">{item.prompt_key}</code>
                    <span>{item.role}</span>
                  </div>
                </button>
              );
            })
          )}
        </div>

        {selectedPrompt && (
          <div className="flex flex-col gap-4 rounded-lg border border-[#E5E7EB] bg-white p-4">
            <div className="flex flex-wrap items-start justify-between gap-2 border-b border-[#F3F4F6] pb-3">
              <div>
                <h2 className="text-sm font-semibold text-[#111827]">{selectedPrompt.title}</h2>
                <p className="mt-0.5 text-[#6B7280]">{selectedPrompt.description}</p>
              </div>
              <div className="text-right text-[11px] text-[#6B7280]">
                <div>
                  当前生效：
                  <span className="font-medium text-[#111827]">
                    {selectedPrompt.is_override
                      ? `v${selectedPrompt.active_version}`
                      : "内置默认模板"}
                  </span>
                </div>
                {selectedPrompt.updated_by && (
                  <div className="font-mono-num">
                    {selectedPrompt.updated_by} · {formatDateTime(selectedPrompt.updated_at)}
                  </div>
                )}
              </div>
            </div>

            {selectedPrompt.variables.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] text-[#6B7280]">可用占位符（点击插入）：</span>
                {selectedPrompt.variables.map((v) => (
                  <button
                    key={v}
                    type="button"
                    onClick={() => setPromptDraft((prev) => `${prev}\n{{${v}}}`)}
                    className="font-mono-num rounded border border-[#E5E7EB] bg-[#F8F9FA] px-1.5 py-0.5 text-[11px] text-[#111827] hover:border-[#9CA3AF] hover:bg-white"
                  >
                    {`{{${v}}}`}
                  </button>
                ))}
              </div>
            )}

            <textarea
              aria-label="Prompt 模板正文"
              rows={13}
              value={promptDraft}
              onChange={(e) => setPromptDraft(e.target.value)}
              className="font-mono-num w-full rounded-md border border-[#D1D5DB] bg-[#FCFCFD] p-3 text-[11px] leading-relaxed text-[#111827] outline-none focus:border-[#111827]"
            />

            <div className="flex flex-wrap items-center justify-between gap-2">
              <input
                type="text"
                value={promptNote}
                onChange={(e) => setPromptNote(e.target.value)}
                placeholder="变更说明（可选，例如：强化日语敬语委派提示）"
                className="min-w-[200px] flex-1 rounded-md border border-[#D1D5DB] px-3 py-1.5 text-xs"
              />
              <div className="flex items-center gap-2">
                {selectedPrompt.is_override && (
                  <InlineConfirm
                    key={`${selectedPrompt.prompt_key}:0`}
                    tone="amber"
                    size="sm"
                    variant="banner"
                    busy={savingPrompt}
                    triggerIcon={<RotateCcw className="h-3.5 w-3.5" />}
                    triggerLabel="恢复内置默认"
                    promptText="确认恢复默认？"
                    confirmLabel="确认恢复"
                    confirmClassName="rounded bg-[#B45309] px-2 py-0.5 text-[11px] font-medium text-white disabled:opacity-40"
                    cancelClassName="rounded px-1.5 py-0.5 text-[11px] text-[#78350F] hover:bg-[#FEF3C7]"
                    onConfirm={() => handleRollbackPrompt(0)}
                  />
                )}
                <button
                  type="button"
                  disabled={savingPrompt || !promptDraft.trim() || !promptDirty}
                  onClick={() => void handleSavePrompt()}
                  className="inline-flex items-center gap-1.5 rounded-md bg-[#111827] px-4 py-1.5 font-medium text-white hover:bg-[#1F2937] disabled:opacity-40"
                >
                  <Check className="h-3.5 w-3.5" />
                  {savingPrompt ? "保存中…" : "保存新版本"}
                </button>
              </div>
            </div>

            <div className="border-t border-[#E5E7EB] pt-3">
              <button
                type="button"
                onClick={() => setShowPromptHistory((v) => !v)}
                className="inline-flex items-center gap-1.5 font-medium text-[#374151] hover:text-[#111827]"
              >
                <History className="h-3.5 w-3.5 text-[#6B7280]" />
                <span>版本历史（{selectedPrompt.versions.length}）</span>
              </button>
              {showPromptHistory && (
                <div className="mt-2.5 flex flex-col gap-1.5">
                  {selectedPrompt.versions.length === 0 ? (
                    <p className="text-[#9CA3AF]">
                      当前使用系统内置多语言默认版本，尚无数据库覆盖历史。
                    </p>
                  ) : (
                    selectedPrompt.versions.map((ver) => (
                      <div
                        key={ver.version}
                        className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-[#E5E7EB] bg-[#F8F9FA] px-3 py-2"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-mono-num font-semibold text-[#111827]">
                            v{ver.version}
                          </span>
                          {ver.is_active && (
                            <span className="rounded bg-[#ECFDF5] px-1.5 py-0.5 text-[10px] font-medium text-[#047857]">
                              当前生效
                            </span>
                          )}
                          <span className="text-[#4B5563]">
                            {ver.change_note || "未填写备注"}
                          </span>
                          <span className="font-mono-num text-[10px] text-[#9CA3AF]">
                            {ver.updated_by || "—"} · {formatDateTime(ver.created_at)}
                          </span>
                        </div>
                        {!ver.is_active && (
                          <InlineConfirm
                            key={`${selectedPrompt.prompt_key}:${ver.version}`}
                            tone="neutral"
                            size="xs"
                            busy={savingPrompt}
                            triggerLabel="回滚至此版"
                            confirmLabel={`确认回滚 v${ver.version}`}
                            onConfirm={() => handleRollbackPrompt(ver.version)}
                          />
                        )}
                      </div>
                    ))
                  )}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
