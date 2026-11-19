# syntax=docker/dockerfile:1.7
# This image gets no networking at runtime. Keep the digest and apk receipt in the release SBOM.
# Use one supported Alpine branch for OpenSSL, SQLite, Node and Poppler.
ARG RENDERER_BASE_IMAGE=alpine:3.24@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf
FROM ${RENDERER_BASE_IMAGE}
RUN apk upgrade --no-cache && \
    apk add --no-cache nodejs poppler-utils font-noto 'cmd:flock' 'zlib>=1.4-r0' \
      'libcrypto3>=3.5.9-r1' 'libssl3>=3.5.9-r1' 'sqlite-libs>=3.53.4-r0' && \
    addgroup -g 1000 render && adduser -D -H -u 1000 -G render render && \
    install -d -m 700 -o render -g render /run/imbc-renderer
COPY infrastructure/technical-requirements/renderer.mjs /app/renderer.mjs
COPY --chmod=755 infrastructure/technical-requirements/renderer-with-lock.sh /app/renderer-with-lock.sh
USER 1000:1000
ENTRYPOINT ["node", "/app/renderer.mjs"]
