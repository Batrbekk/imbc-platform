# Release 2 renderer: Wolfi standalone qualification

This is a source prototype for the renderer only. It has no release approval. Existing browser, scanner and runtime receipts for `4921dca` identify an Alpine/musl renderer. Do not attach them to a new Wolfi/glibc manifest. The API, web, identity, migrations and file-cutover images are outside this change.

## Inputs checked on 2026-11-19 (linux/amd64)

- [Chainguard Wolfi base](https://images.chainguard.dev/directory/image/wolfi-base/versions): official index `sha256:7135c6a5e9f29b2542aaefee63d474973312bfdea95555963aef0e648210e4d2`; amd64 child `sha256:51bf938fb65a5feabc82a4a23e214c2b0aae1bd1fd385339dd3b95302cfca15d`; config `sha256:8b44613f5f39ee5ae1203bf6a3e877b1eda16782bf598ee6e1e25a3e75b8cfc7`. The build lane accepts only that index or its exact child for the requested platform; an old approval or another digest in the same repository is refused. This qualification covers only amd64. The base config contains eleven uncompressed layer digests. The standalone check binds them to the candidate. Before release, verify the digest's publisher signature against the owner's approved identity, following [Chainguard's signature verification procedure](https://www.chainguard.dev/docs/chainguard/containers/security-and-compliance/verifying-chainguard-images-and-metadata-signatures-with-cosign); content hashing alone does not establish that policy.
- The pinned base reports `ID=wolfi`. Its default APK repository is `https://apk.cgr.dev/chainguard`. The renderer explicitly selects only the public [Wolfi OS repository](https://packages.wolfi.dev/os/) and its [RSA key](https://packages.wolfi.dev/os/wolfi-signing.rsa.pub) for its APK installation. The [independent project copy](https://github.com/wolfi-dev/os/blob/main/wolfi-signing.rsa.pub) and the base key have PEM SHA-256 `f0031424cf46f7db780ce63a45f0fd6aa6f85f601e6bb3b7a91fe3d4d5b7d2cc`. The RSA-SHA256 signature of [the x86_64 index](https://packages.wolfi.dev/os/x86_64/APKINDEX.tar.gz) was checked for snapshot SHA-256 `61022f30841a6f8421e437a8b38f886952a1c7271d5f6951fac0514179ee2ff8`. All 15 direct pins below are present there. This is a rolling URL, not a frozen package mirror. An unavailable direct pin must fail the build; transitive revisions can still change. Record the final complete SBOM and image digest. [Wolfi and Alpine packages must not be mixed](https://github.com/wolfi-dev/os#readme).
- [Wolfi's SQLite package](https://packages.wolfi.dev/os/x86_64/sqlite-libs-3.54.1-r1.apk) has SHA-256 `1806fd2216e2b999a9f70bce7fb947978c01a11951c8ed2bc1762341e057e32f`. The signed-index entry binds its APK control checksum `Q1ZXhs/q6hCO4kvF/4EYuXG7sF/1k=`; the control data binds the payload. Its recipe pins `sqlite-src-3540100.zip` SHA-256 `387e7f6cad4797b17848c07d453dc6606917bb356a6cfe5a3abafd38c240c71b`, corresponding to [upstream SQLite 3.54.1](https://sqlite.org/releaselog/3_54_1.html). The system shared object SHA-256 is `100a33d7c638117d5ca6e0790969578bbe76c4e52c2258be9c3af7027e0abbb9`. [SQLite's CVE table](https://sqlite.org/cves.html) identifies 3.54.0 as the fix for CVE-2026-119373, -119374 and -119379.
- Wolfi's [Node 24 APK](https://packages.wolfi.dev/os/x86_64/nodejs-24-24.22.3-r2.apk), SHA-256 `a5526a28f8d503cf4f5ed8aa1078bd902f1f2c27662b4e7a10c4f529d98128c8`, contains a bundled SQLite source ID matching [the Node v24.22.3 header](https://github.com/nodejs/node/blob/v24.22.3/deps/sqlite/sqlite3.h). Consequently the image probe independently checks the system library bytes and queries the actual Node binding for SQLite version **and source ID**. A newer system package alone cannot prove the Node result.

| Direct Wolfi package | Exact revision |
| --- | --- |
| `nodejs-24` | `24.22.3-r2` |
| `poppler`, `poppler-utils` | `26.11.0-r0` |
| `sqlite-libs`, `flock`, `zlib` | `3.54.1-r1`, `2.42.4-r3`, `1.4-r0` respectively |
| `fontconfig`, `font-noto-common` | `2.18.4-r0`, `2026.11.01-r0` respectively |
| `font-noto-sans`, `font-noto-serif` | `2.015-r2` |
| `font-noto-sans-mono`, `font-noto-sans-math` | `2.014-r2`, `3.000-r2` respectively |
| `font-noto-sans-symbols`, `font-noto-sans-symbols2`, `font-noto-serif-display` | `2.003-r2`, `2.008-r2`, `2.009-r2` respectively |

The seven Noto families match the families in the previous renderer rootfs. Wolfi's split packages contain additional styles; they total about 165 MiB installed. The full all-script font collection is unnecessary.

## Run the standalone probe first

Use an **already qualified, isolated local** Buildx builder and a local Docker Engine with the containerd image store, support for OCI import/inspection by manifest digest, and a native amd64 runner or previously qualified amd64 binfmt. The shell helper requires Git, Bash, jq, shasum and tar; only the build needs public registry/package access. It does not create a builder or push an image. It uses a three-file Git context, one compressed OCI archive and one local import; allow disk for these and the builder cache. No other role is built.

From the exact candidate checkout, after the build owner schedules the lane:

```sh
DOCKER_CONTEXT=owned-local-context IMBC_RENDERER_BUILDER=owned-local-builder \
  ./scripts/probe-wolfi-renderer.sh
```

Replace the two placeholders with actual names. The script prints a private output directory at startup. Only success writes `qualification.json`: it binds the source commit, OCI archive, manifest/config, fixture code and PDF hashes, actual Node/SQLite/Poppler versions and PNG observations. Preserve the archive, Buildx metadata, qualification JSON and SHA-256 file together; record whether the runner was native or emulated. A sandbox without working amd64 child execution must stop or use a separately reviewed, pinned emulator lane. Do not count host Node, a retag or an unbound second build. The image/cache are left with the selected local owner; no shared cache pruning is part of this command.

The two-page fixture is unchanged (SHA-256 `93057649d2d5c1a9520c28602d69bc0e1bdbb9565eb94079c6ea09053f98f460`). The probe executes the shipped Socket launcher at UID/GID 1000 against an empty socket tmpfs, using a read-only root, dropped capabilities, no new privileges, no external network, and the Compose resource limits. It checks the real 0600 socket, refusal of a competing writer, page count/404, colored marks and sizes at fit/large/detail, cancellation cleanup, and English/Russian/Kazakh characters in the Noto Sans font. This font coverage check does not demonstrate localized PDF layout or browser rendering.

## Before promotion

1. Independently verify the final OCI archive, package closure and source blobs. The existing Release 2 archive verifier checks the renderer UID/entrypoint and accessible app/launcher files, not the distro, SQLite versions or rendering behavior; run fresh SBOM and raw vulnerability scans, including Wolfi package/epoch matching, both SQLite copies, actual OpenSSL libraries and any other components. Investigation or explicit approval remains necessary for any open finding. The old Alpine OpenSSL backport analysis and any Keycloak/Guava findings remain scoped to their original images. No vulnerability disposition is changed here.
2. Exercise the exact image in the application viewer, including an authorized multilingual sample and permitted/denied access. Recheck layout and expected resource use across the Poppler 25.12 → 26.11, font and libc changes. Do not require byte-identical PNGs across two renderers.
3. Qualify the **new** manifest and glibc/Node/Poppler syscall behavior on the target native CRI against its actual baseline and derived Localhost seccomp profile, with its socket mounts, permissions, denied egress and resource limits. The [review workload](../../infrastructure/technical-requirements/renderer-workload.example.yaml) is not a deployed profile. A Docker seccomp filter, QEMU, localhost probe, or previous Alpine profile is insufficient. Only then consider the separate protected build, five-image release evidence and owner gates.
