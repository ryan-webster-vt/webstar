FROM python:3.11-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONPATH=/app:/app/scripts \
    WEBSTAR_ROOT=/app

WORKDIR /app

# CBBpy is installed from GitHub, and PyTensor can use g++ for optimized
# compiled implementations.
RUN apt-get update \
    && apt-get install --no-install-recommends -y git g++ \
    && rm -rf /var/lib/apt/lists/*

COPY pyproject.toml README.md ./
COPY scripts ./scripts
COPY utils ./utils
COPY data ./data

RUN python -m pip install --no-cache-dir --upgrade pip \
    && python -m pip install --no-cache-dir .

RUN mkdir -p /app/logs

# Run the daily entry point from scripts/; WEBSTAR_ROOT resolves data and logs.
WORKDIR /app/scripts
CMD ["python", "daily_pipeline.py"]
