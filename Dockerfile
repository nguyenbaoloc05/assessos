FROM node:24-bookworm-slim AS frontend
WORKDIR /app/UI/frontend
COPY UI/frontend/package.json UI/frontend/package-lock.json ./
RUN npm ci --include=dev
COPY UI/frontend/ ./
COPY exam_folders/ /app/exam_folders/
RUN npm run build

FROM python:3.11-slim-bookworm
WORKDIR /app
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 OMR_SERVE_UI=1
RUN apt-get update \
    && apt-get install -y --no-install-recommends libgl1 libglib2.0-0 \
    && rm -rf /var/lib/apt/lists/*
COPY requirements.txt ./
COPY UI/backend/requirements.txt UI/backend/requirements.txt
RUN pip install --no-cache-dir -r UI/backend/requirements.txt
COPY UI/backend/ UI/backend/
COPY core/ core/
COPY database/ database/
COPY utils/ utils/
COPY configs/ configs/
COPY exam_folders/ exam_folders/
COPY --from=frontend /app/UI/frontend/dist/ UI/frontend/dist/
CMD ["python", "-m", "UI.backend.hosted"]
