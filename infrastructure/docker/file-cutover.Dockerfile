# syntax=docker/dockerfile:1.7
# Build the exact reviewed API image first; this image adds the controlled Docker drain client.
ARG FILE_CUTOVER_BASE_IMAGE=imbc/api:dev
FROM ${FILE_CUTOVER_BASE_IMAGE}
USER root
# The owner tool starts as root with all Linux capabilities dropped. The API
# image's private application files belong to node; root without DAC_OVERRIDE
# cannot even read package.json. Own the code in this separate read-only image.
RUN apk add --no-cache docker-cli && chown -R root:root /app
ENTRYPOINT ["/sbin/tini", "--", "node", "dist/tools/file-cutover.js"]
