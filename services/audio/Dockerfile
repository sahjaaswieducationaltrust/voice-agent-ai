# Voice Trainer audio service: voice cloning (Chatterbox) + noise removal (DeepFilterNet).
# Runs on CPU, but use an NVIDIA GPU for live calls with cloned voices
# (torch 2.6 wheels on Linux include CUDA 12 runtimes; the host needs the NVIDIA
# driver and NVIDIA Container Toolkit).
FROM python:3.11-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends libsndfile1 \
 && rm -rf /var/lib/apt/lists/*

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HF_HOME=/models \
    AUDIO_DATA_DIR=/data \
    HF_HUB_DISABLE_TELEMETRY=1

WORKDIR /srv
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt

COPY app ./app
RUN useradd --create-home --uid 10001 audio \
 && mkdir -p /models /data && chown -R audio:audio /models /data
USER audio

EXPOSE 8800
# Models download on first start (about 4 GB, cached in /models): allow time.
HEALTHCHECK --interval=30s --timeout=5s --start-period=600s \
  CMD python -c "import urllib.request,json,sys; sys.exit(0 if json.load(urllib.request.urlopen('http://127.0.0.1:8800/health'))['status']=='ok' else 1)"
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8800", "--workers", "1"]
