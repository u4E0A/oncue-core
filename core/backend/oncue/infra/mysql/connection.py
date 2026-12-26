"""MySQL / MariaDB DSN parser and pooled PyMySQL adapter."""

from __future__ import annotations

import contextlib
import importlib
import queue
import threading
from typing import Any
from urllib.parse import parse_qs, unquote, urlsplit

from oncue.infra.sql.dialect import DBAPIConnectionAdapter, DBConnection


def _import_pymysql() -> tuple[Any, Any]:
    try:
        pymysql = importlib.import_module("pymysql")
        cursors = importlib.import_module("pymysql.cursors")
        dict_cursor = cursors.DictCursor
    except ImportError as exc:
        raise RuntimeError(
            "MySQL backend requires PyMySQL. Install with: pip install 'oncue[mysql]'"
        ) from exc
    return pymysql, dict_cursor


def parse_mysql_dsn(dsn: str, *, timeout: float = 30.0) -> dict[str, Any]:
    parsed = urlsplit(dsn)
    scheme = parsed.scheme.lower()
    if scheme not in {"mysql", "mysql+pymysql", "mariadb"}:
        raise ValueError(f"Unsupported MySQL URL scheme '{parsed.scheme}'")
    qs = parse_qs(parsed.query, keep_blank_values=True)
    database = unquote(parsed.path.lstrip("/"))
    if not database:
        raise ValueError("MySQL connection URL must specify a database name in the path (e.g. mysql://user:pass@host:3306/oncue).")
    kwargs: dict[str, Any] = {
        "host": parsed.hostname or "127.0.0.1",
        "port": int(parsed.port or 3306),
        "user": unquote(parsed.username) if parsed.username is not None else None,
        "password": unquote(parsed.password) if parsed.password is not None else "",
        "database": database,
        "charset": qs.get("charset", ["utf8mb4"])[0] or "utf8mb4",
        "autocommit": False,
        "connect_timeout": max(1, int(round(timeout))),
        "init_command": "SET SESSION time_zone = '+00:00'",
    }
    if "unix_socket" in qs and qs["unix_socket"][0]:
        kwargs["unix_socket"] = qs["unix_socket"][0]
    ssl_ca = qs.get("ssl_ca", [""])[0]
    ssl_flag = qs.get("ssl", [""])[0].strip().lower()
    if ssl_ca:
        kwargs["ssl"] = {"ca": ssl_ca}
    elif ssl_flag in {"1", "true", "yes", "require"}:
        kwargs["ssl"] = {"check_hostname": True}
    return kwargs


def open_mysql_connection(dsn: str, *, timeout: float = 30.0) -> Any:
    pymysql, dict_cursor = _import_pymysql()
    kwargs = parse_mysql_dsn(dsn, timeout=timeout)
    kwargs["cursorclass"] = dict_cursor
    return pymysql.connect(**kwargs)


class MySQLConnectionPool:
    """Thread-safe bounded pool of PyMySQL connections with reconnect ping."""

    def __init__(self, dsn: str, *, pool_size: int = 10, timeout: float = 30.0) -> None:
        self._pymysql, self._dict_cursor = _import_pymysql()
        self._kwargs = parse_mysql_dsn(dsn, timeout=timeout)
        self._kwargs["cursorclass"] = self._dict_cursor
        self._timeout = timeout
        cap = max(1, pool_size)
        self._sem = threading.BoundedSemaphore(cap)
        self._idle: queue.SimpleQueue[Any] = queue.SimpleQueue()
        self._closed = False

    def _new_conn(self) -> Any:
        return self._pymysql.connect(**self._kwargs)

    def acquire(self) -> DBConnection:
        if self._closed:
            raise RuntimeError("MySQLConnectionPool is closed.")
        if not self._sem.acquire(timeout=self._timeout):
            raise TimeoutError(f"Timed out waiting for MySQL connection after {self._timeout}s.")
        raw: Any = None
        try:
            try:
                raw = self._idle.get_nowait()
                raw.ping(reconnect=False)
            except queue.Empty:
                raw = self._new_conn()
            except Exception:
                with contextlib.suppress(Exception):
                    if raw is not None:
                        raw.close()
                raw = self._new_conn()
        except Exception:
            self._sem.release()
            raise

        def _release(conn: Any) -> None:
            try:
                healthy = True
                try:
                    conn.rollback()
                except Exception:
                    healthy = False
                if healthy and not self._closed:
                    self._idle.put(conn)
                else:
                    with contextlib.suppress(Exception):
                        conn.close()
            finally:
                self._sem.release()

        return DBAPIConnectionAdapter(raw, paramstyle="pyformat", release_fn=_release)

    def close(self) -> None:
        self._closed = True
        while True:
            try:
                raw = self._idle.get_nowait()
            except queue.Empty:
                break
            with contextlib.suppress(Exception):
                raw.close()
