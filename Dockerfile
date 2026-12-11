# Stage 1: Build static frontend bundle
FROM node:22-slim AS web-builder
WORKDIR /app/frontend
COPY frontend/package*.json ./
RUN npm ci || npm install
COPY frontend/ ./
RUN npm run build

# Stage 2: Lightweight Python runtime
FROM python:3.12-slim
WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    LEDE_HOST=0.0.0.0 \
    LEDE_PORT=8421 \
    LEDE_DATA_DIR=/data

COPY backend/requirements.txt ./backend/requirements.txt
RUN pip install --no-cache-dir -r backend/requirements.txt

COPY backend/ ./backend/
COPY sample/ ./sample/
COPY --from=web-builder /app/frontend/dist ./frontend/dist

VOLUME ["/data"]
EXPOSE 8421

CMD ["python", "-m", "uvicorn", "lede.main:app", "--app-dir", "backend", "--host", "0.0.0.0", "--port", "8421"]
