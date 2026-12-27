"""Lightweight organizations, memberships, invites, scope transfers, and audit logs."""

from __future__ import annotations

import json
from datetime import UTC, datetime
from typing import Any, Literal, cast

from oncue.domain.models import (
    InviteStatus,
    Organization,
    OrganizationAuditLog,
    OrganizationInvite,
    OrganizationMember,
    OrganizationScopeTransfer,
    OrgMemberStatus,
    OrgRole,
    OrgStatus,
    TransferKind,
    TransferStatus,
)
from oncue.infra.sql.dialect import RowMapping
from oncue.infra.sql.repositories.base import SQLRepository, row_get
from oncue.infra.sql.repositories.mapping import decode_datetime, decode_required_datetime, encode_datetime


class SQLOrganizationRepository(SQLRepository):
    def create(self, org: Organization) -> None:
        self._begin_write()
        now_iso = datetime.now(UTC).isoformat()
        self._conn.execute(
            """
            INSERT INTO organizations (
              org_id, name, slug, status, created_by, archived_at, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                org.org_id,
                org.name,
                org.slug,
                org.status,
                org.created_by,
                encode_datetime(org.archived_at),
                encode_datetime(org.created_at) or now_iso,
                encode_datetime(org.updated_at) or now_iso,
            ),
        )

    def get(self, org_id: str) -> Organization | None:
        row = self._conn.execute("SELECT * FROM organizations WHERE org_id = ?", (org_id,)).fetchone()
        return self._to_org(row) if row else None

    def get_by_slug(self, slug: str) -> Organization | None:
        row = self._conn.execute("SELECT * FROM organizations WHERE slug = ?", (slug,)).fetchone()
        return self._to_org(row) if row else None

    def lock_organization(self, org_id: str) -> None:
        self._begin_write()
        suffix = self._dialect.lock_row_suffix()
        self._conn.execute(f"SELECT org_id FROM organizations WHERE org_id = ?{suffix}", (org_id,)).fetchone()

    def save(self, org: Organization) -> None:
        self._begin_write()
        now_iso = datetime.now(UTC).isoformat()
        self._upsert_row(
            "organizations",
            {
                "org_id": org.org_id,
                "name": org.name,
                "slug": org.slug,
                "status": org.status,
                "created_by": org.created_by,
                "archived_at": encode_datetime(org.archived_at),
                "created_at": encode_datetime(org.created_at) or now_iso,
                "updated_at": encode_datetime(org.updated_at) or now_iso,
            },
            ("org_id",),
            exclude_update=("created_at", "created_by"),
        )

    def list_for_user(
        self,
        user_id: str,
        *,
        include_archived: bool = False,
    ) -> list[tuple[Organization, OrganizationMember]]:
        clause = "" if include_archived else "AND o.status = 'active'"
        rows = self._conn.execute(
            f"""
            SELECT o.*, m.user_id AS m_user_id, m.role AS m_role, m.status AS m_status,
                   m.joined_at AS m_joined_at, m.updated_at AS m_updated_at
            FROM organization_members m
            JOIN organizations o ON o.org_id = m.org_id
            WHERE m.user_id = ? {clause}
            ORDER BY o.created_at ASC
            """,
            (user_id,),
        ).fetchall()
        out: list[tuple[Organization, OrganizationMember]] = []
        for r in rows:
            org = self._to_org(r)
            mem = OrganizationMember(
                org_id=org.org_id,
                user_id=str(r["m_user_id"]),
                role=cast(OrgRole, str(r["m_role"])),
                status=cast(OrgMemberStatus, str(r["m_status"])),
                joined_at=decode_datetime(r["m_joined_at"]),
                updated_at=decode_datetime(r["m_updated_at"]),
            )
            out.append((org, mem))
        return out

    def count_active_owned_by_user(self, user_id: str) -> int:
        row = self._conn.execute(
            """
            SELECT COUNT(*) AS cnt
            FROM organization_members m
            JOIN organizations o ON o.org_id = m.org_id
            WHERE m.user_id = ? AND m.role = 'OWNER' AND m.status = 'active' AND o.status = 'active'
            """,
            (user_id,),
        ).fetchone()
        return int(row["cnt"]) if row else 0

    def list_active_owned_org_ids_by_user(self, user_id: str) -> list[str]:
        rows = self._conn.execute(
            """
            SELECT o.org_id
            FROM organization_members m
            JOIN organizations o ON o.org_id = m.org_id
            WHERE m.user_id = ? AND m.role = 'OWNER' AND m.status = 'active' AND o.status = 'active'
            ORDER BY o.org_id ASC
            """,
            (user_id,),
        ).fetchall()
        return [str(r["org_id"]) for r in rows]

    def save_member(self, member: OrganizationMember) -> None:
        self._begin_write()
        now_iso = datetime.now(UTC).isoformat()
        self._upsert_row(
            "organization_members",
            {
                "org_id": member.org_id,
                "user_id": member.user_id,
                "role": member.role,
                "status": member.status,
                "joined_at": encode_datetime(member.joined_at) or now_iso,
                "updated_at": encode_datetime(member.updated_at) or now_iso,
            },
            ("org_id", "user_id"),
            exclude_update=("joined_at",),
        )

    def get_member(self, org_id: str, user_id: str) -> OrganizationMember | None:
        row = self._conn.execute(
            """
            SELECT m.*, u.username AS username, u.display_name AS display_name
            FROM organization_members m
            LEFT JOIN users u ON u.user_id = m.user_id
            WHERE m.org_id = ? AND m.user_id = ?
            """,
            (org_id, user_id),
        ).fetchone()
        return self._to_member(row) if row else None

    def list_members(self, org_id: str) -> list[OrganizationMember]:
        rows = self._conn.execute(
            """
            SELECT m.*, u.username AS username, u.display_name AS display_name
            FROM organization_members m
            LEFT JOIN users u ON u.user_id = m.user_id
            WHERE m.org_id = ?
            ORDER BY CASE m.role WHEN 'OWNER' THEN 0 WHEN 'ADMIN' THEN 1 ELSE 2 END, m.joined_at ASC
            """,
            (org_id,),
        ).fetchall()
        return [self._to_member(r) for r in rows]

    def delete_member(self, org_id: str, user_id: str) -> bool:
        self._begin_write()
        cur = self._conn.execute(
            "DELETE FROM organization_members WHERE org_id = ? AND user_id = ?",
            (org_id, user_id),
        )
        return cur.rowcount > 0

    def count_occupied_seats(self, org_id: str) -> int:
        """Distinct human members occupying seats (active + suspended; pending invites & Bots excluded)."""
        row = self._conn.execute(
            "SELECT COUNT(DISTINCT user_id) AS cnt FROM organization_members WHERE org_id = ?",
            (org_id,),
        ).fetchone()
        return int(row["cnt"]) if row else 0

    def count_owners(self, org_id: str) -> int:
        row = self._conn.execute(
            "SELECT COUNT(*) AS cnt FROM organization_members "
            "WHERE org_id = ? AND role = 'OWNER' AND status = 'active'",
            (org_id,),
        ).fetchone()
        return int(row["cnt"]) if row else 0

    def list_shared_member_ids(self, user_id: str) -> set[str]:
        rows = self._conn.execute(
            """
            SELECT DISTINCT m2.user_id
            FROM organization_members m1
            JOIN organization_members m2 ON m1.org_id = m2.org_id
            WHERE m1.user_id = ? AND m1.status = 'active' AND m2.status = 'active'
            """,
            (user_id,),
        ).fetchall()
        return {str(r["user_id"]) for r in rows}

    def save_invite(self, invite: OrganizationInvite) -> None:
        self._begin_write()
        now_iso = datetime.now(UTC).isoformat()
        self._upsert_row(
            "organization_invites",
            {
                "invite_id": invite.invite_id,
                "org_id": invite.org_id,
                "target_user_id": invite.target_user_id,
                "role": invite.role,
                "invited_by": invite.invited_by,
                "status": invite.status,
                "expires_at": invite.expires_at.isoformat(),
                "decided_by": invite.decided_by,
                "decided_at": encode_datetime(invite.decided_at),
                "created_at": encode_datetime(invite.created_at) or now_iso,
            },
            ("invite_id",),
            exclude_update=("created_at", "org_id", "target_user_id"),
        )

    def get_invite(self, invite_id: str) -> OrganizationInvite | None:
        row = self._conn.execute(
            """
            SELECT i.*, o.name AS org_name, inv.display_name AS inviter_name,
                   tgt.username AS target_username, tgt.display_name AS target_display_name
            FROM organization_invites i
            LEFT JOIN organizations o ON o.org_id = i.org_id
            LEFT JOIN users inv ON inv.user_id = i.invited_by
            LEFT JOIN users tgt ON tgt.user_id = i.target_user_id
            WHERE i.invite_id = ?
            """,
            (invite_id,),
        ).fetchone()
        return self._to_invite(row) if row else None

    def find_pending_invite(self, org_id: str, target_user_id: str) -> OrganizationInvite | None:
        row = self._conn.execute(
            """
            SELECT i.*, o.name AS org_name, inv.display_name AS inviter_name,
                   tgt.username AS target_username, tgt.display_name AS target_display_name
            FROM organization_invites i
            LEFT JOIN organizations o ON o.org_id = i.org_id
            LEFT JOIN users inv ON inv.user_id = i.invited_by
            LEFT JOIN users tgt ON tgt.user_id = i.target_user_id
            WHERE i.org_id = ? AND i.target_user_id = ? AND i.status = 'pending'
            ORDER BY i.created_at DESC LIMIT 1
            """,
            (org_id, target_user_id),
        ).fetchone()
        return self._to_invite(row) if row else None

    def transition_invite_status(
        self,
        invite_id: str,
        *,
        org_id: str,
        to_status: InviteStatus,
        decided_by: str | None,
        decided_at: datetime,
    ) -> bool:
        self._begin_write()
        cur = self._conn.execute(
            """
            UPDATE organization_invites
            SET status = ?, decided_by = ?, decided_at = ?
            WHERE invite_id = ? AND org_id = ? AND status = 'pending'
            """,
            (to_status, decided_by, decided_at.isoformat(), invite_id, org_id),
        )
        return cur.rowcount > 0

    def revoke_pending_invites_for_user(
        self,
        org_id: str,
        target_user_id: str,
        *,
        decided_by: str,
        decided_at: datetime,
    ) -> int:
        self._begin_write()
        cur = self._conn.execute(
            """
            UPDATE organization_invites
            SET status = 'revoked', decided_by = ?, decided_at = ?
            WHERE org_id = ? AND target_user_id = ? AND status = 'pending'
            """,
            (decided_by, decided_at.isoformat(), org_id, target_user_id),
        )
        return int(cur.rowcount)

    def list_invites_for_org(
        self,
        org_id: str,
        *,
        status: InviteStatus | None = None,
    ) -> list[OrganizationInvite]:
        clause = "AND i.status = ?" if status else ""
        params: tuple[Any, ...] = (org_id, status) if status else (org_id,)
        rows = self._conn.execute(
            f"""
            SELECT i.*, o.name AS org_name, inv.display_name AS inviter_name,
                   tgt.username AS target_username, tgt.display_name AS target_display_name
            FROM organization_invites i
            LEFT JOIN organizations o ON o.org_id = i.org_id
            LEFT JOIN users inv ON inv.user_id = i.invited_by
            LEFT JOIN users tgt ON tgt.user_id = i.target_user_id
            WHERE i.org_id = ? {clause}
            ORDER BY i.created_at DESC
            """,
            params,
        ).fetchall()
        return [self._to_invite(r) for r in rows]

    def list_invites_for_user(
        self,
        user_id: str,
        *,
        status: InviteStatus | None = None,
    ) -> list[OrganizationInvite]:
        clause = "AND i.status = ?" if status else ""
        params: tuple[Any, ...] = (user_id, status) if status else (user_id,)
        rows = self._conn.execute(
            f"""
            SELECT i.*, o.name AS org_name, inv.display_name AS inviter_name,
                   tgt.username AS target_username, tgt.display_name AS target_display_name
            FROM organization_invites i
            LEFT JOIN organizations o ON o.org_id = i.org_id
            LEFT JOIN users inv ON inv.user_id = i.invited_by
            LEFT JOIN users tgt ON tgt.user_id = i.target_user_id
            WHERE i.target_user_id = ? {clause}
            ORDER BY i.created_at DESC
            """,
            params,
        ).fetchall()
        return [self._to_invite(r) for r in rows]

    def save_transfer(self, transfer: OrganizationScopeTransfer) -> None:
        self._begin_write()
        now_iso = datetime.now(UTC).isoformat()
        self._upsert_row(
            "organization_scope_transfers",
            {
                "transfer_id": transfer.transfer_id,
                "scope_id": transfer.scope_id,
                "org_id": transfer.org_id,
                "kind": transfer.kind,
                "status": transfer.status,
                "from_org_id": transfer.from_org_id,
                "to_org_id": transfer.to_org_id,
                "transfer_existing_attachments": 1 if transfer.transfer_existing_attachments else 0,
                "attachment_policy": transfer.attachment_policy,
                "requested_by": transfer.requested_by,
                "approved_by": transfer.approved_by,
                "reason": transfer.reason,
                "snapshot_json": json.dumps(transfer.snapshot, ensure_ascii=False, default=str),
                "expires_at": transfer.expires_at.isoformat(),
                "effective_at": encode_datetime(transfer.effective_at),
                "created_at": encode_datetime(transfer.created_at) or now_iso,
                "updated_at": encode_datetime(transfer.updated_at) or now_iso,
            },
            ("transfer_id",),
            exclude_update=("created_at",),
        )

    def get_transfer(self, transfer_id: str) -> OrganizationScopeTransfer | None:
        row = self._conn.execute(
            "SELECT * FROM organization_scope_transfers WHERE transfer_id = ?",
            (transfer_id,),
        ).fetchone()
        return self._to_transfer(row) if row else None

    def find_pending_transfer(self, scope_id: str, org_id: str) -> OrganizationScopeTransfer | None:
        row = self._conn.execute(
            """
            SELECT * FROM organization_scope_transfers
            WHERE scope_id = ? AND org_id = ? AND status = 'pending'
            ORDER BY created_at DESC LIMIT 1
            """,
            (scope_id, org_id),
        ).fetchone()
        return self._to_transfer(row) if row else None

    def transition_transfer_status(
        self,
        transfer_id: str,
        *,
        org_id: str,
        to_status: TransferStatus,
        approved_by: str | None = None,
        effective_at: datetime | None = None,
        updated_at: datetime,
    ) -> bool:
        self._begin_write()
        cur = self._conn.execute(
            """
            UPDATE organization_scope_transfers
            SET status = ?,
                approved_by = COALESCE(?, approved_by),
                effective_at = COALESCE(?, effective_at),
                updated_at = ?
            WHERE transfer_id = ? AND org_id = ? AND status = 'pending'
            """,
            (
                to_status,
                approved_by,
                encode_datetime(effective_at),
                updated_at.isoformat(),
                transfer_id,
                org_id,
            ),
        )
        return cur.rowcount > 0

    def cancel_other_pending_transfers_for_scope(
        self,
        scope_id: str,
        *,
        exclude_transfer_id: str,
        updated_at: datetime,
    ) -> int:
        self._begin_write()
        cur = self._conn.execute(
            """
            UPDATE organization_scope_transfers
            SET status = 'cancelled', updated_at = ?
            WHERE scope_id = ? AND transfer_id != ? AND status = 'pending'
            """,
            (updated_at.isoformat(), scope_id, exclude_transfer_id),
        )
        return int(cur.rowcount)

    def list_transfers_for_org(
        self,
        org_id: str,
        *,
        status: TransferStatus | None = None,
    ) -> list[OrganizationScopeTransfer]:
        clause = "AND status = ?" if status else ""
        params: tuple[Any, ...] = (org_id, status) if status else (org_id,)
        rows = self._conn.execute(
            f"SELECT * FROM organization_scope_transfers WHERE org_id = ? {clause} ORDER BY created_at DESC",
            params,
        ).fetchall()
        return [self._to_transfer(r) for r in rows]

    def list_transfers_for_scope(
        self,
        scope_id: str,
        *,
        status: TransferStatus | None = None,
    ) -> list[OrganizationScopeTransfer]:
        clause = "AND status = ?" if status else ""
        params: tuple[Any, ...] = (scope_id, status) if status else (scope_id,)
        rows = self._conn.execute(
            f"SELECT * FROM organization_scope_transfers WHERE scope_id = ? {clause} ORDER BY created_at DESC",
            params,
        ).fetchall()
        return [self._to_transfer(r) for r in rows]

    def append_audit_log(self, log: OrganizationAuditLog) -> None:
        self._begin_write()
        created = encode_datetime(log.created_at) or datetime.now(UTC).isoformat()
        self._conn.execute(
            """
            INSERT INTO organization_audit_logs (
              log_id, org_id, actor_user_id, actor_label, action,
              target_type, target_id, summary, meta_json, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                log.log_id,
                log.org_id,
                log.actor_user_id,
                log.actor_label,
                log.action,
                log.target_type,
                log.target_id,
                log.summary,
                json.dumps(log.meta, ensure_ascii=False, default=str),
                created,
            ),
        )

    def list_audit_logs(
        self,
        org_id: str,
        *,
        action: str | None = None,
        limit: int = 50,
        offset: int = 0,
    ) -> tuple[list[OrganizationAuditLog], int]:
        clauses = ["org_id = ?"]
        params: list[Any] = [org_id]
        if action and action.strip():
            clauses.append("action = ?")
            params.append(action.strip())
        where_sql = " AND ".join(clauses)
        rows, total = self._fetch_paginated(
            count_sql=f"SELECT COUNT(*) AS cnt FROM organization_audit_logs WHERE {where_sql}",
            rows_sql=(
                f"SELECT * FROM organization_audit_logs WHERE {where_sql} "
                "ORDER BY created_at DESC LIMIT ? OFFSET ?"
            ),
            params=params,
            limit=limit,
            offset=offset,
        )
        return [
            OrganizationAuditLog(
                log_id=str(r["log_id"]),
                org_id=str(r["org_id"]),
                actor_user_id=str(r["actor_user_id"]),
                actor_label=str(r["actor_label"]),
                action=str(r["action"]),
                target_type=str(r["target_type"]),
                target_id=str(r["target_id"]) if r["target_id"] is not None else None,
                summary=str(r["summary"]),
                meta=json.loads(r["meta_json"] or "{}"),
                created_at=decode_datetime(r["created_at"]),
            )
            for r in rows
        ], total

    @staticmethod
    def _to_org(row: RowMapping) -> Organization:
        return Organization(
            org_id=str(row["org_id"]),
            name=str(row["name"]),
            slug=str(row["slug"]) if row["slug"] is not None else None,
            status=cast(OrgStatus, str(row["status"])),
            created_by=str(row["created_by"]),
            archived_at=decode_datetime(row["archived_at"]),
            created_at=decode_datetime(row["created_at"]),
            updated_at=decode_datetime(row["updated_at"]),
        )

    @staticmethod
    def _to_member(row: RowMapping) -> OrganizationMember:
        keys = set(row.keys())
        return OrganizationMember(
            org_id=str(row["org_id"]),
            user_id=str(row["user_id"]),
            role=cast(OrgRole, str(row["role"])),
            status=cast(OrgMemberStatus, str(row["status"])),
            joined_at=decode_datetime(row["joined_at"]),
            updated_at=decode_datetime(row["updated_at"]),
            username=str(row_get(row, keys, "username")) if row_get(row, keys, "username") is not None else None,
            display_name=(
                str(row_get(row, keys, "display_name")) if row_get(row, keys, "display_name") is not None else None
            ),
        )

    @staticmethod
    def _to_invite(row: RowMapping) -> OrganizationInvite:
        keys = set(row.keys())
        role_raw = str(row["role"])
        role: Literal["ADMIN", "MEMBER"] = "ADMIN" if role_raw == "ADMIN" else "MEMBER"
        return OrganizationInvite(
            invite_id=str(row["invite_id"]),
            org_id=str(row["org_id"]),
            target_user_id=str(row["target_user_id"]),
            role=role,
            invited_by=str(row["invited_by"]),
            status=cast(InviteStatus, str(row["status"])),
            expires_at=decode_required_datetime(row["expires_at"]),
            decided_by=str(row["decided_by"]) if row["decided_by"] is not None else None,
            decided_at=decode_datetime(row["decided_at"]),
            created_at=decode_datetime(row["created_at"]),
            org_name=str(row_get(row, keys, "org_name")) if row_get(row, keys, "org_name") is not None else None,
            inviter_name=(
                str(row_get(row, keys, "inviter_name")) if row_get(row, keys, "inviter_name") is not None else None
            ),
            target_username=(
                str(row_get(row, keys, "target_username"))
                if row_get(row, keys, "target_username") is not None
                else None
            ),
            target_display_name=(
                str(row_get(row, keys, "target_display_name"))
                if row_get(row, keys, "target_display_name") is not None
                else None
            ),
        )

    @staticmethod
    def _to_transfer(row: RowMapping) -> OrganizationScopeTransfer:
        return OrganizationScopeTransfer(
            transfer_id=str(row["transfer_id"]),
            scope_id=str(row["scope_id"]),
            org_id=str(row["org_id"]),
            kind=cast(TransferKind, str(row["kind"])),
            status=cast(TransferStatus, str(row["status"])),
            from_org_id=str(row["from_org_id"]) if row["from_org_id"] is not None else None,
            to_org_id=str(row["to_org_id"]) if row["to_org_id"] is not None else None,
            transfer_existing_attachments=bool(row["transfer_existing_attachments"]),
            attachment_policy=str(row["attachment_policy"] or "keep_existing"),
            requested_by=str(row["requested_by"]),
            approved_by=str(row["approved_by"]) if row["approved_by"] is not None else None,
            reason=str(row["reason"] or ""),
            snapshot=json.loads(row["snapshot_json"] or "{}"),
            expires_at=decode_required_datetime(row["expires_at"]),
            effective_at=decode_datetime(row["effective_at"]),
            created_at=decode_datetime(row["created_at"]),
            updated_at=decode_datetime(row["updated_at"]),
        )
