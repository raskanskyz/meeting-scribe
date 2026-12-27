#!/usr/bin/env bash
# Build the Meeting Scribe phone app from the folder this script runs in and
# install it on a connected Android phone with adb. Needs no administrator
# rights: every download goes into a folder under your home directory.
#
#   ./scripts/install-android.sh                 build, install on the attached phone
#   ./scripts/install-android.sh --build-only    build only
#   ./scripts/install-android.sh --with-emulator also install the emulator packages
#
# MS_ANDROID_SDK         where the SDK lives (default ~/.local/share/meeting-scribe/android-sdk)
# MS_ANDROID_ACCEPT=yes  accept the Android SDK licences without asking
set -euo pipefail

# Pinned so a rebuild is repeatable; sdkmanager installs these exact versions.
CMDLINE_TOOLS_BUILD=17093898
PLATFORM="platforms;android-36"
BUILD_TOOLS="build-tools;36.0.0"
EMULATOR_IMAGE="system-images;android-34;google_apis;arm64-v8a"

build_only=0
with_emulator=0
for arg in "$@"; do
  case "$arg" in
    --build-only) build_only=1 ;;
    --with-emulator) with_emulator=1 ;;
    -h|--help) sed -n '2,12p' "$0"; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; exit 2 ;;
  esac
done

project="$PWD/android"
if [ ! -f "$project/settings.gradle.kts" ]; then
  echo "Run this from the Meeting Scribe folder: $PWD/android has no Android project." >&2
  exit 1
fi

sdk="${MS_ANDROID_SDK:-${XDG_DATA_HOME:-$HOME/.local/share}/meeting-scribe/android-sdk}"

# The Android build tools need a JDK 17 or newer.
find_java() {
  if [ -n "${JAVA_HOME:-}" ] && [ -x "$JAVA_HOME/bin/java" ]; then echo "$JAVA_HOME"; return; fi
  for home in /opt/homebrew/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home \
              /usr/local/opt/openjdk@17/libexec/openjdk.jdk/Contents/Home \
              /usr/lib/jvm/java-17-openjdk* /usr/lib/jvm/java-21-openjdk*; do
    [ -x "$home/bin/java" ] && { echo "$home"; return; }
  done
  if command -v /usr/libexec/java_home >/dev/null 2>&1; then
    /usr/libexec/java_home -v 17+ 2>/dev/null && return
  fi
  if command -v java >/dev/null 2>&1; then
    dirname "$(dirname "$(readlink -f "$(command -v java)" 2>/dev/null || command -v java)")"
  fi
}
JAVA_HOME="$(find_java || true)"
if [ -z "$JAVA_HOME" ] || [ ! -x "$JAVA_HOME/bin/java" ]; then
  echo "No Java 17 found. Install a JDK 17 (for example: brew install openjdk@17) and run this again." >&2
  exit 1
fi
export JAVA_HOME PATH="$JAVA_HOME/bin:$PATH"

if [ ! -x "$sdk/cmdline-tools/latest/bin/sdkmanager" ]; then
  case "$(uname -s)-$(uname -m)" in
    Darwin-arm64)  tools="mac_arm64" ;;
    Darwin-x86_64) tools="mac_x86_64" ;;
    Linux-*)       tools="linux" ;;
    *) echo "Unsupported system: $(uname -s) $(uname -m)" >&2; exit 1 ;;
  esac
  case "$tools" in
    mac_arm64)  sha1=5b48dd166df0f8c1fd468a2420f1b763df069a9c ;;
    mac_x86_64) sha1=cb496b3939f2e07eb999cf766d5201641c485d2f ;;
    linux)      sha1=004febf4fc1c08a429c3a8bb9811ce5b48c69652 ;;
  esac
  zip_name="commandlinetools-${tools}-${CMDLINE_TOOLS_BUILD}_latest.zip"
  work="$(mktemp -d)"
  trap 'rm -rf "$work"' EXIT
  echo "Downloading the Android command-line tools into $sdk"
  curl -fL --progress-bar -o "$work/$zip_name" "https://dl.google.com/android/repository/$zip_name"
  if [ "$(shasum -a 1 "$work/$zip_name" | cut -d' ' -f1)" != "$sha1" ]; then
    echo "The download does not match its published checksum; not using it." >&2
    exit 1
  fi
  mkdir -p "$sdk/cmdline-tools"
  unzip -q "$work/$zip_name" -d "$work/unpacked"
  rm -rf "$sdk/cmdline-tools/latest"
  mv "$work/unpacked/cmdline-tools" "$sdk/cmdline-tools/latest"
fi
sdkmanager="$sdk/cmdline-tools/latest/bin/sdkmanager"

packages=("platform-tools" "$PLATFORM" "$BUILD_TOOLS")
if [ "$with_emulator" = 1 ]; then packages+=("emulator" "$EMULATOR_IMAGE"); fi

# sdkmanager asks for the licences itself; a yes is only piped in when the
# person has said so in advance.
if [ "${MS_ANDROID_ACCEPT:-}" = "yes" ]; then
  yes | "$sdkmanager" --sdk_root="$sdk" --licenses >/dev/null || true
else
  "$sdkmanager" --sdk_root="$sdk" --licenses
fi
"$sdkmanager" --sdk_root="$sdk" "${packages[@]}"

export ANDROID_HOME="$sdk" ANDROID_SDK_ROOT="$sdk"
printf 'sdk.dir=%s\n' "$sdk" > "$project/local.properties"

(cd "$project" && ./gradlew --no-daemon assembleDebug)
apk="$project/app/build/outputs/apk/debug/app-debug.apk"
echo "Built $apk"
[ "$build_only" = 1 ] && exit 0

adb="$sdk/platform-tools/adb"
devices="$("$adb" devices | awk 'NR>1 && $2=="device" {print $1}')"
if [ -z "$devices" ]; then
  echo "No phone is attached. Turn on USB debugging, plug the phone in, accept its prompt and run this again." >&2
  exit 3
fi
if [ "$(echo "$devices" | wc -l | tr -d ' ')" -gt 1 ] && [ -z "${ANDROID_SERIAL:-}" ]; then
  echo "More than one device is attached; set ANDROID_SERIAL to one of:" >&2
  echo "$devices" >&2
  exit 3
fi
"$adb" install -r "$apk"
echo "Installed. Open Meeting Scribe on the phone, then scan the code in Settings, Phone on your Mac."
