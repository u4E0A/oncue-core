import type { Dispatch, SetStateAction } from "react";
import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import type { ApiTokenItem, Organization, Scope, ScopeMember } from "../../lib/types";
import { useUIStore } from "../../store/uiStore";
import { DeveloperIntegrationsSection } from "./developer/DeveloperIntegrationsSection";
import { DeveloperTokensSection } from "./developer/DeveloperTokensSection";
import { DeveloperWebhooksSection } from "./developer/DeveloperWebhooksSection";

export type DeveloperTokenItem = ApiTokenItem;

export interface DeveloperWebhookItem {
  webhook_id: string;
  scope_id?: string | null;
  url: string;
  events: string[];
  active: boolean;
  created_by?: string | null;
  created_at?: string | null;
}

interface DeveloperTabProps {
  open?: boolean;
  scopes?: Scope[];
  membersByScope?: Record<string, ScopeMember[]>;
  currentUserId?: string;
  publicBaseUrl: string;
  onCopyText: (txt: string, label: string) => Promise<void>;
  initialTokens?: DeveloperTokenItem[];
  initialWebhooks?: DeveloperWebhookItem[];
}

export function DeveloperTab({
  open = true,
  scopes = [],
  membersByScope = {},
  currentUserId,
  publicBaseUrl,
  onCopyText,
  initialTokens,
  initialWebhooks,
}: DeveloperTabProps) {
  const tokensSyncTick = useUIStore((s) => s.tokensSyncTick);
  const orgSyncTick = useUIStore((s) => s.orgSyncTick);
  const [tokens, setTokens] = useState<DeveloperTokenItem[]>(initialTokens ?? []);
  const [webhooks, setWebhooks] = useState<DeveloperWebhookItem[]>(initialWebhooks ?? []);
  const [orgs, setOrgs] = useState<Organization[]>([]);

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
    api
      .listOrganizations()
      .then((r) => {
        if (!cancelled) setOrgs(r.items);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [open, initialTokens, initialWebhooks, tokensSyncTick, orgSyncTick]);

  return (
    <div className="flex flex-col gap-5">
      <DeveloperTokensSection
        tokens={tokens}
        setTokens={setTokens}
        scopes={scopes}
        orgs={orgs}
        membersByScope={membersByScope}
        currentUserId={currentUserId}
        onCopyText={onCopyText}
      />

      <DeveloperWebhooksSection
        webhooks={webhooks}
        setWebhooks={setWebhooks as Dispatch<SetStateAction<DeveloperWebhookItem[]>>}
        scopes={scopes}
        orgs={orgs}
        membersByScope={membersByScope}
        currentUserId={currentUserId}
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
