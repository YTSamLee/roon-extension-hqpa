#!/usr/bin/env bash
#
# Roon Extension HQPA - macOS ARM64 installer
# Place beside roon-extension-hqpa-macos-arm64.tar.gz.
#
# Run:
#   chmod +x install-roon-extension-hqpa-macos.sh
#   sudo ./install-roon-extension-hqpa-macos.sh
#
# Installs a system LaunchDaemon running as the invoking user.
# config.json is Roon pairing data and is preserved during upgrades.

set -Eeuo pipefail

INSTALL_DIR="/opt/roon-extension-hqpa"
BINARY_NAME="roon-extension-hqpa-macos-arm64"
ARCHIVE_NAME="roon-extension-hqpa-macos-arm64.tar.gz"
LABEL="com.roon-extension-hqpa.gateway"
PLIST_FILE="/Library/LaunchDaemons/${LABEL}.plist"
ENV_FILE="${INSTALL_DIR}/gateway.env"
LOG_DIR="${INSTALL_DIR}/logs"
STDOUT_LOG="${LOG_DIR}/gateway.log"
STDERR_LOG="${LOG_DIR}/gateway-error.log"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT_PATH="${SCRIPT_DIR}/$(basename -- "${BASH_SOURCE[0]}")"
ARCHIVE="${SCRIPT_DIR}/${ARCHIVE_NAME}"

log()  { printf '[Roon Extension HQPA] %s\n' "$*"; }
warn() { printf '[Roon Extension HQPA] WARNING: %s\n' "$*" >&2; }
die()  { printf '[Roon Extension HQPA] ERROR: %s\n' "$*" >&2; exit 1; }

if [[ "${EUID}" -ne 0 ]]; then
    command -v sudo >/dev/null 2>&1 || die "sudo is required. Run: sudo $SCRIPT_PATH"
    exec sudo -E /bin/bash "$SCRIPT_PATH" "$@"
fi

[[ "$(uname -s)" == Darwin ]] || die "This installer is for macOS only."
[[ "$(uname -m)" == arm64 ]] || die "This installer supports macOS ARM64 only."
[[ -f "$ARCHIVE" ]] || die "Package not found: $ARCHIVE"
[[ ! -L "$INSTALL_DIR" ]] || die "$INSTALL_DIR is a symbolic link. Resolve it manually."

INSTALL_USER="${SUDO_USER:-${HQPA_USER:-}}"
[[ -n "$INSTALL_USER" && "$INSTALL_USER" != root ]] || \
    die "Run with sudo from the intended user, e.g. sudo ./install-roon-extension-hqpa-macos.sh"
id "$INSTALL_USER" >/dev/null 2>&1 || die "User '$INSTALL_USER' does not exist."
INSTALL_GROUP="$(id -gn "$INSTALL_USER")"
INSTALL_HOME="$(dscl . -read "/Users/${INSTALL_USER}" NFSHomeDirectory 2>/dev/null | awk '{print $2}')"
[[ -n "$INSTALL_HOME" && -d "$INSTALL_HOME" ]] || die "Could not determine the user's home directory."

command -v launchctl >/dev/null 2>&1 || die "launchctl was not found."
command -v plutil >/dev/null 2>&1 || die "plutil was not found."
PLIST_BUDDY="/usr/libexec/PlistBuddy"
[[ -x "$PLIST_BUDDY" ]] || die "PlistBuddy was not found."

tar -tzf "$ARCHIVE" >/dev/null 2>&1 || die "Invalid archive: $ARCHIVE"
while IFS= read -r entry; do
    [[ -n "$entry" ]] || continue
    case "$entry" in
        /*|*/*|..|../*) die "Unexpected archive path '$entry'. Package must contain flat files only." ;;
    esac
done < <(tar -tzf "$ARCHIVE")

STAGE_DIR="$(mktemp -d)"
PLIST_TMP=""
cleanup() {
    rm -rf -- "$STAGE_DIR"
    [[ -z "$PLIST_TMP" ]] || rm -f -- "$PLIST_TMP"
}
trap cleanup EXIT

tar -xzf "$ARCHIVE" -C "$STAGE_DIR"
[[ -f "${STAGE_DIR}/${BINARY_NAME}" && ! -L "${STAGE_DIR}/${BINARY_NAME}" ]] || \
    die "Archive does not contain $BINARY_NAME."

install -d -o "$INSTALL_USER" -g "$INSTALL_GROUP" -m 0755 "$INSTALL_DIR"
install -d -o "$INSTALL_USER" -g "$INSTALL_GROUP" -m 0755 "$LOG_DIR"

if launchctl print "system/${LABEL}" >/dev/null 2>&1; then
    log "Stopping existing LaunchDaemon..."
    launchctl bootout "system/${LABEL}" || die "Could not stop the existing LaunchDaemon."
fi

if [[ ! -f "$ENV_FILE" ]]; then
    while :; do
        read -r -p "Gateway HTTP/WebSocket port [9333]: " GATEWAY_PORT
        GATEWAY_PORT="${GATEWAY_PORT:-9333}"
        if [[ "$GATEWAY_PORT" =~ ^[0-9]{1,5}$ ]] && (( 10#$GATEWAY_PORT >= 1 && 10#$GATEWAY_PORT <= 65535 )); then
            break
        fi
        warn "Enter a port from 1 to 65535."
    done
    printf 'HQPA_GATEWAY_HOST=0.0.0.0\nHQPA_GATEWAY_PORT=%s\n' "$GATEWAY_PORT" > "$ENV_FILE"
fi

GATEWAY_HOST="$(sed -n 's/^HQPA_GATEWAY_HOST=//p' "$ENV_FILE" | tail -n1)"
GATEWAY_PORT="$(sed -n 's/^HQPA_GATEWAY_PORT=//p' "$ENV_FILE" | tail -n1)"
GATEWAY_HOST="${GATEWAY_HOST:-0.0.0.0}"
GATEWAY_PORT="${GATEWAY_PORT:-9333}"
[[ "$GATEWAY_HOST" == 0.0.0.0 || "$GATEWAY_HOST" == 127.0.0.1 ]] || die "Invalid HQPA_GATEWAY_HOST."
[[ "$GATEWAY_PORT" =~ ^[0-9]{1,5}$ ]] && (( 10#$GATEWAY_PORT >= 1 && 10#$GATEWAY_PORT <= 65535 )) || die "Invalid HQPA_GATEWAY_PORT."

install -o "$INSTALL_USER" -g "$INSTALL_GROUP" -m 0755 \
    "${STAGE_DIR}/${BINARY_NAME}" "${INSTALL_DIR}/${BINARY_NAME}"
chown "$INSTALL_USER:$INSTALL_GROUP" "$INSTALL_DIR" "$ENV_FILE" "$LOG_DIR"
chmod 0644 "$ENV_FILE"

if [[ -f "${INSTALL_DIR}/config.json" ]]; then
    chown "$INSTALL_USER:$INSTALL_GROUP" "${INSTALL_DIR}/config.json"
    chmod 0600 "${INSTALL_DIR}/config.json"
fi

PLIST_TMP="$(mktemp)"
plutil -create xml1 "$PLIST_TMP"
"$PLIST_BUDDY" -c "Add :Label string ${LABEL}" "$PLIST_TMP"
"$PLIST_BUDDY" -c "Add :ProgramArguments array" "$PLIST_TMP"
"$PLIST_BUDDY" -c "Add :ProgramArguments:0 string ${INSTALL_DIR}/${BINARY_NAME}" "$PLIST_TMP"
"$PLIST_BUDDY" -c "Add :RunAtLoad bool true" "$PLIST_TMP"
"$PLIST_BUDDY" -c "Add :KeepAlive bool true" "$PLIST_TMP"
"$PLIST_BUDDY" -c "Add :ThrottleInterval integer 5" "$PLIST_TMP"
"$PLIST_BUDDY" -c "Add :UserName string ${INSTALL_USER}" "$PLIST_TMP"
"$PLIST_BUDDY" -c "Add :GroupName string ${INSTALL_GROUP}" "$PLIST_TMP"
"$PLIST_BUDDY" -c "Add :WorkingDirectory string ${INSTALL_DIR}" "$PLIST_TMP"
"$PLIST_BUDDY" -c "Add :StandardOutPath string ${STDOUT_LOG}" "$PLIST_TMP"
"$PLIST_BUDDY" -c "Add :StandardErrorPath string ${STDERR_LOG}" "$PLIST_TMP"
"$PLIST_BUDDY" -c "Add :EnvironmentVariables dict" "$PLIST_TMP"
"$PLIST_BUDDY" -c "Add :EnvironmentVariables:HOME string ${INSTALL_HOME}" "$PLIST_TMP"
"$PLIST_BUDDY" -c "Add :EnvironmentVariables:HQPA_GATEWAY_HOST string ${GATEWAY_HOST}" "$PLIST_TMP"
"$PLIST_BUDDY" -c "Add :EnvironmentVariables:HQPA_GATEWAY_PORT string ${GATEWAY_PORT}" "$PLIST_TMP"

plutil -lint "$PLIST_TMP" >/dev/null || die "Generated LaunchDaemon plist is invalid."
install -o root -g wheel -m 0644 "$PLIST_TMP" "$PLIST_FILE"
PLIST_TMP=""

launchctl enable "system/${LABEL}"
launchctl bootstrap system "$PLIST_FILE" || die "Could not load the LaunchDaemon."
launchctl kickstart -k "system/${LABEL}" || die "Could not start the LaunchDaemon."

sleep 2
launchctl print "system/${LABEL}" >/dev/null 2>&1 || {
    tail -n 50 "$STDOUT_LOG" "$STDERR_LOG" 2>/dev/null || true
    die "LaunchDaemon did not remain loaded."
}

log "Installation/upgrade completed."
printf 'Run as:       %s\n' "$INSTALL_USER"
printf 'Install path: %s\n' "$INSTALL_DIR"
printf 'HTTP:         http://<Gateway-IP>:%s\n' "$GATEWAY_PORT"
printf 'WebSocket:    ws://<Gateway-IP>:%s/ws/state\n' "$GATEWAY_PORT"
printf 'Service:      sudo launchctl print system/%s\n' "$LABEL"
printf 'Pairing data: %s/config.json\n' "$INSTALL_DIR"
