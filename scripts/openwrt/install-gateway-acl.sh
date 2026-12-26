#!/bin/sh
# 在 OpenWrt 上安装/检查/卸载 HomeOps 网关统一配置最小权限 rpcd ACL。
# 仅开放 network / dhcp / firewall 三套 UCI 及受限 ubus RPC，绝不开放 file.exec 或任意命令权限。
set -eu

ACL_DIR=/usr/share/rpcd/acl.d
ACL_DEST="$ACL_DIR/homeops-gateway.json"
SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ACL_SRC="$SCRIPT_DIR/homeops-gateway.json"
ACTION="${1:-install}"

validate_json() {
  if command -v ucode >/dev/null 2>&1; then
    ucode -e 'import { readfile } from "fs"; const parsed = json(readfile(ARGV[0])); if (type(parsed) != "object" || !parsed["homeops-gateway"]) exit(1);' "$1"
  elif command -v jsonfilter >/dev/null 2>&1; then
    jsonfilter -i "$1" -e '@["homeops-gateway"].description' >/dev/null
  else
    [ -s "$1" ]
  fi
}

restart_rpcd() {
  if [ -x /etc/init.d/rpcd ]; then
    /etc/init.d/rpcd restart
  fi
}

case "$ACTION" in
  install)
    [ -f "$ACL_SRC" ] || { echo "未找到 ACL 源文件：$ACL_SRC" >&2; exit 1; }
    validate_json "$ACL_SRC" || { echo "ACL JSON 校验失败：$ACL_SRC" >&2; exit 1; }
    mkdir -p "$ACL_DIR"
    tmp=$(mktemp "$ACL_DIR/homeops-gateway.json.XXXXXX")
    trap 'rm -f "$tmp"' EXIT
    cp "$ACL_SRC" "$tmp"
    chmod 644 "$tmp"
    mv -f "$tmp" "$ACL_DEST"
    trap - EXIT
    restart_rpcd
    echo "已安装最小权限 ACL：$ACL_DEST，并重启 rpcd。"
    echo "提示：如使用非 root 专用 rpcd 账号，请通过 uci add_list rpcd.<login>.read='homeops-gateway' 与 write='homeops-gateway' 授权。"
    ;;
  status)
    if [ -f "$ACL_DEST" ]; then
      echo "ACL 已安装：$ACL_DEST"
      validate_json "$ACL_DEST" && echo "JSON 校验：通过" || echo "JSON 校验：失败"
    else
      echo "ACL 未安装：$ACL_DEST"
      exit 1
    fi
    ;;
  uninstall)
    if [ -f "$ACL_DEST" ]; then
      rm -f "$ACL_DEST"
      restart_rpcd
      echo "已卸载 ACL：$ACL_DEST，并重启 rpcd。"
    else
      echo "ACL 不存在，无需卸载。"
    fi
    ;;
  *)
    echo "用法：$0 [install|status|uninstall]" >&2
    exit 1
    ;;
esac
