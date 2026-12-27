"""Minimal stateless Supabase PostgREST & Storage HTTP client for AssessOS."""
from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx
from dotenv import load_dotenv
from fastapi import HTTPException

load_dotenv(Path(__file__).resolve().parents[2] / ".env", override=False)

DEFAULT_BUCKET = "exam-sheets"
_SAFE = re.compile(r"[^A-Za-z0-9._-]+")


def sanitize_storage_segment(name: str, fallback: str = "sheet") -> str:
    cleaned = _SAFE.sub("_", (name or "").strip()).strip("._")
    return cleaned[:120] or fallback


class SupabaseError(RuntimeError):
    def __init__(self, status_code: int, message: str, code: str | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.message = message
        self.code = code


class SupabaseStore:
    def __init__(
        self,
        url: str | None = None,
        anon_key: str | None = None,
        bucket: str | None = None,
        timeout: float = 30.0,
    ) -> None:
        env = os.environ.get
        self.url = (url or env("SUPABASE_URL") or env("VITE_SUPABASE_URL") or "").rstrip("/")
        self.api_key = (
            anon_key
            or env("SUPABASE_SERVICE_ROLE_KEY")
            or env("SUPABASE_ANON_KEY")
            or env("VITE_SUPABASE_ANON_KEY")
            or ""
        ).strip()
        self.bucket = (
            bucket or env("SUPABASE_STORAGE_BUCKET") or env("VITE_SUPABASE_STORAGE_BUCKET") or DEFAULT_BUCKET
        ).strip()
        self.timeout = timeout
        self._client: httpx.Client | None = None

    @property
    def configured(self) -> bool:
        return bool(self.url and self.api_key)

    def _http(self) -> httpx.Client:
        if not self.configured:
            raise HTTPException(503, "Supabase is not configured.")
        if self._client is None:
            self._client = httpx.Client(timeout=self.timeout, transport=httpx.HTTPTransport(retries=2))
        return self._client

    def _req(self, method: str, path: str, *, extra_headers: dict[str, str] | None = None, **kwargs: Any) -> Any:
        headers = {"apikey": self.api_key, "Authorization": f"Bearer {self.api_key}"}
        if extra_headers:
            headers.update(extra_headers)
        try:
            resp = self._http().request(method, f"{self.url}{path}", headers=headers, **kwargs)
        except httpx.HTTPError as exc:
            raise HTTPException(502, f"Cannot reach Supabase: {exc}") from None
        if resp.status_code >= 400:
            code, msg = None, resp.text
            try:
                body = resp.json()
                if isinstance(body, dict):
                    code = body.get("code")
                    msg = body.get("message") or body.get("error") or msg
            except ValueError:
                pass
            raise SupabaseError(resp.status_code, str(msg), code=code)
        if resp.status_code == 204 or not resp.content:
            return None
        return resp.json() if "application/json" in resp.headers.get("content-type", "") else resp.content

    def select(self, table: str, *, columns: str = "*", params: dict[str, Any] | None = None) -> list[dict[str, Any]]:
        query = {"select": columns, **(params or {})}
        data = self._req("GET", f"/rest/v1/{table}", extra_headers={"Accept": "application/json"}, params=query)
        return data if isinstance(data, list) else []

    def insert(
        self,
        table: str,
        payload: dict[str, Any] | list[dict[str, Any]],
        *,
        upsert: bool = False,
        on_conflict: str | None = None,
        return_rows: bool = True,
    ) -> list[dict[str, Any]]:
        prefer = ["return=representation" if return_rows else "return=minimal"]
        if upsert:
            prefer.append("resolution=merge-duplicates")
        data = self._req(
            "POST",
            f"/rest/v1/{table}",
            extra_headers={"Content-Type": "application/json", "Prefer": ",".join(prefer)},
            params={"on_conflict": on_conflict} if on_conflict else None,
            json=payload,
        )
        return data if isinstance(data, list) else []

    def update(
        self,
        table: str,
        payload: dict[str, Any],
        *,
        params: dict[str, Any],
        return_rows: bool = True,
    ) -> list[dict[str, Any]]:
        prefer = "return=representation" if return_rows else "return=minimal"
        data = self._req(
            "PATCH",
            f"/rest/v1/{table}",
            extra_headers={"Content-Type": "application/json", "Prefer": prefer},
            params=params,
            json=payload,
        )
        return data if isinstance(data, list) else []

    def delete(self, table: str, *, params: dict[str, Any]) -> None:
        self._req("DELETE", f"/rest/v1/{table}", extra_headers={"Prefer": "return=minimal"}, params=params)

    def rpc(self, function_name: str, payload: dict[str, Any] | None = None) -> Any:
        return self._req(
            "POST",
            f"/rest/v1/rpc/{function_name}",
            extra_headers={"Content-Type": "application/json"},
            json=payload or {},
        )

    def public_url(self, storage_path: str | None) -> str | None:
        if not storage_path:
            return None
        return f"{self.url}/storage/v1/object/public/{self.bucket}/{quote(storage_path.lstrip('/'), safe='/')}"

    def upload_bytes(self, storage_path: str, content: bytes, content_type: str, *, upsert: bool = True) -> str:
        clean = storage_path.lstrip("/")
        self._req(
            "POST",
            f"/storage/v1/object/{self.bucket}/{quote(clean, safe='/')}",
            extra_headers={"Content-Type": content_type, "x-upsert": str(upsert).lower(), "cache-control": "31536000"},
            content=content,
        )
        return clean

    def download_bytes(self, storage_path: str) -> bytes:
        clean = storage_path.lstrip("/")
        if ".." in clean.split("/"):
            raise HTTPException(400, "Invalid storage path.")
        try:
            data = self._req("GET", f"/storage/v1/object/{self.bucket}/{quote(clean, safe='/')}")
            return data if isinstance(data, bytes) else b""
        except SupabaseError as exc:
            if exc.status_code in (400, 404):
                raise HTTPException(404, "Answer sheet image not found in storage.") from None
            raise
