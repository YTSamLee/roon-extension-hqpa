#!/usr/bin/env bash
#
# Roon Extension HQPA - macOS ARM64 uninstaller
#
# Run:
#   chmod +x uninstall-roon-extension-hqpa-macos.sh
#   sudo ./uninstall-roon-extension-hqpa-macos.sh

set -Eeuo pipefail

INSTALL_DIR="/opt/roon-extension-hqpa"
BINARY_NAME="roon-extension-hqpa-macos-arm64"
LABEL="com.roon-extension-hqpa.gateway"
PLIST_FILE="/Library/LaunchDaemons/${LABEL}.plist"
SCRIPT_DIR="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SCRIPT_PATH="${SCRIPT_DIR}/$(basename -- "${BASH_SOURCE[0]}")"

log()  { printf '[Roon Extension HQPA] %s\n' "$*"; }
warn() { printf '[Roon Extension HQPA] WARNING: %s\n' "$*" >&2; }
die()  { printf '[Roon Extension HQPA] ERROR: %s\n' "$*" >&2; exit 1; }

if [[ "${EUID}" -ne 0 ]]; then
    command -v sudo >/dev/null 2>&1 || die "sudo is required. Run: sudo $SCRIPT_PATH"
    exec sudo -E /bin/bash "$SCRIPT_PATH" "$@"
fi

[[ "$(uname -s)" == Darwin ]] || die "This uninstaller is for macOS only."
[[ ! -L "$INSTALL_DIR" ]] || die "$INSTALL_DIR is a symbolic link. Refusing to modify it."

printf '\nRoon Extension HQPA macOS Uninstaller\n'
printf '  1) Remove LaunchDaemon and executable; preserve config.json and other data (default)\n'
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

if launchctl print "system/${LABEL}" >/dev/null 2>&1; then
    launchctl bootout "system/${LABEL}" || die "Could not stop the LaunchDaemon."
fi
launchctl disable "system/${LABEL}" >/dev/null 2>&1 || true
rm -f -- "$PLIST_FILE"

if [[ -d "$INSTALL_DIR" ]]; then
    if [[ "$REMOVE_ALL" == yes ]]; then
        rm -rf -- "$INSTALL_DIR"
        log "Removed the complete installation directory, including config.json."
    else
        rm -f -- "$INSTALL_DIR/$BINARY_NAME"
        log "Removed the executable."
        log "Preserved config.json, gateway.env, logs, and all other files in $INSTALL_DIR."
    fi
fi

log "LaunchDaemon removed."
[[ ! -d "$INSTALL_DIR" ]] && log "Installation directory is absent." || log "Remaining data: $INSTALL_DIR"
