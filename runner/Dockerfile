# bloomwinnow runner: open-source agent CLIs behind the Hermes SSE contract (run contract §11).
# Every CLI is pinned to an exact version; GET /v1/harnesses reports what is installed.
# ZCode CLI (zai-org/ZCode, Apache-2.0) has no Linux release binary and no npm package: it is
# built from the pinned tag with the repo's own Node and pnpm, and only its dist is kept.
FROM node:24.14.0-bookworm AS zcode-build
ARG ZCODE_TAG=v3.17.2
ENV ELECTRON_SKIP_BINARY_DOWNLOAD=1 HUSKY=0 CI=1 COREPACK_ENABLE_PROJECT_SPEC=0
RUN corepack enable && corepack prepare pnpm@10.33.2 --activate
WORKDIR /src
RUN git clone -q --depth 1 --branch ${ZCODE_TAG} https://github.com/zai-org/ZCode.git . \
 && pnpm install --frozen-lockfile --filter "@zcode/cli..." \
 && pnpm --filter "@zcode/cli..." build \
 && mkdir -p /out && cp -r apps/zcode-cli/packages/cli/dist/zcode.cjs apps/zcode-cli/packages/cli/dist/provider apps/zcode-cli/packages/cli/dist/THIRD-PARTY-NOTICES.md LICENSE /out/ \
 && git rev-parse HEAD > /out/.commit

FROM node:22-bookworm-slim

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      python3 python3-venv python3-pip git ca-certificates curl procps iptables bash ripgrep jq less unzip bzip2 xz-utils tmux \
 && rm -rf /var/lib/apt/lists/*

# One unprivileged user per concurrent run (RUNNER_UIDS 2001-2008).
RUN for i in 1 2 3 4 5 6 7 8; do useradd --no-create-home --home-dir /nonexistent --shell /bin/bash --uid 200$i agent200$i; done

ARG TARGETARCH
# CLINE_NO_AUTO_UPDATE: cline reinstalls itself from npm on launch otherwise (see adapters/cline.mjs).
ENV NPM_CONFIG_UPDATE_NOTIFIER=false NO_UPDATE_NOTIFIER=1 DO_NOT_TRACK=1 CLINE_NO_AUTO_UPDATE=1

# ---- CLIs (one layer each so a new adapter does not rebuild the others)
RUN npm install -g @openai/codex@0.167.0 && npm cache clean --force
RUN npm install -g @qwen-code/qwen-code@0.27.0 && npm cache clean --force
RUN npm install -g cline@3.0.74 && npm cache clean --force
RUN npm install -g @earendil-works/pi-coding-agent@1.5.0 && npm cache clean --force
RUN npm install -g @kilocode/cli@7.8.27 && npm cache clean --force
RUN npm install -g @moonshot-ai/kimi-code@2.5.2 && npm cache clean --force
RUN npm install -g @xai-official/grok@1.0.77 && npm cache clean --force
# Vendor-key-only CLIs (§12.4): no free route.
RUN npm install -g @anthropic-ai/claude-code@2.1.321 && npm cache clean --force
RUN npm install -g @google/gemini-cli@0.67.0 && npm cache clean --force
# letta-code builds node-pty: compilers only for this layer.
RUN apt-get update && apt-get install -y --no-install-recommends make g++ \
 && npm install -g @letta-ai/letta-code@0.34.45 && npm cache clean --force \
 && apt-get purge -y make g++ && apt-get autoremove -y && rm -rf /var/lib/apt/lists/*
# goose (aaif-goose/goose, Apache-2.0): the release binary for this architecture.
ARG GOOSE_VERSION=1.57.0
RUN arch=$([ "$TARGETARCH" = arm64 ] && echo aarch64 || echo x86_64) \
 && curl -fsSL "https://github.com/aaif-goose/goose/releases/download/v${GOOSE_VERSION}/goose-${arch}-unknown-linux-gnu.tar.bz2" \
    | tar -xj -C /usr/local/bin ./goose \
 && chmod 755 /usr/local/bin/goose

# MiMo Code (XiaomiMiMo/MiMo-Code, MIT; an OpenCode fork): the release binary for this architecture.
ARG MIMO_VERSION=0.1.16
RUN arch=$([ "$TARGETARCH" = arm64 ] && echo arm64 || echo x64) \
 && curl -fsSL "https://github.com/XiaomiMiMo/MiMo-Code/releases/download/v${MIMO_VERSION}/mimocode-linux-${arch}.tar.gz" \
    | tar -xz -C /usr/local/bin mimo \
 && chmod 755 /usr/local/bin/mimo

# openclaw (MIT) needs Node >=24.16: its own pinned Node 24 under /opt, behind a wrapper.
ARG NODE24_VERSION=24.22.2
RUN arch=$([ "$TARGETARCH" = arm64 ] && echo arm64 || echo x64) \
 && curl -fsSL "https://nodejs.org/dist/v${NODE24_VERSION}/node-v${NODE24_VERSION}-linux-${arch}.tar.xz" | tar -xJ -C /opt \
 && mv "/opt/node-v${NODE24_VERSION}-linux-${arch}" /opt/node24
RUN PATH=/opt/node24/bin:$PATH npm install -g --prefix /opt/openclaw openclaw@2026.11.2 && PATH=/opt/node24/bin:$PATH npm cache clean --force \
 && printf '#!/bin/sh\nexec /opt/node24/bin/node /opt/openclaw/lib/node_modules/openclaw/openclaw.mjs "$@"\n' > /usr/local/bin/openclaw \
 && chmod 755 /usr/local/bin/openclaw

# OpenHands agent SDK (OpenHands/software-agent-sdk, MIT) needs Python >=3.12; Debian 12
# has 3.11, so uv installs a pinned CPython 3.12 into its own venv.
ARG UV_VERSION=0.13.7
ARG OPENHANDS_VERSION=1.60.2
RUN arch=$([ "$TARGETARCH" = arm64 ] && echo aarch64 || echo x86_64) \
 && curl -fsSL "https://github.com/astral-sh/uv/releases/download/${UV_VERSION}/uv-${arch}-unknown-linux-gnu.tar.gz" | tar -xz -C /tmp \
 && mv /tmp/uv-${arch}-unknown-linux-gnu/uv /usr/local/bin/uv && rm -rf /tmp/uv-* \
 && UV_PYTHON_INSTALL_DIR=/opt/uv-python uv venv --python 3.12 /opt/openhands \
 && VIRTUAL_ENV=/opt/openhands uv pip install --no-cache "openhands-sdk==${OPENHANDS_VERSION}" "openhands-tools==${OPENHANDS_VERSION}" \
 && chmod -R a+rX /opt/uv-python /opt/openhands

# omp (can1357/oh-my-pi, MIT; a pi fork) needs Bun >=1.4.4: a pinned Bun under /opt/bun.
ARG BUN_VERSION=1.4.4
ARG OMP_VERSION=18.18.1
RUN arch=$([ "$TARGETARCH" = arm64 ] && echo aarch64 || echo x64) \
 && curl -fsSL "https://github.com/oven-sh/bun/releases/download/bun-v${BUN_VERSION}/bun-linux-${arch}.zip" -o /tmp/bun.zip \
 && unzip -q /tmp/bun.zip -d /tmp && mkdir -p /opt/bun/bin && mv /tmp/bun-linux-${arch}/bun /opt/bun/bin/bun && rm -rf /tmp/bun* \
 && BUN_INSTALL=/opt/bun /opt/bun/bin/bun install -g "@oh-my-pi/pi-coding-agent@${OMP_VERSION}" \
 && chmod -R a+rX /opt/bun \
 && printf '#!/bin/sh\nexec /opt/bun/bin/bun /opt/bun/install/global/node_modules/@oh-my-pi/pi-coding-agent/dist/cli.js "$@"\n' > /usr/local/bin/omp \
 && chmod 755 /usr/local/bin/omp

# ZCode on the image's Node 24, behind a wrapper (built in the zcode-build stage above).
COPY --from=zcode-build /out /opt/zcode
RUN chmod -R a+rX /opt/zcode \
 && printf '#!/bin/sh\nexec /opt/node24/bin/node /opt/zcode/zcode.cjs "$@"\n' > /usr/local/bin/zcode \
 && chmod 755 /usr/local/bin/zcode

# DeepSeek Harness CLI dsh (deepseek-ai/deepseek-harness, MIT; a developer preview, pinned) needs
# Node >=24.9: the pinned Node 24 above, behind a wrapper.
ARG DSH_VERSION=0.2.2-rc.5
RUN PATH=/opt/node24/bin:$PATH npm install -g --prefix /opt/dsh @deepseek-ai/dsh@${DSH_VERSION} && PATH=/opt/node24/bin:$PATH npm cache clean --force \
 && chmod -R a+rX /opt/dsh \
 && printf '#!/bin/sh\nexec /opt/node24/bin/node /opt/dsh/lib/node_modules/@deepseek-ai/dsh/lib/bin.js "$@"\n' > /usr/local/bin/dsh \
 && chmod 755 /usr/local/bin/dsh

# Hermes Agent (NousResearch/hermes-agent, MIT) as a runner adapter, so it gets every provider
# route (§12.4). It ships no wheel ("distributed via the shell installer, Docker image, or
# Nix"), so the v0.23.0 tag is installed from its own uv lockfile, which targets CPython 3.14.
ARG HERMES_VERSION=v0.23.0
RUN git clone -q --depth 1 -b ${HERMES_VERSION} https://github.com/NousResearch/hermes-agent /opt/hermes-src \
 && rm -rf /opt/hermes-src/.git && echo "${HERMES_VERSION#v}" > /opt/hermes-src/.bloomwinnow-version \
 && cd /opt/hermes-src && UV_PYTHON_INSTALL_DIR=/opt/uv-python UV_PROJECT_ENVIRONMENT=/opt/hermes-venv uv sync --frozen --no-dev --no-cache --python 3.14 \
 && chmod -R a+rX /opt/hermes-src /opt/hermes-venv /opt/uv-python \
 && ln -s /opt/hermes-venv/bin/hermes /usr/local/bin/hermes

# nanobot (HKUDS/nanobot, MIT; PyPI nanobot-ai) needs Python >=3.11: its own venv on uv's
# pinned CPython 3.12, driven through its SDK by nanobot_run.py.
ARG NANOBOT_VERSION=0.4.1
RUN UV_PYTHON_INSTALL_DIR=/opt/uv-python uv venv --python 3.12 /opt/nanobot \
 && VIRTUAL_ENV=/opt/nanobot uv pip install --no-cache "nanobot-ai==${NANOBOT_VERSION}" \
 && chmod -R a+rX /opt/uv-python /opt/nanobot \
 && ln -s /opt/nanobot/bin/nanobot /usr/local/bin/nanobot

WORKDIR /app
COPY package.json proxy.mjs lib.mjs clip.mjs server.mjs providers.mjs freetiers.mjs workspace.mjs context.mjs versions.mjs ./
COPY adapters ./adapters
COPY openhands_run.py nanobot_run.py ./
# Each CLI's version, asked once here so that a cold start does not (versions.mjs).
RUN node versions.mjs versions.json
ENV PORT=8080 RUNNER_RUN_ROOT=/tmp/runner
EXPOSE 8080
CMD ["node", "server.mjs"]
