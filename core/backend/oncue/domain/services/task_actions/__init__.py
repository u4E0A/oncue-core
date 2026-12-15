"""Dispatch only after permission, scope and state checks in TaskService."""

from collections.abc import Callable

from oncue.domain.models import TaskAction
from oncue.domain.services.task_actions import assignment, cancellation, completion, scheduling, slots
from oncue.domain.services.task_actions.context import ActionContext

ACTION_HANDLERS: dict[TaskAction, Callable[[ActionContext], None]] = {
    TaskAction.ACCEPT: assignment.accept,
    TaskAction.HANDOFF: assignment.handoff,
    TaskAction.DECLINE: assignment.decline,
    TaskAction.COMPLETE: completion.complete,
    TaskAction.UNDO_COMPLETE: completion.undo_complete,
    TaskAction.COMPLETE_AND_RELAY: completion.complete_and_relay,
    TaskAction.REQUEST_RESCHEDULE: scheduling.request_reschedule,
    TaskAction.TOGGLE_RIGIDITY: scheduling.toggle_rigidity,
    TaskAction.CANCEL: cancellation.cancel,
    TaskAction.ACK_CANCEL: cancellation.ack_cancel,
    TaskAction.FILL_SLOT: slots.fill_slot,
    TaskAction.REQUEST_SLOT_FILL: slots.request_slot_fill,
}
