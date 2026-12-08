from contextlib import asynccontextmanager
from typing import Any, Dict, List, Optional

import psycopg2
from fastapi import Depends, FastAPI, Header, HTTPException, Query
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel

import services
from db import close_pool


@asynccontextmanager
async def lifespan(_app: FastAPI):
    yield
    close_pool()


app = FastAPI(
    title="贝壳鲜生 (FreshShell) API",
    description="123456",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


@app.exception_handler(psycopg2.Error)
async def opengauss_exception_handler(_request, exc: psycopg2.Error):
    return JSONResponse(
        status_code=400,
        content={"detail": f"数据库约束或执行异常: {exc.pgerror or str(exc)}"},
    )


def get_current_user(authorization: Optional[str] = Header(default=None)) -> Dict[str, Any]:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(status_code=401, detail="请先登录后再执行此操作")
    token = authorization.split(" ", 1)[1].strip()
    uid = services.decode_access_token(token)
    return services.get_user_profile(uid)


def require_customer(
    user: Dict[str, Any] = Depends(get_current_user),
    x_active_role: Optional[str] = Header(default=None),
) -> Dict[str, Any]:
    active = (x_active_role or "CUSTOMER").strip().upper()
    if active != "CUSTOMER" or "CUSTOMER" not in user["available_roles"]:
        raise HTTPException(status_code=403, detail="当前角色不是校内顾客，请先切换至顾客视角")
    return user


def require_staff(
    user: Dict[str, Any] = Depends(get_current_user),
    x_active_role: Optional[str] = Header(default=None),
) -> Dict[str, Any]:
    active = (x_active_role or "").strip().upper()
    if active not in ("CLERK", "MANAGER") or active not in user["available_roles"]:
        raise HTTPException(status_code=403, detail="当前角色无门店店务访问权限")
    return user


def require_manager(
    user: Dict[str, Any] = Depends(get_current_user),
    x_active_role: Optional[str] = Header(default=None),
) -> Dict[str, Any]:
    active = (x_active_role or "").strip().upper()
    if active != "MANAGER" or "MANAGER" not in user["available_roles"]:
        raise HTTPException(status_code=403, detail="仅门店店长可执行此项配置操作")
    return user


class RegisterRequest(BaseModel):
    username: str
    password: str
    real_name: str
    phone: str
    campus_card_no: str


class LoginRequest(BaseModel):
    username: str
    password: str


class RechargeRequest(BaseModel):
    amount: float


class RedeemCouponRequest(BaseModel):
    template_id: int


class OrderItemInput(BaseModel):
    prod_id: int
    batch_no: str
    qty: int


class CreateOrderRequest(BaseModel):
    items: List[OrderItemInput]
    coupon_id: Optional[int] = None


class RefundOrderRequest(BaseModel):
    refund_reason: str


class ReviewRequest(BaseModel):
    order_no: str
    line_no: int
    freshness_score: int
    review_text: str


class CreateBatchRequest(BaseModel):
    prod_id: int
    batch_no: str
    produced_at: str
    initial_qty: int
    unit_cost: float


class UpdateStockRequest(BaseModel):
    new_qty: int
    change_type: str
    expected_version: int


class CreateZoneRequest(BaseModel):
    zone_code: str
    zone_name: str
    zone_location: str
    zone_remark: str


class UpdateZoneRequest(BaseModel):
    zone_name: str
    zone_location: str
    zone_remark: str


class SupplierPayload(BaseModel):
    supplier_name: str
    contact_name: str
    contact_phone: str


class ProductPayload(BaseModel):
    prod_name: str
    zone_code: str
    supplier_id: int
    unit_spec: str
    retail_price: float
    shelf_life_hours: int
    is_active: bool = True


class CouponTemplatePayload(BaseModel):
    coupon_title: str
    min_spend: float
    deduct_amount: float
    std_points_cost: int
    valid_days: int
    is_active: bool = True


class RegisterStaffRequest(BaseModel):
    bind_existing_username: Optional[str] = ""
    username: Optional[str] = ""
    password: Optional[str] = ""
    real_name: Optional[str] = ""
    phone: Optional[str] = ""
    staff_no: str
    staff_role: str
    hire_date: str


class SchedulePayload(BaseModel):
    work_date: str
    shift_slot: str
    zone_code: str
    staff_user_id: int


@app.get("/api/health")
def api_health():
    return services.check_health()


@app.post("/api/auth/register")
def api_register(body: RegisterRequest):
    return services.register_customer(
        username=body.username,
        password=body.password,
        real_name=body.real_name,
        phone=body.phone,
        campus_card_no=body.campus_card_no,
    )


@app.post("/api/auth/login")
def api_login(body: LoginRequest):
    return services.login_user(username=body.username, password=body.password)


@app.get("/api/auth/me")
def api_me(user: Dict[str, Any] = Depends(get_current_user)):
    return {"user": user}



@app.get("/api/catalog")
def api_catalog():
    return services.get_catalog()


@app.post("/api/member/recharge")
def api_recharge(body: RechargeRequest, user: Dict[str, Any] = Depends(require_customer)):
    return services.recharge_balance(user_id=user["user_id"], amount=body.amount)


@app.get("/api/coupons")
def api_coupons(user: Dict[str, Any] = Depends(require_customer)):
    return services.get_member_coupons_center(user_id=user["user_id"])


@app.post("/api/coupons/redeem")
def api_redeem_coupon(body: RedeemCouponRequest, user: Dict[str, Any] = Depends(require_customer)):
    return services.redeem_coupon(user_id=user["user_id"], template_id=body.template_id)


@app.post("/api/orders")
def api_create_order(body: CreateOrderRequest, user: Dict[str, Any] = Depends(require_customer)):
    return services.create_order(
        user_id=user["user_id"],
        items=[item.model_dump() for item in body.items],
        coupon_id=body.coupon_id,
    )


@app.get("/api/orders")
def api_list_orders(user: Dict[str, Any] = Depends(require_customer)):
    return services.list_customer_orders(user_id=user["user_id"])


@app.post("/api/orders/{order_no}/refund")
def api_refund_order(
    order_no: str,
    body: RefundOrderRequest,
    user: Dict[str, Any] = Depends(require_customer),
):
    return services.refund_order(
        user_id=user["user_id"],
        order_no=order_no,
        refund_reason=body.refund_reason,
    )


@app.post("/api/reviews")
def api_submit_review(body: ReviewRequest, user: Dict[str, Any] = Depends(require_customer)):
    return services.submit_freshness_review(
        user_id=user["user_id"],
        order_no=body.order_no,
        line_no=body.line_no,
        freshness_score=body.freshness_score,
        review_text=body.review_text,
    )


@app.get("/api/staff/batches")
def api_staff_batches(
    zone_code: Optional[str] = Query(default=None),
    _user: Dict[str, Any] = Depends(require_staff),
):
    return services.list_staff_batches(zone_code=zone_code)


@app.post("/api/staff/batches")
def api_create_batch(body: CreateBatchRequest, _user: Dict[str, Any] = Depends(require_staff)):
    return services.create_inventory_batch(
        prod_id=body.prod_id,
        batch_no=body.batch_no,
        produced_at=body.produced_at,
        initial_qty=body.initial_qty,
        unit_cost=body.unit_cost,
    )


@app.patch("/api/staff/batches/{prod_id}/{batch_no}/stock")
def api_update_batch_stock(
    prod_id: int,
    batch_no: str,
    body: UpdateStockRequest,
    _user: Dict[str, Any] = Depends(require_staff),
):
    return services.update_batch_stock(
        prod_id=prod_id,
        batch_no=batch_no,
        new_qty=body.new_qty,
        change_type=body.change_type,
        expected_version=body.expected_version,
    )


@app.get("/api/staff/stock-logs")
def api_staff_stock_logs(
    change_type: Optional[str] = Query(default=None),
    prod_id: Optional[int] = Query(default=None),
    limit: int = Query(default=100),
    _user: Dict[str, Any] = Depends(require_staff),
):
    return services.list_stock_logs(change_type=change_type, prod_id=prod_id, limit=limit)


@app.get("/api/staff/orders")
def api_staff_orders(_user: Dict[str, Any] = Depends(require_staff)):
    return services.list_staff_orders()


@app.get("/api/staff/reviews")
def api_staff_reviews(_user: Dict[str, Any] = Depends(require_staff)):
    return services.list_staff_reviews()


@app.get("/api/staff/schedules")
def api_staff_schedules(
    work_date: Optional[str] = Query(default=None),
    _user: Dict[str, Any] = Depends(require_staff),
):
    return services.get_schedules_by_date(work_date_str=work_date)


@app.get("/api/staff/zones")
def api_staff_zones(_user: Dict[str, Any] = Depends(require_staff)):
    return services.list_zones()


@app.get("/api/staff/suppliers")
def api_staff_suppliers(_user: Dict[str, Any] = Depends(require_staff)):
    return services.list_suppliers()


@app.get("/api/staff/products")
def api_staff_products(_user: Dict[str, Any] = Depends(require_staff)):
    return services.list_all_products()


@app.get("/api/staff/coupon-templates")
def api_staff_coupon_templates(_user: Dict[str, Any] = Depends(require_staff)):
    return services.list_all_coupon_templates()


@app.post("/api/manager/zones")
def api_create_zone(body: CreateZoneRequest, _user: Dict[str, Any] = Depends(require_manager)):
    return services.create_zone(
        zone_code=body.zone_code,
        zone_name=body.zone_name,
        zone_location=body.zone_location,
        zone_remark=body.zone_remark,
    )


@app.put("/api/manager/zones/{zone_code}")
def api_update_zone(
    zone_code: str,
    body: UpdateZoneRequest,
    _user: Dict[str, Any] = Depends(require_manager),
):
    return services.update_zone(
        zone_code=zone_code,
        zone_name=body.zone_name,
        zone_location=body.zone_location,
        zone_remark=body.zone_remark,
    )


@app.post("/api/manager/suppliers")
def api_create_supplier(body: SupplierPayload, _user: Dict[str, Any] = Depends(require_manager)):
    return services.create_supplier(
        supplier_name=body.supplier_name,
        contact_name=body.contact_name,
        contact_phone=body.contact_phone,
    )


@app.put("/api/manager/suppliers/{supplier_id}")
def api_update_supplier(
    supplier_id: int,
    body: SupplierPayload,
    _user: Dict[str, Any] = Depends(require_manager),
):
    return services.update_supplier(
        supplier_id=supplier_id,
        supplier_name=body.supplier_name,
        contact_name=body.contact_name,
        contact_phone=body.contact_phone,
    )


@app.post("/api/manager/products")
def api_create_product(body: ProductPayload, _user: Dict[str, Any] = Depends(require_manager)):
    return services.create_product(
        prod_name=body.prod_name,
        zone_code=body.zone_code,
        supplier_id=body.supplier_id,
        unit_spec=body.unit_spec,
        retail_price=body.retail_price,
        shelf_life_hours=body.shelf_life_hours,
        is_active=body.is_active,
    )


@app.put("/api/manager/products/{prod_id}")
def api_update_product(
    prod_id: int,
    body: ProductPayload,
    _user: Dict[str, Any] = Depends(require_manager),
):
    return services.update_product(
        prod_id=prod_id,
        prod_name=body.prod_name,
        zone_code=body.zone_code,
        supplier_id=body.supplier_id,
        unit_spec=body.unit_spec,
        retail_price=body.retail_price,
        shelf_life_hours=body.shelf_life_hours,
        is_active=body.is_active,
    )


@app.post("/api/manager/coupon-templates")
def api_create_coupon_template(
    body: CouponTemplatePayload,
    _user: Dict[str, Any] = Depends(require_manager),
):
    return services.create_coupon_template(
        coupon_title=body.coupon_title,
        min_spend=body.min_spend,
        deduct_amount=body.deduct_amount,
        std_points_cost=body.std_points_cost,
        valid_days=body.valid_days,
        is_active=body.is_active,
    )


@app.put("/api/manager/coupon-templates/{template_id}")
def api_update_coupon_template(
    template_id: int,
    body: CouponTemplatePayload,
    _user: Dict[str, Any] = Depends(require_manager),
):
    return services.update_coupon_template(
        template_id=template_id,
        coupon_title=body.coupon_title,
        min_spend=body.min_spend,
        deduct_amount=body.deduct_amount,
        std_points_cost=body.std_points_cost,
        valid_days=body.valid_days,
        is_active=body.is_active,
    )


@app.get("/api/manager/staff")
def api_list_staff(_user: Dict[str, Any] = Depends(require_manager)):
    return services.list_all_staff()


@app.post("/api/manager/staff")
def api_register_staff(body: RegisterStaffRequest, _user: Dict[str, Any] = Depends(require_manager)):
    return services.register_staff(
        bind_existing_username=body.bind_existing_username,
        username=body.username,
        password=body.password,
        real_name=body.real_name,
        phone=body.phone,
        staff_no=body.staff_no,
        staff_role=body.staff_role,
        hire_date=body.hire_date,
    )


@app.post("/api/manager/schedules")
def api_assign_schedule(body: SchedulePayload, _user: Dict[str, Any] = Depends(require_manager)):
    return services.assign_shift_schedule(
        work_date_str=body.work_date,
        shift_slot=body.shift_slot,
        zone_code=body.zone_code,
        staff_user_id=body.staff_user_id,
    )


@app.delete("/api/manager/schedules")
def api_remove_schedule(
    work_date: str = Query(...),
    shift_slot: str = Query(...),
    staff_user_id: int = Query(...),
    _user: Dict[str, Any] = Depends(require_manager),
):
    return services.remove_shift_schedule(
        work_date_str=work_date,
        shift_slot=shift_slot,
        staff_user_id=staff_user_id,
    )
