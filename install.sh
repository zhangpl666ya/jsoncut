#!/bin/sh
# JsonCut 安装脚本（macOS / Linux）
#
#   在线安装：curl -fsSL https://raw.githubusercontent.com/zhangpl666ya/jsoncut/main/install.sh | sh
#   本地运行：sh install.sh [--dir <目录>] [--source <目录|zip|tar.gz>] [--no-setup] [--uninstall]
#   经管道运行时传参数：curl -fsSL <地址> | sh -s -- --uninstall
set -eu

REPO=https://github.com/zhangpl666ya/jsoncut
MARKER=.jsoncut-userdata
# 装在安装目录里、但属于用户的内容：升级和卸载都不能丢
USER_DIRS="projects demo/exports demo/recordings"

APP_DIR=${JSONCUT_INSTALL_DIR:-$HOME/.local/share/jsoncut-app}
BIN_DIR=$HOME/.local/bin
SOURCE=${JSONCUT_SOURCE:-}
SETUP=1
UNINSTALL=0
WORK=

say() { printf '%s\n' "$*"; }
die() {
  printf '没有完成：%s\n' "$*" >&2
  exit 1
}

cleanup() {
  if [ -n "$WORK" ]; then rm -rf "$WORK"; fi
}

is_jsoncut() {
  [ -f "$1/package.json" ] && grep -q '"name": *"jsoncut"' "$1/package.json"
}

has_files() {
  for rel in $USER_DIRS; do
    if [ -d "$1/$rel" ] && [ -n "$(find "$1/$rel" -type f | head -n 1)" ]; then return 0; fi
  done
  return 1
}

# 把用户内容从旧目录搬到新目录；同名的不覆盖，留在旧目录里
move_user_data() {
  for rel in $USER_DIRS; do
    [ -d "$1/$rel" ] || continue
    if [ ! -e "$2/$rel" ]; then
      mkdir -p "$(dirname "$2/$rel")"
      mv "$1/$rel" "$2/$rel"
      continue
    fi
    for item in "$1/$rel"/* "$1/$rel"/.[!.]*; do
      [ -e "$item" ] || continue
      [ -e "$2/$rel/${item##*/}" ] || mv "$item" "$2/$rel/"
    done
  done
}

remove_old() {
  if has_files "$1"; then
    say "有同名文件没有合并，旧目录保留在 $1 ，确认不需要后手动删除。"
  else
    rm -rf "$1"
  fi
}

assert_not_running() {
  # pgrep -f 按正则匹配，路径里的特殊字符会误判
  # shellcheck disable=SC2009
  pids=$(ps -ax -o pid= -o args= | grep -F "$APP_DIR/dist-server/index.mjs" | grep -v grep | awk '{print $1}' | tr '\n' ' ' || true)
  if [ -n "$pids" ]; then
    die "JsonCut 正在运行。请关闭它的窗口后重试，或结束后台服务：kill $pids"
  fi
}

check_node() {
  hint="请先安装 Node.js 20 或更高版本（https://nodejs.org ，macOS 也可以 brew install node），再运行本脚本。"
  command -v node >/dev/null 2>&1 || die "没有找到 Node.js。$hint"
  major=$(node -p 'process.versions.node.split(".")[0]')
  [ "$major" -ge 20 ] || die "Node.js 版本太旧（$(node -v)）。$hint"
}

fetch() {
  if command -v curl >/dev/null 2>&1; then
    curl -fsSL -o "$2" "$1"
  elif command -v wget >/dev/null 2>&1; then
    wget -q -O "$2" "$1"
  else
    die "系统里没有 curl 也没有 wget，先装一个。"
  fi
}

unpack() {
  mkdir -p "$2"
  case $1 in
    *.zip)
      command -v unzip >/dev/null 2>&1 || die "解 zip 需要 unzip，先装上。"
      unzip -q "$1" -d "$2"
      ;;
    *.tar.gz | *.tgz) tar -xzf "$1" -C "$2" ;;
    *) die "--source 只认目录、zip 或 tar.gz：$1" ;;
  esac
}

project_root() {
  if [ -f "$1/package.json" ]; then
    printf '%s\n' "$1"
    return
  fi
  for sub in "$1"/*/; do
    if [ -f "${sub}package.json" ]; then
      printf '%s\n' "${sub%/}"
      return
    fi
  done
  die "$1 里没有找到 JsonCut（缺 package.json）。"
}

build_from_source() {
  command -v npm >/dev/null 2>&1 || die "没有找到 npm，重新安装 Node.js。"
  build=$WORK/build
  mkdir -p "$build"
  for item in "$1"/* "$1"/.[!.]*; do
    [ -e "$item" ] || continue
    case ${item##*/} in
      node_modules | .git | projects | release | dist | dist-server) continue ;;
    esac
    cp -R "$item" "$build/"
  done
  (
    cd "$build"
    say "安装依赖……"
    if ! npm ci --no-audit --no-fund </dev/null; then
      say "换 npm 官方源再试一次……"
      npm ci --no-audit --no-fund --registry=https://registry.npmjs.org --replace-registry-host=always </dev/null ||
        die "依赖安装失败，见上面的 npm 输出。"
    fi
    say "构建……"
    npm run build:all </dev/null || die "构建失败，见上面的输出。"
    node scripts/package.mjs --out "$WORK/pkg" --no-archive || die "打包失败，见上面的输出。"
  ) || exit 1
}

install_app() {
  platform=$(node -p 'process.platform + "-" + process.arch')
  stage=$APP_DIR.new
  old=$APP_DIR.old

  # 上次升级中途断掉时，先把旧目录里的东西接回来
  if [ -e "$old" ]; then
    if [ -e "$APP_DIR" ]; then
      move_user_data "$old" "$APP_DIR"
      remove_old "$old"
    else
      mv "$old" "$APP_DIR"
    fi
    [ ! -e "$old" ] || die "请先处理掉 $old（里面有未合并的文件），再运行安装。"
  fi

  if [ -d "$APP_DIR" ] && [ -n "$(ls -A "$APP_DIR")" ]; then
    [ ! -e "$APP_DIR/.git" ] || die "$APP_DIR 是一个源码仓库，换个 --dir 安装目录。"
    is_jsoncut "$APP_DIR" || [ -f "$APP_DIR/$MARKER" ] ||
      die "$APP_DIR 里有别的文件，为避免误删请换一个空目录（--dir）。"
  fi
  assert_not_running

  WORK=$(mktemp -d "${TMPDIR:-/tmp}/jsoncut-install.XXXXXX")
  from=$SOURCE
  if [ -z "$from" ]; then
    say "下载最新发行版……"
    if fetch "$REPO/releases/latest/download/JsonCut-$platform.tar.gz" "$WORK/release.tar.gz" 2>/dev/null; then
      from=$WORK/release.tar.gz
    else
      say "没有可用的发行版，改为下载源码在本机构建（需要几分钟）……"
      fetch "$REPO/archive/refs/heads/main.tar.gz" "$WORK/source.tar.gz" ||
        die "下载失败。检查网络或代理后重试，也可以手动下载仓库后用 --source 指定。"
      from=$WORK/source.tar.gz
    fi
  fi
  [ -e "$from" ] || die "--source 指向的路径不存在：$from"
  if [ -f "$from" ]; then
    unpack "$from" "$WORK/unpacked"
    from=$WORK/unpacked
  fi
  root=$(project_root "$(cd "$from" && pwd)")
  if [ -d "$root/src" ]; then
    build_from_source "$root"
    root=$WORK/pkg/JsonCut
  fi
  for need in dist-server/index.mjs bin/jsoncut.mjs "node_modules/@ffmpeg-installer/$platform/ffmpeg"; do
    [ -e "$root/$need" ] || die "安装包不完整或平台不对，缺少 $need 。"
  done

  rm -rf "$stage"
  mkdir -p "$(dirname "$APP_DIR")"
  cp -R "$root" "$stage"
  chmod +x "$stage/bin/jsoncut.mjs" "$stage/node_modules/@ffmpeg-installer/$platform/ffmpeg"
  # 浏览器下载的包在 macOS 上带隔离标记，会拦下 ffmpeg
  if command -v xattr >/dev/null 2>&1; then xattr -dr com.apple.quarantine "$stage" 2>/dev/null || true; fi

  if [ -e "$APP_DIR" ]; then
    mv "$APP_DIR" "$old"
    if ! mv "$stage" "$APP_DIR"; then
      mv "$old" "$APP_DIR"
      die "替换失败，旧版本已还原。"
    fi
    move_user_data "$old" "$APP_DIR"
    remove_old "$old"
  else
    mv "$stage" "$APP_DIR"
  fi
}

link_command() {
  link=$BIN_DIR/jsoncut
  mkdir -p "$BIN_DIR"
  if [ -e "$link" ] || [ -L "$link" ]; then
    case $(readlink "$link" || true) in
      */bin/jsoncut.mjs) ;;
      *)
        say "$link 已经是别的程序，没有覆盖。用 node \"$APP_DIR/bin/jsoncut.mjs\" 代替 jsoncut 命令。"
        return
        ;;
    esac
  fi
  ln -sfn "$APP_DIR/bin/jsoncut.mjs" "$link"
  case ":$PATH:" in
    *":$BIN_DIR:"*) ;;
    *) say "$BIN_DIR 还不在 PATH 里，把这一行加到 ~/.zshrc 或 ~/.bashrc：export PATH=\"$BIN_DIR:\$PATH\"" ;;
  esac
}

uninstall_app() {
  is_jsoncut "$APP_DIR" || die "$APP_DIR 里没有装 JsonCut。装在别处的话用 --dir 指定。"
  [ ! -e "$APP_DIR/.git" ] || die "$APP_DIR 是一个源码仓库，不会删除。"
  [ ! -e "$APP_DIR.old" ] || die "请先处理掉 $APP_DIR.old ，再卸载。"
  assert_not_running
  if command -v node >/dev/null 2>&1 && node "$APP_DIR/bin/jsoncut.mjs" uninstall; then
    say "已从 AI 的记忆里移除 JsonCut。"
  else
    say "AI 记忆里的 JsonCut 段落没能自动移除，请在记忆文件（如 ~/.claude/CLAUDE.md）里手动删掉。"
  fi
  if [ "$(readlink "$BIN_DIR/jsoncut" || true)" = "$APP_DIR/bin/jsoncut.mjs" ]; then
    rm -f "$BIN_DIR/jsoncut"
  fi
  mv "$APP_DIR" "$APP_DIR.old"
  if has_files "$APP_DIR.old"; then
    mkdir -p "$APP_DIR"
    move_user_data "$APP_DIR.old" "$APP_DIR"
    say "JsonCut 已卸载，这里只剩你的工程。" >"$APP_DIR/$MARKER"
    say "你的工程还在：$APP_DIR"
  fi
  remove_old "$APP_DIR.old"
  say "JsonCut 已卸载。最近打开记录等数据不在安装目录里，不需要可以手动删除。"
}

# 整个脚本读完才执行：管道下载中断时不会跑半截
main() {
  while [ $# -gt 0 ]; do
    case $1 in
      --dir) [ $# -ge 2 ] || die "--dir 后面要写目录"; APP_DIR=$2; shift 2 ;;
      --source) [ $# -ge 2 ] || die "--source 后面要写路径"; SOURCE=$2; shift 2 ;;
      --no-setup) SETUP=0; shift ;;
      --uninstall) UNINSTALL=1; shift ;;
      *) die "不认识的参数 $1" ;;
    esac
  done
  case $APP_DIR in
    /*) ;;
    *) APP_DIR=$(pwd)/$APP_DIR ;;
  esac
  APP_DIR=${APP_DIR%/}
  trap cleanup EXIT

  if [ "$UNINSTALL" -eq 1 ]; then
    uninstall_app
    return
  fi

  check_node
  say "安装到 $APP_DIR"
  install_app
  link_command
  if [ "$SETUP" -eq 1 ]; then
    say ""
    say "把 JsonCut 的用法写进本机 AI 的记忆："
    node "$APP_DIR/bin/jsoncut.mjs" setup || say "记忆没有写成功，稍后可以手动运行：jsoncut setup"
  fi
  say ""
  node "$APP_DIR/bin/jsoncut.mjs" doctor || say "自检有问题，按上面的提示处理后运行 jsoncut doctor 复查。"
  say ""
  say "JsonCut 装好了。卸载：sh \"$APP_DIR/install.sh\" --uninstall"
}

main "$@"
