"""Stateless Supabase PostgREST and Storage client for AssessOS."""
from __future__ import annotations

import os
import re
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx
from dotenv import load_dotenv
from fastapi import HTTPException

ROOT = Path(__file__).resolve().parents[2]
load_dotenv(ROOT / ".env", override=False)

DEFAULT_BUCKET = "exam-sheets"
_SAFE_SEGMENT = re.compile(r"[^A-Za-z0-9._-]+")


def sanitize_storage_segment(name: str, fallback: str = "sheet") -> str:
    cleaned = _SAFE_SEGMENT.sub("_", (name or "").strip()).strip("._")
    return cleaned[:120] or fallback


class SupabaseError(RuntimeError):
    def __init__(self, status_code: int, message: str, code: str | None = None) -> None:
        super().__init__(message)
        self.status_code = status_code
        self.message = message
        self.code = code


class SupabaseStore:
    """Thin HTTP client over Supabase PostgREST (/rest/v1) and Storage (/storage/v1)."""

    def __init__(
        self,
        url: str | None = None,
        anon_key: str | None = None,
        bucket: str | None = None,
        timeout: float = 30.0,
    ) -> None:
        raw_url = url or os.environ.get("SUPABASE_URL") or os.environ.get("VITE_SUPABASE_URL") or ""
        raw_key = (
            anon_key
            or os.environ.get("SUPABASE_SERVICE_ROLE_KEY")
            or os.environ.get("SUPABASE_ANON_KEY")
            or os.environ.get("VITE_SUPABASE_ANON_KEY")
            or ""
        )
        self.url = raw_url.rstrip("/")
        self.api_key = raw_key.strip()
        self.bucket = (
            bucket
            or os.environ.get("SUPABASE_STORAGE_BUCKET")
            or os.environ.get("VITE_SUPABASE_STORAGE_BUCKET")
            or DEFAULT_BUCKET
        ).strip()
        self.timeout = timeout
        self._client: httpx.Client | None = None

    @property
    def configured(self) -> bool:
        return bool(self.url and self.api_key)

    def _require_config(self) -> None:
        if not self.configured:
            raise HTTPException(
                503,
                "Supabase is not configured. Set SUPABASE_URL and SUPABASE_ANON_KEY.",
            )

    def _client_instance(self) -> httpx.Client:
        if self._client is None:
            self._client = httpx.Client(timeout=self.timeout)
        return self._client

    def _headers(self, extra: dict[str, str] | None = None) -> dict[str, str]:
        self._require_config()
        headers = {
            "apikey": self.api_key,
            "Authorization": f"Bearer {self.api_key}",
        }
        if extra:
            headers.update(extra)
        return headers

    def _handle_response(self, resp: httpx.Response) -> Any:
        if resp.status_code >= 400:
            code = None
            message = resp.text
            try:
                payload = resp.json()
                if isinstance(payload, dict):
                    code = payload.get("code")
                    message = payload.get("message") or payload.get("error") or message
            except ValueError:
                pass
            raise SupabaseError(resp.status_code, str(message), code=code)
        if resp.status_code == 204 or not resp.content:
            return None
        return resp.json()

    # ---------- PostgREST helpers ----------

    def select(
        self,
        table: str,
        *,
        columns: str = "*",
        params: dict[str, Any] | None = None,
    ) -> list[dict[str, Any]]:
        query: dict[str, Any] = {"select": columns}
        if params:
            query.update(params)
        resp = self._client_instance().get(
            f"{self.url}/rest/v1/{table}",
            headers=self._headers({"Accept": "application/json"}),
            params=query,
        )
        data = self._handle_response(resp)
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
        prefer_parts = ["return=representation" if return_rows else "return=minimal"]
        if upsert:
            prefer_parts.append("resolution=merge-duplicates")
        params = {"on_conflict": on_conflict} if on_conflict else None
        resp = self._client_instance().post(
            f"{self.url}/rest/v1/{table}",
            headers=self._headers({
                "Content-Type": "application/json",
                "Prefer": ",".join(prefer_parts),
            }),
            params=params,
            json=payload,
        )
        data = self._handle_response(resp)
        return data if isinstance(data, list) else []

    def update(
        self,
        table: str,
        payload: dict[str, Any],
        *,
        params: dict[str, Any],
        return_rows: bool = True,
    ) -> list[dict[str, Any]]:
        resp = self._client_instance().patch(
            f"{self.url}/rest/v1/{table}",
            headers=self._headers({
                "Content-Type": "application/json",
                "Prefer": "return=representation" if return_rows else "return=minimal",
            }),
            params=params,
            json=payload,
        )
        data = self._handle_response(resp)
        return data if isinstance(data, list) else []

    def delete(self, table: str, *, params: dict[str, Any]) -> None:
        resp = self._client_instance().delete(
            f"{self.url}/rest/v1/{table}",
            headers=self._headers({"Prefer": "return=minimal"}),
            params=params,
        )
        self._handle_response(resp)

    def rpc(self, function_name: str, payload: dict[str, Any] | None = None) -> Any:
        resp = self._client_instance().post(
            f"{self.url}/rest/v1/rpc/{function_name}",
            headers=self._headers({"Content-Type": "application/json"}),
            json=payload or {},
        )
        return self._handle_response(resp)

    # ---------- Storage helpers ----------

    def public_url(self, storage_path: str | None) -> str | None:
        if not storage_path:
            return None
        cleaned = storage_path.lstrip("/")
        encoded = quote(cleaned, safe="/")
        return f"{self.url}/storage/v1/object/public/{self.bucket}/{encoded}"

    def upload_bytes(
        self,
        storage_path: str,
        content: bytes,
        content_type: str,
        *,
        upsert: bool = True,
    ) -> str:
        cleaned = storage_path.lstrip("/")
        encoded = quote(cleaned, safe="/")
        resp = self._client_instance().post(
            f"{self.url}/storage/v1/object/{self.bucket}/{encoded}",
            headers=self._headers({
                "Content-Type": content_type,
                "x-upsert": "true" if upsert else "false",
                "cache-control": "31536000",
            }),
            content=content,
        )
        self._handle_response(resp)
        return cleaned

    def download_bytes(self, storage_path: str) -> bytes:
        cleaned = storage_path.lstrip("/")
        if ".." in cleaned.split("/"):
            raise HTTPException(400, "Invalid storage path.")
        encoded = quote(cleaned, safe="/")
        resp = self._client_instance().get(
            f"{self.url}/storage/v1/object/{self.bucket}/{encoded}",
            headers=self._headers(),
        )
        if resp.status_code in (400, 404):
            raise HTTPException(404, "Answer sheet image not found in storage.")
        if resp.status_code >= 400:
            raise SupabaseError(resp.status_code, resp.text)
        return resp.content
