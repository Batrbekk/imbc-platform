# syntax=docker/dockerfile:1.7
# Wolfi only. Qualify the final amd64 manifest; the public APK repository rolls.
ARG RENDERER_BASE_IMAGE=cgr.dev/chainguard/wolfi-base:latest@sha256:7135c6a5e9f29b2542aaefee63d474973312bfdea95555963aef0e648210e4d2
FROM ${RENDERER_BASE_IMAGE}
USER 0:0
RUN set -eu; \
    . /etc/os-release; test "$ID" = wolfi; \
    printf '%s\n' 'f0031424cf46f7db780ce63a45f0fd6aa6f85f601e6bb3b7a91fe3d4d5b7d2cc  /etc/apk/keys/wolfi-signing.rsa.pub' | sha256sum -c -; \
    mkdir -m 0700 /tmp/imbc-wolfi-keys; \
    cp /etc/apk/keys/wolfi-signing.rsa.pub /tmp/imbc-wolfi-keys/; \
    printf '%s\n' 'https://packages.wolfi.dev/os' > /etc/apk/repositories; \
    apk --no-cache --keys-dir /tmp/imbc-wolfi-keys --repositories-file /etc/apk/repositories add \
      nodejs-24=24.22.3-r2 poppler=26.11.0-r0 poppler-utils=26.11.0-r0 flock=2.42.4-r3 \
      sqlite-libs=3.54.1-r1 zlib=1.4-r0 fontconfig=2.18.4-r0 font-noto-common=2026.11.01-r0 \
      font-noto-sans=2.015-r2 font-noto-serif=2.015-r2 font-noto-sans-mono=2.014-r2 \
      font-noto-sans-math=3.000-r2 font-noto-sans-symbols=2.003-r2 font-noto-sans-symbols2=2.008-r2 \
      font-noto-serif-display=2.009-r2; \
    rm -r /tmp/imbc-wolfi-keys; \
    addgroup -g 1000 render; adduser -D -H -u 1000 -G render render; \
    install -d -m 0700 -o 1000 -g 1000 /run/imbc-renderer
COPY --chmod=644 infrastructure/technical-requirements/renderer.mjs /app/renderer.mjs
COPY --chmod=755 infrastructure/technical-requirements/renderer-with-lock.sh /app/renderer-with-lock.sh
# COPY --chmod can stamp an auto-created parent directory with the file mode.
RUN chmod 0755 /app
USER 1000:1000
ENTRYPOINT ["node", "/app/renderer.mjs"]
