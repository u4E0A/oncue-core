"""Scopes, memberships, invitations and links between scopes."""

from __future__ import annotations

import json
from datetime import datetime
from typing import Literal

from oncue.domain.models import (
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
from oncue.infra.sql.repositories.base import SQLRepository
from oncue.infra.sql.repositories.mapping import decode_datetime, encode_datetime


class SQLScopeRepository(SQLRepository):
    def get_scope(self, scope_id: str) -> Scope | None:
        row = self._conn.execute("SELECT * FROM scopes WHERE scope_id = ?", (scope_id,)).fetchone()
        return self._to_scope(row) if row else None

    def lock_scope(self, scope_id: str) -> None:
        self._begin_write()
        suffix = self._dialect.lock_row_suffix()
        self._conn.execute(f"SELECT scope_id FROM scopes WHERE scope_id = ?{suffix}", (scope_id,)).fetchone()

    def save_scope(self, scope: Scope) -> None:
        self._begin_write()
        sql = self._dialect.upsert_sql(
            "scopes",
            (
                "scope_id",
                "parent_scope_id",
                "name",
                "accent_color",
                "liaison_user_id",
                "default_work_preset",
                "default_work_start_min",
                "default_work_end_min",
                "governance_mode",
                "allow_subordinate_direct_decline",
                "allow_member_assign_others",
                "allow_subordinate_cancel_superior_task",
                "version",
                "extensions_json",
                "created_at",
            ),
            ("scope_id",),
            (
                "parent_scope_id",
                "name",
                "accent_color",
                "liaison_user_id",
                "default_work_preset",
                "default_work_start_min",
                "default_work_end_min",
                "governance_mode",
                "allow_subordinate_direct_decline",
                "allow_member_assign_others",
                "allow_subordinate_cancel_superior_task",
                "version",
                "extensions_json",
            ),
        )
        self._conn.execute(
            sql,
            (
                scope.scope_id,
                scope.parent_scope_id,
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
                encode_datetime(scope.created_at) or "",
            ),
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
        sql = self._dialect.upsert_sql(
            "scope_invites",
            (
                "invite_code_hash",
                "scope_id",
                "created_by",
                "shadow_user_id",
                "expires_at",
                "accepted_by_user_id",
                "accepted_at",
            ),
            ("invite_code_hash",),
            ("accepted_by_user_id", "accepted_at"),
        )
        self._conn.execute(
            sql,
            (
                invite.invite_code_hash,
                invite.scope_id,
                invite.created_by,
                invite.shadow_user_id,
                invite.expires_at.isoformat(),
                invite.accepted_by_user_id,
                encode_datetime(invite.accepted_at),
            ),
        )

    def get_invite(self, invite_code_hash: str) -> ScopeInvite | None:
        row = self._conn.execute(
            "SELECT * FROM scope_invites WHERE invite_code_hash = ?", (invite_code_hash,)
        ).fetchone()
        if not row:
            return None
        return ScopeInvite(
            invite_code_hash=str(row["invite_code_hash"]),
            scope_id=str(row["scope_id"]),
            created_by=str(row["created_by"]),
            shadow_user_id=str(row["shadow_user_id"]) if row["shadow_user_id"] is not None else None,
            expires_at=datetime.fromisoformat(str(row["expires_at"])),
            accepted_by_user_id=(str(row["accepted_by_user_id"]) if row["accepted_by_user_id"] is not None else None),
            accepted_at=decode_datetime(row["accepted_at"]),
        )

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
        gov_mode_raw = str(row["governance_mode"]) if "governance_mode" in keys else "FLAT"
        gov_mode: ScopeGovernanceMode = "HIERARCHICAL" if gov_mode_raw == "HIERARCHICAL" else "FLAT"
        governance = ScopeGovernancePolicy(
            mode=gov_mode,
            allow_subordinate_direct_decline=bool(row["allow_subordinate_direct_decline"])
            if "allow_subordinate_direct_decline" in keys
            else True,
            allow_member_assign_others=bool(row["allow_member_assign_others"])
            if "allow_member_assign_others" in keys
            else True,
            allow_subordinate_cancel_superior_task=bool(row["allow_subordinate_cancel_superior_task"])
            if "allow_subordinate_cancel_superior_task" in keys
            else True,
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
        )

    @staticmethod
    def _to_member(row: RowMapping) -> ScopeMember:
        role_raw = row["role"]
        role_val: Literal["OWNER", "ADMIN", "MEMBER"] = (
            "OWNER" if role_raw == "OWNER" else ("ADMIN" if role_raw == "ADMIN" else "MEMBER")
        )
        keys = set(row.keys())
        return ScopeMember(
            scope_id=str(row["scope_id"]),
            user_id=str(row["user_id"]),
            display_name=str(row["display_name"]),
            unique_aliases=json.loads(row["unique_aliases_json"]),
            status=MemberStatus(row["status"]),
            role=role_val,
            username=(str(row["username"]) if row["username"] is not None else None) if "username" in keys else None,
        )
