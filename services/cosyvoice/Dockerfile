# Voice Trainer CosyVoice service (Fun-CosyVoice3-0.5B, Apache-2.0).
# Built for an NVIDIA GPU (the repo's requirements install CUDA builds of torch on
# Linux). It also runs on CPU, but too slowly for live calls: use CPU only to try
# out voice quality.
FROM python:3.10-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends git git-lfs sox libsox-dev libsndfile1 ffmpeg build-essential \
 && rm -rf /var/lib/apt/lists/*

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    HF_HOME=/models/hf \
    HF_HUB_DISABLE_TELEMETRY=1 \
    COSYVOICE_REPO=/opt/CosyVoice \
    COSYVOICE_MODEL_DIR=/models/Fun-CosyVoice3-0.5B \
    COSYVOICE_DATA_DIR=/data

# Pin a commit for repeatable builds: docker build --build-arg COSYVOICE_REF=<sha>
ARG COSYVOICE_REF=main
RUN git clone --recursive https://github.com/FunAudioLLM/CosyVoice.git /opt/CosyVoice \
 && cd /opt/CosyVoice && git checkout "$COSYVOICE_REF" && git submodule update --init --recursive
RUN pip install --no-cache-dir -r /opt/CosyVoice/requirements.txt

WORKDIR /srv
COPY requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY app ./app

RUN useradd --create-home --uid 10001 cosy \
 && mkdir -p /models /data && chown -R cosy:cosy /models /data /opt/CosyVoice
USER cosy

EXPOSE 8810
# The model (about 2 GB) downloads to /models on first start: allow time.
HEALTHCHECK --interval=30s --timeout=5s --start-period=900s \
  CMD python -c "import urllib.request,json,sys; sys.exit(0 if json.load(urllib.request.urlopen('http://127.0.0.1:8810/health'))['status']=='ok' else 1)"
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8810", "--workers", "1"]
