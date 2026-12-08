import base64
import hashlib
import hmac
import json
import math
import os
import secrets
import time
from datetime import date, datetime
from decimal import Decimal, InvalidOperation, ROUND_HALF_UP
from typing import Any, Dict, List, Optional

import psycopg2
from fastapi import HTTPException

from db import get_db_cursor, get_db_transaction, serialize_data

APP_SECRET = os.getenv("APP_SECRET", "freshshell-ustb-2026-secret-key")
PBKDF2_ITERATIONS = 100000
TOKEN_TTL_SECONDS = 86400 * 7
VALID_SHIFT_SLOTS = ("MORNING", "AFTERNOON", "EVENING")
VALID_STAFF_ROLES = ("CLERK", "MANAGER")
VALID_MANUAL_STOCK_TYPES = ("SPOILAGE", "ADJUST")

def _to_money(val: Any, field_label: str = "金额") -> Decimal:
    if isinstance(val, bool) or val is None:
        raise HTTPException(status_code=400, detail=f"{field_label}不能为空")
    if isinstance(val, float) and not math.isfinite(val):
        raise HTTPException(status_code=400, detail=f"{field_label}数值非法")
    try:
        dec = Decimal(str(val))
    except (InvalidOperation, ValueError) as exc:
        raise HTTPException(status_code=400, detail=f"{field_label}格式不正确") from exc
    if not dec.is_finite():
        raise HTTPException(status_code=400, detail=f"{field_label}数值非法")
    return dec.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)


def _require_str(raw: Optional[str], label: str, max_len: int) -> str:
    text = (raw or "").strip()
    if not text:
        raise HTTPException(status_code=400, detail=f"{label}不能为空")
    if len(text) > max_len:
        raise HTTPException(status_code=400, detail=f"{label}长度不能超过 {max_len} 个字符")
    return text


def _parse_datetime(raw: str, label: str = "时间") -> datetime:
    text = (raw or "").strip().replace("T", " ")
    if len(text) == 16:
        text += ":00"
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M"):
        try:
            return datetime.strptime(text, fmt)
        except ValueError:
            continue
    raise HTTPException(status_code=400, detail=f"{label}格式须为 YYYY-MM-DD HH:MM:SS")


def _parse_date(raw: str, label: str = "日期") -> date:
    text = (raw or "").strip()
    try:
        return datetime.strptime(text, "%Y-%m-%d").date()
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=f"{label}格式须为 YYYY-MM-DD") from exc


def hash_password(password: str, salt: Optional[str] = None) -> str:
    if len(password) < 6:
        raise HTTPException(status_code=400, detail="登录密码长度不能少于 6 位")
    use_salt = salt or secrets.token_hex(8)
    dk = hashlib.pbkdf2_hmac(
        "sha256",
        password.encode("utf-8"),
        use_salt.encode("utf-8"),
        PBKDF2_ITERATIONS,
    )
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${use_salt}${dk.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        algo, iter_str, salt, hex_digest = stored_hash.split("$", 3)
        if algo != "pbkdf2_sha256":
            return False
        iterations = int(iter_str)
        dk = hashlib.pbkdf2_hmac(
            "sha256",
            password.encode("utf-8"),
            salt.encode("utf-8"),
            iterations,
        )
        return hmac.compare_digest(dk.hex(), hex_digest)
    except Exception:
        return False


def create_access_token(user_id: int) -> str:
    payload = {"uid": int(user_id), "exp": int(time.time()) + TOKEN_TTL_SECONDS}
    payload_bytes = json.dumps(payload, separators=(",", ":")).encode("utf-8")
    b64_payload = base64.urlsafe_b64encode(payload_bytes).decode("ascii").rstrip("=")
    sig = hmac.new(
        APP_SECRET.encode("utf-8"),
        b64_payload.encode("ascii"),
        hashlib.sha256,
    ).hexdigest()
    return f"{b64_payload}.{sig}"


def decode_access_token(token: str) -> int:
    if not token or "." not in token:
        raise HTTPException(status_code=401, detail="登录凭证无效，请重新登录")
    b64_payload, sig = token.split(".", 1)
    expected_sig = hmac.new(
        APP_SECRET.encode("utf-8"),
        b64_payload.encode("ascii"),
        hashlib.sha256,
    ).hexdigest()
    if not hmac.compare_digest(sig, expected_sig):
        raise HTTPException(status_code=401, detail="登录凭证签名校验失败，请重新登录")
    padding = "=" * (-len(b64_payload) % 4)
    try:
        payload = json.loads(base64.urlsafe_b64decode(b64_payload + padding).decode("utf-8"))
        uid = int(payload["uid"])
        exp = int(payload["exp"])
    except Exception as exc:
        raise HTTPException(status_code=401, detail="登录凭证解析失败，请重新登录") from exc
    if exp < int(time.time()):
        raise HTTPException(status_code=401, detail="登录状态已过期，请重新登录")
    return uid


def _compute_discount_rate(hours_left: Decimal) -> Decimal:
    if hours_left <= Decimal("0"):
        return Decimal("0.00")
    if hours_left <= Decimal("4"):
        return Decimal("0.50")
    if hours_left <= Decimal("8"):
        return Decimal("0.70")
    if hours_left <= Decimal("12"):
        return Decimal("0.85")
    return Decimal("1.00")


def _build_user_from_cursor(cur, user_id: int) -> Dict[str, Any]:
    cur.execute(
        """
        SELECT user_id, username, real_name, phone
        FROM sys_user
        WHERE user_id = %s
        """,
        (user_id,),
    )
    user_row = cur.fetchone()
    if not user_row:
        raise HTTPException(status_code=401, detail="用户账号不存在")

    cur.execute(
        """
        SELECT campus_card_no, balance, points, total_spent, member_tier, points_discount_rate
        FROM v_member_summary
        WHERE user_id = %s
        """,
        (user_id,),
    )
    member_row = cur.fetchone()

    cur.execute(
        """
        SELECT staff_no, staff_role, hire_date
        FROM staff_profile
        WHERE user_id = %s
        """,
        (user_id,),
    )
    staff_row = cur.fetchone()

    available_roles: List[str] = []
    if member_row:
        available_roles.append("CUSTOMER")
    if staff_row:
        available_roles.append(staff_row["staff_role"])

    return serialize_data(
        {
            "user_id": user_row["user_id"],
            "username": user_row["username"],
            "real_name": user_row["real_name"],
            "phone": user_row["phone"],
            "available_roles": available_roles,
            "member": dict(member_row) if member_row else None,
            "staff": dict(staff_row) if staff_row else None,
        }
    )


def get_user_profile(user_id: int) -> Dict[str, Any]:
    with get_db_cursor() as cur:
        return _build_user_from_cursor(cur, user_id)


def check_health() -> Dict[str, Any]:
    with get_db_cursor() as cur:
        cur.execute("SELECT 1 AS ok")
        cur.fetchone()
    return {"status": "ok", "database": "openGauss"}


def register_customer(
    username: str,
    password: str,
    real_name: str,
    phone: str,
    campus_card_no: str,
) -> Dict[str, Any]:
    uname = _require_str(username, "登录账号", 32)
    rname = _require_str(real_name, "真实姓名", 32)
    ph = _require_str(phone, "手机号码", 20)
    card = _require_str(campus_card_no, "校园卡号", 20)
    pwd_hash = hash_password(password or "")

    try:
        with get_db_transaction() as cur:
            cur.execute("SELECT 1 FROM sys_user WHERE username = %s", (uname,))
            if cur.fetchone():
                raise HTTPException(status_code=400, detail="该登录账号已被注册")

            cur.execute("SELECT 1 FROM sys_user WHERE phone = %s", (ph,))
            if cur.fetchone():
                raise HTTPException(status_code=400, detail="该手机号码已被绑定")

            cur.execute("SELECT 1 FROM member_profile WHERE campus_card_no = %s", (card,))
            if cur.fetchone():
                raise HTTPException(status_code=400, detail="该校园卡号已被注册")

            cur.execute(
                """
                INSERT INTO sys_user (username, password_hash, real_name, phone)
                VALUES (%s, %s, %s, %s)
                RETURNING user_id
                """,
                (uname, pwd_hash, rname, ph),
            )
            uid = cur.fetchone()["user_id"]

            cur.execute(
                """
                INSERT INTO member_profile (user_id, campus_card_no, balance, points)
                VALUES (%s, %s, 0.00, 0)
                """,
                (uid, card),
            )
            user_obj = _build_user_from_cursor(cur, uid)
    except psycopg2.IntegrityError as exc:
        raise HTTPException(status_code=400, detail="账号、手机号或校园卡号已存在") from exc

    return {"token": create_access_token(uid), "user": user_obj}


def login_user(username: str, password: str) -> Dict[str, Any]:
    uname = _require_str(username, "登录账号", 32)
    pwd = password or ""
    with get_db_cursor() as cur:
        cur.execute(
            "SELECT user_id, password_hash FROM sys_user WHERE username = %s",
            (uname,),
        )
        row = cur.fetchone()
        if not row or not verify_password(pwd, row["password_hash"]):
            raise HTTPException(status_code=401, detail="账号或密码错误")
        uid = row["user_id"]
        user_obj = _build_user_from_cursor(cur, uid)

    if not user_obj["available_roles"]:
        raise HTTPException(status_code=403, detail="该账号未分配有效角色档案")

    return {"token": create_access_token(uid), "user": user_obj}



def get_catalog() -> Dict[str, Any]:
    with get_db_cursor() as cur:
        cur.execute(
            """
            SELECT zone_code, zone_name, zone_location, zone_remark
            FROM shelf_zone
            ORDER BY zone_code ASC
            """
        )
        zones = [dict(r) for r in cur.fetchall()]

        cur.execute(
            """
            SELECT
                p.prod_id,
                p.prod_name,
                p.zone_code,
                z.zone_name,
                p.supplier_id,
                s.supplier_name,
                p.unit_spec,
                p.retail_price,
                p.shelf_life_hours
            FROM fresh_product p
            JOIN shelf_zone z ON z.zone_code = p.zone_code
            JOIN supplier s ON s.supplier_id = p.supplier_id
            WHERE p.is_active = TRUE
            ORDER BY p.zone_code ASC, p.prod_id ASC
            """
        )
        products = []
        prod_map: Dict[int, Dict[str, Any]] = {}
        for r in cur.fetchall():
            item = dict(r)
            item["batches"] = []
            products.append(item)
            prod_map[item["prod_id"]] = item

        cur.execute(
            """
            SELECT
                prod_id,
                batch_no,
                produced_at,
                expire_at,
                hours_left,
                discount_rate,
                discount_label,
                current_price,
                stock_qty
            FROM v_batch_pricing
            WHERE is_active = TRUE
              AND stock_qty > 0
              AND hours_left > 0
            ORDER BY expire_at ASC, batch_no ASC
            """
        )
        for b in cur.fetchall():
            pid = b["prod_id"]
            if pid in prod_map:
                batch_dict = dict(b)
                batch_dict.pop("prod_id", None)
                prod_map[pid]["batches"].append(batch_dict)

    return serialize_data({"zones": zones, "products": products})


def recharge_balance(user_id: int, amount: Any) -> Dict[str, Any]:
    amt = _to_money(amount, "充值金额")
    if amt <= Decimal("0.00") or amt > Decimal("5000.00"):
        raise HTTPException(status_code=400, detail="单次充值金额须在 0.01 至 5000.00 元之间")

    with get_db_transaction() as cur:
        cur.execute(
            "SELECT user_id FROM member_profile WHERE user_id = %s FOR UPDATE",
            (user_id,),
        )
        if not cur.fetchone():
            raise HTTPException(status_code=403, detail="当前账号无校园会员档案")

        cur.execute(
            "UPDATE member_profile SET balance = balance + %s WHERE user_id = %s",
            (amt, user_id),
        )
        cur.execute(
            """
            SELECT campus_card_no, balance, points, total_spent, member_tier, points_discount_rate
            FROM v_member_summary
            WHERE user_id = %s
            """,
            (user_id,),
        )
        member = dict(cur.fetchone())

    return serialize_data({"message": "充值成功", "member": member})


def get_member_coupons_center(user_id: int) -> Dict[str, Any]:
    with get_db_cursor() as cur:
        cur.execute(
            """
            SELECT points, member_tier, points_discount_rate
            FROM v_member_summary
            WHERE user_id = %s
            """,
            (user_id,),
        )
        ms = cur.fetchone()
        if not ms:
            raise HTTPException(status_code=403, detail="当前账号无校园会员档案")

        disc_rate = float(ms["points_discount_rate"])

        cur.execute(
            """
            SELECT template_id, coupon_title, min_spend, deduct_amount, std_points_cost, valid_days
            FROM coupon_template
            WHERE is_active = TRUE
            ORDER BY min_spend ASC, template_id ASC
            """
        )
        templates = []
        for r in cur.fetchall():
            t = dict(r)
            t["actual_points_cost"] = max(1, int(round(t["std_points_cost"] * disc_rate)))
            templates.append(t)

        cur.execute(
            """
            SELECT
                mc.coupon_id,
                mc.template_id,
                ct.coupon_title,
                ct.min_spend,
                ct.deduct_amount,
                mc.spent_points,
                mc.issued_at,
                (mc.issued_at + (ct.valid_days * INTERVAL '1 day')) AS expire_at,
                CASE
                    WHEN cr.coupon_id IS NOT NULL THEN 'USED'
                    WHEN (mc.issued_at + (ct.valid_days * INTERVAL '1 day')) <= CURRENT_TIMESTAMP THEN 'EXPIRED'
                    ELSE 'UNUSED'
                END AS coupon_status
            FROM member_coupon mc
            JOIN coupon_template ct ON ct.template_id = mc.template_id
            LEFT JOIN coupon_redemption cr ON cr.coupon_id = mc.coupon_id
            WHERE mc.user_id = %s
            ORDER BY
                CASE
                    WHEN cr.coupon_id IS NULL AND (mc.issued_at + (ct.valid_days * INTERVAL '1 day')) > CURRENT_TIMESTAMP THEN 0
                    WHEN cr.coupon_id IS NOT NULL THEN 1
                    ELSE 2
                END,
                mc.coupon_id DESC
            """,
            (user_id,),
        )
        my_coupons = [dict(r) for r in cur.fetchall()]

    return serialize_data(
        {
            "member_tier": ms["member_tier"],
            "points_discount_rate": ms["points_discount_rate"],
            "current_points": ms["points"],
            "templates": templates,
            "my_coupons": my_coupons,
        }
    )


def redeem_coupon(user_id: int, template_id: int) -> Dict[str, Any]:
    with get_db_transaction() as cur:
        cur.execute(
            "SELECT points FROM member_profile WHERE user_id = %s FOR UPDATE",
            (user_id,),
        )
        mp = cur.fetchone()
        if not mp:
            raise HTTPException(status_code=403, detail="当前账号无校园会员档案")

        cur.execute(
            "SELECT points_discount_rate FROM v_member_summary WHERE user_id = %s",
            (user_id,),
        )
        ms = cur.fetchone()
        disc_rate = float(ms["points_discount_rate"])

        cur.execute(
            """
            SELECT template_id, coupon_title, std_points_cost, is_active
            FROM coupon_template
            WHERE template_id = %s
            """,
            (template_id,),
        )
        tpl = cur.fetchone()
        if not tpl or not tpl["is_active"]:
            raise HTTPException(status_code=400, detail="该优惠券档位不存在或已停用")

        spent_points = max(1, int(round(tpl["std_points_cost"] * disc_rate)))
        if mp["points"] < spent_points:
            raise HTTPException(
                status_code=400,
                detail=f"积分不足，兑换需 {spent_points} 积分（当前剩余 {mp['points']} 积分）",
            )

        remaining = mp["points"] - spent_points
        cur.execute(
            "UPDATE member_profile SET points = %s WHERE user_id = %s",
            (remaining, user_id),
        )
        cur.execute(
            """
            INSERT INTO member_coupon (user_id, template_id, spent_points)
            VALUES (%s, %s, %s)
            RETURNING coupon_id
            """,
            (user_id, template_id, spent_points),
        )
        cid = cur.fetchone()["coupon_id"]

    return {
        "message": "优惠券兑换成功",
        "coupon_id": cid,
        "spent_points": spent_points,
        "remaining_points": remaining,
    }


def create_order(
    user_id: int,
    items: List[Dict[str, Any]],
    coupon_id: Optional[int],
) -> Dict[str, Any]:
    if not items:
        raise HTTPException(status_code=400, detail="购物篮不能为空")

    merged: Dict[tuple, int] = {}
    for raw_item in items:
        pid = int(raw_item["prod_id"])
        bno = _require_str(str(raw_item["batch_no"]), "批次号", 32)
        qty = int(raw_item["qty"])
        if qty <= 0:
            raise HTTPException(status_code=400, detail="购买商品件数必须大于 0")
        key = (pid, bno)
        merged[key] = merged.get(key, 0) + qty

    sorted_keys = sorted(merged.keys())

    with get_db_transaction() as cur:
        locked_lines: List[Dict[str, Any]] = []
        items_subtotal = Decimal("0.00")

        for pid, bno in sorted_keys:
            req_qty = merged[(pid, bno)]
            cur.execute(
                """
                SELECT prod_id, batch_no, produced_at, stock_qty
                FROM inventory_batch
                WHERE prod_id = %s AND batch_no = %s
                FOR UPDATE
                """,
                (pid, bno),
            )
            batch_row = cur.fetchone()
            if not batch_row:
                raise HTTPException(status_code=400, detail=f"所选商品批次 ({bno}) 不存在")

            cur.execute(
                """
                SELECT
                    p.prod_name,
                    p.retail_price,
                    p.shelf_life_hours,
                    p.is_active,
                    ROUND(
                        CAST(
                            EXTRACT(EPOCH FROM ((%s::TIMESTAMP + (p.shelf_life_hours * INTERVAL '1 hour')) - CURRENT_TIMESTAMP)) / 3600.0
                            AS NUMERIC
                        ),
                        2
                    ) AS hours_left
                FROM fresh_product p
                WHERE p.prod_id = %s
                """,
                (batch_row["produced_at"], pid),
            )
            prod_row = cur.fetchone()
            if not prod_row or not prod_row["is_active"]:
                raise HTTPException(status_code=400, detail="购物篮中含有已下架商品，请移除后重试")

            hours_left = Decimal(str(prod_row["hours_left"]))
            if hours_left <= Decimal("0"):
                raise HTTPException(
                    status_code=400,
                    detail=f"商品「{prod_row['prod_name']}」批次 {bno} 已过保质期，无法购买",
                )

            if batch_row["stock_qty"] < req_qty:
                raise HTTPException(
                    status_code=400,
                    detail=f"商品「{prod_row['prod_name']}」批次 {bno} 库存不足（剩余 {batch_row['stock_qty']} 件）",
                )

            disc_rate = _compute_discount_rate(hours_left)
            unit_price = (Decimal(str(prod_row["retail_price"])) * disc_rate).quantize(
                Decimal("0.01"), rounding=ROUND_HALF_UP
            )
            line_amt = unit_price * Decimal(req_qty)
            items_subtotal += line_amt
            locked_lines.append(
                {
                    "prod_id": pid,
                    "batch_no": bno,
                    "qty": req_qty,
                    "unit_price_snapshot": unit_price,
                }
            )

        cur.execute(
            "SELECT balance, points FROM member_profile WHERE user_id = %s FOR UPDATE",
            (user_id,),
        )
        member_row = cur.fetchone()
        if not member_row:
            raise HTTPException(status_code=403, detail="当前账号无校园会员档案")

        coupon_deduct = Decimal("0.00")
        if coupon_id is not None:
            cur.execute(
                """
                SELECT coupon_id, user_id, template_id, issued_at
                FROM member_coupon
                WHERE coupon_id = %s
                FOR UPDATE
                """,
                (coupon_id,),
            )
            mc = cur.fetchone()
            if not mc or mc["user_id"] != user_id:
                raise HTTPException(status_code=400, detail="所选优惠券不存在或不属于当前账号")

            cur.execute("SELECT 1 FROM coupon_redemption WHERE coupon_id = %s", (coupon_id,))
            if cur.fetchone():
                raise HTTPException(status_code=400, detail="该优惠券已被核销使用")

            cur.execute(
                """
                SELECT
                    ct.min_spend,
                    ct.deduct_amount,
                    ((%s::TIMESTAMP + (ct.valid_days * INTERVAL '1 day')) > CURRENT_TIMESTAMP) AS is_valid_time
                FROM coupon_template ct
                WHERE ct.template_id = %s
                """,
                (mc["issued_at"], mc["template_id"]),
            )
            ct = cur.fetchone()
            if not ct or not ct["is_valid_time"]:
                raise HTTPException(status_code=400, detail="所选优惠券已过有效期")

            min_spend = Decimal(str(ct["min_spend"]))
            if items_subtotal < min_spend:
                raise HTTPException(
                    status_code=400,
                    detail=f"商品折后小计 ¥{items_subtotal} 未达到优惠券满 ¥{min_spend} 使用门槛",
                )
            coupon_deduct = Decimal(str(ct["deduct_amount"]))

        pay_amount = (items_subtotal - coupon_deduct).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
        if pay_amount < Decimal("0.00"):
            pay_amount = Decimal("0.00")

        current_balance = Decimal(str(member_row["balance"]))
        if current_balance < pay_amount:
            raise HTTPException(
                status_code=400,
                detail=f"储值账户余额不足（应付 ¥{pay_amount}，当前余额 ¥{current_balance}），请先充值",
            )

        cur.execute(
            """
            SELECT 'FS-' || to_char(CURRENT_TIMESTAMP, 'YYYYMMDD') || '-' ||
                   LPAD(CAST(nextval('seq_order_no') AS VARCHAR), 4, '0') AS order_no
            """
        )
        order_no = cur.fetchone()["order_no"]

        cur.execute(
            """
            INSERT INTO purchase_order (order_no, user_id, pay_amount)
            VALUES (%s, %s, %s)
            """,
            (order_no, user_id, pay_amount),
        )

        cur.execute("SELECT set_config('freshshell.change_type', %s, true)", ("ORDER_OUT",))
        for idx, line in enumerate(locked_lines, start=1):
            cur.execute(
                """
                UPDATE inventory_batch
                SET stock_qty = stock_qty - %s,
                    version = version + 1
                WHERE prod_id = %s AND batch_no = %s
                """,
                (line["qty"], line["prod_id"], line["batch_no"]),
            )
            cur.execute(
                """
                INSERT INTO order_item (order_no, line_no, prod_id, batch_no, qty, unit_price_snapshot)
                VALUES (%s, %s, %s, %s, %s, %s)
                """,
                (
                    order_no,
                    idx,
                    line["prod_id"],
                    line["batch_no"],
                    line["qty"],
                    line["unit_price_snapshot"],
                ),
            )

        if coupon_id is not None:
            cur.execute(
                """
                INSERT INTO coupon_redemption (coupon_id, order_no)
                VALUES (%s, %s)
                """,
                (coupon_id, order_no),
            )

        earned_points = int(math.floor(pay_amount))
        cur.execute(
            """
            UPDATE member_profile
            SET balance = balance - %s,
                points = points + %s
            WHERE user_id = %s
            """,
            (pay_amount, earned_points, user_id),
        )

    return serialize_data(
        {
            "message": "下单结算成功",
            "order_no": order_no,
            "items_subtotal": items_subtotal,
            "coupon_deduct": coupon_deduct,
            "pay_amount": pay_amount,
            "earned_points": earned_points,
        }
    )


def _attach_order_items(cur, orders: List[Dict[str, Any]]) -> None:
    if not orders:
        return
    order_nos = [o["order_no"] for o in orders]
    order_map = {o["order_no"]: o for o in orders}
    for o in orders:
        o["items"] = []

    placeholders = ",".join(["%s"] * len(order_nos))
    cur.execute(
        f"""
        SELECT
            oi.order_no,
            oi.line_no,
            oi.prod_id,
            p.prod_name,
            p.unit_spec,
            oi.batch_no,
            oi.qty,
            oi.unit_price_snapshot,
            CAST((oi.qty * oi.unit_price_snapshot) AS NUMERIC(10,2)) AS line_subtotal,
            fr.freshness_score,
            fr.review_text,
            fr.reviewed_at
        FROM order_item oi
        JOIN fresh_product p ON p.prod_id = oi.prod_id
        LEFT JOIN freshness_review fr
               ON fr.order_no = oi.order_no AND fr.line_no = oi.line_no
        WHERE oi.order_no IN ({placeholders})
        ORDER BY oi.order_no DESC, oi.line_no ASC
        """,
        tuple(order_nos),
    )
    for r in cur.fetchall():
        review = None
        if r["freshness_score"] is not None:
            review = {
                "freshness_score": r["freshness_score"],
                "review_text": r["review_text"],
                "reviewed_at": r["reviewed_at"],
            }
        order_map[r["order_no"]]["items"].append(
            {
                "line_no": r["line_no"],
                "prod_id": r["prod_id"],
                "prod_name": r["prod_name"],
                "unit_spec": r["unit_spec"],
                "batch_no": r["batch_no"],
                "qty": r["qty"],
                "unit_price_snapshot": r["unit_price_snapshot"],
                "line_subtotal": r["line_subtotal"],
                "review": review,
            }
        )


def list_customer_orders(user_id: int) -> Dict[str, Any]:
    with get_db_cursor() as cur:
        cur.execute(
            """
            SELECT
                order_no,
                created_at,
                items_subtotal,
                coupon_deduct,
                pay_amount,
                earned_points,
                order_status,
                refund_reason,
                refunded_at
            FROM v_order_summary
            WHERE user_id = %s
            ORDER BY created_at DESC, order_no DESC
            """,
            (user_id,),
        )
        orders = [dict(r) for r in cur.fetchall()]
        _attach_order_items(cur, orders)

    return serialize_data({"orders": orders})


def refund_order(user_id: int, order_no: str, refund_reason: str) -> Dict[str, Any]:
    reason = _require_str(refund_reason, "退货原因", 128)
    ono = _require_str(order_no, "订单号", 24)

    with get_db_transaction() as cur:
        cur.execute(
            """
            SELECT order_no, user_id, pay_amount
            FROM purchase_order
            WHERE order_no = %s
            FOR UPDATE
            """,
            (ono,),
        )
        po = cur.fetchone()
        if not po or po["user_id"] != user_id:
            raise HTTPException(status_code=404, detail="订单不存在或不属于当前账号")

        cur.execute("SELECT 1 FROM order_refund WHERE order_no = %s", (ono,))
        if cur.fetchone():
            raise HTTPException(status_code=400, detail="该订单已办理过整单退货，请勿重复提交")

        cur.execute(
            "SELECT balance, points FROM member_profile WHERE user_id = %s FOR UPDATE",
            (user_id,),
        )
        mp = cur.fetchone()
        pay_amount = Decimal(str(po["pay_amount"]))
        earned_points = int(math.floor(pay_amount))

        if mp["points"] < earned_points:
            raise HTTPException(
                status_code=400,
                detail=f"该订单赠送的 {earned_points} 积分已被兑换使用（当前剩余 {mp['points']} 积分），无法办理整单退货",
            )

        cur.execute(
            """
            SELECT prod_id, batch_no, qty
            FROM order_item
            WHERE order_no = %s
            ORDER BY prod_id ASC, batch_no ASC
            """,
            (ono,),
        )
        order_items = cur.fetchall()

        for item in order_items:
            cur.execute(
                """
                SELECT 1 FROM inventory_batch
                WHERE prod_id = %s AND batch_no = %s
                FOR UPDATE
                """,
                (item["prod_id"], item["batch_no"]),
            )

        cur.execute("SELECT set_config('freshshell.change_type', %s, true)", ("REFUND_IN",))
        for item in order_items:
            cur.execute(
                """
                UPDATE inventory_batch
                SET stock_qty = stock_qty + %s,
                    version = version + 1
                WHERE prod_id = %s AND batch_no = %s
                """,
                (item["qty"], item["prod_id"], item["batch_no"]),
            )

        cur.execute("DELETE FROM coupon_redemption WHERE order_no = %s", (ono,))

        cur.execute(
            """
            UPDATE member_profile
            SET balance = balance + %s,
                points = points - %s
            WHERE user_id = %s
            """,
            (pay_amount, earned_points, user_id),
        )

        cur.execute(
            """
            INSERT INTO order_refund (order_no, refund_reason)
            VALUES (%s, %s)
            """,
            (ono, reason),
        )

    return serialize_data(
        {
            "message": "整单退货已完成，货款与批次库存已原路退回",
            "order_no": ono,
            "refund_amount": pay_amount,
            "clawback_points": earned_points,
        }
    )


def submit_freshness_review(
    user_id: int,
    order_no: str,
    line_no: int,
    freshness_score: int,
    review_text: str,
) -> Dict[str, Any]:
    ono = _require_str(order_no, "订单号", 24)
    text = _require_str(review_text, "评价内容", 256)
    score = int(freshness_score)
    if score < 1 or score > 5:
        raise HTTPException(status_code=400, detail="鲜度评分须在 1 至 5 星之间")

    with get_db_transaction() as cur:
        cur.execute(
            "SELECT user_id FROM purchase_order WHERE order_no = %s FOR UPDATE",
            (ono,),
        )
        po = cur.fetchone()
        if not po or po["user_id"] != user_id:
            raise HTTPException(status_code=404, detail="订单不存在或不属于当前账号")

        cur.execute("SELECT 1 FROM order_refund WHERE order_no = %s", (ono,))
        if cur.fetchone():
            raise HTTPException(status_code=400, detail="已退货订单不可提交鲜度评价")

        cur.execute(
            "SELECT 1 FROM order_item WHERE order_no = %s AND line_no = %s",
            (ono, int(line_no)),
        )
        if not cur.fetchone():
            raise HTTPException(status_code=404, detail="对应的订单批次明细不存在")

        cur.execute(
            "SELECT 1 FROM freshness_review WHERE order_no = %s AND line_no = %s",
            (ono, int(line_no)),
        )
        if cur.fetchone():
            raise HTTPException(status_code=400, detail="该批次明细已提交过鲜度评价")

        cur.execute(
            """
            INSERT INTO freshness_review (order_no, line_no, freshness_score, review_text)
            VALUES (%s, %s, %s, %s)
            """,
            (ono, int(line_no), score, text),
        )

    return {"message": "评价提交成功"}


def list_staff_batches(zone_code: Optional[str] = None) -> Dict[str, Any]:
    with get_db_cursor() as cur:
        if zone_code and zone_code.strip():
            cur.execute(
                """
                SELECT *
                FROM v_batch_pricing
                WHERE zone_code = %s
                ORDER BY hours_left ASC, prod_id ASC, batch_no ASC
                """,
                (zone_code.strip(),),
            )
        else:
            cur.execute(
                """
                SELECT *
                FROM v_batch_pricing
                ORDER BY hours_left ASC, prod_id ASC, batch_no ASC
                """
            )
        batches = [dict(r) for r in cur.fetchall()]
    return serialize_data({"batches": batches})


def create_inventory_batch(
    prod_id: int,
    batch_no: str,
    produced_at: str,
    initial_qty: int,
    unit_cost: Any,
) -> Dict[str, Any]:
    bno = _require_str(batch_no, "进货批次号", 32)
    prod_dt = _parse_datetime(produced_at, "生产时刻")
    qty = int(initial_qty)
    if qty <= 0:
        raise HTTPException(status_code=400, detail="入库件数必须大于 0")
    cost = _to_money(unit_cost, "进货单价")
    if cost < Decimal("0.00"):
        raise HTTPException(status_code=400, detail="进货单价不能为负数")

    try:
        with get_db_transaction() as cur:
            cur.execute("SELECT 1 FROM fresh_product WHERE prod_id = %s", (int(prod_id),))
            if not cur.fetchone():
                raise HTTPException(status_code=404, detail="所选商品不存在")

            cur.execute(
                "SELECT 1 FROM inventory_batch WHERE prod_id = %s AND batch_no = %s",
                (int(prod_id), bno),
            )
            if cur.fetchone():
                raise HTTPException(status_code=409, detail="该商品下已存在相同批次号")

            cur.execute("SELECT set_config('freshshell.change_type', %s, true)", ("INIT_IN",))
            cur.execute(
                """
                INSERT INTO inventory_batch
                    (prod_id, batch_no, produced_at, initial_qty, stock_qty, unit_cost, version)
                VALUES (%s, %s, %s, %s, %s, %s, 1)
                """,
                (int(prod_id), bno, prod_dt, qty, qty, cost),
            )
    except psycopg2.IntegrityError as exc:
        raise HTTPException(status_code=409, detail="该商品批次号已存在或参数冲突") from exc

    return {"message": "入库成功", "prod_id": int(prod_id), "batch_no": bno}


def update_batch_stock(
    prod_id: int,
    batch_no: str,
    new_qty: int,
    change_type: str,
    expected_version: int,
) -> Dict[str, Any]:
    bno = _require_str(batch_no, "批次号", 32)
    ctype = (change_type or "").strip().upper()
    if ctype not in VALID_MANUAL_STOCK_TYPES:
        raise HTTPException(status_code=400, detail="库存变动类型仅支持 SPOILAGE（报损）或 ADJUST（盘点调整）")

    target_qty = int(new_qty)
    if target_qty < 0:
        raise HTTPException(status_code=400, detail="调整后的库存件数不能小于 0")

    with get_db_transaction() as cur:
        cur.execute(
            """
            SELECT stock_qty, version
            FROM inventory_batch
            WHERE prod_id = %s AND batch_no = %s
            FOR UPDATE
            """,
            (int(prod_id), bno),
        )
        row = cur.fetchone()
        if not row:
            raise HTTPException(status_code=404, detail="目标商品批次不存在")

        if row["version"] != int(expected_version):
            raise HTTPException(
                status_code=409,
                detail="该批次库存刚发生变动，请刷新列表后重试",
            )

        old_qty = row["stock_qty"]
        if ctype == "SPOILAGE" and target_qty >= old_qty:
            raise HTTPException(
                status_code=400,
                detail=f"报损后的剩余库存（{target_qty}）须小于当前库存（{old_qty}）",
            )
        if ctype == "ADJUST" and target_qty == old_qty:
            raise HTTPException(status_code=400, detail="盘点调整后的件数与当前库存相同，无需变更")

        new_ver = row["version"] + 1
        cur.execute("SELECT set_config('freshshell.change_type', %s, true)", (ctype,))
        cur.execute(
            """
            UPDATE inventory_batch
            SET stock_qty = %s,
                version = %s
            WHERE prod_id = %s AND batch_no = %s
            """,
            (target_qty, new_ver, int(prod_id), bno),
        )

    return {
        "message": "库存更新成功",
        "old_qty": old_qty,
        "new_qty": target_qty,
        "new_version": new_ver,
    }


def list_stock_logs(
    change_type: Optional[str] = None,
    prod_id: Optional[int] = None,
    limit: int = 100,
) -> Dict[str, Any]:
    safe_limit = max(1, min(int(limit), 300))
    clauses: List[str] = []
    params: List[Any] = []

    if change_type and change_type.strip():
        clauses.append("l.change_type = %s")
        params.append(change_type.strip().upper())
    if prod_id is not None:
        clauses.append("l.prod_id = %s")
        params.append(int(prod_id))

    where_sql = ("WHERE " + " AND ".join(clauses)) if clauses else ""
    params.append(safe_limit)

    with get_db_cursor() as cur:
        cur.execute(
            f"""
            SELECT
                l.log_id,
                l.prod_id,
                p.prod_name,
                l.batch_no,
                l.change_type,
                l.old_qty,
                l.new_qty,
                (l.new_qty - l.old_qty) AS delta_qty,
                l.changed_at
            FROM batch_stock_log l
            JOIN fresh_product p ON p.prod_id = l.prod_id
            {where_sql}
            ORDER BY l.log_id DESC
            LIMIT %s
            """,
            tuple(params),
        )
        logs = [dict(r) for r in cur.fetchall()]

    return serialize_data({"logs": logs})


def list_staff_orders() -> Dict[str, Any]:
    with get_db_cursor() as cur:
        cur.execute(
            """
            SELECT
                vo.order_no,
                vo.user_id,
                u.username,
                u.real_name,
                mp.campus_card_no,
                vo.created_at,
                vo.items_subtotal,
                vo.coupon_deduct,
                vo.pay_amount,
                vo.earned_points,
                vo.order_status,
                vo.refund_reason,
                vo.refunded_at
            FROM v_order_summary vo
            JOIN sys_user u ON u.user_id = vo.user_id
            JOIN member_profile mp ON mp.user_id = vo.user_id
            ORDER BY vo.created_at DESC, vo.order_no DESC
            LIMIT 100
            """
        )
        orders = [dict(r) for r in cur.fetchall()]
        _attach_order_items(cur, orders)

    return serialize_data({"orders": orders})


def list_staff_reviews() -> Dict[str, Any]:
    with get_db_cursor() as cur:
        cur.execute(
            """
            SELECT
                fr.order_no,
                fr.line_no,
                oi.prod_id,
                p.prod_name,
                oi.batch_no,
                s.supplier_name,
                u.real_name AS customer_name,
                fr.freshness_score,
                fr.review_text,
                fr.reviewed_at
            FROM freshness_review fr
            JOIN order_item oi ON oi.order_no = fr.order_no AND oi.line_no = fr.line_no
            JOIN purchase_order po ON po.order_no = oi.order_no
            JOIN sys_user u ON u.user_id = po.user_id
            JOIN fresh_product p ON p.prod_id = oi.prod_id
            JOIN supplier s ON s.supplier_id = p.supplier_id
            ORDER BY fr.reviewed_at DESC
            """
        )
        reviews = [dict(r) for r in cur.fetchall()]

    return serialize_data({"reviews": reviews})


def get_schedules_by_date(work_date_str: Optional[str] = None) -> Dict[str, Any]:
    with get_db_cursor() as cur:
        if work_date_str and work_date_str.strip():
            target_date = _parse_date(work_date_str, "排班日期")
        else:
            cur.execute("SELECT CURRENT_DATE AS today")
            target_date = cur.fetchone()["today"]

        cur.execute(
            """
            SELECT zone_code, zone_name, zone_location, zone_remark
            FROM shelf_zone
            ORDER BY zone_code ASC
            """
        )
        zones = [dict(r) for r in cur.fetchall()]

        cur.execute(
            """
            SELECT
                s.work_date,
                s.shift_slot,
                z.zone_code,
                sz.zone_name,
                s.staff_user_id,
                sp.staff_no,
                u.real_name,
                sp.staff_role
            FROM staff_shift_duty s
            JOIN staff_daily_zone z
              ON z.work_date = s.work_date AND z.staff_user_id = s.staff_user_id
            JOIN shelf_zone sz ON sz.zone_code = z.zone_code
            JOIN staff_profile sp ON sp.user_id = s.staff_user_id
            JOIN sys_user u ON u.user_id = s.staff_user_id
            WHERE s.work_date = %s
            ORDER BY
                CASE s.shift_slot
                    WHEN 'MORNING' THEN 1
                    WHEN 'AFTERNOON' THEN 2
                    ELSE 3
                END,
                z.zone_code ASC
            """,
            (target_date,),
        )
        duties = [dict(r) for r in cur.fetchall()]

        cur.execute(
            """
            SELECT
                dz.work_date,
                dz.staff_user_id,
                u.real_name,
                dz.zone_code,
                sz.zone_name
            FROM staff_daily_zone dz
            JOIN sys_user u ON u.user_id = dz.staff_user_id
            JOIN shelf_zone sz ON sz.zone_code = dz.zone_code
            WHERE dz.work_date = %s
            ORDER BY dz.zone_code ASC, dz.staff_user_id ASC
            """,
            (target_date,),
        )
        daily_zones = [dict(r) for r in cur.fetchall()]

    return serialize_data(
        {
            "work_date": target_date,
            "zones": zones,
            "duties": duties,
            "daily_zones": daily_zones,
        }
    )

def list_zones() -> Dict[str, Any]:
    with get_db_cursor() as cur:
        cur.execute(
            """
            SELECT zone_code, zone_name, zone_location, zone_remark
            FROM shelf_zone
            ORDER BY zone_code ASC
            """
        )
        return serialize_data({"zones": [dict(r) for r in cur.fetchall()]})


def create_zone(zone_code: str, zone_name: str, zone_location: str, zone_remark: str) -> Dict[str, Any]:
    zcode = _require_str(zone_code, "分区编码", 16).upper()
    zname = _require_str(zone_name, "分区名称", 32)
    zloc = _require_str(zone_location, "陈列位置", 64)
    zrem = _require_str(zone_remark, "温控与备注", 64)

    try:
        with get_db_transaction() as cur:
            cur.execute(
                """
                INSERT INTO shelf_zone (zone_code, zone_name, zone_location, zone_remark)
                VALUES (%s, %s, %s, %s)
                """,
                (zcode, zname, zloc, zrem),
            )
    except psycopg2.IntegrityError as exc:
        raise HTTPException(status_code=400, detail="分区编码或分区名称已存在") from exc

    return {"message": "货架分区创建成功"}


def update_zone(zone_code: str, zone_name: str, zone_location: str, zone_remark: str) -> Dict[str, Any]:
    zcode = _require_str(zone_code, "分区编码", 16).upper()
    zname = _require_str(zone_name, "分区名称", 32)
    zloc = _require_str(zone_location, "陈列位置", 64)
    zrem = _require_str(zone_remark, "温控与备注", 64)

    try:
        with get_db_transaction() as cur:
            cur.execute(
                """
                UPDATE shelf_zone
                SET zone_name = %s, zone_location = %s, zone_remark = %s
                WHERE zone_code = %s
                """,
                (zname, zloc, zrem, zcode),
            )
            if cur.rowcount == 0:
                raise HTTPException(status_code=404, detail="目标货架分区不存在")
    except psycopg2.IntegrityError as exc:
        raise HTTPException(status_code=400, detail="分区名称与其他分区重复") from exc

    return {"message": "货架分区已更新"}


def list_suppliers() -> Dict[str, Any]:
    with get_db_cursor() as cur:
        cur.execute(
            """
            SELECT supplier_id, supplier_name, contact_name, contact_phone
            FROM supplier
            ORDER BY supplier_id ASC
            """
        )
        return serialize_data({"suppliers": [dict(r) for r in cur.fetchall()]})


def create_supplier(supplier_name: str, contact_name: str, contact_phone: str) -> Dict[str, Any]:
    sname = _require_str(supplier_name, "供货商名称", 64)
    cname = _require_str(contact_name, "联系人", 32)
    cphone = _require_str(contact_phone, "联系电话", 20)

    try:
        with get_db_transaction() as cur:
            cur.execute(
                """
                INSERT INTO supplier (supplier_name, contact_name, contact_phone)
                VALUES (%s, %s, %s)
                RETURNING supplier_id
                """,
                (sname, cname, cphone),
            )
            sid = cur.fetchone()["supplier_id"]
    except psycopg2.IntegrityError as exc:
        raise HTTPException(status_code=400, detail="供货商名称已存在") from exc

    return {"message": "供货商创建成功", "supplier_id": sid}


def update_supplier(supplier_id: int, supplier_name: str, contact_name: str, contact_phone: str) -> Dict[str, Any]:
    sname = _require_str(supplier_name, "供货商名称", 64)
    cname = _require_str(contact_name, "联系人", 32)
    cphone = _require_str(contact_phone, "联系电话", 20)

    try:
        with get_db_transaction() as cur:
            cur.execute(
                """
                UPDATE supplier
                SET supplier_name = %s, contact_name = %s, contact_phone = %s
                WHERE supplier_id = %s
                """,
                (sname, cname, cphone, int(supplier_id)),
            )
            if cur.rowcount == 0:
                raise HTTPException(status_code=404, detail="目标供货商不存在")
    except psycopg2.IntegrityError as exc:
        raise HTTPException(status_code=400, detail="供货商名称与其他记录重复") from exc

    return {"message": "供货商信息已更新"}


def list_all_products() -> Dict[str, Any]:
    with get_db_cursor() as cur:
        cur.execute(
            """
            SELECT
                p.prod_id,
                p.prod_name,
                p.zone_code,
                z.zone_name,
                p.supplier_id,
                s.supplier_name,
                p.unit_spec,
                p.retail_price,
                p.shelf_life_hours,
                p.is_active
            FROM fresh_product p
            JOIN shelf_zone z ON z.zone_code = p.zone_code
            JOIN supplier s ON s.supplier_id = p.supplier_id
            ORDER BY p.prod_id ASC
            """
        )
        return serialize_data({"products": [dict(r) for r in cur.fetchall()]})


def create_product(
    prod_name: str,
    zone_code: str,
    supplier_id: int,
    unit_spec: str,
    retail_price: Any,
    shelf_life_hours: int,
    is_active: bool,
) -> Dict[str, Any]:
    pname = _require_str(prod_name, "商品名称", 64)
    zcode = _require_str(zone_code, "所属分区", 16).upper()
    uspec = _require_str(unit_spec, "包装规格", 32)
    rprice = _to_money(retail_price, "标准零售价")
    if rprice <= Decimal("0.00"):
        raise HTTPException(status_code=400, detail="标准零售价必须大于 0")
    shours = int(shelf_life_hours)
    if shours <= 0:
        raise HTTPException(status_code=400, detail="保质期小时数必须大于 0")

    try:
        with get_db_transaction() as cur:
            cur.execute(
                """
                INSERT INTO fresh_product
                    (prod_name, zone_code, supplier_id, unit_spec, retail_price, shelf_life_hours, is_active)
                VALUES (%s, %s, %s, %s, %s, %s, %s)
                RETURNING prod_id
                """,
                (pname, zcode, int(supplier_id), uspec, rprice, shours, bool(is_active)),
            )
            pid = cur.fetchone()["prod_id"]
    except psycopg2.IntegrityError as exc:
        raise HTTPException(status_code=400, detail="商品名称重复或关联分区/供货商不存在") from exc

    return {"message": "生鲜商品创建成功", "prod_id": pid}


def update_product(
    prod_id: int,
    prod_name: str,
    zone_code: str,
    supplier_id: int,
    unit_spec: str,
    retail_price: Any,
    shelf_life_hours: int,
    is_active: bool,
) -> Dict[str, Any]:
    pname = _require_str(prod_name, "商品名称", 64)
    zcode = _require_str(zone_code, "所属分区", 16).upper()
    uspec = _require_str(unit_spec, "包装规格", 32)
    rprice = _to_money(retail_price, "标准零售价")
    if rprice <= Decimal("0.00"):
        raise HTTPException(status_code=400, detail="标准零售价必须大于 0")
    shours = int(shelf_life_hours)
    if shours <= 0:
        raise HTTPException(status_code=400, detail="保质期小时数必须大于 0")

    try:
        with get_db_transaction() as cur:
            cur.execute(
                """
                UPDATE fresh_product
                SET prod_name = %s,
                    zone_code = %s,
                    supplier_id = %s,
                    unit_spec = %s,
                    retail_price = %s,
                    shelf_life_hours = %s,
                    is_active = %s
                WHERE prod_id = %s
                """,
                (pname, zcode, int(supplier_id), uspec, rprice, shours, bool(is_active), int(prod_id)),
            )
            if cur.rowcount == 0:
                raise HTTPException(status_code=404, detail="目标商品不存在")
    except psycopg2.IntegrityError as exc:
        raise HTTPException(status_code=400, detail="商品名称重复或关联分区/供货商无效") from exc

    return {"message": "商品信息已更新"}


def list_all_coupon_templates() -> Dict[str, Any]:
    with get_db_cursor() as cur:
        cur.execute(
            """
            SELECT template_id, coupon_title, min_spend, deduct_amount, std_points_cost, valid_days, is_active
            FROM coupon_template
            ORDER BY template_id ASC
            """
        )
        return serialize_data({"templates": [dict(r) for r in cur.fetchall()]})


def create_coupon_template(
    coupon_title: str,
    min_spend: Any,
    deduct_amount: Any,
    std_points_cost: int,
    valid_days: int,
    is_active: bool,
) -> Dict[str, Any]:
    title = _require_str(coupon_title, "优惠券标题", 64)
    mspend = _to_money(min_spend, "最低消费门槛")
    deduct = _to_money(deduct_amount, "立减金额")
    if deduct <= Decimal("0.00") or deduct > mspend:
        raise HTTPException(status_code=400, detail="立减金额必须大于 0 且不能超过最低消费门槛")
    pts = int(std_points_cost)
    vdays = int(valid_days)
    if pts <= 0 or vdays <= 0:
        raise HTTPException(status_code=400, detail="标准兑换积分与有效天数均须大于 0")

    try:
        with get_db_transaction() as cur:
            cur.execute(
                """
                INSERT INTO coupon_template
                    (coupon_title, min_spend, deduct_amount, std_points_cost, valid_days, is_active)
                VALUES (%s, %s, %s, %s, %s, %s)
                RETURNING template_id
                """,
                (title, mspend, deduct, pts, vdays, bool(is_active)),
            )
            tid = cur.fetchone()["template_id"]
    except psycopg2.IntegrityError as exc:
        raise HTTPException(status_code=400, detail="优惠券标题已存在") from exc

    return {"message": "优惠券档位创建成功", "template_id": tid}


def update_coupon_template(
    template_id: int,
    coupon_title: str,
    min_spend: Any,
    deduct_amount: Any,
    std_points_cost: int,
    valid_days: int,
    is_active: bool,
) -> Dict[str, Any]:
    title = _require_str(coupon_title, "优惠券标题", 64)
    mspend = _to_money(min_spend, "最低消费门槛")
    deduct = _to_money(deduct_amount, "立减金额")
    if deduct <= Decimal("0.00") or deduct > mspend:
        raise HTTPException(status_code=400, detail="立减金额必须大于 0 且不能超过最低消费门槛")
    pts = int(std_points_cost)
    vdays = int(valid_days)
    if pts <= 0 or vdays <= 0:
        raise HTTPException(status_code=400, detail="标准兑换积分与有效天数均须大于 0")

    try:
        with get_db_transaction() as cur:
            cur.execute(
                """
                UPDATE coupon_template
                SET coupon_title = %s,
                    min_spend = %s,
                    deduct_amount = %s,
                    std_points_cost = %s,
                    valid_days = %s,
                    is_active = %s
                WHERE template_id = %s
                """,
                (title, mspend, deduct, pts, vdays, bool(is_active), int(template_id)),
            )
            if cur.rowcount == 0:
                raise HTTPException(status_code=404, detail="目标优惠券模板不存在")
    except psycopg2.IntegrityError as exc:
        raise HTTPException(status_code=400, detail="优惠券标题与其他档位重复") from exc

    return {"message": "优惠券档位已更新"}


def list_all_staff() -> Dict[str, Any]:
    with get_db_cursor() as cur:
        cur.execute(
            """
            SELECT
                u.user_id,
                u.username,
                u.real_name,
                u.phone,
                sp.staff_no,
                sp.staff_role,
                sp.hire_date,
                (mp.user_id IS NOT NULL) AS is_also_member,
                COALESCE(mp.campus_card_no, '') AS campus_card_no
            FROM staff_profile sp
            JOIN sys_user u ON u.user_id = sp.user_id
            LEFT JOIN member_profile mp ON mp.user_id = sp.user_id
            ORDER BY
                CASE sp.staff_role WHEN 'MANAGER' THEN 0 ELSE 1 END,
                u.user_id ASC
            """
        )
        return serialize_data({"staff": [dict(r) for r in cur.fetchall()]})


def register_staff(
    bind_existing_username: Optional[str],
    username: Optional[str],
    password: Optional[str],
    real_name: Optional[str],
    phone: Optional[str],
    staff_no: str,
    staff_role: str,
    hire_date: str,
) -> Dict[str, Any]:
    sno = _require_str(staff_no, "员工工号", 20)
    srole = (staff_role or "").strip().upper()
    if srole not in VALID_STAFF_ROLES:
        raise HTTPException(status_code=400, detail="员工职务仅支持 CLERK（店员）或 MANAGER（店长）")
    hdate = _parse_date(hire_date, "入职日期")
    bind_uname = (bind_existing_username or "").strip()

    try:
        with get_db_transaction() as cur:
            cur.execute("SELECT 1 FROM staff_profile WHERE staff_no = %s", (sno,))
            if cur.fetchone():
                raise HTTPException(status_code=400, detail="该员工工号已存在")

            if bind_uname:
                cur.execute(
                    "SELECT user_id FROM sys_user WHERE username = %s FOR UPDATE",
                    (bind_uname,),
                )
                existing = cur.fetchone()
                if not existing:
                    raise HTTPException(status_code=404, detail=f"未找到登录账号「{bind_uname}」")
                uid = existing["user_id"]

                cur.execute("SELECT 1 FROM staff_profile WHERE user_id = %s", (uid,))
                if cur.fetchone():
                    raise HTTPException(status_code=400, detail="该账号已具备门店员工身份，请勿重复登记")
            else:
                uname = _require_str(username, "登录账号", 32)
                rname = _require_str(real_name, "真实姓名", 32)
                ph = _require_str(phone, "手机号码", 20)
                pwd_hash = hash_password(password or "")

                cur.execute(
                    """
                    INSERT INTO sys_user (username, password_hash, real_name, phone)
                    VALUES (%s, %s, %s, %s)
                    RETURNING user_id
                    """,
                    (uname, pwd_hash, rname, ph),
                )
                uid = cur.fetchone()["user_id"]

            cur.execute(
                """
                INSERT INTO staff_profile (user_id, staff_no, staff_role, hire_date)
                VALUES (%s, %s, %s, %s)
                """,
                (uid, sno, srole, hdate),
            )
    except psycopg2.IntegrityError as exc:
        raise HTTPException(status_code=400, detail="账号、手机号或员工工号与现有记录冲突") from exc

    return {"message": "员工登记成功", "user_id": uid}


def assign_shift_schedule(
    work_date_str: str,
    shift_slot: str,
    zone_code: str,
    staff_user_id: int,
) -> Dict[str, Any]:
    wdate = _parse_date(work_date_str, "排班日期")
    slot = (shift_slot or "").strip().upper()
    if slot not in VALID_SHIFT_SLOTS:
        raise HTTPException(status_code=400, detail="班次仅支持 MORNING / AFTERNOON / EVENING")
    zcode = _require_str(zone_code, "货架分区", 16).upper()
    suid = int(staff_user_id)

    with get_db_transaction() as cur:
        cur.execute(
            "SELECT zone_name FROM shelf_zone WHERE zone_code = %s FOR UPDATE",
            (zcode,),
        )
        zone_row = cur.fetchone()
        if not zone_row:
            raise HTTPException(status_code=404, detail="目标货架分区不存在")

        cur.execute(
            """
            SELECT sp.user_id, u.real_name
            FROM staff_profile sp
            JOIN sys_user u ON u.user_id = sp.user_id
            WHERE sp.user_id = %s
            FOR UPDATE
            """,
            (suid,),
        )
        staff_row = cur.fetchone()
        if not staff_row:
            raise HTTPException(status_code=404, detail="目标门店员工不存在")

        cur.execute(
            """
            SELECT dz.zone_code, sz.zone_name
            FROM staff_daily_zone dz
            JOIN shelf_zone sz ON sz.zone_code = dz.zone_code
            WHERE dz.work_date = %s AND dz.staff_user_id = %s
            """,
            (wdate, suid),
        )
        existing_dz = cur.fetchone()
        if existing_dz:
            if existing_dz["zone_code"] != zcode:
                raise HTTPException(
                    status_code=409,
                    detail=(
                        f"排班冲突：{staff_row['real_name']}在 {wdate} 已安排负责「{existing_dz['zone_name']}」，同一天不能跨分区排班"
                    ),
                )
        else:
            cur.execute(
                """
                INSERT INTO staff_daily_zone (work_date, staff_user_id, zone_code)
                VALUES (%s, %s, %s)
                """,
                (wdate, suid, zcode),
            )

        cur.execute(
            """
            SELECT s.staff_user_id, u.real_name
            FROM staff_shift_duty s
            JOIN staff_daily_zone z
              ON z.work_date = s.work_date AND z.staff_user_id = s.staff_user_id
            JOIN sys_user u ON u.user_id = s.staff_user_id
            WHERE s.work_date = %s AND s.shift_slot = %s AND z.zone_code = %s
            """,
            (wdate, slot, zcode),
        )
        occupied = cur.fetchone()
        if occupied:
            if occupied["staff_user_id"] == suid:
                raise HTTPException(status_code=409, detail="该员工已在此日期与班次排班，请勿重复添加")
            raise HTTPException(
                status_code=409,
                detail=(
                    f"排班冲突：该班次的「{zone_row['zone_name']}」已安排{occupied['real_name']}值班"
                ),
            )

        cur.execute(
            """
            INSERT INTO staff_shift_duty (work_date, shift_slot, staff_user_id)
            VALUES (%s, %s, %s)
            """,
            (wdate, slot, suid),
        )

    return {"message": "排班安排成功"}


def remove_shift_schedule(work_date_str: str, shift_slot: str, staff_user_id: int) -> Dict[str, Any]:
    wdate = _parse_date(work_date_str, "排班日期")
    slot = (shift_slot or "").strip().upper()
    suid = int(staff_user_id)

    with get_db_transaction() as cur:
        cur.execute(
            """
            DELETE FROM staff_shift_duty
            WHERE work_date = %s AND shift_slot = %s AND staff_user_id = %s
            """,
            (wdate, slot, suid),
        )
        if cur.rowcount == 0:
            raise HTTPException(status_code=404, detail="未找到对应的班次排班记录")

        cur.execute(
            """
            SELECT COUNT(*) AS cnt
            FROM staff_shift_duty
            WHERE work_date = %s AND staff_user_id = %s
            """,
            (wdate, suid),
        )
        if cur.fetchone()["cnt"] == 0:
            cur.execute(
                """
                DELETE FROM staff_daily_zone
                WHERE work_date = %s AND staff_user_id = %s
                """,
                (wdate, suid),
            )

    return {"message": "排班已移除"}
