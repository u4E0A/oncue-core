"""L0 AST architecture boundary & zero-mock static enforcement tests."""

from __future__ import annotations

import ast
from pathlib import Path

ONCUE_ROOT = Path(__file__).resolve().parents[1] / "oncue"

FORBIDDEN_IN_DOMAIN = {
    "fastapi",
    "starlette",
    "pydantic",
    "pydantic_settings",
    "langgraph",
    "langchain",
    "langchain_core",
    "langchain_openai",
    "openai",
    "httpx",
    "sqlite3",
    "sqlalchemy",
    "psycopg",
    "psycopg_pool",
    "pymysql",
    "boto3",
    "botocore",
    "cryptography",
    "unittest",
}


def _collect_imports(py_file: Path) -> set[str]:
    tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
    imports: set[str] = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                imports.add(alias.name.split(".")[0])
                imports.add(alias.name)
        elif isinstance(node, ast.ImportFrom) and node.module:
            imports.add(node.module.split(".")[0])
            imports.add(node.module)
    return imports


def test_domain_layer_has_zero_external_or_upper_layer_imports() -> None:
    domain_dir = ONCUE_ROOT / "domain"
    for py_file in domain_dir.rglob("*.py"):
        imports = _collect_imports(py_file)
        bad_external = imports & FORBIDDEN_IN_DOMAIN
        assert not bad_external, f"{py_file} imports forbidden external module(s): {bad_external}"
        bad_internal = {
            m for m in imports if m.startswith(("oncue.orchestrator", "oncue.api", "oncue.infra", "oncue.adapters"))
        }
        assert not bad_internal, f"{py_file} violates strict upward boundary: {bad_internal}"


def test_orchestrator_layer_never_imports_sqlite_or_api() -> None:
    orch_dir = ONCUE_ROOT / "orchestrator"
    if not orch_dir.exists():
        return
    for py_file in orch_dir.rglob("*.py"):
        imports = _collect_imports(py_file)
        forbidden = {
            m
            for m in imports
            if m in {
                "sqlite3",
                "psycopg",
                "psycopg_pool",
                "pymysql",
                "boto3",
                "botocore",
                "fastapi",
                "starlette",
            }
            or m.startswith(
                (
                    "oncue.api",
                    "oncue.infra.sqlite",
                    "oncue.infra.sql",
                    "oncue.infra.postgres",
                    "oncue.infra.mysql",
                    "oncue.infra.blob",
                )
            )
        }
        assert not forbidden, f"{py_file} violates orchestrator boundary: {forbidden}"


def test_api_layer_never_imports_sqlite3_directly() -> None:
    api_dir = ONCUE_ROOT / "api"
    if not api_dir.exists():
        return
    for py_file in api_dir.rglob("*.py"):
        imports = _collect_imports(py_file)
        direct_db = imports & {
            "sqlite3",
            "psycopg",
            "psycopg_pool",
            "pymysql",
            "boto3",
            "botocore",
        }
        assert not direct_db, f"{py_file} must not import raw DB or blob SDK drivers directly: {direct_db}"


def test_production_code_contains_zero_mock_providers_or_unittest_mock() -> None:
    for py_file in ONCUE_ROOT.rglob("*.py"):
        tree = ast.parse(py_file.read_text(encoding="utf-8"), filename=str(py_file))
        imports = _collect_imports(py_file)
        assert "unittest.mock" not in imports, f"{py_file} must not import unittest.mock"
        for node in ast.walk(tree):
            if isinstance(node, ast.ClassDef):
                lower_name = node.name.lower()
                assert "mock" not in lower_name and "fakedemo" not in lower_name, (
                    f"{py_file} defines forbidden mock/fake production class: {node.name}"
                )
