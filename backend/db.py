import logging
import os
import threading
import time
from contextlib import contextmanager
from datetime import date, datetime, timedelta, timezone
from decimal import Decimal
from typing import Any, Iterator, Optional

import psycopg2
from psycopg2 import pool
from psycopg2.extras import RealDictCursor

logger = logging.getLogger("freshshell.db")

DB_HOST = os.getenv("DB_HOST", "db")
DB_PORT = int(os.getenv("DB_PORT", "5432"))
DB_NAME = os.getenv("DB_NAME", "freshshell")
DB_USER = os.getenv("DB_USER", "freshshell")
DB_PASSWORD = os.getenv("DB_PASSWORD", "Fresh@2026")

SHANGHAI_TZ = timezone(timedelta(hours=8))

_pool_lock = threading.Lock()
_db_pool: Optional[pool.ThreadedConnectionPool] = None


def get_pool(max_retries: int = 12, retry_interval: float = 1.0) -> pool.ThreadedConnectionPool:
    global _db_pool
    if _db_pool is not None and not _db_pool.closed:
        return _db_pool

    with _pool_lock:
        if _db_pool is not None and not _db_pool.closed:
            return _db_pool

        last_err: Optional[Exception] = None
        for attempt in range(1, max_retries + 1):
            try:
                _db_pool = pool.ThreadedConnectionPool(
                    minconn=1,
                    maxconn=16,
                    host=DB_HOST,
                    port=DB_PORT,
                    dbname=DB_NAME,
                    user=DB_USER,
                    password=DB_PASSWORD,
                    connect_timeout=5,
                )
                logger.info(
                    "Connected to openGauss pool at %s:%s/%s (attempt %d)",
                    DB_HOST,
                    DB_PORT,
                    DB_NAME,
                    attempt,
                )
                return _db_pool
            except psycopg2.Error as exc:
                last_err = exc
                logger.warning(
                    "openGauss pool init attempt %d/%d failed: %s",
                    attempt,
                    max_retries,
                    exc,
                )
                if attempt < max_retries:
                    time.sleep(retry_interval)

        raise last_err if last_err is not None else RuntimeError("数据库连接池初始化失败")


def close_pool() -> None:
    global _db_pool
    with _pool_lock:
        if _db_pool is not None and not _db_pool.closed:
            _db_pool.closeall()
        _db_pool = None


def _acquire_conn(db_pool: pool.ThreadedConnectionPool):
    conn = db_pool.getconn()
    if conn.closed != 0:
        db_pool.putconn(conn, close=True)
        conn = db_pool.getconn()
    conn.autocommit = False
    return conn


@contextmanager
def get_db_cursor() -> Iterator[RealDictCursor]:
    db_pool = get_pool()
    conn = _acquire_conn(db_pool)
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            yield cur
    finally:
        try:
            if conn.closed == 0:
                conn.rollback()
        finally:
            db_pool.putconn(conn, close=(conn.closed != 0))


@contextmanager
def get_db_transaction() -> Iterator[RealDictCursor]:
    db_pool = get_pool()
    conn = _acquire_conn(db_pool)
    try:
        with conn.cursor(cursor_factory=RealDictCursor) as cur:
            yield cur
        conn.commit()
    except Exception:
        if conn.closed == 0:
            conn.rollback()
        raise
    finally:
        db_pool.putconn(conn, close=(conn.closed != 0))


def serialize_value(val: Any) -> Any:
    if isinstance(val, datetime):
        if val.tzinfo is not None:
            val = val.astimezone(SHANGHAI_TZ)
        return val.strftime("%Y-%m-%d %H:%M:%S")
    if isinstance(val, date):
        return val.strftime("%Y-%m-%d")
    if isinstance(val, Decimal):
        return round(float(val), 2)
    if isinstance(val, float):
        return round(val, 2)
    return val


def serialize_data(obj: Any) -> Any:
    if isinstance(obj, dict):
        return {k: serialize_data(v) for k, v in obj.items()}
    if isinstance(obj, (list, tuple)):
        return [serialize_data(item) for item in obj]
    return serialize_value(obj)
