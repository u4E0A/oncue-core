import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import type { Scope } from "../../lib/types";
import { DeveloperIntegrationsSection } from "./developer/DeveloperIntegrationsSection";
import { DeveloperTokensSection } from "./developer/DeveloperTokensSection";
import { DeveloperWebhooksSection } from "./developer/DeveloperWebhooksSection";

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
  open?: boolean;
  scopes?: Scope[];
  publicBaseUrl: string;
  onCopyText: (txt: string, label: string) => Promise<void>;
  initialTokens?: DeveloperTokenItem[];
  initialWebhooks?: DeveloperWebhookItem[];
}

export function DeveloperTab({
  open = true,
  scopes = [],
  publicBaseUrl,
  onCopyText,
  initialTokens,
  initialWebhooks,
}: DeveloperTabProps) {
  const [tokens, setTokens] = useState<DeveloperTokenItem[]>(initialTokens ?? []);
  const [webhooks, setWebhooks] = useState<DeveloperWebhookItem[]>(initialWebhooks ?? []);

  useEffect(() => {
    if (!open || (initialTokens !== undefined && initialWebhooks !== undefined)) return;
    let cancelled = false;
    if (initialTokens === undefined) {
      api
        .listTokens()
        .then((r) => {
          if (!cancelled) setTokens(r.items);
        })
        .catch(() => {});
    }
    if (initialWebhooks === undefined) {
      api
        .listWebhooks()
        .then((r) => {
          if (!cancelled) setWebhooks(r.items);
        })
        .catch(() => {});
    }
    return () => {
      cancelled = true;
    };
  }, [open, initialTokens, initialWebhooks]);

  return (
    <div className="flex flex-col gap-5">
      <DeveloperTokensSection
        tokens={tokens}
        setTokens={setTokens}
        scopes={scopes}
        onCopyText={onCopyText}
      />

      <DeveloperWebhooksSection
        webhooks={webhooks}
        setWebhooks={setWebhooks}
        onCopyText={onCopyText}
      />

      <DeveloperIntegrationsSection
        publicBaseUrl={publicBaseUrl}
        setTokens={setTokens}
        onCopyText={onCopyText}
      />
    </div>
  );
}
