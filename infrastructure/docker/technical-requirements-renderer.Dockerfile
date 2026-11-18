# syntax=docker/dockerfile:1.7
# This image gets no networking at runtime. Keep the digest and apk receipt in the release SBOM.
ARG RENDERER_BASE_IMAGE=alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f
FROM ${RENDERER_BASE_IMAGE}
RUN apk upgrade --no-cache && \
    apk add --no-cache nodejs poppler-utils font-noto 'cmd:flock' 'zlib>=1.4-r0' && \
    addgroup -g 1000 render && adduser -D -H -u 1000 -G render render && \
    install -d -m 700 -o render -g render /run/imbc-renderer
COPY infrastructure/technical-requirements/renderer.mjs /app/renderer.mjs
COPY --chmod=755 infrastructure/technical-requirements/renderer-with-lock.sh /app/renderer-with-lock.sh
USER 1000:1000
ENTRYPOINT ["node", "/app/renderer.mjs"]
