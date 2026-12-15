#!/bin/bash
# The Apple silicon engines of the Mac package, rebuilt for macOS 13.0.
#
# A Mac package bundles three programs nobody compiles during a release:
# ffmpeg, ffprobe and whisper-cli. The arm64 ones every release up to 1.8.1
# ships were built once, on a Mac running macOS 15.5, with no deployment target
# -- so each declares `minos 15.5`. scripts/sign-native-update.mjs names the
# highest minos of the bundled runtime as the update's minimum macOS, and an
# Apple silicon Mac on 13.0-15.4 therefore refuses the update, although
# Info.plist promises 13.0 and the Intel engines were built for 13.0 from the
# start (scripts/build-intel-inputs.sh).
#
# This rebuilds the three from the sources the current ones were built from,
# with the switches they were built with, and changes one thing: the deployment
# target. It is the arm64 counterpart of build-intel-inputs.sh and follows it
# wherever the two targets agree.
#
# What the current binaries say about themselves (release/inputs-1.0.3, the set
# pinned as `macos-inputs-1`), and what is taken from each:
#
#   ffmpeg, ffprobe  `-buildconf`: FFmpeg 7.1.1, Apple clang 1700.0.13.5,
#                    --arch=arm64 --cc=/usr/bin/clang --enable-gpl
#                    --enable-libx264 --disable-shared --enable-static
#                    --disable-doc --disable-debug --disable-ffplay
#                    --disable-sdl2. Repeated here word for word.
#   x264             linked statically, from the archive that ships beside the
#                    binaries: `git get-tar-commit-id` on it answers 0480cb05.
#                    The binary holds no OpenCL library path (the Intel one
#                    does), hence --disable-opencl, as the Windows build has it.
#   whisper-cli      `--version` says 1.9.1, but it is not the v1.9.1 tag. ggml
#                    compiles `git rev-parse --short HEAD` of its checkout into
#                    the program, and this one carries `080bbbe` beside ggml
#                    0.16.0: a commit 154 after the tag, which is what is pinned
#                    here. Static, Metal with the shader source embedded,
#                    Accelerate BLAS, no OpenMP, no Core ML -- read from its
#                    load commands, imports and strings. Its code uses the
#                    dot-product extension and nothing newer, which is what
#                    ggml's "native" build produces on an M1.
#
# What differs, on purpose:
#
#   - MACOSX_DEPLOYMENT_TARGET=13.0 for every compiler and linker call.
#   - whisper.cpp is told its CPU (-mcpu=apple-m1, GGML_NATIVE=OFF) instead of
#     asking the machine it is built on. On an M1 that is the same code; on a
#     newer runner it is the difference between a program for every Apple
#     silicon Mac and one the oldest of them kills with SIGILL.
#   - Nothing from Homebrew or the caller's environment reaches a compiler:
#     every build runs under `env -i`, and pkg-config sees the x264 prefix only.
#
# Two things a rebuild does not change. Both are reported at the end:
#
#   - `bin/node` is carried over untouched. It is Node 24.13.0 and declares
#     minos 13.5, so the floor of the package becomes 13.5, not 13.0.
#   - whisper.cpp calls Accelerate's new BLAS interface
#     (cblas_sgemm$NEWLAPACK$ILP64, macOS 13.3) without asking whether it is
#     there. Built for 13.0 that import turns weak: the program starts on
#     13.0-13.2 and dies in its first CPU matrix product. Harmless while Node
#     holds the floor at 13.5, and not a day longer.
#
# It publishes nothing and approves nothing. What it leaves is a candidate set
# in the layout of the one it replaces, with an `approved-inputs.json` in the
# shape scripts/stage-macos-inputs.mjs writes for Intel. Pinning that set in
# packaging/macos/cloud-inputs.json and publishing it is a person's decision.
#
#   build --base=<dir> --work=<dir> --out=<dir>
#       <base>  the current approved arm64 set (bin/, models/, sources/), as
#               `scripts/macos-cloud-inputs.mjs fetch --arch=arm64` unpacks it
#       <work>  an absent or empty directory for sources and build trees. Its
#               path is compiled into the programs, so give it the same name
#               every time
#       <out>   an absent or empty directory for the archive and its records
#   smoke --set=<dir> [--scratch=<dir>]
#       runs the programs of an unpacked set on this Mac. It needs the set and
#       nothing else, so it can be run by hand on a Mac no hosted runner
#       resembles.
#
# `build` compiles FFmpeg with every core the machine has, which is work for a
# hosted runner and far too much for the release laptop. It refuses to start
# outside GitHub Actions unless SOTY_ALLOW_LOCAL_BUILD=1 says the machine can
# take it.
set -euo pipefail

declare -rx DEPLOYMENT_TARGET='13.0'
# The first Apple silicon generation, which every later one is a superset of.
declare -rx CPU_BASELINE='apple-m1'
# The compiler and SDK both existing sets were built with (Xcode 16.4). A newer
# SDK offers FFmpeg's configure more to find, and that would be another FFmpeg.
declare -r EXPECTED_CLANG='clang-1700.0.13.5'
declare -r EXPECTED_SDK='15.5'

declare -rx PIN_FFMPEG_VERSION='7.1.1'
declare -rx PIN_FFMPEG_SOURCE='https://ffmpeg.org/releases/ffmpeg-7.1.1.tar.xz'
declare -rx PIN_FFMPEG_SOURCE_SHA256='733984395e0dbbe5c046abda2dc49a5544e7e0e1e2366bba849222ae9e3a03b1'
declare -rx PIN_X264_REVISION='0480cb05fa188d37ae87e8f4fd8f1aea3711f7ee'
declare -rx PIN_X264_SOURCE='https://code.videolan.org/videolan/x264.git'
declare -rx PIN_X264_SOURCE_SHA256='be32b1e787ca8e905c10b956d2a5be0b99847deea2ff53be0cd93e488cd90323'
# dav1d, the AV1 decoder (BSD-2-Clause). FFmpeg's own `av1` decoder works only
# with a hardware accelerator, which Soty does not turn on, so without this an
# AV1 file cannot be read at all. Linked statically into ffmpeg and ffprobe.
# The sha256 is the one VideoLAN publishes beside the tarball (.tar.xz.sha256).
declare -rx PIN_DAV1D_VERSION='1.5.5'
declare -rx PIN_DAV1D_SOURCE='https://downloads.videolan.org/pub/videolan/dav1d/1.5.5/dav1d-1.5.5.tar.xz'
declare -rx PIN_DAV1D_SOURCE_SHA256='ca96b1d0ba3f01f55de7231d775892b64994ba061aaeeaaa4f662a390b3abf9e'
declare -rx PIN_WHISPER_VERSION='1.9.1'
declare -rx PIN_WHISPER_REVISION='080bbbe85230f624f0b52127f1ae1218247989f9'
declare -rx PIN_WHISPER_SOURCE='https://github.com/ggml-org/whisper.cpp.git'
# Not rebuilt: the same bytes as in the set this one replaces.
declare -rx PIN_NODE_VERSION='24.13.0'
declare -rx PIN_NODE_SOURCE='https://nodejs.org/dist/v24.13.0/node-v24.13.0-darwin-arm64.tar.gz'
declare -rx PIN_NODE_SHA256='4551f1dbed663d0beedd0f96af95a49a9838dd6899130b41a7d8819692ea4bee'
declare -r PIN_NODE_MINOS='13.5'
declare -rx PIN_VAD_VERSION='5.1.2'
declare -rx PIN_VAD_SOURCE='https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v5.1.2.bin'
declare -rx PIN_VAD_SHA256='29940d98d42b91fbd05ce489f3ecf7c72f0a42f027e4875919a28fb4c04ea2cf'
# The CMake of the Intel recipe, by the digest of its macOS wheel.
declare -r PIN_CMAKE_VERSION='3.31.6'
declare -r PIN_CMAKE_WHEEL_SHA256='da9d4fd9abd571fd016ddb27da0428b10277010b23bb21e3678f8b9e96e1686e'
# What builds dav1d, by the digests of their wheels (meson is pure Python and the newest one the
# system Python 3.9 accepts; ninja is a universal2 binary).
declare -r PIN_MESON_VERSION='1.11.2'
declare -r PIN_MESON_WHEEL_SHA256='7e4f6e83fec83e3eaac928e058b073c7557b282c35b6a2024cea143a39926a39'
declare -r PIN_NINJA_VERSION='1.13.2'
declare -r PIN_NINJA_WHEEL_SHA256='fd82e26c0706ad4ab88e5fdd26f3fab0a987a90f810160f6c322e752c6af298b'

# Every library the current engines load. All of them are part of macOS 13, and
# the Intel engines built for 13.0 load the same ones. A name outside this list
# is a Homebrew library that leaked into a build, or a framework nobody has
# held against the floor.
readonly MACOS13_LIBRARIES='/System/Library/Frameworks/AVFoundation.framework/Versions/A/AVFoundation
/System/Library/Frameworks/Accelerate.framework/Versions/A/Accelerate
/System/Library/Frameworks/AppKit.framework/Versions/C/AppKit
/System/Library/Frameworks/AudioToolbox.framework/Versions/A/AudioToolbox
/System/Library/Frameworks/CoreAudio.framework/Versions/A/CoreAudio
/System/Library/Frameworks/CoreFoundation.framework/Versions/A/CoreFoundation
/System/Library/Frameworks/CoreGraphics.framework/Versions/A/CoreGraphics
/System/Library/Frameworks/CoreImage.framework/Versions/A/CoreImage
/System/Library/Frameworks/CoreMedia.framework/Versions/A/CoreMedia
/System/Library/Frameworks/CoreServices.framework/Versions/A/CoreServices
/System/Library/Frameworks/CoreVideo.framework/Versions/A/CoreVideo
/System/Library/Frameworks/Foundation.framework/Versions/C/Foundation
/System/Library/Frameworks/Metal.framework/Versions/A/Metal
/System/Library/Frameworks/MetalKit.framework/Versions/A/MetalKit
/System/Library/Frameworks/OpenGL.framework/Versions/A/OpenGL
/System/Library/Frameworks/Security.framework/Versions/A/Security
/System/Library/Frameworks/VideoToolbox.framework/Versions/A/VideoToolbox
/usr/lib/libSystem.B.dylib
/usr/lib/libbz2.1.0.dylib
/usr/lib/libc++.1.dylib
/usr/lib/libiconv.2.dylib
/usr/lib/libobjc.A.dylib
/usr/lib/libz.1.dylib'

# An import turns weak when the SDK says the symbol is newer than the deployment
# target. The program still starts on the older macOS; what happens next depends
# on whether the caller asks before it calls. So every weak import is a claim
# about macOS 13.0 that somebody has to have read. These have been:
#
#   MTLResidencySetDescriptor (macOS 15.0)  ggml asks `@available(macOS 15.0, *)`
#                                           before each use.
#   cblas_sgemm$NEWLAPACK$ILP64 (13.3)      ggml-blas does not ask. See the top
#                                           of this file.
#   _availability_version_check,            not newer APIs: they are how `@available`
#   dispatch_once_f                         itself asks. The compiler's runtime
#                                           (compiler-rt, os_version_check.c) links
#                                           them weakly so that the question can be
#                                           put on any macOS; both are in libSystem
#                                           long before 13.0. They appear as soon as
#                                           one `@available` is compiled in -- the
#                                           first hosted build showed them.
#
# FFmpeg is expected to have none: its configure compiles with
# -Werror=partial-availability, and the Intel engines built for 13.0 against
# this SDK have none.
readonly WHISPER_WEAK_IMPORTS='_OBJC_CLASS_$_MTLResidencySetDescriptor
_cblas_sgemm$NEWLAPACK$ILP64
__availability_version_check
_dispatch_once_f'
readonly FFMPEG_WEAK_IMPORTS=''

# The commit ggml compiles in, as `git rev-parse --short` abbreviates it: seven
# characters in a checkout of one commit, more in a larger repository. A tree
# with local changes gets a `-dirty` suffix, which this does not match.
readonly WHISPER_COMMIT_STRING="${PIN_WHISPER_REVISION:0:7}[0-9a-f]{0,33}"

# Instructions of CPU extensions an M1 does not have (int8 matrix multiply,
# BF16). FFmpeg and x264 carry some behind a run-time check; ggml decides at
# compile time, so in whisper-cli one of these is a crash on the oldest Macs.
readonly BEYOND_M1='[[:space:]](smmla|ummla|usmmla|usdot|sudot|bfdot|bfmmla|bfmlalb|bfmlalt|bfcvt|bfcvtn|bfcvtn2)[[:space:]]'

base=''
work=''
out=''
set_dir=''
scratch=''
smoke_summary=''
hermetic_env=()

fail() {
  printf 'build-macos-arm64-inputs: %s\n' "$*" >&2
  exit 1
}

step() { printf '\n== %s\n' "$*"; }

sha256_of() { /usr/bin/shasum -a 256 "$1" | /usr/bin/awk '{ print $1 }'; }

require_sha256() {
  local label=$1 file=$2 expected=$3 actual
  [[ -f "$file" ]] || fail "$label is missing: $file"
  actual=$(sha256_of "$file")
  [[ "$actual" == "$expected" ]] || fail "$label is $actual, the pin says $expected"
}

# `grep -c`, which reads its input to the end. `grep -q` stops at the first
# match, and under pipefail the program it stopped listening to fails the line.
count_lines() { /usr/bin/grep -c "$@" || true; }

# One field of a program's LC_BUILD_VERSION: platform, minos or sdk.
build_version() {
  /usr/bin/otool -arch arm64 -l "$1" | /usr/bin/awk -v field="$2" '
    $1 == "cmd" { inside = ($2 == "LC_BUILD_VERSION") }
    inside && !found && $1 == field { print $2; found = 1 }'
}

libraries_of() {
  /usr/bin/otool -arch arm64 -L "$1" | /usr/bin/awk 'NR > 1 { print $1 }' | LC_ALL=C /usr/bin/sort
}

weak_imports_of() {
  /usr/bin/nm -um "$1" |
    /usr/bin/sed -n 's/^.*(undefined) weak external \(.*\) (from .*)$/\1/p' |
    LC_ALL=C /usr/bin/sort
}

# True when version $1 is at least $2.
version_at_least() {
  /usr/bin/awk -v have="$1" -v want="$2" 'BEGIN {
    split(have, h, "."); split(want, w, ".")
    for (i = 1; i <= 3; i++) {
      if ((h[i] + 0) > (w[i] + 0)) exit 0
      if ((h[i] + 0) < (w[i] + 0)) exit 1
    }
    exit 0
  }'
}

# Everything an FFmpeg build can do, as the build lists it.
ffmpeg_inventory() {
  local list
  for list in encoders decoders muxers demuxers filters bsfs protocols hwaccels devices pix_fmts; do
    printf '== %s\n' "$list"
    "$1" -hide_banner "-$list"
  done
}

# The configure line a build reports, without the paths of the machine it was
# configured on.
ffmpeg_configuration() {
  "$1" -hide_banner -version | /usr/bin/sed -n 's/^configuration: //p' | /usr/bin/sed -E \
    -e 's#--prefix=[^ ]+#--prefix=PREFIX#' \
    -e 's#--extra-cflags=-I[^ ]+#--extra-cflags=-IPREFIX/include#' \
    -e 's#--extra-ldflags=-L[^ ]+#--extra-ldflags=-LPREFIX/lib#'
}

# The one thing the rebuilt FFmpeg may list that the current one does not: dav1d.
without_dav1d() { /usr/bin/grep -v 'libdav1d' || true; }

# A compiler sees what is listed in hermetic_env and nothing else.
hermetic() { /usr/bin/env -i "${hermetic_env[@]}" "$@"; }

in_tree() {
  local tree=$1
  shift
  (cd "$tree" && hermetic "$@")
}

# A build step, with its output in a log and the end of that log on failure.
logged() {
  local log="$work/logs/$1.log"
  shift
  printf '$ %s\n' "$*" >> "$log"
  if ! "$@" >> "$log" 2>&1; then
    /usr/bin/tail -n 60 "$log" >&2
    fail "this step failed (log: $log): $*"
  fi
}

# What is claimed about a rebuilt engine, read from the file and never from the
# build that made it. $3 is the engine it replaces, $4 its reviewed weak imports.
check_engine() {
  local name=$1 file=$2 current=$3 reviewed=$4 found
  [[ "$(/usr/bin/lipo -archs "$file")" == arm64 ]] || fail "$name is not a thin arm64 program"
  found=$(build_version "$file" platform)
  [[ "$found" == 1 || "$found" == MACOS ]] ||
    fail "$name is built for platform ${found:-none}, not macOS"
  found=$(build_version "$file" minos)
  [[ "$found" == "$DEPLOYMENT_TARGET" ]] ||
    fail "$name declares minos ${found:-nothing}, not $DEPLOYMENT_TARGET"
  found=$(/usr/bin/otool -arch arm64 -l "$file" | count_lines 'cmd LC_RPATH')
  [[ "$found" == 0 ]] || fail "$name carries a run-time search path"
  found=$(libraries_of "$file" | /usr/bin/grep -Fxv -f <(printf '%s\n' "$MACOS13_LIBRARIES") || true)
  [[ -z "$found" ]] || fail "$name loads what is not known to be part of macOS 13: $found"
  if ! /usr/bin/diff <(libraries_of "$current") <(libraries_of "$file") \
    > "$work/logs/$name-libraries.diff"; then
    /bin/cat "$work/logs/$name-libraries.diff" >&2
    fail "$name does not load what the current $name loads: a feature came or went"
  fi
  found=$(weak_imports_of "$file" | /usr/bin/grep -Fxv -f <(printf '%s\n' "$reviewed") || true)
  [[ -z "$found" ]] ||
    fail "$name imports, weakly, what is newer than macOS $DEPLOYMENT_TARGET and nobody has reviewed: $found"
  /usr/bin/codesign --verify --strict "$file" 2> /dev/null ||
    fail "$name carries no valid ad-hoc signature, and Apple silicon runs nothing without one"
}

build() {
  [[ "${GITHUB_ACTIONS:-}" == true || "${SOTY_ALLOW_LOCAL_BUILD:-}" == 1 ]] ||
    fail 'build compiles FFmpeg with every core. It belongs on a hosted runner (.github/workflows/build-macos-inputs.yml); SOTY_ALLOW_LOCAL_BUILD=1 is for a Mac that can take it.'
  [[ "$(/usr/bin/uname -s)" == Darwin && "$(/usr/bin/uname -m)" == arm64 ]] ||
    fail 'an Apple silicon Mac is required: nothing here cross-compiles'
  [[ -n "$base" && -n "$work" && -n "$out" ]] || fail 'build needs --base, --work and --out'
  [[ "$base" == /* && -d "$base" ]] || fail "--base must be an existing absolute directory: $base"
  # configure and make split on spaces, and this path is compiled into the programs.
  [[ "$work" =~ ^/[A-Za-z0-9_./-]+$ ]] || fail "--work must be an absolute path of plain characters: $work"
  [[ "$out" == /* ]] || fail "--out must be absolute: $out"
  local directory tool name found before now digest
  # A tree left by an earlier run is not evidence of what this run built.
  for directory in "$work" "$out"; do
    if [[ -e "$directory" && -n "$(/bin/ls -A "$directory")" ]]; then
      fail "$directory is not empty"
    fi
  done
  for tool in git node python3 pkg-config; do
    command -v "$tool" > /dev/null || fail "$tool is not on PATH"
  done
  local repo
  repo=$(cd "$(/usr/bin/dirname "$0")/../.." && pwd)
  [[ -f "$repo/scripts/macos-cloud-inputs.mjs" ]] || fail "this script is not in its repository: $repo"
  local tools="$work/tools" prefix="$work/prefix" new_set="$work/set"
  /bin/mkdir -p "$work/logs" "$work/tmp" "$work/home" "$tools/bin" "$out"

  step 'Toolchain'
  local clang_banner sdk_version xcode_version macos_version
  clang_banner=$(/usr/bin/clang --version | /usr/bin/sed -n 1p)
  sdk_version=$(/usr/bin/xcrun --sdk macosx --show-sdk-version)
  xcode_version=$(/usr/bin/xcodebuild -version 2> /dev/null | /usr/bin/paste -sd' ' - || true)
  macos_version=$(/usr/bin/sw_vers -productVersion)
  printf '%s\nSDK %s, %s, macOS %s\n' "$clang_banner" "$sdk_version" "${xcode_version:-no Xcode}" "$macos_version"
  [[ "$clang_banner" == *"($EXPECTED_CLANG)"* ]] ||
    fail "the compiler is not $EXPECTED_CLANG (Xcode 16.4), which built both existing sets. Select that Xcode with DEVELOPER_DIR, or change the pin on purpose."
  [[ "$sdk_version" == "$EXPECTED_SDK" ]] ||
    fail "the SDK is $sdk_version, not $EXPECTED_SDK, which both existing sets were built against"

  step 'The current set, and the sources inside it'
  local ffmpeg_archive="$base/sources/ffmpeg-$PIN_FFMPEG_VERSION.tar.xz"
  local x264_archive="$base/sources/x264-source.tar.gz"
  local vad_model="$base/models/ggml-silero-v5.1.2.bin"
  require_sha256 'the FFmpeg source archive' "$ffmpeg_archive" "$PIN_FFMPEG_SOURCE_SHA256"
  require_sha256 'the x264 source archive' "$x264_archive" "$PIN_X264_SOURCE_SHA256"
  require_sha256 'bin/node' "$base/bin/node" "$PIN_NODE_SHA256"
  require_sha256 'the voice-activity model' "$vad_model" "$PIN_VAD_SHA256"
  for name in ffmpeg ffprobe whisper-cli; do
    [[ -x "$base/bin/$name" ]] || fail "the current set has no bin/$name to compare with"
  done
  # A `git archive` names its commit in its first header. git stops reading
  # there, which gunzip takes badly and which is not an error.
  found=$({ /usr/bin/gunzip -c "$x264_archive" || true; } 2> /dev/null | git get-tar-commit-id || true)
  [[ "$found" == "$PIN_X264_REVISION" ]] ||
    fail "the x264 archive is of commit ${found:-unknown}, not $PIN_X264_REVISION"
  # The current whisper-cli has to name the commit pinned above, or the pin is
  # a guess about what people run today.
  found=$(/usr/bin/strings -a "$base/bin/whisper-cli" | count_lines -E -x "$WHISPER_COMMIT_STRING")
  [[ "$found" != 0 ]] ||
    fail "the current whisper-cli does not name commit ${PIN_WHISPER_REVISION:0:7} as its source"
  # The current engines are run below, to be compared with. They start on
  # nothing older than what they declare.
  for name in ffmpeg whisper-cli; do
    found=$(build_version "$base/bin/$name" minos)
    version_at_least "$macos_version" "$found" ||
      fail "the current $name needs macOS $found and this is $macos_version: nothing to compare the rebuilt one with"
  done
  printf 'verified: FFmpeg %s, x264 %s, node %s, VAD %s\n' \
    "$PIN_FFMPEG_VERSION" "${PIN_X264_REVISION:0:8}" "$PIN_NODE_VERSION" "$PIN_VAD_VERSION"

  step 'Sources'
  local dav1d_archive="$work/downloads/dav1d-$PIN_DAV1D_VERSION.tar.xz"
  /bin/mkdir -p "$work/downloads"
  /usr/bin/curl -fsSL --retry 3 -o "$dav1d_archive" "$PIN_DAV1D_SOURCE" ||
    fail "could not download $PIN_DAV1D_SOURCE"
  require_sha256 'the dav1d source archive' "$dav1d_archive" "$PIN_DAV1D_SOURCE_SHA256"
  local dav1d_tree="$work/dav1d-$PIN_DAV1D_VERSION"
  /usr/bin/tar -xJf "$dav1d_archive" -C "$work"
  [[ -f "$dav1d_tree/meson.build" ]] || fail 'the dav1d archive did not unpack to dav1d-<version>'
  local x264_tree="$work/x264" ffmpeg_tree="$work/ffmpeg-$PIN_FFMPEG_VERSION"
  local whisper_tree="$work/whisper.cpp" whisper_build="$work/whisper-build"
  /bin/mkdir -p "$x264_tree"
  /usr/bin/tar -xzf "$x264_archive" -C "$x264_tree"
  /usr/bin/tar -xJf "$ffmpeg_archive" -C "$work"
  [[ -x "$x264_tree/configure" && -x "$ffmpeg_tree/configure" ]] ||
    fail 'a source archive did not unpack to the tree its name promises'
  # As build-intel-inputs.sh takes it: the one commit, by its hash, no hooks.
  git init -q "$whisper_tree"
  git -C "$whisper_tree" config core.hooksPath "$work/no-hooks"
  git -C "$whisper_tree" remote add origin "$PIN_WHISPER_SOURCE"
  git -C "$whisper_tree" fetch -q --depth=1 origin "$PIN_WHISPER_REVISION"
  git -C "$whisper_tree" checkout -q --detach FETCH_HEAD
  [[ "$(git -C "$whisper_tree" rev-parse HEAD)" == "$PIN_WHISPER_REVISION" ]] ||
    fail 'the whisper.cpp checkout is not the pinned commit'
  [[ -z "$(git -C "$whisper_tree" status --porcelain)" ]] ||
    fail 'the whisper.cpp tree holds more than its commit; refusing a provenance claim'
  printf 'whisper.cpp at %s\n' "$PIN_WHISPER_REVISION"

  step "CMake $PIN_CMAKE_VERSION"
  python3 -m venv "$tools/venv"
  printf 'cmake==%s --hash=sha256:%s\n' "$PIN_CMAKE_VERSION" "$PIN_CMAKE_WHEEL_SHA256" \
    > "$tools/requirements.txt"
  logged cmake-install "$tools/venv/bin/python" -m pip install --disable-pip-version-check \
    --require-hashes --only-binary=:all: -r "$tools/requirements.txt"
  /bin/ln -s "$tools/venv/bin/cmake" "$tools/bin/cmake"
  step "Meson $PIN_MESON_VERSION and Ninja $PIN_NINJA_VERSION"
  printf 'meson==%s --hash=sha256:%s\nninja==%s --hash=sha256:%s\n' \
    "$PIN_MESON_VERSION" "$PIN_MESON_WHEEL_SHA256" "$PIN_NINJA_VERSION" "$PIN_NINJA_WHEEL_SHA256" \
    > "$tools/requirements-dav1d.txt"
  logged meson-install "$tools/venv/bin/python" -m pip install --disable-pip-version-check \
    --require-hashes --only-binary=:all: -r "$tools/requirements-dav1d.txt"
  /bin/ln -s "$tools/venv/bin/meson" "$tools/bin/meson"
  /bin/ln -s "$tools/venv/bin/ninja" "$tools/bin/ninja"
  /bin/ln -s "$(command -v pkg-config)" "$tools/bin/pkg-config"

  local jobs
  jobs=${SOTY_BUILD_JOBS:-$(/usr/sbin/sysctl -n hw.logicalcpu)}
  hermetic_env=(
    "HOME=$work/home"
    "PATH=$tools/bin:/usr/bin:/bin:/usr/sbin:/sbin"
    "TMPDIR=$work/tmp"
    'LC_ALL=C'
    "MACOSX_DEPLOYMENT_TARGET=$DEPLOYMENT_TARGET"
    # Replaces pkg-config's own search path: Homebrew's libraries do not exist.
    "PKG_CONFIG_LIBDIR=$prefix/lib/pkgconfig"
  )
  if [[ -n "${DEVELOPER_DIR:-}" ]]; then hermetic_env+=("DEVELOPER_DIR=$DEVELOPER_DIR"); fi

  step 'x264'
  local x264_configure=(--prefix="$prefix" --enable-static --disable-cli --disable-opencl)
  logged x264 in_tree "$x264_tree" /usr/bin/env CC=/usr/bin/clang ./configure "${x264_configure[@]}"
  logged x264 in_tree "$x264_tree" /usr/bin/make -j"$jobs"
  logged x264 in_tree "$x264_tree" /usr/bin/make install

  step "dav1d $PIN_DAV1D_VERSION"
  local dav1d_configure=(
    --prefix="$prefix" --libdir=lib --buildtype=release --default-library=static
    -Denable_tools=false -Denable_tests=false -Denable_examples=false
    -Dbitdepths=8,16
  )
  logged dav1d in_tree "$dav1d_tree" /usr/bin/env CC=/usr/bin/clang meson setup build "${dav1d_configure[@]}"
  logged dav1d in_tree "$dav1d_tree" ninja -C build -j"$jobs"
  logged dav1d in_tree "$dav1d_tree" ninja -C build install

  step "FFmpeg $PIN_FFMPEG_VERSION"
  local ffmpeg_configure=(
    --prefix="$prefix" --arch=arm64 --cc=/usr/bin/clang --enable-gpl --enable-libx264 --enable-libdav1d
    --disable-shared --enable-static --disable-doc --disable-debug --disable-ffplay --disable-sdl2
    --extra-cflags="-I$prefix/include" --extra-ldflags="-L$prefix/lib"
  )
  logged ffmpeg in_tree "$ffmpeg_tree" ./configure "${ffmpeg_configure[@]}"
  logged ffmpeg in_tree "$ffmpeg_tree" /usr/bin/make -j"$jobs" ffmpeg ffprobe

  step "whisper.cpp $PIN_WHISPER_VERSION at ${PIN_WHISPER_REVISION:0:7}"
  local whisper_cmake=(
    -G 'Unix Makefiles'
    -DCMAKE_BUILD_TYPE=Release
    -DCMAKE_C_COMPILER=/usr/bin/clang
    -DCMAKE_CXX_COMPILER=/usr/bin/clang++
    -DCMAKE_OSX_ARCHITECTURES=arm64
    -DCMAKE_OSX_DEPLOYMENT_TARGET="$DEPLOYMENT_TARGET"
    -DCMAKE_C_FLAGS="-mcpu=$CPU_BASELINE"
    -DCMAKE_CXX_FLAGS="-mcpu=$CPU_BASELINE"
    -DBUILD_SHARED_LIBS=OFF
    -DGGML_BACKEND_DL=OFF
    -DGGML_NATIVE=OFF
    -DGGML_CCACHE=OFF
    -DGGML_OPENMP=OFF
    -DGGML_ACCELERATE=ON
    -DGGML_BLAS=ON
    -DGGML_BLAS_VENDOR=Apple
    -DGGML_METAL=ON
    -DGGML_METAL_EMBED_LIBRARY=ON
    -DWHISPER_COREML=OFF
    -DWHISPER_SDL2=OFF
    -DWHISPER_CURL=OFF
    -DWHISPER_BUILD_TESTS=OFF
  )
  logged whisper hermetic cmake -S "$whisper_tree" -B "$whisper_build" "${whisper_cmake[@]}"
  logged whisper hermetic cmake --build "$whisper_build" --target whisper-cli --parallel "$jobs"

  # An object compiled for a newer macOS than the program it is linked into is
  # how a deployment target is lost without anything failing.
  found=$(/bin/cat "$work"/logs/*.log | count_lines 'built for newer')
  [[ "$found" == 0 ]] || fail 'a linker warned of an object built for a newer macOS; see the logs'

  step 'The new set'
  /bin/mkdir -p "$new_set/bin" "$new_set/models" "$new_set/sources"
  /usr/bin/install -m 0755 "$base/bin/node" "$new_set/bin/node"
  /usr/bin/install -m 0755 "$ffmpeg_tree/ffmpeg" "$new_set/bin/ffmpeg"
  /usr/bin/install -m 0755 "$ffmpeg_tree/ffprobe" "$new_set/bin/ffprobe"
  /usr/bin/install -m 0755 "$whisper_build/bin/whisper-cli" "$new_set/bin/whisper-cli"
  /usr/bin/install -m 0644 "$vad_model" "$new_set/models/ggml-silero-v5.1.2.bin"
  /usr/bin/install -m 0644 "$ffmpeg_archive" "$new_set/sources/ffmpeg-$PIN_FFMPEG_VERSION.tar.xz"
  /usr/bin/install -m 0644 "$x264_archive" "$new_set/sources/x264-source.tar.gz"
  /usr/bin/install -m 0644 "$dav1d_archive" "$new_set/sources/dav1d-$PIN_DAV1D_VERSION.tar.xz"

  step 'What the rebuilt engines are'
  check_engine ffmpeg "$new_set/bin/ffmpeg" "$base/bin/ffmpeg" "$FFMPEG_WEAK_IMPORTS"
  check_engine ffprobe "$new_set/bin/ffprobe" "$base/bin/ffprobe" "$FFMPEG_WEAK_IMPORTS"
  check_engine whisper-cli "$new_set/bin/whisper-cli" "$base/bin/whisper-cli" "$WHISPER_WEAK_IMPORTS"
  found=$(/usr/bin/otool -arch arm64 -tv "$new_set/bin/whisper-cli" | count_lines -E "$BEYOND_M1")
  [[ "$found" == 0 ]] ||
    fail "whisper-cli holds $found instructions an M1 does not have: it was built for the build machine"
  found=$(/usr/bin/strings -a "$new_set/bin/ffmpeg" | count_lines 'OpenCL.framework')
  [[ "$found" == 0 ]] || fail 'ffmpeg holds x264 with OpenCL, which the current ffmpeg does not'
  found=$(/usr/bin/strings -a "$new_set/bin/whisper-cli" | count_lines -E -x "$WHISPER_COMMIT_STRING")
  [[ "$found" != 0 ]] || fail 'whisper-cli does not name the pinned commit, clean, as its source'
  found=$("$new_set/bin/whisper-cli" --version) || fail 'the rebuilt whisper-cli does not start'
  [[ "$found" == "whisper.cpp version: $PIN_WHISPER_VERSION" ]] || fail "whisper-cli answers: $found"
  for name in ffmpeg ffprobe; do
    found=$("$new_set/bin/$name" -hide_banner -version | /usr/bin/sed -n 1p) ||
      fail "the rebuilt $name does not start"
    [[ "$found" == "$name version $PIN_FFMPEG_VERSION "* ]] || fail "$name answers: $found"
    # The current configure line, with --enable-libdav1d and nothing else added.
    [[ "$(ffmpeg_configuration "$new_set/bin/$name")" == "$(ffmpeg_configuration "$base/bin/$name") --enable-libdav1d" ]] ||
      fail "$name was not configured as the current $name was: $(ffmpeg_configuration "$new_set/bin/$name")"
  done
  # The same switches on another deployment target could still be another
  # FFmpeg. Both are asked what they can do, and the answers have to match,
  # except for the libdav1d decoder, which the rebuilt one must list.
  ffmpeg_inventory "$base/bin/ffmpeg" > "$work/logs/ffmpeg-inventory-current.txt" ||
    fail 'the current ffmpeg does not list what it can do'
  ffmpeg_inventory "$new_set/bin/ffmpeg" > "$work/logs/ffmpeg-inventory-rebuilt.txt" ||
    fail 'the rebuilt ffmpeg does not list what it can do'
  /usr/bin/grep -q 'libdav1d' "$work/logs/ffmpeg-inventory-rebuilt.txt" ||
    fail 'the rebuilt ffmpeg does not list the libdav1d decoder'
  without_dav1d < "$work/logs/ffmpeg-inventory-rebuilt.txt" > "$work/logs/ffmpeg-inventory-rebuilt-core.txt"
  if ! /usr/bin/diff "$work/logs/ffmpeg-inventory-current.txt" "$work/logs/ffmpeg-inventory-rebuilt-core.txt" \
    > "$work/logs/ffmpeg-inventory.diff"; then
    /usr/bin/sed -n 1,40p "$work/logs/ffmpeg-inventory.diff" >&2
    fail 'the rebuilt ffmpeg does not list what the current one lists'
  fi
  (cd "$base/bin" && ./whisper-cli --help) > "$work/logs/whisper-help-current.txt" 2>&1 ||
    fail 'the current whisper-cli --help does not exit cleanly'
  (cd "$new_set/bin" && ./whisper-cli --help) > "$work/logs/whisper-help-rebuilt.txt" 2>&1 ||
    fail 'the rebuilt whisper-cli --help does not exit cleanly'
  /usr/bin/diff "$work/logs/whisper-help-current.txt" "$work/logs/whisper-help-rebuilt.txt" > /dev/null ||
    fail 'the rebuilt whisper-cli does not take the options the current one takes'
  printf 'three engines: arm64, minos %s, system libraries only, the abilities of the current ones\n' \
    "$DEPLOYMENT_TARGET"

  step 'Provenance'
  # The shape scripts/stage-macos-inputs.mjs writes for Intel, plus the commit
  # where a version does not name one.
  node - "$new_set" << 'NODE'
const { createHash } = require('node:crypto');
const { readFileSync, writeFileSync } = require('node:fs');
const path = require('node:path');

const [set] = process.argv.slice(2);
const pin = process.env;
const GPL = 'GPL-2.0-or-later';
const inputs = [
  ['node', 'bin/node', pin.PIN_NODE_VERSION, pin.PIN_NODE_SOURCE, 'MIT'],
  ['ffmpeg', 'bin/ffmpeg', pin.PIN_FFMPEG_VERSION, pin.PIN_FFMPEG_SOURCE, GPL],
  ['ffprobe', 'bin/ffprobe', pin.PIN_FFMPEG_VERSION, pin.PIN_FFMPEG_SOURCE, GPL],
  [
    'whisper',
    'bin/whisper-cli',
    pin.PIN_WHISPER_VERSION,
    pin.PIN_WHISPER_SOURCE,
    'MIT',
    pin.PIN_WHISPER_REVISION
  ],
  ['vad', 'models/ggml-silero-v5.1.2.bin', pin.PIN_VAD_VERSION, pin.PIN_VAD_SOURCE, 'MIT'],
  [
    'ffmpegSource',
    `sources/ffmpeg-${pin.PIN_FFMPEG_VERSION}.tar.xz`,
    pin.PIN_FFMPEG_VERSION,
    pin.PIN_FFMPEG_SOURCE,
    GPL
  ],
  ['x264Source', 'sources/x264-source.tar.gz', pin.PIN_X264_REVISION, pin.PIN_X264_SOURCE, GPL],
  [
    'dav1dSource',
    `sources/dav1d-${pin.PIN_DAV1D_VERSION}.tar.xz`,
    pin.PIN_DAV1D_VERSION,
    pin.PIN_DAV1D_SOURCE,
    'BSD-2-Clause'
  ]
];
const files = inputs.map(([key, relative, version, source, license, revision]) => ({
  key,
  sha256: createHash('sha256')
    .update(readFileSync(path.join(set, relative)))
    .digest('hex'),
  version,
  ...(revision ? { revision } : {}),
  source,
  license
}));
writeFileSync(
  path.join(set, 'approved-inputs.json'),
  JSON.stringify(
    { schemaVersion: 1, target: 'macos-arm64', cpuBaseline: pin.CPU_BASELINE, files },
    null,
    2
  ) + '\n'
);
NODE
  /bin/chmod 0644 "$new_set/approved-inputs.json"
  /bin/cp "$new_set/approved-inputs.json" "$out/approved-inputs.json"

  step 'Archive'
  # Packed as `macos-cloud-inputs.mjs pack` packs, and opened once more: what
  # travels is the archive, not the directory it was made from.
  local archive_name='soty-macos-arm64-inputs.tar.gz' content_pin unpacked
  COPYFILE_DISABLE=1 /usr/bin/tar -czf "$out/$archive_name" --exclude .DS_Store -C "$new_set" .
  /bin/mkdir -p "$work/archive-check"
  /usr/bin/tar -xzf "$out/$archive_name" -C "$work/archive-check"
  content_pin=$(node "$repo/scripts/macos-cloud-inputs.mjs" digest --arch=arm64 "$new_set")
  unpacked=$(node "$repo/scripts/macos-cloud-inputs.mjs" digest --arch=arm64 "$work/archive-check")
  [[ "$content_pin" == "$unpacked" ]] || fail 'the archive does not unpack to the set it was made from'
  printf '%s\n' "$content_pin" > "$out/cloud-inputs-pin.json"
  (cd "$out" && /usr/bin/shasum -a 256 "$archive_name" > "$archive_name.sha256")

  # The floor as scripts/sign-native-update.mjs computes it: the highest minos
  # of the four programs, and never below 13.0.
  local floor="$DEPLOYMENT_TARGET"
  : > "$work/facts.tsv"
  for name in node ffmpeg ffprobe whisper-cli; do
    found=$(build_version "$new_set/bin/$name" minos)
    if ! version_at_least "$floor" "$found"; then floor=$found; fi
    printf '%s\t%s\t%s\t%s\t%s\t%s\t%s\n' "$name" "$(build_version "$base/bin/$name" minos)" "$found" \
      "$(build_version "$new_set/bin/$name" sdk)" "$(sha256_of "$new_set/bin/$name")" \
      "$(weak_imports_of "$new_set/bin/$name" | /usr/bin/paste -sd, -)" \
      "$(libraries_of "$new_set/bin/$name" | /usr/bin/paste -sd, -)" >> "$work/facts.tsv"
  done

  REPORT_FLOOR="$floor" REPORT_MACOS="$macos_version" REPORT_XCODE="$xcode_version" \
    REPORT_CLANG="$clang_banner" REPORT_SDK="$sdk_version" REPORT_CMAKE="$PIN_CMAKE_VERSION" \
    REPORT_X264="./configure ${x264_configure[*]}" \
    REPORT_FFMPEG="./configure ${ffmpeg_configure[*]}" \
    REPORT_WHISPER="cmake ${whisper_cmake[*]}" \
    node - "$out" "$work/facts.tsv" "$archive_name" << 'NODE'
const { readFileSync, writeFileSync, statSync } = require('node:fs');
const path = require('node:path');

const [out, factsFile, archiveName] = process.argv.slice(2);
const env = process.env;
const binaries = readFileSync(factsFile, 'utf8')
  .trim()
  .split('\n')
  .map(line => {
    const [name, minosBefore, minos, sdk, sha256, weak, libraries] = line.split('\t');
    return {
      name,
      minosBefore,
      minos,
      sdk,
      sha256,
      weakImports: weak ? weak.split(',') : [],
      libraries: libraries ? libraries.split(',') : []
    };
  });
const report = {
  schemaVersion: 1,
  target: 'macos-arm64',
  deploymentTarget: env.DEPLOYMENT_TARGET,
  cpuBaseline: env.CPU_BASELINE,
  // What scripts/sign-native-update.mjs would name as the update's minimum.
  packageFloor: env.REPORT_FLOOR,
  toolchain: {
    macos: env.REPORT_MACOS,
    xcode: env.REPORT_XCODE,
    clang: env.REPORT_CLANG,
    sdk: env.REPORT_SDK,
    cmake: env.REPORT_CMAKE
  },
  recipe: { x264: env.REPORT_X264, ffmpeg: env.REPORT_FFMPEG, whisper: env.REPORT_WHISPER },
  binaries,
  provenance: JSON.parse(readFileSync(path.join(out, 'approved-inputs.json'), 'utf8')),
  // contentSha256, files and bytes of this target in packaging/macos/cloud-inputs.json.
  pin: JSON.parse(readFileSync(path.join(out, 'cloud-inputs-pin.json'), 'utf8')),
  archive: {
    name: archiveName,
    sha256: readFileSync(path.join(out, `${archiveName}.sha256`), 'utf8').split(' ')[0],
    bytes: statSync(path.join(out, archiveName)).size
  },
  run: {
    repository: env.GITHUB_REPOSITORY ?? null,
    sourceRevision: env.GITHUB_SHA ?? null,
    runId: env.GITHUB_RUN_ID ?? null,
    runAttempt: env.GITHUB_RUN_ATTEMPT ?? null,
    image: env.ImageOS ? `${env.ImageOS} ${env.ImageVersion ?? ''}`.trim() : null
  }
};
writeFileSync(path.join(out, 'build-report.json'), JSON.stringify(report, null, 2) + '\n');
NODE

  {
    printf '## macOS arm64 engines rebuilt for macOS %s\n\n' "$DEPLOYMENT_TARGET"
    printf '| File | minos, current | minos, rebuilt | SHA-256 |\n|---|---|---|---|\n'
    while IFS=$'\t' read -r name before now _ digest _; do
      printf '| `bin/%s` | %s | %s | `%s` |\n' "$name" "$before" "$now" "$digest"
    done < "$work/facts.tsv"
    printf '\nThe floor of a package built from this set is **macOS %s**' "$floor"
    if [[ "$floor" != "$DEPLOYMENT_TARGET" ]]; then
      printf ', not %s: `bin/node` is carried over and declares it' "$DEPLOYMENT_TARGET"
    fi
    printf '.\n\nFor `targets.arm64` in `packaging/macos/cloud-inputs.json`, once the set is approved:\n\n'
    printf '```json\n%s\n```\n\n' "$content_pin"
    printf 'Nothing was pinned or published by this run.\n'
  } > "$out/summary.md"
  printf '\n'
  /bin/cat "$out/summary.md"
}

noted() { printf -- '- %s\n' "$*" | /usr/bin/tee -a "$smoke_summary"; }

smoke() {
  [[ -n "$set_dir" ]] || fail 'smoke needs --set'
  [[ "$(/usr/bin/uname -s)" == Darwin && "$(/usr/bin/uname -m)" == arm64 ]] ||
    fail 'the set is for Apple silicon, and this is not an Apple silicon Mac (or the shell runs under Rosetta)'
  local bin="$set_dir/bin" name found macos can_read=no
  for name in ffmpeg ffprobe whisper-cli node; do
    [[ -x "$bin/$name" ]] || fail "not an unpacked set: $bin/$name is missing"
  done
  if [[ -z "$scratch" ]]; then scratch=$(/usr/bin/mktemp -d "${TMPDIR:-/tmp}/soty-smoke.XXXXXX"); fi
  /bin/mkdir -p "$scratch"
  smoke_summary="$scratch/smoke-summary.md"
  macos=$(/usr/bin/sw_vers -productVersion)
  # otool comes with the developer tools. A Mac without them can still run the
  # programs, which is the question; it only cannot print their load commands.
  if /usr/bin/xcode-select -p > /dev/null 2>&1; then can_read=yes; fi

  {
    printf '## The engines on macOS %s (%s)\n\n' "$macos" "$(/usr/sbin/sysctl -n machdep.cpu.brand_string)"
    printf '| File | minos | SHA-256 |\n|---|---|---|\n'
    for name in ffmpeg ffprobe whisper-cli node; do
      found='not read'
      if [[ "$can_read" == yes ]]; then found=$(build_version "$bin/$name" minos); fi
      printf '| `bin/%s` | %s | `%s` |\n' "$name" "$found" "$(sha256_of "$bin/$name")"
    done
    printf '\n'
  } | /usr/bin/tee "$smoke_summary"

  for name in ffmpeg ffprobe; do
    found=$("$bin/$name" -hide_banner -version 2>&1) || fail "$name does not start on macOS $macos: $found"
    [[ "$found" == "$name version $PIN_FFMPEG_VERSION "* && "$found" == *--enable-libx264* && "$found" == *--enable-libdav1d* ]] ||
      fail "$name is not the $PIN_FFMPEG_VERSION build with libx264 and libdav1d: $found"
    noted "$name starts: $(printf '%s\n' "$found" | /usr/bin/sed -n 1p)"
  done

  # One second of picture and sound through libx264 and the AAC encoder, and
  # back through ffprobe.
  local clip="$scratch/smoke.mp4" video frames audio
  local probe=(-v error -of default=noprint_wrappers=1:nokey=1)
  found=$("$bin/ffmpeg" -hide_banner -nostdin -loglevel error -y \
    -f lavfi -i 'testsrc2=size=320x240:rate=30' -f lavfi -i 'sine=frequency=440:sample_rate=48000' \
    -t 1 -frames:v 30 -c:v libx264 -preset veryfast -pix_fmt yuv420p -c:a aac "$clip" 2>&1) ||
    fail "the libx264 encode failed on macOS $macos: $found"
  video=$("$bin/ffprobe" "${probe[@]}" -select_streams v:0 -show_entries stream=codec_name "$clip")
  frames=$("$bin/ffprobe" "${probe[@]}" -select_streams v:0 -count_frames \
    -show_entries stream=nb_read_frames "$clip")
  audio=$("$bin/ffprobe" "${probe[@]}" -select_streams a:0 -show_entries stream=codec_name "$clip")
  [[ "$video" == h264 && "$frames" == 30 && "$audio" == aac ]] ||
    fail "ffprobe reads the clip as video=$video frames=$frames audio=$audio, not h264, 30, aac"
  # x264 signs its streams; another H.264 encoder would not.
  LC_ALL=C /usr/bin/grep -aq 'x264 - core' "$clip" || fail 'the clip was not written by x264'
  noted "ffmpeg encodes with libx264 and ffprobe reads it back: $video, $frames frames, $audio"

  # The AV1 decoder this build exists for: it must be listed, and a clip must
  # go through it. The clip is made by a stream this script can write without
  # an AV1 encoder only if one is present, so decoding is checked with the
  # decoder's presence and, when SOTY_SMOKE_AV1 names a clip, a real decode.
  found=$("$bin/ffmpeg" -hide_banner -decoders 2>&1) || fail "ffmpeg -decoders fails: $found"
  [[ "$found" == *libdav1d* ]] || fail 'ffmpeg does not list the libdav1d decoder'
  noted 'ffmpeg lists the libdav1d decoder'
  if [[ -n "${SOTY_SMOKE_AV1:-}" ]]; then
    "$bin/ffmpeg" -hide_banner -nostdin -loglevel error -y -c:v libdav1d -i "$SOTY_SMOKE_AV1" \
      -frames:v 10 -f null - || fail 'libdav1d did not decode the AV1 clip'
    noted 'libdav1d decodes an AV1 clip'
  fi

  # What the agent asks before it offers transcription (apps/agent/src/whisper/tools.ts).
  found=$("$bin/whisper-cli" --help 2>&1) || fail "whisper-cli --help does not exit cleanly on macOS $macos: $found"
  [[ "$found" == *usage:* ]] || fail 'whisper-cli --help printed no usage'
  found=$("$bin/whisper-cli" --version 2>&1) || fail "whisper-cli --version fails: $found"
  [[ "$found" == "whisper.cpp version: $PIN_WHISPER_VERSION" ]] || fail "whisper-cli answers: $found"
  noted "whisper-cli starts: $found"

  # Carried over, not rebuilt. Below its own minimum it is not expected to start.
  if found=$("$bin/node" --version 2>&1); then
    [[ "$found" == "v$PIN_NODE_VERSION" ]] || fail "bin/node answers: $found"
    noted "node starts: $found"
  elif version_at_least "$macos" "$PIN_NODE_MINOS"; then
    fail "bin/node does not start on macOS $macos: $found"
  else
    noted "node does not start: it declares macOS $PIN_NODE_MINOS and this is $macos"
  fi
  printf '\nsummary: %s\n' "$smoke_summary"
}

main() {
  local mode=${1:-} argument
  if [[ $# -gt 0 ]]; then shift; fi
  for argument in "$@"; do
    case "$argument" in
      --base=*) base=${argument#--base=} ;;
      --work=*) work=${argument#--work=} ;;
      --out=*) out=${argument#--out=} ;;
      --set=*) set_dir=${argument#--set=} ;;
      --scratch=*) scratch=${argument#--scratch=} ;;
      *) fail "unknown argument: $argument" ;;
    esac
  done
  case "$mode" in
    build) build ;;
    smoke) smoke ;;
    *) fail 'usage: build --base=<dir> --work=<dir> --out=<dir> | smoke --set=<dir> [--scratch=<dir>]' ;;
  esac
}

# Sourced, it defines its checks and runs nothing.
if [[ "${BASH_SOURCE[0]}" == "$0" ]]; then main "$@"; fi
