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
  tokens: DeveloperTokenItem[];
  setTokens: (items: DeveloperTokenItem[]) => void;
  webhooks: DeveloperWebhookItem[];
  setWebhooks: (items: DeveloperWebhookItem[]) => void;
  scopes?: Scope[];
  publicBaseUrl: string;
  onCopyText: (txt: string, label: string) => Promise<void>;
}

export function DeveloperTab({
  tokens,
  setTokens,
  webhooks,
  setWebhooks,
  scopes = [],
  publicBaseUrl,
  onCopyText,
}: DeveloperTabProps) {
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
