#!/usr/bin/env bash
#
# Roon Extension HQPA - Linux uninstaller
# Supports Linux x64 and Linux ARM64.
#
# Run:
#   chmod +x uninstall-roon-extension-hqpa-linux.sh
#   sudo ./uninstall-roon-extension-hqpa-linux.sh

set -Eeuo pipefail

INSTALL_DIR="/opt/roon-extension-hqpa"
SERVICE_NAME="roon-extension-hqpa.service"
SERVICE_FILE="/etc/systemd/system/${SERVICE_NAME}"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT_PATH="${SCRIPT_DIR}/$(basename -- "${BASH_SOURCE[0]}")"

log()  { printf '[Roon Extension HQPA] %s\n' "$*"; }
warn() { printf '[Roon Extension HQPA] WARNING: %s\n' "$*" >&2; }
die()  { printf '[Roon Extension HQPA] ERROR: %s\n' "$*" >&2; exit 1; }

if [[ "${EUID}" -ne 0 ]]; then
    command -v sudo >/dev/null 2>&1 || die "sudo is required. Run: sudo $SCRIPT_PATH"
    exec sudo -E /bin/bash "$SCRIPT_PATH" "$@"
fi

command -v systemctl >/dev/null 2>&1 || die "systemctl was not found."
[[ -d /run/systemd/system ]] || die "systemd is not running."
[[ ! -L "$INSTALL_DIR" ]] || die "$INSTALL_DIR is a symbolic link. Refusing to modify it."

printf '\nRoon Extension HQPA Linux Uninstaller\n'
printf 'Installation directory: %s\n' "$INSTALL_DIR"
printf 'Systemd service:        %s\n\n' "$SERVICE_NAME"
printf '  1) Remove service and executable(s); preserve config.json and other data (default)\n'
printf "  2) Remove the entire $INSTALL_DIR directory, including Roon pairing data\n"
printf '  3) Cancel without making changes\n\n'
read -r -p "Selection [1]: " choice
choice="${choice:-1}"

case "$choice" in
    1) REMOVE_ALL=no ;;
    2)
        read -r -p "Type 'DELETE /opt/roon-extension-hqpa' to confirm complete removal: " confirmation
        [[ "$confirmation" == "DELETE /opt/roon-extension-hqpa" ]] || {
            log "Confirmation did not match. No changes were made."
            exit 0
        }
        REMOVE_ALL=yes
        ;;
    3) log "Cancelled. No changes were made."; exit 0 ;;
    *) die "Invalid selection. No changes were made." ;;
esac

if systemctl cat "$SERVICE_NAME" >/dev/null 2>&1; then
    systemctl stop "$SERVICE_NAME" || die "Could not stop the service."
    systemctl disable "$SERVICE_NAME" >/dev/null 2>&1 || true
fi

rm -f -- "$SERVICE_FILE"
systemctl daemon-reload
systemctl reset-failed "$SERVICE_NAME" >/dev/null 2>&1 || true

if [[ -d "$INSTALL_DIR" ]]; then
    if [[ "$REMOVE_ALL" == yes ]]; then
        rm -rf -- "$INSTALL_DIR"
        log "Removed the complete installation directory, including config.json."
    else
        rm -f -- \
            "$INSTALL_DIR/roon-extension-hqpa-linux-x64" \
            "$INSTALL_DIR/roon-extension-hqpa-linux-arm64"
        log "Removed platform executable(s)."
        log "Preserved config.json, gateway.env, and all other files in $INSTALL_DIR."
    fi
fi

log "Systemd service removed."
[[ ! -d "$INSTALL_DIR" ]] && log "Installation directory is absent." || log "Remaining data: $INSTALL_DIR"
