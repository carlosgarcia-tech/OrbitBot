#!/bin/bash

#
#          OrbitBot - Termux Installation Script
#                Optimized for Android/Termux
#
# Author: Carlos G (@carlosgarcia-tech)
# Version: read dynamically from package.json
# Compatibility: Termux (Android 7.0+), Node.js 24+
#
# One-command install (freshly installed Termux):
#   pkg install -y git && git clone https://github.com/carlosgarcia-tech/OrbitBot.git && cd OrbitBot && bash install-termux.sh
#
# The script installs system dependencies, npm dependencies, applies the
# whatsapp-rust-bridge patch, asks for the required configuration and writes
# the .env file, then verifies the install.
#
# Usage:
#   bash install-termux.sh                # Full interactive install (recommended)
#   bash install-termux.sh --minimal      # Minimal install (limited resources)
#   bash install-termux.sh --skip-npm     # Skip installing npm dependencies
#   bash install-termux.sh --configure-only
#   bash install-termux.sh --reconfigure  # Recreate .env (backup kept)
#   bash install-termux.sh --no-input     # Write .env template without prompts
#   bash install-termux.sh --help         # Show help
#

set -euo pipefail

# Colors for output
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[1;33m'
BLUE='\033[0;34m'
CYAN='\033[0;36m'
NC='\033[0m' # No Color
BOLD='\033[1m'

# Installation options and runtime state
INSTALL_MODE="full"
SKIP_NPM=false
NO_INPUT=false
CONFIGURE_ONLY=false
RECONFIGURE=false
INTERACTIVE=true
ASK_FAILED=false
REPLY_VALUE=""

CURRENT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
LOG_FILE="$CURRENT_DIR/install-termux.log"
ENV_FILE="$CURRENT_DIR/.env"
PREFIX="${PREFIX:-/data/data/com.termux/files/usr}"
TERMUX_SHARE="$PREFIX"
NODE_MAJOR_MIN=24
MIN_DISK_KB=1000000

# Bot version, read from package.json without requiring node/jq
BOT_VERSION="$(sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$CURRENT_DIR/package.json" 2>/dev/null | head -n1 || true)"
BOT_VERSION="${BOT_VERSION:-unknown}"

# Values collected while configuring .env
BOT_NAME_VALUE="OrbitBot"
BOT_PREFIX_VALUE="."
OWNERS_VALUE=""
EXTRA_OWNERS_VALUE=""
OWNER_JID_VALUE=""
USE_PAIRING_CODE_VALUE="true"
PHONE_NUMBER_VALUE=""
GROQ_API_KEY_VALUE=""

# ---------------------------------------------------------------------------
# Logging
# ---------------------------------------------------------------------------

_timestamp() {
    date '+%Y-%m-%d %H:%M:%S'
}

_log_line() {
    printf '[%s] [%s] %s\n' "$(_timestamp)" "$1" "$2" >> "$LOG_FILE" 2>/dev/null || true
}

log() {
    echo -e "${BLUE}[INFO]${NC} $1"
    _log_line "INFO" "$1"
}

success() {
    echo -e "${GREEN}[✓]${NC} $1"
    _log_line "SUCCESS" "$1"
}

warn() {
    echo -e "${YELLOW}[!]${NC} $1"
    _log_line "WARN" "$1"
}

error() {
    echo -e "${RED}[✗]${NC} $1"
    _log_line "ERROR" "$1"
}

header() {
    echo ""
    echo -e "${CYAN}═══════════════════════════════════════════════════════════════${NC}"
    echo -e "${BOLD}${CYAN}  $1${NC}"
    echo -e "${CYAN}═══════════════════════════════════════════════════════════════${NC}"
    echo ""
}

# Creates the log file, falling back to the temp directory when the checkout
# is read-only. Also truncates any previous log so it only reflects this run.
init_log() {
    if ! : > "$LOG_FILE" 2>/dev/null; then
        LOG_FILE="${TMPDIR:-/tmp}/orbit-termux-install.log"
        if ! : > "$LOG_FILE" 2>/dev/null; then
            LOG_FILE="/dev/null"
        fi
        warn "Cannot write to $CURRENT_DIR; logging to $LOG_FILE"
    fi
    printf '[%s] === Starting OrbitBot v%s installation ===\n' "$(_timestamp)" "$BOT_VERSION" > "$LOG_FILE"
}

show_help() {
    cat << EOF
${BOLD}OrbitBot - Termux Installation Script${NC}

${BOLD}Usage:${NC}
    bash install-termux.sh [OPTIONS]

${BOLD}Options:${NC}
    --full             Full install (default)
    --minimal          Minimal install (for devices with limited resources)
    --skip-npm         Do not install npm dependencies (use existing ones)
    --configure-only   Only create/update .env and directories (no packages)
    --reconfigure      Recreate .env; the previous file is backed up first
    --no-input         Non-interactive: write a .env template without prompts
    --help             Show this help

${BOLD}Description:${NC}
    Installs OrbitBot (v$BOT_VERSION) on Termux with all dependencies
    needed to run properly on Android, then asks for the basic settings and
    writes the .env file for you.

    Full mode also installs:
    - Build tools (for native modules)
    - PyMuPDF, pdf2docx and python-pptx (document conversion)
    - yt-dlp (video downloads)

${BOLD}.env configuration:${NC}
    During a normal install the script waits for your answers and creates
    .env with safe permissions (600).

    ${BOLD}REQUIRED${NC}
    - OWNERS        Your WhatsApp number with country code (or a full JID).
                    The bot never turns on without an owner.
    - PHONE_NUMBER  Bot number with country code; required when using the
                    pairing code (the default on Termux).
    - OWNER_JID     Destination of !report; prefilled from OWNERS.

    ${BOLD}OPTIONAL${NC} (the bot runs without them)
    - GROQ_API_KEY          AI commands. Free key: https://console.groq.com/keys
    - DEEPAI_API_KEY        Image enhancement. https://deepai.org
    - GIPHY_API_KEY         !gif / !tenor. https://developers.giphy.com/dashboard/
    - IMGUR_CLIENT_ID       !imgur. https://api.imgur.com/oauth2/addclient
    - TMDB_API_KEY          Movies/series. https://www.themoviedb.org/settings/api
    - NEWSDATA_API_KEY      News. https://newsdata.io
    - PIXABAY_API_KEY       Image search. https://pixabay.com/api/docs
    - PEXELS_API_KEY        Image search. https://www.pexels.com/api/
    SESSION_ENCRYPTION_KEY and PANEL_WEBHOOK_TOKEN are generated for you.

${BOLD}Limitations on Termux:${NC}
    - LibreOffice does not exist on Termux: docx->pdf and
      ppt->pdf commands are not available on Android (they are on Docker/Linux).
    - PyMuPDF builds from source and can take several minutes;
      if it fails, the rest of the bot still works (just without PDF conversion).

${BOLD}Requirements:${NC}
    - Termux installed (from F-Droid or GitHub)
    - Android 7.0 or higher
    - At least 1GB of free storage
    - Internet connection to download dependencies

${BOLD}Examples:${NC}
    bash install-termux.sh                      # Full interactive install
    bash install-termux.sh --minimal            # For limited devices
    bash install-termux.sh --skip-npm           # If node_modules already exists
    bash install-termux.sh --configure-only     # Change .env only
    bash install-termux.sh --configure-only --reconfigure

EOF
}

# ---------------------------------------------------------------------------
# Console prompt helpers
# ---------------------------------------------------------------------------

# Strips leading and trailing whitespace from a value.
trim_value() {
    local value="$1"
    value="${value#"${value%%[![:space:]]*}"}"
    value="${value%"${value##*[![:space:]]}"}"
    printf '%s' "$value"
}

# Forwards only digits, used to normalise phone numbers.
digits_only() {
    printf '%s' "$1" | tr -cd '0-9'
}

# Removes characters that would break the generated .env file (quotes,
# backslashes and line breaks). Values written by this script are plain
# numbers, JIDs or display strings, so stripping is safer than escaping.
sanitize_env_scalar() {
    local value="$1"
    value="${value//$'\r'/}"
    value="${value//$'\n'/}"
    value="${value//\\/}"
    value="${value//\"/}"
    printf '%s' "$value"
}

# Returns success when the value looks like a phone number (8-15 digits) or a JID.
is_valid_owner() {
    local value="$1"
    local digits
    if [[ "$value" == *@* ]]; then
        if [[ "$value" =~ ^[A-Za-z0-9._:-]+@[A-Za-z0-9.-]+$ ]]; then
            return 0
        fi
        return 1
    fi
    if [[ ! "$value" =~ ^[+]?[0-9[:space:]-]+$ ]]; then
        return 1
    fi
    digits="$(digits_only "$value")"
    if [ "${#digits}" -ge 8 ] && [ "${#digits}" -le 15 ]; then
        return 0
    fi
    return 1
}

# Returns success when the value has 10-15 digits (same rule as AuthManager).
is_valid_bot_phone() {
    local value="$1"
    local digits
    if [[ ! "$value" =~ ^[+]?[0-9[:space:]-]+$ ]]; then
        return 1
    fi
    digits="$(digits_only "$value")"
    if [ "${#digits}" -ge 10 ] && [ "${#digits}" -le 15 ]; then
        return 0
    fi
    return 1
}

# Drops the +, spaces and dashes from a phone number, keeping the digits.
normalize_owner() {
    if [[ "$1" == *@* ]]; then
        printf '%s' "$1"
    else
        digits_only "$1"
    fi
}

# Formats a bot phone number as +<digits> (the format the app expects).
normalize_bot_phone() {
    printf '+%s' "$(digits_only "$1")"
}

# Asks one question with an optional default and stores the trimmed answer in
# REPLY_VALUE. When prompts are disabled it returns the default immediately.
ask() {
    local prompt_text="$1"
    local default_value="${2:-}"
    local answer=""
    REPLY_VALUE="$default_value"
    if [ "$INTERACTIVE" != "true" ]; then
        return 0
    fi

    if [ -n "$default_value" ]; then
        if ! read -r -p "$(printf '%b' "$prompt_text") [$default_value]: " answer; then
            echo ""
            ASK_FAILED=true
            return 0
        fi
    else
        if ! read -r -p "$(printf '%b' "$prompt_text"): " answer; then
            echo ""
            ASK_FAILED=true
            return 0
        fi
    fi

    if [ -z "$answer" ]; then
        answer="$default_value"
    fi
    REPLY_VALUE="$(trim_value "$answer")"
}

# Same as ask, but does not echo the typed value (for API keys and tokens).
ask_secret() {
    local prompt_text="$1"
    local default_value="${2:-}"
    local answer=""
    REPLY_VALUE="$default_value"
    if [ "$INTERACTIVE" != "true" ]; then
        return 0
    fi

    if ! read -rs -p "$(printf '%b' "$prompt_text"): " answer; then
        echo ""
        ASK_FAILED=true
        return 0
    fi
    echo ""

    if [ -z "$answer" ]; then
        answer="$default_value"
    fi
    REPLY_VALUE="$(trim_value "$answer")"
}

# Asks for the mandatory owner number/JID until it is valid.
ask_required_owner() {
    local candidate
    while true; do
        ask "${BOLD}1) Your WhatsApp number (REQUIRED)${NC}\n   Include country code, e.g. 5215512345678, or a full JID." ""
        candidate="$REPLY_VALUE"
        if [ -z "$candidate" ]; then
            error "OWNERS is REQUIRED: without an owner number the bot never turns on."
        elif is_valid_owner "$candidate"; then
            OWNERS_VALUE="$(normalize_owner "$candidate")"
            return 0
        else
            error "Invalid owner number. Use 8-15 digits with country code, or a full ...@s.whatsapp.net JID."
        fi
        if [ "$ASK_FAILED" = "true" ]; then
            return 0
        fi
    done
}

# Asks for optional extra owner numbers (comma-separated) and validates each.
ask_extra_owners() {
    local raw entry normalized joined valid
    local -a entries
    while true; do
        ask "${BOLD}2) Additional owner numbers (OPTIONAL, comma-separated)${NC}\n   Leave empty if you only need one owner." ""
        raw="$REPLY_VALUE"
        if [ -z "$raw" ]; then
            EXTRA_OWNERS_VALUE=""
            return 0
        fi
        valid="true"
        joined=""
        IFS=',' read -r -a entries <<< "$raw"
        for entry in "${entries[@]}"; do
            entry="$(trim_value "$entry")"
            if [ -z "$entry" ]; then
                continue
            fi
            if ! is_valid_owner "$entry"; then
                valid="false"
                break
            fi
            normalized="$(normalize_owner "$entry")"
            if [ -z "$joined" ]; then
                joined="$normalized"
            else
                joined="$joined,$normalized"
            fi
        done
        if [ "$valid" = "true" ]; then
            EXTRA_OWNERS_VALUE="$joined"
            return 0
        fi
        error "One of those values is not a valid number or JID."
        if [ "$ASK_FAILED" = "true" ]; then
            EXTRA_OWNERS_VALUE=""
            return 0
        fi
    done
}

# Asks whether to authenticate with a pairing code or QR.
ask_auth_mode() {
    ask "${BOLD}3) Authentication method${NC}\n   Use pairing code? (RECOMMENDED on Termux; answer n for QR)" "Y"
    case "${REPLY_VALUE,,}" in
        n|no)
            USE_PAIRING_CODE_VALUE="false"
            ;;
        *)
            USE_PAIRING_CODE_VALUE="true"
            ;;
    esac
}

# Asks for the bot number: mandatory for pairing code, optional for QR.
ask_bot_phone() {
    local candidate
    if [ "$USE_PAIRING_CODE_VALUE" = "true" ]; then
        while true; do
            ask "${BOLD}4) Bot WhatsApp number (REQUIRED for pairing code)${NC}\n   Include country code, e.g. 5215512345678." ""
            candidate="$REPLY_VALUE"
            if is_valid_bot_phone "$candidate"; then
                PHONE_NUMBER_VALUE="$(normalize_bot_phone "$candidate")"
                return 0
            fi
            if [ -z "$candidate" ]; then
                error "PHONE_NUMBER is REQUIRED for pairing code (or answer n to step 3 for QR mode)."
            else
                error "Invalid phone number: use 10-15 digits with country code."
            fi
            if [ "$ASK_FAILED" = "true" ]; then
                PHONE_NUMBER_VALUE=""
                return 0
            fi
        done
    fi

    ask "${BOLD}4) Bot WhatsApp number (OPTIONAL for QR mode)${NC}\n   Only needed if you later switch to pairing code." ""
    candidate="$REPLY_VALUE"
    if [ -z "$candidate" ]; then
        PHONE_NUMBER_VALUE=""
        return 0
    fi
    if is_valid_bot_phone "$candidate"; then
        PHONE_NUMBER_VALUE="$(normalize_bot_phone "$candidate")"
    else
        warn "Ignoring invalid bot number; you can edit PHONE_NUMBER in .env later."
        PHONE_NUMBER_VALUE=""
    fi
}

# Asks where owner reports go, defaulting to the first owner's JID.
ask_owner_jid() {
    local first_owner="$1"
    local default_jid=""
    local candidate
    if [ -n "$first_owner" ]; then
        if [[ "$first_owner" == *@* ]]; then
            default_jid="$first_owner"
        else
            default_jid="${first_owner}@s.whatsapp.net"
        fi
    fi
    ask "${BOLD}5) Report destination JID (RECOMMENDED)${NC}\n   Receives !report and bug reports; defaults to your owner number." "$default_jid"
    candidate="$(sanitize_env_scalar "$REPLY_VALUE")"
    if [ -z "$candidate" ]; then
        candidate="$default_jid"
    fi
    if is_valid_owner "$candidate"; then
        if [[ "$candidate" != *@* ]]; then
            candidate="$(normalize_owner "$candidate")@s.whatsapp.net"
        fi
        OWNER_JID_VALUE="$candidate"
    else
        warn "Invalid report JID; using the default destination."
        OWNER_JID_VALUE="$default_jid"
    fi
}

# Asks for the optional bot display name.
ask_bot_name() {
    ask "${BOLD}6) Bot display name (OPTIONAL)${NC}" "OrbitBot"
    local candidate
    candidate="$(sanitize_env_scalar "$REPLY_VALUE")"
    if [ -n "$candidate" ]; then
        BOT_NAME_VALUE="$candidate"
    fi
}

# Asks for the optional command prefix.
ask_bot_prefix() {
    ask "${BOLD}7) Command prefix (OPTIONAL)${NC}" "."
    local candidate
    candidate="$(sanitize_env_scalar "$REPLY_VALUE")"
    if [ -n "$candidate" ] && [[ ! "$candidate" =~ [[:space:]] ]]; then
        BOT_PREFIX_VALUE="$candidate"
    else
        warn "Invalid command prefix; keeping the default '.'"
    fi
}

# Asks for the optional Groq API key and shows where to get one. Input is not
# echoed so the key never lands in the terminal scrollback.
ask_groq_key() {
    ask_secret "${BOLD}8) Groq API key for AI features (OPTIONAL)${NC}\n   Free key: https://console.groq.com/keys\n   Input is hidden. Press Enter to skip (AI commands stay disabled)." ""
    local candidate
    candidate="$(sanitize_env_scalar "$REPLY_VALUE")"
    candidate="$(printf '%s' "$candidate" | tr -d '[:space:]')"
    GROQ_API_KEY_VALUE="$candidate"
}

# Generates a cryptographically secure hex string with node, openssl or
# /dev/urandom. Returns an empty string if none of them is available.
generate_hex() {
    local bytes="$1"
    local value=""
    if command -v node >/dev/null 2>&1; then
        value="$(node -e "process.stdout.write(require('crypto').randomBytes($bytes).toString('hex'))" 2>/dev/null || true)"
    fi
    if [ -z "$value" ] && command -v openssl >/dev/null 2>&1; then
        value="$(openssl rand -hex "$bytes" 2>/dev/null || true)"
    fi
    if [ -z "$value" ] && [ -r /dev/urandom ] && command -v od >/dev/null 2>&1; then
        value="$(od -An -tx1 -N "$bytes" /dev/urandom 2>/dev/null | tr -d ' \n' || true)"
    fi
    printf '%s' "$value"
}

# ---------------------------------------------------------------------------
# .env writer and checker
# ---------------------------------------------------------------------------

# Writes .env atomically with 600 permissions. Secrets are passed separately so
# they are never printed; the file comments document which keys are required,
# which are optional and where to get each optional one.
write_env_file() {
    local session_key="$1"
    local panel_token="$2"
    local bot_name bot_prefix groq_key
    bot_name="$(sanitize_env_scalar "$BOT_NAME_VALUE")"
    bot_prefix="$(sanitize_env_scalar "$BOT_PREFIX_VALUE")"
    groq_key="$(sanitize_env_scalar "$GROQ_API_KEY_VALUE")"
    groq_key="$(printf '%s' "$groq_key" | tr -d '[:space:]')"
    local tmp_file="$ENV_FILE.tmp.$$"
    local old_umask
    old_umask="$(umask)"
    umask 077
    cat > "$tmp_file" << EOF
# OrbitBot configuration - generated by install-termux.sh
# REQUIRED values are marked; the bot will not work without them.
# OPTIONAL values can stay empty or commented out.
# Full reference: .env.example

# ===================== REQUIRED =====================
BOT_NAME="$bot_name"
BOT_PREFIX="$bot_prefix"

# Your WhatsApp number(s) with country code, comma-separated.
# REQUIRED: without at least one owner the bot never turns on.
OWNERS=$OWNERS_VALUE

# Additional owner JIDs only (comma-separated). OPTIONAL.
OWNER_JIDS=$EXTRA_OWNERS_VALUE

# Destination for !report and bug reports.
# RECOMMENDED: defaults to the first entry of OWNERS when empty.
OWNER_JID=$OWNER_JID_VALUE

# true = pairing code (recommended on Termux), false = QR code.
USE_PAIRING_CODE=$USE_PAIRING_CODE_VALUE

# Bot number for pairing-code authentication (with country code).
# REQUIRED when USE_PAIRING_CODE=true; optional in QR mode.
PHONE_NUMBER=$PHONE_NUMBER_VALUE

# ===================== OPTIONAL =====================
SESSION_PATH=./orbitsession
DB_TYPE=sqlite
NODE_ENV=production
LOG_LEVEL=info

# AI commands (chat, translation, Whisper). OPTIONAL.
# Free key: https://console.groq.com/keys
GROQ_API_KEY=$groq_key

# Web panel API token - generated automatically. Use it to log in to the
# panel at http://localhost:3000. Keep it secret.
PANEL_WEBHOOK_TOKEN=$panel_token

# Encrypts SubBot sessions (AES-256-GCM) - generated automatically.
# Keep it secret; if you change it, existing SubBot sessions cannot be read.
SESSION_ENCRYPTION_KEY=$session_key

# Other optional integrations. Uncomment a line and add your key:
# DEEPAI_API_KEY=        # Image enhancement: https://deepai.org
# GIPHY_API_KEY=         # !gif / !tenor: https://developers.giphy.com/dashboard/
# IMGUR_CLIENT_ID=       # !imgur: https://api.imgur.com/oauth2/addclient
# TMDB_API_KEY=          # Movies/series: https://www.themoviedb.org/settings/api
# NEWSDATA_API_KEY=      # News commands: https://newsdata.io
# PIXABAY_API_KEY=       # Image search: https://pixabay.com/api/docs
# PEXELS_API_KEY=        # Image search: https://www.pexels.com/api/
# ANIME_API_KEY=         # Anime metadata: see your provider's docs
# FLIRT_API_KEY=         # Flirt/roleplay commands (optional module)
EOF
    chmod 600 "$tmp_file"
    mv "$tmp_file" "$ENV_FILE"
    umask "$old_umask"
    success ".env created at $ENV_FILE (permissions 600)"
}

# Returns success when .env contains a non-empty value for a key.
env_file_has() {
    grep -qE "^$1=.+" "$ENV_FILE" 2>/dev/null
}

# Shows which required settings are present and which optional ones are still
# empty, reading the current .env. Used for existing and fresh files.
check_env_file() {
    local pairing_mode="false"
    if [ ! -f "$ENV_FILE" ]; then
        warn ".env not found; run: bash install-termux.sh --configure-only"
        return 0
    fi
    if grep -qE '^USE_PAIRING_CODE=true' "$ENV_FILE"; then
        pairing_mode="true"
    fi

    if env_file_has OWNERS; then
        success "OWNERS configured (REQUIRED)"
    else
        warn "OWNERS is empty in .env (REQUIRED): the bot will not turn on until you set it."
    fi
    if [ "$pairing_mode" = "true" ]; then
        if env_file_has PHONE_NUMBER; then
            success "PHONE_NUMBER configured (REQUIRED for pairing code)"
        else
            warn "PHONE_NUMBER is empty (REQUIRED for pairing code)."
        fi
    elif env_file_has PHONE_NUMBER; then
        success "PHONE_NUMBER configured (optional in QR mode)"
    fi
    if env_file_has OWNER_JID; then
        success "OWNER_JID configured (RECOMMENDED for reports)"
    else
        log "OWNER_JID not set; reports fall back to the first owner in OWNERS."
    fi
    if env_file_has GROQ_API_KEY; then
        success "GROQ_API_KEY configured (OPTIONAL, AI features enabled)"
    else
        log "GROQ_API_KEY not set (OPTIONAL) - AI features disabled. Free key: https://console.groq.com/keys"
    fi
    if env_file_has PANEL_WEBHOOK_TOKEN; then
        success "PANEL_WEBHOOK_TOKEN configured (panel login token)"
    else
        warn "PANEL_WEBHOOK_TOKEN is empty; the web panel API has no token."
    fi
    log "Edit .env with: nano $ENV_FILE"
}

# Shows a summary right after the interactive configuration, before check_env_file
# reads the file back. Secrets are never printed.
print_config_summary() {
    header "Configuration Summary"
    if [ -n "$OWNERS_VALUE" ]; then
        success "OWNERS: configured (REQUIRED)"
    else
        warn "OWNERS: empty (REQUIRED) - edit .env or run --configure-only before starting."
    fi
    if [ "$USE_PAIRING_CODE_VALUE" = "true" ]; then
        if [ -n "$PHONE_NUMBER_VALUE" ]; then
            success "PHONE_NUMBER: configured (REQUIRED for pairing code)"
        else
            warn "PHONE_NUMBER: empty (REQUIRED for pairing code)."
        fi
    else
        log "PHONE_NUMBER: not needed in QR mode (OPTIONAL)."
    fi
    if [ -n "$OWNER_JID_VALUE" ]; then
        success "OWNER_JID: configured (RECOMMENDED for !report)"
    else
        log "OWNER_JID: empty (optional; reports fall back to OWNERS)."
    fi
    if [ -n "$GROQ_API_KEY_VALUE" ]; then
        success "GROQ_API_KEY: configured (OPTIONAL, AI features enabled)"
    else
        log "GROQ_API_KEY: not set (OPTIONAL) - free key at https://console.groq.com/keys"
    fi
    success "SESSION_ENCRYPTION_KEY and PANEL_WEBHOOK_TOKEN: generated (hidden in .env)"
    log "Optional API keys and how to obtain them are listed as comments in $ENV_FILE"
}

# Configures .env interactively (or as a template with --no-input). Never
# overwrites an existing .env unless --reconfigure was passed; in that case a
# timestamped backup is kept.
configure_env() {
    if [ -f "$ENV_FILE" ] && [ "$RECONFIGURE" != "true" ]; then
        success ".env already exists; keeping your configuration"
        check_env_file
        return 0
    fi

    if [ -f "$ENV_FILE" ] && [ "$RECONFIGURE" = "true" ]; then
        local backup
        backup="${ENV_FILE}.bak.$(date '+%Y%m%d-%H%M%S')"
        cp "$ENV_FILE" "$backup"
        chmod 600 "$backup"
        warn "Existing .env backed up to $backup"
    fi

    BOT_NAME_VALUE="OrbitBot"
    BOT_PREFIX_VALUE="."
    OWNERS_VALUE=""
    EXTRA_OWNERS_VALUE=""
    OWNER_JID_VALUE=""
    USE_PAIRING_CODE_VALUE="true"
    PHONE_NUMBER_VALUE=""
    GROQ_API_KEY_VALUE=""

    if [ "$INTERACTIVE" = "true" ]; then
        log "Answer the prompts below. REQUIRED values are marked; defaults are shown in brackets."
        echo ""
        ask_required_owner
        ask_extra_owners
        ask_auth_mode
        ask_bot_phone
        ask_owner_jid "$OWNERS_VALUE"
        ask_bot_name
        ask_bot_prefix
        ask_groq_key
        echo ""
    else
        warn "No-input mode: writing a .env template without owner details."
        warn "Fill in OWNERS and PHONE_NUMBER (REQUIRED) later with: nano $ENV_FILE"
    fi

    local session_key panel_token
    session_key="$(generate_hex 64)"
    panel_token="$(generate_hex 32)"
    if [ -z "$session_key" ] || [ -z "$panel_token" ]; then
        warn "Could not generate one of the secrets (node/openssl/od unavailable);"
        warn "SESSION_ENCRYPTION_KEY or PANEL_WEBHOOK_TOKEN may be empty in .env."
    fi

    write_env_file "$session_key" "$panel_token"
    print_config_summary
}

# ---------------------------------------------------------------------------
# Environment and dependency installation
# ---------------------------------------------------------------------------

# Verifies we run inside Termux, the checkout is writable and there is space.
check_environment() {
    header "Checking Environment"

    if [ -d "/data/data/com.termux" ] || [ -n "${TERMUX_VERSION:-}" ] || command -v pkg >/dev/null 2>&1; then
        success "Termux environment detected"
    else
        error "This installer must be run inside Termux (Android)."
        error "For Linux/Docker use the Dockerfile or deploy.sh instead."
        exit 1
    fi

    if [ -f "/system/build.prop" ]; then
        log "Detected system: Android"
    fi
    log "Architecture: $(uname -m 2>/dev/null || echo unknown)"

    if [ -w "$CURRENT_DIR" ]; then
        success "Write permissions OK"
    else
        error "Cannot write to the current directory: $CURRENT_DIR"
        exit 1
    fi

    local available
    available="$(df -Pk "$CURRENT_DIR" 2>/dev/null | awk 'NR==2 {print $4}' || true)"
    case "$available" in
        ''|*[!0-9]*)
            warn "Could not determine available disk space"
            ;;
        *)
            if [ "$available" -lt "$MIN_DISK_KB" ]; then
                warn "Low disk space available: $((available / 1024))MB"
                warn "At least 1GB is recommended for a full install"
            else
                success "Available space: $((available / 1024))MB"
            fi
            ;;
    esac
}

# Installs a Python package with pip, falling back to `python -m pip`.
# Extra arguments (for example --upgrade) are forwarded to pip.
install_pip_package() {
    if command -v pip >/dev/null 2>&1; then
        if pip install --disable-pip-version-check "$@" >> "$LOG_FILE" 2>&1; then
            return 0
        fi
    fi
    if command -v python >/dev/null 2>&1; then
        if python -m pip install --disable-pip-version-check "$@" >> "$LOG_FILE" 2>&1; then
            return 0
        fi
    fi
    return 1
}

# Installs Termux packages, System tools, Python extras and verifies binaries.
install_system_deps() {
    header "Installing System Dependencies"

    local -a base_packages=(
        git
        nodejs
        python
        python-pip
        binutils
        ffmpeg
        libwebp
        imagemagick
        bc
        jq
        curl
        wget
        tar
        zip
        unzip
    )

    log "Updating package lists..."
    if ! pkg update -y >> "$LOG_FILE" 2>&1; then
        warn "pkg update failed; trying to continue with the existing package lists"
    fi

    log "Installing base dependencies (this may take a few minutes)..."
    if ! pkg install -y "${base_packages[@]}" 2>&1 | tee -a "$LOG_FILE"; then
        error "Could not install base dependencies"
        error "Try changing the Termux mirror with: termux-change-repo"
        error "Then run this script again."
        exit 1
    fi
    success "Base dependencies installed"

    ensure_python3_binary
    install_extra_tools
    verify_system_binaries
}

# Ensures python3 exists because PythonBridge invokes it by that name.
ensure_python3_binary() {
    if ! command -v python3 >/dev/null 2>&1 && command -v python >/dev/null 2>&1; then
        if [ -n "$PREFIX" ] && [ -w "$PREFIX/bin" ]; then
            ln -sf "$(command -v python)" "$PREFIX/bin/python3"
            success "python3 symlink created"
        else
            warn "python3 not available and PREFIX is not writable"
        fi
    fi
}

# Installs optional Python tools and, in full mode, build/doc dependencies.
install_extra_tools() {
    log "Installing yt-dlp..."
    if install_pip_package --upgrade yt-dlp; then
        success "yt-dlp installed"
    else
        warn "yt-dlp not available - video download disabled"
    fi

    if [ "$INSTALL_MODE" != "full" ]; then
        warn "Minimal mode: skipping optional dependencies (document conversion and native builds)"
        return 0
    fi

    install_build_tools
    install_document_tools
    fix_imagemagick_policy
}

# Installs the C toolchain needed by native modules in full mode.
install_build_tools() {
    local -a build_packages=(
        clang
        make
        pkg-config
        libjpeg-turbo
        libpng
        zlib
    )
    log "Installing build tools for native modules..."
    if pkg install -y "${build_packages[@]}" 2>&1 | tee -a "$LOG_FILE"; then
        success "Build tools installed"
    else
        warn "Build tools could not be installed; prebuilt native binaries will be used when available"
    fi
}

# Installs the Python helpers used by the document conversion commands.
install_document_tools() {
    log "Installing PyMuPDF (may compile from source and take a while)..."
    if install_pip_package pymupdf; then
        success "PyMuPDF installed (PDF conversion enabled)"
    else
        warn "PyMuPDF could not be installed - PDF conversion disabled"
        warn "The rest of the bot works fine without this feature"
    fi

    log "Installing pdf2docx and python-pptx..."
    if install_pip_package pdf2docx; then
        success "pdf2docx installed (pdf -> docx)"
    else
        warn "pdf2docx could not be installed - pdf->docx disabled"
    fi
    if install_pip_package python-pptx; then
        success "python-pptx installed (pdf -> pptx)"
    else
        warn "python-pptx could not be installed - pdf->pptx disabled"
    fi

    warn "LibreOffice is not available on Termux: docx->pdf and ppt->pdf will not work on Android"
    warn "Those conversions require Docker/Linux or an external server"
}

# Allows PDF processing in ImageMagick when its policy blocks PDF coders.
fix_imagemagick_policy() {
    local policy_file=""
    if ls "$TERMUX_SHARE"/etc/ImageMagick-*/policy.xml >/dev/null 2>&1; then
        policy_file="$(find "$TERMUX_SHARE" -name "policy.xml" -path "*ImageMagick*" 2>/dev/null | head -n1 || true)"
        if [ -n "$policy_file" ] && [ -f "$policy_file" ]; then
            sed -i 's/<policy domain="coder" rights="none" pattern="PDF" \/>/<policy domain="coder" rights="read|write" pattern="PDF" \/>/g' "$policy_file" 2>/dev/null || true
        fi
    fi
}

# Verifies that the installed command-line tools are reachable.
verify_system_binaries() {
    log "Verifying installations..."

    if command -v node >/dev/null 2>&1; then
        success "Node.js: $(node --version)"
    else
        error "Node.js was not installed correctly"
        exit 1
    fi
    if command -v npm >/dev/null 2>&1; then
        success "NPM: $(npm --version)"
    else
        error "NPM was not installed correctly"
        exit 1
    fi
    if command -v ffmpeg >/dev/null 2>&1; then
        success "FFmpeg: $(ffmpeg -version 2>&1 | head -n 1)"
    else
        warn "FFmpeg was not installed - some video features will not work"
    fi
    if command -v img2webp >/dev/null 2>&1; then
        success "img2webp: $(img2webp -version 2>&1 | head -n 1)"
    else
        warn "img2webp was not installed - !saudio will fail (pkg install libwebp)"
    fi
    if command -v python3 >/dev/null 2>&1; then
        success "Python: $(python3 --version)"
    else
        warn "Python3 not available - document conversion and yt-dlp will not work"
    fi
    if command -v git >/dev/null 2>&1; then
        success "Git: $(git --version)"
    else
        warn "Git not available"
    fi
}

# Installs npm dependencies, honouring the Termux constraints:
# - keep package-lock.json (npm ci needs it for platform binaries)
# - --omit=peer so npm never tries to build sharp (no Android build)
# - keep optional dependencies (canvas/resvg ship their binaries there)
install_nodejs_deps() {
    header "Installing Node.js Dependencies"

    cd "$CURRENT_DIR"

    local node_major
    if ! command -v node >/dev/null 2>&1; then
        error "Node.js is not installed. Run: pkg install nodejs"
        exit 1
    fi
    node_major="$(node -p 'process.versions.node.split(".")[0]')"
    if [[ ! "$node_major" =~ ^[0-9]+$ ]] || [ "$node_major" -lt "$NODE_MAJOR_MIN" ]; then
        error "Node.js $(node --version) is too old: >= ${NODE_MAJOR_MIN}.x required"
        error "Update with: pkg upgrade nodejs"
        exit 1
    fi
    success "Node.js $(node --version) meets the requirement (>= ${NODE_MAJOR_MIN}.x)"

    if [ ! -f "package.json" ]; then
        error "package.json not found. Make sure you are in the OrbitBot directory"
        exit 1
    fi

    if [ -d "node_modules" ]; then
        warn "Cleaning previous node_modules..."
        rm -rf node_modules
    fi

    # vite is a peer of vitest and stays in devDependencies so tests work on
    # Termux; do not add --no-optional (canvas/resvg ship as optional deps).
    local -a npm_flags=(--omit=peer --prefer-offline)
    local install_failed="false"

    log "Installing npm dependencies (this may take several minutes)..."
    if [ -f "package-lock.json" ]; then
        echo "Command: npm ci ${npm_flags[*]}"
        if [ "$INSTALL_MODE" = "minimal" ]; then
            log "Minimal mode: skipping install scripts..."
            if ! npm ci "${npm_flags[@]}" --ignore-scripts 2>&1 | tee -a "$LOG_FILE"; then
                install_failed="true"
            fi
        else
            if ! npm ci "${npm_flags[@]}" 2>&1 | tee -a "$LOG_FILE"; then
                install_failed="true"
            fi
        fi
    else
        echo "Command: npm install ${npm_flags[*]}"
        if [ "$INSTALL_MODE" = "minimal" ]; then
            log "Minimal mode: skipping install scripts..."
            if ! npm install "${npm_flags[@]}" --ignore-scripts 2>&1 | tee -a "$LOG_FILE"; then
                install_failed="true"
            fi
        else
            if ! npm install "${npm_flags[@]}" 2>&1 | tee -a "$LOG_FILE"; then
                install_failed="true"
            fi
        fi
    fi

    if [ "$install_failed" = "true" ]; then
        error "Error installing npm dependencies"
        warn "Retrying with lifecycle scripts disabled..."
        if ! npm install --omit=peer --ignore-scripts --prefer-offline 2>&1 | tee -a "$LOG_FILE"; then
            error "npm install failed even with --ignore-scripts"
            warn "Check the log: $LOG_FILE"
            exit 1
        fi
    fi

    rebuild_native_modules
}

# Rebuilds native modules only when a compiler toolchain is available.
rebuild_native_modules() {
    if [ "$INSTALL_MODE" = "minimal" ]; then
        log "Minimal mode: skipping npm rebuild"
        return 0
    fi
    if ! command -v clang >/dev/null 2>&1 || ! command -v make >/dev/null 2>&1; then
        warn "Native build toolchain not found; skipping npm rebuild"
        return 0
    fi
    log "Checking/rebuilding native modules..."
    if npm rebuild >> "$LOG_FILE" 2>&1; then
        success "Native modules checked"
    else
        warn "npm rebuild failed - prebuilt modules are still used when available"
    fi
}

# Applies the whatsapp-rust-bridge patch and verifies it took effect. Runs last
# (after any rebuild) because a bot without the patch fails to start.
apply_bridge_patch() {
    cd "$CURRENT_DIR"
    if [ ! -d "node_modules/whatsapp-rust-bridge" ]; then
        warn "whatsapp-rust-bridge is not installed; skipping its patch"
        return 0
    fi
    log "Applying whatsapp-rust-bridge patch..."
    if ! npm run postinstall >> "$LOG_FILE" 2>&1; then
        warn "whatsapp-rust-bridge patch command failed"
    fi
    if node -e "const p=require('./node_modules/whatsapp-rust-bridge/package.json'); process.exit(p.main ? 0 : 1)" >> "$LOG_FILE" 2>&1; then
        success "whatsapp-rust-bridge patch applied"
    else
        warn "whatsapp-rust-bridge patch could not be verified; the bot may fail to start"
    fi
}

# ---------------------------------------------------------------------------
# Configuration and verification
# ---------------------------------------------------------------------------

# Creates runtime directories and runs the .env configuration.
setup_config() {
    header "Setting Up OrbitBot"
    cd "$CURRENT_DIR"

    log "Creating directories..."
    mkdir -p data/temp
    mkdir -p data/assets
    mkdir -p data/backups
    mkdir -p orbitsession
    mkdir -p logs
    success "Directories created"

    configure_env
}

# Checks the installed files, modules and .env. Returns the number of failed
# checks (0 means success). Missing mandatory .env values are warnings so an
# installation with --no-input can finish and ask the user to fill them later.
verify_installation() {
    header "Verifying Installation"
    cd "$CURRENT_DIR"

    local errors=0
    local file

    log "Checking required files..."
    for file in package.json tsconfig.json src/index.ts src/orbit.ts; do
        if [ -f "$file" ]; then
            success "$file exists"
        else
            error "$file not found"
            errors=$((errors + 1))
        fi
    done

    log "Checking node_modules..."
    if [ -d "node_modules" ]; then
        success "node_modules present"
    else
        error "node_modules is missing; run npm ci --omit=peer"
        errors=$((errors + 1))
    fi

    if [ -x "node_modules/.bin/tsc" ]; then
        success "TypeScript: $(node_modules/.bin/tsc --version)"
    else
        warn "TypeScript binary not found in node_modules/.bin"
    fi

    if [ -d "src/commands" ] && [ -d "src/services" ]; then
        success "Project structure OK"
    else
        error "Project structure incomplete"
        errors=$((errors + 1))
    fi

    log "Checking whatsapp-rust-bridge patch..."
    if node -e "const p=require('./node_modules/whatsapp-rust-bridge/package.json'); process.exit(p.main ? 0 : 1)" >> "$LOG_FILE" 2>&1; then
        success "whatsapp-rust-bridge accessible and patched"
    else
        error "whatsapp-rust-bridge is not installed or not patched"
        errors=$((errors + 1))
    fi

    if [ "$INSTALL_MODE" = "full" ] && command -v python3 >/dev/null 2>&1; then
        log "Checking PyMuPDF (document conversion)..."
        if python3 -c "import fitz" >> "$LOG_FILE" 2>&1; then
            success "PyMuPDF available - PDF conversion enabled"
        else
            warn "PyMuPDF not available - PDF conversion disabled"
        fi
    fi

    log "Checking .env..."
    check_env_file

    return "$errors"
}

show_instructions() {
    header "Installation Completed"

    cat << EOF
${GREEN}╔════════════════════════════════════════════════════════════════════════╗
║                   OrbitBot installed successfully!                       ║
╚════════════════════════════════════════════════════════════════════════╝${NC}

${BOLD}📋 Next steps:${NC}

1. ${YELLOW}Review the .env file${NC} (already created with your answers)
   nano $ENV_FILE

   ${BOLD}REQUIRED${NC} (the bot will not work without these):
   • OWNERS       - Your WhatsApp number(s) with country code (e.g. 5215512345678)
   • PHONE_NUMBER - Bot number with country code (needed when USE_PAIRING_CODE=true)

   ${BOLD}RECOMMENDED${NC}:
   • OWNER_JID    - Destination of !report; prefilled from your owner number

   ${BOLD}OPTIONAL${NC} (leave empty to disable the related feature):
   • GROQ_API_KEY - AI commands. Free key: https://console.groq.com/keys
   • DEEPAI_API_KEY / GIPHY_API_KEY / IMGUR_CLIENT_ID / TMDB_API_KEY /
     NEWSDATA_API_KEY / PIXABAY_API_KEY / PEXELS_API_KEY / ANIME_API_KEY /
     FLIRT_API_KEY - links are in .env
   Note: SESSION_ENCRYPTION_KEY and PANEL_WEBHOOK_TOKEN were generated for you
   and are stored only in .env (never printed).

   To change the configuration later without reinstalling:
   bash install-termux.sh --configure-only

2. ${YELLOW}Start the bot${NC}

   # Pairing code (recommended on Termux):
   npm run code

   # QR mode (first-time alternative):
   npm run qr

   # Interactive authentication menu:
   npm start

   # Development mode:
   npm run dev

3. ${YELLOW}Link the bot to WhatsApp${NC}
   With USE_PAIRING_CODE=true, run npm run code and enter the 8-character code in
   WhatsApp > Linked devices > Link a device > Link with phone number.

   The bot stays silent until its owner sends .orbit-on in a group.

${BOLD}📌 Useful commands:${NC}
   • View logs: pm2 logs orbit
   • Restart: pm2 restart orbit
   • Status: pm2 status
   • Health panel: http://localhost:3000/api/health (with the bot running)
   • Installer log: $LOG_FILE

${BOLD}🔧 Keeping the bot running 24/7:${NC}

   # Prevent Termux from sleeping (run after each boot):
   termux-wake-lock

   # Disable Android battery optimization for Termux (Settings > Apps > Termux > Battery)

   # Run under PM2:
   npm install -g pm2
   pm2 start npm --name orbit -- start
   pm2 save
   pm2 startup

${BOLD}⚠️ Important notes:${NC}
   • The bot needs to be a group admin to work correctly
   • Make sure FFmpeg is installed for video features
   • Save your session periodically with a backup of orbitsession/
   • docx->pdf and ppt->pdf do not work on Termux (LibreOffice does not
     exist on Android); pdf->img, pdf->docx and pdf->pptx do (if PyMuPDF installed)
   • The configured prefix works, and '.' and '!' always work too

${BOLD}🐛 Troubleshooting:${NC}
   • Permission errors: termux-setup-storage
   • View logs: cat $LOG_FILE
   • Reinstall deps: rm -rf node_modules && npm ci --omit=peer && npm run postinstall
   • Old Node: pkg upgrade nodejs  (Node 24+ required)
   • Dependency errors: termux-change-repo and run the installer again

EOF
}

# Runs only the configuration step (directories + .env), useful for existing
# installations and for tests. Interactive by default even when stdin is piped;
# pass --no-input to write a template.
run_configure_only() {
    INTERACTIVE=true
    if [ "$NO_INPUT" = "true" ]; then
        INTERACTIVE=false
    fi
    header "OrbitBot v$BOT_VERSION - Configuration Only"
    setup_config
    success "Configuration step completed"
}

main() {
    while [[ $# -gt 0 ]]; do
        case "$1" in
            --full)
                INSTALL_MODE="full"
                shift
                ;;
            --minimal)
                INSTALL_MODE="minimal"
                warn "Minimal mode enabled - some features may not be available"
                shift
                ;;
            --skip-npm)
                SKIP_NPM=true
                shift
                ;;
            --configure-only)
                CONFIGURE_ONLY=true
                shift
                ;;
            --reconfigure)
                RECONFIGURE=true
                shift
                ;;
            --no-input|--non-interactive)
                NO_INPUT=true
                shift
                ;;
            --help|-h)
                show_help
                exit 0
                ;;
            *)
                error "Unknown option: $1"
                show_help
                exit 1
                ;;
        esac
    done

    cd "$CURRENT_DIR"
    init_log

    if [ "$CONFIGURE_ONLY" = "true" ]; then
        run_configure_only
        return 0
    fi

    if [ "$NO_INPUT" = "true" ] || [ ! -t 0 ]; then
        INTERACTIVE=false
    fi

    header "OrbitBot v$BOT_VERSION - Termux Installation"
    echo -e "${BOLD}Install mode:${NC} ${CYAN}$INSTALL_MODE${NC}"
    if [ "$INTERACTIVE" = "true" ]; then
        echo -e "${BOLD}Configuration:${NC} ${CYAN}interactive (.env will be created)${NC}"
    else
        echo -e "${BOLD}Configuration:${NC} ${YELLOW}non-interactive template${NC}"
    fi
    echo ""

    check_environment
    install_system_deps

    if [ "$SKIP_NPM" != "true" ]; then
        install_nodejs_deps
    else
        warn "Skipping npm install..."
    fi
    apply_bridge_patch

    setup_config

    if verify_installation; then
        show_instructions
        success "Installation completed"
    else
        error "The installation had some problems"
        warn "Check $LOG_FILE for more details"
        exit 1
    fi
}

main "$@"
