import { useState } from "react";
import { Check, Copy, Plus, Trash2, Webhook } from "lucide-react";
import { api, formatFriendlyError, validateHttpUrlInput } from "../../lib/api";
import { useUIStore } from "../../store/uiStore";
import { CueSelect } from "../ui/CueSelect";

export interface DeveloperTokenItem {
  token_id: string;
  token_type: string;
  name: string;
  token_prefix: string;
  revoked_at: string | null;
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
  publicBaseUrl: string;
  onCopyText: (txt: string, label: string) => Promise<void>;
}

export function DeveloperTab({
  tokens,
  setTokens,
  webhooks,
  setWebhooks,
  publicBaseUrl,
  onCopyText,
}: DeveloperTabProps) {
  const pushToast = useUIStore((s) => s.pushToast);
  const [newTokenName, setNewTokenName] = useState("");
  const [newTokenType, setNewTokenType] = useState<"pat" | "bot">("pat");
  const [revealedToken, setRevealedToken] = useState<string | null>(null);
  const [webhookUrl, setWebhookUrl] = useState("");
  const [webhookError, setWebhookError] = useState<string | null>(null);
  const [revealedWebhookSecret, setRevealedWebhookSecret] = useState<string | null>(null);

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
            onValueChange={setNewTokenType}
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
            className="cue-field flex-1 rounded-lg px-2.5 py-1.5"
          />
          <button
            type="button"
            disabled={!newTokenName.trim()}
            onClick={async () => {
              const name = newTokenName.trim();
              if (name.length > 60) {
                pushToast({ message: "令牌名称不能超过 60 个字符", tone: "warn" });
                return;
              }
              try {
                const res = await api.createToken({
                  token_type: newTokenType,
                  name,
                  permissions: [
                    "tasks:read",
                    "tasks:write",
                    "schedule:read",
                    "facts:read",
                    "facts:write",
                    "ingest:run",
                  ],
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
            }}
            className="inline-flex items-center gap-1 rounded-lg bg-[#0F172A] px-3 py-1.5 font-medium text-white disabled:opacity-40"
          >
            <Plus className="h-3.5 w-3.5" />
            签发令牌
          </button>
        </div>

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
            {tokens.map((t) => (
              <div
                key={t.token_id}
                className="flex items-center justify-between rounded-lg border border-[#E2E8F0] px-3 py-1.5"
              >
                <div>
                  <span className="font-medium text-[#0F172A]">{t.name}</span>
                  <span className="ml-2 font-mono-num text-[11px] text-[#64748B]">
                    {t.token_prefix}… · {t.token_type.toUpperCase()}
                  </span>
                </div>
                {t.revoked_at ? (
                  <span className="text-[11px] text-[#94A3B8]">已吊销</span>
                ) : (
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        await api.revokeToken(t.token_id);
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
                    className="text-[11px] text-[#DC2626] hover:underline"
                  >
                    吊销
                  </button>
                )}
              </div>
            ))}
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
          <div className="mt-2 rounded-lg bg-[#FFFBEB] px-3 py-2 font-mono-num text-[11px] text-[#92400E]">
            签名密钥：{revealedWebhookSecret}
          </div>
        )}
        {webhooks.length > 0 && (
          <div className="mt-2 flex flex-col gap-1">
            {webhooks.map((w) => (
              <div
                key={w.webhook_id}
                className="flex items-center justify-between rounded-lg border border-[#E2E8F0] px-3 py-1.5"
              >
                <span className="truncate font-mono-num text-[11px] text-[#0F172A]">{w.url}</span>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await api.deleteWebhook(w.webhook_id);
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
                  className="text-[#94A3B8] hover:text-[#DC2626]"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="grid grid-cols-1 gap-3 border-t border-[#E2E8F0] pt-4 sm:grid-cols-2">
        <div className="rounded-xl border border-[#E2E8F0] bg-[#F4F7FA] p-3">
          <div className="font-semibold text-[#0F172A]">日历订阅（.ics）</div>
          <p className="mt-1 text-[11px] text-[#64748B]">
            可订阅到 Apple 日历 / Outlook / Google 日历。
          </p>
          <div className="mt-2 flex gap-2">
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
        </div>

        <div className="rounded-xl border border-[#E2E8F0] bg-[#F4F7FA] p-3">
          <div className="font-semibold text-[#0F172A]">MCP 客户端接入</div>
          <p className="mt-1 text-[11px] text-[#64748B]">
            通过桌面客户端 MCP 读写你的日程与任务。
          </p>
          <button
            type="button"
            onClick={() =>
              void onCopyText(
                JSON.stringify(
                  {
                    mcpServers: {
                      oncue: {
                        command: "python",
                        args: ["-m", "oncue", "mcp"],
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
            复制 MCP JSON
          </button>
        </div>
      </div>
    </div>
  );
}
