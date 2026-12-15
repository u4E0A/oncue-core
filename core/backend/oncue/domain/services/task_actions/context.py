"""State for a single action within the transaction owned by TaskService."""

from dataclasses import dataclass, field
from datetime import datetime
from typing import Any

from oncue.domain.models import DomainEvent, Principal, TaskCard, TaskState
from oncue.domain.ports import Clock, IdGenerator, UnitOfWork
from oncue.domain.rules.state_machine import validate_task_invariants
from oncue.domain.services.common import emit_domain_event
from oncue.domain.services.task_support import event_targets, sync_time_block


@dataclass(slots=True, kw_only=True)
class ActionContext:
    uow: UnitOfWork
    task: TaskCard
    principal: Principal
    data: dict[str, Any]
    now: datetime
    clock: Clock
    id_gen: IdGenerator
    expected_version: int
    previous_state: TaskState
    events: list[DomainEvent] = field(default_factory=list)
    extra_result: dict[str, Any] = field(default_factory=dict)

    def save(self, *, validate: bool = False, sync_calendar: bool = True) -> None:
        self.task.version += 1
        self.task.updated_at = self.now
        if validate:
            validate_task_invariants(self.task)
        self.uow.tasks.update_task(self.task, expected_version=self.expected_version)
        if sync_calendar:
            sync_time_block(self.uow, self.task)

    def emit(self, event_type: str, payload: dict[str, Any], *, targets: tuple[str, ...] | None = None) -> None:
        self.events.append(
            emit_domain_event(
                self.uow,
                self.id_gen,
                self.clock,
                event_type=event_type,
                scope_id=self.task.scope_id,
                actor_id=self.principal.user_id,
                target_user_ids=event_targets(self.task) if targets is None else targets,
                payload=payload,
            )
        )
