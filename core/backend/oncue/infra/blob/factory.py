"""BlobStorage factories registered via `oncue.storage.blob` and unified resolver."""

from __future__ import annotations

from pathlib import Path
from typing import Any

from oncue.domain.ports import BlobStorage
from oncue.infra.blob.local import LocalBlobStorage
from oncue.infra.blob.s3 import S3BlobStorage
from oncue.infra.config import Settings


class LocalBlobStorageFactory:
    backend_id = "local"

    def create_storage(self, **options: Any) -> BlobStorage:
        root_dir = Path(options["root_dir"])
        return LocalBlobStorage(root_dir)


class S3BlobStorageFactory:
    backend_id = "s3"

    def create_storage(self, **options: Any) -> BlobStorage:
        return S3BlobStorage(
            bucket=str(options["bucket"]),
            endpoint_url=str(options.get("endpoint_url", "")),
            public_endpoint_url=str(options.get("public_endpoint_url", "")),
            region=str(options.get("region", "us-east-1")),
            access_key_id=str(options.get("access_key_id", "")),
            secret_access_key=str(options.get("secret_access_key", "")),
            key_prefix=str(options.get("key_prefix", "oncue")),
            force_path_style=bool(options.get("force_path_style", True)),
            auto_create_bucket=bool(options.get("auto_create_bucket", False)),
        )


def create_blob_storage(settings: Settings) -> BlobStorage:
    if settings.blob_backend == "s3":
        return S3BlobStorageFactory().create_storage(
            bucket=settings.s3_bucket,
            endpoint_url=settings.s3_endpoint_url,
            public_endpoint_url=settings.s3_public_endpoint_url,
            region=settings.s3_region,
            access_key_id=settings.s3_access_key_id,
            secret_access_key=settings.s3_secret_access_key,
            key_prefix=settings.s3_key_prefix,
            force_path_style=settings.s3_force_path_style,
            auto_create_bucket=settings.s3_auto_create_bucket,
        )
    return LocalBlobStorageFactory().create_storage(root_dir=settings.resolved_blob_local_dir)
