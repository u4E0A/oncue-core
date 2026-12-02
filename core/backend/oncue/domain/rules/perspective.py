"""Deterministic 4-scenario perspective, Schema-First relation validation & multi-user alignment rules."""

from __future__ import annotations

import re

from oncue.domain.models import AssigneeRelation, PerspectiveMeta, ScopeMember

_EXPLICIT_HEADER_PATTERN = re.compile(
    r"(^|\n)\s*([\w\u4e00-\u9fff\u3040-\u30ff]+"
    r"(?:\s+(?!\d{1,2}:\d{2})[\w\u4e00-\u9fff\u3040-\u30ff]+)?)"
    r"(?:\s+\d{1,2}:\d{2})?\s*[:：]",
    re.MULTILINE,
)
_LINE_SPEAKER_PATTERN = re.compile(
    r"^\s*([\w\u4e00-\u9fff\u3040-\u30ff]+"
    r"(?:\s+(?!\d{1,2}:\d{2})[\w\u4e00-\u9fff\u3040-\u30ff]+)?)"
    r"(?:\s+\d{1,2}:\d{2})?\s*[:：]"
)
_SECOND_PERSON_PATTERN = re.compile(
    r"(?:你|你们|您|\b(?:you|your|yours)\b|あなた|君|そちら)",
    re.IGNORECASE,
)
_FIRST_PERSON_PATTERN = re.compile(
    r"(?:我|咱|咱们|\b(?:i|i'm|i'll|i've|my|we|we'll)\b|私|わたし|僕|ぼく|俺)",
    re.IGNORECASE,
)

_HONORIFIC_PREFIXES = ("小", "老", "阿", "大")
_HONORIFIC_SUFFIXES = ("工", "总", "哥", "姐", "师", "叔")
_SENTENCE_BOUNDARY_RE = re.compile(r"[\n.!?。！？]")


def _local_grounding_window(text: str, full_raw_text: str | None) -> str:
    """Include up to 40 chars immediately before `text` in `full_raw_text`, clipped at sentence breaks."""
    if not full_raw_text:
        return text
    target = text.strip()
    if not target:
        return text
    pos = full_raw_text.find(target)
    if pos <= 0:
        return text
    prefix = full_raw_text[max(0, pos - 40) : pos]
    breaks = list(_SENTENCE_BOUNDARY_RE.finditer(prefix))
    if breaks:
        prefix = prefix[breaks[-1].end() :]
    return f"{prefix}{text}"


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
    """Resolve opaque user_id OR unique display_name/alias/@mention/name-token to user_id, or 'AMBIGUOUS'."""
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

    # Support partial first/last token match (e.g. "Alex" -> "Alex Chen") only when unambiguous
    if len(normalized) >= 2:
        token_hits: set[str] = set()
        for m in members:
            for full_name in _member_names_lower(m):
                parts = [p for p in re.split(r"[\s._-]+", full_name) if len(p) >= 2]
                if normalized in parts:
                    token_hits.add(m.user_id)
        if len(token_hits) > 1:
            return "AMBIGUOUS"
        if len(token_hits) == 1:
            return next(iter(token_hits))

    return None


def _strip_explicit_unique_names(text_lower: str, members: list[ScopeMember]) -> tuple[str, set[str], bool]:
    """Check duplicated literal names in text and mask uniquely owned names before ambiguity scans."""
    name_owners: dict[str, set[str]] = {}
    for m in members:
        for name in _member_names_lower(m):
            if len(name) >= 2:
                name_owners.setdefault(name, set()).add(m.user_id)

    for name, owners in name_owners.items():
        if len(owners) > 1:
            if name.isascii():
                if re.search(rf"\b{re.escape(name)}\b", text_lower):
                    return text_lower, set(), True
            elif name in text_lower:
                return text_lower, set(), True

    remaining = text_lower
    matched_uids: set[str] = set()
    unique_names = sorted(
        ((name, next(iter(owners))) for name, owners in name_owners.items() if len(owners) == 1),
        key=lambda pair: len(pair[0]),
        reverse=True,
    )
    for name, uid in unique_names:
        if name.isascii():
            if re.search(rf"\b{re.escape(name)}\b", remaining):
                matched_uids.add(uid)
                remaining = re.sub(rf"\b{re.escape(name)}\b", " ", remaining)
        elif name in remaining:
            matched_uids.add(uid)
            remaining = remaining.replace(name, " ")
    return remaining, matched_uids, False


def _has_ambiguous_name_reference(text: str, members: list[ScopeMember]) -> bool:
    """Detect shared-surname honorifics or shared alias/given-name tokens when no unique full name disambiguates."""
    remaining, _, dup_literal_hit = _strip_explicit_unique_names(text.lower(), members)
    if dup_literal_hit:
        return True

    # 1. Shared CJK surnames across >=2 distinct members -> block bare 小王/老王/王工/王总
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

    # 2. Shared Latin name tokens (e.g. "Alex Chen" & "Alex Kim" -> "Alex") or CJK tail tokens
    shared_token_owners: dict[str, set[str]] = {}
    for m in members:
        for name in _member_names_lower(m):
            for word in re.findall(r"[a-z]{3,}", name):
                shared_token_owners.setdefault(word, set()).add(m.user_id)
            if len(name) >= 3 and not name.isascii():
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


def _is_member_grounded(user_id: str, text: str, members: list[ScopeMember]) -> bool:
    """Language-agnostic check that an assigned member is actually grounded by name/alias/handle/unique surname."""
    target = next((m for m in members if m.user_id == user_id), None)
    if target is None:
        return False
    haystack = text.lower()

    # Direct match on full display_name, username, or unique_aliases
    for name in _member_names_lower(target):
        if len(name) < 2:
            continue
        if name.isascii():
            if re.search(rf"\b{re.escape(name)}\b", haystack):
                return True
        elif name in haystack:
            return True

    # Unique word token across display_name/aliases (e.g., "Alex" for "Alex Chen")
    token_owners: dict[str, set[str]] = {}
    surname_owners: dict[str, set[str]] = {}
    for m in members:
        clean_dn = m.display_name.strip().lower()
        if len(clean_dn) >= 2 and _is_cjk_char(clean_dn[0]):
            surname_owners.setdefault(clean_dn[0], set()).add(m.user_id)
        for name in _member_names_lower(m):
            for part in re.split(r"[\s._-]+", name):
                if len(part) >= 2:
                    token_owners.setdefault(part, set()).add(m.user_id)
            if len(name) >= 3 and not name.isascii() and _is_cjk_char(name[0]) and _is_cjk_char(name[1]):
                token_owners.setdefault(name[:2], set()).add(m.user_id)

    for token, owners in token_owners.items():
        if owners == {user_id}:
            if token.isascii():
                if re.search(rf"\b{re.escape(token)}\b", haystack):
                    return True
            elif token in haystack:
                return True

    # Unique single-char CJK surname only if strictly 1 member bears that surname
    clean_target_dn = target.display_name.strip().lower()
    if len(clean_target_dn) >= 2 and _is_cjk_char(clean_target_dn[0]):
        surname = clean_target_dn[0]
        if surname_owners.get(surname) == {user_id}:
            for pfx in _HONORIFIC_PREFIXES:
                if f"{pfx}{surname}" in haystack:
                    return True
            for sfx in _HONORIFIC_SUFFIXES:
                if f"{surname}{sfx}" in haystack:
                    return True

    return False


def _find_speaker_token(text: str, full_raw_text: str | None) -> str | None:
    m_slice = _LINE_SPEAKER_PATTERN.search(text)
    if m_slice:
        return m_slice.group(1)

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
        if target in line or (line.strip() and line.strip() in target):
            return line_match.group(1) if line_match else last_speaker
    return None


def _resolve_speaker_header_owner(
    text: str,
    full_raw_text: str | None,
    members: list[ScopeMember],
) -> tuple[str | None, bool]:
    """Return (resolved_uid_or_None, has_explicit_header_flag) for group-chat speaker prefixes."""
    speaker_token = _find_speaker_token(text, full_raw_text)
    if not speaker_token:
        return None, False
    resolved = _resolve_member_candidate(speaker_token, members)
    return (resolved if resolved and resolved != "AMBIGUOUS" else None), True


def resolve_deterministic_assignee(
    *,
    text: str,
    candidate_assignee: str | None,
    perspective: PerspectiveMeta,
    scope_members: list[ScopeMember],
    is_personal_scope: bool,
    full_raw_text: str | None = None,
    assignee_relation: AssigneeRelation = "unspecified",
) -> str:
    """Apply the 4-scenario hard matrix + Schema-First relation validation + ambiguity safety net."""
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

    # Schema-First outsider / ambiguity guard
    if assignee_relation in ("outsider", "ambiguous"):
        return "UNASSIGNED"

    if perspective.input_mode == "self_composer":
        # Scenario 1: direct 2nd-person ("你..."/"you...") without @ -> UNASSIGNED
        if assignee_relation == "addressee" or _SECOND_PERSON_PATTERN.search(text):
            return "UNASSIGNED"

        # Structured delegation to a named internal member (verified against scope roster + local clause window)
        if assignee_relation == "delegated_member":
            grounding_window = _local_grounding_window(text, full_raw_text)
            if (
                resolved_candidate in allowed_ids
                and resolved_candidate is not None
                and resolved_candidate != perspective.speaker_id
                and _is_member_grounded(resolved_candidate, grounding_window, scope_members)
            ):
                return resolved_candidate
            if resolved_candidate == perspective.speaker_id:
                return perspective.speaker_id
            return "UNASSIGNED"

        # Reject unknown non-empty outsider strings suggested by LLM
        if (
            candidate_assignee
            and candidate_assignee.strip().upper() != "UNASSIGNED"
            and resolved_candidate is None
        ):
            return "UNASSIGNED"

        # Backward-compatible unspecified delegation if explicitly named in text slice
        if (
            assignee_relation == "unspecified"
            and resolved_candidate in allowed_ids
            and resolved_candidate is not None
            and resolved_candidate != perspective.speaker_id
            and _is_member_grounded(resolved_candidate, text, scope_members)
        ):
            return resolved_candidate

        return perspective.speaker_id

    if perspective.input_mode == "im_dm":
        # Scenario 2: Hard UID mapping ("我"/"I" -> speaker, "你"/"you" -> addressee)
        if (
            (_SECOND_PERSON_PATTERN.search(text) or assignee_relation == "addressee")
            and perspective.addressee_id in allowed_ids
        ):
            assert perspective.addressee_id is not None
            return perspective.addressee_id
        if (
            (_FIRST_PERSON_PATTERN.search(text) or assignee_relation == "self")
            and perspective.speaker_id in allowed_ids
        ):
            return perspective.speaker_id
        if resolved_candidate in allowed_ids and resolved_candidate is not None:
            return resolved_candidate
        return "UNASSIGNED"

    if perspective.input_mode == "pasted_dm_to_me":
        # Scenario 3a: Pasted DM sent to me ("你"/"you" = speaker/Me)
        if _SECOND_PERSON_PATTERN.search(text) or assignee_relation == "addressee":
            return perspective.speaker_id
        if resolved_candidate in allowed_ids and resolved_candidate is not None:
            return resolved_candidate
        return "UNASSIGNED"

    if perspective.input_mode == "pasted_dm_from_me":
        # Scenario 3b: Pasted DM sent by me ("你"/"you" = selected addressee)
        if _SECOND_PERSON_PATTERN.search(text) or assignee_relation == "addressee":
            if perspective.addressee_id and perspective.addressee_id in allowed_ids:
                return perspective.addressee_id
            return "UNASSIGNED"
        if _FIRST_PERSON_PATTERN.search(text) or assignee_relation == "self":
            return perspective.speaker_id
        if resolved_candidate in allowed_ids and resolved_candidate is not None:
            return resolved_candidate
        return "UNASSIGNED"

    # Scenario 4: group_chat / meeting notes
    _, matched_uids, dup_hit = _strip_explicit_unique_names(text.lower(), scope_members)
    if dup_hit:
        return "UNASSIGNED"

    speaker_header_uid, has_header = _resolve_speaker_header_owner(text, full_raw_text, scope_members)
    has_first_person = bool(_FIRST_PERSON_PATTERN.search(text))
    body_only = _LINE_SPEAKER_PATTERN.sub("", text, count=1).lower()
    _, body_matched_uids, _ = _strip_explicit_unique_names(body_only, scope_members)

    # First-person speech under an unknown speaker header (e.g. "未知路人: 我去买水") -> UNASSIGNED
    if has_header and speaker_header_uid is None and has_first_person and not body_matched_uids:
        return "UNASSIGNED"

    if has_first_person and speaker_header_uid in allowed_ids and not (body_matched_uids - {speaker_header_uid}):
        assert speaker_header_uid is not None
        return speaker_header_uid

    if resolved_candidate in allowed_ids and resolved_candidate is not None:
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
    """Detect pasted DM without speaker headers that contains 2nd-person pronouns (ZH/EN/JA) and no @mention."""
    if not text or len(text) > 300:
        return False
    if "@" in text:
        return False
    if _EXPLICIT_HEADER_PATTERN.search(text):
        return False
    return bool(_SECOND_PERSON_PATTERN.search(text))


resolve_member_candidate = _resolve_member_candidate
