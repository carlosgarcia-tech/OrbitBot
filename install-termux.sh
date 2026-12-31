#!/bin/bash

#
#          OrbitBot - Termux Installation Script
#                Optimized for Android/Termux
#
# Owner & Developer: Carlos G (@carlosgarcia-tech)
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
#   bash install-termux.sh --no-anim      # Disable animations (NO_COLOR=1 disables colors)
#   bash install-termux.sh --help         # Show help
#

set -euo pipefail

# "Milky Way" palette (256 colors): only calm blues, greens and reds.
# NO_COLOR=1 turns colors off.
if [ -t 1 ] && [ -z "${NO_COLOR:-}" ]; then
    BLUE=$'\033[38;5;32m'      # deep sky blue (titles, info)
    TEAL=$'\033[38;5;37m'      # blue-green (name fade)
    GREEN=$'\033[38;5;35m'     # emerald (success)
    RED=$'\033[38;5;131m'      # brick red (warnings, galaxy core)
    DIM=$'\033[38;5;60m'       # night blue (dust, rules)
    NC=$'\033[0m'
    BOLD=$'\033[1m'
else
    BLUE="" TEAL="" GREEN="" RED="" DIM="" NC="" BOLD=""
fi

DEVELOPER="Carlos G (@carlosgarcia-tech)"
ANIMATE=true
STEP_PID=""
STEP_NUMBER=0
STEP_TOTAL=4

# Installation options and runtime state
INSTALL_MODE="full"
SKIP_NPM=false
NO_INPUT=false
CONFIGURE_ONLY=false
RECONFIGURE=false
INTERACTIVE=true
ASK_FAILED=false
REPLY_VALUE=""
TERMUX_PACKAGE_LISTS_UPDATED=false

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
    echo -e "  ${BLUE}·${NC} $1"
    _log_line "INFO" "$1"
}

success() {
    echo -e "  ${GREEN}✓${NC} $1"
    _log_line "SUCCESS" "$1"
}

warn() {
    echo -e "  ${RED}!${NC} $1"
    _log_line "WARN" "$1"
}

error() {
    echo -e "  ${BOLD}${RED}✗${NC} $1"
    _log_line "ERROR" "$1"
}

# Terminal width, capped so rules look right on phones and wide screens.
rule_width() {
    local cols
    # stty ships with Termux; tput needs ncurses-utils, so it is only a fallback.
    cols="$({ stty size < /dev/tty | cut -d' ' -f2; } 2>/dev/null || true)"
    [[ "$cols" =~ ^[1-9][0-9]*$ ]] || cols="$(tput cols 2>/dev/null || echo 40)"
    [[ "$cols" =~ ^[0-9]+$ ]] || cols=40
    [ "$cols" -le 56 ] || cols=56
    printf '%s' "$cols"
}

rule() {
    local line
    printf -v line '%*s' "$(rule_width)" ''
    echo -e "${DIM}${line// /─}${NC}"
}

header() {
    echo ""
    echo -e "${GREEN}✦${NC} ${BOLD}${BLUE}$1${NC}"
    rule
}

# Header for the main install stages, with a progress counter.
stage() {
    STEP_NUMBER=$((STEP_NUMBER + 1))
    header "[$STEP_NUMBER/$STEP_TOTAL] $1"
}

# ---------------------------------------------------------------------------
# Animations
# ---------------------------------------------------------------------------

# Animations need a real terminal that is wide enough for the galaxy.
can_animate() {
    [ "$ANIMATE" = "true" ] && [ -t 1 ] && [ "${TERM:-dumb}" != "dumb" ] &&
        [ "$(rule_width)" -ge 36 ]
}

# Night sky animation frames. Each letter is a kind of star, painted by
# paint_stars: R/M galaxy core, G inner arm, B outer arm, T bright star,
# D dust, S far star, C/K shooting star. The wide sky holds three galaxies,
# the slim one (narrow screens) holds two.
SKY_WIDE=(
'                                                C
                                    DBBBTB
S     S S                     S S TT        G
                  BTBBBB         BD   GMRRRMG    B
             GTGT  D  D BBBBBB D  D   G       DTB
 SD        GT              D BTTBS       BBBBBD  S
 BD       GG  MMMMMMMGGD      DBBT  T       T
 BBD      TT MMRRRRRMM GG       BB
 BBB       DTGMMMMMMM  GT       DB
  BBBBD              DGTD       D     BGGGBBBBTD
T   DTTTBBBDDD   DGGTG         DB   DG MMMGD   BB
       DD DBBBTBBD              BB    GMMM GD   B
    S                       S    DBTBTBGGGT'
'                                            C K
                                       D       B
S     S SD                    S S  TT      GD   B
     BD                          BBD  GMRRRMG   BB
   BBD       D GTGGGGGGTBBBD      B   DG      BT
 SBTD      DTG           D BBBT  S T             S
 BBB       GD MMMMMMMG       TBBB   T       T
 BBBB      T MMRRRRRMMDG     DTBBB
  BBBBD      GMMMMMMM  G       BBB
   DBBBB D           GG       DBBT      GGBBBD
T       BBBBGGTGTGGG D       DBBBB   G MMMG   BBD
                            DB  DBT   GMMM G   BB
    S                    D  S       BTBGGD    DT'
'                                            K K
                                        C K   TB
     S S BBDD                S S    TG     G   BB
     BBB                          BB   MRRRM   BB
   BBBDD         GGGGGGTDD        BB   G     GB
S BTBB       GGD        DGBBBD     TB           S
 DBBBD      G MMMMMMM      DBTBD   T       T
  DBBBD     TMMRRRRRMMGD     BTBD
    BBB       MMMMMMM T       BBBD    D
     DBBBGD         TGD      BBBBTBD      DD
         D BGGTGTG D        DBBBDBD  D MMM   DBD
                           BBB   DTD   MMM D   B
   S                  D BB S          D       BT'
'                                         BT
                                        K K  BTD
     T S BBBBBDD             T S    CGK   GD   B
     DBBTB                         BB  MRRRM  TB
    DBBBD          D  D           DB    G   GGD
S   BBTD      GG D   DDGGGBD        BB          S
   DBBBD    GGMMMMMMM    DGBB      S    BB S
   DBBBD    TMMRRRRRMMG     BBT
     DBBG     MMMMMMMGT     BBBD      BBD
        BGGGD    DDTTD      BBBD  BB
            DD            DTBBDD BB   GMMM   G
                        DBTBBD     G   MMMG   TB
   S               D TBTBB S                 BB'
'                                        BBT
                                            BB
    T S  D BBBBBBT DD D DD  T S     KDKTD G   BD
       DTBBT D                  C KDB  MRRRM  T
     DBBBBD                        DB   GDDGG
     DTBD      GGGGDGGGGGD           BB
     BBBD    GMMMMMMM   DGGB      S     BBB
      BG     MMRRRRRMM    DGBD
      DBGGD   MMMMMMMG     BBB        BBBTB
         DGGGGGDGGGT      DTBD     BB
                        DBBTBD    BG  GMMM  GG
                     D BBBT        GG  MMMG  GT
  S       D  DDDDBTBBTBT DS                 BBD'
'                                        BB
                                   DD      BB
    T S    DD BBBTTBBBBBBB  T S       DTGGD  GB
          BTBBBD             B  K K  G MRRRM G
       DBBB                 C KD    BG  DGGGD
       BBT     DGGGGGGG               BB      D
      DBG    DMMMMMMM  DGG        S      BB
      DGG    MMRRRRRMM   DGG
        DGGD  MMMMMMM     TBD         DDBTB
           DGGGGGGG      GBT       DBB         D
                       DBBB        GD DMMM DG
     BDDD          DBBBBBD          G  MMMD DG
  S      BBBTBBBBBTBB D   S      D         TB'
'
                                   BB     TB
   T S         D  TBBBBBBB T S         TGG  DG
            BBBBTBD    DTTBBKBK      G MRRRM G
         DBTGD          C K  DTB     GD  GGG
        BTGD     DDGDD                DBB    DBT
       DGG    MMMMMMM  GGD                       S
        GG   MMRRRRRMM  DGG
          GG  MMMMMMM    TT             D D
  D           DG D      GGB         DBB      D B
   BB                DTBBD          G  MMM G
     BBBBBBD D   BTBBBB             DG MMM  G
 S       BBBTBBBB  D             BD       TT     S'
'
                                   BBBBBTBTD
   S S                D    S S    T     D   GD
             D BTBBTBBBBTTBBBD   B    DMRRRMDD   B
          DTGGT         KDKBBBTB      G   D     B
          GG        C K      D TB      DBBBBBBBT
 D      DGG   MMMMMMM GGD      D T               T
         GT  MMRRRRRMM DGG
 BD       DGT MMMMMMM   TT       D
  BBDD                DTGD           DBG    DBTB
   BBTTTDD         DTGTBD           G  MMMDG    B
     DBBBBBBBBTBBBTBDD          B    G MMM  G
 S           D                   BBTD    GT      S'
'
                                    DBBBTB
  S S                     S S     TT        G
                  BTBBBB         BD   GMRRRMG    B
  S          GTGT  D  D BBBBBB D  D   G       DTB
  D        GT       K K    D BTTB        BBBBBD
TBD       GG  MMCMKMMGGD      DBBT              T
 BBD      TT MMRRRRRMM GG       BB
 BBB       DTGMMMMMMM  GT       DB
  BBBBD              DGTD       D     BGGGBBBBTD
    DTTTBBBDDD   DGGTG         DB   DG MMMGD   BB
       DD DBBBTBBD              BB    GMMM GD   B
S       S                       SDBTBTBGGGT     S'
'
                                       D       B
  S S    D                S S      TT      GD   B
     BD                          BBD  GMRRRMG   BB
  SBBD       D GTGGGGGGTBBBD      B   DG      BT
  BTD      DTG           D BBBT    T
TBBB       GD MMKMKMMG       TBBB               T
 BBBB      TCMKRRRRRMMDG     DTBBB
  BBBBD      GMMMMMMM  G       BBB
   DBBBB D           GG       DBBT      GGBBBD
        BBBBGGTGTGGG D       DBBBB   G MMMG   BBD
                            DB  DBT   GMMM G   BB
S       S                D      S   BTBGGD    DTS'
'
                                              TB
 S S     BBDD              S     S  TG     G   BBS
     BBB                          BB   MRRRM   BB
 S BBBDD         GGGGGGTDD       SBB   G     GB  S
  BTBB       GGD        DGBBBD     TB
 DBBBD      G MMMMMMM      DBTBD       T       T
  DBBBD     KMKRRRRRMMGD     BTBD
    BBB C K   MMMMMMM T       BBBD    D
     DBBBGD         TGD      BBBBTBD      DD
         D BGGTGTG D        DBBBDBD  D MMM   DBD
                           BBB   DTD   MMM D   B
       S              D BB     S      D       BT'
'                                         BT
                                             BTD
 T S     BBBBBDD           S     T   GG   GD   B T
     DBBTB                         BB  MRRRM  TB
 S  DBBBD          D  D          SDB    G   GGD  S
    BBTD      GG D   DDGGGBD        BB
   DBBBD    GGMMMMMMM    DGBB          SBB     S
   DBBBDK K TMMRRRRRMMG     BBT
    CDKBG     MMMMMMMGT     BBBD      BBD
        BGGGD    DDTTD      BBBD  BB
            DD            DTBBDD BB   GMMM   G
                        DBTBBD     G   MMMG   TB
       S           D TBTBB     S             BB'
'                                        BBT
                                            BB
T S     TD BBBBBBT DD D DDS     T    DGTD G   BD
       DTBBT D                     DB  MRRRM  T
S    DBBBBD                     S  DB   GDDGG
     DTBD      GGGGDGGGGGD           BB
     BBBD    GMMMMMMM   DGGB          S BBB   S
      BG     MMRRRRRMM    DGBD
    K KBGGD   MMMMMMMG     BBB        BBBTB
C K      DGGGGGDGGGT      DTBD     BB
  S                     DBBTBD    BG  GMMM  GG
                     D BBBT        GG  MMMG  GT
      S   D  DDDDBTBBTBT D    S             BBD'
'                                        BB
                                   DD      BB
T S     T  DD BBBTTBBBBBBBS     T     DTGGD  GB
          BTBBBD             B       G MRRRM G
S      DBBB                    DS   BG  DGGGD
       BBT     DGGGGGGG               BB      D
      DBG    DMMMMMMM  DGG            S  BB   S
      DGG    MMRRRRRMM   DGG
        DGGD  MMMMMMM     TBD         DDBTB
K K        DGGGGGGG      GBT       DBB         D
  S                    DBBB        GD DMMM DG
     BDDD          DBBBBBD          G  MMMD DG
      S  BBBTBBBBBTBB D       S  D         TB'
'
                                   BB     TB
 S     T       D  TBBBBBBB     T S     TGG  DG   S
            BBBBTBD    DTTBBBB       G MRRRM G
         DBTGD               DTB     GD  GGG
        BTGD     DDGDD            S   DBB    DBT
       DGG    MMMMMMM  GGD           S       S
        GG   MMRRRRRMM  DGG
          GG  MMMMMMM    TT             D D
  D           DG D      GGB         DBB      D B
 S BB                DTBBD          G  MMM G     S
     BBBBBBD D   BTBBBB             DG MMM  G
     S   BBBTBBBB  D         S   BD       TT'
'
                                   BBBBBTBTD
 S     S              D        S ST     D   GD   S
             D BTBBTBBBBTTBBBD   B    DMRRRMDD   B
          DTGGT          DDBBBTB      G   D     B
          GG                 D TB S    DBBBBBBBT
 D      DGG   MMMMMMM GGD      D T   T       T
         GT  MMRRRRRMM DGG
 BD       DGT MMMMMMM   TT       D
  BBDD                DTGD           DBG    DBTB
 T BBTTTDD         DTGTBD           G  MMMDG    BT
     DBBBBBBBBTBBBTBDD          B    G MMM  G
     S       D               S   BBTD    GT'
)

SKY_SLIM=(
'                                  C
                          TBTGTD
S                     S BD  TMM G
           BBBBBBBBBBBDDD  G MMG   B
 BD     DGG          TTBB   DGGBBB
 D      G  MMMMMG      DBB       S
BT      G MMRRRMM G      BB T
 BBD     DTMMMMM  G      D
 DBBBBD         TGD      B
   D TBBBTBBBBBB
T                       T       T'
'                               C K
                           BTGT   D
S                     S BB  TMM D  T
   B        D BBBBBDD   B    MMG  BB
 BB       GG      DDBTTDD    GGBBD
 BT     GG MMMMM      BBBD       S
BTB     GGMMRRRMMGG    DBBB T
 DBBB      MMMMM GG    DBB
  DDBBB        GTD      BB
       DBTBBBD         T
T                       T       T'
'                               DK K
                            CDK  DB
     ST D            S S BD  MMD  BT
   BTD                  BB   MM  DB
 DBTD     DGTD  D GBB    BD   DD
SBTT     G MMMMM     BBBD       S
  BB     GMMRRRMMG     BB  T       T
  DBBBD    MMMMM G    DBBB
    D BTGD    GG       BBD
                      TT
                  DDB  T       T'
'                             D B
                             K K BB
     TTTB            T S CGK MMG  B
    TBBD                 B  GMM  G
  DTBT     DTGGGGGGB     BB
S  TTD    GMMMMM   DGBD     B   S
   BBD    MMRRRMMD    BB   S       S
    DBG    MMMMMG    DBB
      DTGGTTGTGD     BTB
                   DBTT
                  BBB  S       S'
'                            TBBB
                          K K   DB
    T  TBTTB D      D C K GD MMG G
     BBBD                DG GMM  G
    BTT      GGGGGD       B
    TBD   GMMMMM   GGD      BTBB
    BG    MMRRRMM   DTB           S
     DGT   MMMMMG   DBBD
         GTTGTD     BBT
                   BBT
      D      D BBTBB  S       S'
'                            TBBD
                                BD
    T   DTTBBBBBBBTBB SK K G MMD G
       BBB         C K D  G  MM T
     TTB     D DD         DB
     BG   DMMMMM  GG         TBB
     GT   MMRRRMM   GT            S
      DTG  MMMMM    GBD
            D      TBB
   D             BBBD
      BBBBBBBBBBBTD   S       S'
'                             D
                         B     BB
   T S     DBBBBBBTBBS     G MM DD
       DBBBDD       KDKB  D  MM T
       BG       C K     D  BB    DBS
     DGT   MMMMM TGD           D
      TT  MMRRRMM  GG            S
        GG MMMMM   TGD
 BD               GT
   BT           BBBD
     SBBBBBBBBBD     S       S'
'
                         BT    B
   S S       DDD D DDS     D MM G
         DBBBBD DKBKBBBB   G MM
       DGG   C K       BB   BD   BBS
      DTD  MMMMMGTD     DB
B      T  MMRRRMM  G      B      T
 BD      GTMMMMM  DTD
 BBBD            GG
   BTTBBB   DBBBB
     TDD   DDD       T       T'
'
                          TBTGTD
  S S                   BD  TMM G
           BBBBBBBBBBBDDD  G MMG   B
 BD     DGG   K K    TTBB   DGGBBB
 D      G CMKMMMG      DBB
BT      G MMRRRMM G      BB     T
 BBD     DTMMMMM  G      D
 DBBBBD         TGD      B
   D TBBBTBBBBBB
    T                       T'
'
                           BTGT   D
  S S                   BB  TMM D  T
   B        D BBBBBDD   B    MMG  BB
 BB       GG      DDBTTDD    GGBBD
 BT     GG KMKMM      BBBD
BTB    CGKMMRRRMMGG    DBBB     T
 DBBB      MMMMM GG    DBB
  DDBBB        GTD      BB
       DBTBBBD         T
    T                       T'
'                               D
                             D   DB
 S S  T D                BD  MMD  BT
   BTD                  BB   MM  DB
 DBTD     DGTD  D GBB    BD   DD
 BTT    KGKMMMMM     BBBD
  BBC K  GMMRRRMMG     BB      T
  DBBBD    MMMMM G    DBBB
    D BTGD    GG       BBD
                      TT
   T              DDB      T       T'
'                             D B
                                 BB
 T S  TTB                DG  MMG  B
    TBBD                 B  GMM  G
  DTBT     DTGGGGGGB     BB
   TTD    GMMMMM   DGBD     B
   BBK K  MMRRRMMD    BB       S
 C KDBG    MMMMMG    DBB
      DTGGTTGTGD     BTB
                   DBTT
   S              BBB      S       S'
'                            TBBB
                                DB
T S    TBTTB D      D     GD MMG G
     BBBD                DG GMM  G
S   BTT      GGGGGD       B
    TBD   GMMMMM   GGD     SBTBB   S
    BG    MMRRRMM   DTB       S
  K KDGT   MMMMMG   DBBD
K        GTTGTD     BBT
                   BBT
  S   D      D BBTBB      S       S'
'                            TBBD
                                BD
T S     DTTBBBBBBBTBB      G MMD G
       BBB             D  G  MM T
S    TTB     D DD         DB
     BG   DMMMMM  GG       S TBB   S
     GT   MMRRRMM   GT        S
 K    DTG  MMMMM    GBD
            D      TBB
   D             BBBD
  S   BBBBBBBBBBBTD       S       S'
'                             D
                         B     BB
 S         DBBBBBBTBB  T   G MM DD
       DBBBDD       DDBB  D  MM T
       BG               D  BB    DB
     DGT   MMMMM TGD      S    D  S
      TT  MMRRRMM  GG        S
        GG MMMMM   TGD
 BD               GT
   BT           BBBD
 S    BBBBBBBBBD         S       S'
'
                         BT    B
 S           DDD D DD  S   D MM G
         DBBBBD DDBBBBBB   G MM
       DGG             BB   BD   BB
      DTD  MMMMMGTD     DBS       S
B      T  MMRRRMM  G      B  T
 BD      GTMMMMM  DTD
 BBBD            GG
   BTTBBB   DBBBB
 T    DD   DDD           T       T'
)

# Developer name: boxed logo for wide screens, small letters for narrow ones.
NAME_WIDTH=51
NAME_LOGO=(
"   _______       ______ __________________      _____ "
"   __  __ \_________  /____(_)_  /___  __ )_______  /_ "
"   _  / / /_  ___/_  __ \_  /_  __/_  __  |  __ \  __/ "
"   / /_/ /_  /   _  /_/ /  / / /_ _  /_/ // /_/ / /_  "
"   \____/ /_/    /_.___//_/  \__/ /_____/ \____/\__/  "
)
NAME_SMALL=(
"_______       ______ __________________      _____ "
"__  __ \_________  /____(_)_  /___  __ )_______  /_ "
"_  / / /_  ___/_  __ \_  /_  __/_  __  |  __ \  __/ "
"/ /_/ /_  /   _  /_/ /  / / /_ _  /_/ // /_/ / /_  "
"\____/ /_/    /_.___//_/  \__/ /_____/ \____/\__/  "
)


# Colors the star letters of one frame. The placeholders are uppercase so they
# never collide with the characters inside an ANSI color code.
paint_stars() {
    local frame="$1"
    frame="${frame//R/${RED}●}"
    frame="${frame//M/${RED}✶}"
    frame="${frame//G/${GREEN}✦}"
    frame="${frame//B/${BLUE}•}"
    frame="${frame//T/${BOLD}${BLUE}✧${NC}}"
    frame="${frame//D/${DIM}∙}"
    frame="${frame//S/${DIM}·}"
    frame="${frame//C/${BOLD}${RED}✹${NC}}"
    frame="${frame//K/${RED}∙}"
    printf '%s%s\n' "$frame" "$NC"
}

# Animates the night sky for the given number of frames (still when disabled).
play_galaxy() {
    local total="$1" tick height
    local -a sky painted
    if [ "$(rule_width)" -ge 50 ]; then
        sky=("${SKY_WIDE[@]}")
    else
        sky=("${SKY_SLIM[@]}")
    fi
    for tick in "${!sky[@]}"; do
        painted[tick]="$(paint_stars "${sky[tick]}")"
    done
    if ! can_animate; then
        printf '%s\n' "${painted[0]}"
        return 0
    fi
    height="${sky[0]//[!$'\n']/}"
    height=$((${#height} + 1))
    printf '\033[?25l'
    for ((tick = 0; tick < total; tick++)); do
        [ "$tick" -eq 0 ] || printf '\033[%sA\033[J' "$height"
        printf '%s\n' "${painted[tick % ${#painted[@]}]}"
        sleep 0.1
    done
    printf '\033[?25h'
}

# Prints the developer name row by row with a blue to green fade, picking the
# largest version that fits the terminal.
show_name() {
    local row rows cols
    local -a art
    cols="$(rule_width)"
    if [ "$cols" -ge "$NAME_WIDTH" ]; then
        art=("${NAME_LOGO[@]}")
    elif [ "$cols" -ge 38 ]; then
        art=("${NAME_SMALL[@]}")
    else
        art=("CARLOS GARCIA")
    fi
    rows=${#art[@]}
    local -a fade=("$BLUE" "$TEAL" "$GREEN")
    for row in "${!art[@]}"; do
        printf '%s%s%s\n' "${fade[row * 3 / rows]}" "${art[row]}" "$NC"
        ! can_animate || sleep 0.06
    done
}

# Prints a line letter by letter.
type_line() {
    local color="$1" text="$2" index
    if ! can_animate; then
        echo -e "  ${color}${text}${NC}"
        return 0
    fi
    printf '  %s' "$color"
    for ((index = 0; index < ${#text}; index++)); do
        printf '%s' "${text:index:1}"
        sleep 0.015
    done
    printf '%s\n' "$NC"
}

show_banner() {
    ! can_animate || printf '\033[2J\033[H'
    echo ""
    play_galaxy 48
    echo ""
    type_line "${BOLD}${BLUE}" "𝓞𝓡𝓑𝓘𝓣 𝓑𝓞𝓣   v$BOT_VERSION"
    echo ""
    show_name
    type_line "$GREEN" "Owner & Developer"
    type_line "$DIM" "@carlosgarcia-tech"
}

# Spinner shown while process $1 is alive, with the elapsed time.
spin_while() {
    local pid="$1" label="$2" tick=0 start=$SECONDS
    local -a frames=("✦   " "∙✦  " "·∙✦ " " ·∙✦" "  ·∙" "   ·")
    printf '\033[?25l'
    while kill -0 "$pid" 2>/dev/null; do
        printf '\r\033[K  %s%s%s %s %s%ss%s' "$BLUE" "${frames[tick % 6]}" "$NC" \
            "$label" "$DIM" "$((SECONDS - start))" "$NC"
        tick=$((tick + 1))
        sleep 0.12
    done
    printf '\r\033[K\033[?25h'
}

# Runs a command quietly: its output goes to the log while a spinner is shown.
# Returns the command's exit status.
run_step() {
    local label="$1" status=0
    shift
    _log_line "RUN" "$label: $*"
    if ! can_animate; then
        echo -e "  ${DIM}… ${label}${NC}"
        "$@" >> "$LOG_FILE" 2>&1 < /dev/null || status=$?
        return "$status"
    fi
    # Job control gives the command its own process group, so that Ctrl+C can
    # stop it together with all of its children.
    set -m
    "$@" >> "$LOG_FILE" 2>&1 < /dev/null &
    STEP_PID=$!
    set +m
    spin_while "$STEP_PID" "$label"
    wait "$STEP_PID" || status=$?
    STEP_PID=""
    return "$status"
}

# Shows the end of the log, so a quiet step still explains why it failed.
show_log_tail() {
    echo -e "${DIM}"
    tail -n 12 "$LOG_FILE" 2>/dev/null || true
    echo -e "${NC}"
}

# Stops any running step and restores the cursor.
cleanup() {
    if [ -n "$STEP_PID" ]; then
        kill -TERM -- "-$STEP_PID" 2>/dev/null || true
        STEP_PID=""
    fi
    [ ! -t 1 ] || printf '\033[?25h'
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
Owner & Developer: $DEVELOPER

${BOLD}Usage:${NC}
    bash install-termux.sh [OPTIONS]

${BOLD}Options:${NC}
    --full             Full install (default)
    --minimal          Minimal install (for devices with limited resources)
    --skip-npm         Do not install npm dependencies (use existing ones)
    --configure-only   Only create/update .env and directories (no packages)
    --reconfigure      Recreate .env; the previous file is backed up first
    --no-input         Non-interactive: write a .env template without prompts
    --no-anim          Disable animations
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
# Owner & Developer of OrbitBot: $DEVELOPER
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
    stage "Checking environment"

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

# Returns success when a Termux package is already installed. Uses dpkg-query
# when available and falls back to `pkg list-installed`.
termux_package_installed() {
    local package_name="$1"
    local status=""
    if command -v dpkg-query >/dev/null 2>&1; then
        status="$(dpkg-query -W -f='${Status}' "$package_name" 2>/dev/null || true)"
        [ "$status" = "install ok installed" ]
        return
    fi
    if command -v pkg >/dev/null 2>&1; then
        if pkg list-installed 2>/dev/null | awk -v target="$package_name" '
            {
                installed_package=$1
                sub(/\/.*/, "", installed_package)
                if (installed_package == target) {
                    found=1
                }
            }
            END { exit(found ? 0 : 1) }
        '; then
            return 0
        fi
    fi
    return 1
}

# Installs only the Termux packages that are missing. Skips `pkg update` and
# `pkg install` entirely when everything is already present.
install_missing_termux_packages() {
    local label="$1"
    shift
    local package_name
    local -a missing_packages=()

    for package_name in "$@"; do
        if ! termux_package_installed "$package_name"; then
            missing_packages+=("$package_name")
        fi
    done

    if [ "${#missing_packages[@]}" -eq 0 ]; then
        success "$label: all packages already installed - skipping"
        return 0
    fi

    log "Missing $label: ${missing_packages[*]}"
    if [ "$TERMUX_PACKAGE_LISTS_UPDATED" != "true" ]; then
        if run_step "Updating package lists" pkg update -y; then
            TERMUX_PACKAGE_LISTS_UPDATED=true
        else
            warn "pkg update failed; trying to continue with the existing package lists"
        fi
    fi

    if ! run_step "Installing missing $label" pkg install -y "${missing_packages[@]}"; then
        return 1
    fi
    success "$label: installed ${missing_packages[*]}"
}

# Returns success when a Python module is importable.
python_module_available() {
    local module="$1"
    local python_bin
    for python_bin in python3 python; do
        if command -v "$python_bin" >/dev/null 2>&1; then
            if "$python_bin" -c 'import importlib.util, sys; sys.exit(0 if importlib.util.find_spec(sys.argv[1]) else 1)' "$module" >/dev/null 2>&1; then
                return 0
            fi
        fi
    done
    return 1
}

# Installs a Python package with pip, falling back to `python -m pip`.
install_pip_package() {
    if command -v pip >/dev/null 2>&1; then
        if pip install --disable-pip-version-check "$@"; then
            return 0
        fi
    fi
    if command -v python >/dev/null 2>&1; then
        if python -m pip install --disable-pip-version-check "$@"; then
            return 0
        fi
    fi
    return 1
}

# Installs Termux packages, System tools, Python extras and verifies binaries.
install_system_deps() {
    stage "System dependencies"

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

    if ! install_missing_termux_packages "base packages" "${base_packages[@]}"; then
        error "Could not install base dependencies"
        show_log_tail
        error "Try changing the Termux mirror with: termux-change-repo"
        error "Then run this script again."
        exit 1
    fi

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
    if python_module_available yt_dlp || command -v yt-dlp >/dev/null 2>&1; then
        success "yt-dlp already installed - skipping"
    elif run_step "Installing yt-dlp" install_pip_package yt-dlp; then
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
    if ! install_missing_termux_packages "build tools" "${build_packages[@]}"; then
        warn "Build tools could not be installed; prebuilt native binaries will be used when available"
    fi
}

# Installs the Python helpers used by the document conversion commands.
install_document_tools() {
    if python_module_available fitz || python_module_available pymupdf; then
        success "PyMuPDF already installed - skipping"
    elif run_step "Installing PyMuPDF (can be slow)" install_pip_package pymupdf; then
        success "PyMuPDF installed (PDF conversion enabled)"
    else
        warn "PyMuPDF could not be installed - PDF conversion disabled"
        warn "The rest of the bot works fine without this feature"
    fi

    if python_module_available pdf2docx; then
        success "pdf2docx already installed - skipping"
    elif run_step "Installing pdf2docx" install_pip_package pdf2docx; then
        success "pdf2docx installed (pdf -> docx)"
    else
        warn "pdf2docx could not be installed - pdf->docx disabled"
    fi

    if python_module_available pptx; then
        success "python-pptx already installed - skipping"
    elif run_step "Installing python-pptx" install_pip_package python-pptx; then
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

# Returns success when node_modules matches the lockfile and has every required
# package on disk. Optional platform packages and peers (sharp) are ignored.
node_modules_complete() {
    [ -d "node_modules" ] || return 1
    [ -f "node_modules/.package-lock.json" ] || return 1

    if ! node -e '
        const fs = require("fs");
        if (fs.existsSync("package-lock.json")) {
            const lock = JSON.parse(fs.readFileSync("package-lock.json", "utf8"));
            for (const [name, entry] of Object.entries(lock.packages || {})) {
                if (!name || !name.startsWith("node_modules/")) continue;
                if (entry.optional || entry.peer || entry.inBundle || entry.link) continue;
                if (!fs.existsSync(name) || !fs.existsSync(name + "/package.json")) process.exit(1);
            }
        } else {
            const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
            const deps = Object.assign({}, pkg.dependencies, pkg.devDependencies, pkg.optionalDependencies);
            for (const name of Object.keys(deps)) {
                if (!fs.existsSync("node_modules/" + name + "/package.json")) process.exit(1);
            }
        }
    ' >> "$LOG_FILE" 2>&1; then
        return 1
    fi

    if ! npm ls --depth=0 --omit=peer >/dev/null 2>&1; then
        return 1
    fi
    return 0
}

# Installs npm dependencies, honouring the Termux constraints:
# - keep package-lock.json (npm ci needs it for platform binaries)
# - --omit=peer so npm never tries to build sharp (no Android build)
# - keep optional dependencies (canvas/resvg ship their binaries there)
# Existing complete installs are left untouched; partial ones are repaired in
# place with `npm install` instead of deleting node_modules.
install_nodejs_deps() {
    stage "Node.js dependencies"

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

    if node_modules_complete; then
        success "npm dependencies already installed - skipping download"
        return 0
    fi

    # vite is a peer of vitest and stays in devDependencies so tests work on
    # Termux; do not add --no-optional (canvas/resvg ship as optional deps).
    local -a npm_flags=(--omit=peer --prefer-offline)
    local -a npm_command
    local install_label="Installing npm packages (several minutes)"

    if [ -d "node_modules" ]; then
        warn "node_modules is incomplete; installing only the missing packages..."
        npm_command=(npm install "${npm_flags[@]}")
        install_label="Installing missing npm packages"
    elif [ -f "package-lock.json" ]; then
        npm_command=(npm ci "${npm_flags[@]}")
    else
        npm_command=(npm install "${npm_flags[@]}")
    fi

    if [ "$INSTALL_MODE" = "minimal" ]; then
        log "Minimal mode: skipping install scripts"
        npm_command+=(--ignore-scripts)
    fi

    if ! run_step "$install_label" "${npm_command[@]}"; then
        warn "npm failed; retrying with lifecycle scripts disabled"
        if ! run_step "Retrying npm install" npm install --omit=peer --ignore-scripts --prefer-offline; then
            error "npm install failed even with --ignore-scripts"
            show_log_tail
            warn "Full log: $LOG_FILE"
            exit 1
        fi
    fi
    success "npm packages installed"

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
    if run_step "Checking native modules" npm rebuild; then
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
    if ! run_step "Applying whatsapp-rust-bridge patch" npm run postinstall; then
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
    stage "Configuring OrbitBot"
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
    header "Verifying installation"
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
    echo ""
    play_galaxy 32
    type_line "${BOLD}${GREEN}" "𝓞𝓡𝓑𝓘𝓣 𝓑𝓞𝓣 is ready for liftoff!"
    type_line "$BLUE" "Developed by"
    show_name
    type_line "$DIM" "@carlosgarcia-tech"

    header "Next steps"
    cat << EOF
  ${BLUE}1.${NC} Review your settings
     nano .env
  ${BLUE}2.${NC} Start the bot
     npm run code   ${DIM}# pairing code (recommended)${NC}
     npm run qr     ${DIM}# QR code${NC}
     npm start      ${DIM}# interactive menu${NC}
  ${BLUE}3.${NC} In WhatsApp: Linked devices >
     Link a device > Link with phone number
  ${BLUE}4.${NC} In your group, send ${BOLD}.orbit-on${NC}
     The bot must be a group admin.
EOF

    header "Keep it running 24/7"
    cat << EOF
  termux-wake-lock   ${DIM}# after each boot${NC}
  npm install -g pm2
  pm2 start npm --name orbit -- start
  pm2 save
  ${DIM}Also disable battery optimization for Termux.${NC}
EOF

    header "Help"
    cat << EOF
  Logs:        pm2 logs orbit
  Reconfigure: bash install-termux.sh
               --configure-only --reconfigure
  Reinstall:   rm -rf node_modules &&
               npm ci --omit=peer && npm run postinstall
  Old Node:    pkg upgrade nodejs
  Installer log:
  $LOG_FILE
  ${DIM}docx/ppt -> pdf is not available on Termux.${NC}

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
    STEP_TOTAL=1
    show_banner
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
            --no-anim)
                ANIMATE=false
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
    trap cleanup EXIT
    trap 'exit 130' INT TERM

    if [ "$CONFIGURE_ONLY" = "true" ]; then
        run_configure_only
        return 0
    fi

    if [ "$NO_INPUT" = "true" ] || [ ! -t 0 ]; then
        INTERACTIVE=false
    fi

    show_banner
    header "Termux installation"
    echo -e "${BOLD}Install mode:${NC} ${BLUE}$INSTALL_MODE${NC}"
    if [ "$INTERACTIVE" = "true" ]; then
        echo -e "${BOLD}Configuration:${NC} ${BLUE}interactive (.env will be created)${NC}"
    else
        echo -e "${BOLD}Configuration:${NC} ${RED}non-interactive template${NC}"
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
