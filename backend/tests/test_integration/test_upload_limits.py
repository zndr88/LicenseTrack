"""Upload size limit: enforced while the body is read, with or without Content-Length."""

import io

import pytest
from fastapi import HTTPException, UploadFile

from app.config import settings
from app.services import upload_limits
from app.services.upload_limits import MB, read_upload


async def _chunks(total_bytes: int, chunk: int = 256 * 1024):
    sent = 0
    while sent < total_bytes:
        size = min(chunk, total_bytes - sent)
        sent += size
        yield b"x" * size


def _multipart(boundary: str, filename: str, payload_bytes: int):
    """A multipart body streamed in chunks, so the client sends no Content-Length."""

    async def body():
        yield (
            f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{filename}\"\r\n"
            "Content-Type: application/octet-stream\r\n\r\n"
        ).encode()
        async for part in _chunks(payload_bytes):
            yield part
        yield f"\r\n--{boundary}--\r\n".encode()

    return body()


@pytest.fixture
def one_mb_limit(monkeypatch):
    monkeypatch.setattr(settings, "MAX_UPLOAD_SIZE_MB", 1)
    monkeypatch.setattr(upload_limits, "MULTIPART_ENVELOPE_ALLOWANCE_BYTES", 64 * 1024)


async def test_streamed_upload_without_content_length_is_stopped(test_app, auth_headers, one_mb_limit):
    boundary = "ltboundary"
    resp = await test_app.post(
        "/api/backup/restore",
        content=_multipart(boundary, "backup.zip", 3 * MB),
        headers={**auth_headers, "content-type": f"multipart/form-data; boundary={boundary}"},
    )

    assert resp.status_code == 413
    assert resp.json() == {"detail": "File exceeds the maximum allowed size of 1 MB."}


async def test_csv_import_has_the_upload_limit(test_app, auth_headers, one_mb_limit):
    boundary = "ltboundary"
    resp = await test_app.post(
        "/api/import/analyze",
        content=_multipart(boundary, "licenses.csv", 3 * MB),
        headers={**auth_headers, "content-type": f"multipart/form-data; boundary={boundary}"},
    )

    assert resp.status_code == 413


@pytest.mark.parametrize(
    ("method", "path", "content_type", "expected"),
    [
        ("POST", "/api/backup/restore", "application/json", True),
        ("POST", "/api/import/preview", "", True),
        ("POST", "/api/pending-orders/4/convert", "multipart/form-data; boundary=x", True),
        ("PUT", "/api/contracts/2/documents", "", True),
        ("POST", "/api/licenses", "application/json", False),
        ("GET", "/api/backup/restore", "", False),
    ],
)
def test_which_requests_count_as_uploads(method, path, content_type, expected):
    assert upload_limits._is_upload_request(method, path, content_type) is expected


async def test_small_streamed_upload_still_reaches_the_route(test_app, auth_headers, one_mb_limit):
    boundary = "ltboundary"
    resp = await test_app.post(
        "/api/import/analyze",
        content=_multipart(boundary, "licenses.csv", 10),
        headers={**auth_headers, "content-type": f"multipart/form-data; boundary={boundary}"},
    )

    # The route ran and judged the file itself; the guard did not answer.
    assert resp.status_code != 413


async def test_declared_oversized_content_length_is_refused_up_front(test_app, auth_headers, one_mb_limit):
    resp = await test_app.post(
        "/api/licenses/1/documents",
        content=b"small",
        headers={**auth_headers, "content-length": str(5 * MB)},
    )

    assert resp.status_code == 413


async def test_ordinary_json_requests_are_not_limited(test_app, auth_headers, one_mb_limit):
    resp = await test_app.get("/api/licenses", headers=auth_headers)

    assert resp.status_code == 200


async def test_read_upload_stops_at_the_limit():
    upload = UploadFile(file=io.BytesIO(b"x" * (2 * MB)), filename="big.bin")

    with pytest.raises(HTTPException) as exc_info:
        await read_upload(upload, 1)

    assert exc_info.value.status_code == 413
    # It stopped soon after the limit rather than reading the whole file.
    assert upload.file.tell() <= MB + upload_limits.READ_CHUNK_BYTES


async def test_read_upload_returns_a_file_within_the_limit():
    upload = UploadFile(file=io.BytesIO(b"abc" * 1000), filename="small.bin")

    assert await read_upload(upload, 1) == b"abc" * 1000
