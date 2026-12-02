"""CLI entrypoint (`oncue serve`, `oncue mcp`, and `oncue admin`)."""

from __future__ import annotations

import argparse
import asyncio
import getpass
import os
import sys
from collections.abc import Callable

import uvicorn

from oncue.api.app import create_app
from oncue.api.mcp_server import run_mcp_stdio
from oncue.domain.errors import DomainError
from oncue.domain.services.admin_service import AdminService
from oncue.infra.config import Settings, SortableIdGenerator, SystemClock
from oncue.infra.mailer import SmtpEmailSender
from oncue.infra.security import FernetSecretCipher, ScryptPasswordHasher
from oncue.infra.storage import create_storage_runtime


def _build_cli_admin_service(settings: Settings) -> tuple[AdminService, Callable[[], None]]:
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    storage_rt = create_storage_runtime(settings)
    cipher = FernetSecretCipher(settings.resolve_secret_key())
    db_path = settings.resolved_sqlite_path if storage_rt.backend_id == "sqlite" else None
    svc = AdminService(
        storage_rt.uow_factory,
        SystemClock(settings.default_timezone),
        SortableIdGenerator(),
        ScryptPasswordHasher(),
        cipher,
        SmtpEmailSender(cipher),
        db_path=db_path,
        session_ttl_minutes=settings.admin_session_ttl_minutes,
    )
    return svc, storage_rt.close


def _handle_admin_command(args: argparse.Namespace, settings: Settings) -> int:
    svc, close_storage = _build_cli_admin_service(settings)
    cmd = args.admin_command
    try:
        if cmd == "grant":
            u = svc.cli_set_admin(args.user, is_admin=True)
            print(f"Granted instance admin role to @{u.username} ({u.display_name}).")
        elif cmd == "revoke":
            u = svc.cli_set_admin(args.user, is_admin=False)
            print(f"Revoked instance admin role from @{u.username} ({u.display_name}).")
        elif cmd == "disable":
            u = svc.cli_set_disabled(args.user, disabled=True)
            print(f"Disabled account @{u.username} ({u.display_name}).")
        elif cmd == "enable":
            u = svc.cli_set_disabled(args.user, disabled=False)
            print(f"Re-enabled account @{u.username} ({u.display_name}).")
        elif cmd == "reset-password":
            pw = args.password
            if not pw:
                pw = getpass.getpass(f"New password for {args.user}: ")
                pw2 = getpass.getpass("Confirm password: ")
                if pw != pw2:
                    print("Error: passwords do not match.", file=sys.stderr)
                    return 1
            u = svc.cli_reset_password(args.user, new_password=pw)
            print(f"Password reset and active sessions revoked for @{u.username}.")
        elif cmd == "registration":
            cfg = svc.cli_set_registration_mode(args.mode)
            print(f"Instance registration_mode set to '{cfg.registration_mode}'.")
        elif cmd == "email-verification":
            required = args.state == "on"
            cfg = svc.cli_set_email_verification(required=required)
            print(f"Email verification required: {cfg.email_verification_required}.")
        elif cmd == "verify-email":
            u = svc.cli_verify_email(args.user)
            print(f"Marked email as verified for @{u.username} ({u.email}).")
        else:
            print("Specify an admin subcommand (`oncue admin --help`).", file=sys.stderr)
            return 1
        return 0
    except DomainError as exc:
        print(f"Error [{exc.code}]: {exc.detail}", file=sys.stderr)
        return 1
    finally:
        close_storage()


def main() -> None:
    parser = argparse.ArgumentParser(prog="oncue", description="OnCue CLI")
    sub = parser.add_subparsers(dest="command")

    serve_p = sub.add_parser("serve", help="Start OnCue HTTP + SSE + Web server")
    serve_p.add_argument("--host", default=None)
    serve_p.add_argument("--port", type=int, default=None)

    mcp_p = sub.add_parser("mcp", help="Start OnCue MCP stdio server")
    mcp_p.add_argument("--token", default=None, help="oc_pat_* personal access token (or ONCUE_TOKEN env)")

    admin_p = sub.add_parser("admin", help="Local rescue & instance administration commands")
    admin_sub = admin_p.add_subparsers(dest="admin_command")

    for name, help_text in (
        ("grant", "Grant instance admin role to an account"),
        ("revoke", "Revoke instance admin role from an account"),
        ("disable", "Disable an account and revoke its sessions"),
        ("enable", "Re-enable a disabled account"),
        ("verify-email", "Manually mark a user's bound email as verified"),
    ):
        p = admin_sub.add_parser(name, help=help_text)
        p.add_argument("user", help="@username or email")

    rp = admin_sub.add_parser("reset-password", help="Force reset password for an account")
    rp.add_argument("user", help="@username or email")
    rp.add_argument("--password", default=None, help="New password (prompts interactively if omitted)")

    reg_p = admin_sub.add_parser("registration", help="Set instance registration policy")
    reg_p.add_argument("mode", choices=["open", "invite_only", "closed"])

    ev_p = admin_sub.add_parser("email-verification", help="Toggle optional email verification requirement")
    ev_p.add_argument("state", choices=["on", "off"])

    args = parser.parse_args()
    settings = Settings()

    if args.command == "mcp":
        tok = args.token or os.environ.get("ONCUE_TOKEN")
        asyncio.run(run_mcp_stdio(tok))
        return

    if args.command == "admin":
        code = _handle_admin_command(args, settings)
        if code != 0:
            sys.exit(code)
        return

    host = getattr(args, "host", None) or settings.host
    port = getattr(args, "port", None) or settings.port
    app = create_app(settings)
    uvicorn.run(app, host=host, port=port, log_level="info")
