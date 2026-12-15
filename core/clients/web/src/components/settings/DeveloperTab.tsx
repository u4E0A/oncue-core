import { useState } from "react";
import { Check, ChevronDown, ChevronUp, Copy, KeyRound, Plus, RotateCw, Trash2, Webhook } from "lucide-react";
import { api, formatFriendlyError, validateHttpUrlInput } from "../../lib/api";
import { formatShortDateTime } from "../../lib/dateUtils";
import type { Scope, WebhookDeliveryItem } from "../../lib/types";
import { useUIStore } from "../../store/uiStore";
import { CueSelect } from "../ui/CueSelect";

export interface DeveloperTokenItem {
  token_id: string;
  token_type: string;
  name: string;
  token_prefix: string;
  permissions?: string[];
  allowed_scope_ids?: string[] | null;
  expires_at?: string | null;
  revoked_at: string | null;
  last_used_at?: string | null;
}

export interface DeveloperWebhookItem {
  webhook_id: string;
  url: string;
  events: string[];
  active: boolean;
}

interface DeveloperTabProps {
  tokens: DeveloperTokenItem[];
  setTokens: (items: DeveloperTokenItem[]) => void;
  webhooks: DeveloperWebhookItem[];
  setWebhooks: (items: DeveloperWebhookItem[]) => void;
  scopes?: Scope[];
  publicBaseUrl: string;
  onCopyText: (txt: string, label: string) => Promise<void>;
}

const PERMISSION_OPTIONS: Array<{ id: string; label: string }> = [
  { id: "schedule:read", label: "读取排期" },
  { id: "tasks:read", label: "读取任务" },
  { id: "tasks:write", label: "编辑任务" },
  { id: "tasks:act", label: "执行任务动作" },
  { id: "facts:read", label: "读取资料" },
  { id: "facts:write", label: "编辑资料" },
  { id: "ingest:run", label: "运行 AI 解析" },
  { id: "radar:read", label: "查看忙闲雷达" },
  { id: "rebalance:act", label: "跨组协调" },
  { id: "webhooks:manage", label: "管理 Webhook" },
];

const DEFAULT_TOKEN_PERMISSIONS = [
  "tasks:read",
  "tasks:write",
  "schedule:read",
  "facts:read",
  "facts:write",
  "ingest:run",
];

export function DeveloperTab({
  tokens,
  setTokens,
  webhooks,
  setWebhooks,
  scopes = [],
  publicBaseUrl,
  onCopyText,
}: DeveloperTabProps) {
  const pushToast = useUIStore((s) => s.pushToast);
  const teamScopes = scopes.filter((s) => s.effective_tier !== "PERSONAL");
  const scopeNameMap = Object.fromEntries(scopes.map((s) => [s.scope_id, s.name]));

  const [newTokenName, setNewTokenName] = useState("");
  const [newTokenType, setNewTokenType] = useState<"pat" | "bot">("pat");
  const [selectedScopeIds, setSelectedScopeIds] = useState<string[]>([]);
  const [selectedPerms, setSelectedPerms] = useState<string[]>(DEFAULT_TOKEN_PERMISSIONS);
  const [expiresDays, setExpiresDays] = useState<string>("");
  const [showAdvancedTokenOpts, setShowAdvancedTokenOpts] = useState(false);
  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [confirmRevokeTokenId, setConfirmRevokeTokenId] = useState<string | null>(null);

  const [icsPrivacy, setIcsPrivacy] = useState<"full" | "busy_only">("full");
  const [generatingIcsLink, setGeneratingIcsLink] = useState(false);
  const [generatedIcsUrl, setGeneratedIcsUrl] = useState<string | null>(null);
  const [mcpTab, setMcpTab] = useState<"stdio" | "http">("stdio");

  const [webhookUrl, setWebhookUrl] = useState("");
  const [webhookError, setWebhookError] = useState<string | null>(null);
  const [revealedWebhookSecret, setRevealedWebhookSecret] = useState<string | null>(null);
  const [confirmDeleteWebhookId, setConfirmDeleteWebhookId] = useState<string | null>(null);
  const [expandedWebhookId, setExpandedWebhookId] = useState<string | null>(null);
  const [deliveriesByWebhook, setDeliveriesByWebhook] = useState<
    Record<string, WebhookDeliveryItem[]>
  >({});
  const [loadingDeliveriesId, setLoadingDeliveriesId] = useState<string | null>(null);

  const toggleTokenType = (nextType: "pat" | "bot") => {
    setNewTokenType(nextType);
    if (nextType === "bot" && selectedScopeIds.length === 0 && teamScopes.length === 1) {
      setSelectedScopeIds([teamScopes[0].scope_id]);
    }
  };

  const toggleScopeSelection = (sid: string) => {
    setSelectedScopeIds((prev) =>
      prev.includes(sid) ? prev.filter((x) => x !== sid) : [...prev, sid]
    );
  };

  const togglePerm = (perm: string) => {
    setSelectedPerms((prev) =>
      prev.includes(perm) ? prev.filter((x) => x !== perm) : [...prev, perm]
    );
  };

  const loadDeliveries = async (webhookId: string) => {
    setLoadingDeliveriesId(webhookId);
    try {
      const res = await api.listWebhookDeliveries(webhookId);
      setDeliveriesByWebhook((prev) => ({ ...prev, [webhookId]: res.items }));
    } catch (err) {
      pushToast({ message: formatFriendlyError(err, "加载投递日志失败"), tone: "warn" });
    } finally {
      setLoadingDeliveriesId(null);
    }
  };

  const handleCreateToken = async () => {
    const name = newTokenName.trim();
    if (!name || name.length > 60) {
      pushToast({ message: "令牌名称需为 1–60 个字符", tone: "warn" });
      return;
    }
    if (newTokenType === "bot" && selectedScopeIds.length === 0) {
      pushToast({ message: "服务令牌必须至少选择一个非个人工作区", tone: "warn" });
      return;
    }
    if (selectedPerms.length === 0) {
      pushToast({ message: "请至少选择一个权限点", tone: "warn" });
      return;
    }
    try {
      const res = await api.createToken({
        token_type: newTokenType,
        name,
        permissions: selectedPerms,
        allowed_scope_ids: selectedScopeIds.length > 0 ? selectedScopeIds : null,
        expires_days: expiresDays ? Number(expiresDays) : null,
      });
      setRevealedToken(res.token);
      setNewTokenName("");
      const list = await api.listTokens();
      setTokens(list.items);
      pushToast({ message: "访问令牌已签发", tone: "success" });
    } catch (err) {
      pushToast({
        message: formatFriendlyError(err, "签发令牌失败"),
        tone: "warn",
      });
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <div>
        <div className="mb-2 font-semibold text-[#0F172A]">
          个人访问令牌与机器人凭据（PAT / Bot Token）
        </div>
        <div className="flex flex-wrap gap-2">
          <CueSelect
            ariaLabel="令牌类型"
            size="sm"
            value={newTokenType}
            onValueChange={(v) => toggleTokenType(v as "pat" | "bot")}
            options={[
              { value: "pat", label: "个人 PAT" },
              { value: "bot", label: "Webhook / IM Bot" },
            ]}
          />
          <input
            type="text"
            value={newTokenName}
            onChange={(e) => setNewTokenName(e.target.value)}
            placeholder="用途名称，如 CLI / 飞书同步器"
            className="cue-field min-w-[160px] flex-1 rounded-lg px-2.5 py-1.5"
          />
          <CueSelect
            ariaLabel="有效期"
            size="sm"
            value={expiresDays}
            onValueChange={setExpiresDays}
            options={[
              { value: "", label: "永不过期" },
              { value: "7", label: "7 天" },
              { value: "30", label: "30 天" },
              { value: "90", label: "90 天" },
              { value: "365", label: "365 天" },
            ]}
          />
          <button
            type="button"
            disabled={!newTokenName.trim() || (newTokenType === "bot" && selectedScopeIds.length === 0)}
            onClick={() => void handleCreateToken()}
            className="inline-flex items-center gap-1 rounded-lg bg-[#0F172A] px-3 py-1.5 font-medium text-white disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" />
            签发令牌
          </button>
        </div>

        {(newTokenType === "bot" || teamScopes.length > 0) && (
          <div className="mt-2 rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] p-2.5 text-[11px]">
            <div className="mb-1.5 flex items-center justify-between">
              <span className="font-medium text-[#475569]">
                {newTokenType === "bot"
                  ? "绑定工作区（Bot 必填，自动排除个人私事）："
                  : "限制可用工作区（留空表示本人全部工作区）："}
              </span>
              <button
                type="button"
                onClick={() => setShowAdvancedTokenOpts((v) => !v)}
                className="inline-flex items-center gap-0.5 text-[#0E7490] hover:underline"
              >
                {showAdvancedTokenOpts ? "收起权限范围" : `细粒度权限 (${selectedPerms.length})`}
                {showAdvancedTokenOpts ? <ChevronUp className="h-3 w-3" /> : <ChevronDown className="h-3 w-3" />}
              </button>
            </div>
            {teamScopes.length === 0 ? (
              <div className="text-[#94A3B8]">暂无团队工作区，请先在工作区设置中创建</div>
            ) : (
              <div className="flex flex-wrap gap-2">
                {teamScopes.map((sc) => (
                  <label
                    key={sc.scope_id}
                    className="inline-flex cursor-pointer items-center gap-1 rounded border border-[#E2E8F0] bg-white px-2 py-0.5 text-[#0F172A]"
                  >
                    <input
                      type="checkbox"
                      checked={selectedScopeIds.includes(sc.scope_id)}
                      onChange={() => toggleScopeSelection(sc.scope_id)}
                      className="accent-[#0E7490]"
                    />
                    <span>{sc.name}</span>
                  </label>
                ))}
              </div>
            )}
            {showAdvancedTokenOpts && (
              <div className="mt-2 flex flex-wrap gap-1.5 border-t border-[#E2E8F0] pt-2">
                {PERMISSION_OPTIONS.map((p) => (
                  <label
                    key={p.id}
                    className="inline-flex cursor-pointer items-center gap-1 rounded bg-white px-2 py-0.5 text-[10px] text-[#475569]"
                  >
                    <input
                      type="checkbox"
                      checked={selectedPerms.includes(p.id)}
                      onChange={() => togglePerm(p.id)}
                      className="accent-[#0E7490]"
                    />
                    <span>{p.label}</span>
                  </label>
                ))}
              </div>
            )}
          </div>
        )}

        {revealedToken && (
          <div className="mt-2 flex items-center justify-between gap-2 rounded-lg border border-[#10B981]/40 bg-[#ECFDF5] px-3 py-2">
            <span className="truncate font-mono-num text-[11px] text-[#047857]">
              {revealedToken}
            </span>
            <button
              type="button"
              onClick={() => void onCopyText(revealedToken, "访问令牌")}
              className="shrink-0 rounded bg-white px-2 py-0.5 text-[11px] font-medium text-[#0F172A]"
            >
              复制（仅展示一次）
            </button>
          </div>
        )}

        {tokens.length > 0 && (
          <div className="mt-2 flex flex-col gap-1">
            {tokens.map((t) => {
              const scopeNames = t.allowed_scope_ids?.map((id) => scopeNameMap[id] || id).join("、");
              return (
                <div
                  key={t.token_id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#E2E8F0] px-3 py-1.5"
                >
                  <div className="min-w-0">
                    <span className="font-medium text-[#0F172A]">{t.name}</span>
                    <span className="ml-2 font-mono-num text-[11px] text-[#64748B]">
                      {t.token_prefix}… · {t.token_type.toUpperCase()}
                    </span>
                    <div className="mt-0.5 flex flex-wrap gap-2 text-[10px] text-[#64748B]">
                      {scopeNames && <span>工作区：{scopeNames}</span>}
                      <span>{t.expires_at ? `过期：${formatShortDateTime(t.expires_at)}` : "永久有效"}</span>
                      {t.last_used_at && <span>最近使用：{formatShortDateTime(t.last_used_at)}</span>}
                    </div>
                  </div>
                  {t.revoked_at ? (
                    <span className="text-[11px] text-[#94A3B8]">已吊销</span>
                  ) : confirmRevokeTokenId === t.token_id ? (
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await api.revokeToken(t.token_id);
                            setConfirmRevokeTokenId(null);
                            const list = await api.listTokens();
                            setTokens(list.items);
                            pushToast({ message: "已吊销访问令牌", tone: "info" });
                          } catch (err) {
                            pushToast({
                              message: formatFriendlyError(err, "吊销令牌失败"),
                              tone: "warn",
                            });
                          }
                        }}
                        className="rounded bg-[#DC2626] px-2 py-0.5 text-[11px] font-medium text-white"
                      >
                        确认吊销
                      </button>
                      <button
                        type="button"
                        onClick={() => setConfirmRevokeTokenId(null)}
                        className="text-[11px] text-[#64748B] hover:text-[#0F172A]"
                      >
                        取消
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmRevokeTokenId(t.token_id)}
                      className="text-[11px] text-[#DC2626] hover:underline"
                    >
                      吊销
                    </button>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="border-t border-[#E2E8F0] pt-4">
        <div className="mb-2 flex items-center gap-1.5 font-semibold text-[#0F172A]">
          <Webhook className="h-3.5 w-3.5" />
          <span>出站 Webhook 订阅（HMAC-SHA256 签名）</span>
        </div>
        <div className="flex gap-2">
          <input
            type="url"
            value={webhookUrl}
            onChange={(e) => {
              setWebhookUrl(e.target.value);
              if (webhookError) setWebhookError(null);
            }}
            placeholder="https://your-service.example.com/hooks/oncue"
            className="cue-field font-mono-num flex-1 rounded-lg px-2.5 py-1.5"
          />
          <button
            type="button"
            disabled={!webhookUrl.trim()}
            onClick={async () => {
              const cleanedUrl = webhookUrl.trim();
              const urlErr = validateHttpUrlInput(cleanedUrl, "Webhook 地址");
              if (urlErr) {
                setWebhookError(urlErr);
                pushToast({ message: urlErr, tone: "warn" });
                return;
              }
              setWebhookError(null);
              try {
                const res = await api.createWebhook({
                  url: cleanedUrl,
                  events: ["*"],
                });
                setRevealedWebhookSecret(res.secret);
                setWebhookUrl("");
                const list = await api.listWebhooks();
                setWebhooks(list.items);
                pushToast({ message: "Webhook 订阅已添加", tone: "success" });
              } catch (err) {
                const msg = formatFriendlyError(err, "添加 Webhook 订阅失败");
                setWebhookError(msg);
                pushToast({ message: msg, tone: "warn" });
              }
            }}
            className="rounded-lg border border-[#E2E8F0] bg-white px-3 py-1.5 font-medium hover:border-[#0E7490]"
          >
            添加订阅
          </button>
        </div>
        {webhookError && (
          <div role="alert" className="mt-2 rounded-lg bg-[#FEF2F2] px-3 py-2 text-[11px] text-[#DC2626]">
            {webhookError}
          </div>
        )}
        {revealedWebhookSecret && (
          <div className="mt-2 flex items-center justify-between gap-2 rounded-lg bg-[#FFFBEB] px-3 py-2 font-mono-num text-[11px] text-[#92400E]">
            <span className="truncate">签名密钥：{revealedWebhookSecret}</span>
            <button
              type="button"
              onClick={() => void onCopyText(revealedWebhookSecret, "Webhook 签名密钥")}
              className="inline-flex shrink-0 items-center gap-1 rounded bg-white px-2 py-0.5 text-[11px] font-medium text-[#0F172A]"
            >
              <Copy className="h-3 w-3" />
              复制密钥
            </button>
          </div>
        )}
        {webhooks.length > 0 && (
          <div className="mt-2 flex flex-col gap-1.5">
            {webhooks.map((w) => {
              const isExpanded = expandedWebhookId === w.webhook_id;
              const deliveries = deliveriesByWebhook[w.webhook_id] || [];
              return (
                <div key={w.webhook_id} className="rounded-lg border border-[#E2E8F0] px-3 py-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="min-w-0 flex-1 truncate font-mono-num text-[11px] text-[#0F172A]">
                      {w.url}
                    </span>
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          if (isExpanded) {
                            setExpandedWebhookId(null);
                          } else {
                            setExpandedWebhookId(w.webhook_id);
                            void loadDeliveries(w.webhook_id);
                          }
                        }}
                        className="text-[11px] text-[#0E7490] hover:underline"
                      >
                        {isExpanded ? "收起日志" : "投递记录"}
                      </button>
                      {confirmDeleteWebhookId === w.webhook_id ? (
                        <>
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await api.deleteWebhook(w.webhook_id);
                                setConfirmDeleteWebhookId(null);
                                const list = await api.listWebhooks();
                                setWebhooks(list.items);
                                pushToast({ message: "已移除 Webhook 订阅", tone: "info" });
                              } catch (err) {
                                pushToast({
                                  message: formatFriendlyError(err, "删除 Webhook 订阅失败"),
                                  tone: "warn",
                                });
                              }
                            }}
                            className="rounded bg-[#DC2626] px-2 py-0.5 text-[11px] font-medium text-white"
                          >
                            确认删除
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteWebhookId(null)}
                            className="text-[11px] text-[#64748B]"
                          >
                            取消
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          aria-label={`删除 ${w.url}`}
                          onClick={() => setConfirmDeleteWebhookId(w.webhook_id)}
                          className="text-[#94A3B8] hover:text-[#DC2626]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      )}
                    </div>
                  </div>
                  {isExpanded && (
                    <div className="mt-2 border-t border-[#F1F5F9] pt-2 text-[11px]">
                      {loadingDeliveriesId === w.webhook_id ? (
                        <div className="text-[#94A3B8]">加载投递记录中…</div>
                      ) : deliveries.length === 0 ? (
                        <div className="text-[#94A3B8]">暂无投递记录</div>
                      ) : (
                        <div className="flex flex-col gap-1">
                          {deliveries.slice(0, 10).map((d) => (
                            <div
                              key={d.delivery_id}
                              className="flex items-center justify-between gap-2 rounded bg-[#F8FAFC] px-2 py-1"
                            >
                              <div className="min-w-0">
                                <span
                                  className={`mr-1.5 rounded px-1.5 py-0.5 text-[10px] font-medium ${
                                    d.status === "DELIVERED"
                                      ? "bg-[#ECFDF5] text-[#047857]"
                                      : d.status === "FAILED" || d.status === "DEAD"
                                        ? "bg-[#FEF2F2] text-[#B91C1C]"
                                        : "bg-[#FFFBEB] text-[#B45309]"
                                  }`}
                                >
                                  {d.status}
                                </span>
                                <span className="font-mono-num text-[#475569]">
                                  #{d.event_id} · 尝试 {d.attempt_count} 次
                                  {d.last_status_code ? ` · HTTP ${d.last_status_code}` : ""}
                                </span>
                                {d.last_error && (
                                  <span className="ml-1.5 text-[#DC2626]">{d.last_error}</span>
                                )}
                              </div>
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await api.replayWebhookDelivery(w.webhook_id, d.delivery_id);
                                    pushToast({ message: "已加入重放队列", tone: "success" });
                                    await loadDeliveries(w.webhook_id);
                                  } catch (err) {
                                    pushToast({
                                      message: formatFriendlyError(err, "重放失败"),
                                      tone: "warn",
                                    });
                                  }
                                }}
                                className="inline-flex shrink-0 items-center gap-0.5 text-[10px] font-medium text-[#0E7490] hover:underline"
                              >
                                <RotateCw className="h-3 w-3" />
                                重放
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-3 border-t border-[#E2E8F0] pt-4 sm:grid-cols-2">
        <div className="rounded-xl border border-[#E2E8F0] bg-[#F4F7FA] p-3">
          <div className="font-semibold text-[#0F172A]">日历订阅（.ics）</div>
          <p className="mt-1 text-[11px] text-[#64748B]">
            可订阅到 Apple 日历 / Outlook / Google 日历。外部日历拉取需携带专属订阅令牌。
          </p>
          <div className="mt-2 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() =>
                void onCopyText(
                  `${publicBaseUrl}/api/v1/me/calendar.ics?privacy=full`,
                  "完整日程订阅地址"
                )
              }
              className="inline-flex items-center gap-1 rounded bg-white px-2 py-1 text-[11px] font-medium text-[#0F172A]"
            >
              <Check className="h-3 w-3 text-[#10B981]" />
              完整标题地址
            </button>
            <button
              type="button"
              onClick={() =>
                void onCopyText(
                  `${publicBaseUrl}/api/v1/me/calendar.ics?privacy=busy_only`,
                  "仅忙闲订阅地址"
                )
              }
              className="rounded bg-white px-2 py-1 text-[11px] font-medium text-[#475569]"
            >
              脱敏忙闲地址
            </button>
          </div>
          <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-[#E2E8F0] pt-2">
            <CueSelect
              ariaLabel="日历订阅隐私级别"
              size="sm"
              value={icsPrivacy}
              onValueChange={(v) => setIcsPrivacy(v as "full" | "busy_only")}
              options={[
                { value: "full", label: "含标题" },
                { value: "busy_only", label: "仅忙闲" },
              ]}
            />
            <button
              type="button"
              disabled={generatingIcsLink}
              onClick={async () => {
                setGeneratingIcsLink(true);
                try {
                  const res = await api.createToken({
                    token_type: "pat",
                    name: "日历订阅 (ICS)",
                    permissions: ["schedule:read"],
                  });
                  const subUrl = `${publicBaseUrl}/api/v1/me/calendar.ics?privacy=${icsPrivacy}&token=${res.token}`;
                  setGeneratedIcsUrl(subUrl);
                  const list = await api.listTokens();
                  setTokens(list.items);
                  await onCopyText(subUrl, "专属日历订阅链接");
                } catch (err) {
                  pushToast({
                    message: formatFriendlyError(err, "生成日历订阅链接失败"),
                    tone: "warn",
                  });
                } finally {
                  setGeneratingIcsLink(false);
                }
              }}
              className="inline-flex items-center gap-1 rounded bg-[#0E7490] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#155E75] disabled:opacity-50"
            >
              <KeyRound className="h-3 w-3" />
              {generatingIcsLink ? "生成中…" : "生成专属订阅链接"}
            </button>
          </div>
          {generatedIcsUrl && (
            <div className="mt-1.5 truncate rounded bg-white px-2 py-1 font-mono-num text-[10px] text-[#047857]">
              {generatedIcsUrl}
            </div>
          )}
        </div>

        <div className="rounded-xl border border-[#E2E8F0] bg-[#F4F7FA] p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="font-semibold text-[#0F172A]">MCP 客户端接入</span>
            <div className="flex gap-1 text-[10px]">
              <button
                type="button"
                onClick={() => setMcpTab("stdio")}
                className={`rounded px-1.5 py-0.5 ${
                  mcpTab === "stdio" ? "bg-white font-medium text-[#0F172A]" : "text-[#64748B]"
                }`}
              >
                本地 Stdio
              </button>
              <button
                type="button"
                onClick={() => setMcpTab("http")}
                className={`rounded px-1.5 py-0.5 ${
                  mcpTab === "http" ? "bg-white font-medium text-[#0F172A]" : "text-[#64748B]"
                }`}
              >
                远程 HTTP
              </button>
            </div>
          </div>
          <p className="mt-1 text-[11px] text-[#64748B]">
            通过桌面客户端 MCP 读写你的日程与任务（请将 ONCUE_TOKEN 替换为上方 PAT）。
          </p>
          <button
            type="button"
            onClick={() =>
              void onCopyText(
                mcpTab === "stdio"
                  ? JSON.stringify(
                      {
                        mcpServers: {
                          oncue: {
                            command: "python",
                            args: ["-m", "oncue", "mcp"],
                            env: {
                              ONCUE_BASE_URL: publicBaseUrl,
                              ONCUE_TOKEN: "<在此粘贴你的 PAT 令牌>",
                            },
                          },
                        },
                      },
                      null,
                      2
                    )
                  : JSON.stringify(
                      {
                        mcpServers: {
                          oncue: {
                            url: `${publicBaseUrl}/api/v1/mcp`,
                            headers: {
                              Authorization: "Bearer <在此粘贴你的 PAT 令牌>",
                            },
                          },
                        },
                      },
                      null,
                      2
                    ),
                "MCP 配置片段"
              )
            }
            className="mt-2 inline-flex items-center gap-1 rounded bg-white px-2.5 py-1 text-[11px] font-medium text-[#0F172A]"
          >
            <Copy className="h-3 w-3" />
            {mcpTab === "stdio" ? "复制 MCP JSON" : "复制远程 MCP 配置"}
          </button>
        </div>
      </div>
    </div>
  );
}
