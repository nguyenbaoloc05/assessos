"""Authenticated entry point for a single hosted AssessOS instance."""

import base64
import binascii
import os
import secrets

import uvicorn
from fastapi import Request
from fastapi.responses import PlainTextResponse


def create_app():
    username = os.environ.get("OMR_USERNAME", "")
    password = os.environ.get("OMR_PASSWORD", "")
    origin = (os.environ.get("OMR_PUBLIC_URL") or os.environ.get("RENDER_EXTERNAL_URL", "")).rstrip("/")

    if not username or ":" in username or len(password) < 16:
        raise RuntimeError("Set OMR_USERNAME and OMR_PASSWORD (at least 16 characters).")
    if not origin.startswith("https://"):
        raise RuntimeError("Set OMR_PUBLIC_URL to the HTTPS address of this service.")
    if not os.environ.get("OMR_WEB_DATA"):
        raise RuntimeError("Set OMR_WEB_DATA to the directory mounted on the persistent disk.")

    from UI.backend.main import app

    expected = f"{username}:{password}".encode("utf-8")

    @app.middleware("http")
    async def require_credentials(request: Request, call_next):
        if request.method == "GET" and request.url.path == "/api/health":
            return await call_next(request)

        scheme, _, token = request.headers.get("authorization", "").partition(" ")
        try:
            supplied = base64.b64decode(token, validate=True) if scheme.lower() == "basic" else b""
        except (binascii.Error, ValueError):
            supplied = b""

        if not secrets.compare_digest(supplied, expected):
            return PlainTextResponse(
                "AssessOS sign-in required.",
                status_code=401,
                headers={
                    "WWW-Authenticate": 'Basic realm="AssessOS", charset="UTF-8"',
                    "Cache-Control": "no-store",
                },
            )

        if request.method not in {"GET", "HEAD", "OPTIONS"}:
            origin_header = request.headers.get("origin")
            if (origin_header is not None and origin_header != origin) or (
                request.headers.get("sec-fetch-site") in {"cross-site", "same-site"}
            ):
                return PlainTextResponse("Cross-origin update blocked.", status_code=403)

        response = await call_next(request)
        response.headers["Cache-Control"] = "private, no-store"
        return response

    return app


if __name__ == "__main__":
    uvicorn.run(create_app(), host="0.0.0.0", port=int(os.environ.get("PORT", "10000")))
