"""Deterministic 4-scenario perspective alignment rules (zero LLM guessing)."""

from __future__ import annotations

import re

from oncue.domain.models import PerspectiveMeta, ScopeMember

_EXPLICIT_HEADER_PATTERN = re.compile(
    r"(^|\n)\s*([\w\u4e00-\u9fff]{1,20})\s*(\d{1,2}:\d{2})?\s*[:：]",
    re.MULTILINE,
)
_SECOND_PERSON_PATTERN = re.compile(r"(你|你们)")
_FIRST_PERSON_PATTERN = re.compile(r"(我|咱|咱们)")


def resolve_deterministic_assignee(
    *,
    text: str,
    candidate_assignee: str | None,
    perspective: PerspectiveMeta,
    scope_members: list[ScopeMember],
    is_personal_scope: bool,
) -> str:
    """Apply the 4-scenario hard matrix to resolve final assignee_id."""
    if is_personal_scope:
        return perspective.speaker_id

    allowed_ids = {m.user_id for m in scope_members}

    # Check explicit @mention in raw text matched against unique names/aliases
    mentioned = _match_explicit_mention(text, scope_members)
    if mentioned == "AMBIGUOUS":
        return "UNASSIGNED"
    if mentioned is not None:
        return mentioned

    if perspective.input_mode == "self_composer":
        # Scenario 1: "我" or subjectless imperative => speaker; "你..." without @ => UNASSIGNED
        if _SECOND_PERSON_PATTERN.search(text):
            return "UNASSIGNED"
        if candidate_assignee in allowed_ids:
            named_member = next((m for m in scope_members if m.user_id == candidate_assignee), None)
            if named_member and any(name in text for name in [named_member.display_name, *named_member.unique_aliases]):
                return candidate_assignee
        return perspective.speaker_id

    if perspective.input_mode == "im_dm":
        # Scenario 2: Hard UID mapping ("我" -> speaker, "你" -> addressee)
        if _SECOND_PERSON_PATTERN.search(text) and perspective.addressee_id in allowed_ids:
            return perspective.addressee_id
        if _FIRST_PERSON_PATTERN.search(text) and perspective.speaker_id in allowed_ids:
            return perspective.speaker_id
        if candidate_assignee in allowed_ids:
            return candidate_assignee
        return "UNASSIGNED"

    if perspective.input_mode == "pasted_dm_to_me":
        # Scenario 3a: Pasted DM sent to me ("你" = speaker/Me)
        if _SECOND_PERSON_PATTERN.search(text):
            return perspective.speaker_id
        if candidate_assignee in allowed_ids:
            return candidate_assignee
        return "UNASSIGNED"

    if perspective.input_mode == "pasted_dm_from_me":
        # Scenario 3b: Pasted DM sent by me ("你" = selected addressee)
        if _SECOND_PERSON_PATTERN.search(text):
            if perspective.addressee_id and perspective.addressee_id in allowed_ids:
                return perspective.addressee_id
            return "UNASSIGNED"
        if _FIRST_PERSON_PATTERN.search(text):
            return perspective.speaker_id
        if candidate_assignee in allowed_ids:
            return candidate_assignee
        return "UNASSIGNED"

    # Scenario 4: group_chat / meeting notes -> only whitelist user_id or UNASSIGNED
    if candidate_assignee in allowed_ids:
        return candidate_assignee
    return "UNASSIGNED"


def _match_explicit_mention(text: str, members: list[ScopeMember]) -> str | None:
    hits: set[str] = set()
    for match in re.finditer(r"@([^\s@，。,.:：;；!！?？]+)", text):
        token = match.group(1).strip().lower()
        for m in members:
            names = [m.display_name.lower(), *(a.lower() for a in m.unique_aliases)]
            if token in names:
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
