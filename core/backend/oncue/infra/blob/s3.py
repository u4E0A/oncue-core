"""S3-compatible BlobStorage backed by standard boto3 (AWS S3, RustFS, R2, OSS, COS)."""

from __future__ import annotations

import importlib
from typing import Any
from urllib.parse import quote

from oncue.domain.errors import NotFoundError
from oncue.domain.i18n import t
from oncue.domain.models import BlobBackendKind
from oncue.infra.blob.local import normalize_blob_key


def _import_boto3() -> tuple[Any, Any, Any]:
    try:
        boto3 = importlib.import_module("boto3")
        botocore_config = importlib.import_module("botocore.config")
        botocore_exc = importlib.import_module("botocore.exceptions")
    except ImportError as exc:
        raise RuntimeError(
            "S3/RustFS blob storage requires boto3. Install with: pip install 'oncue[s3]'"
        ) from exc
    return boto3, botocore_config.Config, botocore_exc.ClientError


def _error_code(exc: Any) -> str:
    resp = getattr(exc, "response", None) or {}
    err = resp.get("Error") or {}
    return str(err.get("Code") or "")


def _error_http_status(exc: Any) -> int:
    resp = getattr(exc, "response", None) or {}
    meta = resp.get("ResponseMetadata") or {}
    raw = meta.get("HTTPStatusCode")
    return int(raw) if raw is not None else 0


class S3BlobStorage:
    backend_id: BlobBackendKind = "s3"

    def __init__(
        self,
        *,
        bucket: str,
        endpoint_url: str = "",
        public_endpoint_url: str = "",
        region: str = "us-east-1",
        access_key_id: str = "",
        secret_access_key: str = "",
        key_prefix: str = "oncue",
        force_path_style: bool = True,
        auto_create_bucket: bool = False,
        client_override: Any = None,
        presign_client_override: Any = None,
    ) -> None:
        clean_bucket = bucket.strip()
        if not clean_bucket:
            raise ValueError("ONCUE_S3_BUCKET must be configured when ONCUE_BLOB_BACKEND=s3.")
        self._bucket = clean_bucket
        self._endpoint_url = endpoint_url.strip() or None
        self._public_endpoint_url = public_endpoint_url.strip() or None
        self._region = region.strip() or "us-east-1"
        self._key_prefix = key_prefix.strip().strip("/")
        self._force_path_style = force_path_style

        boto3, config_cls, client_error_cls = _import_boto3()
        self._client_error_cls = client_error_cls

        boto_cfg = config_cls(
            signature_version="s3v4",
            s3={"addressing_style": "path" if force_path_style else "auto"},
        )
        session_kwargs: dict[str, Any] = {"region_name": self._region}
        if access_key_id:
            session_kwargs["aws_access_key_id"] = access_key_id
        if secret_access_key:
            session_kwargs["aws_secret_access_key"] = secret_access_key

        if client_override is not None:
            self._client = client_override
        else:
            self._client = boto3.client(
                "s3",
                endpoint_url=self._endpoint_url,
                config=boto_cfg,
                **session_kwargs,
            )

        if presign_client_override is not None:
            self._presign_client = presign_client_override
        elif self._public_endpoint_url and self._public_endpoint_url != self._endpoint_url:
            self._presign_client = boto3.client(
                "s3",
                endpoint_url=self._public_endpoint_url,
                config=boto_cfg,
                **session_kwargs,
            )
        else:
            self._presign_client = self._client

        if auto_create_bucket:
            self.ensure_bucket_exists()

    @property
    def bucket(self) -> str:
        return self._bucket

    def _full_key(self, object_key: str) -> str:
        rel = normalize_blob_key(object_key).as_posix()
        return f"{self._key_prefix}/{rel}" if self._key_prefix else rel

    def ensure_bucket_exists(self) -> None:
        try:
            self._client.head_bucket(Bucket=self._bucket)
            return
        except self._client_error_cls as exc:
            code = _error_code(exc)
            status = _error_http_status(exc)
            if code not in {"404", "NoSuchBucket", "NotFound"} and status != 404:
                raise
        try:
            if self._region == "us-east-1":
                self._client.create_bucket(Bucket=self._bucket)
            else:
                self._client.create_bucket(
                    Bucket=self._bucket,
                    CreateBucketConfiguration={"LocationConstraint": self._region},
                )
        except self._client_error_cls as exc:
            if _error_code(exc) not in {"BucketAlreadyOwnedByYou", "BucketAlreadyExists"}:
                raise

    def put(
        self,
        object_key: str,
        data: bytes,
        *,
        content_type: str = "application/octet-stream",
    ) -> None:
        self._client.put_object(
            Bucket=self._bucket,
            Key=self._full_key(object_key),
            Body=data,
            ContentType=content_type,
        )

    def get(self, object_key: str) -> bytes:
        try:
            resp = self._client.get_object(Bucket=self._bucket, Key=self._full_key(object_key))
        except self._client_error_cls as exc:
            code = _error_code(exc)
            status = _error_http_status(exc)
            if code in {"NoSuchKey", "404", "NotFound"} or status == 404:
                raise NotFoundError(t("blob.not_found")) from exc
            raise
        body = resp["Body"]
        try:
            return bytes(body.read())
        finally:
            if hasattr(body, "close"):
                body.close()

    def delete(self, object_key: str) -> None:
        self._client.delete_object(Bucket=self._bucket, Key=self._full_key(object_key))

    def exists(self, object_key: str) -> bool:
        try:
            self._client.head_object(Bucket=self._bucket, Key=self._full_key(object_key))
            return True
        except self._client_error_cls as exc:
            code = _error_code(exc)
            status = _error_http_status(exc)
            if code in {"404", "NoSuchKey", "NotFound"} or status == 404:
                return False
            raise

    def presign_get_url(
        self,
        object_key: str,
        *,
        filename: str,
        content_type: str,
        inline: bool = False,
        ttl_seconds: int = 300,
    ) -> str | None:
        disp = "inline" if inline else "attachment"
        encoded = quote(filename, safe="")
        url = self._presign_client.generate_presigned_url(
            "get_object",
            Params={
                "Bucket": self._bucket,
                "Key": self._full_key(object_key),
                "ResponseContentType": content_type,
                "ResponseContentDisposition": f"{disp}; filename*=UTF-8''{encoded}",
            },
            ExpiresIn=ttl_seconds,
        )
        return str(url) if url else None
