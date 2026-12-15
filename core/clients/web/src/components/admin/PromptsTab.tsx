import { useState } from "react";
import { Check, History, RotateCcw } from "lucide-react";
import type { AdminPromptItem } from "../../lib/types";
import { formatDateTime } from "./adminShared";

interface PromptsTabProps {
  prompts: AdminPromptItem[];
  promptsLoading: boolean;
  selectedPromptKey: string;
  onSelectPromptKey: (key: string) => void;
  promptDraft: string;
  setPromptDraft: (val: string | ((prev: string) => string)) => void;
  promptNote: string;
  setPromptNote: (val: string) => void;
  savingPrompt: boolean;
  onSavePrompt: () => Promise<void>;
  onRollbackPrompt: (version?: number) => Promise<void>;
}

export function PromptsTab({
  prompts,
  promptsLoading,
  selectedPromptKey,
  onSelectPromptKey,
  promptDraft,
  setPromptDraft,
  promptNote,
  setPromptNote,
  savingPrompt,
  onSavePrompt,
  onRollbackPrompt,
}: PromptsTabProps) {
  const [showPromptHistory, setShowPromptHistory] = useState(true);
  const [confirmRollbackVersion, setConfirmRollbackVersion] = useState<number | null>(null);
  const selectedPrompt =
    prompts.find((p) => p.prompt_key === selectedPromptKey) ?? prompts[0] ?? null;
  const promptDirty =
    selectedPrompt !== null && promptDraft.trim() !== selectedPrompt.active_content.trim();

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
                    onSelectPromptKey(item.prompt_key);
                    setPromptDraft(item.active_content);
                    setPromptNote("");
                    setConfirmRollbackVersion(null);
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
                {selectedPrompt.is_override &&
                  (confirmRollbackVersion === 0 ? (
                    <div className="flex items-center gap-1.5 rounded-md border border-[#FDE68A] bg-[#FFFBEB] px-2.5 py-1 text-[11px] text-[#78350F]">
                      <span>确认恢复默认？</span>
                      <button
                        type="button"
                        disabled={savingPrompt}
                        onClick={async () => {
                          await onRollbackPrompt(0);
                          setConfirmRollbackVersion(null);
                        }}
                        className="rounded bg-[#B45309] px-2 py-0.5 font-medium text-white disabled:opacity-40"
                      >
                        确认恢复
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmRollbackVersion(null)}
                        className="rounded px-1.5 py-0.5 hover:bg-[#FEF3C7]"
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      disabled={savingPrompt}
                      onClick={() => setConfirmRollbackVersion(0)}
                      className="inline-flex items-center gap-1 rounded-md border border-[#D1D5DB] bg-white px-3 py-1.5 font-medium text-[#374151] hover:bg-[#F9FAFB] disabled:opacity-40"
                    >
                      <RotateCcw className="h-3.5 w-3.5" />
                      恢复内置默认
                    </button>
                  ))}
                <button
                  type="button"
                  disabled={savingPrompt || !promptDraft.trim() || !promptDirty}
                  onClick={() => void onSavePrompt()}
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
                    <p className="text-[#9CA3AF]">当前使用系统内置多语言默认版本，尚无数据库覆盖历史。</p>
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
                          <span className="text-[#4B5563]">{ver.change_note || "未填写备注"}</span>
                          <span className="font-mono-num text-[10px] text-[#9CA3AF]">
                            {ver.updated_by || "—"} · {formatDateTime(ver.created_at)}
                          </span>
                        </div>
                        {!ver.is_active &&
                          (confirmRollbackVersion === ver.version ? (
                            <div className="flex items-center gap-1">
                              <button
                                type="button"
                                disabled={savingPrompt}
                                onClick={async () => {
                                  await onRollbackPrompt(ver.version);
                                  setConfirmRollbackVersion(null);
                                }}
                                className="rounded bg-[#111827] px-2 py-1 text-[11px] font-medium text-white disabled:opacity-40"
                              >
                                确认回滚 v{ver.version}
                              </button>
                              <button
                                type="button"
                                onClick={() => setConfirmRollbackVersion(null)}
                                className="rounded px-1.5 py-1 text-[11px] text-[#6B7280] hover:bg-white"
                              >
                                取消
                              </button>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={savingPrompt}
                              onClick={() => setConfirmRollbackVersion(ver.version)}
                              className="rounded border border-[#D1D5DB] bg-white px-2.5 py-1 text-[11px] font-medium text-[#111827] hover:bg-[#F3F4F6] disabled:opacity-40"
                            >
                              回滚至此版
                            </button>
                          ))}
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
