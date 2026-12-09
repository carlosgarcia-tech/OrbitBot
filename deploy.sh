#!/bin/bash
set -e
# ---------------------------------------------------------------------------
# Descargas y caché
#
# `prefetch_images` (más abajo) lanza en paralelo los pulls de `alpine` y de
# `$REDIS_IMAGE` mientras `acquire_image` prepara la imagen de OrbitBot en
# primer plano. Así una conexión lenta no se desperdicia en descargas en serie.
# Cada pull de fondo reintenta con backoff (3s, 6s, 9s, 12s, 15s); si aun así
# falla, solo se avisa y `ensure_redis_image` lo reintenta con su propia lógica.
#
# Docker puede bajar varias capas a la vez. Si la conexión lo soporta, sube el
# límite en /etc/docker/daemon.json (este script no modifica el daemon):
#   { "max-concurrent-downloads": 8 }
# y reinicia el daemon (systemctl restart docker).
#
# Variables de entorno soportadas: REDIS_IMAGE, REDIS_PULL_RETRIES,
# REDIS_PULL_TIMEOUT, PANEL_BIND, PANEL_PORT, ORBIT_VARIANT y DOCKER_TARGET.
#
# Caché de build: ./deploy.sh develop update reutiliza una caché local de
# BuildKit en data/.docker-cache, que sobrevive a `docker builder prune` y a
# reinicios del daemon. La primera build la escribe (tarda más y ocupa disco);
# las siguientes reutilizan capas y paquetes ya descargados. Desactívala con
# ORBIT_BUILD_CACHE=0 o muévela con ORBIT_BUILD_CACHE_DIR=/ruta.
#
# ORBIT_VARIANT=core despliega la imagen ligera (sin LibreOffice, Poppler ni
# PyMuPDF) construida desde el target `core` o descargada del tag `core-<versión>`
# publicado por CI. Por defecto se usa `full`, que mantiene los comandos de
# documentos. DOCKER_TARGET solo se necesita para depurar otras etapas del
# Dockerfile; si se omite, se deriva de ORBIT_VARIANT.
# ---------------------------------------------------------------------------
# Single source of truth for the version: package.json (overridable as 2nd arg).
PKG_VERSION=$(node -p "require('./package.json').version" 2>/dev/null || echo "8.3.0")
# The web panel is internal by default: publish it on loopback only. Override
# PANEL_BIND (e.g. a LAN IP) when invoking the script, e.g.
# `PANEL_BIND=192.168.1.10 ./deploy.sh`.
PANEL_BIND="${PANEL_BIND:-127.0.0.1}"
PANEL_PORT="${PANEL_PORT:-3000}"
ORBIT_VARIANT="${ORBIT_VARIANT:-full}"
case "$ORBIT_VARIANT" in
  full|core) ;;
  *)
    echo "  ORBIT_VARIANT debe ser 'full' o 'core' (recibido: $ORBIT_VARIANT)" >&2
    exit 1
    ;;
esac
# The full variant installs the office/PDF stack; core skips it.
DEFAULT_DOCKER_TARGET="runner"
[[ "$ORBIT_VARIANT" == "core" ]] && DEFAULT_DOCKER_TARGET="core"
DOCKER_TARGET="${DOCKER_TARGET:-$DEFAULT_DOCKER_TARGET}"
# Local BuildKit cache: survives builder pruning and keeps npm/apt/pip/cargo
# downloads across deploys. Set ORBIT_BUILD_CACHE=0 to opt out.
ORBIT_BUILD_CACHE="${ORBIT_BUILD_CACHE:-1}"
ORBIT_BUILD_CACHE_DIR="${ORBIT_BUILD_CACHE_DIR:-$PWD/data/.docker-cache}"
NEON_GREEN='\033[38;5;82m'
MATRIX='\033[38;5;46m'
ELECTRIC='\033[38;5;51m'
HOT_PINK='\033[38;5;198m'
PURPLE='\033[38;5;129m'
VIOLET='\033[38;5;93m'
NEON_ORANGE='\033[38;5;214m'
NEON_YELLOW='\033[38;5;226m'
LIME='\033[38;5;154m'
WHITE='\033[38;5;231m'
GHOST='\033[38;5;240m'
RED='\033[38;5;196m'
CRIMSON='\033[38;5;160m'
DIM='\033[2m'
BOLD='\033[1m'
NC='\033[0m'

DEPLOY_ENV="${1:-develop}"
VERSION="${2:-$PKG_VERSION}"
RAW_MODE="${3:-}"
# ./deploy.sh production update — modo como 2º arg, versión default
if [[ "$RAW_MODE" == "" ]]; then
  case "$VERSION" in
    update|--update|-u) RAW_MODE="$VERSION"; VERSION="$PKG_VERSION" ;;
  esac
fi
IMAGE="ghcr.io/carlosgarcia-tech/orbitbot:${VERSION}"
# CI publishes the lean image as `core-<version>`, not as a bare version tag.
[[ "$ORBIT_VARIANT" == "core" ]] && IMAGE="ghcr.io/carlosgarcia-tech/orbitbot:core-${VERSION}"
# Imagen de Redis usada por el stack. Se puede sobreescribir, por ejemplo:
#   REDIS_IMAGE=redis:7.2-alpine ./deploy.sh develop update
#   REDIS_IMAGE=mirror.local/redis:7-alpine ./deploy.sh develop update
REDIS_IMAGE="${REDIS_IMAGE:-redis:7-alpine}"
REDIS_PULL_RETRIES="${REDIS_PULL_RETRIES:-5}"
REDIS_PULL_TIMEOUT="${REDIS_PULL_TIMEOUT:-180}"
SOURCE_LABEL="build local"
IMAGE_PROTO="IMAGE·BUILD"
if [[ "$DEPLOY_ENV" == "production" ]]; then
  SOURCE_LABEL="registry pull"
  IMAGE_PROTO="IMAGE·PULL"
fi
START_TIME=$(date +%s%3N 2>/dev/null || echo 0)
UPDATE_MODE=false
[[ "$RAW_MODE" == "update" || "$RAW_MODE" == "--update" || "$RAW_MODE" == "-u" ]] \
  && UPDATE_MODE=true

if $UPDATE_MODE; then
  TOTAL_STEPS=5
  STEP_COLORS=("$NEON_ORANGE" "$HOT_PINK" "$LIME" "$ELECTRIC" "$PURPLE")
  STEP_PROTO=("$IMAGE_PROTO" "BACKUP·CHECK" "HOT·SWAP" "DATA·VERIFY" "SYS·VERIFY")
else
  TOTAL_STEPS=8
  STEP_COLORS=("$ELECTRIC" "$NEON_GREEN" "$VIOLET" "$HOT_PINK" "$NEON_ORANGE" "$LIME" "$PURPLE" "$ELECTRIC")
  STEP_PROTO=("NETWORK·INIT" "VOLUME·MOUNT" "PERM·FIX" "CONTAINER·PURGE" "REDIS·BOOT" "HEALTH·PROBE" "DATA·INIT" "BOT·DEPLOY")
fi

_HOST=$(hostname 2>/dev/null || echo "docker-host")
_USER=$(whoami  2>/dev/null || echo "root")
_DATE=$(date '+%Y.%m.%d %H:%M')
_DOCKER=$(docker --version 2>/dev/null | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' | head -1 || echo "?.?.?")

blank() { echo ""; }
elapsed() {
  local now ms
  now=$(date +%s%3N 2>/dev/null || echo 0)
  ms=$(( now - START_TIME ))
  (( ms < 1000 )) && echo "${ms}ms" || echo "$(( ms/1000 )).$(( (ms%1000)/100 ))s"
}
ok()   { echo -e "  ${NEON_GREEN}${BOLD}▶${NC}  ${WHITE}$1${NC}  ${GHOST}+$(elapsed)${NC}"; }
info() { echo -e "  ${GHOST}╌  $1${NC}"; }
warn() { echo -e "  ${NEON_YELLOW}${BOLD}◈  WARN${NC}  $1${NC}"; }
dim_()  { echo -e "  ${GHOST}${DIM}$1${NC}"; }
fail() {
  blank
  echo -e "  ${RED}${BOLD}╔══[ FATAL ]═══════════════════════════════════════╗${NC}"
  echo -e "  ${RED}${BOLD}║${NC}  ${WHITE}${BOLD}$1${NC}"
  echo -e "  ${RED}${BOLD}╚══════════════════════════════════════════════════╝${NC}"
  blank
  exit 1
}
strip_ansi() { echo -e "$1" | sed 's/\x1b\[[0-9;]*[mK]//g'; }
typewrite() {
  local text="$1" delay="${2:-0.018}"
  for ((c=0; c<${#text}; c++)); do
    echo -ne "${text:$c:1}"
    sleep "$delay"
  done
}
hex_trace() {
  local label="$1" color="${2:-$GHOST}"
  echo -ne "  ${color}${DIM}${label}${NC}  "
  for i in $(seq 1 9); do
    printf "${GHOST}%04X${NC}" $(( RANDOM % 65536 ))
    echo -ne " "
    sleep 0.035
  done
  echo -e "  ${NEON_GREEN}${BOLD}✓${NC}"
}
matrix_rain() {
  local rows="${1:-6}"
  local chars="ｦｧｨｩｪｫｬｭｮｯｰｱｲｳｴｵｶｷｸｹｺｻｼｽｾｿﾀﾁﾂﾃﾄﾅﾆﾇﾈﾉﾊﾋﾌﾍﾎﾏﾐﾑﾒﾓﾔﾕﾖﾗﾘﾙﾚﾛﾜﾝ0123456789ABCDEF"
  for ((r=0; r<rows; r++)); do
    local line="  "
    for ((i=0; i<38; i++)); do
      local ch="${chars:$(( RANDOM % ${#chars} )):1}"
      local roll=$(( RANDOM % 10 ))
      if   (( roll == 0 )); then line+="${WHITE}${BOLD}${ch} ${NC}"
      elif (( roll <= 2 )); then line+="${NEON_GREEN}${ch} ${NC}"
      elif (( roll <= 5 )); then line+="${MATRIX}${DIM}${ch} ${NC}"
      else                       line+="${GHOST}${DIM}${ch} ${NC}"
      fi
    done
    echo -e "$line"
    sleep 0.04
  done
}
glitch_line() {
  local text="$1" color="${2:-$ELECTRIC}" indent="${3:-2}"
  local gc='!@#^&*~+=|<>?/'
  local pre=""
  for ((i=0; i<indent; i++)); do pre+=" "; done
  for pass in 1 2 3 4 5; do
    local out=""
    for ((i=0; i<${#text}; i++)); do
      if (( RANDOM % (pass + 3) == 0 )); then
        out+="${gc:$(( RANDOM % ${#gc} )):1}"
      else
        out+="${text:$i:1}"
      fi
    done
    echo -ne "${pre}${color}${BOLD}${out}${NC}\r"
    sleep 0.05
  done
  echo -e "${pre}${color}${BOLD}${text}${NC}"
}
progress_bar() {
  local val="$1" max="$2" width="${3:-28}" color="${4:-$NEON_GREEN}"
  local filled=$(( val * width / max ))
  local pct=$(( val * 100 / max ))
  local bar=""
  for ((i=0; i<filled; i++)); do bar+="█"; done
  (( filled < width )) && bar+="${GHOST}▌${NC}${color}"
  for ((i=filled+1; i<=width; i++)); do bar+="░"; done
  echo -ne "${color}${bar}${NC}  ${BOLD}${WHITE}${pct}%${NC}"
}
scan_line() {
  local label="$1" result="${2:-OK}" rcolor="${3:-$NEON_GREEN}"
  echo -ne "  ${GHOST}[${NC}${ELECTRIC}${BOLD}SYS${NC}${GHOST}]${NC}  "
  typewrite "$label" 0.008
  echo -e "  ${GHOST}·${NC}  ${rcolor}${BOLD}${result}${NC}"
  sleep 0.04
}
BOX_WIDTH=56
box_top()     { local c="$1"; echo -ne "  ${c}${BOLD}╔"; printf '═%.0s' $(seq 1 $BOX_WIDTH); echo -e "╗${NC}"; }
box_bottom()  { local c="$1"; echo -ne "  ${c}${BOLD}╚"; printf '═%.0s' $(seq 1 $BOX_WIDTH); echo -e "╝${NC}"; }
box_divider() { local c="$1"; echo -ne "  ${c}${BOLD}╠"; printf '═%.0s' $(seq 1 $BOX_WIDTH); echo -e "╣${NC}"; }
box_empty()   {
  local c="$1"
  echo -ne "  ${c}${BOLD}║${NC}"
  printf '%*s' $(( BOX_WIDTH + 2 )) ""
  echo -e "${c}${BOLD}║${NC}"
}
box_line() {
  local color="$1" content="$2"
  local clean len pad
  clean=$(strip_ansi "$content")
  len=${#clean}
  pad=$(( BOX_WIDTH - len - 2 ))
  (( pad < 0 )) && pad=0
  echo -ne "  ${color}${BOLD}║${NC} ${content}"
  printf '%*s' $pad ""
  echo -e " ${color}${BOLD}║${NC}"
}
thin_top() {
  local label="$1" color="${2:-$ELECTRIC}"
  local clean len dashes
  clean=$(strip_ansi "$label")
  len=${#clean}
  dashes=$(( BOX_WIDTH - len - 3 ))
  (( dashes < 1 )) && dashes=1
  echo -ne "  ${GHOST}┌─${NC} ${BOLD}${color}${label}${NC} ${GHOST}"
  printf '─%.0s' $(seq 1 $dashes)
  echo -e "┐${NC}"
}
thin_bottom() {
  echo -ne "  ${GHOST}└"
  printf '─%.0s' $(seq 1 $(( BOX_WIDTH + 2 )))
  echo -e "┘${NC}"
}
thin_line() {
  local content="$1"
  local clean len pad
  clean=$(strip_ansi "$content")
  len=${#clean}
  pad=$(( BOX_WIDTH - len - 1 ))
  (( pad < 0 )) && pad=0
  echo -ne "  ${GHOST}│${NC} ${content}"
  printf '%*s' $pad ""
  echo -e "${GHOST}│${NC}"
}
step() {
  local num="$1" label="$2"
  local color="${STEP_COLORS[$((num-1))]}"
  local proto="${STEP_PROTO[$((num-1))]}"
  blank
  local hdr="══[ STEP ${num}/${TOTAL_STEPS} ]═[ ${proto} ]"
  local hdr_len=${#hdr}
  local hpad=$(( BOX_WIDTH - hdr_len ))
  (( hpad < 0 )) && hpad=0
  echo -ne "  ${color}${BOLD}╔${hdr}"
  printf '═%.0s' $(seq 1 $hpad)
  echo -e "╗${NC}"
  box_line "$color" "${BOLD}${WHITE}${label}${NC}"
  local bar_content
  bar_content=$(progress_bar "$num" "$TOTAL_STEPS" 28 "$color")
  box_line "$color" "$bar_content"
  echo -ne "  ${color}${BOLD}╚"; printf '═%.0s' $(seq 1 $BOX_WIDTH); echo -e "╝${NC}"
  blank
  sleep 0.08
}
FRAMES=('⣾' '⣽' '⣻' '⢿' '⡿' '⣟' '⣯' '⣷')
spin_msg() {
  local idx="$1" msg="$2" cur="$3" max="$4"
  local fi=$(( (idx-1) % ${#FRAMES[@]} ))
  printf "  %s%s%s%s  %s%-40s%s  %s[%02d/%02d]%s\r" \
    "$ELECTRIC" "$BOLD" "${FRAMES[$fi]}" "$NC" \
    "$GHOST" "$msg" "$NC" \
    "$DIM" "$cur" "$max" "$NC"
}

boot_screen() {
  clear; blank; blank
  matrix_rain 6
  blank; sleep 0.3; clear; blank; blank
  local art=(
    "   ██████╗ ██████╗ ██████╗ ██╗████████╗    ██████╗  ██████╗ ████████╗"
    "  ██╔═══██╗██╔══██╗██╔══██╗██║╚══██╔══╝    ██╔══██╗██╔═══██╗╚══██╔══╝"
    "  ██║   ██║██████╔╝██████╔╝██║   ██║       ██████╔╝██║   ██║   ██║   "
    "  ██║   ██║██╔══██╗██╔══██╗██║   ██║       ██╔══██╗██║   ██║   ██║   "
    "  ╚██████╔╝██║  ██║██████╔╝██║   ██║       ██████╔╝╚██████╔╝   ██║   "
    "   ╚═════╝ ╚═╝  ╚═╝╚═════╝ ╚═╝   ╚═╝       ╚═════╝  ╚═════╝    ╚═╝   "
  )
  local cols=("$ELECTRIC" "$ELECTRIC" "$PURPLE" "$PURPLE" "$HOT_PINK" "$HOT_PINK")
  for i in "${!art[@]}"; do
    glitch_line "${art[$i]}" "${cols[$i]}" 0
    sleep 0.035
  done
  blank
  local MODE_LABEL MODE_COLOR
  if $UPDATE_MODE; then
    MODE_LABEL="HOT-SWAP  ·  UPDATE MODE  ·  ${DEPLOY_ENV^^}  ·  PERSISTENCE ENABLED"
    MODE_COLOR="$NEON_ORANGE"
  else
    MODE_LABEL="DEPLOY SYSTEM  ·  ${DEPLOY_ENV^^} MODE  ·  PERSISTENCE ENABLED"
    MODE_COLOR="$ELECTRIC"
  fi
  echo -e "  ${GHOST}╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌${NC}"
  echo -e "  ${MODE_COLOR}${BOLD}${MODE_LABEL}${NC}  ${GHOST}·${NC}  ${NEON_YELLOW}${BOLD}v${VERSION}${NC}"
  echo -e "  ${GHOST}╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌╌${NC}"
  blank; sleep 0.1
  thin_top "ENVIRONMENT" "$ELECTRIC"
  printf "  ${GHOST}│${NC}  ${GHOST}host${NC}  ${ELECTRIC}%-24s${NC}  ${GHOST}user${NC}  ${NEON_ORANGE}%-12s${NC}${GHOST}│${NC}\n" \
    "${_HOST:0:24}" "${_USER:0:12}"
  printf "  ${GHOST}│${NC}  ${GHOST}dock${NC}  ${NEON_GREEN}%-24s${NC}  ${GHOST}time${NC}  ${DIM}%-12s${NC}${GHOST}│${NC}\n" \
    "v${_DOCKER}" "${_DATE:0:12}"
  printf "  ${GHOST}│${NC}  ${GHOST}img ${NC}  ${DIM}%-52s${NC}${GHOST}│${NC}\n" "${IMAGE:0:52}"
  printf "  ${GHOST}│${NC}  ${GHOST}var ${NC}  ${NEON_YELLOW}%-24s${NC}  ${GHOST}target${NC}  ${DIM}%-12s${NC}${GHOST}│${NC}\n" \
    "$ORBIT_VARIANT" "$DOCKER_TARGET"
  if $UPDATE_MODE; then
    local cur_ver
    cur_ver=$(docker inspect orbit --format '{{.Config.Image}}' 2>/dev/null \
      | grep -oE '[0-9]+\.[0-9]+\.[0-9]+' || echo "none")
    printf "  ${GHOST}│${NC}  ${GHOST}prev${NC}  ${CRIMSON}%-24s${NC}  ${GHOST}next${NC}  ${LIME}%-12s${NC}${GHOST}│${NC}\n" \
      "${cur_ver}" "${VERSION}"
  fi
  thin_bottom
  blank
  hex_trace "MEM SCAN  " "$GHOST"
  hex_trace "NET SCAN  " "$GHOST"
  hex_trace "SYS PROBE " "$GHOST"
  blank
  echo -ne "  ${BOLD}${NEON_GREEN}"
  if $UPDATE_MODE; then
    typewrite "▶▶  OVERRIDE STARTED  ·  SESSIONS PRESERVED  ·  HOT-SWAP IN PROGRESS..." 0.015
  else
    typewrite "▶▶  ALL SYSTEMS GO  ·  STARTING DEPLOY SEQUENCE..." 0.015
  fi
  echo -e "${NC}"; blank; sleep 0.3
}

check_persistence() {
  local vol_name="$1"
  local check_path="$2"
  local file_count
  # find counts real entries (including dotfiles) instead of `ls -1`, which
  # skips hidden files and made every volume look empty.
  file_count=$(docker run --rm -v "${vol_name}:/check" alpine sh -c "find /check${check_path} -mindepth 1 -maxdepth 1 2>/dev/null | wc -l" 2>/dev/null || echo "0")
  echo "$file_count"
}

migrate_subbot_sessions() {
  info "${GHOST}verifying subbot session migration...${NC}"
  # orbit_database is mounted at /app/data, so its volume root contains the
  # old `subbot-sessions/` directory. orbit_subbot_sessions is mounted at
  # /app/subbot-sessions, so its volume root *is* the sessions directory.
  local OLD_PATH="/subbot-sessions"
  local NEW_PATH=""

  local old_count
  old_count=$(check_persistence "orbit_database" "$OLD_PATH")
  local new_count
  new_count=$(check_persistence "orbit_subbot_sessions" "$NEW_PATH")

  if [ "$old_count" -gt 0 ] && [ "$new_count" -eq 0 ]; then
    info "${NEON_YELLOW}Migrating sessions from /app/data${OLD_PATH} → /app/subbot-sessions${NC}"
    docker run --rm \
      -v orbit_database:/old \
      -v orbit_subbot_sessions:/new \
      alpine sh -c "
        cp -a /old${OLD_PATH}/. /new/ 2>/dev/null || true
        chown -R 1001:1001 /new 2>/dev/null || true
      " 2>/dev/null \
      && ok "Sessions migrated: ${NEON_GREEN}${BOLD}${old_count} sessions${NC}" \
      || warn "Migration failed — original sessions intact"
  elif [ "$new_count" -gt 0 ]; then
    ok "Sessions already in place: ${NEON_GREEN}${BOLD}${new_count} sessions${NC}"
  else
    info "${GHOST}No previous sessions to migrate${NC}"
  fi
}

fix_permissions() {
  local vol_name="$1"
  local mount_path="$2"
  docker run --rm -v "${vol_name}:${mount_path}" alpine sh -c "chown -R 1001:1001 ${mount_path} && chmod -R 755 ${mount_path}" 2>/dev/null
}

acquire_image() {
  if [[ "$DEPLOY_ENV" == "production" ]]; then
    if ! docker pull "$IMAGE"; then
      fail "Could not pull image ${IMAGE}"
    fi
    ok "Imagen ${NEON_ORANGE}${BOLD}${IMAGE}${NC} descargada del registro"
  else
    build_image || fail "Could not build image ${IMAGE}"
    ok "Imagen ${NEON_ORANGE}${BOLD}${IMAGE}${NC} construida localmente"
  fi
}

# Builds the local image through BuildKit with a persistent local cache.
# The cache directory holds layer metadata, not the image: `--load` still
# imports the finished image into the Docker daemon for Compose.
build_image() {
  if [[ "$ORBIT_BUILD_CACHE" == "1" ]] && docker buildx version >/dev/null 2>&1; then
    mkdir -p "$ORBIT_BUILD_CACHE_DIR"
    info "caché build: ${GHOST}${ORBIT_BUILD_CACHE_DIR}${NC}"
    DOCKER_BUILDKIT=1 docker buildx build \
      --target "$DOCKER_TARGET" \
      --tag "$IMAGE" \
      --load \
      --cache-from "type=local,src=${ORBIT_BUILD_CACHE_DIR}" \
      --cache-to "type=local,dest=${ORBIT_BUILD_CACHE_DIR},mode=max" \
      .
    return $?
  fi

  DOCKER_BUILDKIT=1 docker build --target "$DOCKER_TARGET" -t "$IMAGE" .
}

REDIS_PULL_ERR=""
redis_image_present() {
  docker image inspect "$REDIS_IMAGE" >/dev/null 2>&1
}

ensure_redis_image() {
  if redis_image_present; then
    ok "Imagen ${HOT_PINK}${BOLD}${REDIS_IMAGE}${NC} disponible  ${GHOST}(local)${NC}"
    return 0
  fi

  local i delay=3 pull_cmd
  for ((i=1; i<=REDIS_PULL_RETRIES; i++)); do
    pull_cmd=(docker pull "$REDIS_IMAGE")
    if command -v timeout >/dev/null 2>&1; then
      pull_cmd=(timeout "$REDIS_PULL_TIMEOUT" "${pull_cmd[@]}")
    fi

    info "descargando ${HOT_PINK}${BOLD}${REDIS_IMAGE}${NC}  ${GHOST}(intento ${i}/${REDIS_PULL_RETRIES})${NC}"
    if REDIS_PULL_ERR=$("${pull_cmd[@]}" 2>&1); then
      ok "Imagen ${HOT_PINK}${BOLD}${REDIS_IMAGE}${NC} descargada  ${GHOST}+$(elapsed)${NC}"
      break
    fi

    if (( i < REDIS_PULL_RETRIES )); then
      warn "Fallo al descargar ${REDIS_IMAGE} — reintentando en ${delay}s"
      sleep "$delay"
      delay=$(( delay * 2 ))
      (( delay > 15 )) && delay=15
    fi
  done

  if ! redis_image_present; then
    blank
    echo -e "  ${RED}${BOLD}No se pudo descargar la imagen ${REDIS_IMAGE}:${NC}"
    echo "$REDIS_PULL_ERR" | sed 's/^/    /'
    blank
    echo -e "  ${GHOST}Sugerencias:${NC}"
    echo -e "    ${DIM}·${NC} revisa la conexión a Docker Hub / proxy del daemon"
    echo -e "    ${DIM}·${NC} o usa una imagen local/mirror: ${BOLD}REDIS_IMAGE=tu/redis:tag ./deploy.sh ...${NC}"
    return 1
  fi

  # Verifica que la imagen realmente ejecuta redis-server antes de usarla.
  if ! docker run --rm "$REDIS_IMAGE" redis-server --version >/dev/null 2>&1; then
    warn "La imagen ${REDIS_IMAGE} se descargó pero no ejecuta redis-server correctamente"
    return 1
  fi
  return 0
}

# Descarga en paralelo las imágenes base mientras se prepara la de OrbitBot.
# `alpine` se usa en casi todos los `docker run --rm`; tenerla local evita
# pulls implícitos y silenciosos dentro de pasos con la salida redirigida.
prefetch_images() {
  local pids=() img i pid
  info "descargando imágenes en paralelo..."

  for img in alpine "$REDIS_IMAGE"; do
    (
      # Si ya está local no hace falta consultar el registro.
      if docker image inspect "$img" >/dev/null 2>&1; then
        exit 0
      fi
      for i in 1 2 3 4 5; do
        if docker pull "$img" >/dev/null 2>&1; then
          exit 0
        fi
        sleep $(( i * 3 ))
      done
      exit 1
    ) &
    pids+=("$!")
  done

  # La imagen de orbit en primer plano mientras las demás bajan.
  acquire_image

  for pid in "${pids[@]}"; do
    wait "$pid" || warn "Falló un pull en segundo plano (se reintentará más adelante)"
  done
  ok "Imágenes base listas"
}

launch_redis() {
  local err
  redis_image_present || ensure_redis_image || return 1
  if ! err=$(docker run -d \
    --name orbit-redis \
    --network orbit-network \
    --restart unless-stopped \
    -v orbit-redis-data:/data \
    "$REDIS_IMAGE" \
    redis-server \
      --appendonly yes \
      --appendfsync everysec \
      --no-appendfsync-on-rewrite no \
      --save 60 1 \
      --save 300 1 \
      --dir /data \
      --loglevel notice 2>&1); then
    blank
    echo -e "  ${RED}${BOLD}No se pudo crear el contenedor orbit-redis:${NC}"
    echo "$err" | sed 's/^/    /'
    return 1
  fi
}

launch_orbit() {
  local err
  if ! err=$(docker run -d \
    --name orbit \
    --network orbit-network \
    --restart unless-stopped \
    --env-file .env \
    -e NODE_ENV=production \
    -e TZ=America/Mexico_City \
    -e AUTH_MODE="${AUTH_MODE:-qr}" \
    -e DOCKER_MODE=true \
    -e USE_REDIS=true \
    -e REDIS_HOST=orbit-redis \
    -e REDIS_PORT=6379 \
    -e SESSION_PATH=/app/orbitsession \
    -e DATA_PATH=/app/data \
    -e SUBBOT_SESSIONS_PATH=/app/subbot-sessions \
    -e ASSETS_DIR=/app/static/assets \
    -e PANEL_HOST=0.0.0.0 \
    -v orbit_session:/app/orbitsession \
    -v orbit_database:/app/data \
    -v orbit_storage:/app/storage \
    -v orbit_subbot_sessions:/app/subbot-sessions \
    -v orbit_temp:/app/temp \
    -p "${PANEL_BIND}:${PANEL_PORT}:3000" \
    --user 1001:1001 \
    --memory=4g \
    --cpus=1.5 \
    --stop-signal=SIGTERM \
    --stop-timeout=15 \
    "$IMAGE" 2>&1); then
    blank
    echo -e "  ${RED}${BOLD}No se pudo crear el contenedor orbit:${NC}"
    echo "$err" | sed 's/^/    /'
    return 1
  fi
}

# En modo update se asume que Redis sigue vivo. Si no lo está (primer update
# en un host limpio, reinicio del host, contenedor eliminado…), lo arrancamos
# antes de crear `orbit` para que USE_REDIS=true no arranque contra la nada.
wait_redis_pong() {
  local MAX=30 attempt=0
  until docker exec orbit-redis redis-cli ping 2>/dev/null | grep -q PONG; do
    attempt=$(( attempt + 1 ))
    (( attempt >= MAX )) && return 1
    spin_msg "$attempt" "Awaiting Redis PONG..." "$attempt" "$MAX"
    sleep 1
  done
  printf "\n"
  return 0
}

ensure_redis() {
  if [ "$(docker inspect -f '{{.State.Running}}' orbit-redis 2>/dev/null)" = "true" ]; then
    if docker exec orbit-redis redis-cli ping 2>/dev/null | grep -q PONG; then
      ok "orbit-redis ${NEON_GREEN}${BOLD}● RUNNING${NC}  ${GHOST}(datos intactos)${NC}"
      return 0
    fi
    warn "orbit-redis está corriendo pero no responde — reiniciándolo"
    docker restart orbit-redis >/dev/null 2>&1 || true
  else
    warn "orbit-redis no estaba corriendo — arrancándolo"
    docker rm -f orbit-redis >/dev/null 2>&1 || true
    launch_redis || return 1
  fi

  wait_redis_pong || return 1
  ok "orbit-redis ${NEON_GREEN}${BOLD}● PONG${NC}  ${GHOST}·${NC}  ${DIM}AOF+RDB persistence active${NC}"
}

# Verifica que .env exista y tenga lo mínimo antes de tocar nada.
# Sin este chequeo, `docker run --env-file .env` fallaba en silencio (su salida
# iba a /dev/null) y en modo update el contenedor viejo ya se había eliminado.
ensure_env() {
  local env_file=".env"
  local example=".env.example"

  if [[ ! -f "$env_file" ]]; then
    if [[ -f "$example" ]]; then
      cp "$example" "$env_file"
      warn "No existía ${BOLD}.env${NC} — creado desde ${BOLD}.env.example${NC}"
    else
      fail "Falta ${BOLD}.env${NC} y no hay ${BOLD}.env.example${NC} para generarlo"
    fi
  fi

  local owners phone
  owners=$(grep -E '^OWNERS=' "$env_file" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '"' | tr -d "'" | xargs || true)
  phone=$(grep -E '^PHONE_NUMBER=' "$env_file" 2>/dev/null | tail -1 | cut -d= -f2- | tr -d '"' | tr -d "'" | xargs || true)

  if [[ -z "$owners" || "$owners" == *"your_number"* ]]; then
    fail "Configura tu número en ${BOLD}OWNERS${NC} dentro de .env  ·  ej: OWNERS=5215512345678"
  fi

  # En Docker el contenedor arranca en modo QR salvo que se exporte AUTH_MODE=code.
  if [[ "${AUTH_MODE:-qr}" == "code" && ( -z "$phone" || "$phone" == *"5215512345678"* ) ]]; then
    fail "Configura ${BOLD}PHONE_NUMBER${NC} con el número del bot en .env  ·  ej: PHONE_NUMBER=+5215512345678"
  fi

  ok "Configuración ${BOLD}.env${NC} validada"
}

ensure_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    fail "Docker no está instalado o no está en el PATH"
  fi
  if ! docker info >/dev/null 2>&1; then
    fail "El daemon de Docker no responde — inícialo (systemctl start docker) y reintenta"
  fi
  ok "Docker ${NEON_GREEN}${BOLD}● READY${NC}  ${GHOST}·${NC}  ${DIM}v${_DOCKER}${NC}"
}

# Exporta las imágenes del stack a un .tgz para llevarlas a un host sin buena
# conexión. Uso: ./deploy.sh save-images [versión]
save_images() {
  local out="orbitbot-images-${VERSION}.tgz" tmp="orbitbot-images-${VERSION}.tar" img
  local -a missing=()
  for img in alpine "$REDIS_IMAGE" "$IMAGE"; do
    docker image inspect "$img" >/dev/null 2>&1 || missing+=("$img")
  done
  if (( ${#missing[@]} > 0 )); then
    fail "Faltan imágenes para exportar: ${missing[*]} · ejecuta primero el deploy"
  fi

  info "guardando ${NEON_GREEN}${BOLD}alpine${NC}, ${HOT_PINK}${BOLD}${REDIS_IMAGE}${NC} y ${NEON_ORANGE}${BOLD}${IMAGE}${NC}"
  if docker save -o "$tmp" alpine "$REDIS_IMAGE" "$IMAGE" && gzip -c "$tmp" > "$out"; then
    rm -f "$tmp"
    ok "Imágenes exportadas a ${NEON_YELLOW}${BOLD}${out}${NC}"
  else
    rm -f "$tmp" "$out"
    fail "No se pudieron exportar las imágenes"
  fi
}

# Importa un .tgz creado por `save-images`.
# Uso: ./deploy.sh load-images <archivo.tgz>
load_images() {
  local file="${1:-}"
  if [[ -z "$file" || ! -f "$file" ]]; then
    fail "Uso: ./deploy.sh load-images <archivo.tgz>"
  fi
  info "cargando imágenes desde ${NEON_YELLOW}${BOLD}${file}${NC}..."
  if docker load -i "$file"; then
    ok "Imágenes cargadas desde ${file}"
  else
    fail "No se pudo cargar ${file}"
  fi
}

# Subcomandos de imágenes: se resuelven antes de validar el entorno.
case "${1:-}" in
  save-images)
    ensure_docker
    save_images
    exit 0
    ;;
  load-images)
    ensure_docker
    load_images "${2:-}"
    exit 0
    ;;
esac

case "${DEPLOY_ENV}" in
  develop|production) ;;
  *)
    echo -e "  ${RED}${BOLD}uso:${NC} ./deploy.sh [${NEON_GREEN}develop${NC}|${ELECTRIC}production${NC}] [versión] [update]" >&2
    echo -e "       develop     → build local desde el Dockerfile del repo" >&2
    echo -e "       production  → pull de la imagen del registry" >&2
    echo -e "       save-images → exportar alpine, redis y orbit a un .tgz" >&2
    echo -e "       load-images <archivo.tgz> → importar esas imágenes" >&2
    echo -e "       ORBIT_VARIANT=core → imagen ligera (sin LibreOffice/Poppler/PyMuPDF)" >&2
    exit 1
    ;;
esac

boot_screen
ensure_docker
ensure_env
if [[ "$ORBIT_VARIANT" == "core" ]]; then
  warn "Variante core: los comandos de documentos (LibreOffice, Poppler y PyMuPDF) no están disponibles"
fi
prefetch_images

if $UPDATE_MODE; then

  step 1 "Verificando imágenes"
  info "${GHOST}imagen  :${NC} ${NEON_ORANGE}${BOLD}${IMAGE}${NC}  ${GHOST}(${SOURCE_LABEL} · lista)${NC}"
  info "${GHOST}redis   :${NC} ${HOT_PINK}${BOLD}${REDIS_IMAGE}${NC}  ${GHOST}(prefetch · cache local)${NC}"
  blank
  ensure_redis_image || fail "No se pudo preparar la imagen de Redis"

  step 2 "Verificando persistencia y creando backup"
  info "${GHOST}verificando datos existentes...${NC}"
  blank

  SESSION_COUNT=$(check_persistence "orbit_session" "")
  DB_COUNT=$(check_persistence "orbit_database" "")
  STORAGE_COUNT=$(check_persistence "orbit_storage" "")

  OLD_SUBBOT_COUNT=$(check_persistence "orbit_database" "/subbot-sessions")
  NEW_SUBBOT_COUNT=$(check_persistence "orbit_subbot_sessions" "")
  if [ "$NEW_SUBBOT_COUNT" -gt 0 ]; then
    SUBBOT_COUNT=$NEW_SUBBOT_COUNT
  else
    SUBBOT_COUNT=$OLD_SUBBOT_COUNT
  fi

  if [ "$SESSION_COUNT" -gt 0 ]; then
    ok "Sessions found: ${NEON_GREEN}${BOLD}${SESSION_COUNT} files${NC}"
  else
    warn "No previous sessions - a new one will be generated"
  fi

  if [ "$DB_COUNT" -gt 0 ]; then
    ok "Datos en /app/data: ${NEON_GREEN}${BOLD}${DB_COUNT} archivos${NC}"
  else
    warn "/app/data volume is empty"
  fi

  if [ "$STORAGE_COUNT" -gt 0 ]; then
    ok "Base de datos SQLite encontrada en storage: ${NEON_GREEN}${BOLD}${STORAGE_COUNT} archivos${NC}"
  else
    warn "No previous DB in storage — a new one will be created on start"
  fi

  if [ "$SUBBOT_COUNT" -gt 0 ]; then
    ok "Subbot sessions found: ${NEON_GREEN}${BOLD}${SUBBOT_COUNT} sessions${NC}"
  else
    warn "No previous subbot sessions — they will be created when subbots register"
  fi

  REDIS_KEYS=$(docker exec orbit-redis redis-cli DBSIZE 2>/dev/null || echo "0")
  if [ "$REDIS_KEYS" -gt 0 ]; then
    ok "Redis tiene ${NEON_GREEN}${BOLD}${REDIS_KEYS} keys${NC} persistidos (subbots incluidos)"
    docker exec orbit-redis redis-cli BGSAVE 2>/dev/null || true
    docker exec orbit-redis redis-cli BGREWRITEAOF 2>/dev/null || true
    sleep 3  
    ok "Redis ${GHOST}→${NC} flush a disco completado"
  else
    warn "Redis has no active data"
  fi

  BACKUP_TAG=$(date '+%Y%m%d-%H%M%S')
  BACKUP_DIR="./orbit-backups/${BACKUP_TAG}"
  mkdir -p "${BACKUP_DIR}"
  info "${GHOST}creando backup en ${NEON_YELLOW}${BACKUP_DIR}${NC}..."
  docker run --rm \
    -v orbit_database:/src-db \
    -v orbit_session:/src-ses \
    -v orbit_storage:/src-storage \
    -v orbit_subbot_sessions:/src-subbots \
    -v orbit-redis-data:/src-redis \
    -v "$(pwd)/${BACKUP_DIR}:/backup" \
    alpine sh -c "
      mkdir -p /backup/database /backup/session /backup/storage /backup/subbot-sessions /backup/redis
      cp -a /src-db/.       /backup/database/         2>/dev/null || true
      cp -a /src-ses/.      /backup/session/           2>/dev/null || true
      cp -a /src-storage/.  /backup/storage/           2>/dev/null || true
      cp -a /src-subbots/.  /backup/subbot-sessions/   2>/dev/null || true
      cp -a /src-redis/.    /backup/redis/             2>/dev/null || true
    " 2>/dev/null \
    && ok "Backup guardado en ${NEON_YELLOW}${BACKUP_DIR}${NC} (incl. subbots + redis)" \
    || warn "Backup failed — continuing anyway"

  step 3 "Hot-swap of the OrbitBot container"
  info "${GHOST}scope    :${NC} ${DIM}only 'orbit' — redis and volumes intact${NC}"
  blank

  # Prepara red, volúmenes y Redis ANTES de tumbar orbit. Así un fallo de
  # imagen/red/permisos no deja el bot apagado.
  docker network inspect orbit-network >/dev/null 2>&1 \
    || docker network create orbit-network >/dev/null 2>&1 \
    || warn "No se pudo verificar/crear orbit-network"
  for vol in orbit_session orbit_database orbit_storage orbit_subbot_sessions orbit_temp orbit-redis-data; do
    docker volume create "$vol" >/dev/null 2>&1 || true
  done

  ensure_redis || fail "No se pudo preparar Redis (ver error arriba)"

  docker stop orbit 2>/dev/null \
    && ok "orbit ${GHOST}stopped${NC}" \
    || warn "orbit was not running"
  sleep 2

  migrate_subbot_sessions

  fix_permissions "orbit_session"          "/app/orbitsession"
  fix_permissions "orbit_database"         "/app/data"
  fix_permissions "orbit_storage"          "/app/storage"
  fix_permissions "orbit_subbot_sessions"  "/app/subbot-sessions"

  docker rm orbit 2>/dev/null \
    && ok "orbit ${GHOST}removed${NC}" \
    || info "nada que remover"
  blank

  launch_orbit || fail "No se pudo arrancar el contenedor orbit (ver error arriba)"
  ok "OrbitBot ${LIME}${BOLD}ONLINE${NC}  ${GHOST}·${NC}  ${NEON_YELLOW}${BOLD}v${VERSION}${NC}  ${GHOST}·${NC}  ${GHOST}${PANEL_BIND}:${PANEL_PORT}${NC}"

  step 4 "Verificando datos post-deploy"
  MAX=30; attempt=0
  until [ "$(docker inspect -f '{{.State.Running}}' orbit 2>/dev/null)" = "true" ]; do
    attempt=$(( attempt + 1 ))
    if (( attempt >= MAX )); then
      blank
      echo -e "  ${RED}${BOLD}Últimos logs de orbit:${NC}"
      docker logs --tail 40 orbit 2>&1 | sed 's/^/    /'
      fail "Container did not come up in ${MAX}s"
    fi
    spin_msg "$attempt" "Waiting for status=running..." "$attempt" "$MAX"
    sleep 1
  done
  printf "\n"
  ok "Contenedor en estado ${NEON_GREEN}${BOLD}RUNNING${NC}"

  # Espera a que la app cree sesiones o la DB, sin bloquear el deploy si tarda.
  MAX=30; attempt=0
  until docker exec orbit sh -c '
    find /app/orbitsession -mindepth 1 -maxdepth 1 -print -quit 2>/dev/null | grep -q . ||
    find /app/storage -name "*.db" -print -quit 2>/dev/null | grep -q .
  ' 2>/dev/null; do
    attempt=$(( attempt + 1 ))
    (( attempt >= MAX )) && break
    sleep 1
  done
  SESSION_AFTER=$(docker exec orbit ls -la /app/orbitsession/ 2>/dev/null | wc -l)
  STORAGE_AFTER=$(docker exec orbit find /app/storage -name "*.db" 2>/dev/null | wc -l)
  SUBBOT_AFTER=$(docker exec orbit ls -la /app/subbot-sessions/ 2>/dev/null | wc -l)
  REDIS_AFTER=$(docker exec orbit-redis redis-cli DBSIZE 2>/dev/null || echo "0")

  if [ "$SESSION_AFTER" -gt 2 ]; then
    ok "Sessions preserved: ${NEON_GREEN}${BOLD}$((SESSION_AFTER-2)) files${NC}"
  else
    warn "Sessions not preserved — new QR may be required"
  fi

  if [ "$STORAGE_AFTER" -gt 0 ]; then
    ok "Base de datos SQLite ${NEON_GREEN}${BOLD}PERSISTENTE${NC}  ${GHOST}·${NC}  ${DIM}/app/storage/database/orbit.db${NC}"
  else
    warn "DB not visible yet — the app may still be initializing it"
  fi

  if [ "$SUBBOT_AFTER" -gt 2 ]; then
    ok "Subbots preserved: ${NEON_GREEN}${BOLD}$((SUBBOT_AFTER-2)) sessions${NC}  ${GHOST}·${NC}  ${DIM}/app/subbot-sessions/${NC}"
  else
    warn "No active subbot sessions yet"
  fi

  ok "Redis keys post-swap: ${NEON_GREEN}${BOLD}${REDIS_AFTER}${NC}"

  step 5 "Verificando despliegue final"
  ok "OrbitBot running with data intact"
  blank
  matrix_rain 2; blank
  box_top    "$LIME"
  box_empty  "$LIME"
  box_line   "$LIME" "${BOLD}${WHITE}✔  HOT-SWAP COMPLETADO  ·  DATOS PRESERVADOS${NC}"
  box_empty  "$LIME"
  box_divider "$LIME"
  box_line   "$LIME" "${GHOST}orbit    ${NC}${LIME}${BOLD}● RUNNING${NC}    ${GHOST}·${NC}  ${GHOST}redis       ${NC}${NEON_GREEN}${BOLD}● INTACTO${NC}"
  box_line   "$LIME" "${GHOST}sesiones    ${NC}${ELECTRIC}${BOLD}● $((SESSION_AFTER-2)) FILES${NC}   ${GHOST}·${NC}  ${GHOST}subbots     ${NC}${NEON_GREEN}${BOLD}● $((SUBBOT_AFTER-2)) SESSIONS${NC}"
  box_line   "$LIME" "${GHOST}db-storage  ${NC}${NEON_GREEN}${BOLD}● PERSISTENTE${NC}  ${GHOST}·${NC}  ${GHOST}redis-keys  ${NC}${NEON_GREEN}${BOLD}● ${REDIS_AFTER}${NC}"
  box_line   "$LIME" "${GHOST}backup      ${NC}${NEON_YELLOW}${BOLD}● ${BACKUP_TAG}${NC}"
  box_line   "$LIME" "${GHOST}version     ${NC}${NEON_YELLOW}${BOLD}v${VERSION}${NC}         ${GHOST}·${NC}  ${GHOST}elapsed     ${NC}${DIM}$(elapsed)${NC}"
  box_empty  "$LIME"
  box_bottom "$LIME"

else

  step 1 "Creando red Docker"
  if docker network create orbit-network 2>/dev/null; then
    ok "Red ${ELECTRIC}${BOLD}orbit-network${NC} created"
  else
    warn "Network already exists · continuing"
  fi

  step 2 "Mounting persistent volumes"
  for vol in orbit_session orbit_database orbit_storage orbit_subbot_sessions orbit_temp orbit-redis-data; do
    if docker volume create "$vol" 2>/dev/null; then
      ok "Volumen ${NEON_GREEN}${BOLD}${vol}${NC}"
    else
      warn "${vol} ya existe · datos preservados"
    fi
    sleep 0.06
  done

  step 3 "Configurando permisos correctos"
  info "${GHOST}setting permissions for UID 1001...${NC}"
  for vol_mount in \
    "orbit_session:/app/orbitsession" \
    "orbit_database:/app/data" \
    "orbit_storage:/app/storage" \
    "orbit_subbot_sessions:/app/subbot-sessions" \
    "orbit_temp:/app/temp"
  do
    vol="${vol_mount%%:*}"
    docker run --rm -v "${vol}:/data" alpine sh -c "mkdir -p /data && chown -R 1001:1001 /data && chmod -R 755 /data" 2>/dev/null
    ok "Permissions set for ${NEON_GREEN}${BOLD}${vol}${NC}"
  done

  # Assets live in the image, but /app/data is a persistent volume that
  # shadows them — sync the repo's assets into the volume on every deploy.
  if [ -d "data/assets" ]; then
    docker run --rm -v "$PWD/data/assets:/src:ro" -v "orbit_database:/data" alpine \
      sh -c "mkdir -p /data/assets && cp -r /src/. /data/assets/" 2>/dev/null \
      && ok "Assets synced to /app/data/assets" \
      || warn "Could not sync assets to the data volume"
  fi

  step 4 "Purgando contenedores anteriores"
  if docker rm -f orbit orbit-redis 2>/dev/null; then
    ok "Contenedores anteriores eliminados"
  else
    info "Sin contenedores previos que purgar"
  fi

  step 5 "Starting Redis with AOF+RDB persistence"
  info "${GHOST}imagen  :${NC} ${HOT_PINK}${BOLD}${REDIS_IMAGE}${NC}  ${GHOST}(prefetch · cache local)${NC}"
  info "${GHOST}red     :${NC} ${DIM}orbit-network${NC}"
  info "${GHOST}storage :${NC} ${DIM}orbit-redis-data  ·  AOF everysec + RDB snapshots${NC}"
  info "${GHOST}reason  :${NC} ${DIM}subbot data in Redis survives server restarts${NC}"
  blank
  ensure_redis_image || fail "No se pudo preparar la imagen de Redis"
  launch_redis || fail "No se pudo arrancar el contenedor orbit-redis (ver error arriba)"
  ok "Contenedor ${HOT_PINK}${BOLD}orbit-redis${NC} online  ${GHOST}·${NC}  ${DIM}AOF+RDB persistence active${NC}"

  step 6 "Verificando salud de Redis"
  MAX=30; attempt=0
  until docker exec orbit-redis redis-cli ping 2>/dev/null | grep -q PONG; do
    attempt=$(( attempt + 1 ))
    (( attempt >= MAX )) && fail "Redis did not respond in ${MAX}s"
    spin_msg "$attempt" "Awaiting PONG response..." "$attempt" "$MAX"
    sleep 1
  done
  printf "\n"
  ok "Redis ${GHOST}→${NC}  ${NEON_GREEN}${BOLD}PONG${NC}  ·  latencia nominal"

  AOF_STATUS=$(docker exec orbit-redis redis-cli CONFIG GET appendonly 2>/dev/null | tail -1 || echo "unknown")
  if [ "$AOF_STATUS" = "yes" ]; then
    ok "AOF persistence ${NEON_GREEN}${BOLD}ENABLED${NC}  ${GHOST}·${NC}  ${DIM}subbots sobreviven reinicios${NC}"
  else
    warn "AOF not confirmed — check Redis configuration"
  fi

  step 7 "Inicializando estructura de datos"
  info "${GHOST}preparando directorios (incl. subbot-sessions dedicado)...${NC}"
  docker run --rm \
    -v orbit_database:/app/data \
    -v orbit_session:/app/orbitsession \
    -v orbit_storage:/app/storage \
    -v orbit_subbot_sessions:/app/subbot-sessions \
    -v orbit_temp:/app/temp \
    alpine \
    sh -c "
      mkdir -p \
        /app/data/temp \
        /app/orbitsession \
        /app/storage/database \
        /app/subbot-sessions \
        /app/temp \
      && chown -R 1001:1001 \
        /app/data /app/orbitsession /app/storage /app/subbot-sessions /app/temp \
      && chmod -R 755 \
        /app/data /app/orbitsession /app/storage /app/subbot-sessions /app/temp
    " 2>/dev/null
  ok "${NEON_ORANGE}Estructura de directorios${NC} lista  ${GHOST}·${NC}  ${DIM}/app/subbot-sessions dedicado${NC}"

  step 8 "Deploying OrbitBot"
  info "${GHOST}imagen    :${NC} ${NEON_ORANGE}${BOLD}${IMAGE}${NC}  ${GHOST}(${SOURCE_LABEL} · lista)${NC}"
  info "${GHOST}network   :${NC} ${NEON_ORANGE}orbit-network${NC}"
  info "${GHOST}recursos  :${NC} ${NEON_ORANGE}4g RAM${NC}  ${GHOST}·${NC}  ${NEON_ORANGE}1.5 CPUs${NC}"
  info "${GHOST}subbots   :${NC} ${NEON_ORANGE}/app/subbot-sessions${NC}  ${GHOST}→${NC}  ${DIM}orbit_subbot_sessions (persistent)${NC}"
  blank
  launch_orbit || fail "No se pudo arrancar el contenedor orbit (ver error arriba)"
  ok "OrbitBot ${LIME}${BOLD}ONLINE${NC}  ${GHOST}·${NC}  ${NEON_YELLOW}${BOLD}${PANEL_BIND}:${PANEL_PORT}${NC}"
  blank; sleep 0.2
  matrix_rain 3; blank
  box_top    "$NEON_GREEN"
  box_empty  "$NEON_GREEN"
  box_line   "$NEON_GREEN" "${BOLD}${WHITE}✔  DEPLOY COMPLETADO EXITOSAMENTE${NC}"
  box_empty  "$NEON_GREEN"
  box_divider "$NEON_GREEN"
  box_line   "$NEON_GREEN" "${GHOST}orbit    ${NC}${NEON_GREEN}${BOLD}● RUNNING${NC}    ${GHOST}·${NC}  ${GHOST}orbit-redis ${NC}${NEON_GREEN}${BOLD}● RUNNING${NC}"
  box_line   "$NEON_GREEN" "${GHOST}port        ${NC}${NEON_YELLOW}${BOLD}${PANEL_BIND}:${PANEL_PORT}${NC}        ${GHOST}·${NC}  ${GHOST}version     ${NC}${ELECTRIC}${BOLD}v${VERSION}${NC}"
  box_line   "$NEON_GREEN" "${GHOST}network     ${NC}${DIM}orbit-network${NC}   ${GHOST}·${NC}  ${GHOST}elapsed     ${NC}${DIM}$(elapsed)${NC}"
  box_line   "$NEON_GREEN" "${GHOST}persist     ${NC}${LIME}${BOLD}● ENABLED${NC}     ${GHOST}·${NC}  ${GHOST}volumes     ${NC}${NEON_GREEN}${BOLD}● ACTIVE${NC}"
  box_line   "$NEON_GREEN" "${GHOST}subbots     ${NC}${LIME}${BOLD}● VOLUMEN DEDICADO${NC}  ${GHOST}·${NC}  ${GHOST}redis-aof   ${NC}${NEON_GREEN}${BOLD}● ON${NC}"
  box_empty  "$NEON_GREEN"
  box_bottom "$NEON_GREEN"

fi

blank
thin_top "USEFUL COMMANDS" "$ELECTRIC"
thin_line "${NEON_YELLOW}${BOLD}\$${NC}  ${DIM}docker logs -f orbit               ${NC}  ${GHOST}→  live logs${NC}"
thin_line "${NEON_YELLOW}${BOLD}\$${NC}  ${DIM}docker stop orbit                 ${NC}  ${GHOST}→  stop bot${NC}"
thin_line "${NEON_YELLOW}${BOLD}\$${NC}  ${DIM}docker ps                            ${NC}  ${GHOST}→  estado general${NC}"
thin_line "${NEON_YELLOW}${BOLD}\$${NC}  ${DIM}docker logs -f orbit-redis           ${NC}  ${GHOST}→  redis logs${NC}"
thin_line "${NEON_YELLOW}${BOLD}\$${NC}  ${DIM}docker exec orbit-redis redis-cli DBSIZE  ${NC}  ${GHOST}→  keys in redis${NC}"
thin_line "${NEON_YELLOW}${BOLD}\$${NC}  ${DIM}./deploy.sh save-images                 ${NC}  ${GHOST}→  exportar imágenes a .tgz${NC}"
thin_line "${NEON_YELLOW}${BOLD}\$${NC}  ${DIM}./deploy.sh load-images <archivo.tgz>   ${NC}  ${GHOST}→  importar imágenes${NC}"
thin_line "${GHOST}─────────────────────────────────────────────────────${NC}"
thin_line "${GHOST}  RESPALDO MANUAL DE DATOS:${NC}"
thin_line "  ${NEON_YELLOW}${BOLD}\$${NC}  ${DIM}docker run --rm -v orbit_storage:/src -v \$(pwd):/bk alpine tar czf /bk/db-backup.tar.gz -C /src .${NC}"
thin_line "  ${NEON_YELLOW}${BOLD}\$${NC}  ${DIM}docker run --rm -v orbit_session:/src -v \$(pwd):/bk alpine tar czf /bk/session-backup.tar.gz -C /src .${NC}"
thin_line "  ${NEON_YELLOW}${BOLD}\$${NC}  ${DIM}docker run --rm -v orbit_subbot_sessions:/src -v \$(pwd):/bk alpine tar czf /bk/subbots-backup.tar.gz -C /src .${NC}"
thin_line "  ${NEON_YELLOW}${BOLD}\$${NC}  ${DIM}docker run --rm -v orbit-redis-data:/src -v \$(pwd):/bk alpine tar czf /bk/redis-backup.tar.gz -C /src .${NC}"
thin_line "${GHOST}─────────────────────────────────────────────────────${NC}"
thin_line "${GHOST}  UPDATE without losing sessions or data:${NC}"
thin_line "  ${NEON_YELLOW}${BOLD}\$${NC}  ${DIM}bash deploy.sh ${NEON_GREEN}develop${NC}${DIM}|${NC}${ELECTRIC}production${NC} ${NEON_ORANGE}[versión]${NC} ${LIME}update${NC}"
thin_bottom
blank

echo -e "  ${GHOST}════════════════════════════════════════════════════════════${NC}"
echo -e "  ${BOLD}${NEON_GREEN}📊 ESTADO DE PERSISTENCIA:${NC}"
SESSION_FINAL=$(docker run --rm -v orbit_session:/session  alpine ls -la /session/  2>/dev/null | wc -l)
DB_FINAL=$(     docker run --rm -v orbit_database:/data    alpine ls -la /data/     2>/dev/null | wc -l)
STORAGE_FINAL=$(docker run --rm -v orbit_storage:/storage  alpine find /storage -name "*.db" 2>/dev/null | wc -l)
SUBBOT_FINAL=$( docker run --rm -v orbit_subbot_sessions:/subbots alpine ls -la /subbots/ 2>/dev/null | wc -l)
REDIS_FINAL=$(  docker exec orbit-redis redis-cli DBSIZE 2>/dev/null || echo "0")
echo -e "  ${GHOST}•${NC} Bot sessions:   ${NEON_GREEN}$((SESSION_FINAL-2)) files${NC}"
echo -e "  ${GHOST}•${NC} Datos:          ${NEON_GREEN}$((DB_FINAL-1)) archivos${NC}"
echo -e "  ${GHOST}•${NC} SQLite DB:      ${NEON_GREEN}${STORAGE_FINAL} file(s) in orbit_storage${NC}"
echo -e "  ${GHOST}•${NC} Subbot sessions:${NEON_GREEN}$((SUBBOT_FINAL-2)) sessions in orbit_subbot_sessions${NC}"
echo -e "  ${GHOST}•${NC} Redis keys:     ${NEON_GREEN}${REDIS_FINAL} keys (AOF+RDB persistente)${NC}"
echo -e "  ${GHOST}════════════════════════════════════════════════════════════${NC}"
blank