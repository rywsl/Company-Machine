ARG BASE_IMAGE=oven/bun:1.4.5

FROM ${BASE_IMAGE}
ARG HARNESS_RUNTIME
ARG HARNESS_PACKAGE
ARG HARNESS_EXECUTABLE

ENV DISABLE_AUTOUPDATER=1 \
    DISABLE_TELEMETRY=1 \
    DISABLE_ERROR_REPORTING=1 \
    BUN_INSTALL=/opt/bun \
    BUN_INSTALL_BIN=/usr/local/bin \
    PATH=/root/.bun/bin:${PATH}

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

# Official Harness packages publish Node shebangs. Bun provides the
# compatible runtime in this minimal image, so expose it under the name
# expected by those entry points.
RUN test -n "${HARNESS_RUNTIME}" \
  && test -n "${HARNESS_PACKAGE}" \
  && test -n "${HARNESS_EXECUTABLE}" \
  && bun add --global "${HARNESS_PACKAGE}" \
  && ln -sf "$(command -v bun)" /usr/local/bin/node \
  && chmod -R a+rX /opt/bun \
  && test -x /usr/local/bin/node \
  && command -v "${HARNESS_EXECUTABLE}"

WORKDIR /workspace
