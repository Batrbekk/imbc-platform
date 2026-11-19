#!/usr/bin/env bash
# Шаги развёртывания IMBC на dev-VM — общая реализация для конвейера и deploy.sh.
# Выполняется от root: через `az vm run-command invoke` (GitHub Actions) или `sudo` (deploy.sh).
#
#   vm-deploy.sh pipeline <sha> <репозиторий> <хост>
#       скачать архив коммита <sha> публичного репозитория (анонимно) и синхронизировать
#       каталог приложения с удалением
#   vm-deploy.sh local <пользователь> <каталог загрузки> <хост> <sha> <SSH allowlist> <ADMIN_ALLOWED_IPS>
#       применить исходники, загруженные deploy.sh в <каталог загрузки>/src (без удаления)
#   vm-deploy.sh preview <sha> <репозиторий>
#       только показать, что синхронизация конвейера для <sha> удалит и изменит; без Compose,
#       журнала и изменений каталога приложения (deploy.sh preview <sha>)
#   vm-deploy.sh verified-preview <sha> <sha256>
#   vm-deploy.sh verified-audit <sha> <sha256> <serving-sha> <tree-sha256> [--inherited-lock]
#   vm-deploy.sh verified <sha> <sha256> <хост> [--inherited-lock]
#       сверенный архив /var/lib/imbc-release-gates/<sha>.tar.gz без GitHub;
#       preview не обращается к Compose, verified сохраняет штатный gate файлового перехода.
#       audit сверяет удаления с прежним Git tree, сохраняя в закрытом файле только пути.
#       --inherited-lock требует уже удерживаемого оператором эксклюзивного flock на FD 9.
#
# Далее одинаково: блокировка flock, readonly проверка файлового cutover, проверка серверной .env,
# синхронизация, Compose build/up
# с compose.yaml + compose.azure.yaml, reload Caddy, sync-realm.py, готовность HTTPS/API,
# проверка закрытых маршрутов. Полный журнал — /var/log/imbc-deploy/ (только root, последние 20).
# Последняя строка вывода: IMBC_DEPLOY_RESULT=ok revision=<sha> | IMBC_DEPLOY_RESULT=failed step=<шаг>
# (в режиме preview — IMBC_PREVIEW_RESULT=…). .synced-revision — какой коммит синхронизирован;
# .deployed-revision (конвейер) или .deployed-source-commit (deploy.sh) пишутся только после успеха.
# Аргументы недоверенные: они проверяются до использования и никогда не выводятся.

# run-command может запустить скрипт через sh: переходим в bash до bash-синтаксиса.
if [ -z "${BASH_VERSION:-}" ]; then exec /bin/bash "$0" "$@"; fi

set -euo pipefail
umask 022
exec </dev/null

EXPECTED_REPOSITORY='Batrbekk/imbc-platform'
PIPELINE_APP_USER='imbc'
KEEP_LOGS=20
SAFE_PATH='/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin'
COMPOSE_FILES=(-f compose.yaml -f compose.azure.yaml)
# Единственное определение параметров и правил синхронизации: им пользуются sync и preview.
SYNC_OPTIONS=(-rlp --checksum)
# Те же правила, что у upload_code в deploy.sh: серверные .env*, секреты, данные и маркеры
# не передаются и при синхронизации с удалением не удаляются; .env.example передаются.
SYNC_FILTERS=(
  --include=.env.example
  --exclude=node_modules --exclude=.next --exclude=dist --exclude=dist_keycloak --exclude=.turbo
  --exclude=coverage --exclude=__pycache__ --exclude=.git --exclude='.env*'
  --exclude=.deployed-source-commit --exclude=.deployed-revision --exclude=.synced-revision
  --exclude='*.pem' --exclude='*.key' --exclude='*.log' --exclude='*.tsbuildinfo'
)

MODE=''
REVISION=''
ARCHIVE_DIGEST=''
SERVING_REVISION=''
SERVING_TREE_DIGEST=''
AUDIT_HELPER=''
OPS_SCRIPT=''
INHERITED_LOCK=false
VERIFIED_ENV_DIGEST=''
REPOSITORY=''
HOST=''
APP_USER=''
STAGE=''
SSH_ALLOW=''
ADMIN_OVERRIDE=''
CLEAN_STAGE=false
PROTECTED_STAGE=false
CURRENT_STEP='arguments'
RESULT_PREFIX='IMBC_DEPLOY_RESULT'
FINISHED=false
LOG_FILE=''
SUMMARY_FD=''
TEST_ROOT="${IMBC_DEPLOY_ROOT:-}"

# Краткая сводка: в журнал и в возвращаемый вывод. Аргументы сюда не попадают.
say() {
  if [[ -n "$SUMMARY_FD" ]]; then printf '%s\n' "$*" >&3; fi
  printf '%s\n' "$*"
}
die() { say "Ошибка: $*"; exit 1; }

# Короткие команды с безопасными сообщениями: их вывод нужен и в сводке (последние 20 строк).
reported() {
  local output status=0
  output="$("$@" 2>&1)" || status=$?
  if [[ -n "$output" ]]; then
    printf '%s\n' "$output"
    [[ -z "$SUMMARY_FD" ]] || tail -n 20 <<< "$output" | sed 's/^/  /' >&3
  fi
  return "$status"
}

on_exit() {
  local rc=$? result
  set +e
  cleanup_stage
  if [[ $rc -eq 0 && "$FINISHED" == true ]]; then
    say "Завершено; журнал на VM: ${LOG_FILE:-не ведётся}"
    result="$RESULT_PREFIX=ok revision=$REVISION"
  else
    [[ $rc -ne 0 ]] || rc=1
    say "Остановлено на шаге $CURRENT_STEP; журнал на VM: ${LOG_FILE:-не ведётся}"
    result="$RESULT_PREFIX=failed step=$CURRENT_STEP"
  fi
  prune_logs
  say "$result"
  exit "$rc"
}
trap on_exit EXIT

is_root() { [[ "$(id -u)" -eq 0 ]]; }

# Файлы приложения пишет пользователь приложения, как раньше при загрузке по SSH.
as_app() {
  local -a command=("$@")
  if is_root; then command=(runuser -u "$APP_USER" -- "${command[@]}"); fi
  if adopting_deploy_lock; then without_extra_fds "${command[@]}"; else "${command[@]}"; fi
}

valid_sha() { [[ "$1" =~ ^[0-9a-f]{40}$ ]]; }
valid_host() { [[ ${#1} -le 253 && "$1" =~ ^[A-Za-z0-9][A-Za-z0-9.-]*$ ]]; }
valid_networks() { [[ "$1" =~ ^[0-9A-Fa-f:./]+(\ [0-9A-Fa-f:./]+)*$ ]]; }

parse_args() {
  MODE="${1:-}"
  case "$MODE" in
    pipeline)
      # Только публичный репозиторий: токенов скрипт не принимает, архив скачивается анонимно.
      [[ $# -eq 4 ]] || die 'Ожидаются аргументы: pipeline <sha> <репозиторий> <хост>'
      valid_sha "$2" || die 'Некорректный SHA коммита: нужны 40 шестнадцатеричных символов'
      [[ "$3" == "$EXPECTED_REPOSITORY" ]] || die "Разрешён только репозиторий $EXPECTED_REPOSITORY"
      valid_host "$4" || die 'Некорректное DNS-имя стенда'
      REVISION="$2"; REPOSITORY="$3"; HOST="$4"
      APP_USER="$PIPELINE_APP_USER" ;;
    preview)
      RESULT_PREFIX='IMBC_PREVIEW_RESULT'
      [[ $# -eq 3 ]] || die 'Ожидаются аргументы: preview <sha> <репозиторий>'
      valid_sha "$2" || die 'Некорректный SHA коммита: нужны 40 шестнадцатеричных символов'
      [[ "$3" == "$EXPECTED_REPOSITORY" ]] || die "Разрешён только репозиторий $EXPECTED_REPOSITORY"
      REVISION="$2"; REPOSITORY="$3"
      APP_USER="$PIPELINE_APP_USER" ;;
    verified|verified-preview|verified-audit)
      if [[ "$MODE" == verified-preview ]]; then
        RESULT_PREFIX='IMBC_PREVIEW_RESULT'
        [[ $# -eq 3 ]] || die 'Ожидаются аргументы: verified-preview <sha> <sha256>'
      elif [[ "$MODE" == verified-audit ]]; then
        RESULT_PREFIX='IMBC_AUDIT_RESULT'
        [[ $# -eq 5 || ( $# -eq 6 && "$6" == --inherited-lock ) ]] \
          || die 'Ожидаются аргументы: verified-audit <sha> <sha256> <serving-sha> <tree-sha256> [--inherited-lock]'
        if [[ $# -eq 6 ]]; then INHERITED_LOCK=true; fi
        valid_sha "$4" && [[ "$5" =~ ^[0-9a-f]{64}$ ]] || die 'Некорректная привязка к прежнему Git tree'
        [[ "$2" != "$4" ]] || die 'Нужны разные ревизии текущей версии и кандидата'
        SERVING_REVISION="$4"; SERVING_TREE_DIGEST="$5"
      else
        [[ $# -eq 4 || ( $# -eq 5 && "$5" == --inherited-lock ) ]] \
          || die 'Ожидаются аргументы: verified <sha> <sha256> <хост> [--inherited-lock]'
        if [[ $# -eq 5 ]]; then INHERITED_LOCK=true; fi
        valid_host "$4" || die 'Некорректное DNS-имя стенда'
        HOST="$4"
      fi
      valid_sha "$2" || die 'Некорректный SHA коммита'
      [[ "$3" =~ ^[0-9a-f]{64}$ ]] || die 'Некорректный SHA-256 архива'
      REVISION="$2"; ARCHIVE_DIGEST="$3"; APP_USER="$PIPELINE_APP_USER" ;;
    local)
      [[ $# -eq 7 ]] || die 'Ожидаются аргументы: local <пользователь> <каталог> <хост> <sha> <SSH allowlist> <ADMIN_ALLOWED_IPS>'
      [[ "$2" =~ ^[a-z_][a-z0-9_-]{0,31}$ && "$2" != root ]] || die 'Недопустимый пользователь приложения'
      valid_host "$4" || die 'Некорректное DNS-имя стенда'
      valid_sha "$5" || die 'Некорректный SHA исходного коммита'
      valid_networks "$6" || die 'Некорректный SSH allowlist'
      [[ -z "$7" ]] || valid_networks "$7" || die 'Некорректный ADMIN_ALLOWED_IPS'
      APP_USER="$2"; STAGE="$3"; HOST="$4"; REVISION="$5"; SSH_ALLOW="$6"; ADMIN_OVERRIDE="$7" ;;
    *) die 'Режим: pipeline, local, preview, verified, verified-preview или verified-audit' ;;
  esac
}

init_paths() {
  if [[ -n "$TEST_ROOT" ]]; then
    # Самопроверка без root: пути внутри временного каталога, заглушки — в $IMBC_DEPLOY_ROOT/bin.
    ! is_root || die 'IMBC_DEPLOY_ROOT допускается только в самопроверке без root'
    [[ "$TEST_ROOT" == /* && -d "$TEST_ROOT" ]] || die 'IMBC_DEPLOY_ROOT должен быть существующим абсолютным путём'
    PIPELINE_APP_USER="$(id -un)"
    PATH="$TEST_ROOT/bin:$SAFE_PATH"
  else
    is_root || die 'Скрипт выполняется от root: через sudo или az vm run-command'
    PATH="$SAFE_PATH"
    : "${HOME:=/root}"
    export HOME
  fi
  export PATH
}

set_paths() {
  APP_HOME="$TEST_ROOT/home/$APP_USER"
  APP_DIR="$APP_HOME/imbc-platform"
  LOG_DIR="$TEST_ROOT/var/log/imbc-deploy"
  LOCK_FILE="$TEST_ROOT/run/imbc-deploy.lock"
  RELEASE_GATES="$TEST_ROOT/var/lib/imbc-release-gates"
  RELEASE_SOURCE="$TEST_ROOT/var/lib/imbc-release-source"
  if [[ -n "$TEST_ROOT" ]]; then
    [[ "$APP_USER" == "$(id -un)" ]] || die 'В самопроверке пользователь приложения — текущий пользователь'
  fi
}

open_log() {
  if is_root; then
    [[ ! -L "$LOG_DIR" ]] || die "$LOG_DIR не должен быть ссылкой"
    install -d -m 0700 -o root -g root "$LOG_DIR"
  else
    mkdir -p "$LOG_DIR"
    chmod 0700 "$LOG_DIR"
  fi
  LOG_FILE="$LOG_DIR/deploy-$(date -u +%Y%m%dT%H%M%SZ)-$MODE-${REVISION:0:12}-$$.log"
  (umask 077; set -o noclobber; : > "$LOG_FILE")
  if [[ "$MODE" == pipeline || "$MODE" == verified ]]; then
    # run-command возвращает только хвост вывода: подробности — в журнал, наружу — сводка.
    exec 3>&1 >>"$LOG_FILE" 2>&1
    SUMMARY_FD=3
  else
    exec > >(tee -a "$LOG_FILE") 2>&1
  fi
  say "IMBC: развёртывание ($MODE), коммит $REVISION, журнал $LOG_FILE"
}

prune_logs() {
  [[ -n "$LOG_FILE" && -d "$LOG_DIR" ]] || return 0
  find "$LOG_DIR" -maxdepth 1 -type f -name 'deploy-*.log' | sort -r | tail -n +$((KEEP_LOGS + 1)) | xargs -r rm -f --
}

step() {
  CURRENT_STEP="$1"; shift
  local started=$SECONDS
  say "▶ $CURRENT_STEP"
  "$@"
  say "  готово за $((SECONDS - started)) с"
}

acquire_lock() {
  exec 9>>"$LOCK_FILE"
  is_root && chmod 0600 "$LOCK_FILE"
  flock -n 9 || die 'На VM уже выполняется другое развёртывание'
}

preflight() {
  local command
  local -a commands=(rsync python3 curl flock tar find)
  is_preview || commands+=(docker pgrep)
  [[ "$MODE" != verified ]] || commands+=(awk sha256sum)
  for command in "${commands[@]}"; do
    command -v "$command" >/dev/null || die "На VM не найдена команда $command"
  done
  if is_root; then
    command -v runuser >/dev/null || die 'На VM не найдена команда runuser'
    id -u "$APP_USER" >/dev/null 2>&1 || die "Пользователь $APP_USER не существует"
  fi
  is_preview || docker_on_vm compose version >/dev/null || die 'Docker Compose недоступен'
  if [[ "$MODE" == verified ]]; then
    docker_on_vm buildx inspect default 2>/dev/null | awk '
      $1 == "Driver:" { drivers++; if ($2 == "docker") local_driver++ }
      $1 == "Endpoint:" { endpoints++; if ($2 == "default" || $2 == "unix:///run/docker.sock") local_endpoint++ }
      END { exit !(drivers == 1 && local_driver == 1 && endpoints == 1 && local_endpoint == 1) }
    ' || die 'Не подтверждён один локальный Buildx builder default'
  fi
  # Только загружаемый архив GitHub использует встроенный tarfile extraction filter.
  if [[ "$MODE" == pipeline || "$MODE" == preview ]]; then
    python3 -c 'import sys, tarfile; sys.exit(0 if hasattr(tarfile, "data_filter") else 1)' \
      || die 'Python 3 на VM не поддерживает безопасную распаковку tarfile (data_filter)'
  fi
  [[ -d "$APP_HOME" && ! -L "$APP_HOME" ]] || die "Нет домашнего каталога $APP_HOME"
  if [[ "$MODE" != local ]]; then
    [[ -d "$APP_DIR" ]] || die "Нет $APP_DIR: первое развёртывание выполняется ./infrastructure/azure/deploy.sh up"
  else
    as_app mkdir -p "$APP_DIR"
  fi
  [[ ! -L "$APP_DIR" && "$(stat -c %U "$APP_DIR")" == "$APP_USER" ]] || die "$APP_DIR должен быть каталогом пользователя $APP_USER"
}

is_preview() { [[ "$MODE" == preview || "$MODE" == verified-preview || "$MODE" == verified-audit ]]; }

adopting_deploy_lock() { [[ "$MODE" == verified && "$INHERITED_LOCK" == true ]]; }

without_extra_fds() {
  # An alias can be any inherited descriptor, not just 9. Do not pass any beyond stdio.
  python3 -I -c 'import subprocess, sys; sys.exit(subprocess.call(sys.argv[1:], close_fds=True))' "$@"
}

audit_rsync() {
  local -a command=(env LC_ALL=C rsync "$@")
  if is_root; then command=(runuser -u "$APP_USER" -- "${command[@]}"); fi
  without_extra_fds "${command[@]}"
}

verified_lock_paths() {
  python3 -I - "$OPS_SCRIPT" "$LOCK_FILE" "$INHERITED_LOCK" "$MODE" <<'PY'
import os, re, stat, sys
from pathlib import Path

try:
    script = Path(sys.argv[1]).absolute()
    lock = Path(sys.argv[2])
    checked_files = [script, lock]
    if sys.argv[4] == 'verified-audit':
        checked_files.append(script.with_name('audit-release-deletions.py'))
    uid = os.geteuid()
    if uid == 0:
        parts = script.parts
        if (len(parts) != 7 or parts[:3] != ('/', 'opt', 'imbc-ops')
                or not re.fullmatch('[0-9a-f]{40}', parts[3])
                or parts[4:] != ('infrastructure', 'azure', 'vm-deploy.sh')):
            raise ValueError
        for path in (*checked_files, *script.parents, *lock.parents):
            meta = path.lstat()
            if path.resolve(strict=True) != path or meta.st_uid != 0 or meta.st_mode & 0o022:
                raise ValueError
    for path in checked_files:
        meta = path.lstat()
        if not stat.S_ISREG(meta.st_mode) or meta.st_nlink != 1:
            raise ValueError
    lock_meta = lock.lstat()
    if lock_meta.st_uid != uid or stat.S_IMODE(lock_meta.st_mode) != 0o600:
        raise ValueError
    if sys.argv[3] == 'true':
        # fdinfo reports locks for this open file description, including after fork/exec.
        # An unlocked FD or a lock owned by a separate open FD must never pass.
        if not os.path.samestat(lock_meta, os.fstat(9)):
            raise ValueError
        entries = [line.split() for line in Path('/proc/self/fdinfo/9').read_text('ascii').splitlines()
                   if line.startswith('lock:')]
        if len(entries) != 1 or len(entries[0]) != 9:
            raise ValueError
        entry = entries[0]
        major, minor, inode = entry[6].split(':')
        if (entry[2:5] != ['FLOCK', 'ADVISORY', 'WRITE'] or entry[7:] != ['0', 'EOF']
                or (int(major, 16), int(minor, 16), int(inode)) !=
                   (os.major(lock_meta.st_dev), os.minor(lock_meta.st_dev), lock_meta.st_ino)):
            raise ValueError
    if sys.argv[4] == 'verified-audit':
        print(checked_files[-1])
except (OSError, ValueError):
    raise SystemExit('Не подтверждены защищённые пути скрипта и блокировки')
PY
}

check_deploy_lock() {
  if adopting_deploy_lock; then
    verified_lock_paths || die 'Не подтверждена унаследованная эксклюзивная блокировка выкладки'
  fi
}

prepare_deletion_audit() {
  local rsync_version
  rsync_version="$(audit_rsync --version 2>/dev/null)" || die 'Не подтверждена версия rsync'
  [[ "${rsync_version%%$'\n'*}" == 'rsync  version '* ]] || die 'Для сверки нужен GNU rsync'
  AUDIT_HELPER="$(verified_lock_paths)" || die 'Сверка удалений не начата'
  if [[ "$INHERITED_LOCK" == false ]]; then
    # Normal preview never creates, writes or changes the mode of the deployment lock.
    exec 9<"$LOCK_FILE"
    flock -s -n 9 || die 'На VM уже выполняется другое развёртывание'
  fi
  python3 -I "$AUDIT_HELPER" marker "$APP_DIR" "$SERVING_REVISION" 2>/dev/null \
    || die 'Не подтверждена работающая ревизия'
}

cleanup_stage() {
  if [[ "$CLEAN_STAGE" == true && -n "$STAGE" ]]; then
    if [[ "$PROTECTED_STAGE" == true ]]; then
      rm -rf -- "$STAGE" || true
    else
      as_app rm -rf -- "$STAGE" || true
    fi
    CLEAN_STAGE=false
  fi
}

fetch_verified_source() {
  # No app-owned path is traversed while interpreting the archive or executing its guard.
  STAGE="$(python3 -I - "$RELEASE_GATES" "$RELEASE_SOURCE" <<'PY'
from pathlib import Path
import os, stat, sys, tempfile

try:
    gates, dest = (Path(v) for v in sys.argv[1:3])
    for path, mode in ((gates, 0o700), (dest, 0o711)):
        facts = path.lstat()
        if (path.resolve(strict=True) != path or not stat.S_ISDIR(facts.st_mode)
                or facts.st_uid != os.geteuid() or stat.S_IMODE(facts.st_mode) != mode):
            raise ValueError
        for parent in path.parents:
            if not os.environ.get('IMBC_DEPLOY_ROOT') or parent.is_relative_to(os.environ['IMBC_DEPLOY_ROOT']):
                facts = parent.lstat()
                if facts.st_uid != os.geteuid() or facts.st_mode & 0o022:
                    raise ValueError
    print(tempfile.mkdtemp(prefix='.stage.', dir=dest))
except (OSError, ValueError):
    raise SystemExit('Пути защищённого staging не прошли проверку')
PY
)" || die 'Нет защищённого staging исходников'
  PROTECTED_STAGE=true
  CLEAN_STAGE=true
  reported python3 -I - "$RELEASE_GATES/$REVISION.tar.gz" "$STAGE/src" "$REVISION" "$ARCHIVE_DIGEST" <<'PY'
import hashlib, os, shutil, stat, sys, tarfile, zlib
from pathlib import Path

path, dest = (Path(p) for p in sys.argv[1:3])
revision, digest = sys.argv[3:5]
try:
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, 'rb') as stream:
        facts = os.fstat(stream.fileno())
        if (not stat.S_ISREG(facts.st_mode) or facts.st_uid != os.geteuid() or facts.st_nlink != 1
                or stat.S_IMODE(facts.st_mode) != 0o600 or not 0 < facts.st_size <= 128 * 1024**2):
            raise ValueError
        if hashlib.file_digest(stream, 'sha256').hexdigest() != digest:
            raise ValueError
        stream.seek(0)
        with tarfile.open(fileobj=stream, mode='r:gz') as source:
            if source.pax_headers.get('comment') != revision:
                raise ValueError
            dest.mkdir(mode=0o755)
            seen, size, regular = set(), 0, 0
            for member in source:
                parts = member.name.split('/')
                if (len(seen) >= 10000 or parts[0] != 'imbc' or member.name in seen
                        or any(not part or part in ('.', '..', '.git')
                               or any(ord(char) < 32 or ord(char) == 127 for char in part) for part in parts)):
                    raise ValueError
                seen.add(member.name)
                entry = dest.joinpath(*parts[1:])
                if member.isdir() and member.size == 0:
                    entry.mkdir(parents=True, exist_ok=True, mode=0o755)
                elif len(parts) > 1 and member.type in (tarfile.REGTYPE, tarfile.AREGTYPE) and member.mode in (0o644, 0o755):
                    size += member.size
                    if not 0 <= member.size <= 64 * 1024**2 or size > 512 * 1024**2:
                        raise ValueError
                    regular += 1
                    entry.parent.mkdir(parents=True, exist_ok=True, mode=0o755)
                    with entry.open('xb') as output, source.extractfile(member) as payload:
                        shutil.copyfileobj(payload, output, 1024**2)
                        os.fchmod(output.fileno(), member.mode)
                else:
                    raise ValueError
            if regular == 0:
                raise ValueError
        after = os.fstat(stream.fileno())
        if (facts.st_size, facts.st_mtime_ns, facts.st_ctime_ns) != (after.st_size, after.st_mtime_ns, after.st_ctime_ns):
            raise ValueError
    print(f'Сверены SHA-256 и коммит; файлов распаковано: {regular}')
except (OSError, ValueError, EOFError, OverflowError, tarfile.TarError, zlib.error):
    raise SystemExit('Архив не прошёл проверку типа, структуры, коммита или SHA-256')
PY
  verify_tree
  chmod 0755 "$STAGE"
}

fetch_source() {
  local archive url
  local -a curl_args
  STAGE="$(as_app mktemp -d "$APP_HOME/.imbc-stage.XXXXXXXX")"
  CLEAN_STAGE=true
  as_app mkdir -m 0755 "$STAGE/src"
  archive="$STAGE/source.tar.gz"
  url="https://api.github.com/repos/$REPOSITORY/tarball/$REVISION"
  curl_args=(--fail --silent --show-error --location --proto '=https' --proto-redir '=https'
    --connect-timeout 20 --max-time 600 --retry 3 --retry-delay 5
    -H 'Accept: application/vnd.github+json' -o "$archive")
  say "  архив коммита $REVISION из $REPOSITORY (анонимно)"
  # Для закрытого репозитория GitHub отвечает 404: конвейер поддерживает только публичный.
  reported as_app curl "${curl_args[@]}" "$url" \
    || die 'Архив коммита недоступен анонимно: коммит не отправлен в GitHub или репозиторий закрыт'
  # Архив GitHub содержит SHA коммита в pax-заголовке (как git archive): сверяем его.
  reported as_app python3 - "$archive" "$STAGE/src" "$REVISION" <<'PY'
import sys
import tarfile

archive, destination, revision = sys.argv[1:4]
with tarfile.open(archive, 'r:gz') as source:
    members = source.getmembers()
    if source.pax_headers.get('comment') != revision:
        raise SystemExit('Архив не относится к запрошенному коммиту')
    selected, top = [], None
    for member in members:
        head, _, rest = member.name.partition('/')
        if top is None:
            top = head
        if not head or head != top or head in ('.', '..'):
            raise SystemExit('Неожиданная структура архива')
        if not rest.strip('/'):
            continue
        if not (member.isfile() or member.isdir() or member.issym()):
            raise SystemExit('Архив содержит недопустимый элемент')
        member.name = rest
        selected.append(member)
    if not selected:
        raise SystemExit('Архив пуст')
    source.extractall(destination, members=selected, filter='data')
print(f'Распаковано элементов: {len(selected)}')
PY
  as_app rm -f -- "$archive"
  verify_tree
}

# Коммит без файлов, нужных следующим шагам (например, более старый), не синхронизируется:
# иначе синхронизация с удалением убрала бы с сервера текущую конфигурацию до отказа Compose.
# Наличие самого vm-deploy.sh в коммите проверяет workflow перед run-command.
verify_tree() {
  local path
  for path in compose.yaml compose.azure.yaml .env.example infrastructure/azure/Caddyfile \
      infrastructure/azure/sync-realm.py infrastructure/azure/check-file-deploy-state.py; do
    [[ -f "$STAGE/src/$path" && ! -L "$STAGE/src/$path" ]] \
      || die "В исходниках нет $path: коммит не подходит для этого стенда; каталог приложения не изменён"
  done
}

check_staging() {
  local suffix="${STAGE#"$APP_HOME/.imbc-stage."}"
  [[ "$STAGE" == "$APP_HOME/.imbc-stage."* && "$suffix" =~ ^[A-Za-z0-9]{8}$ ]] || die 'Недопустимый каталог загрузки'
  [[ -d "$STAGE" && ! -L "$STAGE" && -d "$STAGE/src" && ! -L "$STAGE/src" ]] || die 'Каталог загрузки не найден'
  [[ "$(stat -c %U "$STAGE")" == "$APP_USER" ]] || die 'Каталог загрузки принадлежит другому пользователю'
  CLEAN_STAGE=true
  verify_tree
}

# Тот же код, что configure_env в deploy.sh до выделения общего скрипта; добавлены только
# понятные отказы, когда нужен IP разработчика, которого у конвейера нет.
env_check_python() {
  if [[ "$MODE" == verified ]]; then python3 -I "$@"; else as_app python3 "$@"; fi
}

check_env() {
  local env_source="$APP_DIR/.env"
  if [[ "$MODE" == verified ]]; then
    [[ -f "$env_source" && ! -L "$env_source" ]] || die 'Нужна обычная действующая серверная .env'
    env_source="$STAGE/server.env"
    (umask 077; set -o noclobber; as_app cat -- "$APP_DIR/.env" > "$env_source")
    VERIFIED_ENV_DIGEST="$(sha256sum < "$env_source")"
    [[ "$(as_app sha256sum < "$APP_DIR/.env")" == "$VERIFIED_ENV_DIGEST" ]] || die 'Серверная .env изменилась'
  fi
  reported env_check_python - "$APP_DIR" "$HOST" "$SSH_ALLOW" "$ADMIN_OVERRIDE" "$STAGE/src/.env.example" "$MODE" "$env_source" <<'PY'
import ipaddress
import os
import re
import secrets
import sys
import tempfile
from pathlib import Path

root, host = Path(sys.argv[1]), sys.argv[2]
ssh_allow, admin_override = sys.argv[3:5]
template = Path(sys.argv[5])
mode = sys.argv[6]

def admin_networks(value):
    value = value.strip()
    if len(value) >= 2 and value[0] == value[-1] and value[0] in ('"', "'"):
        value = value[1:-1]
    try:
        networks = list(dict.fromkeys(str(ipaddress.ip_network(item, strict=False)) for item in value.split()))
        if not networks or any(ipaddress.ip_network(item).prefixlen == 0 for item in networks):
            raise ValueError()
    except ValueError:
        raise SystemExit('ADMIN_ALLOWED_IPS должен содержать конкретные IP/CIDR; .env не изменён')
    return ' '.join(networks)

if not re.fullmatch(r'[A-Za-z0-9][A-Za-z0-9.-]*', host):
    raise SystemExit('Некорректное DNS-имя')
env_path = Path(sys.argv[7])
if mode == 'verified' and (not env_path.is_file() or env_path.is_symlink()):
    raise SystemExit('Нужна обычная действующая серверная .env')
if env_path.exists():
    raw = env_path.read_text()
    if mode == 'verified':
        keys = re.findall(r'^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*[:=]', raw, flags=re.M)
        if any(key.startswith(('COMPOSE_', 'DOCKER_', 'BUILDX_', 'BUILDKIT_')) for key in keys):
            raise SystemExit('Серверная .env управляет режимом Compose/BuildKit; поставка остановлена')
    values = dict(line.split('=', 1) for line in raw.splitlines() if line and not line.startswith('#') and '=' in line)
    required = {
        'PUBLIC_URL': 'https://' + host,
        'PUBLIC_HOST': host,
        'COOKIE_SECURE': 'true',
        'SESSION_COOKIE_NAME': '__Host-imbc-session',
        'DEVICE_COOKIE_NAME': '__Host-imbc-device',
        'KEYCLOAK_SSL_REQUIRED': 'external',
    }
    invalid = [key for key, expected in required.items() if values.get(key) != expected]
    if invalid:
        raise SystemExit('Существующая .env требует ручной миграции HTTPS/hostname: ' + ', '.join(invalid) + '. Keycloak импортирует realm только один раз; файл не изменён.')
    if not values.get('MAILPIT_UI_AUTH'):
        raise SystemExit('MAILPIT_UI_AUTH должен защищать почту с кодами входа; .env не изменён.')
    existing_admin = values.get('ADMIN_ALLOWED_IPS', '')
    if not (admin_override or existing_admin or ssh_allow):
        raise SystemExit('В серверной .env нет ADMIN_ALLOWED_IPS, а IP разработчика конвейеру неизвестен: выполните ./infrastructure/azure/deploy.sh redeploy; .env не изменён.')
    admin = admin_networks(admin_override or existing_admin or ssh_allow + ' 127.0.0.1/32 ::1/128')
    if admin_override or not existing_admin:
        if re.search(r'^ADMIN_ALLOWED_IPS=.*$', raw, flags=re.M):
            raw = re.sub(r'^ADMIN_ALLOWED_IPS=.*$', 'ADMIN_ALLOWED_IPS=' + admin, raw, flags=re.M)
        else:
            raw = raw.rstrip('\n') + '\nADMIN_ALLOWED_IPS=' + admin + '\n'
        fd, temporary = tempfile.mkstemp(prefix='.env.', dir=root)
        try:
            with os.fdopen(fd, 'w') as output:
                output.write(raw)
                output.flush()
                os.fsync(output.fileno())
            os.replace(temporary, env_path)
        finally:
            if os.path.exists(temporary):
                os.unlink(temporary)
    if mode != 'verified':
        os.chmod(env_path, 0o600)
    print('HTTPS-конфигурация и секреты сохранены; IP-доступ администратора проверен')
else:
    if not (admin_override or ssh_allow):
        raise SystemExit('Серверной .env нет: первое развёртывание выполняется ./infrastructure/azure/deploy.sh up с машины разработчика.')
    raw = template.read_text()
    values = {
        'PUBLIC_URL': 'https://' + host,
        'PUBLIC_HOST': host,
        'COOKIE_SECURE': 'true',
        'SESSION_COOKIE_NAME': '__Host-imbc-session',
        'DEVICE_COOKIE_NAME': '__Host-imbc-device',
        'KEYCLOAK_SSL_REQUIRED': 'external',
        'KEYCLOAK_DEV_USER_PASSWORD': 'Imbc-' + secrets.token_hex(16),
        'S3_ACCESS_KEY': 'imbc-dev',
        'MAILPIT_UI_AUTH': 'imbc:' + secrets.token_hex(24),
        'ADMIN_ALLOWED_IPS': admin_networks(admin_override or ssh_allow + ' 127.0.0.1/32 ::1/128'),
    }
    for key in ['SESSION_SECRET', 'DB_OWNER_PASSWORD', 'DB_APP_PASSWORD', 'KEYCLOAK_DB_PASSWORD', 'S3_SECRET_KEY', 'KEYCLOAK_ADMIN_PASSWORD', 'OIDC_CLIENT_SECRET', 'KEYCLOAK_ADMIN_CLIENT_SECRET']:
        values[key] = secrets.token_hex(32)
    for key, value in values.items():
        pattern = rf'^{re.escape(key)}=.*$'
        if re.search(pattern, raw, flags=re.M):
            raw = re.sub(pattern, key + '=' + value, raw, flags=re.M)
        else:
            raw += '\n' + key + '=' + value + '\n'
    if 'change-me' in '\n'.join(line for line in raw.splitlines() if line and not line.startswith('#')):
        raise SystemExit('В шаблоне остались значения change-me; файл не создан')
    fd = os.open(env_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    with os.fdopen(fd, 'w') as output:
        output.write(raw)
    print('Создана серверная .env с правами 0600')
PY
}

write_marker() {
  local name="$1"
  check_deploy_lock
  printf '%s\n' "$2" | as_app tee "$APP_DIR/$name.tmp" >/dev/null
  check_deploy_lock
  as_app mv -f -- "$APP_DIR/$name.tmp" "$APP_DIR/$name"
}

sync_tree() {
  local -a options=("${SYNC_OPTIONS[@]}")
  # Конвейер приводит каталог к коммиту; deploy.sh, как и прежде, только дополняет файлы.
  if [[ "$MODE" == pipeline || "$MODE" == verified ]]; then options+=(--delete); fi
  [[ "$PROTECTED_STAGE" == true ]] || as_app chmod 0755 "$STAGE/src"
  check_deploy_lock
  as_app rsync "${options[@]}" "${SYNC_FILTERS[@]}" "$STAGE/src/" "$APP_DIR/"
  # Синхронизирован — ещё не значит запущен: маркер развёртывания пишет шаг marker.
  write_marker .synced-revision "$REVISION $MODE"
  say "  исходники синхронизированы с $APP_DIR"
}

# Только после успешной проверки состояния: маркер называет то, что действительно запущено.
deployed_marker() {
  if [[ "$MODE" == pipeline || "$MODE" == verified ]]; then
    write_marker .deployed-revision "$REVISION"
    check_deploy_lock
    as_app rm -f -- "$APP_DIR/.deployed-source-commit"
  else
    # Рабочее дерево разработчика может отличаться от коммита: пишется его исходный коммит.
    write_marker .deployed-source-commit "$REVISION"
    as_app rm -f -- "$APP_DIR/.deployed-revision"
  fi
}

# Предпросмотр: те же параметры и правила, что у sync_tree в конвейере, плюс -n (ничего не пишет).
preview_sync() {
  local output line raw root_id deletions=0 changes=0
  local -a dry_run=(-n -i --delete) audit_command
  [[ "$PROTECTED_STAGE" == true ]] || as_app chmod 0755 "$STAGE/src"
  if [[ "$MODE" == verified-audit ]]; then
    raw="$STAGE/deletion-preview.itemized"
    audit_command=(python3 -I "$AUDIT_HELPER" compare "$RELEASE_GATES/$SERVING_REVISION.tree-paths"
      "$SERVING_TREE_DIGEST" "$APP_DIR" "$RELEASE_GATES" "$SERVING_REVISION" "$REVISION" gnu)
    if [[ "$INHERITED_LOCK" == true && -z "$TEST_ROOT" ]]; then
      root_id="$(python3 -I "$AUDIT_HELPER" serving-root-identity "$APP_DIR" "$SERVING_REVISION" 2>/dev/null)" \
        || die 'Не удалось закрепить физический каталог рабочей версии'
      audit_command+=("$root_id")
    fi
    # Do not write paths to stdout, or classify a truncated/failed rsync run.
    (umask 077; set -o noclobber; ulimit -f 8192
     audit_rsync "${dry_run[@]}" --8-bit-output '--out-format=%i %n' \
       "${SYNC_OPTIONS[@]}" "${SYNC_FILTERS[@]}" "$STAGE/src/" "$APP_DIR/" >"$raw" 2>/dev/null) \
       || die 'Предпросмотр защищённого дерева не завершён'
    if [[ "$INHERITED_LOCK" == true ]]; then
      [[ "$(verified_lock_paths)" == "$AUDIT_HELPER" ]] || die 'Потеряна эксклюзивная блокировка выкладки'
    fi
    exec 8<"$raw"
    rm -- "$raw" || die 'Не удалён временный файл предпросмотра'
    "${audit_command[@]}" <&8 2>/dev/null \
      || die 'Сверка списка удалений не завершена'
    exec 8<&-
    return 0
  elif [[ "$PROTECTED_STAGE" == true ]]; then
    output="$(as_app rsync "${dry_run[@]}" "${SYNC_OPTIONS[@]}" "${SYNC_FILTERS[@]}" "$STAGE/src/" "$APP_DIR/" 2>/dev/null)" \
      || die 'Предпросмотр защищённого дерева не завершён'
  else
    output="$(as_app rsync "${dry_run[@]}" "${SYNC_OPTIONS[@]}" "${SYNC_FILTERS[@]}" "$STAGE/src/" "$APP_DIR/")"
  fi
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    if [[ "$line" == '*deleting '* ]]; then deletions=$((deletions + 1))
    elif [[ "$line" =~ ^[\<\>ch.][fdLDS] ]]; then changes=$((changes + 1)); fi
  done <<< "$output"
  say "  будет удалено: $deletions; будет создано или изменено: $changes"
  [[ "$PROTECTED_STAGE" == false ]] || return 0
  say "  (*deleting — удаление; >f+++ — новый файл; >fc — другое содержимое; .f...p — права;"
  say "   «cannot delete non-empty directory» — каталог останется: в нём есть защищённые серверные файлы)"
  while IFS= read -r line; do
    [[ -z "$line" ]] || say "  $line"
  done <<< "$output"
}

docker_on_vm() {
  if [[ "$MODE" == verified ]]; then
    verified_command docker --host=unix:///run/docker.sock "$@"
  else
    docker "$@"
  fi
}

verified_command() {
  local -a environment=(env -i "PATH=$PATH" LC_ALL=C)
  [[ -z "$TEST_ROOT" ]] || environment+=("IMBC_DEPLOY_ROOT=$TEST_ROOT")
  if [[ "$1" == --as-app ]]; then
    shift
    as_app "${environment[@]}" "HOME=$APP_HOME" "$@"
  elif adopting_deploy_lock; then
    without_extra_fds "${environment[@]}" "HOME=$HOME" "$@"
  else
    "${environment[@]}" "HOME=$HOME" "$@"
  fi
}

verified_compose() {
  local project_dir="$1"; shift
  docker_on_vm compose --project-name imbc --project-directory "$project_dir" --env-file "$STAGE/server.env" \
    -f "$STAGE/src/compose.yaml" -f "$STAGE/src/compose.azure.yaml" "$@"
}

compose() {
  (
    cd "$APP_DIR"
    if [[ "$MODE" == verified ]]; then
      verified_compose "$APP_DIR" "$@"
    else
      docker_on_vm compose "${COMPOSE_FILES[@]}" "$@"
    fi
  )
}

assert_verified_env() {
  [[ -f "$APP_DIR/.env" && ! -L "$APP_DIR/.env" ]] || die 'Серверная .env заменилась'
  [[ "$(as_app sha256sum < "$APP_DIR/.env")" == "$VERIFIED_ENV_DIGEST" ]] || die 'Серверная .env изменилась'
}

check_verified_tree() {
  local drift line
  assert_verified_env
  drift="$(as_app rsync -n -i --delete "${SYNC_OPTIONS[@]}" "${SYNC_FILTERS[@]}" "$STAGE/src/" "$APP_DIR/" 2>/dev/null)" \
    || die 'Сверка дерева приложения не завершена'
  while IFS= read -r line; do
    # The source mtime is not a deployment input. openrsync itemizes T even without -t.
    [[ -z "$line" || "$line" =~ ^\.[fdLDS]\.\.[tT]\.{4,6}\  ]] \
      || die 'Дерево приложения отличается от сверенного архива'
  done <<< "$drift"
}

# Host/admin only: reads actual DB/queue/runtime before .env or source changes. No transition,
# process stop, implicit owner/API privilege or marker can substitute for finalized native state.
file_cutover_check() {
  local -a interpreter=(python3)
  if [[ "$MODE" == verified ]]; then
    assert_verified_env
    interpreter=(verified_command python3 -I)
  fi
  reported "${interpreter[@]}" "$STAGE/src/infrastructure/azure/check-file-deploy-state.py" "$STAGE/src" "$APP_DIR" \
    || die 'Обычная поставка остановлена: требуется согласованное состояние БД/очередей/runtime и контролируемый файловый cutover'
  [[ "$MODE" != verified ]] || assert_verified_env
}

compose_config() { compose config --quiet; }
compose_start() {
  if [[ "$MODE" == verified ]]; then
    check_deploy_lock
    verified_compose "$STAGE/src" build --builder default
    check_verified_tree
    check_deploy_lock
    compose up -d --no-build --pull never --remove-orphans --wait --wait-timeout 600
  else
    compose up -d --build --remove-orphans --wait --wait-timeout 600
  fi
}
caddy_reload() {
  check_deploy_lock
  compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile --adapter caddyfile
}
realm_sync() {
  if [[ "$MODE" == verified ]]; then
    check_verified_tree
    check_deploy_lock
    reported verified_command --as-app python3 -I "$STAGE/src/infrastructure/azure/sync-realm.py" --root "$APP_DIR" --theme imbc
  else
    (cd "$APP_DIR" && reported as_app python3 infrastructure/azure/sync-realm.py --theme imbc)
  fi
}

readiness() {
  local attempt
  for attempt in $(seq 1 30); do
    if as_app curl --fail --silent --show-error --connect-timeout 5 --max-time 10 --resolve "$HOST:443:127.0.0.1" "https://$HOST/api/health/ready" >/dev/null 2>&1; then
      say "  API готов (попытка $attempt)"
      return 0
    fi
    sleep 5
  done
  die 'HTTPS/API не готовы; проверьте Caddy, DNS и сертификат'
}

route_check() {
  reported compose exec -T api node - <<'JS'
const https = require('node:https');
const host = new URL(process.env.PUBLIC_URL).hostname;
function status(path) {
  return new Promise((resolve, reject) => {
    const request = https.request({
      hostname: 'caddy', port: 443, servername: host, path,
      headers: { Host: host, 'X-Forwarded-For': '127.0.0.1' },
      timeout: 8000,
    }, response => { response.resume(); response.on('end', () => resolve(response.statusCode)); });
    request.on('error', reject);
    request.on('timeout', () => request.destroy(new Error('timeout')));
    request.end();
  });
}
(async () => {
  for (const path of ['/dev-mail', '/dev-mail/', '/DEV-MAIL/api/v1/messages', '/dev-mail%2Fapi/v1/messages', '/kc/admin', '/KC/ADMIN/', '/kc/admin/realms', '/kc/%61dmin/', '/kc/admin;test/', '/kc/./admin/', '/kc//admin/', '/kc/realms/master/.well-known/openid-configuration']) {
    if (![403, 404].includes(await status(path))) throw new Error('private route exposed');
  }
  for (const path of ['/api/health/ready', '/register', '/kc/realms/imbc/.well-known/openid-configuration']) {
    if (await status(path) !== 200) throw new Error('public route unavailable');
  }
  console.log('Private routes denied; public product routes available; forwarded headers grant no access');
})().catch(() => { console.error('Caddy access policy verification failed; public HTTPS was not enabled'); process.exitCode = 1; });
JS
}

status() {
  compose ps
  if [[ "$MODE" == pipeline ]]; then
    local line
    while IFS= read -r line; do say "  $line"; done < <(compose ps --format '{{.Service}} {{.State}} {{.Health}}')
  fi
}

init_paths
parse_args "$@"
set_paths
if [[ "$MODE" == verified || "$MODE" == verified-preview || "$MODE" == verified-audit ]]; then
  if is_root; then
    [[ "$(hostname -s)" == imbc-dev ]] || die 'Проверенный архив допускается только на VM imbc-dev'
    HOME=/root
  fi
  if [[ "$MODE" == verified-audit ]] || adopting_deploy_lock; then
    OPS_SCRIPT="${BASH_SOURCE[0]}"
    [[ "$OPS_SCRIPT" == /* ]] || OPS_SCRIPT="$PWD/$OPS_SCRIPT"
  fi
  cd /
fi
if is_preview; then
  # Не открываем журнал выкладки. Audit читает файлы под общей блокировкой deploy.
  say "IMBC: предпросмотр синхронизации конвейера для коммита $REVISION; каталог приложения не меняется"
  step preflight preflight
  if [[ "$MODE" == verified-audit ]]; then step audit-lock prepare_deletion_audit; fi
  if [[ "$MODE" == verified-preview || "$MODE" == verified-audit ]]; then
    step source fetch_verified_source
  else
    step source fetch_source
  fi
  step preview preview_sync
  FINISHED=true
  exit 0
fi
if adopting_deploy_lock; then step lock check_deploy_lock; fi
CURRENT_STEP='log'
open_log
if ! adopting_deploy_lock; then step lock acquire_lock; fi
step preflight preflight
if [[ "$MODE" == pipeline ]]; then
  step source fetch_source
elif [[ "$MODE" == verified ]]; then
  step source fetch_verified_source
else
  step source check_staging
fi
if [[ "$MODE" == verified ]]; then
  step env check_env
  step file-cutover-check file_cutover_check
else
  step file-cutover-check file_cutover_check
  step env check_env
fi
step sync sync_tree
if [[ "$MODE" == verified ]]; then step source-recheck check_verified_tree; fi
# Миграции применяет сервис migrate стека Compose (expand → migrate → contract, NFR-06).
step compose-config compose_config
step compose-up compose_start
step caddy-reload caddy_reload
step realm-sync realm_sync
step readiness readiness
step route-check route_check
step status status
if [[ "$MODE" == verified ]]; then step final-source-recheck check_verified_tree; fi
step marker deployed_marker
check_deploy_lock
FINISHED=true
