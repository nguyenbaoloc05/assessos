"""Lean FastAPI OMR Engine & Supabase Cloud Gateway for AssessOS."""
from __future__ import annotations

from base64 import b64encode
from io import BytesIO
import json
from pathlib import Path
import sys
from typing import Annotated, Any
from uuid import uuid4

import cv2
import numpy as np
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.responses import RedirectResponse
from fastapi.staticfiles import StaticFiles
from PIL import Image, UnidentifiedImageError

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

from core.errors import OMRValidationError
from core.grading import grade_answers, validate_answer_key
from core.image_pipeline import process_sheet
from core.integration import recognize_aligned_sheet
from core.review import review_and_regrade
from utils.visualization import draw_graded_sheet
from UI.backend.assessments import MAX_FILE_BYTES, assessment_routes
from UI.backend.supabase_store import SupabaseStore

TEMPLATES = {
    20: json.loads((ROOT / "configs/sheet_template.json").read_text(encoding="utf-8")),
    40: json.loads((ROOT / "configs/sheet_template_40.json").read_text(encoding="utf-8")),
}
CONFIG = json.loads((ROOT / "configs/omr.json").read_text(encoding="utf-8"))
MAX_PIXELS = 25_000_000
DIST_DIR = ROOT / "UI/frontend/dist"

store = SupabaseStore()
app = FastAPI(title="AssessOS OMR API", version="0.5.0")


@app.get("/api/health")
def health_check():
    return {"status": "ok", "service": "assessos", "storage": "supabase", "supabase_configured": store.configured}


@app.get("/api/exam-files/{file_path:path}")
def exam_sample_file(file_path: str):
    cleaned = file_path.lstrip("/")
    if not cleaned or ".." in cleaned.split("/"):
        raise HTTPException(400, "Invalid exam file path.")
    url = store.public_url(f"samples/{cleaned}")
    if not url:
        raise HTTPException(503, "Supabase Storage is not configured.")
    return RedirectResponse(url=url, status_code=307)


def validate_sheet_bytes(content: bytes) -> None:
    if len(content) > MAX_FILE_BYTES:
        raise HTTPException(413, "Image exceeds the 10 MB limit.")
    try:
        with Image.open(BytesIO(content), formats=("JPEG", "PNG")) as img:
            if img.width * img.height > MAX_PIXELS:
                raise HTTPException(413, "Image exceeds the 25-megapixel limit.")
            img.load()
    except Image.DecompressionBombError:
        raise HTTPException(413, "Image exceeds the 25-megapixel limit.") from None
    except (UnidentifiedImageError, OSError, ValueError):
        raise HTTPException(400, "Choose a readable JPG or PNG image.") from None


def grade_sheet_bytes(
    content: bytes,
    *,
    filename: str | None = None,
    exam_code: str,
    choices: list[str],
    confirmed_form20: bool = True,
    form_size: int = 20,
    already_aligned: bool = False,
    include_preview: bool = True,
    max_score: int = 10,
    corrections: dict[str, Any] | None = None,
) -> tuple[dict[str, Any], bytes | None]:
    del filename
    if max_score not in (10, 100):
        raise HTTPException(422, "Choose a 10-point or 100-point score scale.")
    template = TEMPLATES.get(form_size)
    if template is None:
        raise HTTPException(422, "Only Form20 and Form40 sheets are supported.")
    if not confirmed_form20 or not exam_code.strip():
        raise HTTPException(422, "Confirm the sheet format, orientation and exam code.")
    try:
        if not isinstance(choices, list):
            raise ValueError()
        key = validate_answer_key(dict(enumerate(choices, 1)), template["layout"]["question_count"])
    except ValueError:
        raise HTTPException(422, f"Provide {form_size} answers using A, B, C or D.") from None

    validate_sheet_bytes(content)

    try:
        gray = cv2.imdecode(np.frombuffer(content, np.uint8), cv2.IMREAD_GRAYSCALE)
        if gray is None:
            raise ValueError("Unable to decode image.")
        aligned, target, mode = (gray, gray, "gray") if already_aligned else (*process_sheet(gray), "binary")
        rows = recognize_aligned_sheet(
            aligned,
            target,
            mode,
            template,
            CONFIG["recognition"],
            alignment_ok=True,
            template_id=template["template_id"],
            template_version=template["version"],
            preprocessing_config=CONFIG["preprocessing"],
        )
    except (ValueError, cv2.error):
        raise HTTPException(422, f"Could not read the {form_size}-question sheet. Check all 4 corners and alignment.") from None

    grade_cfg = {**CONFIG["grading"], "max_score": max_score}
    reviewed_qs: list[int] = []
    effective_rows = rows
    if corrections:
        try:
            rev = review_and_regrade(rows, corrections, key, grade_cfg, template=template)
            effective_rows = rev["effective_recognitions"]
            grade = rev["grade"]
            reviewed_qs = [c["question"] for c in rev["corrections"]]
        except OMRValidationError as exc:
            raise HTTPException(422, str(exc)) from None
    else:
        grade = grade_answers(rows, key, grade_cfg, template=template)

    annotated_jpeg: bytes | None = None
    if include_preview:
        marked = draw_graded_sheet(aligned, template, effective_rows, grade, reviewed_questions=reviewed_qs, max_score=max_score)
        ok, jpeg = cv2.imencode(".jpg", marked, [cv2.IMWRITE_JPEG_QUALITY, 88])
        if ok:
            annotated_jpeg = bytes(jpeg)

    return {
        "exam_code": exam_code.strip(),
        "grade": {**grade, "max_score": max_score},
        "reviewed_questions": reviewed_qs,
    }, annotated_jpeg


@app.post("/api/sheets/grade")
def grade_sheet(
    exam_code: Annotated[str, Form()],
    answers: Annotated[str, Form()],
    confirmed_form20: Annotated[bool, Form()] = True,
    form_size: Annotated[int, Form()] = 20,
    already_aligned: Annotated[bool, Form()] = False,
    include_preview: Annotated[bool, Form()] = True,
    max_score: Annotated[int, Form()] = 10,
    corrections: Annotated[str | None, Form()] = None,
    file: Annotated[UploadFile | None, File()] = None,
    storage_path: Annotated[str | None, Form()] = None,
    filename: Annotated[str | None, Form()] = None,
):
    try:
        choices = json.loads(answers)
    except ValueError:
        raise HTTPException(422, f"Provide {form_size} answers using A, B, C or D.") from None

    parsed_corrections: dict[str, Any] | None = None
    if corrections:
        try:
            parsed_corrections = json.loads(corrections)
        except ValueError:
            raise HTTPException(422, "Invalid corrections payload.") from None

    clean_path = (storage_path or "").strip().lstrip("/") or None
    if clean_path:
        content = store.download_bytes(clean_path)
    elif file is not None:
        content = file.file.read(MAX_FILE_BYTES + 1)
    else:
        raise HTTPException(422, "Provide either an uploaded file or a Supabase storage_path.")

    result, annotated_jpeg = grade_sheet_bytes(
        content,
        filename=filename or (file.filename if file else None),
        exam_code=exam_code,
        choices=choices,
        confirmed_form20=confirmed_form20,
        form_size=form_size,
        already_aligned=already_aligned,
        include_preview=include_preview,
        max_score=max_score,
        corrections=parsed_corrections,
    )
    if annotated_jpeg:
        result["annotated_sheet"] = "data:image/jpeg;base64," + b64encode(annotated_jpeg).decode("ascii")
    return {**result, "trial_id": str(uuid4())}


app.include_router(assessment_routes(store, grade_sheet_bytes))

if DIST_DIR.exists():
    app.mount("/", StaticFiles(directory=DIST_DIR, html=True), name="studio")
else:
    @app.get("/")
    def home():
        return {"message": "AssessOS OMR API is running", "storage": "supabase"}
