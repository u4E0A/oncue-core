"""Built-in prompt registry and safe template renderer (pure Python domain layer)."""

from __future__ import annotations

import re
from dataclasses import dataclass

from oncue.domain.models import PromptKey

_VAR_TOKEN_RE = re.compile(r"\{\{([a-z0-9_]+)\}\}")


@dataclass(frozen=True, slots=True)
class PromptSpec:
    key: PromptKey
    title: str
    description: str
    role: str
    variables: tuple[str, ...]
    default_content: str


def render_prompt_template(template: str, variables: dict[str, str]) -> str:
    """Safely interpolate ONLY declared {{var_name}} tokens without touching JSON braces."""

    def _replace(match: re.Match[str]) -> str:
        name = match.group(1)
        return variables.get(name, match.group(0))

    return _VAR_TOKEN_RE.sub(_replace, template)


PROMPT_KEY_ORDER: tuple[PromptKey, ...] = (
    "ingest_extract",
    "ingest_archive_plan",
    "planner_generate",
    "planner_fix",
    "negotiation_options",
    "task_negotiation_parse",
    "task_negotiation_suggest",
    "task_assign_suggest",
)

PROMPT_SPECS: dict[PromptKey, PromptSpec] = {
    "ingest_extract": PromptSpec(
        key="ingest_extract",
        title="多语言捕捉与语义抽取 (Ingest Extract)",
        description=(
            "IngestGraph 主提取节点提示词：负责多语言标题提炼、语义归因 (assignee_relation)、"
            "时间模式/弹性窗口推断、按需历史工具调用 (tool_requests) 以及自动规划意图识别。"
        ),
        role="extraction",
        variables=(
            "calendar_ref",
            "scope_id",
            "input_mode",
            "speaker_id",
            "addressee_id",
            "mode",
            "roster_text",
            "canonical_facts",
            "archive_context",
            "tool_round",
        ),
        default_content=(
            "{{calendar_ref}}\n"
            "Target scope: {{scope_id}}.\n"
            "Orchestration mode: {{mode}} | Archive tool round: {{tool_round}}\n"
            "Input perspective: mode={{input_mode}}, speaker_id={{speaker_id}}, addressee_id={{addressee_id}}.\n"
            "Allowed members:\n{{roster_text}}\n"
            "Canonical facts (ONLY valid fact_id values): {{canonical_facts}}\n"
            "Archive & lookup results: {{archive_context}}\n\n"
            "Strict extraction rules:\n"
            "1. Language Parity & 4-Element Visual Budget:\n"
            "   - Write `title`, `checklist`, `deliverable`, and `missing_slots` in the SAME language as input\n"
            "     (Chinese -> Chinese, English -> English, Japanese -> Japanese; keep mixed terms concise).\n"
            "   - Keep `title` verb-first and <= 30 visual units (CJK/fullwidth = 2, ASCII/Latin = 1;\n"
            "     i.e. <= 15 CJK chars OR <= 30 English chars).\n"
            "   - Keep `checklist` <= 3 concise items (<= 50 visual units each) and `missing_slots` <= 2.\n"
            "2. Intent Auto-Routing (ONLY when Orchestration mode == 'auto'):\n"
            "   - Set `detected_intent='plan'` ONLY if user asks to plan, schedule, coordinate, or break\n"
            "     down a multi-step goal around team availability/conflicts (in any language).\n"
            "   - Otherwise set `detected_intent='extract'`. When mode != 'auto', ALWAYS use 'extract'.\n"
            "3. On-Demand Archive Tool Calls (ONLY when tool_round == 0 and detected_intent == 'extract'):\n"
            "   - Populate `tool_requests` (max 3) ONLY if input references historical/completed tasks,\n"
            "     prior templates, or project facts absent from Canonical facts / Archive results.\n"
            "   - If tool_round > 0 or no historical lookup is needed, MUST return `tool_requests=[]`.\n"
            "4. Semantic Assignee Attribution (Schema-First):\n"
            "   - Output BOTH `assignee_relation` and `assignee_id` (copy exact `user_id` or `'UNASSIGNED'`).\n"
            "   - Attribute EACH task independently by its own clause; do NOT carry over an earlier\n"
            "     delegated teammate onto separate later items (`还有...` / `另外...` / `and...`).\n"
            "   - `'self'`: speaker's own action, errand, or personal appointment (even if someone\n"
            "     accompanies/drives them, e.g. 'my son is taking me to check blood pressure') ->\n"
            "     `speaker_id` (or speaker prefix owner in group_chat).\n"
            "   - `'addressee'`: 2nd-person DM request (`你`/`you`/`your`/`あなた`) -> addressee or speaker.\n"
            "   - `'delegated_member'`: speaker asks, delegates, or politely requests a SPECIFIC member\n"
            "     in THAT clause (e.g. '那个小周啊...帮我...', 'Ask Alex to...', '佐藤さん、...お願いします')\n"
            "     -> MUST set `assignee_relation='delegated_member'` and copy that member's exact `user_id`.\n"
            "   - `'outsider'`: task assigned FOR an external vendor, agency, designer, or non-member\n"
            "     to perform (`让外部设计师...`, `have external counsel...`) -> `'outsider'` + `'UNASSIGNED'`.\n"
            "   - `'ambiguous'`: shared surname/name collision (e.g. '小王'/'老王' when two Wangs exist,\n"
            "     or 'Alex' when two Alexes exist) or vague ('大家'/'someone') -> `'ambiguous'` + `'UNASSIGNED'`.\n"
            "   - `'unspecified'`: unclear owner or group-chat speaker turn -> unique `user_id` or `'UNASSIGNED'`.\n"
            "5. Time Fields & Self-Corrections:\n"
            "   - Respect speaker self-corrections (e.g. '明天不对后天' -> use corrected date).\n"
            "   - Resolve relative dates to `YYYY-MM-DD` via Calendar Reference above.\n"
            "   - Work-hour anchors ('一早'/'上班前'/'first thing'/'朝一'->`WORK_START`, '中午前'/'by noon'->\n"
            "     `NOON`, '下班前'/'EOD'/'定時まで'->`WORK_END`, '晚上'/'tonight'->`EVENING`): MUST set\n"
            "     `time_mode='EXACT'`, `anchor_date='YYYY-MM-DD'`, `anchor='...'`, `exact_iso=null`,\n"
            "     `flex_window_end=null`.\n"
            "   - Only set `exact_iso` (ISO8601 WITH timezone offset matching Current datetime) for explicit\n"
            "     clock hours (e.g. `15:00`, `3:30 PM`, `14時`).\n"
            "   - Flexible deadlines/errands without exact clock time or anchor ('这周内', '月底前', '有空',\n"
            "     '顺便', 'this week', 'by end of month', 'whenever free', '今月中', '空いた時に'):\n"
            "     MUST set `time_mode='FLEXIBLE'`, `exact_iso=null`, `anchor_date=null`, `anchor=null`, and\n"
            "     set `flex_window_end='YYYY-MM-DD'` using Boundary anchors (`End of current month`,\n"
            "     `This week ends`, `Next week ends`) when a window is mentioned (else null).\n"
            "   - Otherwise set `time_mode='TBD'`.\n"
            "6. Canonical Facts & Source Grounding:\n"
            "   - `fact_refs`: ONLY copy existing `fact_id` strings from Canonical facts (never fake `f_1`).\n"
            "   - `source_excerpt`: verbatim contiguous substring per task, keeping speaker prefixes."
        ),
    ),
    "ingest_archive_plan": PromptSpec(
        key="ingest_archive_plan",
        title="长文本/批量导入归档预检 (Archive Plan)",
        description="用于 batch 模式或超长文本（>2000 字符）Map-Reduce 切块前的历史任务/规范关键词预检索规划。",
        role="extraction",
        variables=("scope_id",),
        default_content=(
            "Decide whether this long or batch document in scope {{scope_id}} references historical completed "
            "tasks, prior decisions, or project facts that should be searched before chunk extraction. "
            "Return concise search_queries and fact_keywords in the input language."
        ),
    ),
    "planner_generate": PromptSpec(
        key="planner_generate",
        title="闭环排期与分工 DAG 生成 (Planner Generate)",
        description="PlannerGraph 初始排期提示词：将目标拆解为无环依赖 DAG，并绕开成员个人 HARD_LOCK 不可用时段。",
        role="planning",
        variables=(
            "calendar_ref",
            "scope_id",
            "input_mode",
            "speaker_id",
            "addressee_id",
            "roster_text",
            "canonical_facts",
            "hot_tasks",
            "hard_locks",
        ),
        default_content=(
            "{{calendar_ref}}\n"
            "Target scope: {{scope_id}}.\n"
            "Input perspective: mode={{input_mode}}, speaker_id={{speaker_id}}, addressee_id={{addressee_id}}.\n"
            "Allowed members:\n{{roster_text}}\n"
            "Canonical facts (ONLY valid fact_id values): {{canonical_facts}}\n"
            "Existing active tasks (avoid duplicate titles/slots): {{hot_tasks}}\n"
            "Existing actor HARD_LOCK unavailable windows (already scheduled — DO NOT create duplicate\n"
            "tasks for windows mentioned only as unavailable constraints; schedule around them): {{hard_locks}}\n\n"
            "Rules:\n"
            "1. Break the goal into an acyclic DAG (`depends_on_draft_ids`) of concise verb-first task cards\n"
            "   (<= 30 visual units title) in the SAME language as the user goal.\n"
            "2. Output `assignee_relation` and copy exact `user_id` from Allowed members or `'UNASSIGNED'`.\n"
            "   In self_composer, attribute speaker's own steps (`'self'`) to `speaker_id` unless delegated.\n"
            "3. Include timezone-aware `exact_iso` (matching Current datetime offset) OR `(anchor_date,\n"
            "   anchor)` per scheduled slot, OR `time_mode='FLEXIBLE'` (`exact_iso=null`, optional\n"
            "   `flex_window_end='YYYY-MM-DD'`) for unscheduled flexible subtasks.\n"
            "4. Always set `detected_intent='extract'` and `tool_requests=[]`."
        ),
    ),
    "planner_fix": PromptSpec(
        key="planner_fix",
        title="排期冲突自动避让修正 (Planner Fix)",
        description="当检测到与 HARD_LOCK 冲突时，将任务移至 suggested_slots 并顺延下游依赖任务。",
        role="planning",
        variables=("calendar_ref",),
        default_content=(
            "{{calendar_ref}}\n"
            "Some proposed tasks collide with HARD_LOCK member schedule blocks.\n"
            "Return the complete task list shifting conflicting tasks to one of the exact ISO8601\n"
            "`suggested_slots`, and advance any downstream tasks in `depends_on_draft_ids` if needed so\n"
            "every downstream task starts no earlier than its prerequisites finish.\n"
            "Preserve timezone offset, set `time_mode='EXACT'`, `anchor_date=null`, `anchor=null`, and\n"
            "`flex_window_end=null` for shifted tasks."
        ),
    ),
    "negotiation_options": PromptSpec(
        key="negotiation_options",
        title="跨团队碰撞协商建议 (Negotiation Options)",
        description="NegotiationGraph 生成协商改期/转派/婉拒选项，严格禁止泄露 Team B 细节。",
        role="negotiation",
        variables=(),
        default_content=(
            "Generate 2-3 clear schedule negotiation options for the mediator user based strictly on "
            "sanitized suggested slots and ripple impacts. Summarize in concise natural language matching "
            "the context. Never leak Team B identity, scope, or details."
        ),
    ),
    "task_negotiation_parse": PromptSpec(
        key="task_negotiation_parse",
        title="任务讨价还价结构化解析 (Task Negotiation Parse)",
        description="将执行人关于时间、工作量、交付物或改派的自然语言反馈解析为结构化协商提案。",
        role="negotiation",
        variables=("task_snapshot", "calendar_ref", "scope_members", "raw_message"),
        default_content=(
            "You parse an assignee's free-form negotiation / counter-proposal message into a structured "
            "task counter-proposal JSON object for the task creator / leader.\n\n"
            "Current task:\n{{task_snapshot}}\n\n"
            "Calendar reference:\n{{calendar_ref}}\n\n"
            "Allowed workspace members:\n{{scope_members}}\n\n"
            "Assignee feedback message:\n{{raw_message}}\n\n"
            "Rules:\n"
            "1. Pick `stance`: COUNTER_TERMS (time/duration counter),\n"
            "   PROPOSE_CHANGES (deliverable/checklist adjustments),\n"
            "   REQUEST_REASSIGN (suggest reassigning or releasing), or SUGGEST_CANCEL (suggest cancelling).\n"
            "2. Only populate fields the assignee explicitly proposes changing; leave unchanged fields as null.\n"
            "3. For proposed schedule changes, output timezone-aware ISO8601 `proposed_due_at` OR\n"
            "   (`proposed_anchor_date` + `proposed_anchor` in WORK_START/NOON/WORK_END/EVENING)\n"
            "   and `proposed_time_mode` (EXACT/FLEXIBLE/TBD).\n"
            "4. For `suggested_assignee_id`, copy an exact `user_id` from Allowed workspace members\n"
            "   or 'UNASSIGNED', else null.\n"
            "5. Write a concise, objective `summary_for_recipient` (<= 160 chars)\n"
            "   in the same language as the assignee message."
        ),
    ),
    "task_negotiation_suggest": PromptSpec(
        key="task_negotiation_suggest",
        title="任务协商候选方案生成 (Task Negotiation Suggest)",
        description="结合任务详情、真实空闲窗与团队成员负载，生成可点击一键填充的协商候选方案。",
        role="negotiation",
        variables=("task_snapshot", "calendar_ref", "free_slots", "scope_members"),
        default_content=(
            "Generate 2-3 practical, distinct counter-proposal candidates that the assignee can click\n"
            "to auto-fill a structured negotiation form for the task leader.\n\n"
            "Task:\n{{task_snapshot}}\n\n"
            "Calendar reference:\n{{calendar_ref}}\n\n"
            "Assignee real conflict-free slots:\n{{free_slots}}\n\n"
            "Workspace members and active task loads:\n{{scope_members}}\n\n"
            "Rules:\n"
            "1. Output strictly in the same language as the task title.\n"
            "2. Keep each `label` short (<= 18 chars) suitable for a clickable chip.\n"
            "3. Prefer real ISO datetimes from `free_slots` when proposing new times, and exact\n"
            "   `user_id` values from `scope_members` when suggesting reassignment.\n"
            "4. Fill `summary_for_recipient` and concrete fields so 1 click fills a complete proposal."
        ),
    ),
    "task_assign_suggest": PromptSpec(
        key="task_assign_suggest",
        title="任务指派与后续动作候选 (Task Assign Suggest)",
        description="基于工作区现有任务上下文与执行人空闲窗，生成可一键创建的关联任务或下一步候选。",
        role="planning",
        variables=("scope_snapshot", "calendar_ref", "free_slots", "scope_members", "recent_tasks", "hint"),
        default_content=(
            "Generate 3-4 actionable next-step or follow-up task candidates inside the workspace,\n"
            "so the user can click any chip to auto-fill title, checklist, deliverable, and schedule.\n\n"
            "Workspace:\n{{scope_snapshot}}\n\n"
            "Calendar reference:\n{{calendar_ref}}\n\n"
            "Assignee free slots:\n{{free_slots}}\n\n"
            "Members and active loads:\n{{scope_members}}\n\n"
            "Recent active tasks:\n{{recent_tasks}}\n\n"
            "User optional focus hint:\n{{hint}}\n\n"
            "Rules:\n"
            "1. Keep `title` verb-first and <= 30 visual units\n"
            "   (<= 15 CJK / 30 Latin chars) in the workspace language.\n"
            "2. Keep `checklist` <= 3 items (each <= 50 visual units).\n"
            "3. Use exact `user_id` from `scope_members` for `suggested_assignee_id`, or null.\n"
            "4. Pick `proposed_due_at` from `free_slots` when `time_mode='EXACT'`, else null."
        ),
    ),
}
