"""Lean Exam Catalog, Batch Grading & History API backed by Supabase."""
from __future__ import annotations

from datetime import datetime, timezone
from hashlib import sha256
from pathlib import Path
from typing import Annotated, Any, Callable, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, File, Form, HTTPException, UploadFile
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field

from UI.backend.supabase_store import SupabaseError, SupabaseStore, sanitize_storage_segment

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


def _exam_dto(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "id": row["id"],
        "course": row["course"],
        "title": row["title"],
        "size": row["size"],
        "keys": row["keys"],
        "revision": row["revision"],
        "max_score": row.get("max_score", 10),
    }


def _parse_uuid(raw: str, err: str) -> str:
    try:
        return str(UUID(raw))
    except ValueError:
        raise HTTPException(404, err) from None


def _is_unique(exc: SupabaseError) -> bool:
    return exc.code == "23505" or exc.status_code == 409


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def assessment_routes(
    store: SupabaseStore,
    grade_sheet_bytes: Callable[..., tuple[dict[str, Any], bytes | None]],
) -> APIRouter:
    router = APIRouter(prefix="/api")

    def _saved_result(row: dict[str, Any]) -> dict[str, Any]:
        grade = {**row["grade_json"], "max_score": row["grade_json"].get("max_score", 10)}
        return {
            "exam_code": row["code"],
            "grade": grade,
            "annotated_sheet": store.public_url(row.get("graded_storage_path")),
            "original_url": store.public_url(row.get("original_storage_path")),
        }

    # ---------- Exams & Answer Keys ----------

    @router.get("/exams")
    def exams():
        rows = store.select("exams", columns="id,course,title,size,max_score,keys,revision")
        rows.sort(key=lambda r: (r["course"].lower(), r["title"].lower()))
        return [_exam_dto(r) for r in rows]

    def _save_exam(body: ExamInput, ident: str | None = None):
        course, title = body.course.strip(), body.title.strip()
        if not course or not title or not body.keys:
            raise HTTPException(422, "Enter a course, an exam title and a complete answer key.")
        for code, ans in body.keys.items():
            if not code.strip() or code != code.strip() or len(code) > 80 or len(ans) != body.size or any(
                a not in ("A", "B", "C", "D") for a in ans
            ):
                raise HTTPException(422, f"Each exam code needs {body.size} answers from A to D.")

        for existing in store.select("exams", columns="course"):
            if existing["course"].lower() == course.lower():
                course = existing["course"]
                break

        try:
            if ident is None:
                row = store.insert(
                    "exams",
                    {
                        "id": str(uuid4()),
                        "course": course,
                        "title": title,
                        "size": body.size,
                        "max_score": body.max_score,
                        "keys": body.keys,
                        "revision": 1,
                    },
                )[0]
                return _exam_dto(row)

            patch: dict[str, Any] = {
                "course": course,
                "title": title,
                "size": body.size,
                "keys": body.keys,
                "revision": body.revision + 1,
            }
            if "max_score" in body.model_fields_set:
                patch["max_score"] = body.max_score
            updated = store.update("exams", patch, params={"id": f"eq.{ident}", "revision": f"eq.{body.revision}"})
            if not updated:
                raise HTTPException(409, "The exam changed. Reload its keys before saving.")
            return _exam_dto(updated[0])
        except SupabaseError as exc:
            if _is_unique(exc):
                raise HTTPException(409, "This course already has an exam with that title.") from None
            raise HTTPException(502, f"Database error: {exc.message}") from None

    @router.post("/exams")
    def create_exam(body: ExamInput):
        return _save_exam(body)

    @router.put("/exams/{ident}")
    def edit_exam(ident: str, body: ExamInput):
        return _save_exam(body, ident)

    # ---------- Batches ----------

    @router.post("/batches")
    def create_batch(body: BatchInput):
        ident, batch_name = str(body.id), body.name.strip()
        manifest = [p.model_dump() for p in body.papers]

        existing = store.select("grading_batches", columns="id,exam_id,name,manifest", params={"id": f"eq.{ident}"})
        if existing:
            old = existing[0]
            if (old["exam_id"], old["manifest"], old["name"]) != (body.exam_id, manifest, batch_name):
                raise HTTPException(409, "Batch ID already belongs to another selection.")
            return {"id": ident}

        exam_rows = store.select(
            "exams", columns="id,course,title,size,max_score,keys,revision", params={"id": f"eq.{body.exam_id}"}
        )
        if not exam_rows or exam_rows[0]["revision"] != body.revision:
            raise HTTPException(409, "Reload the current exam and its answer keys before grading.")
        exam = _exam_dto(exam_rows[0])

        if not batch_name or len({p.path for p in body.papers}) != len(body.papers):
            raise HTTPException(422, "Enter a batch name and use unique sheet paths.")
        if any(p.answer_code not in exam["keys"] or p.code not in (p.answer_code, "No exam code") for p in body.papers):
            raise HTTPException(422, "Confirm an answer key for every selected sheet.")

        try:
            store.insert(
                "grading_batches",
                {"id": ident, "exam_id": body.exam_id, "name": batch_name, "snapshot": exam, "manifest": manifest},
                return_rows=False,
            )
        except SupabaseError as exc:
            if _is_unique(exc):
                old = store.select("grading_batches", columns="exam_id,name,manifest", params={"id": f"eq.{ident}"})
                if old and (old[0]["exam_id"], old[0]["manifest"], old[0]["name"]) == (body.exam_id, manifest, batch_name):
                    return {"id": ident}
                raise HTTPException(409, "Batch ID already belongs to another selection.") from None
            raise HTTPException(502, f"Database error: {exc.message}") from None

        try:
            store.insert(
                "batch_papers",
                [{"batch_id": ident, "path": p.path, "code": p.code, "answer_code": p.answer_code} for p in body.papers],
                return_rows=False,
            )
        except SupabaseError as exc:
            try:
                store.delete("grading_batches", params={"id": f"eq.{ident}"})
            except Exception:
                pass
            raise HTTPException(502, f"Database error: {exc.message}") from None
        return {"id": ident}

    @router.get("/batches")
    def batches(exam_id: str):
        return store.rpc("get_exam_batches", {"p_exam_id": exam_id})

    @router.get("/batches/{ident}")
    def batch(ident: str):
        bid = _parse_uuid(ident, "Batch not found.")
        rows = store.select("grading_batches", columns="id,name,snapshot", params={"id": f"eq.{bid}", "trashed_at": "is.null"})
        if not rows:
            raise HTTPException(404, "Batch not found.")
        papers = store.select(
            "batch_papers",
            columns="path,code,answer_code,status,error,score,correct,graded_at",
            params={"batch_id": f"eq.{bid}", "order": "seq.asc"},
        )
        return {"id": bid, "name": rows[0]["name"], "exam": {**rows[0]["snapshot"], "max_score": rows[0]["snapshot"].get("max_score", 10)}, "papers": papers}

    @router.get("/batches/{ident}/paper")
    def paper(ident: str, path: str):
        bid = _parse_uuid(ident, "Saved sheet not found.")
        rows = store.select(
            "batch_papers",
            columns="code,grade_json,graded_storage_path,original_storage_path",
            params={"batch_id": f"eq.{bid}", "path": f"eq.{path}", "status": "eq.graded"},
        )
        if not rows:
            raise HTTPException(404, "Saved sheet not found.")
        return _saved_result(rows[0])

    @router.get("/batches/{ident}/original")
    def original(ident: str, path: str):
        bid = _parse_uuid(ident, "Original sheet not found.")
        rows = store.select("batch_papers", columns="original_storage_path", params={"batch_id": f"eq.{bid}", "path": f"eq.{path}"})
        if not rows or not rows[0].get("original_storage_path"):
            raise HTTPException(404, "Original sheet not found.")
        return RedirectResponse(url=store.public_url(rows[0]["original_storage_path"]) or "", status_code=307)

    @router.post("/batches/{ident}/grade")
    def grade_batch(
        ident: str,
        path: Annotated[str, Form()],
        already_aligned: Annotated[bool, Form()] = False,
        file: Annotated[UploadFile | None, File()] = None,
        storage_path: Annotated[str | None, Form()] = None,
    ):
        bid = _parse_uuid(ident, "Sheet is not in this batch.")
        b_rows = store.select("grading_batches", columns="id,snapshot", params={"id": f"eq.{bid}", "trashed_at": "is.null"})
        p_rows = store.select(
            "batch_papers",
            columns="path,code,answer_code,status,grade_json,graded_storage_path,original_storage_path,digest",
            params={"batch_id": f"eq.{bid}", "path": f"eq.{path}"},
        )
        if not b_rows or not p_rows:
            raise HTTPException(404, "Sheet is not in this batch.")

        row = p_rows[0]
        exam = {**b_rows[0]["snapshot"], "max_score": b_rows[0]["snapshot"].get("max_score", 10)}
        clean_path = (storage_path or "").strip().lstrip("/") or None
        if clean_path:
            source = store.download_bytes(clean_path)
        elif file is not None:
            file.file.seek(0)
            source = file.file.read(MAX_FILE_BYTES + 1)
        else:
            raise HTTPException(422, "Provide either an uploaded file or a Supabase storage_path.")
        if len(source) > MAX_FILE_BYTES:
            raise HTTPException(413, "Image exceeds the 10 MB limit.")

        digest = sha256(source).hexdigest()
        if row["status"] == "graded":
            if row["digest"] != digest:
                raise HTTPException(409, "A different image already occupies this sheet in the batch.")
            return _saved_result(row)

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
                params={"batch_id": f"eq.{bid}", "path": f"eq.{path}", "status": "neq.graded"},
                return_rows=False,
            )
            raise

        is_png = source.startswith(b"\x89PNG")
        orig_path = clean_path or f"originals/{bid}/{digest[:16]}_{sanitize_storage_segment(Path(path).name, 'sheet.png' if is_png else 'sheet.jpg')}"
        if not clean_path:
            store.upload_bytes(orig_path, source, "image/png" if is_png else "image/jpeg")

        graded_path = None
        if annotated_jpeg:
            graded_path = f"graded/{bid}/{digest[:16]}_{sanitize_storage_segment(Path(path).stem, 'sheet')}.jpg"
            store.upload_bytes(graded_path, annotated_jpeg, "image/jpeg")

        if not store.select("grading_batches", columns="id", params={"id": f"eq.{bid}", "trashed_at": "is.null"}):
            raise HTTPException(409, "Restore this batch before grading.")

        grade = result["grade"]
        updated = store.update(
            "batch_papers",
            {
                "status": "graded",
                "error": None,
                "score": grade["final_score"],
                "correct": grade["correct"],
                "grade_json": grade,
                "original_storage_path": orig_path,
                "graded_storage_path": graded_path,
                "already_aligned": bool(already_aligned),
                "digest": digest,
                "graded_at": _now_iso(),
            },
            params={"batch_id": f"eq.{bid}", "path": f"eq.{path}", "status": "neq.graded"},
        )
        if not updated:
            stored = store.select("batch_papers", columns="code,grade_json,graded_storage_path,original_storage_path,digest", params={"batch_id": f"eq.{bid}", "path": f"eq.{path}"})
            if not stored or stored[0]["digest"] != digest:
                raise HTTPException(409, "A different image already occupies this sheet.")
            return _saved_result(stored[0])

        return {**result, "annotated_sheet": store.public_url(graded_path), "original_url": store.public_url(orig_path)}

    # ---------- History & Trash ----------

    @router.get("/history/folders")
    def history_folders(course: str = "", trashed: bool = False):
        return store.rpc("get_history_folders", {"p_course": course, "p_trashed": trashed})

    @router.get("/history/courses")
    def history_courses():
        return store.rpc("get_history_courses", {})

    @router.get("/history/papers")
    def history_papers(course: str):
        return store.rpc("get_history_papers", {"p_course": course})

    @router.post("/history/trash")
    def change_trash(body: TrashSelection):
        ids = [_parse_uuid(i, "Batch not found.") for i in dict.fromkeys(body.ids)]
        existing = store.select("grading_batches", columns="id,trashed_at", params={"id": f"in.({','.join(ids)})"})
        if len(existing) != len(ids):
            raise HTTPException(404, "Batch not found.")
        stamp = _now_iso() if body.trashed else None
        for row in existing:
            if (body.trashed and row["trashed_at"] is None) or (not body.trashed and row["trashed_at"] is not None):
                store.update("grading_batches", {"trashed_at": stamp}, params={"id": f"eq.{row['id']}"}, return_rows=False)
        return {"updated": len(ids)}

    return router
