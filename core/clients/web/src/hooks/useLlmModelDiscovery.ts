import { useCallback, useRef, useState } from "react";
import { t } from "../i18n";
import { formatFriendlyError, validateHttpUrlInput } from "../lib/api";
import type { LLMModelsResponse } from "../lib/types";
import type { ToastItem } from "../store/uiStore";

type PushToastFn = (
  toast: Omit<ToastItem, "id" | "createdAt" | "durationMs"> & { durationMs?: number }
) => string;

interface UseLlmModelDiscoveryOptions {
  fetchModels: (payload: { base_url?: string; api_key?: string }) => Promise<LLMModelsResponse>;
  pushToast?: PushToastFn;
  validateUrl?: boolean;
  modelNoun?: string;
  successHintSuffix?: string;
}

export function useLlmModelDiscovery({
  fetchModels,
  pushToast,
  validateUrl = false,
  modelNoun,
  successHintSuffix,
}: UseLlmModelDiscoveryOptions) {
  const [fetchingModels, setFetchingModels] = useState(false);
  const [fetchedModels, setFetchedModels] = useState<string[]>([]);
  const [modelsHint, setModelsHint] = useState<{ ok: boolean; text: string } | null>(null);
  const fetchModelsRef = useRef(fetchModels);
  fetchModelsRef.current = fetchModels;
  const pushToastRef = useRef(pushToast);
  pushToastRef.current = pushToast;

  const discoverModels = useCallback(
    async (baseUrl: string, apiKey: string) => {
      const cleanedUrl = baseUrl.trim();
      if (validateUrl && cleanedUrl) {
        const urlErr = validateHttpUrlInput(cleanedUrl, t("common.llm.modelApiUrlLabel"));
        if (urlErr) {
          setModelsHint({ ok: false, text: urlErr });
          pushToastRef.current?.({ message: urlErr, tone: "warn" });
          return;
        }
      }
      setFetchingModels(true);
      setModelsHint(null);
      try {
        const res = await fetchModelsRef.current({
          base_url: cleanedUrl || undefined,
          api_key: apiKey.trim() || undefined,
        });
        if (res.ok && res.models.length > 0) {
          setFetchedModels(res.models);
          setModelsHint({
            ok: true,
            text: t("common.llm.modelsLoaded", {
              count: res.models.length,
              noun: modelNoun ?? t("common.llm.modelNoun"),
              latency: res.latency_ms,
              suffix: successHintSuffix ?? t("common.llm.modelFetchHintSuffix"),
            }),
          });
        } else {
          setModelsHint({
            ok: false,
            text: res.error || t("common.llm.modelsLoadEmpty"),
          });
        }
      } catch (err) {
        const msg = formatFriendlyError(err, t("common.llm.modelsLoadFailed"));
        setModelsHint({
          ok: false,
          text: t("common.llm.modelsLoadFailedSuffix", { msg }),
        });
      } finally {
        setFetchingModels(false);
      }
    },
    [validateUrl, modelNoun, successHintSuffix]
  );

  return {
    fetchingModels,
    fetchedModels,
    modelsHint,
    setModelsHint,
    discoverModels,
  };
}
