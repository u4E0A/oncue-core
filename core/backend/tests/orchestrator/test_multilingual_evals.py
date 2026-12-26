"""Multilingual golden eval suite (offline contract validation + @pytest.mark.live_llm Live DeepSeek runner)."""

from __future__ import annotations

import json
import os
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from oncue.domain.models import (
    MAX_TITLE_VISUAL_UNITS,
    MemberStatus,
    PerspectiveMeta,
    Principal,
    Rigidity,
    ScopeMember,
    TimeMode,
    WorkPreset,
)
from oncue.domain.rules.text_width import visual_width
from oncue.domain.services import (
    ALL_USER_PERMISSIONS,
    AuthService,
    FactService,
    RebalanceService,
    ScopeService,
    TaskService,
)
from oncue.infra.config import Settings
from oncue.infra.event_bus import HybridEventBus
from oncue.infra.llm.openai_compatible import OpenAICompatibleLLMProvider
from oncue.infra.sqlite.checkpointer import ManagedSQLiteCheckpointer
from oncue.orchestrator.runner import GraphRunner
from tests.conftest import FixedClock

EVAL_CASES_PATH = Path(__file__).resolve().parents[1] / "evals" / "multilingual_cases.json"


def _load_cases() -> list[dict[str, Any]]:
    return json.loads(EVAL_CASES_PATH.read_text(encoding="utf-8"))


def _matches_predicate(
    draft: dict[str, Any],
    pred: dict[str, Any],
    key_to_uid: dict[str, str],
) -> bool:
    expected_assignee_key = pred.get("assignee_key")
    if expected_assignee_key is not None:
        expected_uid = "UNASSIGNED" if expected_assignee_key == "UNASSIGNED" else key_to_uid[expected_assignee_key]
        if draft.get("assignee_id") != expected_uid:
            return False

    if "time_mode" in pred and draft.get("time_mode") != pred["time_mode"]:
        return False

    if "datetime_prefixes" in pred:
        dt_str = str(draft.get("exact_datetime") or "")
        if not any(dt_str.startswith(pfx) for pfx in pred["datetime_prefixes"]):
            return False

    if "flex_window_end" in pred and draft.get("flex_window_end") != pred["flex_window_end"]:
        return False

    title = str(draft.get("title") or "")
    if pred.get("require_ascii"):
        ascii_chars = sum(1 for ch in title if ch.isascii())
        if not title or ascii_chars / len(title) < 0.7:
            return False
    return not (pred.get("require_non_ascii") and not any(not ch.isascii() for ch in title))


def _evaluate_case_output(
    case: dict[str, Any],
    rec: Any,
    key_to_uid: dict[str, str],
) -> list[str]:
    errors: list[str] = []
    exp = case["expected"]
    if rec.status != "WAITING_HUMAN":
        errors.append(f"expected WAITING_HUMAN, got {rec.status} ({rec.error_code}: {rec.error_detail})")
        return errors
    if rec.graph_name != exp["graph_name"]:
        errors.append(f"expected graph_name={exp['graph_name']}, got {rec.graph_name}")
    payload = rec.interrupt_payload or {}
    if payload.get("kind") != exp["interrupt_kind"]:
        errors.append(f"expected interrupt kind={exp['interrupt_kind']}, got {payload.get('kind')}")

    drafts: list[dict[str, Any]] = list(payload.get("drafts") or [])
    if len(drafts) < int(exp.get("min_tasks", 1)):
        errors.append(f"expected >= {exp['min_tasks']} tasks, got {len(drafts)}: {drafts}")

    for d in drafts:
        title = str(d.get("title") or "")
        if visual_width(title) > MAX_TITLE_VISUAL_UNITS:
            errors.append(f"title exceeds visual width 30: {title!r} ({visual_width(title)})")

    min_unassigned = exp.get("min_unassigned")
    if min_unassigned is not None:
        unassigned_cnt = sum(1 for d in drafts if d.get("assignee_id") == "UNASSIGNED")
        if unassigned_cnt < int(min_unassigned):
            errors.append(f"expected >= {min_unassigned} UNASSIGNED tasks, got {unassigned_cnt}")

    for idx, pred in enumerate(exp.get("required_matches", [])):
        if not any(_matches_predicate(d, pred, key_to_uid) for d in drafts):
            errors.append(f"predicate[{idx}] unmatched: {pred} in drafts={drafts}")

    forbid = exp.get("forbid_overlap")
    if forbid is not None:
        if payload.get("conflicts"):
            errors.append(f"expected zero unresolved conflicts, got {payload.get('conflicts')}")
        target_uid = key_to_uid[forbid["member"]]
        forbid_start = datetime.fromisoformat(forbid["start_iso"])
        forbid_end = datetime.fromisoformat(forbid["end_iso"])
        for d in drafts:
            if d.get("assignee_id") != target_uid or d.get("time_mode") != "EXACT" or not d.get("exact_datetime"):
                continue
            d_start = datetime.fromisoformat(str(d["exact_datetime"]))
            d_end = d_start + timedelta(minutes=int(d.get("duration_minutes") or 60))
            if d_start < forbid_end and d_end > forbid_start:
                errors.append(
                    f"draft {d['draft_id']} overlaps HARD_LOCK window: {d_start.isoformat()}..{d_end.isoformat()}"
                )

    return errors


def test_multilingual_eval_dataset_well_formed() -> None:
    cases = _load_cases()
    assert len(cases) == 10
    languages = {c["language"] for c in cases}
    assert {"zh", "en", "ja", "mixed"} <= languages
    ids = [c["id"] for c in cases]
    assert len(set(ids)) == len(cases)
    for c in cases:
        assert c["raw_text"].strip()
        assert c["members"]
        assert c["expected"]["required_matches"]


@pytest.mark.live_llm
@pytest.mark.asyncio
async def test_live_llm_multilingual_eval_suite(
    tmp_path: Path, fixed_clock: FixedClock, id_gen, hasher, cipher
) -> None:
    from oncue.infra.sqlite.factory import SQLiteStorageBackendFactory

    base_url = os.environ.get("ONCUE_TEST_LLM_BASE_URL", "")
    model = os.environ.get("ONCUE_TEST_LLM_MODEL", "")
    api_key = os.environ.get("ONCUE_TEST_LLM_API_KEY", "")
    if not base_url or not model:
        pytest.skip("ONCUE_TEST_LLM_BASE_URL / ONCUE_TEST_LLM_MODEL not configured")

    cases = _load_cases()
    results: list[tuple[str, list[str]]] = []

    for case in cases:
        case_dir = tmp_path / case["id"]
        case_dir.mkdir(parents=True, exist_ok=True)
        db_path = case_dir / "eval.db"
        factory = SQLiteStorageBackendFactory()
        factory.initialize(db_path=db_path)
        uow_factory = factory.create_uow_factory(db_path=db_path)

        auth = AuthService(uow_factory, fixed_clock, id_gen, hasher, cipher)
        scope_svc = ScopeService(uow_factory, fixed_clock, id_gen)
        task_svc = TaskService(uow_factory, fixed_clock, id_gen)
        fact_svc = FactService(uow_factory, fixed_clock, id_gen)
        reb_svc = RebalanceService(uow_factory, fixed_clock, id_gen)

        key_to_uid: dict[str, str] = {}
        principals: dict[str, Principal] = {}
        speaker_key = case["speaker"]

        for m in case["members"]:
            user, _ = auth.register_user(
                username=m["username"],
                display_name=m["display_name"],
                password="password123",
            )
            preset = WorkPreset(m["work_preset"])
            auth.update_preferences(user.user_id, work_preset=preset)
            key_to_uid[m["key"]] = user.user_id
            principals[m["key"]] = Principal("user", user.user_id, None, ALL_USER_PERMISSIONS)

        speaker_p = principals[speaker_key]
        scope = scope_svc.create_scope(speaker_p, name=f"eval_{case['id']}", scope_id=f"s_{case['id']}")
        for m in case["members"]:
            uid = key_to_uid[m["key"]]
            if m["key"] != speaker_key:
                _, inv = scope_svc.create_invite(speaker_p, scope.scope_id)
                scope_svc.accept_invite(principals[m["key"]], inv)
            if m.get("aliases"):
                with uow_factory() as uow:
                    uow.scopes.save_member(
                        ScopeMember(
                            scope.scope_id,
                            uid,
                            m["display_name"],
                            list(m["aliases"]),
                            MemberStatus.ACTIVE,
                            role="OWNER" if m["key"] == speaker_key else "MEMBER",
                            username=m["username"],
                        )
                    )
                    uow.commit()

        for hl in case.get("hard_locks", []):
            owner_key = hl["member"]
            with uow_factory() as uow:
                owner_user = uow.users.get_by_id(key_to_uid[owner_key])
            assert owner_user is not None
            task_svc.create_task(
                principals[owner_key],
                owner_user.personal_scope_id,
                title=hl["title"],
                due_at=datetime.fromisoformat(hl["start_iso"]),
                duration_minutes=int(hl["duration_minutes"]),
                time_mode=TimeMode.EXACT,
                rigidity=Rigidity.HARD_LOCK,
            )

        settings = Settings(
            data_dir=case_dir,
            llm_base_url=base_url,
            llm_model=model,
            llm_api_key=api_key,
        )
        provider = OpenAICompatibleLLMProvider(settings=settings, uow_factory=uow_factory, cipher=cipher)
        bus = HybridEventBus(uow_factory, fixed_clock, id_gen)
        ckpt = ManagedSQLiteCheckpointer(case_dir / "ckpt.db")
        saver = await ckpt.open()
        try:
            runner = GraphRunner(
                uow_factory=uow_factory,
                clock=fixed_clock,
                id_gen=id_gen,
                llm_factory=lambda _p, _s, p=provider: p,
                llm_configured_fn=lambda _p, _s: True,
                task_service=task_svc,
                fact_service=fact_svc,
                rebalance_service=reb_svc,
                event_bus=bus,
                checkpointer=saver,
            )
            addressee_uid = key_to_uid[case["addressee"]] if case.get("addressee") else None
            rec = await runner.start_ingest(
                speaker_p,
                scope.scope_id,
                raw_text=case["raw_text"],
                mode=case["mode"],
                perspective=PerspectiveMeta(key_to_uid[speaker_key], addressee_uid, case["input_mode"]),
            )
            errs = _evaluate_case_output(case, rec, key_to_uid)
            results.append((case["id"], errs))
            print(f"[EVAL] {case['id']} -> {'PASS' if not errs else 'FAIL: ' + '; '.join(errs)}")
        finally:
            await ckpt.close()

    passed = sum(1 for _, errs in results if not errs)
    total = len(results)
    print(f"[EVAL SUMMARY] {passed}/{total} cases passed")
    assert passed >= 9, f"Expected >= 9/10 multilingual eval pass, got {passed}/{total}: {results}"
