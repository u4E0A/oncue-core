"""Deterministic 4-scenario perspective & multi-user name alignment rules (zero LLM guessing)."""

from __future__ import annotations

import re

from oncue.domain.models import PerspectiveMeta, ScopeMember

_EXPLICIT_HEADER_PATTERN = re.compile(
    r"(^|\n)\s*([\w\u4e00-\u9fff]{1,20})\s*(\d{1,2}:\d{2})?\s*[:：]",
    re.MULTILINE,
)
_LINE_SPEAKER_PATTERN = re.compile(
    r"^\s*([\w\u4e00-\u9fff]{1,20})(?:\s+\d{1,2}:\d{2})?\s*[:：]"
)
_SECOND_PERSON_PATTERN = re.compile(r"(你|你们)")
_FIRST_PERSON_PATTERN = re.compile(r"(我|咱|咱们)")
_DELEGATION_PATTERN = re.compile(r"(?:让|叫|请|安排|通知|由|交给|麻烦|拜托)\s*([\w\u4e00-\u9fff]{2,10})")
_VOCATIVE_HELP_CUES_RE = re.compile(r"(?:帮我|帮忙|帮着|麻烦|拜托)")
_TOPIC_SPLIT_RE = re.compile(r"(?:[。！？\n]|噢对了|对了|还有|顺便)")

_HONORIFIC_PREFIXES = ("小", "老", "阿", "大")
_HONORIFIC_SUFFIXES = ("工", "总", "哥", "姐", "师", "叔")


def _is_cjk_char(ch: str) -> bool:
    return "\u4e00" <= ch <= "\u9fff"


def _member_names_lower(member: ScopeMember) -> list[str]:
    names = [member.display_name.strip().lower()]
    if member.username:
        un = member.username.strip().lower()
        if un and un not in names:
            names.append(un)
    for alias in member.unique_aliases:
        clean = alias.strip().lower()
        if clean and clean not in names:
            names.append(clean)
    return [n for n in names if n]


def _resolve_member_candidate(candidate: str | None, members: list[ScopeMember]) -> str | None:
    """Resolve opaque user_id OR unique display_name/alias/@mention to user_id, or 'AMBIGUOUS'."""
    if not candidate:
        return None
    clean = candidate.strip()
    if not clean or clean.upper() == "UNASSIGNED":
        return None
    allowed_ids = {m.user_id for m in members}
    if clean in allowed_ids:
        return clean

    normalized = clean.lstrip("@").strip().lower()
    if not normalized:
        return None

    hits = {m.user_id for m in members if normalized in _member_names_lower(m)}
    if len(hits) > 1:
        return "AMBIGUOUS"
    if len(hits) == 1:
        return next(iter(hits))
    return None


def _strip_explicit_unique_names(text_lower: str, members: list[ScopeMember]) -> tuple[str, set[str], bool]:
    """Check duplicated literal names in text and mask uniquely owned names before ambiguity scans."""
    name_owners: dict[str, set[str]] = {}
    for m in members:
        for name in _member_names_lower(m):
            if len(name) >= 2:
                name_owners.setdefault(name, set()).add(m.user_id)

    for name, owners in name_owners.items():
        if len(owners) > 1 and name in text_lower:
            return text_lower, set(), True

    remaining = text_lower
    matched_uids: set[str] = set()
    unique_names = sorted(
        ((name, next(iter(owners))) for name, owners in name_owners.items() if len(owners) == 1),
        key=lambda pair: len(pair[0]),
        reverse=True,
    )
    for name, uid in unique_names:
        if name in remaining:
            matched_uids.add(uid)
            remaining = remaining.replace(name, " ")
    return remaining, matched_uids, False


def _has_ambiguous_name_reference(text: str, members: list[ScopeMember]) -> bool:
    """Detect shared-surname honorifics or shared alias tokens when no unique full name disambiguates."""
    remaining, _, dup_literal_hit = _strip_explicit_unique_names(text.lower(), members)
    if dup_literal_hit:
        return True

    # 1. Shared Chinese surnames across >=2 distinct members -> block bare 小王/老王/王工/王总
    surname_owners: dict[str, set[str]] = {}
    for m in members:
        clean_name = m.display_name.strip()
        if len(clean_name) >= 2 and _is_cjk_char(clean_name[0]):
            surname_owners.setdefault(clean_name[0], set()).add(m.user_id)

    for surname, owners in surname_owners.items():
        if len(owners) < 2:
            continue
        for prefix in _HONORIFIC_PREFIXES:
            if f"{prefix}{surname}" in remaining:
                return True
        for suffix in _HONORIFIC_SUFFIXES:
            if f"{surname}{suffix}" in remaining:
                return True

    # 2. Shared person-style alias/name suffix tokens (e.g. "前端小王" & "测试小王" -> "小王")
    shared_token_owners: dict[str, set[str]] = {}
    for m in members:
        for name in _member_names_lower(m):
            for word in re.findall(r"[a-z]{3,}", name):
                shared_token_owners.setdefault(word, set()).add(m.user_id)
            if len(name) >= 3:
                tail = name[-2:]
                if tail[0] in _HONORIFIC_PREFIXES or tail[-1] in _HONORIFIC_SUFFIXES:
                    shared_token_owners.setdefault(tail, set()).add(m.user_id)

    for token, owners in shared_token_owners.items():
        if len(owners) < 2:
            continue
        if token.isascii():
            if re.search(rf"\b{re.escape(token)}\b", remaining):
                return True
        elif token in remaining:
            return True

    return False


def _resolve_speaker_header_owner(
    text: str,
    full_raw_text: str | None,
    members: list[ScopeMember],
) -> str | None:
    """Resolve group-chat speaker header ('老陈: 我...') from slice or full raw log."""
    m_slice = _LINE_SPEAKER_PATTERN.search(text)
    if m_slice:
        resolved = _resolve_member_candidate(m_slice.group(1), members)
        return resolved if resolved and resolved != "AMBIGUOUS" else None

    if not full_raw_text:
        return None

    target = text.strip()
    if not target:
        return None

    last_speaker: str | None = None
    for line in full_raw_text.splitlines():
        line_match = _LINE_SPEAKER_PATTERN.search(line)
        if line_match:
            last_speaker = line_match.group(1)
        if target in line or line.strip() in target:
            speaker_token = line_match.group(1) if line_match else last_speaker
            resolved = _resolve_member_candidate(speaker_token, members)
            return resolved if resolved and resolved != "AMBIGUOUS" else None
    return None


def _match_delegated_member(text: str, members: list[ScopeMember]) -> str | None:
    """Resolve explicit member named right after delegation verb, or reject unknown outsider."""
    m = _DELEGATION_PATTERN.search(text)
    if not m:
        return None
    target = m.group(1).strip()
    if target.startswith(("我", "自己", "你")):
        return None
    resolved = _resolve_member_candidate(target, members)
    if resolved == "AMBIGUOUS":
        return "AMBIGUOUS"
    if resolved is not None:
        return resolved
    # Strip trailing time/verb tails like "外部设计师周五" or "阿杰明天"
    for member in members:
        for name in _member_names_lower(member):
            if len(name) >= 2 and target.lower().startswith(name):
                return member.user_id
    return "OUTSIDER"


def _local_clause_window(text: str, full_raw_text: str | None) -> str:
    """Include up to 36 chars before `text` in `full_raw_text` (clipped at sentence/topic splits)."""
    if not full_raw_text:
        return text
    target = text.strip()
    if not target:
        return text
    pos = full_raw_text.find(target)
    if pos <= 0:
        return text
    prefix = full_raw_text[max(0, pos - 36) : pos]
    splits = list(_TOPIC_SPLIT_RE.finditer(prefix))
    if splits:
        prefix = prefix[splits[-1].end() :]
    return f"{prefix}{text}"


def _match_vocative_request(
    text: str,
    full_raw_text: str | None,
    members: list[ScopeMember],
    *,
    speaker_id: str,
) -> str | None:
    """Resolve vocative/help requests like '那个小周啊...帮我...' to the addressed member."""
    if not _VOCATIVE_HELP_CUES_RE.search(text):
        return None
    window = _local_clause_window(text, full_raw_text)
    if _has_ambiguous_name_reference(window, members):
        return "AMBIGUOUS"

    _, in_slice_uids, slice_dup = _strip_explicit_unique_names(text.lower(), members)
    if slice_dup:
        return "AMBIGUOUS"
    slice_non_speaker = in_slice_uids - {speaker_id}
    if len(slice_non_speaker) == 1:
        return next(iter(slice_non_speaker))
    if len(slice_non_speaker) > 1:
        return "AMBIGUOUS"

    _, window_uids, win_dup = _strip_explicit_unique_names(window.lower(), members)
    if win_dup:
        return "AMBIGUOUS"
    win_non_speaker = window_uids - {speaker_id}
    if len(win_non_speaker) == 1:
        return next(iter(win_non_speaker))
    if len(win_non_speaker) > 1:
        return "AMBIGUOUS"
    return None


def resolve_deterministic_assignee(
    *,
    text: str,
    candidate_assignee: str | None,
    perspective: PerspectiveMeta,
    scope_members: list[ScopeMember],
    is_personal_scope: bool,
    full_raw_text: str | None = None,
) -> str:
    """Apply the 4-scenario hard matrix + ambiguity safety net to resolve final assignee_id."""
    if is_personal_scope:
        return perspective.speaker_id

    allowed_ids = {m.user_id for m in scope_members}

    # Explicit @mention always wins if unambiguous
    mentioned = _match_explicit_mention(text, scope_members)
    if mentioned == "AMBIGUOUS":
        return "UNASSIGNED"
    if mentioned is not None:
        return mentioned

    resolved_candidate = _resolve_member_candidate(candidate_assignee, scope_members)
    if resolved_candidate == "AMBIGUOUS":
        return "UNASSIGNED"

    # Ambiguous shared surname / duplicate alias without @mention -> force UNASSIGNED for human pick
    if _has_ambiguous_name_reference(text, scope_members):
        return "UNASSIGNED"

    if perspective.input_mode == "self_composer":
        # Scenario 1: "我"/subjectless imperative -> speaker; "你..." without @ -> UNASSIGNED
        if _SECOND_PERSON_PATTERN.search(text):
            return "UNASSIGNED"
        vocative = _match_vocative_request(
            text, full_raw_text, scope_members, speaker_id=perspective.speaker_id
        )
        if vocative == "AMBIGUOUS":
            return "UNASSIGNED"
        if vocative in allowed_ids:
            return vocative
        if resolved_candidate in allowed_ids:
            named_member = next((m for m in scope_members if m.user_id == resolved_candidate), None)
            haystack = (
                _local_clause_window(text, full_raw_text).lower()
                if (resolved_candidate != perspective.speaker_id and _VOCATIVE_HELP_CUES_RE.search(text))
                else text.lower()
            )
            if named_member and any(name in haystack for name in _member_names_lower(named_member)):
                return resolved_candidate
        delegated = _match_delegated_member(text, scope_members)
        if delegated == "AMBIGUOUS" or delegated == "OUTSIDER":
            return "UNASSIGNED"
        if delegated in allowed_ids:
            return delegated
        # Reject unknown non-empty outsider strings suggested by LLM when delegation cue is present
        if (
            candidate_assignee
            and candidate_assignee.strip().upper() != "UNASSIGNED"
            and resolved_candidate is None
        ):
            return "UNASSIGNED"
        return perspective.speaker_id

    if perspective.input_mode == "im_dm":
        # Scenario 2: Hard UID mapping ("我" -> speaker, "你" -> addressee)
        if _SECOND_PERSON_PATTERN.search(text) and perspective.addressee_id in allowed_ids:
            return perspective.addressee_id
        if _FIRST_PERSON_PATTERN.search(text) and perspective.speaker_id in allowed_ids:
            return perspective.speaker_id
        if resolved_candidate in allowed_ids:
            return resolved_candidate
        return "UNASSIGNED"

    if perspective.input_mode == "pasted_dm_to_me":
        # Scenario 3a: Pasted DM sent to me ("你" = speaker/Me)
        if _SECOND_PERSON_PATTERN.search(text):
            return perspective.speaker_id
        if resolved_candidate in allowed_ids:
            return resolved_candidate
        return "UNASSIGNED"

    if perspective.input_mode == "pasted_dm_from_me":
        # Scenario 3b: Pasted DM sent by me ("你" = selected addressee)
        if _SECOND_PERSON_PATTERN.search(text):
            if perspective.addressee_id and perspective.addressee_id in allowed_ids:
                return perspective.addressee_id
            return "UNASSIGNED"
        if _FIRST_PERSON_PATTERN.search(text):
            return perspective.speaker_id
        if resolved_candidate in allowed_ids:
            return resolved_candidate
        return "UNASSIGNED"

    # Scenario 4: group_chat / meeting notes
    # First check explicit unique literal member name vs speaker header "老陈: 我..."
    _, matched_uids, dup_hit = _strip_explicit_unique_names(text.lower(), scope_members)
    if dup_hit:
        return "UNASSIGNED"

    speaker_header_uid = _resolve_speaker_header_owner(text, full_raw_text, scope_members)
    has_first_person = bool(_FIRST_PERSON_PATTERN.search(text))
    # Remove speaker header itself before checking whether text explicitly names another member
    body_only = _LINE_SPEAKER_PATTERN.sub("", text, count=1).lower()
    _, body_matched_uids, _ = _strip_explicit_unique_names(body_only, scope_members)

    if has_first_person and speaker_header_uid in allowed_ids and not (body_matched_uids - {speaker_header_uid}):
        return speaker_header_uid

    if resolved_candidate in allowed_ids:
        # Guard: in group chat, do not let LLM invent an arbitrary member if text actually delegates to an outsider
        delegated = _match_delegated_member(body_only, scope_members)
        if delegated == "OUTSIDER":
            return "UNASSIGNED"
        return resolved_candidate

    if len(body_matched_uids) == 1 and not _SECOND_PERSON_PATTERN.search(body_only):
        return next(iter(body_matched_uids))

    if len(matched_uids) == 1 and not has_first_person and not _SECOND_PERSON_PATTERN.search(text):
        return next(iter(matched_uids))

    return "UNASSIGNED"


def _match_explicit_mention(text: str, members: list[ScopeMember]) -> str | None:
    hits: set[str] = set()
    for match in re.finditer(r"@([^\s@，。,.:：;；!！?？]+)", text):
        token = match.group(1).strip().lower()
        for m in members:
            if token in _member_names_lower(m):
                hits.add(m.user_id)
    if len(hits) > 1:
        return "AMBIGUOUS"
    if len(hits) == 1:
        return next(iter(hits))
    return None


def needs_perspective_prompt(text: str) -> bool:
    """Detect pasted DM without speaker headers that contains '你/你们' and no @mention."""
    if not text or len(text) > 300:
        return False
    if "@" in text:
        return False
    if _EXPLICIT_HEADER_PATTERN.search(text):
        return False
    return bool(_SECOND_PERSON_PATTERN.search(text))
