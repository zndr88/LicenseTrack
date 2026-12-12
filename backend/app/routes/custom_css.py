"""Serve the operator's company stylesheet.

The file lives outside the application folder, so it survives updates. By
default it is ``custom.css`` beside the storage folder (``/data/custom.css`` in
the container); ``CUSTOM_CSS_PATH`` points elsewhere. A missing or unreadable
file is served as an empty stylesheet, so the page never shows an error for it.
"""

from pathlib import Path

from fastapi import APIRouter, Response
from fastapi.concurrency import run_in_threadpool

from app.config import settings

router = APIRouter(tags=["custom-css"])


def custom_css_path() -> Path:
    if settings.CUSTOM_CSS_PATH:
        return Path(settings.CUSTOM_CSS_PATH)
    return Path(settings.STORAGE_PATH).resolve().parent / "custom.css"


def _read_custom_css() -> bytes:
    try:
        return custom_css_path().read_bytes()
    except OSError:
        return b""


@router.get("/custom.css", include_in_schema=False)
async def get_custom_css() -> Response:
    """Serve the stylesheet; public because the sign-in page uses it too."""
    content = await run_in_threadpool(_read_custom_css)
    return Response(content, media_type="text/css", headers={"Cache-Control": "no-cache"})
