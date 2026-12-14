# Sandbox server image. Build from the repository root:
#   docker build -f deploy/Dockerfile -t switchyard-server .
#
# Base images are pinned by multi-platform index digest. Digests were looked
# up on 2026-12-02 with the registry API, for example:
#   curl -sI -H "Accept: application/vnd.oci.image.index.v1+json" \
#     https://gcr.io/v2/distroless/static-debian13/manifests/nonroot
# Dependabot (docker ecosystem, /deploy) proposes updates.
#
# No ARG instructions: Render passes every environment variable of the
# service, secrets included, as a build argument, and only a declared ARG
# would let one into a build step or the image.

FROM golang:1.27.5-trixie@sha256:0927a69e8e51ee2a7c8a9eebd81faf0dc9b363f3192a7e84f8c9b41635565f3c AS build
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY api ./api
COPY cmd ./cmd
COPY internal ./internal
# Static binary: no cgo, no paths from the build machine, no build ID.
RUN CGO_ENABLED=0 GOOS=linux go build -trimpath -ldflags='-s -w -buildid=' \
      -o /out/switchyard-server ./cmd/switchyard-server

# distroless static, nonroot variant: no shell, no package manager, runs as
# UID 65532. The process writes nothing to disk, so the root filesystem can
# be mounted read-only (docker run --read-only).
FROM gcr.io/distroless/static-debian13:nonroot@sha256:8ce6dd87e9823c5b48dcfb2c8604714ccb351ce59607327bcc4957448da279b5
COPY --from=build /out/switchyard-server /switchyard-server
USER 65532:65532
ENV SWITCHYARD_ADDR=:8080
EXPOSE 8080
# No HEALTHCHECK: the image has no shell and no HTTP client to run one.
# Orchestrators probe GET /healthz and /readyz over HTTP instead (Render's
# healthCheckPath, scripts/docker-smoke.sh).
ENTRYPOINT ["/switchyard-server"]
