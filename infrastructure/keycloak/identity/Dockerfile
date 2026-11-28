# syntax=docker/dockerfile:1.7
# React login screens in the approved portal design packaged as an IMBC theme; password processing remains native.
ARG IDENTITY_BUILD_IMAGE=node:22-bookworm-slim
ARG KEYCLOAK_IMAGE=quay.io/keycloak/keycloak:26.8.2
ARG KEYCLOAK_RUNTIME_IMAGE=docker.io/library/amazoncorretto:21.0.13-al2023-headless@sha256:71b005271e4df1a2fb44f6d261bad4318e66aff82ea7541b4d2968a9a31357d7
FROM ${IDENTITY_BUILD_IMAGE} AS build
RUN apt-get update && apt-get install -y --no-install-recommends maven openjdk-17-jdk-headless ca-certificates \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /theme
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund
COPY . .
RUN --mount=type=cache,target=/root/.m2 npm run build:theme

FROM ${KEYCLOAK_IMAGE} AS keycloak-dist
FROM ${KEYCLOAK_RUNTIME_IMAGE} AS runtime
# Copy the distribution only. The former base's OpenJDK and RPM inventory
# must not be present in the final AL2023 image.
USER 0
RUN test "$(rpm -q --qf '%{VERSION}-%{RELEASE}' java-21-amazon-corretto-headless)" = "21.0.13.1.2-1.amzn2023.1" \
    && test -s "$JAVA_HOME/lib/security/cacerts" \
    && test -x /bin/bash \
    && ! grep -Eq '^(keycloak:|[^:]+:[^:]+:1000:)' /etc/passwd \
    && printf 'keycloak:x:1000:0:Keycloak:/opt/keycloak:/sbin/nologin\n' >> /etc/passwd
COPY --from=keycloak-dist --chown=1000:0 /opt/keycloak/ /opt/keycloak/
COPY --from=build --chown=1000:0 /theme/dist_keycloak/imbc-theme.jar /opt/keycloak/providers/imbc-theme.jar
ENV KC_RUN_IN_CONTAINER=true
WORKDIR /
EXPOSE 8080 8443 9000
USER 1000
ENTRYPOINT ["/opt/keycloak/bin/kc.sh"]
CMD []
