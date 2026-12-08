#!/usr/bin/env bash

(
    set -euo pipefail

    PGDATA="${PGDATA:-/var/lib/opengauss/data}"
    HBA_FILE="${PGDATA}/pg_hba.conf"

    echo "[FreshShell][00_setup] 1/4 配置 password_encryption_type = 1 (兼容 SHA256 + MD5)..."
    gs_guc reload -D "${PGDATA}" -c "password_encryption_type = 1"

    echo "[FreshShell][00_setup] 2/4 更新 pg_hba.conf 主机与本地应用账号 MD5 认证规则..."
    if ! grep -qE '^local[[:space:]]+all[[:space:]]+freshshell[[:space:]]+md5' "${HBA_FILE}"; then
        TMP_HBA="${HBA_FILE}.freshshell.tmp"
        {
            echo "local   all             freshshell                              md5"
            cat "${HBA_FILE}"
        } > "${TMP_HBA}"
        mv "${TMP_HBA}" "${HBA_FILE}"
        chmod 600 "${HBA_FILE}"
    fi

    # 将默认 host/hostssl/hostnossl 中的 sha256 替换为标准 psycopg2-binary 支持的 md5
    sed -i -E 's/(^(host|hostssl|hostnossl)[[:space:]].*[[:space:]])sha256([[:space:]]*$)/\1md5\3/g' "${HBA_FILE}"

    if ! grep -qE '^host[[:space:]]+all[[:space:]]+all[[:space:]]+0\.0\.0\.0/0[[:space:]]+md5' "${HBA_FILE}"; then
        echo "host    all             all             0.0.0.0/0               md5" >> "${HBA_FILE}"
    fi
    if ! grep -qE '^host[[:space:]]+all[[:space:]]+all[[:space:]]+::/0[[:space:]]+md5' "${HBA_FILE}"; then
        echo "host    all             all             ::/0                    md5" >> "${HBA_FILE}"
    fi

    gs_ctl reload -D "${PGDATA}"

    echo "[FreshShell][00_setup] 3/4 创建应用账号 freshshell 与 PG 兼容模式数据库..."
    gsql -v ON_ERROR_STOP=1 -d postgres <<'EOSQL'
CREATE USER freshshell WITH LOGIN SYSADMIN PASSWORD 'Fresh@2026';
ALTER ROLE freshshell SET search_path TO public;
CREATE DATABASE freshshell WITH OWNER = freshshell ENCODING = 'UTF8' TEMPLATE = template0 DBCOMPATIBILITY = 'PG';
EOSQL

    echo "[FreshShell][00_setup] 4/4 导入建表契约与动态种子数据 (/opt/freshshell_sql/init.sql)..."
    gsql -v ON_ERROR_STOP=1 -d freshshell -U freshshell -W 'Fresh@2026' -f /opt/freshshell_sql/init.sql

    echo "[FreshShell][00_setup] openGauss 数据库层初始化全部完成。"
)
