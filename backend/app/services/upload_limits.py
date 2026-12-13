"""Upload size limits: one place for the rule, the request guard and the capped read.

The guard stops a request body as soon as it passes the limit, whether or not the client
sent a Content-Length header. Routes then read the file in chunks and stop at the limit,
so a file is never read whole before its size is known.
"""

from __future__ import annotations

import json

from fastapi import HTTPException, UploadFile

from app.config import settings

MB = 1024 * 1024
# Room for the multipart boundaries and the small form fields sent with a file.
MULTIPART_ENVELOPE_ALLOWANCE_BYTES = MB
READ_CHUNK_BYTES = MB

_UPLOAD_PATHS = ("/api/backup/restore", "/api/plugins/preview-install", "/api/plugins/install")
_UPLOAD_PATH_PREFIXES = ("/api/import/",)
_UPLOAD_PATH_SUFFIXES = ("/documents", "/quote-documents")
_BODY_METHODS = frozenset({"POST", "PUT", "PATCH"})


def upload_limit_mb(path: str) -> int:
    """The file size limit in MB for an upload to *path*."""
    if path.startswith("/api/plugins/"):
        return settings.MAX_PLUGIN_PACKAGE_SIZE_MB
    return settings.MAX_UPLOAD_SIZE_MB


def too_large_detail(limit_mb: int) -> str:
    return f"File exceeds the maximum allowed size of {limit_mb} MB."


def too_large(limit_mb: int) -> HTTPException:
    return HTTPException(status_code=413, detail=too_large_detail(limit_mb))


def _is_upload_request(method: str, path: str, content_type: str) -> bool:
    if method not in _BODY_METHODS:
        return False
    if content_type.lower().startswith("multipart/form-data"):
        return True
    return (
        path in _UPLOAD_PATHS
        or path.startswith(_UPLOAD_PATH_PREFIXES)
        or path.endswith(_UPLOAD_PATH_SUFFIXES)
    )


async def read_upload(file: UploadFile, limit_mb: int | None = None) -> bytes:
    """Read *file* in chunks, raising 413 as soon as it passes *limit_mb*."""
    limit_mb = settings.MAX_UPLOAD_SIZE_MB if limit_mb is None else limit_mb
    max_bytes = limit_mb * MB
    parts: list[bytes] = []
    total = 0
    while chunk := await file.read(READ_CHUNK_BYTES):
        total += len(chunk)
        if total > max_bytes:
            raise too_large(limit_mb)
        parts.append(chunk)
    return b"".join(parts)


class _BodyTooLarge(Exception):
    pass


class UploadSizeLimitMiddleware:
    """Answer 413 once an upload request body passes the limit, before it is all read."""

    def __init__(self, app) -> None:
        self.app = app

    async def __call__(self, scope, receive, send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        headers = {key.lower(): value for key, value in scope.get("headers", [])}
        path = scope.get("path", "")
        content_type = headers.get(b"content-type", b"").decode("latin-1")
        if not _is_upload_request(scope.get("method", ""), path, content_type):
            await self.app(scope, receive, send)
            return

        limit_mb = upload_limit_mb(path)
        max_bytes = limit_mb * MB + MULTIPART_ENVELOPE_ALLOWANCE_BYTES
        try:
            declared = int(headers.get(b"content-length", b"0").decode("latin-1") or 0)
        except ValueError:
            declared = 0
        if declared > max_bytes:
            await _send_too_large(send, limit_mb)
            return

        received = 0
        exceeded = False
        response_started = False

        async def limited_receive():
            nonlocal received, exceeded
            if exceeded:
                return {"type": "http.disconnect"}
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > max_bytes:
                    exceeded = True
                    raise _BodyTooLarge()
            return message

        async def guarded_send(message) -> None:
            nonlocal response_started
            if exceeded and not response_started:
                # Whatever the app makes of the cut-off body, the answer is 413.
                return
            if message["type"] == "http.response.start":
                response_started = True
            await send(message)

        try:
            await self.app(scope, limited_receive, guarded_send)
        except Exception:
            if not exceeded:
                raise
        if exceeded and not response_started:
            await _send_too_large(send, limit_mb)


async def _send_too_large(send, limit_mb: int) -> None:
    body = json.dumps({"detail": too_large_detail(limit_mb)}).encode()
    await send(
        {
            "type": "http.response.start",
            "status": 413,
            "headers": [
                (b"content-type", b"application/json"),
                (b"content-length", str(len(body)).encode()),
                (b"connection", b"close"),
            ],
        }
    )
    await send({"type": "http.response.body", "body": body})
