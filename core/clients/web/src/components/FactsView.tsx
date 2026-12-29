import { useEffect, useMemo, useRef, useState } from "react";
import { AlertTriangle, BookMarked, Plus, RefreshCw, Search } from "lucide-react";
import { useT } from "../i18n";
import { api, formatFriendlyError } from "../lib/api";
import type { CanonicalFact, Scope, TaskCard } from "../lib/types";
import { useUIStore } from "../store/uiStore";
import { CueSelect } from "./ui/CueSelect";

interface FactsViewProps {
  facts: CanonicalFact[];
  scopes: Scope[];
  onCreateFact: (
    scopeId: string,
    payload: { label: string; definition: string; value: string }
  ) => Promise<boolean | void>;
  onUpdateFact: (
    factId: string,
    payload: {
      update_mode: "value_only" | "semantic_definition";
      value?: string;
      definition?: string;
      label?: string;
    },
    expectedVersion: number
  ) => Promise<boolean | void>;
}

export function FactsView({ facts, scopes, onCreateFact, onUpdateFact }: FactsViewProps) {
  const { t, tPlural } = useT();
  const pushToast = useUIStore((s) => s.pushToast);
  const openInspector = useUIStore((s) => s.openInspector);
  const highlightedFactId = useUIStore((s) => s.highlightedFactId);
  const setHighlightedFactId = useUIStore((s) => s.setHighlightedFactId);
  const factRefs = useRef<Record<string, HTMLDivElement | null>>({});
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const [newScopeId, setNewScopeId] = useState<string>(scopes[0]?.scope_id || "default");
  const [newLabel, setNewLabel] = useState("");
  const [newDef, setNewDef] = useState("");
  const [newVal, setNewVal] = useState("");
  const [submitting, setSubmitting] = useState(false);

  const [editingFact, setEditingFact] = useState<CanonicalFact | null>(null);
  const [editMode, setEditMode] = useState<"value_only" | "semantic_definition">("value_only");
  const [editLabel, setEditLabel] = useState("");
  const [editValue, setEditValue] = useState("");
  const [editDef, setEditDef] = useState("");
  const [openRefsFactId, setOpenRefsFactId] = useState<string | null>(null);
  const [refsByFactId, setRefsByFactId] = useState<Record<string, TaskCard[]>>({});
  const [loadingRefsFactId, setLoadingRefsFactId] = useState<string | null>(null);
  const refsSeqRef = useRef(0);

  const handleToggleRefs = async (factId: string) => {
    if (openRefsFactId === factId) {
      refsSeqRef.current++;
      setOpenRefsFactId(null);
      return;
    }
    const seq = ++refsSeqRef.current;
    setOpenRefsFactId(factId);
    setLoadingRefsFactId(factId);
    try {
      const res = await api.listFactReferences(factId);
      if (refsSeqRef.current !== seq) return;
      setRefsByFactId((prev) => ({ ...prev, [factId]: res.items }));
    } catch (err) {
      if (refsSeqRef.current !== seq) return;
      setRefsByFactId((prev) => ({ ...prev, [factId]: [] }));
      pushToast({
        message: formatFriendlyError(err, t("workspace.facts.refsLoadFailed")),
        tone: "warn",
      });
    } finally {
      if (refsSeqRef.current === seq) setLoadingRefsFactId(null);
    }
  };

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

  useEffect(() => {
    if (!highlightedFactId) return;
    factRefs.current[highlightedFactId]?.scrollIntoView?.({
      behavior: "smooth",
      block: "center",
    });
  }, [highlightedFactId]);

  const handleCreate = async () => {
    const label = newLabel.trim();
    const value = newVal.trim();
    const definition = newDef.trim() || label;
    if (!label || label.length > 40) {
      pushToast({ message: t("workspace.facts.errLabel"), tone: "warn" });
      return;
    }
    if (!value || value.length > 4000) {
      pushToast({ message: t("workspace.facts.errValue"), tone: "warn" });
      return;
    }
    if (definition.length > 240) {
      pushToast({ message: t("workspace.facts.errDef"), tone: "warn" });
      return;
    }
    setSubmitting(true);
    try {
      const ok = await onCreateFact(newScopeId, { label, definition, value });
      if (ok !== false) {
        setNewLabel("");
        setNewDef("");
        setNewVal("");
        setCreating(false);
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleSaveEdit = async () => {
    if (!editingFact) return;
    const value = editValue.trim();
    const definition = editDef.trim();
    const label = editLabel.trim();
    if (!label || label.length > 40) {
      pushToast({ message: t("workspace.facts.errLabel"), tone: "warn" });
      return;
    }
    if (!value || value.length > 4000) {
      pushToast({ message: t("workspace.facts.errValue"), tone: "warn" });
      return;
    }
    if (editMode === "semantic_definition" && (!definition || definition.length > 240)) {
      pushToast({ message: t("workspace.facts.errDefRequired"), tone: "warn" });
      return;
    }
    const labelPatch = label !== editingFact.label ? { label } : {};
    setSubmitting(true);
    try {
      const ok = await onUpdateFact(
        editingFact.fact_id,
        editMode === "value_only"
          ? { update_mode: "value_only", value, ...labelPatch }
          : {
              update_mode: "semantic_definition",
              definition,
              value,
              ...labelPatch,
            },
        editingFact.version
      );
      if (ok !== false) {
        setEditingFact(null);
      }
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
            placeholder={t("workspace.facts.searchPlaceholder")}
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
          {t("workspace.facts.newBtn")}
        </button>
      </div>

      {creating && (
        <div className="rounded-xl border border-[#E2E8F0] bg-white p-4 shadow-xs">
          <div className="mb-3 text-xs font-semibold text-[#0F172A]">
            {t("workspace.facts.newBtn")}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <label className="text-xs text-[#475569]">
              {t("workspace.facts.scopeLabel")}
              <CueSelect
                ariaLabel={t("workspace.facts.scopeLabel")}
                className="mt-1 w-full"
                value={newScopeId}
                onValueChange={setNewScopeId}
                options={scopes.map((s) => ({
                  value: s.scope_id,
                  label: s.effective_tier === "PERSONAL" ? t("common.personalSpace") : s.name,
                  dotColor: s.accent_color || "#0E7490",
                }))}
              />
            </label>
            <label className="text-xs text-[#475569]">
              {t("workspace.facts.labelField")}
              <input
                type="text"
                value={newLabel}
                onChange={(e) => setNewLabel(e.target.value)}
                placeholder={t("workspace.facts.labelPlaceholder")}
                className="cue-field mt-1 w-full rounded-lg px-2.5 py-1.5 text-xs"
              />
            </label>
            <label className="text-xs text-[#475569]">
              {t("workspace.facts.valueField")}
              <input
                type="text"
                value={newVal}
                onChange={(e) => setNewVal(e.target.value)}
                placeholder={t("workspace.facts.valuePlaceholder")}
                className="cue-field mt-1 w-full rounded-lg px-2.5 py-1.5 text-xs"
              />
            </label>
            <label className="text-xs text-[#475569]">
              {t("workspace.facts.defField")}
              <input
                type="text"
                value={newDef}
                onChange={(e) => setNewDef(e.target.value)}
                placeholder={t("workspace.facts.defPlaceholder")}
                className="cue-field mt-1 w-full rounded-lg px-2.5 py-1.5 text-xs"
              />
            </label>
          </div>
          <div className="mt-3 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setCreating(false)}
              className="rounded-lg border border-[#E2E8F0] px-3 py-1 text-xs text-[#64748B]"
            >
              {t("common.action.cancel")}
            </button>
            <button
              type="button"
              disabled={submitting || !newLabel.trim() || !newVal.trim()}
              onClick={() => void handleCreate()}
              className="rounded-lg bg-[#0F172A] px-3 py-1 text-xs font-medium text-white disabled:opacity-40"
            >
              {t("common.action.save")}
            </button>
          </div>
        </div>
      )}

      {filtered.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-2xl border border-dashed border-[#E2E8F0] bg-white px-6 py-14 text-center">
          <BookMarked className="mb-2 h-6 w-6 text-[#94A3B8]" />
          <p className="text-xs text-[#64748B]">
            {facts.length === 0 ? t("workspace.facts.empty") : t("workspace.facts.noMatch")}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {filtered.map((fact) => {
            const scope = scopesById[fact.scope_id];
            const isEditing = editingFact?.fact_id === fact.fact_id;
            const isHighlighted = highlightedFactId === fact.fact_id;
            return (
              <div
                key={fact.fact_id}
                ref={(el) => {
                  factRefs.current[fact.fact_id] = el;
                }}
                onClick={() => {
                  if (isHighlighted) setHighlightedFactId(null);
                }}
                className={`flex flex-col justify-between rounded-xl border bg-white p-4 transition-colors ${
                  isHighlighted
                    ? "border-[#0E7490] ring-2 ring-[#0E7490]/20"
                    : "border-[#E2E8F0] hover:border-[#CBD5E1]"
                }`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="text-[11px] font-medium text-[#64748B]">
                        {scope?.effective_tier === "PERSONAL"
                          ? t("workspace.toolbar.personalShort")
                          : scope?.name || fact.scope_id}
                      </span>
                      <h4 className="text-sm font-semibold text-[#0F172A]">{fact.label}</h4>
                    </div>
                    <div className="flex items-center gap-1.5 font-mono-num text-[11px] text-[#64748B]">
                      <span className="rounded bg-[#F1F5F9] px-1.5 py-0.5">v{fact.version}</span>
                      {typeof fact.reference_count === "number" && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleToggleRefs(fact.fact_id);
                          }}
                          className="rounded bg-[#ECFEFF] px-1.5 py-0.5 text-[#0E7490] hover:bg-[#CFFAFE]"
                        >
                          {tPlural("workspace.facts.refs", fact.reference_count)}
                        </button>
                      )}
                    </div>
                  </div>
                  <div className="mt-2 rounded-lg bg-[#F4F7FA] px-3 py-2 font-mono-num text-xs font-medium text-[#0F172A]">
                    {fact.value}
                  </div>
                  <p className="mt-2 text-xs text-[#64748B]">{fact.definition}</p>
                  {openRefsFactId === fact.fact_id && (
                    <div className="mt-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2 text-[11px]">
                      {loadingRefsFactId === fact.fact_id ? (
                        <div className="text-[#94A3B8]">{t("common.action.loading")}</div>
                      ) : (refsByFactId[fact.fact_id] ?? []).length === 0 ? (
                        <div className="text-[#94A3B8]">{t("workspace.facts.refsEmpty")}</div>
                      ) : (
                        <div className="flex flex-col gap-1">
                          {(refsByFactId[fact.fact_id] ?? []).map((task) => (
                            <button
                              key={task.task_id}
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                openInspector(task.task_id);
                              }}
                              className="truncate text-left font-medium text-[#0E7490] hover:underline"
                            >
                              {task.title}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {!isEditing ? (
                  <div className="mt-3 flex items-center justify-end gap-2 border-t border-[#F1F5F9] pt-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingFact(fact);
                        setEditMode("value_only");
                        setEditLabel(fact.label);
                        setEditValue(fact.value);
                        setEditDef(fact.definition);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#E2E8F0] px-2.5 py-1 text-xs text-[#475569] hover:border-[#0E7490] hover:text-[#0E7490]"
                    >
                      <RefreshCw className="h-3 w-3" />
                      {t("workspace.facts.editBtn")}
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
                        {t("workspace.facts.modeValueOnly")}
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
                        {t("workspace.facts.modeSemantic")}
                      </button>
                    </div>

                    {editMode === "semantic_definition" && (
                      <div className="flex items-start gap-1.5 rounded-lg bg-[#FFFBEB] px-2.5 py-2 text-[11px] text-[#92400E]">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span>{t("workspace.facts.semanticWarn")}</span>
                      </div>
                    )}

                    <label className="text-[11px] text-[#64748B]">
                      {t("workspace.facts.editLabel")}
                      <input
                        type="text"
                        maxLength={40}
                        value={editLabel}
                        onChange={(e) => setEditLabel(e.target.value)}
                        className="cue-field mt-1 w-full rounded-lg px-2.5 py-1.5 text-xs"
                      />
                    </label>

                    <label className="text-[11px] text-[#64748B]">
                      {t("workspace.facts.newValueLabel")}
                      <input
                        type="text"
                        value={editValue}
                        onChange={(e) => setEditValue(e.target.value)}
                        className="cue-field mt-1 w-full rounded-lg px-2.5 py-1.5 text-xs"
                      />
                    </label>

                    {editMode === "semantic_definition" && (
                      <label className="text-[11px] text-[#64748B]">
                        {t("workspace.facts.newDefLabel")}
                        <input
                          type="text"
                          value={editDef}
                          onChange={(e) => setEditDef(e.target.value)}
                          className="cue-field mt-1 w-full rounded-lg px-2.5 py-1.5 text-xs"
                        />
                      </label>
                    )}

                    <div className="flex justify-end gap-2">
                      <button
                        type="button"
                        onClick={() => setEditingFact(null)}
                        className="rounded-lg border border-[#E2E8F0] px-2.5 py-1 text-[#64748B]"
                      >
                        {t("common.action.cancel")}
                      </button>
                      <button
                        type="button"
                        disabled={submitting}
                        onClick={() => void handleSaveEdit()}
                        className="rounded-lg bg-[#0F172A] px-3 py-1 font-medium text-white"
                      >
                        {t("common.action.save")}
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
