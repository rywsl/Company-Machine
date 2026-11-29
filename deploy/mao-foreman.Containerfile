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
