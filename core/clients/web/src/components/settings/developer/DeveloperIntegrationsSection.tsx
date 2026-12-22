import { useState } from "react";
import { Check, Copy, KeyRound } from "lucide-react";
import { useT } from "../../../i18n";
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
  const { t } = useT();
  const pushToast = useUIStore((s) => s.pushToast);

  const [icsPrivacy, setIcsPrivacy] = useState<"full" | "busy_only">("full");
  const [generatingIcsLink, setGeneratingIcsLink] = useState(false);
  const [generatedIcsUrl, setGeneratedIcsUrl] = useState<string | null>(null);
  const [mcpTab, setMcpTab] = useState<"stdio" | "http">("stdio");

  return (
    <div className="grid grid-cols-1 gap-3 border-t border-[#E2E8F0] pt-4 sm:grid-cols-2">
      <div className="rounded-xl border border-[#E2E8F0] bg-[#F4F7FA] p-3">
        <div className="font-semibold text-[#0F172A]">{t("settings.dev.icsHeading")}</div>
        <p className="mt-1 text-[11px] text-[#64748B]">{t("settings.dev.icsDesc")}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() =>
              void onCopyText(
                `${publicBaseUrl}/api/v1/me/calendar.ics?privacy=full`,
                t("settings.dev.icsFullLabel")
              )
            }
            className="inline-flex items-center gap-1 rounded bg-white px-2 py-1 text-[11px] font-medium text-[#0F172A]"
          >
            <Check className="h-3 w-3 text-[#10B981]" />
            {t("settings.dev.icsFullBtn")}
          </button>
          <button
            type="button"
            onClick={() =>
              void onCopyText(
                `${publicBaseUrl}/api/v1/me/calendar.ics?privacy=busy_only`,
                t("settings.dev.icsBusyLabel")
              )
            }
            className="rounded bg-white px-2 py-1 text-[11px] font-medium text-[#475569]"
          >
            {t("settings.dev.icsBusyBtn")}
          </button>
        </div>
        <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-[#E2E8F0] pt-2">
          <CueSelect
            ariaLabel={t("settings.dev.icsPrivacyAria")}
            size="sm"
            value={icsPrivacy}
            onValueChange={(v) => setIcsPrivacy(v as "full" | "busy_only")}
            options={[
              { value: "full", label: t("settings.dev.icsPrivacyFull") },
              { value: "busy_only", label: t("settings.dev.icsPrivacyBusy") },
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
                  name: t("settings.dev.icsTokenName"),
                  permissions: ["schedule:read"],
                });
                const subUrl = `${publicBaseUrl}/api/v1/me/calendar.ics?privacy=${icsPrivacy}&token=${res.token}`;
                setGeneratedIcsUrl(subUrl);
                const list = await api.listTokens();
                setTokens(list.items);
                await onCopyText(subUrl, t("settings.dev.icsLinkLabel"));
              } catch (err) {
                pushToast({
                  message: formatFriendlyError(err, t("settings.dev.icsFailed")),
                  tone: "warn",
                });
              } finally {
                setGeneratingIcsLink(false);
              }
            }}
            className="inline-flex items-center gap-1 rounded bg-[#0E7490] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#155E75] disabled:opacity-50"
          >
            <KeyRound className="h-3 w-3" />
            {generatingIcsLink
              ? t("settings.dev.icsGenerating")
              : t("settings.dev.icsGenerate")}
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
          <span className="font-semibold text-[#0F172A]">{t("settings.dev.mcpHeading")}</span>
          <div className="flex gap-1 text-[10px]">
            <button
              type="button"
              onClick={() => setMcpTab("stdio")}
              className={`rounded px-1.5 py-0.5 ${
                mcpTab === "stdio" ? "bg-white font-medium text-[#0F172A]" : "text-[#64748B]"
              }`}
            >
              {t("settings.dev.mcpStdio")}
            </button>
            <button
              type="button"
              onClick={() => setMcpTab("http")}
              className={`rounded px-1.5 py-0.5 ${
                mcpTab === "http" ? "bg-white font-medium text-[#0F172A]" : "text-[#64748B]"
              }`}
            >
              {t("settings.dev.mcpHttp")}
            </button>
          </div>
        </div>
        <p className="mt-1 text-[11px] text-[#64748B]">{t("settings.dev.mcpDesc")}</p>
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
                            ONCUE_TOKEN: t("settings.dev.mcpTokenPlaceholder"),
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
                            Authorization: `Bearer ${t("settings.dev.mcpTokenPlaceholder")}`,
                          },
                        },
                      },
                    },
                    null,
                    2
                  ),
              t("settings.dev.mcpConfigLabel")
            )
          }
          className="mt-2 inline-flex items-center gap-1 rounded bg-white px-2.5 py-1 text-[11px] font-medium text-[#0F172A]"
        >
          <Copy className="h-3 w-3" />
          {mcpTab === "stdio"
            ? t("settings.dev.mcpCopyStdio")
            : t("settings.dev.mcpCopyHttp")}
        </button>
      </div>
    </div>
  );
}
