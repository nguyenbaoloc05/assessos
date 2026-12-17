"""Exercise assessment & batch transactions against an in-memory SupabaseStore double."""
from __future__ import annotations

from io import BytesIO
from uuid import uuid4

import pytest

pytest.importorskip("fastapi")
from fastapi import HTTPException, UploadFile

from UI.backend.assessments import BatchInput, ExamInput, PaperInput, assessment_routes
from UI.backend.supabase_store import SupabaseError


class FakeSupabaseStore:
    def __init__(self) -> None:
        self.url = "https://example.supabase.co"
        self.bucket = "exam-sheets"
        self.tables: dict[str, list[dict]] = {
            "exams": [],
            "grading_batches": [],
            "batch_papers": [],
        }
        self.objects: dict[str, bytes] = {}
        self._seq = 0

    def _matches(self, row: dict, params: dict | None) -> bool:
        if not params:
            return True
        for k, v in params.items():
            if k in ("order", "limit", "select"):
                continue
            val = row.get(k)
            if v == "is.null":
                if val is not None:
                    return False
            elif v.startswith("eq."):
                if str(val) != v[3:]:
                    return False
            elif v.startswith("neq."):
                if str(val) == v[4:]:
                    return False
            elif v.startswith("in.(") and v.endswith(")"):
                items = set(v[4:-1].split(","))
                if str(val) not in items:
                    return False
        return True

    def select(self, table: str, *, columns: str = "*", params: dict | None = None) -> list[dict]:
        rows = [dict(r) for r in self.tables[table] if self._matches(r, params)]
        if params and "order" in params and "seq.asc" in params["order"]:
            rows.sort(key=lambda r: r.get("seq", 0))
        return rows

    def insert(self, table: str, payload, *, upsert=False, on_conflict=None, return_rows=True) -> list[dict]:
        items = payload if isinstance(payload, list) else [payload]
        inserted = []
        for item in items:
            row = dict(item)
            self._seq += 1
            row.setdefault("seq", self._seq)
            if table == "exams":
                for existing in self.tables["exams"]:
                    if (
                        existing["course"].lower() == row["course"].lower()
                        and existing["title"].lower() == row["title"].lower()
                    ):
                        raise SupabaseError(409, "duplicate key", code="23505")
            if table == "batch_papers":
                row.setdefault("status", "pending")
                row.setdefault("error", None)
                row.setdefault("score", None)
                row.setdefault("correct", None)
                row.setdefault("graded_at", None)
            if table == "grading_batches":
                row.setdefault("trashed_at", None)
                row.setdefault("created_at", "2026-12-17T00:00:00+00:00")
            self.tables[table].append(row)
            inserted.append(dict(row))
        return inserted if return_rows else []

    def update(self, table: str, payload: dict, *, params: dict, return_rows: bool = True) -> list[dict]:
        updated = []
        for row in self.tables[table]:
            if self._matches(row, params):
                if table == "exams":
                    new_course = payload.get("course", row["course"]).lower()
                    new_title = payload.get("title", row["title"]).lower()
                    for other in self.tables["exams"]:
                        if other["id"] != row["id"] and (
                            other["course"].lower() == new_course
                            and other["title"].lower() == new_title
                        ):
                            raise SupabaseError(409, "duplicate key", code="23505")
                row.update(payload)
                updated.append(dict(row))
        return updated if return_rows else []

    def delete(self, table: str, *, params: dict) -> None:
        self.tables[table] = [r for r in self.tables[table] if not self._matches(r, params)]

    def rpc(self, function_name: str, payload: dict | None = None):
        if function_name == "get_exam_batches":
            exam_id = (payload or {})["p_exam_id"]
            out = []
            for b in self.tables["grading_batches"]:
                if b["exam_id"] == exam_id and b["trashed_at"] is None:
                    papers = [p for p in self.tables["batch_papers"] if p["batch_id"] == b["id"]]
                    graded = [p for p in papers if p["status"] == "graded"]
                    errors = [p for p in papers if p["status"] == "error"]
                    avg = sum(p["score"] for p in graded) / len(graded) if graded else None
                    out.append({
                        "id": b["id"],
                        "name": b["name"],
                        "created_at": b["created_at"],
                        "total": len(papers),
                        "graded": len(graded),
                        "errors": len(errors),
                        "average": avg,
                        "included_in_batch": 0,
                    })
            return out
        return []

    def public_url(self, storage_path: str | None) -> str | None:
        if not storage_path:
            return None
        return f"{self.url}/storage/v1/object/public/{self.bucket}/{storage_path.lstrip('/')}"

    def upload_bytes(self, storage_path: str, content: bytes, content_type: str, *, upsert: bool = True) -> str:
        clean = storage_path.lstrip("/")
        self.objects[clean] = content
        return clean

    def download_bytes(self, storage_path: str) -> bytes:
        clean = storage_path.lstrip("/")
        if clean not in self.objects:
            raise HTTPException(404, "Answer sheet image not found in storage.")
        return self.objects[clean]


@pytest.mark.parametrize("size", [20, 40])
@pytest.mark.parametrize("scale", [10, 100])
def test_batch_keeps_key_revision_and_resumes_after_error(size, scale):
    store = FakeSupabaseStore()

    def grade_bytes(content, *, filename, exam_code, choices, confirmed_form20, form_size, already_aligned, include_preview, max_score):
        if content != b"sample-image":
            raise HTTPException(400, "Unreadable sheet")
        assert form_size == size and choices == ["A"] * size
        assert max_score == scale
        return (
            {"exam_code": exam_code, "grade": {"correct": size, "final_score": scale, "max_score": scale, "items": []}},
            b"fake-jpeg-preview",
        )

    def routes():
        router = assessment_routes(store, grade_bytes)
        return {route.name: route.endpoint for route in router.routes}

    def upload(content):
        return UploadFile(BytesIO(content), filename="student.png")

    api = routes()
    model = ExamInput(course="Statistics", title="Final", size=size, keys={"101": ["A"] * size}, max_score=scale)
    exam = api["create_exam"](model)
    batch_id = str(uuid4())
    manifest = BatchInput(
        id=batch_id,
        exam_id=exam["id"],
        revision=1,
        name="Section A",
        papers=[PaperInput(path="student.png", code="101", answer_code="101")],
    )
    api["create_batch"](manifest)
    model.revision = 1
    model.keys = {"101": ["D"] * size}
    model.max_score = 100 if scale == 10 else 10
    api["edit_exam"](exam["id"], model)

    with pytest.raises(HTTPException) as err:
        api["grade_batch"](batch_id, path="student.png", already_aligned=True, file=upload(b"bad-file"))
    assert err.value.status_code == 400
    assert api["batch"](batch_id)["papers"][0]["status"] == "error"

    reopened = routes()
    reopened["create_batch"](manifest)  # Retry uses original snapshot.
    for _ in range(2):
        result = reopened["grade_batch"](batch_id, path="student.png", already_aligned=True, file=upload(b"sample-image"))
        assert result["grade"]["final_score"] == scale
        assert result["annotated_sheet"].startswith("https://example.supabase.co/storage/v1/object/public/exam-sheets/graded/")

    saved = reopened["batch"](batch_id)
    assert saved["exam"]["max_score"] == scale
    assert saved["exam"]["revision"] == 1 and saved["exam"]["keys"]["101"][0] == "A"
    assert len(saved["papers"]) == 1 and saved["papers"][0]["status"] == "graded"
    assert reopened["original"](batch_id, "student.png").status_code == 307
    assert reopened["paper"](batch_id, "student.png")["annotated_sheet"].endswith(".jpg")

    with pytest.raises(HTTPException) as conflict:
        reopened["grade_batch"](batch_id, path="student.png", already_aligned=True, file=upload(b"different-image"))
    assert conflict.value.status_code == 409
    assert reopened["batches"](exam["id"])[0]["graded"] == 1


def test_grade_batch_from_supabase_storage_path():
    store = FakeSupabaseStore()
    store.upload_bytes("originals/test/sheet1.png", b"sample-image", "image/png")

    def grade_bytes(content, **kwargs):
        assert content == b"sample-image"
        return (
            {"exam_code": kwargs["exam_code"], "grade": {"correct": 20, "final_score": 10, "max_score": 10, "items": []}},
            b"fake-jpeg",
        )

    api = {r.name: r.endpoint for r in assessment_routes(store, grade_bytes).routes}
    exam = api["create_exam"](ExamInput(course="Math", title="Quiz", size=20, keys={"101": ["A"] * 20}, max_score=10))
    batch_id = str(uuid4())
    api["create_batch"](BatchInput(
        id=batch_id,
        exam_id=exam["id"],
        revision=1,
        name="Storage Batch",
        papers=[PaperInput(path="sheet1.png", code="101", answer_code="101")],
    ))
    res = api["grade_batch"](batch_id, path="sheet1.png", already_aligned=True, storage_path="originals/test/sheet1.png")
    assert res["grade"]["final_score"] == 10
    assert res["original_url"].endswith("/originals/test/sheet1.png")
    assert res["annotated_sheet"].endswith(".jpg")
