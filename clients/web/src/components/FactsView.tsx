import { useMemo, useState } from "react";
import { AlertTriangle, BookMarked, Plus, RefreshCw, Search } from "lucide-react";
import type { CanonicalFact, Scope } from "../lib/types";

interface FactsViewProps {
  facts: CanonicalFact[];
  scopes: Scope[];
  onCreateFact: (
    scopeId: string,
    payload: { label: string; definition: string; value: string }
  ) => Promise<void>;
  onUpdateFact: (
    factId: string,
    payload: { update_mode: "value_only" | "semantic_definition"; value?: string; definition?: string },
    expectedVersion: number
  ) => Promise<void>;
}

export function FactsView({ facts, scopes, onCreateFact, onUpdateFact }: FactsViewProps) {
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [newScopeId, setNewScopeId] = useState<string>(scopes[0]?.scope_id || "default");
  const [newLabel, setNewLabel] = useState("");
  const [newDef, setNewDef] = useState("");
  const [newVal, setNewVal] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const [editingFact, setEditingFact] = useState<CanonicalFact | null>(null);
  const [editMode, setEditMode] = useState<"value_only" | "semantic_definition">("value_only");
  const [editValue, setEditValue] = useState("");
  const [editDef, setEditDef] = useState("");

  const scopesById = useMemo(() => {
    const m: Record<string, Scope> = {};
    for (const s of scopes) m[s.scope_id] = s;
    return m;
  }, [scopes]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return facts;
    return facts.filter(
      (f) =>
        f.label.toLowerCase().includes(q) ||
        f.value.toLowerCase().includes(q) ||
        f.definition.toLowerCase().includes(q)
    );
  }, [facts, query]);

  const handleCreate = async () => {
    if (!newLabel.trim() || !newVal.trim()) return;
    setSubmitting(true);
    try {
      await onCreateFact(newScopeId, {
        label: newLabel.trim(),
        definition: newDef.trim() || newLabel.trim(),
        value: newVal.trim(),
      });
      setNewLabel("");
      setNewDef("");
      setNewVal("");
      setCreating(false);
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveEdit = async () => {
    if (!editingFact) return;
    setSubmitting(true);
    try {
      await onUpdateFact(
        editingFact.fact_id,
        editMode === "value_only"
          ? { update_mode: "value_only", value: editValue.trim() }
          : {
              update_mode: "semantic_definition",
              definition: editDef.trim(),
              value: editValue.trim(),
            },
        editingFact.version
      );
      setEditingFact(null);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[200px] max-w-sm">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#94A3B8]" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索地点、预算、人数口径或版本号…"
            className="w-full rounded-lg border border-[#E2E8F0] bg-white py-1.5 pl-8 pr-3 text-xs text-[#0F172A] outline-none focus:border-[#0E7490]"
          />
        </div>
        <button
          type="button"
          onClick={() => {
            if (!scopesById[newScopeId] && scopes[0]) setNewScopeId(scopes[0].scope_id);
            setCreating((v) => !v);
          }}
          className="inline-flex items-center gap-1.5 rounded-lg bg-[#0F172A] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#1E293B]"
        >
          <Plus className="h-3.5 w-3.5" />
          新增项目资料
        </button>
      </div>

      {creating && (
        <div className="rounded-xl border border-[#E2E8F0] bg-white p-4 shadow-xs">
          <div className="mb-3 text-xs font-semibold text-[#0F172A]">新增单一可信来源条目</div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="text-xs text-[#475569]">
              所属工作区
              <select
                value={newScopeId}
                onChange={(e) => setNewScopeId(e.target.value)}
                className="mt-1 w-full rounded-lg border border-[#E2E8F0] bg-[#F4F7FA] px-2.5 py-1.5 text-xs text-[#0F172A]"
              >
                {scopes.map((s) => (
                  <option key={s.scope_id} value={s.scope_id}>
                    {s.effective_tier === "PERSONAL" ? "私事（仅自己）" : s.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="text-xs text-[#475569]">
              资料名称
              <input
                type="text"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                placeholder="例如：沙龙场地 / 预算上限"
                className="mt-1 w-full rounded-lg border border-[#E2E8F0] px-2.5 py-1.5 text-xs text-[#0F172A]"
              />
            </label>
            <label className="text-xs text-[#475569]">
              当前内容值
              <input
                type="text"
                value={newVal}
                onChange={(e) => setNewVal(e.target.value)}
                placeholder="例如：漕河泾 3 楼路演厅"
                className="mt-1 w-full rounded-lg border border-[#E2E8F0] px-2.5 py-1.5 text-xs text-[#0F172A]"
              />
            </label>
            <label className="text-xs text-[#475569]">
              定义口径说明
              <input
                type="text"
                value={newDef}
                onChange={(e) => setNewDef(e.target.value)}
                placeholder="例如：含投影与 60 人坐席，不含餐饮"
                className="mt-1 w-full rounded-lg border border-[#E2E8F0] px-2.5 py-1.5 text-xs text-[#0F172A]"
              />
            </label>
          </div>
          <div className="mt-3 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setCreating(false)}
              className="rounded-lg border border-[#E2E8F0] px-3 py-1 text-xs text-[#64748B]"
            >
              取消
            </button>
            <button
              type="button"
              disabled={submitting || !newLabel.trim() || !newVal.trim()}
              onClick={() => void handleCreate()}
              className="rounded-lg bg-[#0F172A] px-3 py-1 text-xs font-medium text-white disabled:opacity-40"
            >
              保存条目
            </button>
          </div>
        </div>
      )}

      {filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[#E2E8F0] bg-white px-6 py-14 text-center">
          <BookMarked className="mb-2 h-6 w-6 text-[#94A3B8]" />
          <p className="text-xs text-[#64748B]">
            {facts.length === 0 ? "暂无项目共享事实。把易变的场地、名额或预算记在这里，任务卡片会自动引用。" : "没有匹配该关键词的资料。"}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {filtered.map((fact) => {
            const scope = scopesById[fact.scope_id];
            const isEditing = editingFact?.fact_id === fact.fact_id;
            return (
              <div
                key={fact.fact_id}
                className="flex flex-col justify-between rounded-xl border border-[#E2E8F0] bg-white p-4 transition-colors hover:border-[#CBD5E1]"
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="text-[11px] font-medium text-[#64748B]">
                        {scope?.effective_tier === "PERSONAL" ? "私事" : scope?.name || fact.scope_id}
                      </span>
                      <h4 className="text-sm font-semibold text-[#0F172A]">{fact.label}</h4>
                    </div>
                    <div className="flex items-center gap-1.5 font-mono-num text-[11px] text-[#64748B]">
                      <span className="rounded bg-[#F1F5F9] px-1.5 py-0.5">v{fact.version}</span>
                      {typeof fact.reference_count === "number" && (
                        <span className="rounded bg-[#ECFEFF] px-1.5 py-0.5 text-[#0E7490]">
                          {fact.reference_count} 个任务引用
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="mt-2 rounded-lg bg-[#F4F7FA] px-3 py-2 font-mono-num text-xs font-medium text-[#0F172A]">
                    {fact.value}
                  </div>
                  <p className="mt-2 text-xs text-[#64748B]">{fact.definition}</p>
                </div>

                {!isEditing ? (
                  <div className="mt-3 flex items-center justify-end gap-2 border-t border-[#F1F5F9] pt-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingFact(fact);
                        setEditMode("value_only");
                        setEditValue(fact.value);
                        setEditDef(fact.definition);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] px-2.5 py-1 text-xs text-[#475569] hover:border-[#0E7490] hover:text-[#0E7490]"
                    >
                      <RefreshCw className="h-3 w-3" />
                      更新内容 / 改口径
                    </button>
                  </div>
                ) : (
                  <div className="mt-3 flex flex-col gap-2.5 border-t border-[#E2E8F0] pt-3 text-xs">
                    <div className="flex gap-1.5">
                      <button
                        type="button"
                        onClick={() => setEditMode("value_only")}
                        className={`flex-1 rounded-lg px-2 py-1 font-medium ${
                          editMode === "value_only"
                            ? "bg-[#0F172A] text-white"
                            : "bg-[#F1F5F9] text-[#475569]"
                        }`}
                      >
                        仅改数值（静默同步）
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditMode("semantic_definition")}
                        className={`flex-1 rounded-lg px-2 py-1 font-medium ${
                          editMode === "semantic_definition"
                            ? "bg-[#D97706] text-white"
                            : "bg-[#F1F5F9] text-[#475569]"
                        }`}
                      >
                        改口径定义（触发核对提醒）
                      </button>
                    </div>

                    {editMode === "semantic_definition" && (
                      <div className="flex items-start gap-1.5 rounded-lg bg-[#FFFBEB] px-2.5 py-2 text-[11px] text-[#92400E]">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span>修改语义口径后，所有引用此资料的关联任务上将出现黄色确认提醒。</span>
                      </div>
                    )}

                    <label className="text-[11px] text-[#64748B]">
                      新内容值
                      <input
                        type="text"
                        value={editValue}
                        onChange={(e) => setEditValue(e.target.value)}
                        className="mt-1 w-full rounded-lg border border-[#E2E8F0] px-2.5 py-1.5 text-xs text-[#0F172A]"
                      />
                    </label>

                    {editMode === "semantic_definition" && (
                      <label className="text-[11px] text-[#64748B]">
                        新口径定义
                        <input
                          type="text"
                          value={editDef}
                          onChange={(e) => setEditDef(e.target.value)}
                          className="mt-1 w-full rounded-lg border border-[#E2E8F0] px-2.5 py-1.5 text-xs text-[#0F172A]"
                        />
                      </label>
                    )}

                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingFact(null)}
                        className="rounded-lg border border-[#E2E8F0] px-2.5 py-1 text-[#64748B]"
                      >
                        取消
                      </button>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => void handleSaveEdit()}
                        className="rounded-lg bg-[#0F172A] px-3 py-1 font-medium text-white"
                      >
                        保存变更
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
