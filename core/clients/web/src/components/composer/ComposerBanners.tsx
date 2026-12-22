import { AnimatePresence, motion } from "motion/react";
import { AlertCircle, Loader2 } from "lucide-react";
import { formatShortDateTime } from "../../lib/dateUtils";
import { SPRING_GENTLE } from "../../lib/motion";
import type { LiveStageInfo, RadarSnapshot, ScopeMember } from "../../lib/types";
import { CueSelect } from "../ui/CueSelect";
import { STAGE_LABEL } from "./composerUtils";

interface PerspectiveBannerProps {
  visible: boolean;
  perspectiveMode: "to_me" | "from_me" | "group";
  setPerspectiveMode: (mode: "to_me" | "from_me" | "group") => void;
  scopeMembers: ScopeMember[];
  fromMeTarget: string;
  setFromMeTarget: (uid: string) => void;
}

export function PerspectiveBanner({
  visible,
  perspectiveMode,
  setPerspectiveMode,
  scopeMembers,
  fromMeTarget,
  setFromMeTarget,
}: PerspectiveBannerProps) {
  return (
    <AnimatePresence initial={false}>
      {visible && (
        <motion.div
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: "auto" }}
          exit={{ opacity: 0, height: 0 }}
          transition={SPRING_GENTLE}
          className="overflow-hidden border-b border-[#A5F3FC] bg-[#ECFEFF]/80 px-4 py-2 text-xs text-[#164E63] first:rounded-t-[15px]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">这条消息是谁发给谁的？</span>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => setPerspectiveMode("to_me")}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  perspectiveMode === "to_me"
                    ? "bg-[#0E7490] text-white"
                    : "border border-[#A5F3FC] bg-white text-[#0E7490]"
                }`}
              >
                别人发给我（「你」指我）
              </button>
              <button
                type="button"
                onClick={() => setPerspectiveMode("from_me")}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  perspectiveMode === "from_me"
                    ? "bg-[#0E7490] text-white"
                    : "border border-[#A5F3FC] bg-white text-[#0E7490]"
                }`}
              >
                我发给他人
              </button>
              {perspectiveMode === "from_me" && scopeMembers.length > 0 && (
                <CueSelect
                  ariaLabel="选择接收对象"
                  size="sm"
                  value={fromMeTarget}
                  onValueChange={setFromMeTarget}
                  placeholder="选择对象…"
                  options={scopeMembers.map((m) => ({
                    value: m.user_id,
                    label: m.display_name,
                    avatarText: m.display_name.slice(0, 1),
                  }))}
                />
              )}
              <button
                type="button"
                onClick={() => setPerspectiveMode("group")}
                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                  perspectiveMode === "group"
                    ? "bg-[#0E7490] text-white"
                    : "border border-[#A5F3FC] bg-white text-[#0E7490]"
                }`}
              >
                群聊
              </button>
            </div>
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

interface RadarStripProps {
  radarData: { member: ScopeMember; snapshot: RadarSnapshot } | null;
  onFillSlot: (label: string) => void;
}

export function RadarStrip({ radarData, onFillSlot }: RadarStripProps) {
  const hardConflict = radarData?.snapshot.blocks.find((b) => b.rigidity === "HARD_LOCK");
  const nextFreeSlot = radarData?.snapshot.suggested_slots[0];

  return (
    <AnimatePresence initial={false}>
      {radarData && (
        <motion.div
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: "auto" }}
          exit={{ opacity: 0, height: 0 }}
          transition={SPRING_GENTLE}
          className="overflow-hidden"
        >
          <div
            className={`mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs ${
              hardConflict
                ? "border-[#FCD34D] bg-[#FFFBEB] text-[#78350F]"
                : radarData.snapshot.blocks.length > 0
                  ? "border-[#A5F3FC] bg-[#ECFEFF]/75 text-[#164E63]"
                  : "border-[#E2E8F0] bg-[#F4F7FA] text-[#475569]"
            }`}
          >
            <div className="flex flex-wrap items-center gap-2">
              <span
                className="h-2 w-2 rounded-full"
                style={{
                  backgroundColor: hardConflict
                    ? "#D97706"
                    : radarData.snapshot.blocks.length > 0
                      ? "#0E7490"
                      : "#157347",
                }}
              />
              <strong className="text-[#0F172A]">{radarData.member.display_name}</strong>
              <span>进行中 {radarData.snapshot.active_task_count} 项</span>
              {radarData.snapshot.blocks.slice(0, 2).map((b, i) => (
                <span key={i} className="font-mono-num text-[11px] opacity-85">
                  · {formatShortDateTime(b.start_at)}（
                  {b.rigidity === "HARD_LOCK" ? "已锁定" : "可协商"}）
                </span>
              ))}
              {radarData.snapshot.blocks.length === 0 && (
                <span className="text-[#157347]">· 近期空闲</span>
              )}
            </div>
            {nextFreeSlot && (
              <button
                type="button"
                onClick={() => onFillSlot(formatShortDateTime(nextFreeSlot.start_at))}
                className="rounded-md bg-[#0F172A] px-2 py-1 text-[11px] font-medium text-white hover:bg-[#1E293B]"
              >
                排到 {formatShortDateTime(nextFreeSlot.start_at)}
              </button>
            )}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

interface StreamingStageBannerProps {
  activeStage: string | null;
  liveStage: LiveStageInfo | null;
  elapsedSec: number;
  canCancel: boolean;
  onCancel: () => void;
}

export function StreamingStageBanner({
  activeStage,
  liveStage,
  elapsedSec,
  canCancel,
  onCancel,
}: StreamingStageBannerProps) {
  return (
    <AnimatePresence>
      {activeStage && (
        <motion.div
          role="status"
          aria-live="polite"
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: "auto" }}
          exit={{ opacity: 0, height: 0 }}
          className="mt-2 overflow-hidden rounded-lg border border-[#A5F3FC] bg-[#ECFEFF]/80 text-xs text-[#164E63]"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
            <span className="flex flex-wrap items-center gap-2">
              <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-[#0E7490]" />
              <span className="font-medium">
                {activeStage === "extracting" && liveStage?.total_chunks && liveStage.total_chunks > 1
                  ? `正在分段提取待办（${liveStage.completed_chunks ?? 0}/${liveStage.total_chunks} 段）…`
                  : STAGE_LABEL[activeStage] || "正在整理…"}
              </span>
              {elapsedSec >= 3 && (
                <span className="font-mono-num rounded bg-white/80 px-1.5 py-0.5 text-[11px] text-[#0E7490]">
                  已等待 {elapsedSec} 秒
                </span>
              )}
              {elapsedSec >= 6 && (
                <span className="text-[11px] text-[#155E75]">
                  内容较长，正在处理请稍候
                </span>
              )}
            </span>
            {canCancel && (
              <button
                type="button"
                onClick={onCancel}
                className="text-[11px] text-[#475569] underline hover:text-[#0F172A]"
              >
                取消
              </button>
            )}
          </div>
          <div className="h-[2px] w-full overflow-hidden bg-[#CFFAFE]">
            <motion.div
              className="h-full w-1/3 rounded-full bg-[#0E7490]/75"
              animate={{ x: ["-100%", "320%"] }}
              transition={{ duration: 1.4, repeat: Infinity, ease: "easeInOut" }}
            />
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}

interface LlmPromptBannerProps {
  visible: boolean;
  isInstanceAdmin: boolean;
  allowUserByok?: boolean;
  onOpenAdmin?: () => void;
  onOpenQuickCreate: () => void;
  onOpenLlmSettings: () => void;
}

export function LlmPromptBanner({
  visible,
  isInstanceAdmin,
  allowUserByok,
  onOpenAdmin,
  onOpenQuickCreate,
  onOpenLlmSettings,
}: LlmPromptBannerProps) {
  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          initial={{ opacity: 0, height: 0 }}
          animate={{ opacity: 1, height: "auto" }}
          exit={{ opacity: 0, height: 0 }}
          className="mt-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#FDE68A] bg-[#FFFBEB] px-3 py-2 text-xs text-[#78350F]"
        >
          <span className="flex items-center gap-2">
            <AlertCircle className="h-3.5 w-3.5 shrink-0 text-[#D97706]" />
            <span>
              {isInstanceAdmin
                ? "当前站点尚未启用 AI 模型，请前往管理后台配置，或使用「快速新建」。"
                : allowUserByok
                  ? "尚未配置 AI 模型，可在设置中配置或使用「快速新建」。"
                  : "当前站点尚未启用 AI 服务，可使用「快速新建」创建任务。"}
            </span>
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onOpenQuickCreate}
              className="rounded-md bg-white px-2.5 py-1 text-[11px] font-medium text-[#0F172A] shadow-xs hover:bg-[#F4F7FA]"
            >
              快速新建
            </button>
            {isInstanceAdmin && onOpenAdmin ? (
              <button
                type="button"
                onClick={onOpenAdmin}
                className="rounded-md bg-[#0E7490] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#155E75]"
              >
                前往管理后台
              </button>
            ) : allowUserByok ? (
              <button
                type="button"
                onClick={onOpenLlmSettings}
                className="rounded-md bg-[#0E7490] px-2.5 py-1 text-[11px] font-medium text-white hover:bg-[#155E75]"
              >
                去设置配置
              </button>
            ) : null}
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
}
