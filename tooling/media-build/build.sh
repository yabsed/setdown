#!/usr/bin/env bash
# Builds the bundled media runtime in a glibc 2.28 container and stores it in target/media/<key>/:
# libmpv.so.2, the program that plays with it (setdown-video-host) and the addon that receives its buffers (video-fd.node).
# The key covers this recipe, the two sources and the vendor/mpv and vendor/ffmpeg commits: with nothing changed this is a no-op.
#
#   tooling/media-build/build.sh              build if missing, print the directory
#   tooling/media-build/build.sh --print-dir  only print where the build is (or would be)
#   tooling/media-build/build.sh --image      only make the build image, print its name
set -euo pipefail
recipe=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
root=$(cd "$recipe/../.." && pwd)
# A submodule that is not checked out is an empty directory: git would answer with this repository's own commit
# and the container would find nothing to build.
if [[ ! -f "$root/vendor/mpv/meson.build" || ! -f "$root/vendor/ffmpeg/configure" ]]; then
  echo "vendor/mpv and vendor/ffmpeg are not checked out: git submodule update --init --depth 1 -- vendor/mpv vendor/ffmpeg" >&2
  exit 1
fi
mpv_commit=$(git -C "$root/vendor/mpv" rev-parse HEAD)
ffmpeg_commit=$(git -C "$root/vendor/ffmpeg" rev-parse HEAD)
image_key=$(sha256sum "$recipe/Containerfile" | cut -c1-12)
image="localhost/setdown-media-build:$image_key"
key=$( { cat "$recipe/Containerfile" "$recipe/versions.env" "$recipe/container-build.sh" "$root/tooling/video-host/video-host.c" "$root/tooling/video-fd/video-fd.c"
  echo "$mpv_commit $ffmpeg_commit"; } | sha256sum | cut -c1-16)
out="$root/target/media/$key"

if [[ "${1:-}" == "--print-dir" ]]; then echo "$out"; exit 0; fi
if [[ "${1:-}" != "--image" && -f "$out/libmpv.so.2" ]]; then echo "$out"; exit 0; fi

runtime=${MEDIA_CONTAINER_RUNTIME:-$(command -v podman || command -v docker || true)}
if [[ -z "$runtime" ]]; then echo "podman or docker is needed to build the media runtime" >&2; exit 1; fi
if ! "$runtime" image inspect "$image" > /dev/null 2>&1; then
  "$runtime" build -q -t "$image" -f "$recipe/Containerfile" "$recipe" >&2
fi
if [[ "${1:-}" == "--image" ]]; then echo "$image"; exit 0; fi

# The work directory is shared between builds: a step whose inputs did not change is not run again.
work="$root/target/media/work"
partial="$root/target/media/partial-$key"
mkdir -p "$work" "$partial"
"$runtime" run --rm --security-opt label=disable --memory="${MEDIA_MEMORY:-5g}" \
  -e MEDIA_JOBS="${MEDIA_JOBS:-6}" -e FFMPEG_COMMIT="$ffmpeg_commit" -e MPV_COMMIT="$mpv_commit" \
  -v "$recipe:/recipe:ro" -v "$root/vendor/mpv:/vendor/mpv:ro" -v "$root/vendor/ffmpeg:/vendor/ffmpeg:ro" \
  -v "$root/tooling/video-host:/tooling/video-host:ro" -v "$root/tooling/video-fd:/tooling/video-fd:ro" \
  -v "$work:/work" -v "$partial:/out" \
  "$image" bash /recipe/container-build.sh >&2
printf 'mpv %s\nffmpeg %s\n' "$mpv_commit" "$ffmpeg_commit" >> "$partial/SOURCES.txt"
mv "$partial" "$out"
echo "$out"
