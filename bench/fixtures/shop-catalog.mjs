// Seeded product catalog and order pricing for the "shop" fixture. Pure: no I/O, no clock.
import { TODAY, addDays, mulberry32, pick, randInt, shuffle } from "./lib.mjs";

export const CATEGORIES = [
  { id: "apparel", label: "Apparel" },
  { id: "footwear", label: "Footwear" },
  { id: "home", label: "Home & Kitchen" },
  { id: "electronics", label: "Electronics" },
  { id: "outdoor", label: "Outdoor" },
];

const NAMES = {
  apparel: [
    "Merino Crew Sweater", "Merino Crew Sweater (Kids)", "Oxford Button-Down Shirt", "Linen Camp Shirt",
    "Heavyweight Pocket Tee", "Relaxed Chino Pants", "Selvedge Denim Jeans", "Quilted Liner Jacket",
    "Fleece Half-Zip Pullover", "Cable Knit Cardigan", "Waffle Henley", "Corduroy Overshirt",
  ],
  footwear: [
    "Leather Derby Shoes", "Canvas Low-Top Sneakers", "Suede Chelsea Boots", "Trail Running Shoes",
    "Slip-On Loafers", "Waterproof Hiking Boots", "Knit Runner Sneakers", "Leather Sandals",
    "Court Classic Sneakers", "Wool Indoor Slippers", "Rain Boots", "Moc-Toe Work Boots",
  ],
  home: [
    "Ceramic Pour-Over Kettle", "Ceramic Pour-Over Dripper", "Cast Iron Skillet 26cm", "Linen Bed Sheet Set",
    "Stoneware Dinner Plates (Set of 4)", "Bamboo Cutting Board", "Glass Food Storage Set", "Cotton Waffle Bath Towel",
    "Enamel Dutch Oven", "Hinoki Bath Stool", "Stainless Steel Kettle", "Electric Gooseneck Kettle",
  ],
  electronics: [
    "Wireless Noise-Cancelling Headphones", "Bluetooth Bookshelf Speaker", "USB-C Charging Hub", "Mechanical Keyboard",
    "Ergonomic Wireless Mouse", "27-inch 4K Monitor", "Portable SSD 1TB", "Smart LED Desk Lamp",
    "Wireless Charging Pad", "Action Camera", "E-Ink Reader", "Smart Fitness Band",
  ],
  outdoor: [
    "Merino Wool Hiking Socks", "Ultralight Down Jacket", "2-Person Dome Tent", "Insulated Water Bottle 750ml",
    "Trekking Poles (Pair)", "Packable Rain Shell", "Camping Headlamp", "Folding Camp Chair",
    "Daypack 24L", "Sleeping Bag -5C", "Titanium Camp Mug", "Hammock with Straps",
  ],
};

const PRICE_RANGE = { apparel: [2900, 12900], footwear: [4900, 18900], home: [1900, 14900], electronics: [2900, 49800], outdoor: [1500, 29800] };
const COLORS = ["Black", "White", "Navy", "Charcoal", "Oatmeal", "Forest Green", "Burgundy", "Sand", "Slate Blue", "Olive"];
const ADULT_SIZES = [["XS", 0], ["S", 0], ["M", 0], ["L", 300], ["XL", 600]];
const KIDS_SIZES = [["110", 0], ["120", 0], ["130", 0], ["140", 0]];
const SHOE_SIZES = [["24.0", 0], ["24.5", 0], ["25.0", 0], ["25.5", 0], ["26.0", 0], ["26.5", 0], ["27.0", 0], ["27.5", 0], ["28.0", 500]];
const SOCK_SIZES = [["S", 0], ["M", 0], ["L", 0]];
const ADJ = ["everyday", "durable", "thoughtfully made", "minimal", "versatile", "lightweight", "award-winning", "best-selling"];

const opt = (name, label, pairs) => ({ name, label, values: pairs.map(([value, delta]) => ({ value, delta })) });

// Hand-pinned products the scenarios depend on. Everything else is generated from the seed.
const PINNED = {
  "Merino Crew Sweater": {
    base: 6800,
    options: [opt("size", "Size", ADULT_SIZES), opt("color", "Color", [["Charcoal", 0], ["Navy", 0], ["Oatmeal", 0], ["Burgundy", 500]])],
  },
  "Merino Crew Sweater (Kids)": {
    base: 4200,
    options: [opt("size", "Size", KIDS_SIZES), opt("color", "Color", [["Navy", 0], ["Oatmeal", 0]])],
  },
  "Ceramic Pour-Over Kettle": {
    base: 7200,
    options: [opt("color", "Color", [["Matte White", 0], ["Matte Black", 500], ["Sage", 500]])],
  },
};

function optionsFor(rng, category, name) {
  const colors = () => {
    const cs = shuffle(rng, COLORS).slice(0, randInt(rng, 2, 4));
    return opt("color", "Color", cs.map((c, i) => [c, i === cs.length - 1 && rng() < 0.4 ? 300 : 0]));
  };
  if (category === "apparel") return [opt("size", "Size", name.includes("Kids") ? KIDS_SIZES : ADULT_SIZES), colors()];
  if (category === "footwear") return [opt("size", "Size (cm)", SHOE_SIZES), colors()];
  if (name.includes("Socks")) return [opt("size", "Size", SOCK_SIZES), colors()];
  if (name.includes("Jacket") || name.includes("Shell")) return [opt("size", "Size", ADULT_SIZES), colors()];
  if (rng() < 0.6) return [colors()];
  return [];
}

export function buildCatalog(seed = 20261214) {
  const rng = mulberry32(seed);
  const ids = shuffle(rng, Array.from({ length: 60 }, (_, i) => String(1001 + i * 7)));
  const products = [];
  for (const cat of CATEGORIES) {
    for (const name of NAMES[cat.id]) {
      const [lo, hi] = PRICE_RANGE[cat.id];
      const pinned = PINNED[name];
      const base = pinned ? pinned.base : Math.round(randInt(rng, lo, hi) / 100) * 100;
      products.push({
        id: ids[products.length],
        name,
        category: cat.id,
        price: base,
        rating: Math.round((3.4 + rng() * 1.6) * 10) / 10,
        reviews: randInt(rng, 3, 640),
        description: `A ${pick(rng, ADJ)} ${name.toLowerCase()} from our ${cat.label.toLowerCase()} line. Ships in 2-3 business days.`,
        options: pinned ? pinned.options : optionsFor(rng, cat.id, name),
      });
    }
  }
  // "Featured" order is a seeded shuffle; keep the scenario's main product off the first page.
  let featured = shuffle(rng, products.map((p) => p.id));
  const sweater = products.find((p) => p.name === "Merino Crew Sweater").id;
  if (featured.indexOf(sweater) < 24) featured = [...featured.filter((id) => id !== sweater).slice(0, 37), sweater, ...featured.filter((id) => id !== sweater).slice(37)];
  featured.forEach((id, i) => (products.find((p) => p.id === id).featuredRank = i));
  return products;
}

export const COUPONS = { WELCOME10: { code: "WELCOME10", percent: 10, label: "10% off your order" } };
export const FREE_SHIPPING_THRESHOLD = 10000;
export const SHIPPING_FEE = 800;

export const TIME_SLOTS = [
  { value: "any", label: "No preference" },
  { value: "08-12", label: "Morning (08:00-12:00)" },
  { value: "14-16", label: "14:00-16:00" },
  { value: "16-18", label: "16:00-18:00" },
  { value: "18-20", label: "18:00-20:00" },
  { value: "19-21", label: "19:00-21:00" },
];
export const PAYMENT_METHODS = [
  { value: "bank", label: "Bank transfer" },
  { value: "cod", label: "Cash on delivery" },
];
export const MIN_DELIVERY_DATE = addDays(TODAY, 2);
export const MAX_DELIVERY_DATE = addDays(TODAY, 17);

// Unit price for one product with chosen option values, or an error string.
export function resolveVariant(product, choice) {
  let price = product.price;
  const variant = {};
  for (const o of product.options) {
    const v = o.values.find((x) => x.value === choice[o.name]);
    if (!v) return { error: `Please select a ${o.label.toLowerCase()}.` };
    variant[o.name] = v.value;
    price += v.delta;
  }
  return { unitPrice: price, variant };
}

// The single source of truth for totals. lines: [{ productId, size, color, qty }].
export function priceOrder(products, lines, couponCode) {
  const byId = new Map(products.map((p) => [p.id, p]));
  const items = lines.map((l) => {
    const p = byId.get(l.productId);
    const { unitPrice, variant, error } = resolveVariant(p, l);
    if (error) throw new Error(`invalid line for ${l.productId}: ${error}`);
    return { productId: p.id, name: p.name, size: variant.size ?? null, color: variant.color ?? null, qty: l.qty, unitPrice, lineTotal: unitPrice * l.qty };
  });
  const subtotal = items.reduce((s, i) => s + i.lineTotal, 0);
  const coupon = couponCode ? COUPONS[couponCode] : null;
  const discount = coupon ? Math.floor((subtotal * coupon.percent) / 100) : 0;
  const afterDiscount = subtotal - discount;
  const shippingFee = items.length === 0 || afterDiscount >= FREE_SHIPPING_THRESHOLD ? 0 : SHIPPING_FEE;
  return { items, coupon: coupon ? coupon.code : null, subtotal, discount, shippingFee, total: afterDiscount + shippingFee };
}
