ARG BASE_IMAGE=docker.io/oven/bun@sha256:3aa040e5445efa09d75bb428a64ba50db13e2b3ac9b6b0c7f145615f62b2ee18

FROM ${BASE_IMAGE}
ARG HARNESS_RUNTIME
ARG HARNESS_NPM_REGISTRY
ARG HARNESS_EXECUTABLE

ENV DISABLE_AUTOUPDATER=1 \
    DISABLE_TELEMETRY=1 \
    DISABLE_ERROR_REPORTING=1 \
    BUN_INSTALL=/opt/bun \
    BUN_INSTALL_BIN=/usr/local/bin \
    PATH=/root/.bun/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin

# Keep the managed image useful for ordinary repository work. Official
# Harness packages are layered on top of this toolchain, so a Foreman can
# inspect, clone, patch, test and package a project without installing basic
# utilities during every session.
RUN set -eux; \
  if command -v apt-get >/dev/null 2>&1; then \
    apt-get update; \
    DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends \
      bash bzip2 ca-certificates curl diffutils file findutils g++ gawk git git-lfs \
      grep gzip jq less make openssh-client patch perl procps python3 rsync sed tar \
      tree unzip vim-tiny wget xz-utils zip; \
    rm -rf /var/lib/apt/lists/*; \
  elif command -v apk >/dev/null 2>&1; then \
    apk add --no-cache \
      bash bzip2 ca-certificates curl diffutils file findutils g++ gawk git git-lfs \
      grep gzip jq less make openssh-client patch perl procps python3 rsync sed tar \
      tree unzip vim wget xz zip; \
  else \
    echo "The Foreman base image needs apt-get or apk" >&2; \
    exit 1; \
  fi \
  && git lfs install --system \
  && git --version \
  && python3 --version \
  && curl --version

WORKDIR /opt/mao-harness
COPY harness/${HARNESS_RUNTIME}/package.json harness/${HARNESS_RUNTIME}/bun.lock ./
RUN set -eu; \
    if [ "$HARNESS_RUNTIME" = antigravity-cli ]; then exit 0; fi; \
    for registry in "${HARNESS_NPM_REGISTRY}" https://registry.npmmirror.com https://registry.npmjs.org; do \
      if [ -n "$registry" ] && timeout 240 bun install --frozen-lockfile --ignore-scripts --registry "$registry"; then exit 0; fi; \
    done; \
    exit 1
COPY harness/native-release.ts harness/container-launchers.mjs harness/deepseek-bun.mjs \
     harness/deepseek-ptc.mjs harness/deepseek-ptc-types.mjs harness/zcode-bun.mjs /opt/mao-installer/
COPY harness/antigravity-cli/binaries.json /opt/mao-installer/antigravity-cli/binaries.json
ENV PATH=/opt/mao-harness:/opt/mao-harness/bin:${PATH}
RUN bun /opt/mao-installer/container-launchers.mjs "$HARNESS_RUNTIME" \
    && rm -f /usr/local/bun-node-fallback-bin/node \
    && command -v "${HARNESS_EXECUTABLE}" \
    && test -z "$(command -v node)"

WORKDIR /workspace
