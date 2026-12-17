"""FastAPI OMR Assessment Studio API backed by Supabase Database & Storage."""
from __future__ import annotations

from base64 import b64encode
from datetime import datetime, timezone
from hashlib import sha256
from io import BytesIO
import json
import os
from pathlib import Path
import sys
from typing import Annotated, Any
from uuid import UUID, uuid4

import cv2
import numpy as np
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import FileResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image, UnidentifiedImageError

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from core.grading import grade_answers, validate_answer_key
from core.image_pipeline import process_sheet
from core.integration import recognize_aligned_sheet
from utils.visualization import draw_graded_sheet
from UI.backend.assessments import MAX_FILE_BYTES, assessment_routes
from UI.backend.supabase_store import SupabaseStore, sanitize_storage_segment

TEMPLATE = json.loads((ROOT / "configs/sheet_template.json").read_text(encoding="utf-8"))
FORM40 = json.loads((ROOT / "configs/sheet_template_40.json").read_text(encoding="utf-8"))
CONFIG = json.loads((ROOT / "configs/omr.json").read_text(encoding="utf-8"))

MAX_IMAGE_PIXELS = 25_000_000

store = SupabaseStore()

app = FastAPI(
    title="OMR Assessment Studio API",
    description="Optical mark recognition and exam grading API backed by Supabase.",
    version="0.2.0",
)


def _spa_index_path() -> Path | None:
    for candidate in (ROOT / "public/index.html", ROOT / "UI/frontend/dist/index.html"):
        if candidate.exists():
            return candidate
    return None


@app.get("/")
def home():
    index_path = _spa_index_path()
    if index_path is not None and (os.environ.get("VERCEL") == "1" or os.environ.get("OMR_SERVE_UI") == "1"):
        return FileResponse(index_path)
    return {"message": "OMR Assessment Studio API is running", "storage": "supabase"}


@app.get("/api/health")
def health_check():
    return {
        "status": "ok",
        "service": "omr-backend",
        "storage": "supabase",
        "supabase_configured": store.configured,
    }


@app.get("/api/exam-files/{file_path:path}")
def exam_sample_file(file_path: str):
    cleaned = file_path.lstrip("/")
    if not cleaned or ".." in cleaned.split("/"):
        raise HTTPException(400, "Invalid exam file path.")
    url = store.public_url(f"samples/{cleaned}")
    if not url:
        raise HTTPException(503, "Supabase Storage is not configured.")
    return RedirectResponse(url=url, status_code=307)


def validate_sheet_bytes(content: bytes, filename: str | None = None) -> dict[str, Any]:
    if len(content) > MAX_FILE_BYTES:
        raise HTTPException(413, "Image exceeds the 10 MB limit.")
    try:
        with Image.open(BytesIO(content), formats=("JPEG", "PNG")) as image:
            width, height = image.size
            if width * height > MAX_IMAGE_PIXELS:
                raise HTTPException(413, "Image exceeds the 25-megapixel limit.")
            image.load()
            image_format = image.format
    except Image.DecompressionBombError:
        raise HTTPException(413, "Image exceeds the 25-megapixel limit.") from None
    except (UnidentifiedImageError, OSError, ValueError):
        raise HTTPException(400, "Choose a readable JPG or PNG image.") from None

    return {
        "filename": filename,
        "format": image_format,
        "width": width,
        "height": height,
    }


def read_sheet(file: UploadFile) -> tuple[bytes, dict[str, Any]]:
    content = file.file.read(MAX_FILE_BYTES + 1)
    return content, validate_sheet_bytes(content, file.filename)


@app.post("/api/sheets/inspect")
def inspect_sheet(file: UploadFile):
    return read_sheet(file)[1]


def grade_sheet_bytes(
    content: bytes,
    *,
    filename: str | None,
    exam_code: str,
    choices: list[str],
    confirmed_form20: bool,
    form_size: int = 20,
    already_aligned: bool = False,
    include_preview: bool = False,
    max_score: int = 10,
) -> tuple[dict[str, Any], bytes | None]:
    if max_score not in (10, 100):
        raise HTTPException(422, "Choose a 10-point or 100-point score scale.")
    if form_size not in (20, 40):
        raise HTTPException(422, "This sheet format or save operation is unsupported.")
    template = FORM40 if form_size == 40 else TEMPLATE
    if not confirmed_form20 or not exam_code.strip():
        raise HTTPException(422, "Confirm the sheet format, orientation and exam code.")
    try:
        if not isinstance(choices, list):
            raise ValueError()
        key = validate_answer_key(dict(enumerate(choices, 1)), template["layout"]["question_count"])
    except ValueError:
        raise HTTPException(422, f"Provide {form_size} answers in question order, using A, B, C or D.") from None

    validate_sheet_bytes(content, filename)

    try:
        gray = cv2.imdecode(np.frombuffer(content, np.uint8), cv2.IMREAD_GRAYSCALE)
        if gray is None:
            raise ValueError("Unable to decode image.")
        if already_aligned:
            aligned, target, mode = gray, gray, "gray"
        else:
            aligned, target = process_sheet(gray)
            mode = "binary"
        rows = recognize_aligned_sheet(
            aligned,
            target,
            mode,
            template,
            CONFIG["recognition"],
            alignment_ok=confirmed_form20,
            template_id=template["template_id"],
            template_version=template["version"],
            preprocessing_config=CONFIG["preprocessing"],
        )
    except (ValueError, cv2.error):
        raise HTTPException(
            422,
            f"Could not read the {form_size}-question sheet. Check all four corners and the alignment setting.",
        ) from None

    grade = grade_answers(rows, key, {**CONFIG["grading"], "max_score": max_score}, template=template)
    result: dict[str, Any] = {
        "exam_code": exam_code.strip(),
        "grade": {**grade, "max_score": max_score},
        "_rows": rows,
    }
    annotated_jpeg: bytes | None = None
    if include_preview:
        marked = draw_graded_sheet(aligned, template, rows, grade, max_score=max_score)
        ok, jpeg = cv2.imencode(".jpg", marked, [cv2.IMWRITE_JPEG_QUALITY, 88])
        if ok:
            annotated_jpeg = bytes(jpeg)
    return result, annotated_jpeg


def _grade_batch_adapter(
    content: bytes,
    *,
    filename: str | None,
    exam_code: str,
    choices: list[str],
    confirmed_form20: bool,
    form_size: int = 20,
    already_aligned: bool = False,
    include_preview: bool = True,
    max_score: int = 10,
) -> tuple[dict[str, Any], bytes | None]:
    result, jpeg = grade_sheet_bytes(
        content,
        filename=filename,
        exam_code=exam_code,
        choices=choices,
        confirmed_form20=confirmed_form20,
        form_size=form_size,
        already_aligned=already_aligned,
        include_preview=include_preview,
        max_score=max_score,
    )
    result.pop("_rows", None)
    return result, jpeg


@app.post("/api/sheets/grade")
def grade_sheet(
    exam_code: Annotated[str, Form()],
    answers: Annotated[str, Form()],
    confirmed_form20: Annotated[bool, Form()],
    save_token: Annotated[UUID | None, Form()] = None,
    form_size: Annotated[int, Form()] = 20,
    already_aligned: Annotated[bool, Form()] = False,
    include_preview: Annotated[bool, Form()] = False,
    max_score: Annotated[int, Form()] = 10,
    file: Annotated[UploadFile | None, File()] = None,
    storage_path: Annotated[str | None, Form()] = None,
    filename: Annotated[str | None, Form()] = None,
):
    if save_token is not None and max_score != 10:
        raise HTTPException(422, "Save 100-point results in a grading batch.")
    if form_size == 40 and save_token is not None:
        raise HTTPException(422, "This sheet format or save operation is unsupported.")

    try:
        choices = json.loads(answers)
    except ValueError:
        raise HTTPException(422, f"Provide {form_size} answers in question order, using A, B, C or D.") from None

    clean_storage_path = (storage_path or "").strip().lstrip("/") or None
    if clean_storage_path:
        content = store.download_bytes(clean_storage_path)
        resolved_name = (filename or Path(clean_storage_path).name).strip() or "Form20"
    elif file is not None:
        content = file.file.read(MAX_FILE_BYTES + 1)
        resolved_name = (filename or file.filename or "").strip() or "Form20"
    else:
        raise HTTPException(422, "Provide either an uploaded file or a Supabase storage_path.")

    result, annotated_jpeg = grade_sheet_bytes(
        content,
        filename=resolved_name,
        exam_code=exam_code,
        choices=choices,
        confirmed_form20=confirmed_form20,
        form_size=form_size,
        already_aligned=already_aligned,
        include_preview=include_preview,
        max_score=max_score,
    )
    rows = result.pop("_rows", [])

    if save_token is None:
        if annotated_jpeg:
            result["annotated_sheet"] = "data:image/jpeg;base64," + b64encode(annotated_jpeg).decode("ascii")
        return {**result, "trial_id": str(uuid4())}

    fingerprint = json.dumps([str(save_token), sha256(content).hexdigest(), resolved_name, exam_code.strip(), choices])
    submission_id = sha256(fingerprint.encode()).hexdigest()

    existing = store.select(
        "submissions",
        columns="submission_id,graded_storage_path",
        params={"submission_id": f"eq.{submission_id}"},
    )
    graded_storage_path = existing[0].get("graded_storage_path") if existing else None

    if not existing:
        orig_ext = ".png" if content.startswith(b"\x89PNG") else ".jpg"
        orig_mime = "image/png" if orig_ext == ".png" else "image/jpeg"
        if clean_storage_path:
            original_storage_path = clean_storage_path
        else:
            safe_name = sanitize_storage_segment(resolved_name, f"sheet{orig_ext}")
            original_storage_path = f"submissions/{submission_id}/original_{safe_name}"
            store.upload_bytes(original_storage_path, content, orig_mime)

        if annotated_jpeg:
            graded_storage_path = f"submissions/{submission_id}/graded.jpg"
            store.upload_bytes(graded_storage_path, annotated_jpeg, "image/jpeg")

        grade = result["grade"]
        key_version = sha256("".join(choices).encode()).hexdigest()
        store.insert(
            "submissions",
            {
                "submission_id": submission_id,
                "exam_code": exam_code.strip(),
                "source_image": resolved_name,
                "original_storage_path": original_storage_path,
                "graded_storage_path": graded_storage_path,
                "template_version": TEMPLATE["version"],
                "key_version": key_version,
                "total_score": float(grade["final_score"]),
                "is_reviewed": False,
                "submitted_at": datetime.now(timezone.utc).isoformat(),
            },
            upsert=True,
            on_conflict="submission_id",
            return_rows=False,
        )

        row_by_q = {r["question"]: r for r in rows}
        answer_rows = []
        for item in grade["items"]:
            q_no = int(item["question"])
            rec = row_by_q.get(q_no, {})
            selected = item["answer"]
            fill_ratios = rec.get("fill_ratios") or {}
            fill_ratio = fill_ratios.get(selected) if selected else (max(fill_ratios.values()) if fill_ratios else None)
            answer_rows.append({
                "submission_id": submission_id,
                "question_no": q_no,
                "selected_option": selected,
                "status": item["status"],
                "fill_ratio": fill_ratio,
                "is_correct": item["result"] == "CORRECT",
                "score_delta": float(item["points"]),
            })
        store.insert(
            "submission_answers",
            answer_rows,
            upsert=True,
            on_conflict="submission_id,question_no",
            return_rows=False,
        )

    if graded_storage_path:
        result["annotated_sheet"] = store.public_url(graded_storage_path)
    elif annotated_jpeg:
        result["annotated_sheet"] = "data:image/jpeg;base64," + b64encode(annotated_jpeg).decode("ascii")

    return {**result, "submission_id": submission_id}


@app.get("/api/submissions")
def list_submissions():
    return store.select(
        "submissions",
        columns="submission_id,exam_code,source_image,total_score,submitted_at",
        params={"order": "submitted_at.desc,seq.desc"},
    )


@app.get("/api/submissions/{submission_id}")
def get_submission(submission_id: str):
    rows = store.select(
        "submissions",
        columns="submission_id,exam_code,student_code,source_image,original_storage_path,graded_storage_path,total_score,is_reviewed,submitted_at",
        params={"submission_id": f"eq.{submission_id}"},
    )
    if not rows:
        raise HTTPException(404, "Saved submission not found.")
    row = rows[0]
    answers = store.select(
        "submission_answers",
        columns="question_no,selected_option,status,fill_ratio,is_correct,score_delta",
        params={"submission_id": f"eq.{submission_id}", "order": "question_no.asc"},
    )
    reviews = store.select(
        "submission_reviews",
        columns="revision,saved_at,previous_score,total_score,corrections_json",
        params={"submission_id": f"eq.{submission_id}", "order": "revision.asc"},
    )
    history = [
        {
            "revision": r["revision"],
            "saved_at": r["saved_at"],
            "previous_score": r["previous_score"],
            "total_score": r["total_score"],
            "corrections": r["corrections_json"],
        }
        for r in reviews
    ]
    return {
        "review_history": history,
        "submission_id": row["submission_id"],
        "exam_code": row["exam_code"],
        "student_code": row["student_code"],
        "source_image": row["source_image"],
        "original_url": store.public_url(row.get("original_storage_path")),
        "graded_url": store.public_url(row.get("graded_storage_path")),
        "total_score": row["total_score"],
        "is_reviewed": bool(row["is_reviewed"]),
        "submitted_at": row["submitted_at"],
        "questions": answers,
    }


app.include_router(assessment_routes(store, _grade_batch_adapter))

if os.environ.get("OMR_SERVE_UI") == "1":
    dist_dir = ROOT / "UI/frontend/dist"
    if dist_dir.exists():
        app.mount("/", StaticFiles(directory=dist_dir, html=True), name="studio")
elif os.environ.get("VERCEL") == "1":
    @app.get("/{full_path:path}", include_in_schema=False)
    def spa_fallback(full_path: str):
        if full_path.startswith("api/") or full_path == "api":
            raise HTTPException(404, "Not found.")
        index_path = _spa_index_path()
        if index_path is not None:
            return FileResponse(index_path)
        raise HTTPException(404, "Not found.")
