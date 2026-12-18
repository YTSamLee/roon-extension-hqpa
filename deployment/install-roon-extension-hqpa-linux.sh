#!/usr/bin/env bash
#
# Roon Extension HQPA - Linux installer
# Supports Linux x64 and Linux ARM64.
#
# Place this script beside the matching archive:
#   roon-extension-hqpa-linux-x64.tar.gz
#   roon-extension-hqpa-linux-arm64.tar.gz
#
# Run:
#   chmod +x install-roon-extension-hqpa-linux.sh
#   sudo ./install-roon-extension-hqpa-linux.sh
#
# Installs to /opt/roon-extension-hqpa and runs as the invoking user.
# config.json is Roon pairing data: it is never replaced or deleted.

set -Eeuo pipefail

INSTALL_DIR="/opt/roon-extension-hqpa"
SERVICE_NAME="roon-extension-hqpa.service"
SERVICE_FILE="/etc/systemd/system/${SERVICE_NAME}"
ENV_FILE="${INSTALL_DIR}/gateway.env"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT_PATH="${SCRIPT_DIR}/$(basename -- "${BASH_SOURCE[0]}")"

log()  { printf '[Roon Extension HQPA] %s\n' "$*"; }
warn() { printf '[Roon Extension HQPA] WARNING: %s\n' "$*" >&2; }
die()  { printf '[Roon Extension HQPA] ERROR: %s\n' "$*" >&2; exit 1; }

if [[ "${EUID}" -ne 0 ]]; then
    command -v sudo >/dev/null 2>&1 || die "sudo is required. Run: sudo $SCRIPT_PATH"
    exec sudo -E /bin/bash "$SCRIPT_PATH" "$@"
fi

INSTALL_USER="${SUDO_USER:-${HQPA_USER:-}}"
[[ -n "$INSTALL_USER" && "$INSTALL_USER" != "root" ]] || \
    die "Run with sudo from the intended user, e.g. sudo ./install-roon-extension-hqpa-linux.sh"
getent passwd "$INSTALL_USER" >/dev/null 2>&1 || die "User '$INSTALL_USER' does not exist."

INSTALL_GROUP="$(id -gn "$INSTALL_USER")"
INSTALL_HOME="$(getent passwd "$INSTALL_USER" | cut -d: -f6)"
[[ -n "$INSTALL_HOME" ]] || die "Could not determine the home directory for '$INSTALL_USER'."

command -v systemctl >/dev/null 2>&1 || die "systemctl was not found."
[[ -d /run/systemd/system ]] || die "systemd is not running."
command -v tar >/dev/null 2>&1 || die "tar is required."
[[ ! -L "$INSTALL_DIR" ]] || die "$INSTALL_DIR is a symbolic link. Resolve it manually before installing."

case "$(uname -m)" in
    x86_64|amd64)
        ARCHIVE_NAME="roon-extension-hqpa-linux-x64.tar.gz"
        BINARY_NAME="roon-extension-hqpa-linux-x64"
        ;;
    aarch64|arm64)
        ARCHIVE_NAME="roon-extension-hqpa-linux-arm64.tar.gz"
        BINARY_NAME="roon-extension-hqpa-linux-arm64"
        ;;
    *)
        die "Unsupported Linux architecture: $(uname -m). Supported: x86_64 and aarch64."
        ;;
esac

ARCHIVE="${SCRIPT_DIR}/${ARCHIVE_NAME}"
[[ -f "$ARCHIVE" ]] || die "Package not found beside the installer: $ARCHIVE"
tar -tzf "$ARCHIVE" >/dev/null 2>&1 || die "Invalid archive: $ARCHIVE"

while IFS= read -r entry; do
    [[ -n "$entry" ]] || continue
    case "$entry" in
        /*|*/*|..|../*)
            die "Unexpected archive path '$entry'. The package must contain files without directory paths."
            ;;
    esac
done < <(tar -tzf "$ARCHIVE")

STAGE_DIR="$(mktemp -d)"
cleanup() { rm -rf -- "$STAGE_DIR"; }
trap cleanup EXIT

tar -xzf "$ARCHIVE" -C "$STAGE_DIR"
[[ -f "${STAGE_DIR}/${BINARY_NAME}" && ! -L "${STAGE_DIR}/${BINARY_NAME}" ]] || \
    die "The package does not contain the expected executable: $BINARY_NAME"

log "Platform: $(uname -m)"
log "Package:  $ARCHIVE_NAME"
log "User:     $INSTALL_USER"
log "Target:   $INSTALL_DIR"

install -d -o "$INSTALL_USER" -g "$INSTALL_GROUP" -m 0755 "$INSTALL_DIR"

# Stop the previous service before replacing the executable.
if systemctl cat "$SERVICE_NAME" >/dev/null 2>&1; then
    log "Stopping existing service..."
    systemctl stop "$SERVICE_NAME" || die "Could not stop the existing service; installation aborted."
fi

# Create gateway settings only on first install. Existing settings survive upgrades.
if [[ ! -f "$ENV_FILE" ]]; then
    while :; do
        read -r -p "Gateway HTTP/WebSocket port [9333]: " GATEWAY_PORT
        GATEWAY_PORT="${GATEWAY_PORT:-9333}"
        if [[ "$GATEWAY_PORT" =~ ^[0-9]{1,5}$ ]] && (( 10#$GATEWAY_PORT >= 1 && 10#$GATEWAY_PORT <= 65535 )); then
            break
        fi
        warn "Enter a port from 1 to 65535."
    done
    {
        printf 'HQPA_GATEWAY_HOST=0.0.0.0\n'
        printf 'HQPA_GATEWAY_PORT=%s\n' "$GATEWAY_PORT"
    } > "$ENV_FILE"
fi

# Validate the persisted environment file without executing it as shell code.
GATEWAY_HOST="$(sed -n 's/^HQPA_GATEWAY_HOST=//p' "$ENV_FILE" | tail -n1)"
GATEWAY_PORT="$(sed -n 's/^HQPA_GATEWAY_PORT=//p' "$ENV_FILE" | tail -n1)"
GATEWAY_HOST="${GATEWAY_HOST:-0.0.0.0}"
GATEWAY_PORT="${GATEWAY_PORT:-9333}"
[[ "$GATEWAY_HOST" == "0.0.0.0" || "$GATEWAY_HOST" == "127.0.0.1" ]] || die "Invalid HQPA_GATEWAY_HOST in $ENV_FILE."
[[ "$GATEWAY_PORT" =~ ^[0-9]{1,5}$ ]] && (( 10#$GATEWAY_PORT >= 1 && 10#$GATEWAY_PORT <= 65535 )) || \
    die "Invalid HQPA_GATEWAY_PORT in $ENV_FILE."

# Replace only the platform executable. Do not remove config.json or other data.
install -o "$INSTALL_USER" -g "$INSTALL_GROUP" -m 0755 \
    "${STAGE_DIR}/${BINARY_NAME}" "${INSTALL_DIR}/${BINARY_NAME}"
chown "$INSTALL_USER:$INSTALL_GROUP" "$INSTALL_DIR" "$ENV_FILE"
chmod 0644 "$ENV_FILE"

# The Roon SDK pairing file is created in WorkingDirectory. Ensure the service
# user can continue using an existing pairing file without resetting identity.
if [[ -f "${INSTALL_DIR}/config.json" ]]; then
    chown "$INSTALL_USER:$INSTALL_GROUP" "${INSTALL_DIR}/config.json"
    chmod 0600 "${INSTALL_DIR}/config.json"
fi

UNIT_TMP="$(mktemp)"
cat > "$UNIT_TMP" <<EOF
[Unit]
Description=Roon Extension HQPA Gateway
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=${INSTALL_USER}
Group=${INSTALL_GROUP}
WorkingDirectory=${INSTALL_DIR}
Environment=HOME=${INSTALL_HOME}
EnvironmentFile=${ENV_FILE}
ExecStart=${INSTALL_DIR}/${BINARY_NAME}
Restart=on-failure
RestartSec=5
KillSignal=SIGTERM
TimeoutStopSec=15
UMask=0027

[Install]
WantedBy=multi-user.target
EOF

install -o root -g root -m 0644 "$UNIT_TMP" "$SERVICE_FILE"
rm -f -- "$UNIT_TMP"

systemctl daemon-reload
systemctl enable "$SERVICE_NAME" >/dev/null
systemctl start "$SERVICE_NAME"

sleep 2
if systemctl is-active --quiet "$SERVICE_NAME"; then
    log "Installation/upgrade completed."
    printf '\n'
    printf 'Service:       %s\n' "$(systemctl is-active "$SERVICE_NAME")"
    printf 'Run as:        %s\n' "$INSTALL_USER"
    printf 'Install path:  %s\n' "$INSTALL_DIR"
    printf 'HTTP:          http://<Gateway-IP>:%s\n' "$GATEWAY_PORT"
    printf 'WebSocket:     ws://<Gateway-IP>:%s/ws/state\n' "$GATEWAY_PORT"
    printf '\n'
    printf 'Service commands:\n'
    printf '  sudo systemctl status %s\n' "$SERVICE_NAME"
    printf '  sudo systemctl restart %s\n' "$SERVICE_NAME"
    printf '  sudo systemctl stop %s\n' "$SERVICE_NAME"
    printf '  sudo journalctl -u %s -f\n' "$SERVICE_NAME"
    printf '\n'
    printf 'Roon pairing data: %s/config.json\n' "$INSTALL_DIR"
    printf 'Gateway settings:  %s\n' "$ENV_FILE"
else
    warn "Service did not become active. Recent logs:"
    journalctl -u "$SERVICE_NAME" -n 60 --no-pager || true
    exit 1
fi
