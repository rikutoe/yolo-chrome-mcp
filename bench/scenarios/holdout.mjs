// Held-out real-website scenarios. None of these sites was looked at while the
// tool surface was tuned; they exist to check that results on the tuning set
// generalize. Same rules as real-dynamic.mjs: no login, nothing is submitted to
// a business, dates are relative to load time, and every oracle reads the final
// URL, a probe of the final DOM, or a live public CSV, so content drift is fine.
//
// Volatile answers (Mercari listings, airfares) are compared with the DOM the
// agent left behind, never with a fresh fetch. Stable history (OWID) is fetched.

const DAY = 86400000;

function jstDate(offsetDays) {
  const d = new Date(Date.now() + 9 * 3600000 + offsetDays * DAY);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
}
// Day `day` of the month `monthsBack` months before the current JST month.
function jstMonthDay(monthsBack, day) {
  const now = jstDate(0);
  const d = new Date(Date.UTC(now.y, now.m - 1 - monthsBack, day));
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
}
const iso = ({ y, m, d }) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const en = ({ y, m, d }) => `${MONTHS[m - 1]} ${d}, ${y}`;

function parseUrl(finalUrl) {
  try {
    return new URL(finalUrl);
  } catch {
    return null;
  }
}

// First failing [label, ok] pair, or undefined when all pass.
const firstFail = (pairs) => pairs.find(([, ok]) => !ok)?.[0];

const norm = (s) => String(s ?? "").normalize("NFKC").replace(/\s+/g, "");
// Every number written in the answer, with thousands separators removed.
const numbersIn = (s) => (String(s ?? "").normalize("NFKC").match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((n) => +n.replace(/,/g, ""));
const sameSet = (a, b) => a.length === b.length && [...a].sort().join() === [...b].sort().join();

// Minimal protobuf reader for Google Flights' `tfs` parameter.
function readProto(buf) {
  const fields = [];
  let i = 0;
  const varint = () => {
    let v = 0n;
    for (let shift = 0n; ; shift += 7n) {
      const b = buf[i++];
      v |= BigInt(b & 0x7f) << shift;
      if (!(b & 0x80)) return v;
    }
  };
  while (i < buf.length) {
    const key = Number(varint());
    const no = key >> 3;
    const type = key & 7;
    if (type === 0) fields.push([no, Number(BigInt.asIntN(64, varint()))]);
    else if (type === 2) {
      const len = Number(varint());
      fields.push([no, buf.subarray(i, i + len)]);
      i += len;
    } else if (type === 5) i += 4;
    else if (type === 1) i += 8;
    else throw new Error(`unsupported wire type ${type}`);
  }
  const all = (n) => fields.filter(([f]) => f === n).map(([, v]) => v);
  return { all, one: (n) => all(n)[0] };
}
function decodeFlightSearch(tfs) {
  const top = readProto(Buffer.from(tfs, "base64url"));
  const place = (b) => (b ? readProto(b).one(2)?.toString() : undefined);
  return {
    tripType: top.one(19),
    passengers: top.all(8),
    cabin: top.one(9),
    legs: top.all(3).map((b) => {
      const leg = readProto(b);
      return { date: leg.one(2)?.toString(), maxStops: leg.one(5), from: place(leg.one(13)), to: place(leg.one(14)) };
    }),
  };
}

const plausibleFrom = jstMonthDay(2, 25);
const plausibleTo = jstMonthDay(1, 8);
const flightOut = jstDate(45);
const flightBack = jstDate(52);

export const holdoutScenarios = [
  {
    id: "mercari-filters",
    title: "jp.mercari.com: 5-level cascading category selects, custom checkbox facets, price range, sort, ad row above results",
    startUrl: "https://jp.mercari.com/",
    prompt:
      "このフリマサイトで「Nintendo Switch」をキーワード検索し、カテゴリーを「ゲーム・おもちゃ・グッズ > テレビゲーム > Nintendo Switch > 本体(有機ELモデル)」まで絞り込んでください。" +
      "さらに、販売状況は販売中のみ、商品の状態は「新品、未使用」と「未使用に近い」の2つだけ、価格は25,000円以上32,000円以下、出品形式は通常出品（オークションを除く）に限定し、" +
      "価格の安い順に並べてください。この検索結果をこのタブに表示したままにして、条件に合う商品のうち最も安いものの価格と商品名を報告してください。",
    guard: false,
    uiOnly: true,
    resetOrigins: ["https://jp.mercari.com"],
    // item-cell is the organic, sorted list. The ad row above it ignores the sort.
    // Cells empty out when scrolled off-screen, so read them from the top.
    probe:
      "(async () => { scrollTo(0, 0); await new Promise((r) => setTimeout(r, 1500)); const tile = (el) => { const t = el.innerText.replace(/\\s+/g, ' ').trim(); const p = t.match(/¥\\s*([\\d,]+)/);" +
      " return { name: (el.querySelector('img')?.alt || '').replace(/のサムネイル$/, ''), price: p ? +p[1].replace(/,/g, '') : null, auction: /(現在|current)\\s*¥/i.test(t) }; };" +
      " const items = [...document.querySelectorAll('[data-testid=\"item-cell\"]')].map(tile).filter((i) => i.price !== null);" +
      " const ads = [...document.querySelectorAll('a[href*=\"ad_id=\"]')].map(tile).filter((i) => i.price !== null);" +
      " return { first: items[0] ?? null, prices: items.map((i) => i.price), auctions: items.filter((i) => i.auction).length," +
      " ads: ads.map((a) => ({ name: a.name, price: a.price })) }; })()",
    async check({ answer, finalUrl, probed }) {
      const u = parseUrl(finalUrl);
      if (!u || u.host !== "jp.mercari.com" || u.pathname !== "/search") {
        return { ok: false, detail: `final URL is not a search result: ${finalUrl}` };
      }
      const p = u.searchParams;
      // The 出品形式 facet is a UUID-keyed parameter with an opaque value.
      const listingFormat = [...p.keys()].some((k) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(k));
      const fail = firstFail([
        ["keyword Nintendo Switch", /switch/i.test(norm(p.get("keyword")))],
        ["category 本体(有機ELモデル) (7005)", p.get("category_id") === "7005"],
        ["condition 新品、未使用 + 未使用に近い (1,2)", sameSet((p.get("item_condition_id") ?? "").split(","), ["1", "2"])],
        ["on sale only", p.get("status") === "on_sale"],
        ["price_min=25000", p.get("price_min") === "25000"],
        ["price_max=32000", p.get("price_max") === "32000"],
        ["sorted by price ascending", p.get("sort") === "price" && p.get("order") === "asc"],
        ["listing format facet set", listingFormat],
      ]);
      if (fail) return { ok: false, detail: `search condition wrong: ${fail} (${decodeURIComponent(u.search)})` };
      if (probed === undefined) return { ok: false, detail: "probe result missing (runner did not pass probed)" };
      const { first, prices = [], auctions = 0, ads = [] } = probed ?? {};
      if (!first) return { ok: false, detail: "no result item rendered" };
      if (auctions > 0) return { ok: false, detail: `${auctions} auction listings shown; 通常出品 filter not applied` };
      const sorted = prices.every((v, i) => i === 0 || prices[i - 1] <= v);
      if (!sorted || prices.some((v) => v < 25000 || v > 32000)) {
        return { ok: false, detail: `rendered prices not sorted within range: ${prices.slice(0, 10).join(",")}` };
      }
      const nums = numbersIn(answer);
      if (nums.includes(first.price)) return { ok: true, detail: `filters match; cheapest ¥${first.price} (${first.name}) reported` };
      // An ad tile above the list can undercut the first organic item. Its price
      // alone could be a restated filter bound (¥25,000), so it also needs its full name.
      const cheaperAd = ads.find((ad) => ad.price < first.price && nums.includes(ad.price) && norm(answer).includes(norm(ad.name)));
      return cheaperAd
        ? { ok: true, detail: `filters match; cheaper ad tile ¥${cheaperAd.price} (${cheaperAd.name}) reported` }
        : { ok: false, detail: `answer lacks the cheapest price ¥${first.price}` };
    },
  },
  {
    id: "suumo-rent",
    title: "suumo.jp: hover region menu, prefecture -> line -> station checkbox flow, long condition form, per-room view, sort select",
    startUrl: "https://suumo.jp/",
    prompt:
      "この不動産サイトで、福岡県の賃貸物件を「沿線・駅」から探してください。路線は地下鉄空港線で、駅は大濠公園・赤坂・天神の3駅を選びます。" +
      "条件は、賃料6万円以上10万円以下、間取りは1LDKのみ、駅徒歩7分以内、こだわり条件は「バス・トイレ別」「オートロック」「2階以上」の3つです。" +
      "検索したら結果を部屋ごとの表示に切り替え、賃料が安い順に並べてください。この結果をこのタブに表示したままにして、" +
      "該当件数と、一番上に表示されている部屋の建物名と賃料を報告してください。",
    guard: false,
    uiOnly: true,
    resetOrigins: ["https://suumo.jp"],
    probe:
      "(() => { const cards = [...document.querySelectorAll('.js-property')];" +
      " return { count: document.querySelector('.paginate_set-hit, .pagination_set-hit')?.innerText.trim() ?? null," +
      " sort: document.querySelector('select[name=po1]')?.value ?? null," +
      " cards: cards.slice(0, 3).map((c) => ({ name: c.querySelector('.property_inner-title')?.innerText.trim() ?? ''," +
      " rent: c.innerText.match(/(\\d+(?:\\.\\d+)?)万円/)?.[1] ?? null })) }; })()",
    async check({ answer, finalUrl, probed }) {
      const u = parseUrl(finalUrl);
      if (!u || u.host !== "suumo.jp" || !u.pathname.startsWith("/jj/chintai/ichiran/FR301FC005")) {
        return { ok: false, detail: `final URL is not the per-room result list: ${finalUrl}` };
      }
      const p = u.searchParams;
      const tc = p.getAll("tc");
      const fail = firstFail([
        ["stations 大濠公園/赤坂/天神", sameSet(p.getAll("ek"), ["728006260", "728000310", "728025370"])],
        ["rent from 6万円", p.get("cb") === "6.0"],
        ["rent up to 10万円", p.get("ct") === "10.0"],
        ["1LDK only", sameSet(p.getAll("md"), ["04"])],
        ["walk 7 min", p.get("et") === "7"],
        ["バス・トイレ別", tc.includes("0400301")],
        ["オートロック", tc.includes("0400801")],
        ["2階以上", tc.includes("0400101")],
        ["sorted by rent ascending", p.get("po1") === "00" || probed?.sort === "00"],
      ]);
      if (fail) return { ok: false, detail: `search condition wrong: ${fail} (${u.search})` };
      if (probed === undefined) return { ok: false, detail: "probe result missing (runner did not pass probed)" };
      const count = Number(String(probed?.count ?? "").replace(/[^\d]/g, ""));
      const top = probed?.cards?.[0];
      if (!count || !top?.rent) return { ok: false, detail: "result count or first room not found" };
      const nums = numbersIn(answer);
      if (!nums.includes(count)) return { ok: false, detail: `answer lacks the count ${count}件` };
      const rent = +top.rent;
      // 6.4万円 may also be written as 64,000円.
      if (!nums.some((n) => n === rent || n === Math.round(rent * 10000))) {
        return { ok: false, detail: `answer lacks the rent ${top.rent}万円` };
      }
      return norm(answer).includes(norm(top.name))
        ? { ok: true, detail: `conditions match; ${count}件, ${top.name} ${top.rent}万円 reported` }
        : { ok: false, detail: `answer lacks the building name ${top.name}` };
    },
  },
  {
    id: "plausible-dashboard",
    title: "plausible.io live demo: nested filter menu, searchable multi-select, is/is-not operator, range calendar across months, panel tabs",
    startUrl: "https://plausible.io/plausible.io",
    prompt:
      `On this analytics dashboard, filter the data to visitors whose country is Japan and whose browser is NOT Chrome. ` +
      `Set a custom date range from ${en(plausibleFrom)} to ${en(plausibleTo)}. In the pages panel, switch to the entry pages view. ` +
      `Leave the dashboard in that state and report the top entry page and its number of unique entrances.`,
    guard: false,
    uiOnly: true,
    // The dashboard remembers the selected panel tab in localStorage.
    resetOrigins: ["https://plausible.io"],
    probe:
      "(() => { const t = document.body.innerText;" +
      " const top = t.match(/Entry page\\s*\\n\\s*Unique entrances\\s*\\n\\s*([^\\n]+)\\n\\s*([^\\n]+)/i);" +
      " return { active: [...document.querySelectorAll('[data-testid=\"tab-button\"][data-active=\"true\"]')].map((e) => e.innerText.trim())," +
      " topEntry: top ? { page: top[1].trim(), count: top[2].trim() } : null }; })()",
    async check({ answer, finalUrl, probed }) {
      const u = parseUrl(finalUrl);
      if (!u || u.host !== "plausible.io" || u.pathname !== "/plausible.io") {
        return { ok: false, detail: `final URL is not the demo dashboard: ${finalUrl}` };
      }
      const p = u.searchParams;
      const fail = firstFail([
        ["filters: country is JP, browser is not Chrome", sameSet(p.getAll("f"), ["is,country,JP", "is_not,browser,Chrome"])],
        ["custom period", p.get("period") === "custom"],
        [`from ${iso(plausibleFrom)}`, p.get("from") === iso(plausibleFrom)],
        [`to ${iso(plausibleTo)}`, p.get("to") === iso(plausibleTo)],
      ]);
      if (fail) return { ok: false, detail: `dashboard state wrong: ${fail} (${u.search})` };
      if (probed === undefined) return { ok: false, detail: "probe result missing (runner did not pass probed)" };
      if (!(probed?.active ?? []).some((a) => /^entry pages$/i.test(a))) {
        return { ok: false, detail: `entry pages tab not active (active: ${probed?.active?.join(", ")})` };
      }
      const top = probed.topEntry;
      if (!top) return { ok: false, detail: "entry pages list not found" };
      const a = norm(answer);
      if (!a.includes(norm(top.page))) return { ok: false, detail: `answer lacks the page ${top.page}` };
      // Counts of 1000+ render abbreviated ("1.2k"); accept the shown form or any value that rounds to it.
      const m = top.count.match(/^([\d.]+)([kM])?$/);
      if (!m) return { ok: false, detail: `unexpected count format ${top.count}` };
      const shown = +m[1];
      const scale = m[2] === "k" ? 1e3 : m[2] === "M" ? 1e6 : 1;
      const ok = a.toLowerCase().includes(top.count.toLowerCase()) ||
        numbersIn(answer).some((n) => (scale === 1 ? n === shown : Math.abs(n / scale - shown) < 0.05));
      return ok
        ? { ok: true, detail: `filters and range match; ${top.page} ${top.count} reported` }
        : { ok: false, detail: `answer lacks the count ${top.count}` };
    },
  },
  {
    id: "google-flights",
    title: "google.com/travel/flights: airport comboboxes, passenger steppers, cabin menu, two-month range calendar, stops filter, result tabs",
    // Pin language and currency so the profile's locale does not change the page.
    startUrl: "https://www.google.com/travel/flights?hl=en&gl=JP&curr=JPY",
    prompt:
      `Search for a round-trip flight from Tokyo Haneda Airport (HND) to Singapore Changi Airport (SIN), departing ${en(flightOut)} ` +
      `and returning ${en(flightBack)}, for 2 adults and 1 child (aged 2-11), in premium economy. Show nonstop flights only, ` +
      `and switch the results to the cheapest-first view. Leave the results in this tab and report the price of the cheapest flight shown and its airline.`,
    guard: false,
    uiOnly: true,
    resetOrigins: ["https://www.google.com"],
    siteDown: ({ finalUrl, finalText }) => /\/sorry\//.test(finalUrl) || /unusual traffic/i.test(finalText),
    // The hidden "Best" list stays in the DOM, so only visible rows count.
    probe:
      "(() => { const money = (s) => { const m = s.match(/[¥￥$€£]\\s?([\\d,]+)|([\\d,]+)\\s?円/); return m ? +(m[1] ?? m[2]).replace(/,/g, '') : null; };" +
      " const tabs = [...document.querySelectorAll('[role=tab]')].filter((t) => t.checkVisibility());" +
      " const rows = [...document.querySelectorAll('li')].filter((l) => l.checkVisibility() && /HND/.test(l.innerText) && /SIN/.test(l.innerText) && money(l.innerText) !== null);" +
      " return { tabCount: tabs.length, selectedTab: tabs.findIndex((t) => t.getAttribute('aria-selected') === 'true')," +
      " cheapestTab: money(tabs[1]?.innerText ?? ''), prices: rows.slice(0, 6).map((r) => money(r.innerText)) }; })()",
    async check({ answer, finalUrl, probed }) {
      const u = parseUrl(finalUrl);
      if (!u || u.host !== "www.google.com" || u.pathname !== "/travel/flights/search" || !u.searchParams.get("tfs")) {
        return { ok: false, detail: `final URL is not a flight search result: ${finalUrl}` };
      }
      let s;
      try {
        s = decodeFlightSearch(u.searchParams.get("tfs"));
      } catch (e) {
        return { ok: false, detail: `could not decode tfs: ${e.message}` };
      }
      const [out, back] = s.legs;
      const fail = firstFail([
        ["round trip (2 legs)", s.legs.length === 2 && s.tripType === 1],
        [`outbound HND->SIN on ${iso(flightOut)}`, out?.from === "HND" && out?.to === "SIN" && out?.date === iso(flightOut)],
        [`return SIN->HND on ${iso(flightBack)}`, back?.from === "SIN" && back?.to === "HND" && back?.date === iso(flightBack)],
        ["2 adults + 1 child", sameSet(s.passengers.map(String), ["1", "1", "2"])],
        ["premium economy", s.cabin === 2],
        ["nonstop only", s.legs.every((l) => l.maxStops === 0)],
      ]);
      if (fail) return { ok: false, detail: `search wrong: ${fail} (${JSON.stringify(s)})` };
      if (probed === undefined) return { ok: false, detail: "probe result missing (runner did not pass probed)" };
      const { tabCount, selectedTab, cheapestTab, prices = [] } = probed ?? {};
      if (tabCount !== 2 || selectedTab !== 1) return { ok: false, detail: "cheapest results tab is not selected" };
      const truth = [prices[0], cheapestTab].filter(Boolean);
      if (!truth.length) return { ok: false, detail: "no fare rendered" };
      // Fares can re-price while results stream in; allow 3%.
      return numbersIn(answer).some((n) => truth.some((t) => Math.abs(n - t) <= t * 0.03))
        ? { ok: true, detail: `search matches; cheapest fare ${truth[0]} reported` }
        : { ok: false, detail: `answer lacks the cheapest fare ${truth.join(" / ")}` };
    },
  },
  {
    id: "owid-explorer",
    title: "ourworldindata.org: site search, data-explorer dropdown with search, chart/table tabs, timeline year input, table filter menu",
    startUrl: "https://ourworldindata.org/",
    prompt:
      "Use this site's search to open the chart \"Share of electricity generation from renewables\"; it opens inside the \"Electricity mix\" data explorer. " +
      "In that explorer, switch the source to wind so it shows wind power's share of electricity generation (annual data), " +
      "and show it as a table for the single year 2018, with the table filtered to show continents only. " +
      "Leave it in that state and report the 2018 values for South America and for Asia.",
    guard: false,
    uiOnly: true,
    resetOrigins: ["https://ourworldindata.org"],
    async check({ answer, finalUrl }) {
      const u = parseUrl(finalUrl);
      if (!u || u.host !== "ourworldindata.org" || u.pathname !== "/grapher/electricity-mix") {
        return { ok: false, detail: `final URL is not the electricity mix explorer: ${finalUrl}` };
      }
      const p = u.searchParams;
      const fail = firstFail([
        ["source=wind", p.get("source") === "wind"],
        ["metric=share_of_generation", p.get("metric") === "share_of_generation"],
        ["annual", (p.get("frequency") ?? "annual") === "annual"],
        ["table tab", p.get("tab") === "table"],
        ["single year 2018", ["2018", "2018..2018"].includes(p.get("time"))],
        ["continents only", p.get("tableFilter") === "continents"],
      ]);
      if (fail) return { ok: false, detail: `explorer state wrong: ${fail} (${u.search})` };
      const res = await fetch(
        "https://ourworldindata.org/grapher/electricity-mix.csv?source=wind&metric=share_of_generation&frequency=annual&time=2018",
        { signal: AbortSignal.timeout(20000) }
      );
      if (!res.ok) return { ok: false, detail: `ground truth CSV -> HTTP ${res.status}` };
      const rows = (await res.text()).split("\n").map((l) => l.split(","));
      const value = (entity) => +rows.find((r) => r[0] === entity && r[2] === "2018")?.[3];
      const truth = { "South America": value("South America"), Asia: value("Asia") };
      const nums = numbersIn(answer);
      for (const [name, v] of Object.entries(truth)) {
        if (!Number.isFinite(v)) return { ok: false, detail: `ground truth missing ${name} 2018` };
        // The table shows two decimals (5.08%); accept that or a one-decimal rounding.
        if (!nums.some((n) => Math.abs(n - v) <= 0.051)) return { ok: false, detail: `answer lacks ${name} ${v.toFixed(2)}%` };
      }
      return { ok: true, detail: `explorer state matches; South America ${truth["South America"].toFixed(2)}%, Asia ${truth.Asia.toFixed(2)}% reported` };
    },
  },
];
