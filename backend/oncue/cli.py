"""CLI entrypoint (`oncue serve` and `oncue mcp`)."""

from __future__ import annotations

import argparse
import asyncio
import os

import uvicorn

from oncue.api.app import create_app
from oncue.api.mcp_server import run_mcp_stdio
from oncue.infra.config import Settings


def main() -> None:
    parser = argparse.ArgumentParser(prog="oncue", description="OnCue CLI")
    sub = parser.add_subparsers(dest="command")

    serve_p = sub.add_parser("serve", help="Start OnCue HTTP + SSE + Web server")
    serve_p.add_argument("--host", default=None)
    serve_p.add_argument("--port", type=int, default=None)

    mcp_p = sub.add_parser("mcp", help="Start OnCue MCP stdio server")
    mcp_p.add_argument("--token", default=None, help="oc_pat_* personal access token (or ONCUE_TOKEN env)")

    args = parser.parse_args()
    settings = Settings()

    if args.command == "mcp":
        tok = args.token or os.environ.get("ONCUE_TOKEN")
        asyncio.run(run_mcp_stdio(tok))
        return

    host = getattr(args, "host", None) or settings.host
    port = getattr(args, "port", None) or settings.port
    app = create_app(settings)
    uvicorn.run(app, host=host, port=port, log_level="info")
