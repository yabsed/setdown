#!/usr/bin/env bash
# Runs inside the build image (see Containerfile), started by build.sh. Builds one self-contained libmpv.so.2:
# FFmpeg (decoders only), libass, libplacebo, dav1d, uchardet, libdisplay-info and Lua are linked in statically.
# Libraries that must match the host stay dynamic: EGL, libva, libdrm, PulseAudio, ALSA, fontconfig and its text stack.
set -euo pipefail
source /recipe/versions.env
JOBS=${MEDIA_JOBS:-6}
PREFIX=/work/prefix
mkdir -p /work/prefix/lib/pkgconfig /work/src /out
export PATH="/work/prefix/bin:$PATH"
export PKG_CONFIG_PATH="/work/prefix/lib/pkgconfig:/work/prefix/lib64/pkgconfig:/work/prefix/share/pkgconfig"
export CFLAGS="-O2 -fPIC" CXXFLAGS="-O2 -fPIC"

quiet() { # log-name command...: runs it with its output in /work/src/<log-name>.log, shown only on failure
  local log="/work/src/${1:?}.log"; shift
  "$@" > "$log" 2>&1 || { tail -40 "$log"; exit 1; }
}
step() { printf '\n=== %s (%s) ===\n' "$1" "$(date +%H:%M:%S)"; }
# A step is skipped when it already ran with the same inputs; its second argument names those inputs.
stamp_of() { printf '%s' "$*" | sha256sum | cut -c1-12; }
is_done() { [[ -f "/work/prefix/.done-${1:?}-$(stamp_of "${2:?}")" ]]; }
mark_done() { touch "/work/prefix/.done-${1:?}-$(stamp_of "${2:?}")"; }
fresh() { # name: an empty /work/src/<name>
  local name=${1:?}
  rm -rf "/work/src/${name:?}"
  mkdir -p "/work/src/$name"
}
clone() { # url tag name [extra git arguments]
  local url=${1:?} tag=${2:?} name=${3:?}
  fresh "$name"
  git -c advice.detachedHead=false clone -q --depth 1 -b "$tag" ${4:-} "$url" "/work/src/$name"
  printf '%s %s %s\n' "$name" "$tag" "$(git -C "/work/src/$name" rev-parse HEAD)" > "/work/prefix/source-$name.txt"
}

step "tools"
gcc --version | head -1; echo "meson $(meson --version)"; nasm --version

if ! is_done nv-codec-headers "$NV_CODEC_HEADERS_TAG"; then step "nv-codec-headers"
  clone "$NV_CODEC_HEADERS_URL" "$NV_CODEC_HEADERS_TAG" nv-codec-headers
  quiet nv-codec-headers-install make -C /work/src/nv-codec-headers install PREFIX="$PREFIX"
  mark_done nv-codec-headers "$NV_CODEC_HEADERS_TAG"; fi

if ! is_done lua "$LUA_SHA256"; then step "lua 5.1"
  fresh lua; cd /work/src/lua
  curl -fsSL -o lua.tar.gz "$LUA_URL"; echo "$LUA_SHA256  lua.tar.gz" | sha256sum -c -
  tar xf lua.tar.gz --strip-components=1
  quiet lua-make make -C src -j"$JOBS" liblua.a MYCFLAGS="-fPIC -DLUA_USE_POSIX -DLUA_USE_DLOPEN"
  mkdir -p /work/prefix/include/lua5.1
  cp src/lua.h src/luaconf.h src/lualib.h src/lauxlib.h /work/prefix/include/lua5.1/
  cp src/liblua.a /work/prefix/lib/liblua5.1.a
  cat > /work/prefix/lib/pkgconfig/lua5.1.pc <<PC
prefix=/work/prefix
Name: Lua
Description: Lua 5.1
Version: 5.1.5
Libs: -L\${prefix}/lib -llua5.1 -lm -ldl
Cflags: -I\${prefix}/include/lua5.1
PC
  printf 'lua 5.1.5 sha256:%s\n' "$LUA_SHA256" > /work/prefix/source-lua.txt
  mark_done lua "$LUA_SHA256"; fi

if ! is_done dav1d "$DAV1D_TAG"; then step "dav1d"
  clone "$DAV1D_URL" "$DAV1D_TAG" dav1d
  quiet dav1d-setup meson setup /work/src/dav1d/build /work/src/dav1d --prefix="$PREFIX" --libdir=lib --buildtype=release \
    --default-library=static -Denable_tools=false -Denable_tests=false
  quiet dav1d-build ninja -C /work/src/dav1d/build -j"$JOBS" install
  mark_done dav1d "$DAV1D_TAG"; fi

if ! is_done uchardet "$UCHARDET_TAG"; then step "uchardet"
  clone "$UCHARDET_URL" "$UCHARDET_TAG" uchardet
  quiet uchardet-setup cmake -S /work/src/uchardet -B /work/src/uchardet/build -DCMAKE_INSTALL_PREFIX="$PREFIX" -DCMAKE_INSTALL_LIBDIR=lib \
    -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DBUILD_STATIC=ON -DBUILD_BINARY=OFF \
    -DCMAKE_POSITION_INDEPENDENT_CODE=ON -DCMAKE_POLICY_VERSION_MINIMUM=3.5
  quiet uchardet-build cmake --build /work/src/uchardet/build -j"$JOBS" --target install
  mark_done uchardet "$UCHARDET_TAG"; fi

if ! is_done libdisplay-info "$LIBDISPLAY_INFO_TAG"; then step "libdisplay-info"
  clone "$LIBDISPLAY_INFO_URL" "$LIBDISPLAY_INFO_TAG" libdisplay-info
  quiet libdisplay-info-setup meson setup /work/src/libdisplay-info/build /work/src/libdisplay-info --prefix="$PREFIX" --libdir=lib \
    --buildtype=release --default-library=static
  quiet libdisplay-info-build ninja -C /work/src/libdisplay-info/build -j"$JOBS" install
  mark_done libdisplay-info "$LIBDISPLAY_INFO_TAG"; fi

if ! is_done libass "$LIBASS_TAG"; then step "libass"
  clone "$LIBASS_URL" "$LIBASS_TAG" libass
  cd /work/src/libass
  quiet libass-autogen ./autogen.sh
  quiet libass-configure ./configure --prefix="$PREFIX" --libdir=/work/prefix/lib --disable-shared --enable-static --with-pic
  quiet libass-build make -j"$JOBS" install
  mark_done libass "$LIBASS_TAG"; fi

if ! is_done libplacebo "$LIBPLACEBO_TAG"; then step "libplacebo"
  clone "$LIBPLACEBO_URL" "$LIBPLACEBO_TAG" libplacebo
  # Its Vulkan stubs are compiled even with Vulkan off, against the headers it pins itself.
  quiet libplacebo-headers git -C /work/src/libplacebo submodule update --init --depth 1 3rdparty/Vulkan-Headers
  quiet libplacebo-setup meson setup /work/src/libplacebo/build /work/src/libplacebo --prefix="$PREFIX" --libdir=lib --buildtype=release \
    --default-library=static -Dopengl=enabled -Dvulkan=disabled -Dd3d11=disabled -Dglslang=disabled -Dshaderc=disabled \
    -Dlcms=disabled -Dlibdovi=disabled -Dunwind=disabled -Dxxhash=disabled -Ddemos=false -Dtests=false
  quiet libplacebo-build ninja -C /work/src/libplacebo/build -j"$JOBS" install
  mark_done libplacebo "$LIBPLACEBO_TAG"; fi

# The distribution's libdrm.pc names valgrind as a private requirement. Asked for static libraries, pkg-config would
# add valgrind's own archives to every link that uses libdrm, so libdrm is described here without that line.
sed '/^Requires.private/d' /usr/lib64/pkgconfig/libdrm.pc > /work/prefix/lib/pkgconfig/libdrm.pc

FFMPEG_FLAGS=(--pkg-config-flags=--static
  --enable-gpl --enable-version3 --enable-static --disable-shared --enable-pic
  --disable-autodetect --disable-debug --disable-doc --disable-programs --disable-avdevice --disable-network
  --disable-encoders --enable-encoder=png,mjpeg --disable-muxers
  --enable-zlib --enable-libdav1d --enable-vaapi --enable-libdrm --enable-ffnvcodec --enable-nvdec)
ffmpeg_inputs="${FFMPEG_COMMIT:?} ${FFMPEG_FLAGS[*]} $DAV1D_TAG $NV_CODEC_HEADERS_TAG"
if ! is_done ffmpeg "$ffmpeg_inputs"; then step "ffmpeg"
  fresh ffmpeg; mkdir -p /work/src/ffmpeg/build
  rsync -a --exclude .git /vendor/ffmpeg/ /work/src/ffmpeg/src/
  cd /work/src/ffmpeg/build
  quiet ffmpeg-configure ../src/configure --prefix="$PREFIX" --libdir=/work/prefix/lib "${FFMPEG_FLAGS[@]}" \
    --extra-cflags="-I/work/prefix/include" --extra-ldflags="-L/work/prefix/lib"
  quiet ffmpeg-build make -j"$JOBS"
  quiet ffmpeg-install make install
  mark_done ffmpeg "$ffmpeg_inputs"; fi

MPV_FLAGS=(--buildtype=release --prefer-static -Ddefault_library=shared
  -Dauto_features=disabled -Dlibmpv=true -Dcplayer=false -Dgpl=true -Dlua=lua5.1
  -Dgl=enabled -Dplain-gl=enabled -Degl=enabled -Ddrm=enabled -Dvaapi=enabled -Dvaapi-drm=enabled
  -Dcuda-hwaccel=enabled -Dcuda-interop=enabled -Dalsa=enabled -Dpulse=enabled
  -Diconv=enabled -Duchardet=enabled -Dzlib=enabled -Dvector=enabled -Dbuild-date=false)
# Only mpv's own functions leave the library, and the code inside it calls itself directly: a program that also
# loads the system's FFmpeg or libass (Chromium has its own) cannot get mixed up with the copies in here.
MPV_LINK="-Wl,--exclude-libs,ALL -Wl,-Bsymbolic -Wl,--as-needed"
mpv_inputs="${MPV_COMMIT:?} ${MPV_FLAGS[*]} $MPV_LINK $ffmpeg_inputs $LIBASS_TAG $LIBPLACEBO_TAG $UCHARDET_TAG $LIBDISPLAY_INFO_TAG $LUA_SHA256"
if ! is_done mpv "$mpv_inputs"; then step "mpv"
  fresh mpv
  rsync -a --exclude .git /vendor/mpv/ /work/src/mpv/src/
  quiet mpv-setup meson setup /work/src/mpv/build /work/src/mpv/src "${MPV_FLAGS[@]}" -Dc_link_args="$MPV_LINK"
  quiet mpv-build ninja -C /work/src/mpv/build -j"$JOBS"
  mark_done mpv "$mpv_inputs"; fi

step "result"
library=$(find /work/src/mpv/build -maxdepth 1 -type f -name 'libmpv.so.2.*' | head -1)
cp "$library" /out/libmpv.so.2
strip --strip-unneeded /out/libmpv.so.2
mkdir -p /out/include/mpv
cp /vendor/mpv/include/mpv/*.h /out/include/mpv/
cat /work/prefix/source-*.txt > /out/SOURCES.txt
{ gcc --version | head -1; echo "meson $(meson --version)"; nasm --version; } >> /out/SOURCES.txt
# The licence of everything that is linked into the library travels with it.
mkdir -p /out/licenses
cp /vendor/mpv/LICENSE.GPL /out/licenses/mpv-LICENSE.GPL
cp /vendor/mpv/Copyright /out/licenses/mpv-Copyright
cp /vendor/ffmpeg/COPYING.GPLv3 /out/licenses/ffmpeg-COPYING.GPLv3
cp /vendor/ffmpeg/LICENSE.md /out/licenses/ffmpeg-LICENSE.md
cp /work/src/lua/COPYRIGHT /out/licenses/lua-COPYRIGHT
cp /work/src/dav1d/COPYING /out/licenses/dav1d-COPYING
cp /work/src/uchardet/COPYING /out/licenses/uchardet-COPYING
cp /work/src/libdisplay-info/LICENSE /out/licenses/libdisplay-info-LICENSE
cp /work/src/libass/COPYING /out/licenses/libass-COPYING
cp /work/src/libplacebo/LICENSE /out/licenses/libplacebo-LICENSE

# The program that links the library, and the addon through which Electron receives its buffers. They are built
# here for the same reason as the library: one compiler and one C library floor for everything that ships.
gcc -O2 -Wall -Wextra -std=gnu11 -o /out/setdown-video-host /tooling/video-host/video-host.c \
  -I/out/include -L/out -l:libmpv.so.2 -lEGL -lgbm -Wl,-rpath,'$ORIGIN' -Wl,--as-needed
gcc -O2 -Wall -Wextra -std=gnu11 -shared -fPIC -o /out/video-fd.node /tooling/video-fd/video-fd.c -I/opt/node-headers/include/node
strip --strip-unneeded /out/setdown-video-host /out/video-fd.node

ls -la /out/libmpv.so.2 /out/setdown-video-host /out/video-fd.node
for file in libmpv.so.2 setdown-video-host video-fd.node; do
  echo "$file needs:$(readelf -d "/out/$file" | awk '/NEEDED/ {printf " %s", $5}')"
  echo "$file newest glibc symbol: $(objdump -T "/out/$file" | grep -o 'GLIBC_[0-9.]*' | sort -uV | tail -1)"
done
echo "exported: $(nm -D --defined-only /out/libmpv.so.2 | grep -c ' mpv_') mpv symbols, $(nm -D --defined-only /out/libmpv.so.2 | grep -vc ' mpv_') others"
