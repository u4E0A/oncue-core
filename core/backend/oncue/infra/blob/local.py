"""Local filesystem BlobStorage backend with path-traversal protection and atomic writes."""

from __future__ import annotations

import contextlib
import os
import tempfile
from pathlib import Path, PurePosixPath

from oncue.domain.errors import NotFoundError, ValidationError
from oncue.domain.i18n import t
from oncue.domain.models import BlobBackendKind


def normalize_blob_key(object_key: str) -> PurePosixPath:
    raw = (object_key or "").strip()
    if not raw or "\\" in raw or raw.startswith("/"):
        raise ValidationError(t("blob.invalid_path"))
    segments = raw.split("/")
    if any(seg in {"", ".", ".."} for seg in segments):
        raise ValidationError(t("blob.invalid_path"))
    return PurePosixPath(*segments)


class LocalBlobStorage:
    backend_id: BlobBackendKind = "local"

    def __init__(self, root_dir: Path) -> None:
        self._root_dir = Path(root_dir)
        self._root_dir.mkdir(parents=True, exist_ok=True)
        self._resolved_root = self._root_dir.resolve()

    @property
    def root_dir(self) -> Path:
        return self._root_dir

    def _resolve_target(self, object_key: str) -> Path:
        rel = normalize_blob_key(object_key)
        target = (self._resolved_root / Path(*rel.parts)).resolve()
        if not target.is_relative_to(self._resolved_root):
            raise ValidationError(t("blob.invalid_storage_path"))
        return target

    def put(
        self,
        object_key: str,
        data: bytes,
        *,
        content_type: str = "application/octet-stream",
    ) -> None:
        del content_type
        target = self._resolve_target(object_key)
        target.parent.mkdir(parents=True, exist_ok=True)
        fd, tmp_name = tempfile.mkstemp(prefix=".blob-", dir=str(target.parent))
        try:
            with os.fdopen(fd, "wb") as fh:
                fh.write(data)
            os.replace(tmp_name, target)
        except Exception:
            with contextlib.suppress(OSError):
                os.unlink(tmp_name)
            raise

    def get(self, object_key: str) -> bytes:
        target = self._resolve_target(object_key)
        if not target.is_file():
            raise NotFoundError(t("blob.not_found"))
        return target.read_bytes()

    def delete(self, object_key: str) -> None:
        target = self._resolve_target(object_key)
        with contextlib.suppress(FileNotFoundError):
            target.unlink()

    def exists(self, object_key: str) -> bool:
        target = self._resolve_target(object_key)
        return target.is_file()

    def presign_get_url(
        self,
        object_key: str,
        *,
        filename: str,
        content_type: str,
        inline: bool = False,
        ttl_seconds: int = 300,
    ) -> str | None:
        del object_key, filename, content_type, inline, ttl_seconds
        return None
