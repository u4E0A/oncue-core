import { useCallback, useRef, useState } from "react";
import { ApiProblemError, formatFriendlyError, validateHttpUrlInput } from "../lib/api";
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
  modelNoun = "可用模型",
  successHintSuffix = "可下拉选择或直接手动输入。",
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
        const urlErr = validateHttpUrlInput(cleanedUrl, "AI 模型接口地址");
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
            text: `已获取 ${res.models.length} 个${modelNoun}（${res.latency_ms} ms），${successHintSuffix}`,
          });
        } else {
          setModelsHint({
            ok: false,
            text: res.error || "未能获取模型列表，可直接在模型输入框中手动填写。",
          });
        }
      } catch (err) {
        const msg = formatFriendlyError(err, "获取模型列表失败");
        setModelsHint({
          ok: false,
          text:
            err instanceof ApiProblemError
              ? `${msg}，可继续手动填写模型名称。`
              : `${msg}，可直接在输入框中手动填写模型名称。`,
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
