"""Scopes, memberships, invitations (invite_id lifecycle), and links between scopes."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any, Literal, cast

from oncue.domain.errors import VersionConflictError
from oncue.domain.i18n import t
from oncue.domain.models import (
    InviteKind,
    InviteStatus,
    MemberStatus,
    Scope,
    ScopeGovernanceMode,
    ScopeGovernancePolicy,
    ScopeInvite,
    ScopeLink,
    ScopeMember,
    ScopeTier,
    WorkPreset,
)
from oncue.infra.sql.dialect import RowMapping
from oncue.infra.sql.repositories.base import SQLRepository, row_get
from oncue.infra.sql.repositories.mapping import decode_datetime, decode_required_datetime, encode_datetime


class SQLScopeRepository(SQLRepository):
    def get_scope(self, scope_id: str) -> Scope | None:
        row = self._conn.execute("SELECT * FROM scopes WHERE scope_id = ?", (scope_id,)).fetchone()
        return self._to_scope(row) if row else None

    def lock_scope(self, scope_id: str) -> None:
        self._begin_write()
        suffix = self._dialect.lock_row_suffix()
        self._conn.execute(f"SELECT scope_id FROM scopes WHERE scope_id = ?{suffix}", (scope_id,)).fetchone()

    def save_scope(self, scope: Scope, *, expected_version: int | None = None) -> None:
        self._begin_write()
        if expected_version is not None:
            cur = self._conn.execute(
                """
                UPDATE scopes
                SET parent_scope_id = ?, organization_id = ?, name = ?, accent_color = ?,
                    liaison_user_id = ?, default_work_preset = ?, default_work_start_min = ?,
                    default_work_end_min = ?, governance_mode = ?, allow_subordinate_direct_decline = ?,
                    allow_member_assign_others = ?, allow_subordinate_cancel_superior_task = ?,
                    version = ?, extensions_json = ?
                WHERE scope_id = ? AND version = ?
                """,
                (
                    scope.parent_scope_id,
                    scope.organization_id,
                    scope.name,
                    scope.accent_color,
                    scope.liaison_user_id,
                    scope.default_work_preset.value,
                    scope.default_work_start_min,
                    scope.default_work_end_min,
                    scope.governance.mode,
                    1 if scope.governance.allow_subordinate_direct_decline else 0,
                    1 if scope.governance.allow_member_assign_others else 0,
                    1 if scope.governance.allow_subordinate_cancel_superior_task else 0,
                    scope.version,
                    json.dumps(scope.extensions, ensure_ascii=False),
                    scope.scope_id,
                    expected_version,
                ),
            )
            if cur.rowcount == 0:
                raise VersionConflictError(t("error.version_conflict"))
            return
        self._upsert_row(
            "scopes",
            {
                "scope_id": scope.scope_id,
                "parent_scope_id": scope.parent_scope_id,
                "organization_id": scope.organization_id,
                "name": scope.name,
                "accent_color": scope.accent_color,
                "liaison_user_id": scope.liaison_user_id,
                "default_work_preset": scope.default_work_preset.value,
                "default_work_start_min": scope.default_work_start_min,
                "default_work_end_min": scope.default_work_end_min,
                "governance_mode": scope.governance.mode,
                "allow_subordinate_direct_decline": 1 if scope.governance.allow_subordinate_direct_decline else 0,
                "allow_member_assign_others": 1 if scope.governance.allow_member_assign_others else 0,
                "allow_subordinate_cancel_superior_task": (
                    1 if scope.governance.allow_subordinate_cancel_superior_task else 0
                ),
                "version": scope.version,
                "extensions_json": json.dumps(scope.extensions, ensure_ascii=False),
                "created_at": encode_datetime(scope.created_at) or "",
            },
            ("scope_id",),
            exclude_update=("created_at",),
        )

    def list_scopes_for_user(self, user_id: str) -> list[Scope]:
        rows = self._conn.execute(
            """
            SELECT s.* FROM scopes s
            JOIN scope_members m ON s.scope_id = m.scope_id
            WHERE m.user_id = ?
            ORDER BY s.created_at
            """,
            (user_id,),
        ).fetchall()
        return [self._to_scope(r) for r in rows]

    def list_scopes_for_organization(self, org_id: str) -> list[Scope]:
        rows = self._conn.execute(
            "SELECT * FROM scopes WHERE organization_id = ? ORDER BY created_at ASC",
            (org_id,),
        ).fetchall()
        return [self._to_scope(r) for r in rows]

    def list_all_scopes(self) -> list[Scope]:
        rows = self._conn.execute("SELECT * FROM scopes ORDER BY created_at").fetchall()
        return [self._to_scope(r) for r in rows]

    def get_member(self, scope_id: str, user_id: str) -> ScopeMember | None:
        row = self._conn.execute(
            """
            SELECT sm.*, u.username AS username
            FROM scope_members sm
            LEFT JOIN users u ON u.user_id = sm.user_id
            WHERE sm.scope_id = ? AND sm.user_id = ?
            """,
            (scope_id, user_id),
        ).fetchone()
        return self._to_member(row) if row else None

    def list_members(self, scope_id: str) -> list[ScopeMember]:
        rows = self._conn.execute(
            """
            SELECT sm.*, u.username AS username
            FROM scope_members sm
            LEFT JOIN users u ON u.user_id = sm.user_id
            WHERE sm.scope_id = ?
            ORDER BY sm.display_name
            """,
            (scope_id,),
        ).fetchall()
        return [self._to_member(r) for r in rows]

    def max_member_count_for_owned_scopes(self, user_id: str) -> int:
        row = self._conn.execute(
            """
            SELECT COALESCE(MAX(cnt), 0) AS max_cnt
            FROM (
                SELECT m.scope_id, COUNT(*) AS cnt
                FROM scope_members m
                JOIN scopes s ON s.scope_id = m.scope_id
                WHERE s.scope_id NOT LIKE 'personal/%'
                  AND s.organization_id IS NULL
                  AND (
                      s.liaison_user_id = ?
                      OR EXISTS (
                          SELECT 1 FROM scope_members om
                          WHERE om.scope_id = s.scope_id AND om.user_id = ? AND om.role = 'OWNER'
                      )
                  )
                GROUP BY m.scope_id
            ) owned_counts
            """,
            (user_id, user_id),
        ).fetchone()
        return int(row["max_cnt"]) if row and row["max_cnt"] is not None else 0

    def max_member_count_for_organization(self, org_id: str) -> int:
        row = self._conn.execute(
            """
            SELECT COALESCE(MAX(cnt), 0) AS max_cnt
            FROM (
                SELECT m.scope_id, COUNT(*) AS cnt
                FROM scope_members m
                JOIN scopes s ON s.scope_id = m.scope_id
                WHERE s.organization_id = ?
                GROUP BY m.scope_id
            ) org_scope_counts
            """,
            (org_id,),
        ).fetchone()
        return int(row["max_cnt"]) if row and row["max_cnt"] is not None else 0

    def share_non_personal_scope(self, user_a: str, user_b: str) -> bool:
        row = self._conn.execute(
            """
            SELECT 1 FROM scope_members m1
            JOIN scope_members m2 ON m1.scope_id = m2.scope_id
            WHERE m1.user_id = ? AND m2.user_id = ?
              AND m1.status = 'ACTIVE' AND m2.status = 'ACTIVE'
              AND m1.scope_id NOT LIKE 'personal/%'
            LIMIT 1
            """,
            (user_a, user_b),
        ).fetchone()
        return row is not None

    def shared_peer_user_ids(self, user_id: str) -> set[str]:
        rows = self._conn.execute(
            """
            SELECT DISTINCT m2.user_id
            FROM scope_members m1
            JOIN scope_members m2 ON m1.scope_id = m2.scope_id
            WHERE m1.user_id = ?
              AND m1.status = 'ACTIVE' AND m2.status = 'ACTIVE'
              AND m1.scope_id NOT LIKE 'personal/%'
            """,
            (user_id,),
        ).fetchall()
        return {str(r["user_id"]) for r in rows}

    def save_member(self, member: ScopeMember) -> None:
        self._begin_write()
        sql = self._dialect.upsert_sql(
            "scope_members",
            ("scope_id", "user_id", "display_name", "unique_aliases_json", "status", "role"),
            ("scope_id", "user_id"),
            ("display_name", "unique_aliases_json", "status", "role"),
        )
        self._conn.execute(
            sql,
            (
                member.scope_id,
                member.user_id,
                member.display_name,
                json.dumps(member.unique_aliases, ensure_ascii=False),
                member.status.value,
                member.role,
            ),
        )

    def update_active_member_display_name(self, user_id: str, display_name: str) -> None:
        self._begin_write()
        self._conn.execute(
            "UPDATE scope_members SET display_name = ? WHERE user_id = ? AND status = 'ACTIVE'",
            (display_name, user_id),
        )

    def delete_member(self, scope_id: str, user_id: str) -> bool:
        self._begin_write()
        cur = self._conn.execute(
            "DELETE FROM scope_members WHERE scope_id = ? AND user_id = ?",
            (scope_id, user_id),
        )
        return cur.rowcount > 0

    def save_invite(self, invite: ScopeInvite) -> None:
        self._begin_write()
        now_iso = datetime.now(UTC).isoformat()
        self._upsert_row(
            "scope_invites",
            {
                "invite_id": invite.invite_id,
                "invite_kind": invite.invite_kind,
                "invite_code_hash": invite.invite_code_hash,
                "scope_id": invite.scope_id,
                "created_by": invite.created_by,
                "target_user_id": invite.target_user_id,
                "bound_user_id": invite.bound_user_id,
                "shadow_user_id": invite.shadow_user_id,
                "unique_aliases_json": json.dumps(invite.unique_aliases, ensure_ascii=False),
                "status": invite.status,
                "expires_at": invite.expires_at.isoformat(),
                "accepted_by_user_id": invite.accepted_by_user_id,
                "accepted_at": encode_datetime(invite.accepted_at),
                "decided_by": invite.decided_by,
                "decided_at": encode_datetime(invite.decided_at),
                "revoked_by": invite.revoked_by,
                "revoked_at": encode_datetime(invite.revoked_at),
                "created_at": encode_datetime(invite.created_at) or now_iso,
            },
            ("invite_id",),
            exclude_update=("created_at", "scope_id", "invite_kind"),
        )

    def get_invite(self, invite_code_hash: str) -> ScopeInvite | None:
        row = self._conn.execute(
            "SELECT * FROM scope_invites WHERE invite_code_hash = ?", (invite_code_hash,)
        ).fetchone()
        return self._to_invite(row) if row else None

    def get_invite_by_id(self, invite_id: str) -> ScopeInvite | None:
        row = self._conn.execute(
            "SELECT * FROM scope_invites WHERE invite_id = ?", (invite_id,)
        ).fetchone()
        return self._to_invite(row) if row else None

    def find_pending_targeted_invite(self, scope_id: str, target_user_id: str) -> ScopeInvite | None:
        row = self._conn.execute(
            """
            SELECT * FROM scope_invites
            WHERE scope_id = ? AND invite_kind = 'targeted'
              AND target_user_id = ? AND status = 'pending'
            ORDER BY created_at DESC LIMIT 1
            """,
            (scope_id, target_user_id),
        ).fetchone()
        return self._to_invite(row) if row else None

    def list_invites_for_scope(
        self,
        scope_id: str,
        *,
        status: InviteStatus | None = None,
    ) -> list[ScopeInvite]:
        clause = "AND status = ?" if status else ""
        params: tuple[Any, ...] = (scope_id, status) if status else (scope_id,)
        rows = self._conn.execute(
            f"SELECT * FROM scope_invites WHERE scope_id = ? {clause} ORDER BY created_at DESC",
            params,
        ).fetchall()
        return [self._to_invite(r) for r in rows]

    def list_targeted_invites_for_user(
        self,
        target_user_id: str,
        *,
        status: InviteStatus | None = None,
    ) -> list[ScopeInvite]:
        clause = "AND status = ?" if status else ""
        params: tuple[Any, ...] = (
            (target_user_id, target_user_id, status)
            if status
            else (target_user_id, target_user_id)
        )
        rows = self._conn.execute(
            f"""
            SELECT * FROM scope_invites
            WHERE ((invite_kind = 'targeted' AND target_user_id = ?)
                OR (invite_kind = 'link' AND bound_user_id = ?)) {clause}
            ORDER BY created_at DESC
            """,
            params,
        ).fetchall()
        return [self._to_invite(r) for r in rows]

    def revoke_pending_invites_for_scope(
        self,
        scope_id: str,
        *,
        revoked_by: str,
        revoked_at: datetime,
        keep_before: datetime | None = None,
    ) -> int:
        self._begin_write()
        now_iso = revoked_at.isoformat()
        if keep_before is not None:
            cur = self._conn.execute(
                """
                UPDATE scope_invites
                SET status = 'revoked', revoked_by = ?, revoked_at = ?, decided_by = ?, decided_at = ?
                WHERE scope_id = ? AND status = 'pending' AND created_at < ?
                """,
                (revoked_by, now_iso, revoked_by, now_iso, scope_id, keep_before.isoformat()),
            )
        else:
            cur = self._conn.execute(
                """
                UPDATE scope_invites
                SET status = 'revoked', revoked_by = ?, revoked_at = ?, decided_by = ?, decided_at = ?
                WHERE scope_id = ? AND status = 'pending'
                """,
                (revoked_by, now_iso, revoked_by, now_iso, scope_id),
            )
        return int(cur.rowcount)

    def revoke_pending_invites_for_scope_user(
        self,
        scope_id: str,
        target_user_id: str,
        *,
        revoked_by: str,
        revoked_at: datetime,
    ) -> int:
        self._begin_write()
        now_iso = revoked_at.isoformat()
        cur = self._conn.execute(
            """
            UPDATE scope_invites
            SET status = 'revoked', revoked_by = ?, revoked_at = ?, decided_by = ?, decided_at = ?
            WHERE scope_id = ?
              AND ((invite_kind = 'targeted' AND target_user_id = ?)
                OR (invite_kind = 'link' AND bound_user_id = ?))
              AND status = 'pending'
            """,
            (revoked_by, now_iso, revoked_by, now_iso, scope_id, target_user_id, target_user_id),
        )
        return int(cur.rowcount)

    def save_link(self, link: ScopeLink) -> None:
        self._begin_write()
        sql = self._dialect.upsert_sql(
            "scope_links",
            ("source_scope_id", "target_scope_id", "tier"),
            ("source_scope_id", "target_scope_id"),
            ("tier",),
        )
        self._conn.execute(sql, (link.source_scope_id, link.target_scope_id, link.tier.value))

    def delete_link(self, source_scope_id: str, target_scope_id: str) -> bool:
        self._begin_write()
        cur = self._conn.execute(
            "DELETE FROM scope_links WHERE source_scope_id = ? AND target_scope_id = ?",
            (source_scope_id, target_scope_id),
        )
        return cur.rowcount > 0

    def list_links(self, scope_id: str) -> list[ScopeLink]:
        rows = self._conn.execute(
            "SELECT * FROM scope_links WHERE source_scope_id = ? OR target_scope_id = ?",
            (scope_id, scope_id),
        ).fetchall()
        return [
            ScopeLink(
                source_scope_id=str(r["source_scope_id"]),
                target_scope_id=str(r["target_scope_id"]),
                tier=ScopeTier(r["tier"]),
            )
            for r in rows
        ]

    def get_link(self, scope_a: str, scope_b: str) -> ScopeLink | None:
        row = self._conn.execute(
            """
            SELECT * FROM scope_links
            WHERE (source_scope_id = ? AND target_scope_id = ?)
               OR (source_scope_id = ? AND target_scope_id = ?)
            LIMIT 1
            """,
            (scope_a, scope_b, scope_b, scope_a),
        ).fetchone()
        if not row:
            return None
        return ScopeLink(
            source_scope_id=str(row["source_scope_id"]),
            target_scope_id=str(row["target_scope_id"]),
            tier=ScopeTier(row["tier"]),
        )

    @staticmethod
    def _to_scope(row: RowMapping) -> Scope:
        keys = set(row.keys())
        gov_mode_raw = str(row_get(row, keys, "governance_mode", "FLAT"))
        gov_mode: ScopeGovernanceMode = "HIERARCHICAL" if gov_mode_raw == "HIERARCHICAL" else "FLAT"
        org_raw = row_get(row, keys, "organization_id")
        governance = ScopeGovernancePolicy(
            mode=gov_mode,
            allow_subordinate_direct_decline=bool(row_get(row, keys, "allow_subordinate_direct_decline", True)),
            allow_member_assign_others=bool(row_get(row, keys, "allow_member_assign_others", True)),
            allow_subordinate_cancel_superior_task=bool(
                row_get(row, keys, "allow_subordinate_cancel_superior_task", True)
            ),
        )
        return Scope(
            scope_id=str(row["scope_id"]),
            name=str(row["name"]),
            parent_scope_id=str(row["parent_scope_id"]) if row["parent_scope_id"] is not None else None,
            liaison_user_id=str(row["liaison_user_id"]),
            accent_color=str(row["accent_color"]),
            default_work_preset=WorkPreset(row["default_work_preset"]),
            default_work_start_min=int(row["default_work_start_min"]),
            default_work_end_min=int(row["default_work_end_min"]),
            version=int(row["version"]),
            extensions=json.loads(row["extensions_json"]),
            created_at=decode_datetime(row["created_at"]),
            governance=governance,
            organization_id=str(org_raw) if org_raw is not None else None,
        )

    @staticmethod
    def _to_member(row: RowMapping) -> ScopeMember:
        role_raw = row["role"]
        role_val: Literal["OWNER", "ADMIN", "MEMBER"] = (
            "OWNER" if role_raw == "OWNER" else ("ADMIN" if role_raw == "ADMIN" else "MEMBER")
        )
        keys = set(row.keys())
        raw_username = row_get(row, keys, "username")
        return ScopeMember(
            scope_id=str(row["scope_id"]),
            user_id=str(row["user_id"]),
            display_name=str(row["display_name"]),
            unique_aliases=json.loads(row["unique_aliases_json"]),
            status=MemberStatus(row["status"]),
            role=role_val,
            username=str(raw_username) if raw_username is not None else None,
        )

    @staticmethod
    def _to_invite(row: RowMapping) -> ScopeInvite:
        keys = set(row.keys())
        raw_kind = str(row_get(row, keys, "invite_kind", "link") or "link")
        kind: InviteKind = "targeted" if raw_kind == "targeted" else "link"
        raw_status = str(row_get(row, keys, "status", "pending") or "pending")
        aliases_raw = row_get(row, keys, "unique_aliases_json", "[]")
        return ScopeInvite(
            invite_id=str(row["invite_id"]),
            scope_id=str(row["scope_id"]),
            created_by=str(row["created_by"]),
            expires_at=decode_required_datetime(row["expires_at"]),
            invite_kind=kind,
            invite_code_hash=(
                str(row["invite_code_hash"]) if row["invite_code_hash"] is not None else None
            ),
            target_user_id=(
                str(row_get(row, keys, "target_user_id"))
                if row_get(row, keys, "target_user_id") is not None
                else None
            ),
            bound_user_id=(
                str(row_get(row, keys, "bound_user_id"))
                if row_get(row, keys, "bound_user_id") is not None
                else None
            ),
            shadow_user_id=(
                str(row["shadow_user_id"]) if row["shadow_user_id"] is not None else None
            ),
            unique_aliases=json.loads(str(aliases_raw or "[]")),
            status=cast(InviteStatus, raw_status),
            accepted_by_user_id=(
                str(row["accepted_by_user_id"]) if row["accepted_by_user_id"] is not None else None
            ),
            accepted_at=decode_datetime(row["accepted_at"]),
            decided_by=(
                str(row_get(row, keys, "decided_by")) if row_get(row, keys, "decided_by") is not None else None
            ),
            decided_at=decode_datetime(row_get(row, keys, "decided_at")),
            revoked_by=(
                str(row_get(row, keys, "revoked_by")) if row_get(row, keys, "revoked_by") is not None else None
            ),
            revoked_at=decode_datetime(row_get(row, keys, "revoked_at")),
            created_at=decode_datetime(row_get(row, keys, "created_at")),
        )
