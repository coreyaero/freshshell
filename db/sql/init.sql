SET client_encoding = 'UTF8';
SET search_path TO public;

BEGIN;

CREATE TABLE sys_user (
    user_id       SERIAL       NOT NULL PRIMARY KEY,
    username      VARCHAR(32)  NOT NULL UNIQUE,
    password_hash VARCHAR(128) NOT NULL,
    real_name     VARCHAR(32)  NOT NULL,
    phone         VARCHAR(20)  NOT NULL UNIQUE,
    created_at    TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);


CREATE TABLE member_profile (
    user_id        INT           NOT NULL PRIMARY KEY REFERENCES sys_user(user_id) ON DELETE CASCADE,
    campus_card_no VARCHAR(20)   NOT NULL UNIQUE,
    balance        NUMERIC(10,2) NOT NULL DEFAULT 0.00 CHECK (balance >= 0),
    points         INT           NOT NULL DEFAULT 0 CHECK (points >= 0)
);


CREATE TABLE staff_profile (
    user_id    INT         NOT NULL PRIMARY KEY REFERENCES sys_user(user_id) ON DELETE CASCADE,
    staff_no   VARCHAR(20) NOT NULL UNIQUE,
    staff_role VARCHAR(16) NOT NULL CHECK (staff_role IN ('MANAGER', 'CLERK')),
    hire_date  DATE        NOT NULL
);


CREATE TABLE shelf_zone (
    zone_code     VARCHAR(16) NOT NULL PRIMARY KEY,
    zone_name     VARCHAR(32) NOT NULL UNIQUE,
    zone_location VARCHAR(64) NOT NULL,
    zone_remark   VARCHAR(64) NOT NULL
);


CREATE TABLE staff_daily_zone (
    work_date     DATE        NOT NULL,
    staff_user_id INT         NOT NULL REFERENCES staff_profile(user_id) ON DELETE CASCADE,
    zone_code     VARCHAR(16) NOT NULL REFERENCES shelf_zone(zone_code),
    PRIMARY KEY (work_date, staff_user_id)
);


CREATE TABLE staff_shift_duty (
    work_date     DATE        NOT NULL,
    shift_slot    VARCHAR(16) NOT NULL CHECK (shift_slot IN ('MORNING', 'AFTERNOON', 'EVENING')),
    staff_user_id INT         NOT NULL,
    PRIMARY KEY (work_date, shift_slot, staff_user_id),
    FOREIGN KEY (work_date, staff_user_id) REFERENCES staff_daily_zone(work_date, staff_user_id) ON DELETE CASCADE
);


CREATE TABLE supplier (
    supplier_id   SERIAL      NOT NULL PRIMARY KEY,
    supplier_name VARCHAR(64) NOT NULL UNIQUE,
    contact_name  VARCHAR(32) NOT NULL,
    contact_phone VARCHAR(20) NOT NULL
);


CREATE TABLE fresh_product (
    prod_id          SERIAL        NOT NULL PRIMARY KEY,
    prod_name        VARCHAR(64)   NOT NULL UNIQUE,
    zone_code        VARCHAR(16)   NOT NULL REFERENCES shelf_zone(zone_code),
    supplier_id      INT           NOT NULL REFERENCES supplier(supplier_id),
    unit_spec        VARCHAR(32)   NOT NULL,
    retail_price     NUMERIC(10,2) NOT NULL CHECK (retail_price > 0),
    shelf_life_hours INT           NOT NULL CHECK (shelf_life_hours > 0),
    is_active        BOOLEAN       NOT NULL DEFAULT TRUE
);


CREATE TABLE inventory_batch (
    prod_id     INT           NOT NULL REFERENCES fresh_product(prod_id) ON DELETE CASCADE,
    batch_no    VARCHAR(32)   NOT NULL,
    produced_at TIMESTAMP     NOT NULL,
    received_at TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP,
    initial_qty INT           NOT NULL CHECK (initial_qty > 0),
    stock_qty   INT           NOT NULL CHECK (stock_qty >= 0),
    unit_cost   NUMERIC(10,2) NOT NULL CHECK (unit_cost >= 0),
    version     INT           NOT NULL DEFAULT 1 CHECK (version >= 0),
    PRIMARY KEY (prod_id, batch_no)
);


CREATE TABLE batch_stock_log (
    log_id      SERIAL      NOT NULL PRIMARY KEY,
    prod_id     INT         NOT NULL,
    batch_no    VARCHAR(32) NOT NULL,
    change_type VARCHAR(20) NOT NULL CHECK (change_type IN ('INIT_IN', 'ORDER_OUT', 'REFUND_IN', 'SPOILAGE', 'ADJUST')),
    old_qty     INT         NOT NULL CHECK (old_qty >= 0),
    new_qty     INT         NOT NULL CHECK (new_qty >= 0),
    changed_at  TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (prod_id, batch_no) REFERENCES inventory_batch(prod_id, batch_no) ON DELETE CASCADE
);


CREATE TABLE coupon_template (
    template_id     SERIAL        NOT NULL PRIMARY KEY,
    coupon_title    VARCHAR(64)   NOT NULL UNIQUE,
    min_spend       NUMERIC(10,2) NOT NULL CHECK (min_spend >= 0),
    deduct_amount   NUMERIC(10,2) NOT NULL CHECK (deduct_amount > 0 AND deduct_amount <= min_spend),
    std_points_cost INT           NOT NULL CHECK (std_points_cost > 0),
    valid_days      INT           NOT NULL CHECK (valid_days > 0),
    is_active       BOOLEAN       NOT NULL DEFAULT TRUE
);


CREATE TABLE member_coupon (
    coupon_id    SERIAL    NOT NULL PRIMARY KEY,
    user_id      INT       NOT NULL REFERENCES member_profile(user_id) ON DELETE CASCADE,
    template_id  INT       NOT NULL REFERENCES coupon_template(template_id),
    spent_points INT       NOT NULL CHECK (spent_points >= 0),
    issued_at    TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);


CREATE TABLE purchase_order (
    order_no   VARCHAR(24)   NOT NULL PRIMARY KEY,
    user_id    INT           NOT NULL REFERENCES member_profile(user_id),
    pay_amount NUMERIC(10,2) NOT NULL CHECK (pay_amount >= 0),
    created_at TIMESTAMP     NOT NULL DEFAULT CURRENT_TIMESTAMP
);


CREATE TABLE coupon_redemption (
    coupon_id   INT         NOT NULL PRIMARY KEY REFERENCES member_coupon(coupon_id),
    order_no    VARCHAR(24) NOT NULL UNIQUE REFERENCES purchase_order(order_no) ON DELETE CASCADE,
    redeemed_at TIMESTAMP   NOT NULL DEFAULT CURRENT_TIMESTAMP
);


CREATE TABLE order_item (
    order_no            VARCHAR(24)   NOT NULL REFERENCES purchase_order(order_no) ON DELETE CASCADE,
    line_no             INT           NOT NULL CHECK (line_no > 0),
    prod_id             INT           NOT NULL,
    batch_no            VARCHAR(32)   NOT NULL,
    qty                 INT           NOT NULL CHECK (qty > 0),
    unit_price_snapshot NUMERIC(10,2) NOT NULL CHECK (unit_price_snapshot >= 0),
    PRIMARY KEY (order_no, line_no),
    FOREIGN KEY (prod_id, batch_no) REFERENCES inventory_batch(prod_id, batch_no) ON DELETE RESTRICT
);


CREATE TABLE order_refund (
    order_no      VARCHAR(24)  NOT NULL PRIMARY KEY REFERENCES purchase_order(order_no) ON DELETE CASCADE,
    refund_reason VARCHAR(128) NOT NULL,
    refunded_at   TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP
);


CREATE TABLE freshness_review (
    order_no        VARCHAR(24)  NOT NULL,
    line_no         INT          NOT NULL,
    freshness_score INT          NOT NULL CHECK (freshness_score BETWEEN 1 AND 5),
    review_text     VARCHAR(256) NOT NULL,
    reviewed_at     TIMESTAMP    NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (order_no, line_no),
    FOREIGN KEY (order_no, line_no) REFERENCES order_item(order_no, line_no) ON DELETE CASCADE
);


CREATE INDEX idx_fresh_product_zone ON fresh_product(zone_code);
CREATE INDEX idx_fresh_product_supplier ON fresh_product(supplier_id);
CREATE INDEX idx_inventory_batch_produced ON inventory_batch(produced_at);
CREATE INDEX idx_batch_stock_log_batch ON batch_stock_log(prod_id, batch_no, changed_at DESC);
CREATE INDEX idx_member_coupon_user ON member_coupon(user_id);
CREATE INDEX idx_purchase_order_user ON purchase_order(user_id, created_at DESC);
CREATE INDEX idx_order_item_batch ON order_item(prod_id, batch_no);


CREATE SEQUENCE seq_order_no START WITH 1010 INCREMENT BY 1;



CREATE OR REPLACE VIEW v_batch_pricing AS
SELECT
    priced.prod_id,
    priced.prod_name,
    priced.zone_code,
    priced.zone_name,
    priced.supplier_id,
    priced.supplier_name,
    priced.unit_spec,
    priced.retail_price,
    priced.shelf_life_hours,
    priced.is_active,
    priced.batch_no,
    priced.produced_at,
    priced.received_at,
    priced.initial_qty,
    priced.stock_qty,
    priced.unit_cost,
    priced.version,
    priced.expire_at,
    priced.hours_left,
    priced.discount_rate,
    priced.discount_label,
    CAST(ROUND(priced.retail_price * priced.discount_rate, 2) AS NUMERIC(10,2)) AS current_price
FROM (
    SELECT
        base.prod_id,
        base.prod_name,
        base.zone_code,
        base.zone_name,
        base.supplier_id,
        base.supplier_name,
        base.unit_spec,
        base.retail_price,
        base.shelf_life_hours,
        base.is_active,
        base.batch_no,
        base.produced_at,
        base.received_at,
        base.initial_qty,
        base.stock_qty,
        base.unit_cost,
        base.version,
        base.expire_at,
        base.hours_left,
        CASE
            WHEN base.hours_left <= 0  THEN CAST(0.00 AS NUMERIC(4,2))
            WHEN base.hours_left <= 4  THEN CAST(0.50 AS NUMERIC(4,2))
            WHEN base.hours_left <= 8  THEN CAST(0.70 AS NUMERIC(4,2))
            WHEN base.hours_left <= 12 THEN CAST(0.85 AS NUMERIC(4,2))
            ELSE CAST(1.00 AS NUMERIC(4,2))
        END AS discount_rate,
        CASE
            WHEN base.hours_left <= 0  THEN '已过期'
            WHEN base.hours_left <= 4  THEN '5折'
            WHEN base.hours_left <= 8  THEN '7折'
            WHEN base.hours_left <= 12 THEN '85折'
            ELSE '原价'
        END AS discount_label
    FROM (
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
            p.is_active,
            b.batch_no,
            b.produced_at,
            b.received_at,
            b.initial_qty,
            b.stock_qty,
            b.unit_cost,
            b.version,
            (b.produced_at + (p.shelf_life_hours * INTERVAL '1 hour')) AS expire_at,
            ROUND(
                CAST(
                    EXTRACT(EPOCH FROM ((b.produced_at + (p.shelf_life_hours * INTERVAL '1 hour')) - CURRENT_TIMESTAMP)) / 3600.0
                    AS NUMERIC
                ),
                2
            ) AS hours_left
        FROM inventory_batch b
        JOIN fresh_product p ON p.prod_id = b.prod_id
        JOIN shelf_zone z    ON z.zone_code = p.zone_code
        JOIN supplier s      ON s.supplier_id = p.supplier_id
    ) base
) priced;


CREATE OR REPLACE VIEW v_order_summary AS
SELECT
    agg.order_no,
    agg.user_id,
    agg.pay_amount,
    agg.created_at,
    agg.items_subtotal,
    CAST((agg.items_subtotal - agg.pay_amount) AS NUMERIC(10,2)) AS coupon_deduct,
    CAST(FLOOR(agg.pay_amount) AS INT) AS earned_points,
    agg.order_status,
    agg.coupon_id,
    agg.refund_reason,
    agg.refunded_at
FROM (
    SELECT
        o.order_no,
        o.user_id,
        o.pay_amount,
        o.created_at,
        CAST(COALESCE(SUM(oi.qty * oi.unit_price_snapshot), 0.00) AS NUMERIC(10,2)) AS items_subtotal,
        CASE
            WHEN r.order_no IS NOT NULL THEN 'REFUNDED'
            ELSE 'PAID'
        END AS order_status,
        cr.coupon_id,
        COALESCE(r.refund_reason, '') AS refund_reason,
        r.refunded_at
    FROM purchase_order o
    LEFT JOIN order_item oi        ON oi.order_no = o.order_no
    LEFT JOIN order_refund r       ON r.order_no = o.order_no
    LEFT JOIN coupon_redemption cr ON cr.order_no = o.order_no
    GROUP BY
        o.order_no,
        o.user_id,
        o.pay_amount,
        o.created_at,
        r.order_no,
        r.refund_reason,
        r.refunded_at,
        cr.coupon_id
) agg;


CREATE OR REPLACE VIEW v_member_summary AS
SELECT
    m.user_id,
    m.username,
    m.real_name,
    m.phone,
    m.campus_card_no,
    m.balance,
    m.points,
    m.total_spent,
    CASE
        WHEN m.total_spent >= 300.00 THEN '金卡会员'
        WHEN m.total_spent >= 100.00 THEN '银卡会员'
        ELSE '普通会员'
    END AS member_tier,
    CASE
        WHEN m.total_spent >= 300.00 THEN CAST(0.80 AS NUMERIC(4,2))
        WHEN m.total_spent >= 100.00 THEN CAST(0.90 AS NUMERIC(4,2))
        ELSE CAST(1.00 AS NUMERIC(4,2))
    END AS points_discount_rate
FROM (
    SELECT
        mp.user_id,
        u.username,
        u.real_name,
        u.phone,
        mp.campus_card_no,
        mp.balance,
        mp.points,
        CAST(
            COALESCE(
                SUM(CASE WHEN r.order_no IS NULL THEN o.pay_amount ELSE 0.00 END),
                0.00
            ) AS NUMERIC(10,2)
        ) AS total_spent
    FROM member_profile mp
    JOIN sys_user u          ON u.user_id = mp.user_id
    LEFT JOIN purchase_order o ON o.user_id = mp.user_id
    LEFT JOIN order_refund r   ON r.order_no = o.order_no
    GROUP BY
        mp.user_id,
        u.username,
        u.real_name,
        u.phone,
        mp.campus_card_no,
        mp.balance,
        mp.points
) m;


CREATE OR REPLACE FUNCTION fn_batch_stock_audit()
RETURNS TRIGGER AS $$
DECLARE
    v_type VARCHAR(20);
BEGIN
    BEGIN
        v_type := current_setting('freshshell.change_type');
    EXCEPTION WHEN OTHERS THEN
        v_type := '';
    END;

    IF v_type IS NULL OR v_type NOT IN ('INIT_IN', 'ORDER_OUT', 'REFUND_IN', 'SPOILAGE', 'ADJUST') THEN
        IF TG_OP = 'INSERT' THEN
            v_type := 'INIT_IN';
        ELSE
            v_type := 'ADJUST';
        END IF;
    END IF;

    IF TG_OP = 'INSERT' THEN
        INSERT INTO batch_stock_log (prod_id, batch_no, change_type, old_qty, new_qty, changed_at)
        VALUES (NEW.prod_id, NEW.batch_no, v_type, 0, NEW.stock_qty, CURRENT_TIMESTAMP);
        RETURN NEW;
    ELSIF TG_OP = 'UPDATE' THEN
        IF NEW.stock_qty <> OLD.stock_qty THEN
            INSERT INTO batch_stock_log (prod_id, batch_no, change_type, old_qty, new_qty, changed_at)
            VALUES (NEW.prod_id, NEW.batch_no, v_type, OLD.stock_qty, NEW.stock_qty, CURRENT_TIMESTAMP);
        END IF;
        RETURN NEW;
    END IF;

    RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_batch_stock_audit
AFTER INSERT OR UPDATE OF stock_qty ON inventory_batch
FOR EACH ROW
EXECUTE PROCEDURE fn_batch_stock_audit();



INSERT INTO sys_user (user_id, username, password_hash, real_name, phone, created_at) VALUES
    (1, 'manager',    'pbkdf2_sha256$100000$freshshell2026$fbc0689e95a438e18924a794c88621a7ff952f0616bf087fb581cdc406322ae8', '林建国', '13810010001', CURRENT_TIMESTAMP - INTERVAL '90 days'),
    (2, 'clerk_chen', 'pbkdf2_sha256$100000$freshshell2026$fbc0689e95a438e18924a794c88621a7ff952f0616bf087fb581cdc406322ae8', '陈悦',   '13810010002', CURRENT_TIMESTAMP - INTERVAL '60 days'),
    (3, 'clerk_zhao', 'pbkdf2_sha256$100000$freshshell2026$fbc0689e95a438e18924a794c88621a7ff952f0616bf087fb581cdc406322ae8', '赵鹏',   '13810010003', CURRENT_TIMESTAMP - INTERVAL '75 days'),
    (4, 'stu_liu',    'pbkdf2_sha256$100000$freshshell2026$fbc0689e95a438e18924a794c88621a7ff952f0616bf087fb581cdc406322ae8', '刘睿恺', '13810010004', CURRENT_TIMESTAMP - INTERVAL '45 days'),
    (5, 'stu_wang',   'pbkdf2_sha256$100000$freshshell2026$fbc0689e95a438e18924a794c88621a7ff952f0616bf087fb581cdc406322ae8', '王梓涵', '13810010005', CURRENT_TIMESTAMP - INTERVAL '20 days');


INSERT INTO member_profile (user_id, campus_card_no, balance, points) VALUES
    (2, 'U202441888', 128.00, 95),
    (4, 'U202441735', 268.00, 185),
    (5, 'U202441902',  86.00, 50);


INSERT INTO staff_profile (user_id, staff_no, staff_role, hire_date) VALUES
    (1, 'FS-M001', 'MANAGER', DATE '2025-03-01'),
    (2, 'FS-C001', 'CLERK',   DATE '2026-09-01'),
    (3, 'FS-C002', 'CLERK',   DATE '2026-06-15');


INSERT INTO shelf_zone (zone_code, zone_name, zone_location, zone_remark) VALUES
    ('DAIRY',   '低温乳品区', '门店东侧风幕冷柜 A1-A3', '全程 2~6℃ 冷链陈列，每日打烊前巡检临期鲜奶'),
    ('PRODUCE', '鲜切果蔬区', '门店中岛保鲜喷雾台 B1-B2', '当日晨配净菜与鲜切果盒，控温 4~8℃'),
    ('BAKERY',  '现烤烘焙区', '门店西侧暖光玻璃柜 C1-C2', '短保现烤面包与三明治，出炉 12 小时内阶梯打折'),
    ('FROZEN',  '速冻轻食区', '门店北侧卧式冷冻柜 D1-D2', '-18℃ 恒温冷冻水饺与鸡胸肉轻食包');


INSERT INTO staff_daily_zone (work_date, staff_user_id, zone_code) VALUES
    (CURRENT_DATE, 2, 'DAIRY'),
    (CURRENT_DATE, 3, 'BAKERY'),
    (CURRENT_DATE, 1, 'PRODUCE');

INSERT INTO staff_shift_duty (work_date, shift_slot, staff_user_id) VALUES
    (CURRENT_DATE, 'MORNING',   2),
    (CURRENT_DATE, 'AFTERNOON', 2),
    (CURRENT_DATE, 'MORNING',   3),
    (CURRENT_DATE, 'EVENING',   3),
    (CURRENT_DATE, 'AFTERNOON', 1);


INSERT INTO supplier (supplier_id, supplier_name, contact_name, contact_phone) VALUES
    (1, '北京三元食品冷链直供站', '周志强', '010-82310011'),
    (2, '小汤山现代农业有机果蔬基地', '孙丽华', '010-61782233'),
    (3, '学院路麦香工坊中央烘焙房', '唐明轩', '010-62334455'),
    (4, '正大食品北京高校冷链仓', '郑海涛', '010-87659900');

INSERT INTO fresh_product (prod_id, prod_name, zone_code, supplier_id, unit_spec, retail_price, shelf_life_hours, is_active) VALUES
    (1, '三元极致鲜牛奶屋顶盒', 'DAIRY',   1, '950ml/盒',  18.00, 72,  TRUE),
    (2, '老北京瓷瓶风味酸奶',   'DAIRY',   1, '200g*3瓶',  15.00, 48,  TRUE),
    (3, '丹东红颜鲜切草莓盒',   'PRODUCE', 2, '300g/盒',   24.00, 24,  TRUE),
    (4, '有机羽衣甘蓝轻食沙拉', 'PRODUCE', 2, '260g/盒',   16.00, 18,  TRUE),
    (5, '现烤岩烧乳酪吐司',     'BAKERY',  3, '320g/袋',   14.00, 24,  TRUE),
    (6, '黑椒牛柳全麦三明治',   'BAKERY',  3, '180g/个',   12.00, 16,  TRUE),
    (7, '玉米鲜肉手工水饺',     'FROZEN',  4, '500g/袋',   22.00, 360, TRUE),
    (8, '香草黑椒低脂鸡胸肉',   'FROZEN',  4, '150g*2袋',  19.80, 240, TRUE);


SELECT set_config('freshshell.change_type', 'INIT_IN', true);

INSERT INTO inventory_batch (prod_id, batch_no, produced_at, received_at, initial_qty, stock_qty, unit_cost, version) VALUES
    -- 商品1 鲜牛奶 (保质期72h): 1个原价批次(剩48h), 1个7折批次(剩6.5h)
    (1, 'B-MILK-01', CURRENT_TIMESTAMP - INTERVAL '24 hours',   CURRENT_TIMESTAMP - INTERVAL '20 hours', 24, 24, 11.50, 1),
    (1, 'B-MILK-02', CURRENT_TIMESTAMP - INTERVAL '65.5 hours', CURRENT_TIMESTAMP - INTERVAL '60 hours', 15, 10, 11.50, 1),
    -- 商品2 酸奶 (保质期48h): 1个85折批次(剩10h)
    (2, 'B-YOG-01',  CURRENT_TIMESTAMP - INTERVAL '38 hours',   CURRENT_TIMESTAMP - INTERVAL '35 hours', 20, 16,  9.20, 1),
    -- 商品3 鲜切草莓 (保质期24h): 1个原价批次(剩20h), 1个5折临期特惠批次(剩2.5h)
    (3, 'B-STRW-01', CURRENT_TIMESTAMP - INTERVAL '4 hours',    CURRENT_TIMESTAMP - INTERVAL '3 hours',  18, 18, 15.00, 1),
    (3, 'B-STRW-02', CURRENT_TIMESTAMP - INTERVAL '21.5 hours', CURRENT_TIMESTAMP - INTERVAL '20 hours', 12,  6, 15.00, 1),
    -- 商品4 轻食沙拉 (保质期18h): 1个7折批次(剩5.5h), 1个已过期批次(剩-2h，留给店员演示报损清理!)
    (4, 'B-SALD-01', CURRENT_TIMESTAMP - INTERVAL '12.5 hours', CURRENT_TIMESTAMP - INTERVAL '11 hours', 15, 11,  8.80, 1),
    (4, 'B-SALD-00', CURRENT_TIMESTAMP - INTERVAL '20 hours',   CURRENT_TIMESTAMP - INTERVAL '19 hours', 10,  3,  8.80, 1),
    -- 商品5 乳酪吐司 (保质期24h): 1个85折批次(剩9.5h)
    (5, 'B-TOST-01', CURRENT_TIMESTAMP - INTERVAL '14.5 hours', CURRENT_TIMESTAMP - INTERVAL '13 hours', 16, 14,  7.50, 1),
    -- 商品6 全麦三明治 (保质期16h): 1个5折批次(剩3h), 1个原价新批次(剩14.5h)
    (6, 'B-SAND-01', CURRENT_TIMESTAMP - INTERVAL '13 hours',   CURRENT_TIMESTAMP - INTERVAL '12 hours', 15,  7,  6.50, 1),
    (6, 'B-SAND-02', CURRENT_TIMESTAMP - INTERVAL '1.5 hours',  CURRENT_TIMESTAMP - INTERVAL '1 hour',   20, 20,  6.50, 1),
    -- 商品7 手工水饺 (保质期360h): 原价批次
    (7, 'B-DUMP-01', CURRENT_TIMESTAMP - INTERVAL '48 hours',   CURRENT_TIMESTAMP - INTERVAL '40 hours', 30, 28, 13.50, 1),
    -- 商品8 低脂鸡胸肉 (保质期240h): 原价批次
    (8, 'B-CHKN-01', CURRENT_TIMESTAMP - INTERVAL '36 hours',   CURRENT_TIMESTAMP - INTERVAL '30 hours', 25, 22, 11.80, 1);


INSERT INTO coupon_template (template_id, coupon_title, min_spend, deduct_amount, std_points_cost, valid_days, is_active) VALUES
    (1, '生鲜尝鲜满15减3元券',  15.00,  3.00,  30,  7, TRUE),
    (2, '校园囤货满30减7元券',  30.00,  7.00,  65, 10, TRUE),
    (3, '轻食专享满50减12元券', 50.00, 12.00, 110, 14, TRUE);

INSERT INTO member_coupon (coupon_id, user_id, template_id, spent_points, issued_at) VALUES
    (1, 4, 2, 59, CURRENT_TIMESTAMP - INTERVAL '2 days'),  -- 刘睿恺已核销于历史订单 1001
    (2, 4, 1, 27, CURRENT_TIMESTAMP - INTERVAL '1 day'),   -- 刘睿恺钱包内可用券 (UNUSED)
    (3, 2, 1, 30, CURRENT_TIMESTAMP - INTERVAL '1 day'),   -- 陈悦钱包内可用券 (UNUSED)
    (4, 5, 1, 30, CURRENT_TIMESTAMP - INTERVAL '12 hours'); -- 王梓涵钱包内可用券 (UNUSED)


SELECT set_config('freshshell.change_type', 'ORDER_OUT', true);
UPDATE inventory_batch SET stock_qty = stock_qty - 2, version = version + 1 WHERE prod_id = 1 AND batch_no = 'B-MILK-01';
UPDATE inventory_batch SET stock_qty = stock_qty - 2, version = version + 1 WHERE prod_id = 3 AND batch_no = 'B-STRW-01';
UPDATE inventory_batch SET stock_qty = stock_qty - 2, version = version + 1 WHERE prod_id = 7 AND batch_no = 'B-DUMP-01';

INSERT INTO purchase_order (order_no, user_id, pay_amount, created_at) VALUES
    ('FS-20261206-1001', 4, 121.00, CURRENT_TIMESTAMP - INTERVAL '18 hours');

INSERT INTO order_item (order_no, line_no, prod_id, batch_no, qty, unit_price_snapshot) VALUES
    ('FS-20261206-1001', 1, 1, 'B-MILK-01', 2, 18.00),
    ('FS-20261206-1001', 2, 3, 'B-STRW-01', 2, 24.00),
    ('FS-20261206-1001', 3, 7, 'B-DUMP-01', 2, 22.00);

INSERT INTO coupon_redemption (coupon_id, order_no, redeemed_at) VALUES
    (1, 'FS-20261206-1001', CURRENT_TIMESTAMP - INTERVAL '18 hours');


INSERT INTO freshness_review (order_no, line_no, freshness_score, review_text, reviewed_at) VALUES
    ('FS-20261206-1001', 1, 5, '三元屋顶盒日期特别新鲜，冷柜温度很足，奶香浓郁！', CURRENT_TIMESTAMP - INTERVAL '12 hours');


SELECT set_config('freshshell.change_type', 'ORDER_OUT', true);
UPDATE inventory_batch SET stock_qty = stock_qty - 2, version = version + 1 WHERE prod_id = 2 AND batch_no = 'B-YOG-01';

INSERT INTO purchase_order (order_no, user_id, pay_amount, created_at) VALUES
    ('FS-20261206-1002', 5, 25.50, CURRENT_TIMESTAMP - INTERVAL '6 hours');

INSERT INTO order_item (order_no, line_no, prod_id, batch_no, qty, unit_price_snapshot) VALUES
    ('FS-20261206-1002', 1, 2, 'B-YOG-01', 2, 12.75);

SELECT set_config('freshshell.change_type', 'REFUND_IN', true);
UPDATE inventory_batch SET stock_qty = stock_qty + 2, version = version + 1 WHERE prod_id = 2 AND batch_no = 'B-YOG-01';

INSERT INTO order_refund (order_no, refund_reason, refunded_at) VALUES
    ('FS-20261206-1002', '选错口味，申请退回重拍鲜牛奶', CURRENT_TIMESTAMP - INTERVAL '5 hours');


SELECT set_config('freshshell.change_type', 'SPOILAGE', true);
UPDATE inventory_batch SET stock_qty = stock_qty - 1, version = version + 1 WHERE prod_id = 4 AND batch_no = 'B-SALD-00';



SELECT setval(pg_get_serial_sequence('sys_user', 'user_id'),             COALESCE((SELECT MAX(user_id)     FROM sys_user), 1), true);
SELECT setval(pg_get_serial_sequence('supplier', 'supplier_id'),         COALESCE((SELECT MAX(supplier_id) FROM supplier), 1), true);
SELECT setval(pg_get_serial_sequence('fresh_product', 'prod_id'),        COALESCE((SELECT MAX(prod_id)     FROM fresh_product), 1), true);
SELECT setval(pg_get_serial_sequence('batch_stock_log', 'log_id'),       COALESCE((SELECT MAX(log_id)      FROM batch_stock_log), 1), true);
SELECT setval(pg_get_serial_sequence('coupon_template', 'template_id'),  COALESCE((SELECT MAX(template_id) FROM coupon_template), 1), true);
SELECT setval(pg_get_serial_sequence('member_coupon', 'coupon_id'),      COALESCE((SELECT MAX(coupon_id)   FROM member_coupon), 1), true);

COMMIT;
