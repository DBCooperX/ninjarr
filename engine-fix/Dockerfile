# AIOStreams with its usenet engine rebuilt from source plus ninjarr's fix (nested-join.patch).
#
# Why: engines up to at least v1.2.10 read a file wrong when an encrypted 7z holds a split RAR
# (common for German 2160p releases): after each join between the RAR parts they serve the first
# part's bytes again, so playback breaks at every join. lib/enginefix.sh builds this image only
# while the engine that the AIOStreams version ships still has that bug, and drops it once
# AIOStreams fixes it. Only the engine binary changes; everything else is AIOStreams' own image.
ARG AIOSTREAMS_TAG
FROM public.ecr.aws/docker/library/rust:1-slim-trixie AS engine
ARG ENGINE_VERSION
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*
COPY nested-join.patch /src/nested-join.patch
RUN git clone -q --depth 1 --branch "$ENGINE_VERSION" https://github.com/AIOStreams/engine /src/engine \
  && cd /src/engine && git apply /src/nested-join.patch \
  && CARGO_PROFILE_RELEASE_DEBUG=0 CARGO_PROFILE_RELEASE_STRIP=true cargo build -q --release --locked -p engine \
  && cp target/release/aiostreams-engine /aiostreams-engine && rm -rf /src/engine/target

FROM ghcr.io/viren070/aiostreams:${AIOSTREAMS_TAG}
COPY --from=engine /aiostreams-engine /usr/local/bin/aiostreams-engine
