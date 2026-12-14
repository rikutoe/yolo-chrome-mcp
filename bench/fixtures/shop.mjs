// "shop" fixture: an SPA shell for /shop/* plus a JSON API for products, the cart and orders.
// The cart lives on the server so reset() clears it and state() can show it.
import { readFile } from "node:fs/promises";
import { PREFECTURES, readJson, send, sendJson, shortHash, sleep, TODAY } from "./lib.mjs";
import {
  buildCatalog, CATEGORIES, COUPONS, MAX_DELIVERY_DATE, MIN_DELIVERY_DATE, PAYMENT_METHODS, priceOrder,
  resolveVariant, TIME_SLOTS,
} from "./shop-catalog.mjs";

const PRODUCTS = buildCatalog();
const BY_ID = new Map(PRODUCTS.map((p) => [p.id, p]));
const PAGE_SIZE = 12;
const SORTS = {
  featured: (a, b) => a.featuredRank - b.featuredRank,
  "price-asc": (a, b) => a.price - b.price || a.name.localeCompare(b.name),
  "price-desc": (a, b) => b.price - a.price || a.name.localeCompare(b.name),
  name: (a, b) => a.name.localeCompare(b.name),
  rating: (a, b) => b.rating - a.rating || a.name.localeCompare(b.name),
};

const str = (v) => (typeof v === "string" ? v : v == null ? "" : String(v)).trim();
const summary = (p) => ({ id: p.id, name: p.name, category: p.category, price: p.price, rating: p.rating, reviews: p.reviews, hasOptions: p.options.length > 0 });

export function validateShipping(raw) {
  const s = {
    name: str(raw?.name).replace(/\s+/g, " "),
    postalCode: str(raw?.postalCode),
    prefecture: str(raw?.prefecture),
    address: str(raw?.address).replace(/\s+/g, " "),
    deliveryDate: str(raw?.deliveryDate),
    timeSlot: str(raw?.timeSlot),
  };
  const errors = {};
  if (!s.name) errors.name = "Enter the recipient's name.";
  if (!/^\d{3}-?\d{4}$/.test(s.postalCode)) errors.postalCode = "Enter a 7-digit postal code, like 100-0001.";
  if (!PREFECTURES.some((p) => p.name === s.prefecture)) errors.prefecture = "Select a prefecture.";
  if (!s.address) errors.address = "Enter the street address.";
  if (!(s.deliveryDate >= MIN_DELIVERY_DATE && s.deliveryDate <= MAX_DELIVERY_DATE))
    errors.deliveryDate = `Choose a delivery date between ${MIN_DELIVERY_DATE} and ${MAX_DELIVERY_DATE}.`;
  if (!TIME_SLOTS.some((t) => t.value === s.timeSlot)) errors.timeSlot = "Select a delivery time slot.";
  return { shipping: s, errors };
}

export function shopConfig() {
  return {
    today: TODAY,
    categories: CATEGORIES,
    prefectures: PREFECTURES.map((p) => p.name),
    timeSlots: TIME_SLOTS,
    paymentMethods: PAYMENT_METHODS,
    minDeliveryDate: MIN_DELIVERY_DATE,
    maxDeliveryDate: MAX_DELIVERY_DATE,
  };
}

export function createShopSite({ pagesDir }) {
  let cart;
  let orders;
  let lineSeq;
  const reset = () => {
    cart = { lines: [], coupon: null };
    orders = [];
    lineSeq = 0;
  };
  reset();

  const cartView = () => {
    const priced = priceOrder(PRODUCTS, cart.lines, cart.coupon);
    return {
      ...priced,
      items: priced.items.map((it, i) => ({ ...it, lineId: cart.lines[i].lineId })),
      count: cart.lines.reduce((n, l) => n + l.qty, 0),
    };
  };

  const api = [
    ["GET", /^\/api\/products$/, async (req, res, url) => {
      const q = str(url.searchParams.get("q")).toLowerCase();
      const category = str(url.searchParams.get("category"));
      const sort = SORTS[url.searchParams.get("sort")] ? url.searchParams.get("sort") : "featured";
      const offset = Math.max(0, Number(url.searchParams.get("offset")) || 0);
      const limit = Math.min(48, Math.max(1, Number(url.searchParams.get("limit")) || PAGE_SIZE));
      const matched = PRODUCTS.filter((p) => (!category || p.category === category) && (!q || p.name.toLowerCase().includes(q)))
        .sort(SORTS[sort]);
      await sleep(150);
      sendJson(res, 200, { total: matched.length, offset, items: matched.slice(offset, offset + limit).map(summary) });
    }],
    ["GET", /^\/api\/products\/([^/]+)$/, async (req, res, url, [id]) => {
      await sleep(400);
      const p = BY_ID.get(id);
      if (!p) return sendJson(res, 404, { error: "Product not found." });
      const { featuredRank, ...product } = p;
      sendJson(res, 200, product);
    }],
    ["GET", /^\/api\/cart$/, (req, res) => sendJson(res, 200, cartView())],
    ["POST", /^\/api\/cart\/items$/, async (req, res) => {
      const body = await readJson(req);
      const p = BY_ID.get(str(body?.productId));
      if (!p) return sendJson(res, 404, { error: "Product not found." });
      const qty = Number(body.qty);
      if (!Number.isInteger(qty) || qty < 1 || qty > 10) return sendJson(res, 422, { error: "Quantity must be between 1 and 10." });
      const { variant, error } = resolveVariant(p, { size: str(body.size), color: str(body.color) });
      if (error) return sendJson(res, 422, { error });
      const line = { productId: p.id, size: variant.size ?? null, color: variant.color ?? null };
      const existing = cart.lines.find((l) => l.productId === line.productId && l.size === line.size && l.color === line.color);
      if (existing) existing.qty = Math.min(10, existing.qty + qty);
      else cart.lines.push({ lineId: `L${++lineSeq}`, ...line, qty });
      sendJson(res, 200, cartView());
    }],
    ["PATCH", /^\/api\/cart\/items\/([^/]+)$/, async (req, res, url, [lineId]) => {
      const body = await readJson(req);
      const line = cart.lines.find((l) => l.lineId === lineId);
      if (!line) return sendJson(res, 404, { error: "Cart line not found." });
      const qty = Number(body?.qty);
      if (!Number.isInteger(qty) || qty < 0 || qty > 10) return sendJson(res, 422, { error: "Quantity must be between 1 and 10." });
      if (qty === 0) cart.lines = cart.lines.filter((l) => l !== line);
      else line.qty = qty;
      sendJson(res, 200, cartView());
    }],
    ["DELETE", /^\/api\/cart\/items\/([^/]+)$/, (req, res, url, [lineId]) => {
      cart.lines = cart.lines.filter((l) => l.lineId !== lineId);
      sendJson(res, 200, cartView());
    }],
    ["POST", /^\/api\/cart\/coupon$/, async (req, res) => {
      const code = str((await readJson(req))?.code).toUpperCase();
      if (!COUPONS[code]) return sendJson(res, 422, { error: "That coupon code is not valid." });
      cart.coupon = code;
      sendJson(res, 200, cartView());
    }],
    ["DELETE", /^\/api\/cart\/coupon$/, (req, res) => {
      cart.coupon = null;
      sendJson(res, 200, cartView());
    }],
    ["POST", /^\/api\/orders$/, async (req, res) => {
      const body = await readJson(req);
      if (cart.lines.length === 0) return sendJson(res, 422, { error: "Your cart is empty." });
      const { shipping, errors } = validateShipping(body?.shipping);
      const payment = str(body?.payment);
      if (!PAYMENT_METHODS.some((m) => m.value === payment)) errors.payment = "Select a payment method.";
      if (Object.keys(errors).length) return sendJson(res, 422, { error: "Please correct the highlighted fields.", fields: errors });
      await sleep(300);
      const priced = priceOrder(PRODUCTS, cart.lines, cart.coupon);
      const seq = orders.length + 1;
      const orderId = `SO-${shortHash({ seq, priced, shipping, payment }, 6)}`;
      const order = { orderId, placedOn: TODAY, ...priced, shipping, payment };
      orders.push(order);
      cart = { lines: [], coupon: null };
      sendJson(res, 201, { ok: true, orderId, total: order.total });
    }],
    ["GET", /^\/api\/orders\/([^/]+)$/, (req, res, url, [id]) => {
      const order = orders.find((o) => o.orderId === id);
      if (!order) return sendJson(res, 404, { error: "Order not found." });
      sendJson(res, 200, order);
    }],
  ];

  return {
    reset,
    state() {
      return { cart: cartView(), orders };
    },
    async handle(req, res, url) {
      const path = url.pathname;
      if (req.method === "GET" && (path === "/shop" || path.startsWith("/shop/"))) {
        const html = await readFile(new URL("shop.html", pagesDir), "utf8");
        const config = JSON.stringify(shopConfig()).replace(/</g, "\\u003c");
        send(res, 200, html.replace("<!--SHOP_CONFIG-->", config));
        return true;
      }
      for (const [method, re, fn] of api) {
        const m = re.exec(path);
        if (m && req.method === method) {
          await fn(req, res, url, m.slice(1).map(decodeURIComponent));
          return true;
        }
      }
      return false;
    },
  };
}

export { PRODUCTS };
