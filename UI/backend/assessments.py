"""Persistent exam catalog and grading batches backed by Supabase Database & Storage."""
from __future__ import annotations

from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
from typing import Annotated, Any, Callable, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field

from UI.backend.supabase_store import (
    SupabaseError,
    SupabaseStore,
    sanitize_storage_segment,
)

MAX_FILE_BYTES = 10 * 1024 * 1024


class ExamInput(BaseModel):
    course: str = Field(min_length=1, max_length=120)
    title: str = Field(min_length=1, max_length=160)
    size: Literal[20, 40]
    max_score: Literal[10, 100] = 10
    keys: dict[str, list[str]]
    revision: int = 0


class TrashSelection(BaseModel):
    ids: list[str] = Field(min_length=1)
    trashed: bool


class PaperInput(BaseModel):
    path: str = Field(min_length=1, max_length=1024)
    code: str
    answer_code: str


class BatchInput(BaseModel):
    id: UUID
    exam_id: str
    revision: int
    name: str = Field(min_length=1, max_length=160)
    papers: list[PaperInput] = Field(min_length=1)


def exam_record(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "course": row["course"],
        "title": row["title"],
        "size": row["size"],
        "keys": row["keys"],
        "revision": row["revision"],
        "max_score": row.get("max_score", 10),
    }


def snapshot_exam(snapshot: dict[str, Any]) -> dict[str, Any]:
    exam = dict(snapshot)
    exam.setdefault("max_score", 10)
    return exam


def _is_unique_violation(exc: SupabaseError) -> bool:
    return exc.code == "23505" or exc.status_code == 409


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def assessment_routes(
    store: SupabaseStore,
    grade_sheet_bytes: Callable[..., tuple[dict[str, Any], bytes | None]],
) -> APIRouter:
    router = APIRouter(prefix="/api")

    @router.get("/exams")
    def exams():
        rows = store.select("exams", columns="id,course,title,size,max_score,keys,revision")
        rows.sort(key=lambda r: (r["course"].lower(), r["title"].lower()))
        return [exam_record(row) for row in rows]

    def save_exam(body: ExamInput, ident: str | None = None):
        name, title = body.course.strip(), body.title.strip()
        if not name or not title or not body.keys:
            raise HTTPException(422, "Enter a course, an exam title and a complete answer key.")
        for code, answers in body.keys.items():
            if (
                not code.strip()
                or code != code.strip()
                or len(code) > 80
                or len(answers) != body.size
                or any(a not in ("A", "B", "C", "D") for a in answers)
            ):
                raise HTTPException(422, f"Each exam code needs {body.size} answers from A to D.")

        existing_rows = store.select("exams", columns="course")
        for existing in existing_rows:
            if existing["course"].lower() == name.lower():
                name = existing["course"]
                break

        try:
            if ident is None:
                ident = str(uuid4())
                inserted = store.insert(
                    "exams",
                    {
                        "id": ident,
                        "course": name,
                        "title": title,
                        "size": body.size,
                        "max_score": body.max_score,
                        "keys": body.keys,
                        "revision": 1,
                    },
                )
                return exam_record(inserted[0])

            update_payload: dict[str, Any] = {
                "course": name,
                "title": title,
                "size": body.size,
                "keys": body.keys,
                "revision": body.revision + 1,
            }
            if "max_score" in body.model_fields_set:
                update_payload["max_score"] = body.max_score
            updated = store.update(
                "exams",
                update_payload,
                params={"id": f"eq.{ident}", "revision": f"eq.{body.revision}"},
            )
            if not updated:
                raise HTTPException(409, "The exam changed. Reload its keys before saving.")
            return exam_record(updated[0])
        except SupabaseError as exc:
            if _is_unique_violation(exc):
                raise HTTPException(409, "This course already has an exam with that title.") from None
            raise HTTPException(502, f"Database error: {exc.message}") from None

    @router.post("/exams")
    def create_exam(body: ExamInput):
        return save_exam(body)

    @router.put("/exams/{ident}")
    def edit_exam(ident: str, body: ExamInput):
        return save_exam(body, ident)

    @router.post("/batches")
    def create_batch(body: BatchInput):
        ident = str(body.id)
        batch_name = body.name.strip()
        manifest = [p.model_dump() for p in body.papers]

        existing = store.select(
            "grading_batches",
            columns="id,exam_id,name,manifest",
            params={"id": f"eq.{ident}"},
        )
        if existing:
            old = existing[0]
            if (old["exam_id"], old["manifest"], old["name"]) != (body.exam_id, manifest, batch_name):
                raise HTTPException(409, "Batch ID already belongs to another selection.")
            return {"id": ident}

        exam_rows = store.select(
            "exams",
            columns="id,course,title,size,max_score,keys,revision",
            params={"id": f"eq.{body.exam_id}"},
        )
        if not exam_rows or exam_rows[0]["revision"] != body.revision:
            raise HTTPException(409, "Reload the current exam and its answer keys before grading.")
        exam = exam_record(exam_rows[0])

        if not batch_name or len({p.path for p in body.papers}) != len(body.papers):
            raise HTTPException(422, "Enter a batch name and use unique sheet paths.")
        for p in body.papers:
            if p.answer_code not in exam["keys"] or p.code not in (p.answer_code, "No exam code"):
                raise HTTPException(422, "Confirm an answer key for every selected sheet.")

        try:
            store.insert(
                "grading_batches",
                {
                    "id": ident,
                    "exam_id": body.exam_id,
                    "name": batch_name,
                    "snapshot": exam,
                    "manifest": manifest,
                },
                return_rows=False,
            )
        except SupabaseError as exc:
            if _is_unique_violation(exc):
                old_rows = store.select(
                    "grading_batches",
                    columns="id,exam_id,name,manifest",
                    params={"id": f"eq.{ident}"},
                )
                if old_rows and (
                    old_rows[0]["exam_id"],
                    old_rows[0]["manifest"],
                    old_rows[0]["name"],
                ) == (body.exam_id, manifest, batch_name):
                    return {"id": ident}
                raise HTTPException(409, "Batch ID already belongs to another selection.") from None
            raise HTTPException(502, f"Database error: {exc.message}") from None

        try:
            store.insert(
                "batch_papers",
                [
                    {
                        "batch_id": ident,
                        "path": p.path,
                        "code": p.code,
                        "answer_code": p.answer_code,
                    }
                    for p in body.papers
                ],
                return_rows=False,
            )
        except SupabaseError as exc:
            try:
                store.delete("grading_batches", params={"id": f"eq.{ident}"})
            except Exception:
                pass
            raise HTTPException(502, f"Database error: {exc.message}") from None

        return {"id": ident}

    @router.get("/history/folders")
    def history_folders(course: str = "", trashed: bool = False):
        return store.rpc("get_history_folders", {"p_course": course, "p_trashed": trashed})

    @router.post("/history/trash")
    def change_trash(body: TrashSelection):
        unique_ids = list(dict.fromkeys(body.ids))
        validated_ids: list[str] = []
        for ident in unique_ids:
            try:
                validated_ids.append(str(UUID(ident)))
            except ValueError:
                raise HTTPException(404, "Batch not found.") from None

        existing = store.select(
            "grading_batches",
            columns="id,trashed_at",
            params={"id": f"in.({','.join(validated_ids)})"},
        )
        by_id = {row["id"]: row for row in existing}
        if len(by_id) != len(validated_ids):
            raise HTTPException(404, "Batch not found.")

        now_iso = _utc_now_iso()
        for ident in validated_ids:
            row = by_id[ident]
            if body.trashed:
                if row["trashed_at"] is None:
                    store.update(
                        "grading_batches",
                        {"trashed_at": now_iso},
                        params={"id": f"eq.{ident}"},
                        return_rows=False,
                    )
            else:
                if row["trashed_at"] is not None:
                    store.update(
                        "grading_batches",
                        {"trashed_at": None},
                        params={"id": f"eq.{ident}"},
                        return_rows=False,
                    )
        return {"updated": len(validated_ids)}

    @router.get("/history/courses")
    def history_courses():
        return store.rpc("get_history_courses", {})

    @router.get("/history/papers")
    def history_papers(course: str):
        return store.rpc("get_history_papers", {"p_course": course})

    @router.get("/batches")
    def batches(exam_id: str):
        return store.rpc("get_exam_batches", {"p_exam_id": exam_id})

    @router.get("/batches/{ident}")
    def batch(ident: str):
        try:
            batch_uuid = str(UUID(ident))
        except ValueError:
            raise HTTPException(404, "Batch not found.") from None

        rows = store.select(
            "grading_batches",
            columns="id,name,snapshot",
            params={"id": f"eq.{batch_uuid}", "trashed_at": "is.null"},
        )
        if not rows:
            raise HTTPException(404, "Batch not found.")
        b = rows[0]
        papers = store.select(
            "batch_papers",
            columns="path,code,answer_code,status,error,score,correct,graded_at",
            params={"batch_id": f"eq.{batch_uuid}", "order": "seq.asc"},
        )
        return {
            "id": batch_uuid,
            "name": b["name"],
            "exam": snapshot_exam(b["snapshot"]),
            "papers": papers,
        }

    def saved_result(row: dict[str, Any]) -> dict[str, Any]:
        grade = dict(row["grade_json"])
        grade.setdefault("max_score", 10)
        return {
            "exam_code": row["code"],
            "grade": grade,
            "annotated_sheet": store.public_url(row.get("graded_storage_path")),
            "original_url": store.public_url(row.get("original_storage_path")),
        }

    @router.get("/batches/{ident}/paper")
    def paper(ident: str, path: str):
        try:
            batch_uuid = str(UUID(ident))
        except ValueError:
            raise HTTPException(404, "Saved sheet not found.") from None

        rows = store.select(
            "batch_papers",
            columns="code,grade_json,graded_storage_path,original_storage_path",
            params={
                "batch_id": f"eq.{batch_uuid}",
                "path": f"eq.{path}",
                "status": "eq.graded",
            },
        )
        if not rows:
            raise HTTPException(404, "Saved sheet not found.")
        return saved_result(rows[0])

    @router.post("/batches/{ident}/grade")
    def grade_batch(
        ident: str,
        path: Annotated[str, Form()],
        already_aligned: Annotated[bool, Form()] = False,
        file: Annotated[UploadFile | None, File()] = None,
        storage_path: Annotated[str | None, Form()] = None,
    ):
        try:
            batch_uuid = str(UUID(ident))
        except ValueError:
            raise HTTPException(404, "Sheet is not in this batch.") from None

        batch_rows = store.select(
            "grading_batches",
            columns="id,snapshot,trashed_at",
            params={"id": f"eq.{batch_uuid}", "trashed_at": "is.null"},
        )
        if not batch_rows:
            raise HTTPException(404, "Sheet is not in this batch.")

        paper_rows = store.select(
            "batch_papers",
            columns="batch_id,path,code,answer_code,status,grade_json,graded_storage_path,original_storage_path,digest",
            params={"batch_id": f"eq.{batch_uuid}", "path": f"eq.{path}"},
        )
        if not paper_rows:
            raise HTTPException(404, "Sheet is not in this batch.")

        row = paper_rows[0]
        exam = snapshot_exam(batch_rows[0]["snapshot"])

        clean_storage_path = (storage_path or "").strip().lstrip("/") or None
        if clean_storage_path:
            source = store.download_bytes(clean_storage_path)
            if len(source) > MAX_FILE_BYTES:
                raise HTTPException(413, "Image exceeds the 10 MB limit.")
        elif file is not None:
            file.file.seek(0)
            source = file.file.read(MAX_FILE_BYTES + 1)
            if len(source) > MAX_FILE_BYTES:
                raise HTTPException(413, "Image exceeds the 10 MB limit.")
        else:
            raise HTTPException(422, "Provide either an uploaded file or a Supabase storage_path.")

        digest = sha256(source).hexdigest()
        if row["status"] == "graded":
            if row["digest"] != digest:
                raise HTTPException(409, "A different image already occupies this sheet in the batch.")
            return saved_result(row)

        try:
            result, annotated_jpeg = grade_sheet_bytes(
                source,
                filename=Path(path).name,
                exam_code=row["code"],
                choices=exam["keys"][row["answer_code"]],
                confirmed_form20=True,
                form_size=exam["size"],
                already_aligned=already_aligned,
                include_preview=True,
                max_score=exam["max_score"],
            )
        except HTTPException as exc:
            store.update(
                "batch_papers",
                {"status": "error", "error": str(exc.detail)},
                params={
                    "batch_id": f"eq.{batch_uuid}",
                    "path": f"eq.{path}",
                    "status": "neq.graded",
                },
                return_rows=False,
            )
            raise

        grade = result["grade"]
        orig_ext = ".png" if source.startswith(b"\x89PNG") else ".jpg"
        orig_mime = "image/png" if orig_ext == ".png" else "image/jpeg"
        if clean_storage_path:
            original_storage_path = clean_storage_path
        else:
            safe_name = sanitize_storage_segment(Path(path).name, f"sheet{orig_ext}")
            original_storage_path = f"originals/{batch_uuid}/{digest[:16]}_{safe_name}"
            store.upload_bytes(original_storage_path, source, orig_mime)

        graded_storage_path: str | None = None
        if annotated_jpeg:
            safe_stem = sanitize_storage_segment(Path(path).stem, "sheet")
            graded_storage_path = f"graded/{batch_uuid}/{digest[:16]}_{safe_stem}.jpg"
            store.upload_bytes(graded_storage_path, annotated_jpeg, "image/jpeg")

        batch_check = store.select(
            "grading_batches",
            columns="trashed_at",
            params={"id": f"eq.{batch_uuid}"},
        )
        if not batch_check or batch_check[0]["trashed_at"] is not None:
            raise HTTPException(409, "Restore this batch before grading.")

        updated = store.update(
            "batch_papers",
            {
                "status": "graded",
                "error": None,
                "score": grade["final_score"],
                "correct": grade["correct"],
                "grade_json": grade,
                "original_storage_path": original_storage_path,
                "graded_storage_path": graded_storage_path,
                "already_aligned": bool(already_aligned),
                "digest": digest,
                "graded_at": _utc_now_iso(),
            },
            params={
                "batch_id": f"eq.{batch_uuid}",
                "path": f"eq.{path}",
                "status": "neq.graded",
            },
        )
        if not updated:
            stored_rows = store.select(
                "batch_papers",
                columns="code,grade_json,graded_storage_path,original_storage_path,digest",
                params={"batch_id": f"eq.{batch_uuid}", "path": f"eq.{path}"},
            )
            if not stored_rows or stored_rows[0]["digest"] != digest:
                raise HTTPException(409, "A different image already occupies this sheet.")
            return saved_result(stored_rows[0])

        return {
            **result,
            "annotated_sheet": store.public_url(graded_storage_path),
            "original_url": store.public_url(original_storage_path),
        }

    @router.get("/batches/{ident}/original")
    def original(ident: str, path: str):
        try:
            batch_uuid = str(UUID(ident))
        except ValueError:
            raise HTTPException(404, "Original sheet not found.") from None

        rows = store.select(
            "batch_papers",
            columns="original_storage_path",
            params={"batch_id": f"eq.{batch_uuid}", "path": f"eq.{path}"},
        )
        if not rows or not rows[0].get("original_storage_path"):
            raise HTTPException(404, "Original sheet not found.")
        url = store.public_url(rows[0]["original_storage_path"])
        if not url:
            raise HTTPException(404, "Original sheet not found.")
        return RedirectResponse(url=url, status_code=307)

    return router
