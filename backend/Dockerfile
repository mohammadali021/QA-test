FROM docker.arvancloud.ir/docker:27-cli AS dockercli
FROM docker.arvancloud.ir/python:3.12-slim
WORKDIR /app

# docker CLI to run Playwright/k6 inside the container (socket mounted from compose)
COPY --from=dockercli /usr/local/bin/docker /usr/local/bin/docker

RUN apt-get update && apt-get install -y --no-install-recommends \
    curl ca-certificates gnupg \
    && curl -fsSL https://dl.k6.io/key.gpg | gpg --dearmor -o /usr/share/keyrings/k6-archive-keyring.gpg \
    && echo "deb [signed-by=/usr/share/keyrings/k6-archive-keyring.gpg] https://dl.k6.io/deb stable main" \
       > /etc/apt/sources.list.d/k6.list \
    && apt-get update \
    && apt-get install -y --no-install-recommends k6 curl \
    && rm -rf /var/lib/apt/lists/*

COPY backend/requirements.txt /app/backend/requirements.txt
RUN pip install --no-cache-dir -r /app/backend/requirements.txt

# Only required code — not docker-images / data / frontend
COPY backend/ /app/backend/
COPY config/ /app/config/
COPY USER_GUIDE.md /app/USER_GUIDE.md
RUN mkdir -p /app/data

WORKDIR /app/backend

EXPOSE 8888

# Create data/ at start: bind-mount (.:/app) hides the image's /app/data from build.
# threads: long requests (Playwright login) must not block the whole API
CMD ["sh", "-c", "mkdir -p /app/data && python manage.py migrate --noinput && python manage.py bootstrap_admin && gunicorn boloot.wsgi:application --bind 0.0.0.0:8888 --workers ${GUNICORN_WORKERS:-1} --threads ${GUNICORN_THREADS:-8} --timeout 250"]
