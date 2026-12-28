"""Tests for Task Card binary attachments, LocalBlobStorage, and boto3 S3/RustFS BlobStorage."""

from __future__ import annotations

import hashlib
import os
from io import BytesIO
from pathlib import Path
from typing import Any
from unittest.mock import patch

import boto3
import httpx
import pytest
from botocore.config import Config
from botocore.response import StreamingBody
from botocore.stub import ANY, Stubber
from oncue.api.app import create_app
from oncue.domain.errors import NotFoundError, ValidationError
from oncue.infra.blob.factory import create_blob_storage
from oncue.infra.blob.local import LocalBlobStorage, normalize_blob_key
from oncue.infra.blob.s3 import S3BlobStorage
from oncue.infra.config import Settings


async def _register_user(
    client: httpx.AsyncClient,
    username: str,
    display_name: str,
) -> tuple[str, dict[str, str]]:
    resp = await client.post(
        "/api/v1/auth/register",
        json={
            "username": username,
            "display_name": display_name,
            "password": "password123",
            "confirm_password": "password123",
            "email": f"{username}@oncue.dev",
        },
    )
    assert resp.status_code == 200, resp.text
    data = resp.json()
    hdr = {"Authorization": f"Bearer {data['session_token']}"}
    await client.patch("/api/v1/me/preferences", json={"direct_add_policy": "anyone"}, headers=hdr)
    return data["user"]["user_id"], hdr


def test_local_blob_storage_rejects_traversal_and_supports_crud(tmp_path: Path) -> None:
    store = LocalBlobStorage(tmp_path / "blobs")

    for bad_key in ("", "../secret.txt", "/etc/passwd", "tasks/../../escape", "a\\b", ".", "./foo", "a//b"):
        with pytest.raises(ValidationError):
            normalize_blob_key(bad_key)
        with pytest.raises(ValidationError):
            store.put(bad_key, b"nope")

    key = "tasks/scope_hash/2026/12/att_test_1"
    store.put(key, b"binary-payload", content_type="application/octet-stream")
    assert store.exists(key) is True
    assert store.get(key) == b"binary-payload"
    assert store.presign_get_url(key, filename="a.bin", content_type="application/octet-stream") is None

    store.delete(key)
    assert store.exists(key) is False
    with pytest.raises(NotFoundError):
        store.get(key)


@pytest.mark.asyncio
async def test_task_attachment_lifecycle_permissions_xss_and_admin_stats(tmp_path: Path) -> None:
    cfg = Settings(
        data_dir=tmp_path / "data",
        attachment_max_bytes=2048,
        attachment_max_per_task=2,
    )
    app = create_app(cfg)

    async with app.router.lifespan_context(app):
        container = app.state.container
        async with httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://testserver",
        ) as client:
            caps = await client.get("/api/v1/capabilities")
            assert caps.status_code == 200
            caps_json = caps.json()
            assert caps_json["blob_backend"] == "local"
            assert caps_json["max_attachment_bytes"] == 2048
            assert caps_json["max_attachments_per_task"] == 2

            alice_id, alice_hdr = await _register_user(client, "alice", "张组长")
            bob_id, bob_hdr = await _register_user(client, "bob", "李研发")
            _, charlie_hdr = await _register_user(client, "charlie", "王测试")
            _, outsider_hdr = await _register_user(client, "outsider", "访客")

            sc_resp = await client.post("/api/v1/scopes", json={"name": "后端平台组"}, headers=alice_hdr)
            assert sc_resp.status_code == 201, sc_resp.text
            scope_id = sc_resp.json()["scope"]["scope_id"]
            for uname in ("bob", "charlie"):
                r_add = await client.post(
                    f"/api/v1/scopes/{scope_id}/members/add-user",
                    json={"target_username": uname},
                    headers=alice_hdr,
                )
                assert r_add.status_code == 200, r_add.text

            task_resp = await client.post(
                f"/api/v1/scopes/{scope_id}/tasks",
                json={
                    "title": "对象存储接入方案评审",
                    "assignee_id": bob_id,
                    "due_at": "2026-12-03T14:00:00+08:00",
                    "duration_minutes": 60,
                    "time_mode": "EXACT",
                },
                headers=alice_hdr,
            )
            assert task_resp.status_code == 201, task_resp.text
            task_id = task_resp.json()["task"]["task_id"]

            # Empty upload -> 422
            empty_res = await client.post(
                f"/api/v1/tasks/{task_id}/attachments",
                files={"file": ("empty.txt", b"", "text/plain")},
                headers=alice_hdr,
            )
            assert empty_res.status_code == 422

            # Oversized upload -> 413 ATTACHMENT_TOO_LARGE
            big_res = await client.post(
                f"/api/v1/tasks/{task_id}/attachments",
                files={"file": ("too_big.bin", b"x" * 2049, "application/octet-stream")},
                headers=alice_hdr,
            )
            assert big_res.status_code == 413
            assert big_res.json()["code"] == "ATTACHMENT_TOO_LARGE"

            # Valid SVG upload (stored, but ?inline=true MUST be forced to attachment to block script execution XSS)
            svg_bytes = b"<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>"
            svg_res = await client.post(
                f"/api/v1/tasks/{task_id}/attachments",
                files={"file": ("../evil/接口图.svg", svg_bytes, "image/svg+xml")},
                headers=alice_hdr,
            )
            assert svg_res.status_code == 200, svg_res.text
            svg_att = svg_res.json()["attachment"]
            assert svg_att["filename"] == "接口图.svg"
            assert svg_att["size_bytes"] == len(svg_bytes)
            assert svg_att["sha256"] == hashlib.sha256(svg_bytes).hexdigest()
            assert svg_att["storage_backend"] == "local"
            assert svg_att["uploader_id"] == alice_id
            assert "object_key" not in svg_att

            # Valid PNG upload (safe raster image allows ?inline=true)
            png_bytes = b"\x89PNG\r\n\x1a\nfake-png-content"
            png_res = await client.post(
                f"/api/v1/tasks/{task_id}/attachments",
                files={"file": ("preview.png", png_bytes, "image/png")},
                headers=alice_hdr,
            )
            assert png_res.status_code == 200, png_res.text
            png_att = png_res.json()["attachment"]

            # Max per task (2) enforced -> 3rd fails with 422
            third_res = await client.post(
                f"/api/v1/tasks/{task_id}/attachments",
                files={"file": ("third.txt", b"ok", "text/plain")},
                headers=alice_hdr,
            )
            assert third_res.status_code == 422

            # Outsider cannot list, upload, download, or delete
            assert (await client.get(f"/api/v1/tasks/{task_id}/attachments", headers=outsider_hdr)).status_code == 403
            assert (
                await client.post(
                    f"/api/v1/tasks/{task_id}/attachments",
                    files={"file": ("x.txt", b"x", "text/plain")},
                    headers=outsider_hdr,
                )
            ).status_code == 403
            assert (
                await client.get(svg_att["download_url"], headers=outsider_hdr)
            ).status_code == 403
            assert (
                await client.delete(f"/api/v1/attachments/{svg_att['attachment_id']}", headers=outsider_hdr)
            ).status_code == 403

            # List & download checks
            list_res = await client.get(f"/api/v1/tasks/{task_id}/attachments", headers=bob_hdr)
            assert list_res.status_code == 200
            assert len(list_res.json()["items"]) == 2

            # SVG forces attachment + nosniff + RFC5987 UTF-8 filename even when inline=true
            dl_svg = await client.get(f"{svg_att['download_url']}?inline=true", headers=charlie_hdr)
            assert dl_svg.status_code == 200
            assert dl_svg.content == svg_bytes
            assert dl_svg.headers["x-content-type-options"] == "nosniff"
            assert dl_svg.headers["content-disposition"].startswith("attachment;")
            assert "filename*=UTF-8''" in dl_svg.headers["content-disposition"]
            assert dl_svg.headers["etag"] == f'"{svg_att["sha256"]}"'

            # PNG allows inline=true
            dl_png = await client.get(f"{png_att['download_url']}?inline=true", headers=charlie_hdr)
            assert dl_png.status_code == 200
            assert dl_png.content == png_bytes
            assert dl_png.headers["content-disposition"].startswith("inline;")

            # Charlie (unrelated workspace MEMBER) cannot delete Alice's attachment, but assignee Bob can
            assert (
                await client.delete(f"/api/v1/attachments/{svg_att['attachment_id']}", headers=charlie_hdr)
            ).status_code == 403

            # Admin overview reflects blob_backend + exact attachment counts & bytes
            stepup = await client.post(
                "/api/v1/admin/auth/step-up",
                json={"password": "password123"},
                headers=alice_hdr,
            )
            assert stepup.status_code == 200, stepup.text
            admin_hdr = {**alice_hdr, "X-Admin-Token": stepup.json()["admin_token"]}
            ov = await client.get("/api/v1/admin/overview", headers=admin_hdr)
            assert ov.status_code == 200
            ov_json = ov.json()
            assert ov_json["blob_backend"] == "local"
            assert ov_json["stats"]["total_attachments"] == 2
            assert ov_json["stats"]["attachment_size_bytes"] == len(svg_bytes) + len(png_bytes)

            # Assignee Bob deletes SVG -> blob deleted from disk, audit appended, overview decrements
            with container.uow_factory() as uow:
                svg_rec = uow.attachments.get(svg_att["attachment_id"])
                assert svg_rec is not None
                svg_obj_key = svg_rec.object_key
            assert container.blob_storage.exists(svg_obj_key) is True

            del_res = await client.delete(
                f"/api/v1/attachments/{svg_att['attachment_id']}",
                headers=bob_hdr,
            )
            assert del_res.status_code == 200
            assert del_res.json() == {"deleted": True, "attachment_id": svg_att["attachment_id"]}
            assert container.blob_storage.exists(svg_obj_key) is False

            aud_res = await client.get(f"/api/v1/tasks/{task_id}/history", headers=alice_hdr)
            actions = [a["action"] for a in aud_res.json()["items"]]
            assert "attachment_added" in actions
            assert "attachment_removed" in actions


def test_s3_blob_storage_boto3_stubber_crud_presign_and_factory(tmp_path: Path) -> None:
    with pytest.raises(ValueError, match="ONCUE_S3_BUCKET"):
        create_blob_storage(Settings(data_dir=tmp_path, blob_backend="s3", s3_bucket=""))

    boto_cfg = Config(signature_version="s3v4", s3={"addressing_style": "path"})
    s3_client: Any = boto3.client(
        "s3",
        endpoint_url="http://minio.internal:9000",
        region_name="us-east-1",
        aws_access_key_id="minioadmin",
        aws_secret_access_key="minioadmin",
        config=boto_cfg,
    )
    presign_client: Any = boto3.client(
        "s3",
        endpoint_url="https://files.example.com",
        region_name="us-east-1",
        aws_access_key_id="minioadmin",
        aws_secret_access_key="minioadmin",
        config=boto_cfg,
    )

    stubber = Stubber(s3_client)
    # 1. ensure_bucket_exists: head_bucket 404 -> create_bucket
    stubber.add_client_error("head_bucket", service_error_code="404", http_status_code=404)
    stubber.add_response("create_bucket", {}, {"Bucket": "oncue-bucket"})

    # 2. put_object
    stubber.add_response(
        "put_object",
        {"ETag": '"etag1"'},
        {
            "Bucket": "oncue-bucket",
            "Key": "prod/tasks/t1/att_1",
            "Body": b"hello-s3",
            "ContentType": "text/plain",
        },
    )

    # 3. head_object exists -> True & 404 -> False
    stubber.add_response("head_object", {}, {"Bucket": "oncue-bucket", "Key": "prod/tasks/t1/att_1"})
    stubber.add_client_error("head_object", service_error_code="404", http_status_code=404)

    # 4. get_object -> bytes, then NoSuchKey -> NotFoundError
    stubber.add_response(
        "get_object",
        {"Body": StreamingBody(BytesIO(b"hello-s3"), len(b"hello-s3"))},
        {"Bucket": "oncue-bucket", "Key": "prod/tasks/t1/att_1"},
    )
    stubber.add_client_error("get_object", service_error_code="NoSuchKey", http_status_code=404)

    # 5. delete_object
    stubber.add_response("delete_object", {}, {"Bucket": "oncue-bucket", "Key": "prod/tasks/t1/att_1"})

    with stubber:
        storage = S3BlobStorage(
            bucket="oncue-bucket",
            endpoint_url="http://minio.internal:9000",
            public_endpoint_url="https://files.example.com",
            region="us-east-1",
            key_prefix="prod",
            auto_create_bucket=True,
            client_override=s3_client,
            presign_client_override=presign_client,
        )
        assert storage.backend_id == "s3"
        storage.put("tasks/t1/att_1", b"hello-s3", content_type="text/plain")
        assert storage.exists("tasks/t1/att_1") is True
        assert storage.exists("tasks/t1/missing") is False
        assert storage.get("tasks/t1/att_1") == b"hello-s3"
        with pytest.raises(NotFoundError):
            storage.get("tasks/t1/missing")
        storage.delete("tasks/t1/att_1")

        presigned = storage.presign_get_url(
            "tasks/t1/att_1",
            filename="研发方案.pdf",
            content_type="application/pdf",
            inline=False,
            ttl_seconds=120,
        )
        assert presigned is not None
        assert presigned.startswith("https://files.example.com/oncue-bucket/prod/tasks/t1/att_1?")
        assert "X-Amz-Algorithm=AWS4-HMAC-SHA256" in presigned
        assert "X-Amz-Expires=120" in presigned
        assert "response-content-disposition=attachment" in presigned
        stubber.assert_no_pending_responses()

    # Non-us-east-1 bucket creation uses LocationConstraint
    eu_client: Any = boto3.client(
        "s3",
        region_name="eu-west-1",
        aws_access_key_id="k",
        aws_secret_access_key="s",
        config=boto_cfg,
    )
    eu_stub = Stubber(eu_client)
    eu_stub.add_client_error("head_bucket", service_error_code="NoSuchBucket", http_status_code=404)
    eu_stub.add_response(
        "create_bucket",
        {},
        {"Bucket": "eu-bucket", "CreateBucketConfiguration": {"LocationConstraint": "eu-west-1"}},
    )
    with eu_stub:
        S3BlobStorage(
            bucket="eu-bucket",
            region="eu-west-1",
            auto_create_bucket=True,
            client_override=eu_client,
            presign_client_override=eu_client,
        )
        eu_stub.assert_no_pending_responses()

    # create_blob_storage passes Settings fields into S3BlobStorage cleanly
    with patch("boto3.client", return_value=s3_client):
        created = create_blob_storage(
            Settings(
                data_dir=tmp_path,
                blob_backend="s3",
                s3_bucket="cfg-bucket",
                s3_endpoint_url="http://minio:9000",
                s3_region="us-east-1",
                s3_access_key_id="k",
                s3_secret_access_key="s",
                s3_auto_create_bucket=False,
            )
        )
        assert isinstance(created, S3BlobStorage)
        assert created.bucket == "cfg-bucket"


@pytest.mark.asyncio
async def test_download_endpoint_returns_302_redirect_when_presign_enabled(tmp_path: Path) -> None:
    boto_cfg = Config(signature_version="s3v4", s3={"addressing_style": "path"})
    s3_client: Any = boto3.client(
        "s3",
        endpoint_url="http://minio.internal:9000",
        region_name="us-east-1",
        aws_access_key_id="minioadmin",
        aws_secret_access_key="minioadmin",
        config=boto_cfg,
    )
    presign_client: Any = boto3.client(
        "s3",
        endpoint_url="https://cdn.example.com",
        region_name="us-east-1",
        aws_access_key_id="minioadmin",
        aws_secret_access_key="minioadmin",
        config=boto_cfg,
    )
    stubber = Stubber(s3_client)
    stubber.add_response(
        "put_object",
        {"ETag": '"etag-presign"'},
        {
            "Bucket": "oncue-presign",
            "Key": ANY,
            "Body": b"pdf-bytes",
            "ContentType": "application/pdf",
        },
    )

    s3_storage = S3BlobStorage(
        bucket="oncue-presign",
        endpoint_url="http://minio.internal:9000",
        public_endpoint_url="https://cdn.example.com",
        region="us-east-1",
        key_prefix="oncue",
        auto_create_bucket=False,
        client_override=s3_client,
        presign_client_override=presign_client,
    )

    with patch("oncue.api.deps.create_blob_storage", return_value=s3_storage):
        app = create_app(
            Settings(
                data_dir=tmp_path / "presign_data",
                blob_backend="s3",
                s3_bucket="oncue-presign",
                s3_presign_download=True,
                s3_presign_ttl_seconds=180,
            )
        )

    with stubber:
        async with app.router.lifespan_context(app), httpx.AsyncClient(
            transport=httpx.ASGITransport(app=app),
            base_url="http://testserver",
            follow_redirects=False,
        ) as client:
            _, alice_hdr = await _register_user(client, "alice", "林希")
            sc_id = (
                await client.post("/api/v1/scopes", json={"name": "交付组"}, headers=alice_hdr)
            ).json()["scope"]["scope_id"]
            t_id = (
                await client.post(
                    f"/api/v1/scopes/{sc_id}/tasks",
                    json={"title": "提交需求白皮书", "time_mode": "TBD"},
                    headers=alice_hdr,
                )
            ).json()["task"]["task_id"]

            up = await client.post(
                f"/api/v1/tasks/{t_id}/attachments",
                files={"file": ("whitepaper.pdf", b"pdf-bytes", "application/pdf")},
                headers=alice_hdr,
            )
            assert up.status_code == 200, up.text
            att = up.json()["attachment"]
            assert att["storage_backend"] == "s3"

            dl = await client.get(att["download_url"], headers=alice_hdr)
            assert dl.status_code == 302
            loc = dl.headers["location"]
            assert loc.startswith("https://cdn.example.com/oncue-presign/oncue/")
            assert "X-Amz-Expires=180" in loc
        stubber.assert_no_pending_responses()


@pytest.mark.live_s3
def test_live_s3_or_rustfs_roundtrip() -> None:
    endpoint = os.environ.get("ONCUE_TEST_S3_ENDPOINT", "").strip()
    bucket = os.environ.get("ONCUE_TEST_S3_BUCKET", "").strip()
    if not endpoint or not bucket:
        pytest.skip("ONCUE_TEST_S3_ENDPOINT and ONCUE_TEST_S3_BUCKET not set")

    storage = S3BlobStorage(
        bucket=bucket,
        endpoint_url=endpoint,
        region=os.environ.get("ONCUE_TEST_S3_REGION", "us-east-1"),
        access_key_id=os.environ.get("ONCUE_TEST_S3_ACCESS_KEY", "rustfsadmin"),
        secret_access_key=os.environ.get("ONCUE_TEST_S3_SECRET_KEY", "rustfsadmin"),
        key_prefix="oncue-live-test",
        force_path_style=True,
        auto_create_bucket=True,
    )
    key = "tasks/live/smoke"
    payload = b"oncue-rustfs-live-smoke"
    storage.put(key, payload, content_type="text/plain")
    try:
        assert storage.exists(key) is True
        assert storage.get(key) == payload
        url = storage.presign_get_url(key, filename="smoke.txt", content_type="text/plain")
        assert url and bucket in url
        resp = httpx.get(url, timeout=10.0)
        assert resp.status_code == 200
        assert resp.content == payload
        assert "smoke.txt" in resp.headers.get("content-disposition", "")
    finally:
        storage.delete(key)
        assert storage.exists(key) is False
