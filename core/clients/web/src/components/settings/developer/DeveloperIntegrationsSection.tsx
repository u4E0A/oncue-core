import { useState } from "react";
import { Check, Copy, KeyRound } from "lucide-react";
import { api, formatFriendlyError } from "../../../lib/api";
import { useUIStore } from "../../../store/uiStore";
import { CueSelect } from "../../ui/CueSelect";
import type { DeveloperTokenItem } from "../DeveloperTab";

interface DeveloperIntegrationsSectionProps {
  publicBaseUrl: string;
  setTokens: (items: DeveloperTokenItem[]) => void;
  onCopyText: (txt: string, label: string) => Promise<void>;
}

export function DeveloperIntegrationsSection({
  publicBaseUrl,
  setTokens,
  onCopyText,
}: DeveloperIntegrationsSectionProps) {
  const pushToast = useUIStore((s) => s.pushToast);

  const [icsPrivacy, setIcsPrivacy] = useState<"full" | "busy_only">("full");
  const [generatingIcsLink, setGeneratingIcsLink] = useState(false);
  const [generatedIcsUrl, setGeneratedIcsUrl] = useState<string | null>(null);
  const [mcpTab, setMcpTab] = useState<"stdio" | "http">("stdio");

  return (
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
  );
}
