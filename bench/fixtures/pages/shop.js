// Kumo Supply SPA: history.pushState routing over /shop, /shop/p/:id, /shop/cart, /shop/checkout, /shop/done/:id.
const config = JSON.parse(document.getElementById("shop-config").textContent);
const app = document.getElementById("app");
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const yen = (n) => `¥${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",")}`;
const PAGE_SIZE = 12;
const categoryLabel = (id) => config.categories.find((c) => c.id === id)?.label ?? id;
const thumbColor = (id) => `hsl(${(Number(id) * 47) % 360} 35% 82%)`;

let renderToken = 0; // bumps on every navigation so stale async work can bail out

async function api(method, path, body) {
  const res = await fetch(path, {
    method,
    headers: body ? { "Content-Type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(data.error || `Request failed (${res.status})`), { data });
  return data;
}

function setCartCount(cart) {
  $("#cart-count").textContent = cart.count;
}

let toastTimer;
function toast(message) {
  const el = $("#toast");
  el.textContent = message;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.hidden = true), 3000);
}

// ---------- router ----------
const routes = [
  [/^\/shop\/?$/, listView],
  [/^\/shop\/p\/([^/]+)$/, productView],
  [/^\/shop\/cart$/, cartView],
  [/^\/shop\/checkout$/, checkoutView],
  [/^\/shop\/done\/([^/]+)$/, doneView],
];

function render() {
  const token = ++renderToken;
  window.scrollTo(0, 0);
  for (const [re, view] of routes) {
    const m = re.exec(location.pathname);
    if (m) return view(token, ...m.slice(1).map(decodeURIComponent));
  }
  app.innerHTML = `<h1>Page not found</h1><p><a href="/shop" data-link>Back to the shop</a></p>`;
}

function navigate(path) {
  history.pushState(null, "", path);
  render();
}

document.addEventListener("click", (e) => {
  const a = e.target.closest("a[data-link]");
  if (!a || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
  e.preventDefault();
  navigate(a.getAttribute("href"));
});
window.addEventListener("popstate", render);

// ---------- product list ----------
function listView(token) {
  document.title = "All products · Kumo Supply";
  const params = new URLSearchParams(location.search);
  const state = { q: params.get("q") ?? "", category: params.get("category") ?? "", sort: params.get("sort") ?? "featured", offset: 0, total: 0 };
  app.innerHTML = `
    <h1>All products</h1>
    <div class="toolbar">
      <div><label for="search">Search products</label><input type="search" id="search" placeholder="Search by name…" value="${esc(state.q)}"></div>
      <div><label for="category">Category</label><select id="category"><option value="">All categories</option>
        ${config.categories.map((c) => `<option value="${c.id}"${c.id === state.category ? " selected" : ""}>${esc(c.label)}</option>`).join("")}</select></div>
      <div><label for="sort">Sort by</label><select id="sort">
        ${[["featured", "Featured"], ["price-asc", "Price: low to high"], ["price-desc", "Price: high to low"], ["name", "Name"], ["rating", "Top rated"]]
          .map(([v, l]) => `<option value="${v}"${v === state.sort ? " selected" : ""}>${l}</option>`).join("")}</select></div>
    </div>
    <p class="results-meta" id="results-meta" aria-live="polite">Loading…</p>
    <div class="grid" id="grid"></div>
    <div class="load-more"><button type="button" class="btn secondary" id="load-more" hidden>Load more</button></div>`;

  let queryToken = 0;
  async function load(append) {
    const mine = ++queryToken;
    const qs = new URLSearchParams({ q: state.q, category: state.category, sort: state.sort, offset: String(state.offset), limit: String(PAGE_SIZE) });
    const data = await api("GET", `/api/products?${qs}`);
    if (mine !== queryToken || token !== renderToken) return;
    state.total = data.total;
    const cards = data.items.map(cardHtml).join("");
    $("#grid").innerHTML = append ? $("#grid").innerHTML + cards : cards;
    const shown = Math.min(state.offset + data.items.length, data.total);
    $("#results-meta").textContent = data.total === 0 ? "No products match your search." : `Showing ${shown} of ${data.total} products`;
    $("#load-more").hidden = shown >= data.total;
  }
  function refresh() {
    state.offset = 0;
    const qs = new URLSearchParams();
    if (state.q) qs.set("q", state.q);
    if (state.category) qs.set("category", state.category);
    if (state.sort !== "featured") qs.set("sort", state.sort);
    history.replaceState(null, "", `/shop${qs.toString() ? `?${qs}` : ""}`);
    $("#results-meta").textContent = "Loading…";
    load(false);
  }
  let debounce;
  $("#search").addEventListener("input", (e) => {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      state.q = e.target.value.trim();
      refresh();
    }, 200);
  });
  $("#category").addEventListener("change", (e) => ((state.category = e.target.value), refresh()));
  $("#sort").addEventListener("change", (e) => ((state.sort = e.target.value), refresh()));
  $("#load-more").addEventListener("click", () => {
    state.offset += PAGE_SIZE;
    load(true);
  });
  load(false);
}

function cardHtml(p) {
  return `<article class="product-card">
    <div class="thumb" style="background:${thumbColor(p.id)}" aria-hidden="true"></div>
    <div class="body">
      <a href="/shop/p/${p.id}" data-link>${esc(p.name)}</a>
      <span class="muted">${esc(categoryLabel(p.category))}</span>
      <span class="price">${p.hasOptions ? "From " : ""}${yen(p.price)}</span>
      <span class="muted">★ ${p.rating.toFixed(1)} (${p.reviews})</span>
    </div></article>`;
}

// ---------- product detail ----------
async function productView(token, id) {
  document.title = "Loading… · Kumo Supply";
  app.innerHTML = `<div class="detail" aria-busy="true"><div class="thumb skeleton"></div><div>
    <div class="sk-line skeleton" style="width:70%;height:28px"></div><div class="sk-line skeleton" style="width:30%"></div>
    <div class="sk-line skeleton"></div><div class="sk-line skeleton"></div><div class="sk-line skeleton" style="width:50%"></div></div></div>`;
  let p;
  try {
    p = await api("GET", `/api/products/${encodeURIComponent(id)}`);
  } catch (err) {
    if (token === renderToken) app.innerHTML = `<h1>Product not found</h1><p><a href="/shop" data-link>Back to the shop</a></p>`;
    return;
  }
  if (token !== renderToken) return;
  document.title = `${p.name} · Kumo Supply`;
  let qty = 1;
  const optionSelect = (o) => {
    const placeholder = o.name === "size" ? `<option value="">Select ${esc(o.label.toLowerCase())}…</option>` : "";
    const opts = o.values.map((v) => `<option value="${esc(v.value)}">${esc(v.value)}${v.delta ? ` (+${yen(v.delta)})` : ""}</option>`).join("");
    return `<div class="field"><label for="opt-${o.name}">${esc(o.label)}</label><select id="opt-${o.name}" data-option="${o.name}">${placeholder}${opts}</select></div>`;
  };
  app.innerHTML = `
    <nav class="crumbs" aria-label="Breadcrumb"><a href="/shop" data-link>All products</a> › <a href="/shop?category=${p.category}" data-link>${esc(categoryLabel(p.category))}</a></nav>
    <div class="detail">
      <div class="thumb" style="background:${thumbColor(p.id)}" aria-hidden="true"></div>
      <div>
        <h1>${esc(p.name)}</h1>
        <p class="muted">★ ${p.rating.toFixed(1)} · ${p.reviews} reviews · SKU ${esc(p.id)}</p>
        <p class="price" id="price">${yen(p.price)}</p>
        <p>${esc(p.description)}</p>
        ${p.options.map(optionSelect).join("")}
        <div class="field"><span class="label" id="qty-label">Quantity</span>
          <div class="stepper" role="group" aria-labelledby="qty-label">
            <button type="button" id="qty-dec" aria-label="Decrease quantity">−</button>
            <output id="qty" aria-live="polite">1</output>
            <button type="button" id="qty-inc" aria-label="Increase quantity">+</button>
          </div></div>
        <p class="error" id="add-error" role="alert"></p>
        <button type="button" class="btn primary" id="add-to-cart">Add to cart</button>
      </div>
    </div>`;
  const choice = () => Object.fromEntries($$("select[data-option]").map((s) => [s.dataset.option, s.value]));
  const updatePrice = () => {
    const c = choice();
    const price = p.options.reduce((sum, o) => sum + (o.values.find((v) => v.value === c[o.name])?.delta ?? 0), p.price);
    $("#price").textContent = yen(price);
  };
  $$("select[data-option]").forEach((s) => s.addEventListener("change", () => ((($("#add-error").textContent = ""), updatePrice()))));
  const setQty = (n) => {
    qty = Math.max(1, Math.min(10, n));
    $("#qty").textContent = String(qty);
  };
  $("#qty-dec").addEventListener("click", () => setQty(qty - 1));
  $("#qty-inc").addEventListener("click", () => setQty(qty + 1));
  $("#add-to-cart").addEventListener("click", async () => {
    const c = choice();
    const missing = p.options.find((o) => !c[o.name]);
    if (missing) return void ($("#add-error").textContent = `Please select a ${missing.label.toLowerCase()}.`);
    const btn = $("#add-to-cart");
    btn.disabled = true;
    try {
      const cart = await api("POST", "/api/cart/items", { productId: p.id, size: c.size ?? "", color: c.color ?? "", qty });
      setCartCount(cart);
      const variant = [c.size, c.color].filter(Boolean).join(" / ");
      toast(`Added to cart: ${qty} × ${p.name}${variant ? ` (${variant})` : ""}`);
    } catch (err) {
      $("#add-error").textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  });
}

// ---------- cart ----------
function totalsHtml(cart) {
  return `<dl class="totals">
    <dt>Subtotal</dt><dd>${yen(cart.subtotal)}</dd>
    ${cart.coupon ? `<dt>Discount (${esc(cart.coupon)})</dt><dd>−${yen(cart.discount)}</dd>` : ""}
    <dt>Shipping</dt><dd>${cart.shippingFee ? yen(cart.shippingFee) : "Free"}</dd>
    <dt class="grand">Total</dt><dd class="grand" id="grand-total">${yen(cart.total)}</dd></dl>`;
}

const variantText = (it) => [it.size && `Size: ${it.size}`, it.color && `Color: ${it.color}`].filter(Boolean).join(" · ");

async function cartView(token) {
  document.title = "Cart · Kumo Supply";
  app.innerHTML = `<h1>Your cart</h1><p class="muted">Loading…</p>`;
  const cart = await api("GET", "/api/cart");
  if (token !== renderToken) return;
  paintCart(cart);
}

function paintCart(cart) {
  setCartCount(cart);
  if (cart.items.length === 0) {
    app.innerHTML = `<h1>Your cart</h1><p>Your cart is empty.</p><p><a href="/shop" data-link>Continue shopping</a></p>`;
    return;
  }
  app.innerHTML = `<h1>Your cart</h1>
    <table class="cart"><thead><tr><th>Product</th><th>Price</th><th>Quantity</th><th>Total</th><th><span class="sr-only">Actions</span></th></tr></thead><tbody>
    ${cart.items.map((it) => `<tr data-line="${it.lineId}">
      <td><a href="/shop/p/${it.productId}" data-link>${esc(it.name)}</a><div class="muted">${esc(variantText(it))}</div></td>
      <td>${yen(it.unitPrice)}</td>
      <td><div class="stepper" role="group" aria-label="Quantity for ${esc(it.name)}">
        <button type="button" data-act="dec" aria-label="Decrease quantity">−</button><output>${it.qty}</output>
        <button type="button" data-act="inc" aria-label="Increase quantity">+</button></div></td>
      <td>${yen(it.lineTotal)}</td>
      <td><button type="button" class="linkish" data-act="remove">Remove</button></td></tr>`).join("")}
    </tbody></table>
    <div class="cart-bottom">
      <div class="card"><label for="coupon">Coupon code</label>
        ${cart.coupon
          ? `<p><span class="badge green">${esc(cart.coupon)} applied</span> 10% off your order · <button type="button" class="linkish" id="remove-coupon">Remove</button></p>`
          : `<div class="coupon-row"><input type="text" id="coupon" autocomplete="off"><button type="button" class="btn secondary" id="apply-coupon">Apply</button></div>`}
        <p class="error" id="coupon-error" role="alert"></p></div>
      <div class="card">${totalsHtml(cart)}<p><a href="/shop/checkout" data-link class="btn primary" style="width:100%;text-align:center">Proceed to checkout</a></p></div>
    </div>`;
  $$("tr[data-line]").forEach((row) => {
    const lineId = row.dataset.line;
    const it = cart.items.find((x) => x.lineId === lineId);
    row.addEventListener("click", async (e) => {
      const act = e.target.closest("button")?.dataset.act;
      if (!act) return;
      if (act === "remove") return paintCart(await api("DELETE", `/api/cart/items/${lineId}`));
      const qty = act === "inc" ? Math.min(10, it.qty + 1) : it.qty - 1;
      if (qty < 1) return;
      paintCart(await api("PATCH", `/api/cart/items/${lineId}`, { qty }));
    });
  });
  $("#apply-coupon")?.addEventListener("click", async () => {
    try {
      paintCart(await api("POST", "/api/cart/coupon", { code: $("#coupon").value }));
    } catch (err) {
      $("#coupon-error").textContent = err.message;
    }
  });
  $("#remove-coupon")?.addEventListener("click", async () => paintCart(await api("DELETE", "/api/cart/coupon")));
}

// ---------- checkout ----------
async function checkoutView(token) {
  document.title = "Checkout · Kumo Supply";
  app.innerHTML = `<h1>Checkout</h1><p class="muted">Loading…</p>`;
  const cart = await api("GET", "/api/cart");
  if (token !== renderToken) return;
  setCartCount(cart);
  if (cart.items.length === 0) {
    app.innerHTML = `<h1>Checkout</h1><p>Your cart is empty.</p><p><a href="/shop" data-link>Continue shopping</a></p>`;
    return;
  }
  const field = (id, label, input) => `<div class="field"><label for="${id}">${label}</label>${input}<p class="error" id="${id}-error"></p></div>`;
  app.innerHTML = `<h1>Checkout</h1>
    <div id="checkout-error" class="error-summary" role="alert" hidden></div>
    <div class="checkout">
      <form id="checkout-form" class="card" novalidate>
        <h2>Shipping address</h2>
        ${field("name", "Full name", `<input type="text" id="name" autocomplete="name">`)}
        ${field("postalCode", "Postal code", `<input type="text" id="postalCode" autocomplete="postal-code" placeholder="123-4567">`)}
        ${field("prefecture", "Prefecture", `<select id="prefecture"><option value="">Select…</option>${config.prefectures.map((p) => `<option>${esc(p)}</option>`).join("")}</select>`)}
        ${field("address", "Address", `<input type="text" id="address" autocomplete="street-address" placeholder="City, ward, street, building">`)}
        <h2>Delivery</h2>
        ${field("deliveryDate", "Delivery date", `<input type="date" id="deliveryDate" min="${config.minDeliveryDate}" max="${config.maxDeliveryDate}">`)}
        ${field("timeSlot", "Delivery time", `<select id="timeSlot"><option value="">Select a time slot…</option>${config.timeSlots.map((t) => `<option value="${t.value}">${esc(t.label)}</option>`).join("")}</select>`)}
        <fieldset><legend>Payment method</legend>
          ${config.paymentMethods.map((m) => `<label class="radio"><input type="radio" name="payment" value="${m.value}"> ${esc(m.label)}</label>`).join("")}
          <p class="error" id="payment-error"></p></fieldset>
        <div class="actions"><button type="submit" class="btn primary" id="place-order">Place order</button></div>
      </form>
      <aside class="card"><h2>Order summary</h2>
        <ul class="order-lines">${cart.items.map((it) => `<li><span>${it.qty} × ${esc(it.name)}<br><span class="muted">${esc(variantText(it))}</span></span><span>${yen(it.lineTotal)}</span></li>`).join("")}</ul>
        ${totalsHtml(cart)}</aside>
    </div>`;
  $("#checkout-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    $$("#checkout-form .error").forEach((el) => (el.textContent = ""));
    $("#checkout-error").hidden = true;
    const shipping = Object.fromEntries(["name", "postalCode", "prefecture", "address", "deliveryDate", "timeSlot"].map((k) => [k, $(`#${k}`).value]));
    const payment = $("input[name=payment]:checked")?.value ?? "";
    const btn = $("#place-order");
    btn.disabled = true;
    btn.textContent = "Placing order…";
    try {
      const res = await api("POST", "/api/orders", { shipping, payment });
      navigate(`/shop/done/${res.orderId}`);
    } catch (err) {
      for (const [k, msg] of Object.entries(err.data?.fields ?? {})) $(`#${k}-error`).textContent = msg;
      $("#checkout-error").textContent = err.message;
      $("#checkout-error").hidden = false;
      btn.disabled = false;
      btn.textContent = "Place order";
    }
  });
}

// ---------- confirmation ----------
async function doneView(token, orderId) {
  document.title = "Order placed · Kumo Supply";
  app.innerHTML = `<p class="muted">Loading…</p>`;
  let order;
  try {
    order = await api("GET", `/api/orders/${encodeURIComponent(orderId)}`);
  } catch {
    if (token === renderToken) app.innerHTML = `<h1>Order not found</h1>`;
    return;
  }
  if (token !== renderToken) return;
  setCartCount({ count: 0 });
  const slot = config.timeSlots.find((t) => t.value === order.shipping.timeSlot)?.label ?? order.shipping.timeSlot;
  const pay = config.paymentMethods.find((m) => m.value === order.payment)?.label ?? order.payment;
  app.innerHTML = `<h1>Thank you for your order!</h1>
    <div class="card">
      <p>Order number: <strong id="order-number">${esc(order.orderId)}</strong></p>
      <p>Grand total: <strong id="order-total">${yen(order.total)}</strong></p>
      <p class="muted">Delivery on ${esc(order.shipping.deliveryDate)}, ${esc(slot)} · ${esc(pay)}</p>
      <p class="muted">Ship to ${esc(order.shipping.name)}, ${esc(order.shipping.postalCode)} ${esc(order.shipping.prefecture)}, ${esc(order.shipping.address)}</p>
      <p><a href="/shop" data-link>Continue shopping</a></p>
    </div>`;
}

api("GET", "/api/cart").then(setCartCount).catch(() => {});
render();
