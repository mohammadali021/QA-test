FROM mcr.microsoft.com/playwright:v1.53.2-jammy

ARG PLAYWRIGHT_TEST_VERSION=1.53.2

ENV PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1
ENV NODE_PATH=/opt/pw-deps/node_modules

WORKDIR /opt/pw-deps

RUN npm init -y >/dev/null \
    && npm install --no-audit --no-fund \
       "@playwright/test@${PLAYWRIGHT_TEST_VERSION}" \
       typescript@5 \
    && npm cache clean --force

RUN npx --no-install playwright --version \
    && test -d /ms-playwright \
    && ls -lah /ms-playwright