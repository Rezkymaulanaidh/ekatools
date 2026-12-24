#!/usr/bin/env bash
# ekatools installer and version manager.
#
# Usage:
#   install.sh [install] [--channel pre-release|release] [--tag <tag>] [--dir <path>]
#   install.sh update [--channel pre-release|release] [--dir <path>]
#   install.sh upgrade [--channel pre-release|release] [--dir <path>]
#   install.sh downgrade <version|tag> [--dir <path>]
#
# Environment:
#   EKA_CHANNEL       Default channel: pre-release or release
#   EKA_INSTALL_DIR   Install directory (default: ~/.local/bin)
#   EKA_REPOSITORY    GitHub repository (default: Rezkymaulanaidh/ekatools)
set -euo pipefail

REPOSITORY="${EKA_REPOSITORY:-Rezkymaulanaidh/ekatools}"
API_BASE="https://api.github.com/repos/${REPOSITORY}"
DOWNLOAD_BASE="https://github.com/${REPOSITORY}/releases/download"

ACTION="install"
ACTION_SET=0
CHANNEL_RAW="${EKA_CHANNEL:-}"
CHANNEL=""
CHANNEL_FLAG_SET=0
TARGET_TAG=""
INSTALL_DIR_RAW="${EKA_INSTALL_DIR:-}"
TARGET=""
STAGED=""
TMP_DIR=""

info() {
  printf '==> %s\n' "$*"
}

warn() {
  printf 'warning: %s\n' "$*" >&2
}

fail() {
  printf 'error: %s\n' "$*" >&2
  exit 1
}

cleanup() {
  if [ -n "$TMP_DIR" ] && [ -d "$TMP_DIR" ]; then
    rm -rf "$TMP_DIR"
  fi
  if [ -n "$STAGED" ] && [ -e "$STAGED" ]; then
    rm -f "$STAGED"
  fi
}
trap cleanup EXIT

usage() {
  cat <<'EOF'
ekatools installer and version manager

Usage:
  install.sh [install] [options]       Install the latest build (default)
  install.sh update [options]          Update to the latest build on a channel
  install.sh upgrade [options]         Alias for update
  install.sh downgrade <version|tag>   Install an older release

Options:
  -c, --channel <name>   pre-release (default) or release (alias: stable)
  -t, --tag <tag>        Install a specific release tag, e.g. v0.1.1
  -d, --dir <path>       Install directory (default: ~/.local/bin)
  -h, --help             Show this help

Commands:
  install     Fresh install, reinstall, or install an explicit --tag.
  update      Upgrade to the latest build on the selected channel.
  upgrade     Same as update.
  downgrade   Install an explicitly named version older than the current one.

Interactive runs ask whether to use pre-release or release. With no terminal,
the script defaults to pre-release; pass --channel to choose explicitly.

Environment:
  EKA_CHANNEL       Default channel: pre-release or release
  EKA_INSTALL_DIR   Install directory (default: ~/.local/bin)
  EKA_REPOSITORY    GitHub repository (default: Rezkymaulanaidh/ekatools)

Examples:
  curl -fsSL https://raw.githubusercontent.com/Rezkymaulanaidh/ekatools/main/install.sh | bash
  curl -fsSL https://raw.githubusercontent.com/Rezkymaulanaidh/ekatools/main/install.sh | bash -s -- --channel release
  curl -fsSL https://raw.githubusercontent.com/Rezkymaulanaidh/ekatools/main/install.sh | bash -s -- update --channel pre-release
  curl -fsSL https://raw.githubusercontent.com/Rezkymaulanaidh/ekatools/main/install.sh | bash -s -- downgrade v0.1.1
EOF
}

normalize_channel() {
  case "$(printf '%s' "$1" | tr '[:upper:]' '[:lower:]')" in
    pre-release | prerelease | beta | pre) printf 'prerelease' ;;
    release | stable | latest) printf 'stable' ;;
    *) return 1 ;;
  esac
}

channel_label() {
  if [ "$1" = "stable" ]; then
    printf 'stable'
  else
    printf 'pre-release'
  fi
}

normalize_tag() {
  local tag="$1"
  case "$tag" in
    v*) ;;
    *) tag="v${tag}" ;;
  esac
  if ! [[ "$tag" =~ ^v[0-9]+\.[0-9]+\.[0-9]+([-.][0-9A-Za-z.-]+)?$ ]]; then
    fail "Invalid release version '$1'. Use a tag such as v0.1.1."
  fi
  printf '%s' "$tag"
}

detect_platform() {
  local os_name
  local arch_name
  os_name="$(uname -s)"
  case "$os_name" in
    Linux) OS="linux" ;;
    Darwin) OS="darwin" ;;
    *)
      fail "Unsupported operating system '$os_name'. Supported: Linux and macOS. On Windows, use WSL."
      ;;
  esac

  arch_name="$(uname -m)"
  case "$arch_name" in
    x86_64 | amd64) ARCH="x64" ;;
    arm64 | aarch64) ARCH="arm64" ;;
    *)
      fail "Unsupported architecture '$arch_name'. Supported: x86_64 and arm64/aarch64."
      ;;
  esac
  ASSET="eka-${OS}-${ARCH}"
}

print_channel_menu() {
  cat <<'EOF'
Choose which release channel to use:
  1) Pre-release  latest beta build (default)
  2) Release      latest stable build
EOF
}

choose_channel() {
  local choice=""
  if [ -n "$CHANNEL" ]; then
    return
  fi
  if [ -t 0 ]; then
    print_channel_menu
    read -r -p "Select [1-2] (default 1): " choice || choice=""
  elif { true </dev/tty; } 2>/dev/null; then
    print_channel_menu >/dev/tty
    printf 'Select [1-2] (default 1): ' >/dev/tty
    IFS= read -r choice </dev/tty || choice=""
  else
    CHANNEL="prerelease"
    info "No interactive terminal detected; defaulting to pre-release (pass --channel release for stable)."
    return
  fi
  case "${choice:-1}" in
    1 | p | pre | pre-release | prerelease) CHANNEL="prerelease" ;;
    2 | r | release | stable) CHANNEL="stable" ;;
    *) fail "Invalid channel choice '$choice'. Enter 1 (pre-release) or 2 (release)." ;;
  esac
}

# Extract the first `"tag_name": "..."` value from a GitHub releases JSON body.
extract_first_tag() {
  awk '
    /"tag_name"[[:space:]]*:/ {
      if (!done && match($0, /"tag_name"[[:space:]]*:[[:space:]]*"[^"]+"/)) {
        value = substr($0, RSTART, RLENGTH)
        sub(/^.*"tag_name"[[:space:]]*:[[:space:]]*"/, "", value)
        sub(/"$/, "", value)
        print value
        done = 1
      }
    }
  '
}

# Extract the newest release whose `"prerelease"` field is true.
extract_prerelease_tag() {
  awk '
    /"tag_name"[[:space:]]*:/ {
      if (match($0, /"tag_name"[[:space:]]*:[[:space:]]*"[^"]+"/)) {
        value = substr($0, RSTART, RLENGTH)
        sub(/^.*"tag_name"[[:space:]]*:[[:space:]]*"/, "", value)
        sub(/"$/, "", value)
        tag = value
      }
    }
    /"prerelease"[[:space:]]*:[[:space:]]*true/ {
      if (!done && tag != "") {
        print tag
        done = 1
      }
    }
  '
}

resolve_latest_tag() {
  local channel="$1"
  local body=""
  local api_url=""
  local tag=""

  if [ "$channel" = "stable" ]; then
    api_url="${API_BASE}/releases/latest"
  else
    api_url="${API_BASE}/releases?per_page=100"
  fi

  if ! body="$(curl -fsSL --retry 3 --retry-delay 2 -H "Accept: application/vnd.github+json" "$api_url" 2>/dev/null)"; then
    if [ "$channel" = "stable" ]; then
      fail "No stable release is available yet. Choose the pre-release channel or pass --channel pre-release."
    fi
    fail "Could not fetch release information from GitHub. Check your network connection and try again."
  fi

  if [ "$channel" = "stable" ]; then
    tag="$(printf '%s\n' "$body" | extract_first_tag)"
  else
    tag="$(printf '%s\n' "$body" | extract_prerelease_tag)"
  fi

  if [ -z "$tag" ]; then
    if [ "$channel" = "stable" ]; then
      fail "No stable release has been published yet. Choose the pre-release channel or pass --channel pre-release."
    fi
    fail "No pre-release has been published yet. Use --channel release or install --tag <tag>."
  fi
  case "$tag" in
    *[!A-Za-z0-9._-]*) fail "GitHub returned an unexpected release tag '$tag'." ;;
  esac
  RESOLVED_TAG="$tag"
}

installed_version() {
  [ -x "$TARGET" ] || return 0
  local output=""
  output="$("$TARGET" --version 2>/dev/null | head -n 1 | tr -d '\r' || true)"
  output="${output#v}"
  case "$output" in
    "" | *[!0-9A-Za-z.+-]*) return 0 ;;
  esac
  printf '%s' "$output"
}

# Compare two semantic version strings. Prints -1, 0, or 1 to stdout.
version_compare() {
  local LC_COLLATE=C
  local left="${1#v}"
  local right="${2#v}"
  left="${left%%+*}"
  right="${right%%+*}"

  local left_core="${left%%-*}"
  local right_core="${right%%-*}"
  local left_pre=""
  local right_pre=""
  if [ "$left" != "$left_core" ]; then
    left_pre="${left#*-}"
  fi
  if [ "$right" != "$right_core" ]; then
    right_pre="${right#*-}"
  fi

  local left_parts=()
  local right_parts=()
  IFS='.' read -r -a left_parts <<<"$left_core"
  IFS='.' read -r -a right_parts <<<"$right_core"

  local index=0
  local l=0
  local r=0
  while [ "$index" -lt 3 ]; do
    l="${left_parts[$index]:-0}"
    r="${right_parts[$index]:-0}"
    if [ "$l" -gt "$r" ]; then
      printf '1'
      return
    fi
    if [ "$l" -lt "$r" ]; then
      printf '%s' '-1'
      return
    fi
    index=$((index + 1))
  done

  if [ -z "$left_pre" ] && [ -z "$right_pre" ]; then
    printf '0'
    return
  fi
  if [ -z "$left_pre" ]; then
    printf '1'
    return
  fi
  if [ -z "$right_pre" ]; then
    printf '%s' '-1'
    return
  fi

  local left_ids=()
  local right_ids=()
  IFS='.' read -r -a left_ids <<<"$left_pre"
  IFS='.' read -r -a right_ids <<<"$right_pre"
  local count="${#left_ids[@]}"
  if [ "${#right_ids[@]}" -gt "$count" ]; then
    count="${#right_ids[@]}"
  fi
  index=0
  while [ "$index" -lt "$count" ]; do
    l="${left_ids[$index]:-}"
    r="${right_ids[$index]:-}"
    if [ -z "$l" ] && [ -z "$r" ]; then
      break
    fi
    if [ -z "$l" ]; then
      printf '%s' '-1'
      return
    fi
    if [ -z "$r" ]; then
      printf '1'
      return
    fi
    if [[ "$l" =~ ^[0-9]+$ ]] && [[ "$r" =~ ^[0-9]+$ ]]; then
      l=$((10#$l))
      r=$((10#$r))
      if [ "$l" -gt "$r" ]; then
        printf '1'
        return
      fi
      if [ "$l" -lt "$r" ]; then
        printf '%s' '-1'
        return
      fi
    elif [[ "$l" =~ ^[0-9]+$ ]]; then
      printf '%s' '-1'
      return
    elif [[ "$r" =~ ^[0-9]+$ ]]; then
      printf '1'
      return
    elif [ "$l" != "$r" ]; then
      if [[ "$l" < "$r" ]]; then
        printf '%s' '-1'
      else
        printf '1'
      fi
      return
    fi
    index=$((index + 1))
  done
  printf '0'
}

download_file() {
  local url="$1"
  local destination="$2"
  local label="$3"
  if ! curl -fsSL --retry 3 --retry-delay 2 -o "$destination" "$url"; then
    fail "Could not download ${label} from ${url}. Check your connection and try again."
  fi
}

verify_checksum() {
  local file="$1"
  local checksums="$2"
  local asset="$3"
  local expected=""
  local actual=""

  expected="$(awk -v asset="$asset" '$2 == asset || $2 == ("*" asset) { print $1; exit }' "$checksums")"
  if [ -z "$expected" ] || [ "${#expected}" -ne 64 ]; then
    fail "SHA256SUMS does not contain a valid checksum for ${asset}."
  fi
  case "$expected" in
    *[!0-9a-fA-F]*) fail "SHA256SUMS contains an invalid checksum for ${asset}." ;;
  esac

  if command -v sha256sum >/dev/null 2>&1; then
    actual="$(sha256sum "$file" | awk '{print $1}')"
  elif command -v shasum >/dev/null 2>&1; then
    actual="$(shasum -a 256 "$file" | awk '{print $1}')"
  else
    fail "No SHA-256 tool found. Install sha256sum or shasum and try again."
  fi

  if [ "$actual" != "$expected" ]; then
    fail "Checksum verification failed for ${asset}. The download was discarded."
  fi
}

install_binary() {
  local source_file="$1"
  local directory="$2"
  local target="$3"

  if ! mkdir -p "$directory"; then
    fail "Could not create install directory '${directory}'."
  fi
  if [ ! -w "$directory" ]; then
    fail "Install directory '${directory}' is not writable. Choose another with --dir <path>."
  fi

  STAGED="${directory}/.eka.install.$$"
  if ! install -m 0755 "$source_file" "$STAGED" 2>/dev/null; then
    fail "Could not write the binary to '${directory}'. Check permissions or use --dir <path>."
  fi
  if ! mv -f "$STAGED" "$target"; then
    fail "Could not replace '${target}'. Check permissions or use --dir <path>."
  fi
  STAGED=""
}

print_path_hint() {
  local directory="$1"
  case ":${PATH:-}:" in
    *":${directory}:"*) ;;
    *)
      printf '\n%s is not on your PATH yet. Add it to your shell profile:\n' "$directory"
      printf '  export PATH="%s:$PATH"\n' "$directory"
      ;;
  esac
}

while [ "$#" -gt 0 ]; do
  case "$1" in
    install | update | upgrade | downgrade)
      if [ "$ACTION_SET" -eq 1 ]; then
        fail "Specify only one action (install, update, upgrade, or downgrade)."
      fi
      ACTION="$1"
      ACTION_SET=1
      shift
      ;;
    -c | --channel)
      [ "$#" -ge 2 ] || fail "--channel requires a value: pre-release or release."
      CHANNEL_RAW="$2"
      CHANNEL_FLAG_SET=1
      shift 2
      ;;
    --channel=*)
      CHANNEL_RAW="${1#*=}"
      CHANNEL_FLAG_SET=1
      shift
      ;;
    -t | --tag)
      [ "$#" -ge 2 ] || fail "--tag requires a release tag, e.g. v0.1.1."
      TARGET_TAG="$2"
      shift 2
      ;;
    --tag=*)
      TARGET_TAG="${1#*=}"
      shift
      ;;
    -d | --dir)
      [ "$#" -ge 2 ] || fail "--dir requires a path."
      INSTALL_DIR_RAW="$2"
      shift 2
      ;;
    --dir=*)
      INSTALL_DIR_RAW="${1#*=}"
      shift
      ;;
    -h | --help)
      usage
      exit 0
      ;;
    -*)
      fail "Unknown option '$1'. Run with --help for usage."
      ;;
    *)
      if [ "$ACTION" = "downgrade" ] && [ -z "$TARGET_TAG" ]; then
        TARGET_TAG="$1"
        shift
      else
        fail "Unexpected argument '$1'. Run with --help for usage."
      fi
      ;;
  esac
done

if [ -z "$INSTALL_DIR_RAW" ]; then
  [ -n "${HOME:-}" ] || fail "HOME is not set. Pass --dir <path>."
  INSTALL_DIR_RAW="${HOME}/.local/bin"
fi
case "$INSTALL_DIR_RAW" in
  "~") INSTALL_DIR_RAW="${HOME}" ;;
  "~/"*) INSTALL_DIR_RAW="${HOME}/${INSTALL_DIR_RAW#\~/}" ;;
esac
INSTALL_DIR="$INSTALL_DIR_RAW"
TARGET="${INSTALL_DIR}/eka"

command -v curl >/dev/null 2>&1 || fail "curl is required. Install curl and try again."
detect_platform

if [ "$ACTION" = "downgrade" ]; then
  [ -n "$TARGET_TAG" ] || fail "downgrade requires a version, e.g. downgrade v0.1.1."
  [ "$CHANNEL_FLAG_SET" -eq 0 ] || fail "downgrade uses an explicit version; do not pass --channel."
  RESOLVED_TAG="$(normalize_tag "$TARGET_TAG")"
  if [ ! -x "$TARGET" ]; then
    fail "eka is not installed at '${TARGET}'. Use install --tag ${RESOLVED_TAG} instead."
  fi
  CURRENT_VERSION="$(installed_version)"
  [ -n "$CURRENT_VERSION" ] || fail "Could not read the installed eka version at '${TARGET}'."
  COMPARE="$(version_compare "$RESOLVED_TAG" "$CURRENT_VERSION")"
  case "$COMPARE" in
    0)
      info "Already at v${CURRENT_VERSION}."
      exit 0
      ;;
    1)
      fail "v${RESOLVED_TAG#v} is newer than installed v${CURRENT_VERSION}. Use update or install --tag ${RESOLVED_TAG}."
      ;;
  esac
  info "Downgrading eka v${CURRENT_VERSION} -> ${RESOLVED_TAG} (${ASSET})."
else
  if [ "$ACTION" = "update" ] || [ "$ACTION" = "upgrade" ]; then
    [ -z "$TARGET_TAG" ] || fail "${ACTION} always installs the latest build on a channel. Use downgrade ${TARGET_TAG} or install --tag ${TARGET_TAG} to pin a version."
  elif [ -n "$TARGET_TAG" ]; then
    if [ "$CHANNEL_FLAG_SET" -eq 1 ]; then
      fail "Use either --channel or --tag, not both."
    fi
    RESOLVED_TAG="$(normalize_tag "$TARGET_TAG")"
  fi

  if [ -z "${RESOLVED_TAG:-}" ]; then
    if [ -n "$CHANNEL_RAW" ]; then
      if ! CHANNEL="$(normalize_channel "$CHANNEL_RAW")"; then
        fail "Invalid channel '${CHANNEL_RAW}'. Use pre-release or release."
      fi
    fi
    choose_channel
    info "Resolving the latest $(channel_label "$CHANNEL") build for ${OS}/${ARCH}..."
    resolve_latest_tag "$CHANNEL"

    if [ "$ACTION" = "update" ] || [ "$ACTION" = "upgrade" ]; then
      CURRENT_VERSION="$(installed_version)"
      if [ -n "$CURRENT_VERSION" ]; then
        COMPARE="$(version_compare "$CURRENT_VERSION" "$RESOLVED_TAG")"
        case "$COMPARE" in
          0)
            info "Already up to date: v${CURRENT_VERSION} (latest $(channel_label "$CHANNEL"))."
            exit 0
            ;;
          1)
            fail "Installed v${CURRENT_VERSION} is newer than the latest $(channel_label "$CHANNEL") release (${RESOLVED_TAG}). Use 'downgrade ${RESOLVED_TAG}' or choose another channel."
            ;;
        esac
        info "Updating eka v${CURRENT_VERSION} -> ${RESOLVED_TAG} (${ASSET})."
      else
        info "eka is not installed at '${TARGET}'; installing ${RESOLVED_TAG} (${ASSET})."
      fi
    else
      info "Installing ekatools ${RESOLVED_TAG} (${ASSET}) for ${OS}/${ARCH}."
    fi
  else
    info "Installing ekatools ${RESOLVED_TAG} (${ASSET}) for ${OS}/${ARCH}."
  fi
fi

TMP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/ekatools-install.XXXXXX")"
download_file "${DOWNLOAD_BASE}/${RESOLVED_TAG}/${ASSET}" "${TMP_DIR}/${ASSET}" "${ASSET}"
download_file "${DOWNLOAD_BASE}/${RESOLVED_TAG}/SHA256SUMS" "${TMP_DIR}/SHA256SUMS" "SHA256SUMS"
verify_checksum "${TMP_DIR}/${ASSET}" "${TMP_DIR}/SHA256SUMS" "${ASSET}"
install_binary "${TMP_DIR}/${ASSET}" "${INSTALL_DIR}" "${TARGET}"

info "Installed ${TARGET}"
if VERSION_OUTPUT="$("${TARGET}" --version 2>/dev/null)"; then
  info "Version check: ${VERSION_OUTPUT}"
else
  warn "Installed ${TARGET}, but 'eka --version' did not run successfully. Check the binary architecture."
fi
print_path_hint "${INSTALL_DIR}"
info "Done. Run 'eka --version' to verify, or re-run this installer with 'update' to check for updates later."
