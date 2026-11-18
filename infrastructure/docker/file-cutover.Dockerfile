# syntax=docker/dockerfile:1.7
# Build the exact reviewed API image first; this image adds the controlled Docker drain client.
ARG FILE_CUTOVER_BASE_IMAGE=imbc/api:dev
FROM ${FILE_CUTOVER_BASE_IMAGE}
USER root
RUN apk add --no-cache docker-cli
ENTRYPOINT ["/sbin/tini", "--", "node", "dist/tools/file-cutover.js"]
