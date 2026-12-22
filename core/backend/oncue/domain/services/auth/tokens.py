"""Session enumeration/revocation and PAT/Bot API token workflows."""

from __future__ import annotations

from datetime import timedelta
from typing import Literal

from oncue.domain.errors import NotFoundError, UnauthorizedError, ValidationError
from oncue.domain.i18n import t
from oncue.domain.models import ApiToken, Principal
from oncue.domain.ports import Clock, IdGenerator, UoWFactory
from oncue.domain.services.auth.credentials import ALL_USER_PERMISSIONS, revoke_user_sessions_in_uow
from oncue.domain.services.common import generate_raw_token, hash_token_sha256
from oncue.domain.services.types import SessionSummaryDict


class AuthTokensMixin:
    """Session and API token management methods mixed into AuthService."""

    _uow_factory: UoWFactory
    _clock: Clock
    _id_gen: IdGenerator

    def list_sessions(
        self,
        user_id: str,
        *,
        current_session_id: str | None = None,
    ) -> list[SessionSummaryDict]:
        now = self._clock.now()
        with self._uow_factory() as uow:
            rows = uow.users.list_sessions(user_id, now)
            return [
                {
                    "session_id": s.session_id,
                    "created_at": s.created_at.isoformat(),
                    "expires_at": s.expires_at.isoformat(),
                    "is_current": current_session_id is not None and s.session_id == current_session_id,
                }
                for s in rows
            ]

    def revoke_session(self, user_id: str, session_id: str) -> None:
        with self._uow_factory() as uow:
            ok = uow.users.delete_session_by_id(session_id, user_id)
            if not ok:
                raise NotFoundError(t("auth.session_not_found"))
            uow.commit()

    def logout_all(self, user_id: str, *, keep_session_id: str | None = None) -> int:
        with self._uow_factory() as uow:
            count = revoke_user_sessions_in_uow(uow, user_id, keep_session_id=keep_session_id)
            uow.commit()
            return count

    def create_api_token(
        self,
        principal: Principal,
        *,
        token_type: Literal["pat", "bot"],
        name: str,
        permissions: set[str],
        allowed_scope_ids: set[str] | None = None,
        expires_days: int | None = None,
    ) -> tuple[ApiToken, str]:
        if principal.user_id is None:
            raise UnauthorizedError(t("auth.token_create_real_user"))
        if token_type == "bot" and not allowed_scope_ids:
            raise ValidationError(t("auth.bot_token_scope_required"))
        if token_type == "bot" and allowed_scope_ids:
            for sid in allowed_scope_ids:
                if sid.startswith("personal/"):
                    raise ValidationError(t("auth.bot_token_no_personal"))

        invalid_perms = permissions - ALL_USER_PERMISSIONS
        if invalid_perms:
            raise ValidationError(t("auth.token_invalid_perms", perms=sorted(invalid_perms)))

        now = self._clock.now()
        raw_token = generate_raw_token("oc_pat_" if token_type == "pat" else "oc_bot_")
        tok = ApiToken(
            token_id=self._id_gen.new_id("tok"),
            token_type=token_type,
            user_id=principal.user_id,
            name=name.strip() or f"{token_type}-token",
            token_prefix=raw_token[:12],
            token_hash=hash_token_sha256(raw_token),
            permissions=frozenset(permissions),
            allowed_scope_ids=frozenset(allowed_scope_ids) if allowed_scope_ids else None,
            created_at=now,
            expires_at=now + timedelta(days=expires_days) if expires_days else None,
        )
        with self._uow_factory() as uow:
            uow.tokens.create(tok)
            uow.commit()
        return tok, raw_token

    def list_tokens(self, user_id: str) -> list[ApiToken]:
        with self._uow_factory() as uow:
            return uow.tokens.list_for_user(user_id)

    def revoke_token(self, token_id: str, owner_user_id: str) -> None:
        with self._uow_factory() as uow:
            ok = uow.tokens.revoke(token_id, owner_user_id, self._clock.now())
            if not ok:
                raise NotFoundError(t("auth.token_not_found"))
            uow.commit()
