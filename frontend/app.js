const STORAGE_TOKEN_KEY = "freshshell_token";
const STORAGE_ROLE_KEY = "freshshell_active_role";

const ROLE_LABELS = {
  CUSTOMER: "顾客端",
  CLERK: "店务端",
  MANAGER: "店长端",
};

const STAFF_ROLE_NAMES = {
  CLERK: "店员",
  MANAGER: "店长",
};

const SHIFT_META = [
  { code: "MORNING", label: "早班 (07:30 - 12:30)" },
  { code: "AFTERNOON", label: "中班 (12:30 - 17:30)" },
  { code: "EVENING", label: "晚班 (17:30 - 22:30)" },
];

const CHANGE_TYPE_META = {
  INIT_IN: { label: "到货入库", cls: "badge-log-init" },
  ORDER_OUT: { label: "订单出库", cls: "badge-log-out" },
  REFUND_IN: { label: "退货回库", cls: "badge-log-refund" },
  SPOILAGE: { label: "报损下架", cls: "badge-log-spoil" },
  ADJUST: { label: "盘点调整", cls: "badge-log-adj" },
};

const state = {
  token: localStorage.getItem(STORAGE_TOKEN_KEY) || "",
  user: null,
  activeRole: localStorage.getItem(STORAGE_ROLE_KEY) || "",
  activeTab: "",

  catalogZones: [],
  catalogProducts: [],
  selectedZone: "ALL",
  basket: [],
  selectedCouponId: "",
  couponCenter: {
    member_tier: "普通会员",
    points_discount_rate: 1.0,
    current_points: 0,
    templates: [],
    my_coupons: [],
  },
  customerOrders: [],

  staffProducts: [],
  staffZones: [],
  staffSuppliers: [],
  staffBatches: [],
  staffBatchZoneFilter: "",
  stockLogs: [],
  logTypeFilter: "",
  logProdFilter: "",
  staffOrders: [],
  staffReviews: [],
  staffOrderSubView: "orders",
  scheduleDate: "",
  scheduleData: { work_date: "", zones: [], duties: [], daily_zones: [] },
  staffCouponTemplates: [],
  managerStaffList: [],
};

function esc(val) {
  if (val === null || val === undefined) return "";
  return String(val)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function money(val) {
  return Number(val || 0).toFixed(2);
}

function nowLocalDatetimeInput() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function todayDateString() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

function discountBadgeClass(label) {
  if (label === "5折") return "badge-disc-50";
  if (label === "7折") return "badge-disc-70";
  if (label === "85折") return "badge-disc-85";
  if (label === "已过期") return "badge-disc-exp";
  return "badge-disc-100";
}

function showToast(msg, type = "success") {
  const box = document.getElementById("toast-container");
  const el = document.createElement("div");
  el.className = `toast ${type === "error" ? "toast-error" : type === "info" ? "toast-info" : ""}`;
  el.textContent = msg;
  box.appendChild(el);
  setTimeout(() => {
    el.remove();
  }, 3800);
}

let activeModalSubmitHandler = null;

function openModal(title, bodyHtml, onSubmit) {
  document.getElementById("modal-title").textContent = title;
  const bodyEl = document.getElementById("modal-body");
  bodyEl.innerHTML = bodyHtml;
  document.getElementById("modal-overlay").classList.remove("hidden");
  activeModalSubmitHandler = onSubmit || null;

  const form = bodyEl.querySelector("form");
  if (form && activeModalSubmitHandler) {
    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      await activeModalSubmitHandler(new FormData(form), form);
    });
  }
}

function closeModal() {
  document.getElementById("modal-overlay").classList.add("hidden");
  document.getElementById("modal-body").innerHTML = "";
  activeModalSubmitHandler = null;
}

async function apiFetch(path, options = {}) {
  const headers = Object.assign({}, options.headers || {});
  if (options.body && !(options.body instanceof FormData)) {
    headers["Content-Type"] = "application/json";
  }
  if (state.token) {
    headers["Authorization"] = `Bearer ${state.token}`;
  }
  if (state.activeRole) {
    headers["X-Active-Role"] = state.activeRole;
  }

  const resp = await fetch(path, {
    method: options.method || "GET",
    headers,
    body: options.body ? JSON.stringify(options.body) : undefined,
  });

  let data = {};
  try {
    data = await resp.json();
  } catch (_err) {
    data = {};
  }

  if (!resp.ok) {
    if (resp.status === 401 && state.token && !path.startsWith("/api/auth/login")) {
      clearSession();
      renderAppShell();
    }
    throw new Error(data.detail || `请求失败 (${resp.status})`);
  }
  return data;
}

function applyLoginSession(token, user) {
  state.token = token;
  state.user = user;
  localStorage.setItem(STORAGE_TOKEN_KEY, token);

  const roles = user.available_roles || [];
  if (!roles.includes(state.activeRole)) {
    state.activeRole = roles[0] || "";
  }
  localStorage.setItem(STORAGE_ROLE_KEY, state.activeRole);
  state.basket = [];
  state.selectedCouponId = "";
  resetDefaultTabForRole();
}

function clearSession() {
  state.token = "";
  state.user = null;
  state.activeRole = "";
  state.basket = [];
  localStorage.removeItem(STORAGE_TOKEN_KEY);
  localStorage.removeItem(STORAGE_ROLE_KEY);
}

function getTabsForRole(role) {
  if (role === "CUSTOMER") {
    return [
      { id: "cust-shop", label: "选购商品" },
      { id: "cust-wallet", label: "账户与优惠券" },
      { id: "cust-orders", label: "我的订单" },
    ];
  }
  if (role === "CLERK") {
    return [
      { id: "staff-stockin", label: "到货入库" },
      { id: "staff-batches", label: "库存管理" },
      { id: "staff-logs", label: "出入库记录" },
      { id: "staff-orders", label: "订单与评价" },
      { id: "staff-schedules", label: "门店排班" },
    ];
  }
  if (role === "MANAGER") {
    return [
      { id: "mgr-schedules", label: "排班与员工" },
      { id: "mgr-zones", label: "货架分区" },
      { id: "mgr-suppliers", label: "供货商" },
      { id: "mgr-products", label: "商品管理" },
      { id: "mgr-coupons", label: "优惠券管理" },
      { divider: true },
      { id: "staff-stockin", label: "到货入库" },
      { id: "staff-batches", label: "库存管理" },
      { id: "staff-logs", label: "出入库记录" },
      { id: "staff-orders", label: "订单与评价" },
    ];
  }
  return [];
}

function resetDefaultTabForRole() {
  const tabs = getTabsForRole(state.activeRole).filter((t) => !t.divider);
  state.activeTab = tabs.length ? tabs[0].id : "";
}

async function refreshCurrentUser() {
  if (!state.token) return;
  const res = await apiFetch("/api/auth/me");
  state.user = res.user;
  const roles = state.user.available_roles || [];
  if (!roles.includes(state.activeRole)) {
    state.activeRole = roles[0] || "";
    localStorage.setItem(STORAGE_ROLE_KEY, state.activeRole);
    resetDefaultTabForRole();
  }
  renderTopbar();
}

function renderAppShell() {
  const authView = document.getElementById("auth-view");
  const mainView = document.getElementById("main-view");

  if (!state.token || !state.user) {
    authView.classList.remove("hidden");
    mainView.classList.add("hidden");
    return;
  }

  authView.classList.add("hidden");
  mainView.classList.remove("hidden");
  renderTopbar();
  renderSubnav();
  loadAndRenderActiveTab();
}

function renderTopbar() {
  const u = state.user;
  if (!u) return;

  const switcherEl = document.getElementById("topbar-role-switcher");
  const roles = u.available_roles || [];
  if (roles.length > 1) {
    switcherEl.innerHTML = `
      <div class="role-switch-group" role="group" aria-label="切换工作台">
        ${roles
          .map(
            (r) => `
          <button type="button" class="role-switch-btn ${state.activeRole === r ? "active" : ""}"
                  data-action="switch-role" data-role="${esc(r)}">
            ${esc(ROLE_LABELS[r] || r)}
          </button>`
          )
          .join("")}
      </div>
    `;
  } else if (state.activeRole === "CLERK" || state.activeRole === "MANAGER") {
    switcherEl.innerHTML = `<span class="role-single-pill">${esc(ROLE_LABELS[state.activeRole])}</span>`;
  } else {
    switcherEl.innerHTML = "";
  }

  const stripEl = document.getElementById("topbar-member-strip");
  if (state.activeRole === "CUSTOMER" && u.member) {
    stripEl.innerHTML = `
      <span class="tier-badge">${esc(u.member.member_tier)}</span>
      <span class="asset-pill asset-pill-clickable" data-action="open-recharge-modal" title="点击充值">
        余额 <strong>¥${money(u.member.balance)}</strong>
      </span>
      <span class="asset-pill">
        积分 <strong>${esc(u.member.points)}</strong>
      </span>
    `;
  } else if (u.staff) {
    stripEl.innerHTML = `<span class="asset-pill">工号 ${esc(u.staff.staff_no)}</span>`;
  } else {
    stripEl.innerHTML = "";
  }

  document.getElementById("topbar-user-info").innerHTML = `<strong>${esc(u.real_name)}</strong>`;
}

function renderSubnav() {
  const tabs = getTabsForRole(state.activeRole);
  document.getElementById("subnav-bar").innerHTML = `
    <div class="subnav-inner">
      ${tabs
        .map((t) =>
          t.divider
            ? `<div class="subnav-divider"></div>`
            : `<button type="button" class="subnav-btn ${state.activeTab === t.id ? "active" : ""}"
                       data-action="switch-tab" data-tab="${esc(t.id)}">${esc(t.label)}</button>`
        )
        .join("")}
    </div>
  `;
}

async function loadAndRenderActiveTab() {
  const box = document.getElementById("workspace-content");
  box.innerHTML = `<div class="card"><div class="empty-state">加载中...</div></div>`;
  try {
    if (state.activeTab === "cust-shop") {
      const [cat, coup] = await Promise.all([apiFetch("/api/catalog"), apiFetch("/api/coupons")]);
      state.catalogZones = cat.zones || [];
      state.catalogProducts = cat.products || [];
      state.couponCenter = coup;
      syncBasketWithCatalog();
      renderCustomerShop(box);
    } else if (state.activeTab === "cust-wallet") {
      await refreshCurrentUser();
      state.couponCenter = await apiFetch("/api/coupons");
      renderCustomerWallet(box);
    } else if (state.activeTab === "cust-orders") {
      const res = await apiFetch("/api/orders");
      state.customerOrders = res.orders || [];
      renderCustomerOrders(box);
    } else if (state.activeTab === "staff-stockin") {
      const res = await apiFetch("/api/staff/products");
      state.staffProducts = res.products || [];
      renderStaffStockIn(box);
    } else if (state.activeTab === "staff-batches") {
      const q = state.staffBatchZoneFilter ? `?zone_code=${encodeURIComponent(state.staffBatchZoneFilter)}` : "";
      const [zRes, bRes] = await Promise.all([
        apiFetch("/api/staff/zones"),
        apiFetch(`/api/staff/batches${q}`),
      ]);
      state.staffZones = zRes.zones || [];
      state.staffBatches = bRes.batches || [];
      renderStaffBatches(box);
    } else if (state.activeTab === "staff-logs") {
      const params = new URLSearchParams();
      if (state.logTypeFilter) params.set("change_type", state.logTypeFilter);
      if (state.logProdFilter) params.set("prod_id", state.logProdFilter);
      const [pRes, lRes] = await Promise.all([
        apiFetch("/api/staff/products"),
        apiFetch(`/api/staff/stock-logs?${params.toString()}`),
      ]);
      state.staffProducts = pRes.products || [];
      state.stockLogs = lRes.logs || [];
      renderStaffLogs(box);
    } else if (state.activeTab === "staff-orders") {
      const [oRes, rRes] = await Promise.all([apiFetch("/api/staff/orders"), apiFetch("/api/staff/reviews")]);
      state.staffOrders = oRes.orders || [];
      state.staffReviews = rRes.reviews || [];
      renderStaffOrdersAndReviews(box);
    } else if (state.activeTab === "staff-schedules") {
      const q = state.scheduleDate ? `?work_date=${encodeURIComponent(state.scheduleDate)}` : "";
      state.scheduleData = await apiFetch(`/api/staff/schedules${q}`);
      state.scheduleDate = state.scheduleData.work_date;
      renderStaffScheduleView(box, false);
    } else if (state.activeTab === "mgr-schedules") {
      const q = state.scheduleDate ? `?work_date=${encodeURIComponent(state.scheduleDate)}` : "";
      const [sRes, stRes] = await Promise.all([
        apiFetch(`/api/staff/schedules${q}`),
        apiFetch("/api/manager/staff"),
      ]);
      state.scheduleData = sRes;
      state.scheduleDate = sRes.work_date;
      state.managerStaffList = stRes.staff || [];
      renderStaffScheduleView(box, true);
    } else if (state.activeTab === "mgr-zones") {
      const res = await apiFetch("/api/staff/zones");
      state.staffZones = res.zones || [];
      renderManagerZones(box);
    } else if (state.activeTab === "mgr-suppliers") {
      const res = await apiFetch("/api/staff/suppliers");
      state.staffSuppliers = res.suppliers || [];
      renderManagerSuppliers(box);
    } else if (state.activeTab === "mgr-products") {
      const [zRes, sRes, pRes] = await Promise.all([
        apiFetch("/api/staff/zones"),
        apiFetch("/api/staff/suppliers"),
        apiFetch("/api/staff/products"),
      ]);
      state.staffZones = zRes.zones || [];
      state.staffSuppliers = sRes.suppliers || [];
      state.staffProducts = pRes.products || [];
      renderManagerProducts(box);
    } else if (state.activeTab === "mgr-coupons") {
      const res = await apiFetch("/api/staff/coupon-templates");
      state.staffCouponTemplates = res.templates || [];
      renderManagerCoupons(box);
    }
  } catch (err) {
    box.innerHTML = `<div class="card"><div class="empty-state">${esc(err.message)}</div></div>`;
    showToast(err.message, "error");
  }
}

// =============================================================================
// 顾客端页面
// =============================================================================

function syncBasketWithCatalog() {
  const batchLookup = new Map();
  for (const p of state.catalogProducts) {
    for (const b of p.batches || []) {
      batchLookup.set(`${p.prod_id}::${b.batch_no}`, { prod: p, batch: b });
    }
  }
  const nextBasket = [];
  for (const item of state.basket) {
    const found = batchLookup.get(`${item.prod_id}::${item.batch_no}`);
    if (found && found.batch.stock_qty > 0) {
      nextBasket.push({
        ...item,
        current_price: found.batch.current_price,
        stock_qty: found.batch.stock_qty,
        discount_label: found.batch.discount_label,
        qty: Math.min(item.qty, found.batch.stock_qty),
      });
    }
  }
  state.basket = nextBasket;
}

function renderCustomerShop(box) {
  const zones = state.catalogZones;
  const activeZoneObj = zones.find((z) => z.zone_code === state.selectedZone);
  const filteredProducts =
    state.selectedZone === "ALL"
      ? state.catalogProducts
      : state.catalogProducts.filter((p) => p.zone_code === state.selectedZone);

  const subtotal = state.basket.reduce((acc, it) => acc + Number(it.current_price) * it.qty, 0);
  const unusedCoupons = (state.couponCenter.my_coupons || []).filter((c) => c.coupon_status === "UNUSED");

  let chosenCoupon = unusedCoupons.find(
    (c) => String(c.coupon_id) === String(state.selectedCouponId) && subtotal >= Number(c.min_spend)
  );
  if (!chosenCoupon && state.selectedCouponId) {
    state.selectedCouponId = "";
  }
  const deduct = chosenCoupon ? Number(chosenCoupon.deduct_amount) : 0;
  const payAmount = Math.max(0, subtotal - deduct);
  const estPoints = Math.floor(payAmount);
  const balance = state.user?.member ? Number(state.user.member.balance) : 0;

  box.innerHTML = `
    <div class="shop-grid-layout">
      <div>
        <div class="zone-filter-bar">
          <button type="button" class="zone-pill ${state.selectedZone === "ALL" ? "active" : ""}"
                  data-action="filter-shop-zone" data-zone="ALL">全部商品</button>
          ${zones
            .map(
              (z) => `
            <button type="button" class="zone-pill ${state.selectedZone === z.zone_code ? "active" : ""}"
                    data-action="filter-shop-zone" data-zone="${esc(z.zone_code)}">
              ${esc(z.zone_name)}
            </button>`
            )
            .join("")}
        </div>

        ${
          activeZoneObj
            ? `<div class="zone-banner-note">
                 ${esc(activeZoneObj.zone_location)} · ${esc(activeZoneObj.zone_remark)}
               </div>`
            : ""
        }

        <div class="product-cards-grid">
          ${
            filteredProducts.length === 0
              ? `<div class="card"><div class="empty-state">当前分区暂无在售商品</div></div>`
              : filteredProducts
                  .map(
                    (p) => `
                <div class="product-card">
                  <div class="product-card-top">
                    <div class="product-zone-tag">${esc(p.zone_name)} · ${esc(p.unit_spec)}</div>
                    <h4 class="product-name">${esc(p.prod_name)}</h4>
                    <div class="product-meta">
                      ${esc(p.supplier_name)} · 保质期 ${esc(p.shelf_life_hours)} 小时
                    </div>
                  </div>

                  <div class="batch-list">
                    ${
                      !p.batches || p.batches.length === 0
                        ? `<div class="empty-state" style="padding:10px 0;">暂时缺货</div>`
                        : p.batches
                            .map(
                              (b) => `
                          <div class="batch-item-row">
                            <div>
                              <div>
                                <span class="badge ${discountBadgeClass(b.discount_label)}">${esc(b.discount_label)}</span>
                                <span style="font-size:12.5px;color:var(--text-secondary);margin-left:4px;">批次 ${esc(b.batch_no)}</span>
                              </div>
                              <div class="product-meta" style="margin-top:3px;">
                                距到期 ${esc(b.hours_left)} 小时 · 剩 ${esc(b.stock_qty)} 件
                              </div>
                            </div>
                            <div style="text-align:right;">
                              <div>
                                <span class="batch-price-now">¥${money(b.current_price)}</span>
                                ${
                                  Number(b.discount_rate) < 1
                                    ? `<span class="batch-price-orig">¥${money(p.retail_price)}</span>`
                                    : ""
                                }
                              </div>
                              <button type="button" class="btn btn-primary btn-xs" style="margin-top:4px;"
                                      data-action="add-basket"
                                      data-prod-id="${esc(p.prod_id)}"
                                      data-batch-no="${esc(b.batch_no)}">
                                加入购物篮
                              </button>
                            </div>
                          </div>`
                            )
                            .join("")
                    }
                  </div>
                </div>`
                  )
                  .join("")
          }
        </div>
      </div>

      <aside class="basket-panel">
        <div class="card-header" style="margin-bottom:10px;">
          <h3 class="card-title">购物篮</h3>
          ${
            state.basket.length > 0
              ? `<button type="button" class="btn btn-outline btn-xs" data-action="clear-basket">清空</button>`
              : ""
          }
        </div>

        ${
          state.basket.length === 0
            ? `<div class="empty-state" style="padding:24px 8px;">购物篮还是空的</div>`
            : `
            <div class="basket-lines">
              ${state.basket
                .map(
                  (it) => `
                <div class="basket-line">
                  <div>
                    <div style="font-weight:700;font-size:13px;">${esc(it.prod_name)}</div>
                    <div class="product-meta">
                      ${esc(it.batch_no)} · <span class="badge ${discountBadgeClass(it.discount_label)}">${esc(it.discount_label)}</span>
                      ¥${money(it.current_price)}
                    </div>
                  </div>
                  <div class="qty-stepper">
                    <button type="button" class="qty-btn" data-action="step-basket"
                            data-prod-id="${esc(it.prod_id)}" data-batch-no="${esc(it.batch_no)}" data-delta="-1">-</button>
                    <strong>${esc(it.qty)}</strong>
                    <button type="button" class="qty-btn" data-action="step-basket"
                            data-prod-id="${esc(it.prod_id)}" data-batch-no="${esc(it.batch_no)}" data-delta="1">+</button>
                  </div>
                </div>`
                )
                .join("")}
            </div>

            <div class="form-group">
              <label for="basket-coupon-select">优惠券</label>
              <select id="basket-coupon-select">
                <option value="">不使用优惠券</option>
                ${unusedCoupons
                  .map((c) => {
                    const ok = subtotal >= Number(c.min_spend);
                    const diff = (Number(c.min_spend) - subtotal).toFixed(2);
                    return `<option value="${esc(c.coupon_id)}" ${!ok ? "disabled" : ""} ${
                      String(state.selectedCouponId) === String(c.coupon_id) ? "selected" : ""
                    }>
                      ${esc(c.coupon_title)} (-¥${money(c.deduct_amount)})${!ok ? ` [还差 ¥${diff}]` : ""}
                    </option>`;
                  })
                  .join("")}
              </select>
            </div>

            <div class="basket-summary">
              <div class="summary-row"><span>商品小计</span><span>¥${money(subtotal)}</span></div>
              <div class="summary-row"><span>优惠抵扣</span><span>- ¥${money(deduct)}</span></div>
              <div class="summary-row"><span>账户余额</span><span>¥${money(balance)}</span></div>
              <div class="summary-row summary-total"><span>应付总额</span><span>¥${money(payAmount)}</span></div>
              <div class="product-meta" style="text-align:right;margin-top:4px;">本次结算可得 ${estPoints} 积分</div>
            </div>

            <button type="button" class="btn btn-primary btn-block btn-lg" style="margin-top:12px;"
                    data-action="submit-order">
              确认支付
            </button>
          `
        }
      </aside>
    </div>
  `;

  const sel = document.getElementById("basket-coupon-select");
  if (sel) {
    sel.addEventListener("change", (e) => {
      state.selectedCouponId = e.target.value;
      renderCustomerShop(box);
    });
  }
}

function renderCustomerWallet(box) {
  const m = state.user?.member || {};
  const cc = state.couponCenter;
  const discPct = Math.round(Number(cc.points_discount_rate || 1) * 100);

  box.innerHTML = `
    <div class="stats-grid-4">
      <div class="stat-box">
        <div class="stat-label">校园卡号</div>
        <div class="stat-value">${esc(m.campus_card_no)}</div>
      </div>
      <div class="stat-box">
        <div class="stat-label">账户余额</div>
        <div class="stat-value">¥${money(m.balance)}</div>
        <div style="margin-top:8px;display:flex;gap:6px;flex-wrap:wrap;">
          <button type="button" class="btn btn-secondary btn-xs" data-action="quick-recharge" data-amount="50">+¥50</button>
          <button type="button" class="btn btn-secondary btn-xs" data-action="quick-recharge" data-amount="100">+¥100</button>
          <button type="button" class="btn btn-primary btn-xs" data-action="open-recharge-modal">充值</button>
        </div>
      </div>
      <div class="stat-box">
        <div class="stat-label">可用积分</div>
        <div class="stat-value">${esc(m.points)}</div>
        <div class="product-meta" style="margin-top:6px;">每实付满 1 元获赠 1 积分</div>
      </div>
      <div class="stat-box">
        <div class="stat-label">会员等级</div>
        <div class="stat-value">${esc(m.member_tier)}</div>
        <div class="product-meta" style="margin-top:6px;">
          累计消费 ¥${money(m.total_spent)}${discPct < 100 ? ` · 兑券享 ${discPct / 10} 折` : ""}
        </div>
      </div>
    </div>

    <div class="two-col-grid">
      <div class="card">
        <div class="card-header">
          <div>
            <h3 class="card-title">积分兑换优惠券</h3>
            <p class="card-subtitle">累计消费满 ¥100 享银卡 9 折兑券，满 ¥300 享金卡 8 折兑券</p>
          </div>
        </div>
        ${
          (cc.templates || []).length === 0
            ? `<div class="empty-state">暂无可兑换优惠券</div>`
            : cc.templates
                .map(
                  (t) => `
              <div class="coupon-card">
                <div>
                  <div style="font-weight:800;font-size:14.5px;">${esc(t.coupon_title)}</div>
                  <div class="product-meta">
                    满 ¥${money(t.min_spend)} 减 <strong>¥${money(t.deduct_amount)}</strong> · 有效期 ${esc(t.valid_days)} 天
                  </div>
                  <div class="product-meta" style="margin-top:3px;">
                    <strong style="color:var(--forest-dark);">${esc(t.actual_points_cost)} 积分</strong>
                    ${
                      t.actual_points_cost < t.std_points_cost
                        ? `<span style="text-decoration:line-through;margin-left:5px;">${esc(t.std_points_cost)} 积分</span>`
                        : ""
                    }
                  </div>
                </div>
                <button type="button" class="btn btn-primary btn-sm"
                        data-action="redeem-coupon" data-template-id="${esc(t.template_id)}"
                        ${Number(cc.current_points) < Number(t.actual_points_cost) ? "disabled" : ""}>
                  兑换
                </button>
              </div>`
                )
                .join("")
        }
      </div>

      <div class="card">
        <div class="card-header">
          <h3 class="card-title">我的优惠券</h3>
        </div>
        ${
          (cc.my_coupons || []).length === 0
            ? `<div class="empty-state">暂无优惠券</div>`
            : cc.my_coupons
                .map((c) => {
                  const statusLabel =
                    c.coupon_status === "UNUSED"
                      ? "可使用"
                      : c.coupon_status === "USED"
                      ? "已使用"
                      : "已过期";
                  return `
                    <div class="coupon-card ${c.coupon_status !== "UNUSED" ? "coupon-disabled" : ""}">
                      <div>
                        <div style="font-weight:700;">${esc(c.coupon_title)}</div>
                        <div class="product-meta">
                          满 ¥${money(c.min_spend)} 减 ¥${money(c.deduct_amount)}
                        </div>
                        <div class="product-meta">有效期至 ${esc(c.expire_at)}</div>
                      </div>
                      <span class="badge ${c.coupon_status === "UNUSED" ? "badge-active" : "badge-inactive"}">
                        ${esc(statusLabel)}
                      </span>
                    </div>`;
                })
                .join("")
        }
      </div>
    </div>
  `;
}

function renderCustomerOrders(box) {
  const orders = state.customerOrders;
  box.innerHTML = `
    <div class="card">
      <div class="card-header">
        <h3 class="card-title">我的订单</h3>
      </div>
      ${
        orders.length === 0
          ? `<div class="empty-state">暂无订单记录</div>`
          : orders
              .map(
                (o) => `
            <div class="card" style="background:var(--surface-subtle);margin-bottom:14px;">
              <div class="card-header" style="margin-bottom:10px;">
                <div>
                  <strong>订单号 ${esc(o.order_no)}</strong>
                  <span class="product-meta" style="margin-left:10px;">${esc(o.created_at)}</span>
                  <span class="badge ${o.order_status === "PAID" ? "badge-status-paid" : "badge-status-refunded"}" style="margin-left:8px;">
                    ${o.order_status === "PAID" ? "已支付" : "已退货"}
                  </span>
                </div>
                <div style="display:flex;align-items:center;gap:12px;">
                  <span>
                    ${Number(o.coupon_deduct) > 0 ? `已优惠 ¥${money(o.coupon_deduct)} · ` : ""}
                    <strong style="color:var(--forest-dark);font-size:15px;">实付 ¥${money(o.pay_amount)}</strong>
                  </span>
                  ${
                    o.order_status === "PAID"
                      ? `<button type="button" class="btn btn-danger-outline btn-xs"
                                 data-action="open-refund-modal" data-order-no="${esc(o.order_no)}">
                           申请退货
                         </button>`
                      : ""
                  }
                </div>
              </div>

              ${
                o.order_status === "REFUNDED"
                  ? `<div class="zone-banner-note" style="background:var(--danger-bg);border-color:var(--disc-50-bd);color:#8a1f16;margin-bottom:10px;">
                       退货时间：${esc(o.refunded_at)} ｜ 原因：${esc(o.refund_reason)}
                     </div>`
                  : ""
              }

              <div class="table-wrap">
                <table class="data-table">
                  <thead>
                    <tr>
                      <th>商品</th>
                      <th>批次</th>
                      <th>数量</th>
                      <th>单价</th>
                      <th>小计</th>
                      <th>评价</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${(o.items || [])
                      .map(
                        (it) => `
                      <tr>
                        <td><strong>${esc(it.prod_name)}</strong> <span class="product-meta">(${esc(it.unit_spec)})</span></td>
                        <td>${esc(it.batch_no)}</td>
                        <td>${esc(it.qty)} 件</td>
                        <td>¥${money(it.unit_price_snapshot)}</td>
                        <td>¥${money(it.line_subtotal)}</td>
                        <td>
                          ${
                            it.review
                              ? `<div>
                                   <strong style="color:#c26408;">${"★".repeat(it.review.freshness_score)}${"☆".repeat(5 - it.review.freshness_score)}</strong>
                                   <span>${esc(it.review.review_text)}</span>
                                 </div>`
                              : o.order_status === "PAID"
                              ? `<button type="button" class="btn btn-secondary btn-xs"
                                         data-action="open-review-modal"
                                         data-order-no="${esc(o.order_no)}"
                                         data-line-no="${esc(it.line_no)}"
                                         data-prod-name="${esc(it.prod_name)}"
                                         data-batch-no="${esc(it.batch_no)}">
                                   写评价
                                 </button>`
                              : `<span class="product-meta">-</span>`
                          }
                        </td>
                      </tr>`
                      )
                      .join("")}
                  </tbody>
                </table>
              </div>
            </div>`
              )
              .join("")
      }
    </div>
  `;
}

// =============================================================================
// 店务端页面
// =============================================================================

function renderStaffStockIn(box) {
  box.innerHTML = `
    <div class="card" style="max-width:640px;">
      <div class="card-header">
        <h3 class="card-title">到货入库登记</h3>
      </div>
      <form id="stock-in-form">
        <div class="form-group">
          <label>商品</label>
          <select name="prod_id" required>
            ${state.staffProducts
              .map(
                (p) =>
                  `<option value="${esc(p.prod_id)}">[${esc(p.zone_name)}] ${esc(p.prod_name)} (${esc(p.unit_spec)} · 售价 ¥${money(p.retail_price)})</option>`
              )
              .join("")}
          </select>
        </div>
        <div class="form-row-2">
          <div class="form-group">
            <label>批次号</label>
            <input type="text" name="batch_no" required placeholder="请输入批次编号" />
          </div>
          <div class="form-group">
            <label>生产时间</label>
            <input type="datetime-local" name="produced_at" required value="${nowLocalDatetimeInput()}" />
          </div>
        </div>
        <div class="form-row-2">
          <div class="form-group">
            <label>入库数量</label>
            <input type="number" name="initial_qty" min="1" step="1" required value="20" />
          </div>
          <div class="form-group">
            <label>进货单价（元）</label>
            <input type="number" name="unit_cost" min="0" step="0.01" required value="10.00" />
          </div>
        </div>
        <button type="submit" class="btn btn-primary btn-lg">确认入库</button>
      </form>
    </div>
  `;

  document.getElementById("stock-in-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const fd = new FormData(e.target);
    try {
      const res = await apiFetch("/api/staff/batches", {
        method: "POST",
        body: {
          prod_id: Number(fd.get("prod_id")),
          batch_no: fd.get("batch_no"),
          produced_at: String(fd.get("produced_at")).replace("T", " "),
          initial_qty: Number(fd.get("initial_qty")),
          unit_cost: Number(fd.get("unit_cost")),
        },
      });
      showToast(res.message);
      state.activeTab = "staff-batches";
      renderSubnav();
      loadAndRenderActiveTab();
    } catch (err) {
      showToast(err.message, "error");
    }
  });
}

function renderStaffBatches(box) {
  box.innerHTML = `
    <div class="card">
      <div class="card-header">
        <h3 class="card-title">批次库存管理</h3>
        <div style="display:flex;gap:8px;align-items:center;">
          <select id="staff-batch-zone-sel" class="inline-select">
            <option value="">全部分区</option>
            ${state.staffZones
              .map(
                (z) =>
                  `<option value="${esc(z.zone_code)}" ${state.staffBatchZoneFilter === z.zone_code ? "selected" : ""}>${esc(z.zone_name)}</option>`
              )
              .join("")}
          </select>
          <button type="button" class="btn btn-outline btn-sm" data-action="refresh-tab">刷新</button>
        </div>
      </div>

      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>商品</th>
              <th>批次号</th>
              <th>生产 / 到期时间</th>
              <th>剩余保质期</th>
              <th>当前售价</th>
              <th>库存</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            ${
              state.staffBatches.length === 0
                ? `<tr><td colspan="7" class="empty-state">暂无批次数据</td></tr>`
                : state.staffBatches
                    .map((b) => {
                      const needClean = Number(b.hours_left) <= 0 && Number(b.stock_qty) > 0;
                      return `
                        <tr class="${needClean ? "row-expired-alert" : ""}">
                          <td>
                            <div class="product-zone-tag">${esc(b.zone_name)}</div>
                            <strong>${esc(b.prod_name)}</strong>
                          </td>
                          <td>${esc(b.batch_no)}</td>
                          <td class="product-meta">
                            生产：${esc(b.produced_at)}<br/>
                            到期：${esc(b.expire_at)}
                          </td>
                          <td>
                            <strong style="color:${Number(b.hours_left) <= 0 ? "var(--danger)" : "inherit"};">
                              ${Number(b.hours_left) <= 0 ? "已到期" : `${esc(b.hours_left)} 小时`}
                            </strong>
                          </td>
                          <td>
                            <span class="badge ${discountBadgeClass(b.discount_label)}">${esc(b.discount_label)}</span>
                            <strong>¥${money(b.current_price)}</strong>
                          </td>
                          <td><strong>${esc(b.stock_qty)}</strong> / ${esc(b.initial_qty)}</td>
                          <td>
                            <div style="display:flex;gap:6px;flex-wrap:wrap;">
                              ${
                                b.stock_qty > 0
                                  ? `<button type="button" class="btn btn-danger-outline btn-xs"
                                             data-action="open-stock-modal"
                                             data-mode="SPOILAGE"
                                             data-prod-id="${esc(b.prod_id)}"
                                             data-prod-name="${esc(b.prod_name)}"
                                             data-batch-no="${esc(b.batch_no)}"
                                             data-stock-qty="${esc(b.stock_qty)}"
                                             data-version="${esc(b.version)}">
                                       报损
                                     </button>`
                                  : ""
                              }
                              <button type="button" class="btn btn-outline btn-xs"
                                      data-action="open-stock-modal"
                                      data-mode="ADJUST"
                                      data-prod-id="${esc(b.prod_id)}"
                                      data-prod-name="${esc(b.prod_name)}"
                                      data-batch-no="${esc(b.batch_no)}"
                                      data-stock-qty="${esc(b.stock_qty)}"
                                      data-version="${esc(b.version)}">
                                盘点
                              </button>
                            </div>
                          </td>
                        </tr>`;
                    })
                    .join("")
            }
          </tbody>
        </table>
      </div>
    </div>
  `;

  document.getElementById("staff-batch-zone-sel").addEventListener("change", (e) => {
    state.staffBatchZoneFilter = e.target.value;
    loadAndRenderActiveTab();
  });
}

function renderStaffLogs(box) {
  box.innerHTML = `
    <div class="card">
      <div class="card-header">
        <h3 class="card-title">出入库记录</h3>
        <div style="display:flex;gap:8px;flex-wrap:wrap;">
          <select id="log-type-sel" class="inline-select">
            <option value="">全部类型</option>
            ${Object.entries(CHANGE_TYPE_META)
              .map(
                ([code, meta]) =>
                  `<option value="${esc(code)}" ${state.logTypeFilter === code ? "selected" : ""}>${esc(meta.label)}</option>`
              )
              .join("")}
          </select>
          <select id="log-prod-sel" class="inline-select">
            <option value="">全部商品</option>
            ${state.staffProducts
              .map(
                (p) =>
                  `<option value="${esc(p.prod_id)}" ${String(state.logProdFilter) === String(p.prod_id) ? "selected" : ""}>${esc(p.prod_name)}</option>`
              )
              .join("")}
          </select>
        </div>
      </div>

      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>编号</th>
              <th>时间</th>
              <th>商品</th>
              <th>批次号</th>
              <th>类型</th>
              <th>变动前</th>
              <th>变动后</th>
              <th>增减</th>
            </tr>
          </thead>
          <tbody>
            ${
              state.stockLogs.length === 0
                ? `<tr><td colspan="8" class="empty-state">暂无记录</td></tr>`
                : state.stockLogs
                    .map((l) => {
                      const meta = CHANGE_TYPE_META[l.change_type] || { label: l.change_type, cls: "badge-inactive" };
                      const sign = l.delta_qty > 0 ? `+${l.delta_qty}` : `${l.delta_qty}`;
                      const color = l.delta_qty > 0 ? "var(--forest-dark)" : "var(--danger)";
                      return `
                        <tr>
                          <td>#${esc(l.log_id)}</td>
                          <td>${esc(l.changed_at)}</td>
                          <td><strong>${esc(l.prod_name)}</strong></td>
                          <td>${esc(l.batch_no)}</td>
                          <td><span class="badge ${meta.cls}">${esc(meta.label)}</span></td>
                          <td>${esc(l.old_qty)}</td>
                          <td>${esc(l.new_qty)}</td>
                          <td><strong style="color:${color};">${esc(sign)}</strong></td>
                        </tr>`;
                    })
                    .join("")
            }
          </tbody>
        </table>
      </div>
    </div>
  `;

  document.getElementById("log-type-sel").addEventListener("change", (e) => {
    state.logTypeFilter = e.target.value;
    loadAndRenderActiveTab();
  });
  document.getElementById("log-prod-sel").addEventListener("change", (e) => {
    state.logProdFilter = e.target.value;
    loadAndRenderActiveTab();
  });
}

function renderStaffOrdersAndReviews(box) {
  box.innerHTML = `
    <div class="card">
      <div class="card-header">
        <div style="display:flex;gap:8px;">
          <button type="button" class="btn ${state.staffOrderSubView === "orders" ? "btn-primary" : "btn-outline"} btn-sm"
                  data-action="switch-order-subview" data-view="orders">
            门店订单 (${state.staffOrders.length})
          </button>
          <button type="button" class="btn ${state.staffOrderSubView === "reviews" ? "btn-primary" : "btn-outline"} btn-sm"
                  data-action="switch-order-subview" data-view="reviews">
            顾客评价 (${state.staffReviews.length})
          </button>
        </div>
      </div>

      ${
        state.staffOrderSubView === "orders"
          ? `
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>订单号</th>
                  <th>顾客</th>
                  <th>下单时间</th>
                  <th>状态</th>
                  <th>商品明细</th>
                  <th>实付金额</th>
                  <th>退货原因</th>
                </tr>
              </thead>
              <tbody>
                ${state.staffOrders
                  .map(
                    (o) => `
                  <tr>
                    <td>${esc(o.order_no)}</td>
                    <td><strong>${esc(o.real_name)}</strong> <span class="product-meta">(${esc(o.campus_card_no)})</span></td>
                    <td>${esc(o.created_at)}</td>
                    <td>
                      <span class="badge ${o.order_status === "PAID" ? "badge-status-paid" : "badge-status-refunded"}">
                        ${o.order_status === "PAID" ? "已支付" : "已退货"}
                      </span>
                    </td>
                    <td>
                      ${(o.items || [])
                        .map((it) => `${esc(it.prod_name)} (${esc(it.batch_no)}) ×${esc(it.qty)}`)
                        .join("，")}
                    </td>
                    <td><strong>¥${money(o.pay_amount)}</strong></td>
                    <td class="product-meta">${esc(o.refund_reason || "-")}</td>
                  </tr>`
                  )
                  .join("")}
              </tbody>
            </table>
          </div>`
          : `
          <div class="table-wrap">
            <table class="data-table">
              <thead>
                <tr>
                  <th>评价时间</th>
                  <th>商品与批次</th>
                  <th>供货商</th>
                  <th>顾客</th>
                  <th>评分</th>
                  <th>评价内容</th>
                </tr>
              </thead>
              <tbody>
                ${
                  state.staffReviews.length === 0
                    ? `<tr><td colspan="6" class="empty-state">暂无评价</td></tr>`
                    : state.staffReviews
                        .map(
                          (r) => `
                      <tr>
                        <td>${esc(r.reviewed_at)}</td>
                        <td><strong>${esc(r.prod_name)}</strong> (${esc(r.batch_no)})</td>
                        <td>${esc(r.supplier_name)}</td>
                        <td>${esc(r.customer_name)}</td>
                        <td style="color:#c26408;font-weight:800;">
                          ${"★".repeat(r.freshness_score)}${"☆".repeat(5 - r.freshness_score)}
                        </td>
                        <td>${esc(r.review_text)}</td>
                      </tr>`
                        )
                        .join("")
                }
              </tbody>
            </table>
          </div>`
      }
    </div>
  `;
}

// =============================================================================
// 排班与店长管理页面
// =============================================================================

function renderStaffScheduleView(box, isManagerEditable) {
  const sd = state.scheduleData;
  const zones = sd.zones || [];
  const dutyLookup = new Map();
  for (const d of sd.duties || []) {
    dutyLookup.set(`${d.shift_slot}::${d.zone_code}`, d);
  }

  const staffSectionHtml = isManagerEditable
    ? `
    <div class="card">
      <div class="card-header">
        <h3 class="card-title">员工名册</h3>
        <button type="button" class="btn btn-primary btn-sm" data-action="open-register-staff-modal">
          新增员工
        </button>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr>
              <th>工号</th>
              <th>姓名</th>
              <th>账号</th>
              <th>职务</th>
              <th>手机号</th>
              <th>入职日期</th>
              <th>类型</th>
            </tr>
          </thead>
          <tbody>
            ${state.managerStaffList
              .map(
                (st) => `
              <tr>
                <td>${esc(st.staff_no)}</td>
                <td><strong>${esc(st.real_name)}</strong></td>
                <td>${esc(st.username)}</td>
                <td><span class="badge ${st.staff_role === "MANAGER" ? "badge-log-adj" : "badge-log-init"}">${esc(STAFF_ROLE_NAMES[st.staff_role] || st.staff_role)}</span></td>
                <td>${esc(st.phone)}</td>
                <td>${esc(st.hire_date)}</td>
                <td>
                  ${
                    st.is_also_member
                      ? `<span class="badge badge-log-refund">学生兼职 (${esc(st.campus_card_no)})</span>`
                      : `<span class="product-meta">专职员工</span>`
                  }
                </td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>
    </div>`
    : "";

  box.innerHTML = `
    ${staffSectionHtml}

    <div class="card">
      <div class="card-header">
        <h3 class="card-title">门店排班表</h3>
        <div style="display:flex;align-items:center;gap:8px;">
          <input type="date" id="schedule-date-input" class="inline-input" value="${esc(sd.work_date)}" />
          ${
            isManagerEditable
              ? `<button type="button" class="btn btn-primary btn-sm" data-action="open-add-schedule-modal">新增排班</button>`
              : ""
          }
        </div>
      </div>

      <div class="table-wrap">
        <table class="data-table schedule-matrix">
          <thead>
            <tr>
              <th style="width:180px;">班次</th>
              ${zones.map((z) => `<th>${esc(z.zone_name)}</th>`).join("")}
            </tr>
          </thead>
          <tbody>
            ${SHIFT_META.map(
              (sh) => `
              <tr>
                <td style="font-weight:700;background:var(--surface-subtle);">${esc(sh.label)}</td>
                ${zones
                  .map((z) => {
                    const duty = dutyLookup.get(`${sh.code}::${z.zone_code}`);
                    if (duty) {
                      return `
                        <td>
                          <div class="duty-chip">
                            <span>${esc(duty.real_name)}</span>
                            ${
                              isManagerEditable
                                ? `<button type="button" class="btn btn-danger-outline btn-xs"
                                           data-action="remove-schedule"
                                           data-work-date="${esc(sd.work_date)}"
                                           data-shift-slot="${esc(sh.code)}"
                                           data-staff-user-id="${esc(duty.staff_user_id)}">移除</button>`
                                : ""
                            }
                          </div>
                        </td>`;
                    }
                    return `
                      <td>
                        ${
                          isManagerEditable
                            ? `<button type="button" class="btn btn-outline btn-xs"
                                       data-action="open-add-schedule-modal"
                                       data-shift-slot="${esc(sh.code)}"
                                       data-zone-code="${esc(z.zone_code)}">排班</button>`
                            : `<span class="product-meta">-</span>`
                        }
                      </td>`;
                  })
                  .join("")}
              </tr>`
            ).join("")}
          </tbody>
        </table>
      </div>

      ${
        (sd.daily_zones || []).length > 0
          ? `<div style="margin-top:12px;font-size:12.5px;color:var(--text-secondary);">
               当日分区安排：${sd.daily_zones.map((dz) => `${esc(dz.real_name)}（${esc(dz.zone_name)}）`).join(" · ")}
             </div>`
          : ""
      }
    </div>
  `;

  document.getElementById("schedule-date-input").addEventListener("change", (e) => {
    state.scheduleDate = e.target.value;
    loadAndRenderActiveTab();
  });
}

function renderManagerZones(box) {
  box.innerHTML = `
    <div class="card">
      <div class="card-header">
        <h3 class="card-title">货架分区</h3>
        <button type="button" class="btn btn-primary btn-sm" data-action="open-zone-modal">新增分区</button>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr><th>分区编码</th><th>分区名称</th><th>陈列位置</th><th>温控与说明</th><th>操作</th></tr>
          </thead>
          <tbody>
            ${state.staffZones
              .map(
                (z) => `
              <tr>
                <td>${esc(z.zone_code)}</td>
                <td><strong>${esc(z.zone_name)}</strong></td>
                <td>${esc(z.zone_location)}</td>
                <td>${esc(z.zone_remark)}</td>
                <td>
                  <button type="button" class="btn btn-outline btn-xs"
                          data-action="open-zone-modal" data-zone-code="${esc(z.zone_code)}">编辑</button>
                </td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderManagerSuppliers(box) {
  box.innerHTML = `
    <div class="card">
      <div class="card-header">
        <h3 class="card-title">供货商管理</h3>
        <button type="button" class="btn btn-primary btn-sm" data-action="open-supplier-modal">新增供货商</button>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr><th>编号</th><th>供货商名称</th><th>联系人</th><th>联系电话</th><th>操作</th></tr>
          </thead>
          <tbody>
            ${state.staffSuppliers
              .map(
                (s) => `
              <tr>
                <td>#${esc(s.supplier_id)}</td>
                <td><strong>${esc(s.supplier_name)}</strong></td>
                <td>${esc(s.contact_name)}</td>
                <td>${esc(s.contact_phone)}</td>
                <td>
                  <button type="button" class="btn btn-outline btn-xs"
                          data-action="open-supplier-modal" data-supplier-id="${esc(s.supplier_id)}">编辑</button>
                </td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderManagerProducts(box) {
  box.innerHTML = `
    <div class="card">
      <div class="card-header">
        <h3 class="card-title">商品管理</h3>
        <button type="button" class="btn btn-primary btn-sm" data-action="open-product-modal">新增商品</button>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr><th>编号</th><th>商品名称</th><th>货架分区</th><th>供货商</th><th>规格</th><th>零售价</th><th>保质期</th><th>状态</th><th>操作</th></tr>
          </thead>
          <tbody>
            ${state.staffProducts
              .map(
                (p) => `
              <tr>
                <td>#${esc(p.prod_id)}</td>
                <td><strong>${esc(p.prod_name)}</strong></td>
                <td>${esc(p.zone_name)}</td>
                <td>${esc(p.supplier_name)}</td>
                <td>${esc(p.unit_spec)}</td>
                <td><strong>¥${money(p.retail_price)}</strong></td>
                <td>${esc(p.shelf_life_hours)} 小时</td>
                <td>
                  <span class="badge ${p.is_active ? "badge-active" : "badge-inactive"}">
                    ${p.is_active ? "在售" : "已下架"}
                  </span>
                </td>
                <td>
                  <button type="button" class="btn btn-outline btn-xs"
                          data-action="open-product-modal" data-prod-id="${esc(p.prod_id)}">编辑</button>
                </td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

function renderManagerCoupons(box) {
  box.innerHTML = `
    <div class="card">
      <div class="card-header">
        <h3 class="card-title">优惠券管理</h3>
        <button type="button" class="btn btn-primary btn-sm" data-action="open-coupon-tpl-modal">新增优惠券</button>
      </div>
      <div class="table-wrap">
        <table class="data-table">
          <thead>
            <tr><th>编号</th><th>优惠券名称</th><th>使用门槛</th><th>抵扣金额</th><th>兑换积分</th><th>有效天数</th><th>状态</th><th>操作</th></tr>
          </thead>
          <tbody>
            ${state.staffCouponTemplates
              .map(
                (t) => `
              <tr>
                <td>#${esc(t.template_id)}</td>
                <td><strong>${esc(t.coupon_title)}</strong></td>
                <td>满 ¥${money(t.min_spend)}</td>
                <td><strong>减 ¥${money(t.deduct_amount)}</strong></td>
                <td>${esc(t.std_points_cost)} 积分</td>
                <td>${esc(t.valid_days)} 天</td>
                <td>
                  <span class="badge ${t.is_active ? "badge-active" : "badge-inactive"}">
                    ${t.is_active ? "启用中" : "已停用"}
                  </span>
                </td>
                <td>
                  <button type="button" class="btn btn-outline btn-xs"
                          data-action="open-coupon-tpl-modal" data-template-id="${esc(t.template_id)}">编辑</button>
                </td>
              </tr>`
              )
              .join("")}
          </tbody>
        </table>
      </div>
    </div>
  `;
}

// =============================================================================
// 弹窗表单
// =============================================================================

function openRechargeModal() {
  openModal(
    "账户充值",
    `
    <form>
      <div class="form-group">
        <label>充值金额（元）</label>
        <input type="number" name="amount" min="0.01" max="5000" step="0.01" value="100.00" required />
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-outline" data-action="close-modal">取消</button>
        <button type="submit" class="btn btn-primary">确认充值</button>
      </div>
    </form>`,
    async (fd) => {
      try {
        const res = await apiFetch("/api/member/recharge", {
          method: "POST",
          body: { amount: Number(fd.get("amount")) },
        });
        showToast(`${res.message}，当前余额 ¥${money(res.member.balance)}`);
        closeModal();
        await refreshCurrentUser();
        if (state.activeTab === "cust-wallet" || state.activeTab === "cust-shop") {
          loadAndRenderActiveTab();
        }
      } catch (err) {
        showToast(err.message, "error");
      }
    }
  );
}

function openRefundModal(orderNo) {
  openModal(
    "申请退货",
    `
    <form>
      <div class="product-meta" style="margin-bottom:12px;">
        订单号：${esc(orderNo)}。退货后实付金额将退回账户余额，有效期内已用优惠券同步退回。
      </div>
      <div class="form-group">
        <label>退货原因</label>
        <textarea name="refund_reason" rows="3" maxlength="128" required placeholder="请填写退货原因"></textarea>
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-outline" data-action="close-modal">取消</button>
        <button type="submit" class="btn btn-danger">确认退货</button>
      </div>
    </form>`,
    async (fd) => {
      try {
        const res = await apiFetch(`/api/orders/${encodeURIComponent(orderNo)}/refund`, {
          method: "POST",
          body: { refund_reason: fd.get("refund_reason") },
        });
        showToast(`退货成功，已退还 ¥${money(res.refund_amount)}`);
        closeModal();
        await refreshCurrentUser();
        loadAndRenderActiveTab();
      } catch (err) {
        showToast(err.message, "error");
      }
    }
  );
}

function openReviewModal(orderNo, lineNo, prodName, batchNo) {
  openModal(
    "商品评价",
    `
    <form>
      <div class="product-meta" style="margin-bottom:12px;">
        <strong>${esc(prodName)}</strong>（批次 ${esc(batchNo)}）
      </div>
      <div class="form-group">
        <label>评分</label>
        <select name="freshness_score" required>
          <option value="5">★★★★★ 非常满意</option>
          <option value="4">★★★★☆ 满意</option>
          <option value="3">★★★☆☆ 一般</option>
          <option value="2">★★☆☆☆ 较差</option>
          <option value="1">★☆☆☆☆ 不满意</option>
        </select>
      </div>
      <div class="form-group">
        <label>评价内容</label>
        <textarea name="review_text" rows="3" maxlength="256" required placeholder="分享商品新鲜度与口感体验..."></textarea>
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-outline" data-action="close-modal">取消</button>
        <button type="submit" class="btn btn-primary">提交评价</button>
      </div>
    </form>`,
    async (fd) => {
      try {
        const res = await apiFetch("/api/reviews", {
          method: "POST",
          body: {
            order_no: orderNo,
            line_no: Number(lineNo),
            freshness_score: Number(fd.get("freshness_score")),
            review_text: fd.get("review_text"),
          },
        });
        showToast(res.message);
        closeModal();
        loadAndRenderActiveTab();
      } catch (err) {
        showToast(err.message, "error");
      }
    }
  );
}

function openStockModal(mode, prodId, prodName, batchNo, stockQty, version) {
  const isSpoil = mode === "SPOILAGE";
  openModal(
    isSpoil ? "批次报损下架" : "库存盘点调整",
    `
    <form>
      <div class="product-meta" style="margin-bottom:12px;">
        <strong>${esc(prodName)}</strong> ｜ 批次 ${esc(batchNo)} ｜ 当前库存 <strong>${esc(stockQty)} 件</strong>
      </div>
      <div class="form-group">
        <label>${isSpoil ? "报损后剩余可售件数（全部下架填 0）" : "盘点后实际库存件数"}</label>
        <input type="number" name="new_qty" min="0" ${isSpoil ? `max="${Math.max(0, Number(stockQty) - 1)}"` : ""}
               step="1" value="${isSpoil ? 0 : esc(stockQty)}" required />
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-outline" data-action="close-modal">取消</button>
        <button type="submit" class="btn ${isSpoil ? "btn-danger" : "btn-primary"}">
          ${isSpoil ? "确认报损" : "保存盘点"}
        </button>
      </div>
    </form>`,
    async (fd) => {
      try {
        const res = await apiFetch(
          `/api/staff/batches/${encodeURIComponent(prodId)}/${encodeURIComponent(batchNo)}/stock`,
          {
            method: "PATCH",
            body: {
              new_qty: Number(fd.get("new_qty")),
              change_type: mode,
              expected_version: Number(version),
            },
          }
        );
        showToast(`库存已更新（${res.old_qty} → ${res.new_qty} 件）`);
        closeModal();
        loadAndRenderActiveTab();
      } catch (err) {
        showToast(err.message, "error");
      }
    }
  );
}

function openZoneModal(zoneCode) {
  const existing = zoneCode ? state.staffZones.find((z) => z.zone_code === zoneCode) : null;
  openModal(
    existing ? "编辑货架分区" : "新增货架分区",
    `
    <form>
      <div class="form-row-2">
        <div class="form-group">
          <label>分区编码</label>
          <input type="text" name="zone_code" value="${esc(existing?.zone_code || "")}" ${existing ? "readonly" : "required"} placeholder="如 DRINK" />
        </div>
        <div class="form-group">
          <label>分区名称</label>
          <input type="text" name="zone_name" value="${esc(existing?.zone_name || "")}" required placeholder="如 冷萃饮品区" />
        </div>
      </div>
      <div class="form-group">
        <label>陈列位置</label>
        <input type="text" name="zone_location" value="${esc(existing?.zone_location || "")}" required placeholder="如 门店南侧立式冷柜 E1" />
      </div>
      <div class="form-group">
        <label>温控与说明</label>
        <input type="text" name="zone_remark" value="${esc(existing?.zone_remark || "")}" required placeholder="如 2~6℃ 冷藏陈列" />
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-outline" data-action="close-modal">取消</button>
        <button type="submit" class="btn btn-primary">保存</button>
      </div>
    </form>`,
    async (fd) => {
      try {
        const url = existing
          ? `/api/manager/zones/${encodeURIComponent(existing.zone_code)}`
          : "/api/manager/zones";
        const body = {
          zone_name: fd.get("zone_name"),
          zone_location: fd.get("zone_location"),
          zone_remark: fd.get("zone_remark"),
        };
        if (!existing) body.zone_code = fd.get("zone_code");
        const res = await apiFetch(url, { method: existing ? "PUT" : "POST", body });
        showToast(res.message);
        closeModal();
        loadAndRenderActiveTab();
      } catch (err) {
        showToast(err.message, "error");
      }
    }
  );
}

function openSupplierModal(supplierId) {
  const existing = supplierId
    ? state.staffSuppliers.find((s) => String(s.supplier_id) === String(supplierId))
    : null;
  openModal(
    existing ? "编辑供货商" : "新增供货商",
    `
    <form>
      <div class="form-group">
        <label>供货商名称</label>
        <input type="text" name="supplier_name" value="${esc(existing?.supplier_name || "")}" required />
      </div>
      <div class="form-row-2">
        <div class="form-group">
          <label>联系人</label>
          <input type="text" name="contact_name" value="${esc(existing?.contact_name || "")}" required />
        </div>
        <div class="form-group">
          <label>联系电话</label>
          <input type="text" name="contact_phone" value="${esc(existing?.contact_phone || "")}" required />
        </div>
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-outline" data-action="close-modal">取消</button>
        <button type="submit" class="btn btn-primary">保存</button>
      </div>
    </form>`,
    async (fd) => {
      try {
        const url = existing
          ? `/api/manager/suppliers/${encodeURIComponent(existing.supplier_id)}`
          : "/api/manager/suppliers";
        const res = await apiFetch(url, {
          method: existing ? "PUT" : "POST",
          body: {
            supplier_name: fd.get("supplier_name"),
            contact_name: fd.get("contact_name"),
            contact_phone: fd.get("contact_phone"),
          },
        });
        showToast(res.message);
        closeModal();
        loadAndRenderActiveTab();
      } catch (err) {
        showToast(err.message, "error");
      }
    }
  );
}

function openProductModal(prodId) {
  const existing = prodId ? state.staffProducts.find((p) => String(p.prod_id) === String(prodId)) : null;
  openModal(
    existing ? "编辑商品" : "新增商品",
    `
    <form>
      <div class="form-group">
        <label>商品名称</label>
        <input type="text" name="prod_name" value="${esc(existing?.prod_name || "")}" required />
      </div>
      <div class="form-row-2">
        <div class="form-group">
          <label>货架分区</label>
          <select name="zone_code" required>
            ${state.staffZones
              .map(
                (z) =>
                  `<option value="${esc(z.zone_code)}" ${existing?.zone_code === z.zone_code ? "selected" : ""}>${esc(z.zone_name)}</option>`
              )
              .join("")}
          </select>
        </div>
        <div class="form-group">
          <label>供货商</label>
          <select name="supplier_id" required>
            ${state.staffSuppliers
              .map(
                (s) =>
                  `<option value="${esc(s.supplier_id)}" ${String(existing?.supplier_id) === String(s.supplier_id) ? "selected" : ""}>${esc(s.supplier_name)}</option>`
              )
              .join("")}
          </select>
        </div>
      </div>
      <div class="form-row-3">
        <div class="form-group">
          <label>规格</label>
          <input type="text" name="unit_spec" value="${esc(existing?.unit_spec || "250g/盒")}" required />
        </div>
        <div class="form-group">
          <label>零售价（元）</label>
          <input type="number" name="retail_price" min="0.01" step="0.01" value="${esc(existing?.retail_price ?? "15.00")}" required />
        </div>
        <div class="form-group">
          <label>保质期（小时）</label>
          <input type="number" name="shelf_life_hours" min="1" step="1" value="${esc(existing?.shelf_life_hours ?? "24")}" required />
        </div>
      </div>
      <div class="form-group">
        <label>状态</label>
        <select name="is_active">
          <option value="true" ${!existing || existing.is_active ? "selected" : ""}>在售</option>
          <option value="false" ${existing && !existing.is_active ? "selected" : ""}>已下架</option>
        </select>
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-outline" data-action="close-modal">取消</button>
        <button type="submit" class="btn btn-primary">保存</button>
      </div>
    </form>`,
    async (fd) => {
      try {
        const url = existing
          ? `/api/manager/products/${encodeURIComponent(existing.prod_id)}`
          : "/api/manager/products";
        const res = await apiFetch(url, {
          method: existing ? "PUT" : "POST",
          body: {
            prod_name: fd.get("prod_name"),
            zone_code: fd.get("zone_code"),
            supplier_id: Number(fd.get("supplier_id")),
            unit_spec: fd.get("unit_spec"),
            retail_price: Number(fd.get("retail_price")),
            shelf_life_hours: Number(fd.get("shelf_life_hours")),
            is_active: fd.get("is_active") === "true",
          },
        });
        showToast(res.message);
        closeModal();
        loadAndRenderActiveTab();
      } catch (err) {
        showToast(err.message, "error");
      }
    }
  );
}

function openCouponTplModal(templateId) {
  const existing = templateId
    ? state.staffCouponTemplates.find((t) => String(t.template_id) === String(templateId))
    : null;
  openModal(
    existing ? "编辑优惠券" : "新增优惠券",
    `
    <form>
      <div class="form-group">
        <label>优惠券名称</label>
        <input type="text" name="coupon_title" value="${esc(existing?.coupon_title || "")}" required placeholder="如 鲜果满25减5元券" />
      </div>
      <div class="form-row-2">
        <div class="form-group">
          <label>使用门槛（元）</label>
          <input type="number" name="min_spend" min="0.01" step="0.01" value="${esc(existing?.min_spend ?? "25.00")}" required />
        </div>
        <div class="form-group">
          <label>抵扣金额（元）</label>
          <input type="number" name="deduct_amount" min="0.01" step="0.01" value="${esc(existing?.deduct_amount ?? "5.00")}" required />
        </div>
      </div>
      <div class="form-row-2">
        <div class="form-group">
          <label>兑换积分</label>
          <input type="number" name="std_points_cost" min="1" step="1" value="${esc(existing?.std_points_cost ?? "50")}" required />
        </div>
        <div class="form-group">
          <label>有效天数</label>
          <input type="number" name="valid_days" min="1" step="1" value="${esc(existing?.valid_days ?? "7")}" required />
        </div>
      </div>
      <div class="form-group">
        <label>状态</label>
        <select name="is_active">
          <option value="true" ${!existing || existing.is_active ? "selected" : ""}>启用</option>
          <option value="false" ${existing && !existing.is_active ? "selected" : ""}>停用</option>
        </select>
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-outline" data-action="close-modal">取消</button>
        <button type="submit" class="btn btn-primary">保存</button>
      </div>
    </form>`,
    async (fd) => {
      try {
        const url = existing
          ? `/api/manager/coupon-templates/${encodeURIComponent(existing.template_id)}`
          : "/api/manager/coupon-templates";
        const res = await apiFetch(url, {
          method: existing ? "PUT" : "POST",
          body: {
            coupon_title: fd.get("coupon_title"),
            min_spend: Number(fd.get("min_spend")),
            deduct_amount: Number(fd.get("deduct_amount")),
            std_points_cost: Number(fd.get("std_points_cost")),
            valid_days: Number(fd.get("valid_days")),
            is_active: fd.get("is_active") === "true",
          },
        });
        showToast(res.message);
        closeModal();
        loadAndRenderActiveTab();
      } catch (err) {
        showToast(err.message, "error");
      }
    }
  );
}

function openRegisterStaffModal() {
  openModal(
    "新增员工",
    `
    <form id="staff-reg-modal-form">
      <div class="form-group">
        <label>添加方式</label>
        <select id="staff-reg-mode" name="mode">
          <option value="new">新建专职员工账号</option>
          <option value="bind">关联已有学生账号为兼职店员</option>
        </select>
      </div>

      <div id="staff-bind-fields" class="hidden">
        <div class="form-group">
          <label>已有账号用户名</label>
          <input type="text" name="bind_existing_username" placeholder="请输入学生登录账号" />
        </div>
      </div>

      <div id="staff-new-fields">
        <div class="form-row-2">
          <div class="form-group">
            <label>登录账号</label>
            <input type="text" name="username" placeholder="设置登录账号" />
          </div>
          <div class="form-group">
            <label>初始密码</label>
            <input type="password" name="password" value="123456" />
          </div>
        </div>
        <div class="form-row-2">
          <div class="form-group">
            <label>姓名</label>
            <input type="text" name="real_name" placeholder="请输入姓名" />
          </div>
          <div class="form-group">
            <label>手机号</label>
            <input type="text" name="phone" placeholder="请输入手机号" />
          </div>
        </div>
      </div>

      <div class="form-row-3">
        <div class="form-group">
          <label>工号</label>
          <input type="text" name="staff_no" required placeholder="如 FS-C005" />
        </div>
        <div class="form-group">
          <label>职务</label>
          <select name="staff_role">
            <option value="CLERK">店员</option>
            <option value="MANAGER">店长</option>
          </select>
        </div>
        <div class="form-group">
          <label>入职日期</label>
          <input type="date" name="hire_date" value="${todayDateString()}" required />
        </div>
      </div>

      <div class="modal-actions">
        <button type="button" class="btn btn-outline" data-action="close-modal">取消</button>
        <button type="submit" class="btn btn-primary">确认添加</button>
      </div>
    </form>`,
    async (fd) => {
      const isBind = fd.get("mode") === "bind";
      try {
        const res = await apiFetch("/api/manager/staff", {
          method: "POST",
          body: {
            bind_existing_username: isBind ? fd.get("bind_existing_username") : "",
            username: isBind ? "" : fd.get("username"),
            password: isBind ? "" : fd.get("password"),
            real_name: isBind ? "" : fd.get("real_name"),
            phone: isBind ? "" : fd.get("phone"),
            staff_no: fd.get("staff_no"),
            staff_role: fd.get("staff_role"),
            hire_date: fd.get("hire_date"),
          },
        });
        showToast(res.message);
        closeModal();
        loadAndRenderActiveTab();
      } catch (err) {
        showToast(err.message, "error");
      }
    }
  );

  const modeSel = document.getElementById("staff-reg-mode");
  modeSel.addEventListener("change", () => {
    const isBind = modeSel.value === "bind";
    document.getElementById("staff-bind-fields").classList.toggle("hidden", !isBind);
    document.getElementById("staff-new-fields").classList.toggle("hidden", isBind);
  });
}

function openAddScheduleModal(presetSlot, presetZone) {
  const zones = state.scheduleData.zones || [];
  openModal(
    "新增排班",
    `
    <form>
      <div class="form-group">
        <label>日期</label>
        <input type="date" name="work_date" value="${esc(state.scheduleDate || todayDateString())}" required />
      </div>
      <div class="form-row-2">
        <div class="form-group">
          <label>班次</label>
          <select name="shift_slot" required>
            ${SHIFT_META.map(
              (s) =>
                `<option value="${esc(s.code)}" ${presetSlot === s.code ? "selected" : ""}>${esc(s.label)}</option>`
            ).join("")}
          </select>
        </div>
        <div class="form-group">
          <label>货架分区</label>
          <select name="zone_code" required>
            ${zones
              .map(
                (z) =>
                  `<option value="${esc(z.zone_code)}" ${presetZone === z.zone_code ? "selected" : ""}>${esc(z.zone_name)}</option>`
              )
              .join("")}
          </select>
        </div>
      </div>
      <div class="form-group">
        <label>值班员工</label>
        <select name="staff_user_id" required>
          ${state.managerStaffList
            .map(
              (st) =>
                `<option value="${esc(st.user_id)}">${esc(st.real_name)}（${esc(st.staff_no)}）</option>`
            )
            .join("")}
        </select>
      </div>
      <div class="modal-actions">
        <button type="button" class="btn btn-outline" data-action="close-modal">取消</button>
        <button type="submit" class="btn btn-primary">保存排班</button>
      </div>
    </form>`,
    async (fd) => {
      try {
        const wdate = fd.get("work_date");
        const res = await apiFetch("/api/manager/schedules", {
          method: "POST",
          body: {
            work_date: wdate,
            shift_slot: fd.get("shift_slot"),
            zone_code: fd.get("zone_code"),
            staff_user_id: Number(fd.get("staff_user_id")),
          },
        });
        state.scheduleDate = wdate;
        showToast(res.message);
        closeModal();
        loadAndRenderActiveTab();
      } catch (err) {
        showToast(err.message, "error");
      }
    }
  );
}

// =============================================================================
// 事件绑定与初始化
// =============================================================================

document.addEventListener("click", async (e) => {
  const btn = e.target.closest("[data-action]");
  if (!btn) return;
  const action = btn.dataset.action;

  if (action === "switch-auth-tab") {
    const isLogin = btn.dataset.tab === "login";
    document.querySelectorAll(".auth-tab").forEach((el) => el.classList.toggle("active", el === btn));
    document.getElementById("login-form").classList.toggle("hidden", !isLogin);
    document.getElementById("register-form").classList.toggle("hidden", isLogin);
  } else if (action === "logout") {
    clearSession();
    showToast("已退出登录", "info");
    renderAppShell();
  } else if (action === "switch-role") {
    const nextRole = btn.dataset.role;
    if (nextRole && nextRole !== state.activeRole) {
      state.activeRole = nextRole;
      localStorage.setItem(STORAGE_ROLE_KEY, nextRole);
      resetDefaultTabForRole();
      showToast(`已切换至${ROLE_LABELS[nextRole] || nextRole}`, "info");
      renderTopbar();
      renderSubnav();
      loadAndRenderActiveTab();
    }
  } else if (action === "switch-tab") {
    state.activeTab = btn.dataset.tab;
    renderSubnav();
    loadAndRenderActiveTab();
  } else if (action === "refresh-tab") {
    loadAndRenderActiveTab();
  } else if (action === "close-modal") {
    closeModal();
  } else if (action === "filter-shop-zone") {
    state.selectedZone = btn.dataset.zone;
    renderCustomerShop(document.getElementById("workspace-content"));
  } else if (action === "add-basket") {
    const pid = Number(btn.dataset.prodId);
    const bno = btn.dataset.batchNo;
    const prod = state.catalogProducts.find((p) => p.prod_id === pid);
    const batch = prod?.batches?.find((b) => b.batch_no === bno);
    if (!prod || !batch) return;

    const existing = state.basket.find((it) => it.prod_id === pid && it.batch_no === bno);
    if (existing) {
      if (existing.qty >= batch.stock_qty) {
        showToast(`该批次仅剩 ${batch.stock_qty} 件库存`, "error");
        return;
      }
      existing.qty += 1;
    } else {
      state.basket.push({
        prod_id: pid,
        prod_name: prod.prod_name,
        unit_spec: prod.unit_spec,
        batch_no: bno,
        current_price: batch.current_price,
        stock_qty: batch.stock_qty,
        discount_label: batch.discount_label,
        qty: 1,
      });
    }
    renderCustomerShop(document.getElementById("workspace-content"));
  } else if (action === "step-basket") {
    const pid = Number(btn.dataset.prodId);
    const bno = btn.dataset.batchNo;
    const delta = Number(btn.dataset.delta);
    const idx = state.basket.findIndex((it) => it.prod_id === pid && it.batch_no === bno);
    if (idx === -1) return;
    const item = state.basket[idx];
    const nextQty = item.qty + delta;
    if (nextQty <= 0) {
      state.basket.splice(idx, 1);
    } else if (nextQty > item.stock_qty) {
      showToast(`最多可购买 ${item.stock_qty} 件`, "error");
      return;
    } else {
      item.qty = nextQty;
    }
    renderCustomerShop(document.getElementById("workspace-content"));
  } else if (action === "clear-basket") {
    state.basket = [];
    state.selectedCouponId = "";
    renderCustomerShop(document.getElementById("workspace-content"));
  } else if (action === "submit-order") {
    if (state.basket.length === 0) return;
    btn.disabled = true;
    try {
      const res = await apiFetch("/api/orders", {
        method: "POST",
        body: {
          items: state.basket.map((it) => ({
            prod_id: it.prod_id,
            batch_no: it.batch_no,
            qty: it.qty,
          })),
          coupon_id: state.selectedCouponId ? Number(state.selectedCouponId) : null,
        },
      });
      showToast(`支付成功，实付 ¥${money(res.pay_amount)}，获得 ${res.earned_points} 积分`);
      state.basket = [];
      state.selectedCouponId = "";
      await refreshCurrentUser();
      await loadAndRenderActiveTab();
    } catch (err) {
      showToast(err.message, "error");
      btn.disabled = false;
    }
  } else if (action === "open-recharge-modal") {
    openRechargeModal();
  } else if (action === "quick-recharge") {
    try {
      const res = await apiFetch("/api/member/recharge", {
        method: "POST",
        body: { amount: Number(btn.dataset.amount) },
      });
      showToast(`${res.message}，余额 ¥${money(res.member.balance)}`);
      await refreshCurrentUser();
      loadAndRenderActiveTab();
    } catch (err) {
      showToast(err.message, "error");
    }
  } else if (action === "redeem-coupon") {
    try {
      const res = await apiFetch("/api/coupons/redeem", {
        method: "POST",
        body: { template_id: Number(btn.dataset.templateId) },
      });
      showToast(`${res.message}`);
      await refreshCurrentUser();
      loadAndRenderActiveTab();
    } catch (err) {
      showToast(err.message, "error");
    }
  } else if (action === "open-refund-modal") {
    openRefundModal(btn.dataset.orderNo);
  } else if (action === "open-review-modal") {
    openReviewModal(btn.dataset.orderNo, btn.dataset.lineNo, btn.dataset.prodName, btn.dataset.batchNo);
  } else if (action === "open-stock-modal") {
    openStockModal(
      btn.dataset.mode,
      btn.dataset.prodId,
      btn.dataset.prodName,
      btn.dataset.batchNo,
      btn.dataset.stockQty,
      btn.dataset.version
    );
  } else if (action === "switch-order-subview") {
    state.staffOrderSubView = btn.dataset.view;
    renderStaffOrdersAndReviews(document.getElementById("workspace-content"));
  } else if (action === "open-zone-modal") {
    openZoneModal(btn.dataset.zoneCode || "");
  } else if (action === "open-supplier-modal") {
    openSupplierModal(btn.dataset.supplierId || "");
  } else if (action === "open-product-modal") {
    openProductModal(btn.dataset.prodId || "");
  } else if (action === "open-coupon-tpl-modal") {
    openCouponTplModal(btn.dataset.templateId || "");
  } else if (action === "open-register-staff-modal") {
    openRegisterStaffModal();
  } else if (action === "open-add-schedule-modal") {
    openAddScheduleModal(btn.dataset.shiftSlot || "", btn.dataset.zoneCode || "");
  } else if (action === "remove-schedule") {
    try {
      const params = new URLSearchParams({
        work_date: btn.dataset.workDate,
        shift_slot: btn.dataset.shiftSlot,
        staff_user_id: btn.dataset.staffUserId,
      });
      const res = await apiFetch(`/api/manager/schedules?${params.toString()}`, {
        method: "DELETE",
      });
      showToast(res.message);
      loadAndRenderActiveTab();
    } catch (err) {
      showToast(err.message, "error");
    }
  }
});

document.getElementById("modal-overlay").addEventListener("click", (e) => {
  if (e.target.id === "modal-overlay") {
    closeModal();
  }
});

document.getElementById("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  try {
    const res = await apiFetch("/api/auth/login", {
      method: "POST",
      body: {
        username: fd.get("username"),
        password: fd.get("password"),
      },
    });
    applyLoginSession(res.token, res.user);
    showToast(`欢迎，${res.user.real_name}`);
    renderAppShell();
  } catch (err) {
    showToast(err.message, "error");
  }
});

document.getElementById("register-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  try {
    const res = await apiFetch("/api/auth/register", {
      method: "POST",
      body: {
        username: fd.get("username"),
        password: fd.get("password"),
        real_name: fd.get("real_name"),
        phone: fd.get("phone"),
        campus_card_no: fd.get("campus_card_no"),
      },
    });
    applyLoginSession(res.token, res.user);
    showToast(`注册成功，欢迎 ${res.user.real_name}`);
    renderAppShell();
  } catch (err) {
    showToast(err.message, "error");
  }
});

async function bootstrap() {
  if (state.token) {
    try {
      const res = await apiFetch("/api/auth/me");
      state.user = res.user;
      const roles = state.user.available_roles || [];
      if (!roles.includes(state.activeRole)) {
        state.activeRole = roles[0] || "";
      }
      resetDefaultTabForRole();
    } catch (_err) {
      clearSession();
    }
  }
  renderAppShell();
}

bootstrap();
