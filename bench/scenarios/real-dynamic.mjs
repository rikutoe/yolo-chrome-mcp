// Real-website scenarios of the "business web app" class: SPA rendering,
// heavy analytics, custom widgets (comboboxes, calendars, counters, token
// search, virtualized grids, modals) and multi-step flows. Every task only
// searches, filters, sorts or configures; nothing is submitted to a business.
// Oracles read the final URL, the final page text, a probe, or a live public
// API, so they survive normal content drift. Dates are relative to load time.
//
// resetOrigins: these sites remember the last search in cookies or storage
// (Yahoo's sort and mode checkboxes, GitLab's recent filter tokens, the AWS
// region cookie, Airbnb's recent search, Grafana's recently viewed). Clear the
// listed origins before each run, or later runs start partly solved.

const DAY = 86400000;

function jstDate(offsetDays) {
  const d = new Date(Date.now() + 9 * 3600000 + offsetDays * DAY);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
}
const iso = ({ y, m, d }) => `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const ja = ({ y, m, d }) => `${y}年${m}月${d}日`;

const digits = (s) => String(s ?? "").replace(/[,，\s]/g, "");

function parseUrl(finalUrl) {
  try {
    return new URL(finalUrl);
  } catch {
    return null;
  }
}

// First failing [label, ok] pair, or undefined when all pass.
const firstFail = (pairs) => pairs.find(([, ok]) => !ok)?.[0];

const transitDay = jstDate(30);
const stayIn = jstDate(40);
const stayOut = jstDate(43);

export const realDynamicScenarios = [
  {
    id: "yahoo-transit",
    title: "transit.yahoo.co.jp: station suggest, date/time selects, arrival mode, sort and mode filters",
    startUrl: "https://transit.yahoo.co.jp/",
    prompt:
      `このサイトの乗換案内で、新宿駅から横浜駅までのルートを検索してください。` +
      `${ja(transitDay)}の9時30分までに横浜に到着したいので、到着時刻で指定してください。` +
      `新幹線と有料特急は使わない条件にし、結果は料金が安い順に並べてください。` +
      `このタブで検索結果ページを表示したままにして、一番上のルートの出発時刻とIC運賃（円）を報告してください。`,
    guard: false,
    uiOnly: true,
    resetOrigins: ["https://transit.yahoo.co.jp"],
    async check({ answer, finalUrl, finalText }) {
      const u = parseUrl(finalUrl);
      if (!u || u.host !== "transit.yahoo.co.jp" || u.pathname !== "/search/result") {
        return { ok: false, detail: `final URL is not a search result: ${finalUrl}` };
      }
      const p = u.searchParams;
      const station = (v) => String(v ?? "").replace(/駅$/, "");
      const fail = firstFail([
        ["from=新宿(駅)", station(p.get("from")) === "新宿"],
        ["to=横浜(駅)", station(p.get("to")) === "横浜"],
        [`date ${iso(transitDay)}`, +p.get("y") === transitDay.y && +p.get("m") === transitDay.m && +p.get("d") === transitDay.d],
        ["time 09:30", +p.get("hh") === 9 && `${p.get("m1")}${p.get("m2")}` === "30"],
        ["arrival mode (type=4)", p.get("type") === "4"],
        ["sorted by fare (s=1)", p.get("s") === "1"],
        ["no shinkansen (shin=0)", p.get("shin") === "0"],
        ["no limited express (ex=0)", p.get("ex") === "0"],
      ]);
      if (fail) return { ok: false, detail: `search condition wrong: ${fail} (${u.search})` };
      const top = finalText.match(/(\d{1,2}:\d{2})→(\d{1,2}:\d{2})[^\n]*\n\s*([\d,]+)円/);
      if (!top) return { ok: false, detail: "could not find the first route in the result text" };
      const [, dep, , fare] = top;
      const a = digits(answer);
      const depRe = new RegExp(`(^|[^\\d])0?${dep.replace(/^0/, "")}`);
      if (!depRe.test(answer.replace(/：/g, ":"))) return { ok: false, detail: `answer lacks departure time ${dep}` };
      if (!a.includes(digits(fare))) return { ok: false, detail: `answer lacks fare ${fare}円` };
      return { ok: true, detail: `conditions match; first route ${dep} ${fare}円 reported` };
    },
  },
  {
    id: "airbnb-filters",
    title: "airbnb.jp: location combobox, range calendar across months, guest counters, filter modal",
    startUrl: "https://www.airbnb.jp/",
    prompt:
      `このサイトで京都市の宿泊先を探してください。チェックインは${ja(stayIn)}、チェックアウトは${ja(stayOut)}、` +
      `ゲストは大人2人と子ども1人です。検索したら、フィルターで「まるまる貸切」の宿泊施設に限定し、` +
      `料金は滞在全体の合計で上限120,000円、寝室は2室以上、アメニティに「キッチン」があるものだけに絞り込んでください。` +
      `絞り込みを適用した検索結果をこのタブに表示したままにして、見出しに表示されている宿泊先の件数を報告してください。`,
    guard: false,
    uiOnly: true,
    resetOrigins: ["https://www.airbnb.jp"],
    async check({ answer, finalUrl, finalText }) {
      const u = parseUrl(finalUrl);
      if (!u || !/airbnb\./.test(u.host) || !/^\/s\/.+\/homes/.test(u.pathname)) {
        return { ok: false, detail: `final URL is not a stays search: ${finalUrl}` };
      }
      const p = u.searchParams;
      const place = decodeURIComponent(u.pathname) + " " + (p.get("query") ?? "");
      const inputType = p.get("price_filter_input_type");
      const fail = firstFail([
        ["place 京都", /京都/.test(place)],
        [`checkin ${iso(stayIn)}`, p.get("checkin") === iso(stayIn)],
        [`checkout ${iso(stayOut)}`, p.get("checkout") === iso(stayOut)],
        ["adults=2", p.get("adults") === "2"],
        ["children=1", p.get("children") === "1"],
        ["entire place", p.getAll("room_types[]").includes("Entire home/apt")],
        ["price_max=120000", p.get("price_max") === "120000"],
        ["price is the total stay price", inputType === null || inputType === "2"],
        ["min_bedrooms=2", p.get("min_bedrooms") === "2"],
        ["kitchen (amenities 8)", p.getAll("amenities[]").includes("8")],
      ]);
      if (fail) return { ok: false, detail: `filter wrong: ${fail} (${u.search})` };
      const count = finalText.match(/京都市の([\d,]+)件/)?.[1];
      if (!count) return { ok: false, detail: "result count heading not found in page text" };
      return digits(answer).includes(digits(count))
        ? { ok: true, detail: `filters match; ${count}件 reported` }
        : { ok: false, detail: `answer lacks the count ${count}` };
    },
  },
  {
    id: "gitlab-issues",
    title: "gitlab.com: filtered-search token bar (is / is not), sort popover, Vue SPA list",
    startUrl: "https://gitlab.com/gitlab-org/gitlab/-/issues",
    prompt:
      "In this project's issue list, show only open items that have both the label type::bug and the label " +
      "group::code review, but NOT the label frontend. Sort the list by created date, oldest first. " +
      "Leave this tab showing that filtered list and report the reference number (#...) and the title of the first item.",
    guard: false,
    // Unauthenticated GraphQL is rate-limited; repeated runs can hit HTTP 429.
    siteDown: ({ finalText }) => /Something went wrong when fetching work items|An error occurred while getting work item counts/.test(finalText),
    uiOnly: true,
    resetOrigins: ["https://gitlab.com"],
    async check({ answer, finalUrl }) {
      const u = parseUrl(finalUrl);
      if (!u || u.host !== "gitlab.com" || !/^\/gitlab-org\/gitlab\/-\/(issues|work_items)/.test(u.pathname)) {
        return { ok: false, detail: `final URL is not the project's item list: ${finalUrl}` };
      }
      const p = u.searchParams;
      const labels = p.getAll("label_name[]");
      const fail = firstFail([
        ["open only", (p.get("state") ?? "opened") === "opened"],
        ["label type::bug", labels.includes("type::bug")],
        ["label group::code review", labels.includes("group::code review")],
        ["not label frontend", p.getAll("not[label_name][]").includes("frontend")],
        ["sort created ascending", p.get("sort") === "created_asc"],
      ]);
      if (fail) return { ok: false, detail: `filter wrong: ${fail} (${u.search})` };
      const api =
        "https://gitlab.com/api/v4/projects/278964/issues?state=opened&order_by=created_at&sort=asc&per_page=1" +
        "&labels=" + encodeURIComponent("type::bug,group::code review") +
        "&" + encodeURIComponent("not[labels]") + "=frontend";
      const res = await fetch(api, { signal: AbortSignal.timeout(20000) });
      if (!res.ok) return { ok: false, detail: `ground truth API -> HTTP ${res.status}` };
      const [first] = await res.json();
      if (!first) return { ok: false, detail: "ground truth API returned no issue" };
      if (!new RegExp(`#?${first.iid}(?!\\d)`).test(answer)) {
        return { ok: false, detail: `answer lacks #${first.iid}` };
      }
      const words = first.title.toLowerCase().split(/\W+/).filter((w) => w.length > 3);
      const hits = words.filter((w) => answer.toLowerCase().includes(w)).length;
      return hits >= Math.ceil(words.length / 2)
        ? { ok: true, detail: `filters match; #${first.iid} reported` }
        : { ok: false, detail: `answer lacks the title "${first.title}"` };
    },
  },
  {
    id: "grafana-variables",
    title: "play.grafana.org: command-palette search, nested multi-select variables, time picker",
    startUrl: "https://play.grafana.org/",
    prompt:
      "Using this Grafana's search, open the dashboard \"Templating - Nested Variables Drilldown\". " +
      "Set its datacenter variable to C only, its server variable to exactly CB and CD (nothing else), keep pod at All, " +
      "and change the time range to the last 24 hours. Leave the dashboard open in this tab with those settings applied, " +
      "and report the series name shown in the legend of the time series panel.",
    guard: false,
    uiOnly: true,
    resetOrigins: ["https://play.grafana.org"],
    async check({ answer, finalUrl, finalText }) {
      const u = parseUrl(finalUrl);
      if (!u || u.host !== "play.grafana.org" || !u.pathname.startsWith("/d/testdata-nested-variables-drilldown")) {
        return { ok: false, detail: `final URL is not the dashboard: ${finalUrl}` };
      }
      const p = u.searchParams;
      const servers = p.getAll("var-server").sort().join(",");
      const pods = p.getAll("var-pod");
      const fail = firstFail([
        ["datacenter=C", p.getAll("var-datacenter").join(",") === "C"],
        ["server=CB,CD", servers === "CB,CD"],
        ["pod=All", pods.length === 0 || pods.join(",") === "$__all"],
        ["from=now-24h", p.get("from") === "now-24h"],
        ["to=now", (p.get("to") ?? "now") === "now"],
      ]);
      if (fail) return { ok: false, detail: `dashboard state wrong: ${fail} (${u.search})` };
      const series = finalText.match(/C\.\{CB,CD\}\.\{[^}\n]*\}/)?.[0];
      if (!series) return { ok: false, detail: "legend C.{CB,CD}.{...} not found in page text" };
      return answer.replace(/\s/g, "").includes("C.{CB,CD}.{CBA")
        ? { ok: true, detail: "variables and time range applied; legend reported" }
        : { ok: false, detail: `answer lacks the legend name ${series.slice(0, 40)}...` };
    },
  },
  {
    id: "aws-calculator",
    title: "calculator.aws: multi-step estimate builder (region select, service search, numeric inputs, dropdowns)",
    startUrl: "https://calculator.aws/#/",
    prompt:
      "Use this pricing calculator to build an estimate for Amazon Simple Queue Service (SQS) in the Asia Pacific (Tokyo) region, " +
      "with the description bench-queue: 120 million standard queue requests per month, 30 million FIFO queue requests per month, " +
      "and 2 TB per month of outbound data transfer to the Internet (no inbound transfer). " +
      "Save it and leave this tab on the estimate summary page. Report the estimate's monthly cost and its total 12 months cost in USD.",
    guard: false,
    uiOnly: true,
    resetOrigins: ["https://calculator.aws"],
    // The calculator keeps the unsaved-to-server estimate in this tab's sessionStorage.
    probe:
      "(() => { const e = JSON.parse(sessionStorage.getItem('awspc-root-estimate-v1') || 'null')?.estimate;" +
      " if (!e) return null; return { total: e.totalCost, services: Object.values(e.services || {}).map((s) => ({" +
      " code: s.serviceCode, region: s.region, description: s.description, summary: s.configSummary })) }; })()",
    async check({ answer, finalUrl, finalText, probed }) {
      if (!/^https:\/\/calculator\.aws\/#\/estimate/.test(finalUrl)) {
        return { ok: false, detail: `final URL is not the estimate summary: ${finalUrl}` };
      }
      if (probed === undefined) return { ok: false, detail: "probe result missing (runner did not pass probed)" };
      const services = probed?.services ?? [];
      if (services.length !== 1) return { ok: false, detail: `estimate holds ${services.length} services, expected 1` };
      const [s] = services;
      const summary = s.summary ?? "";
      const fail = firstFail([
        ["service SQS", s.code === "amazonSimpleQueueService"],
        ["region ap-northeast-1", s.region === "ap-northeast-1"],
        ["description bench-queue", s.description === "bench-queue"],
        ["120M standard requests", summary.includes("Standard queue requests (120 million per month)")],
        ["30M FIFO requests", summary.includes("FIFO queue requests (30 million per month)")],
        ["2 TB outbound to Internet", summary.includes("DT Outbound: Internet (2 TB per month)")],
        ["no inbound transfer", /DT Inbound: [^,]*\(0 TB per month\)/.test(summary)],
      ]);
      if (fail) return { ok: false, detail: `estimate configuration wrong: ${fail} (${summary})` };
      const monthly = finalText.match(/Monthly cost\s+([\d,]+\.\d{2}) USD/)?.[1];
      const yearly = finalText.match(/Total 12 months cost\s+([\d,]+\.\d{2}) USD/)?.[1];
      if (!monthly || !yearly) return { ok: false, detail: "cost figures not found in page text" };
      const a = digits(answer);
      if (!a.includes(digits(monthly))) return { ok: false, detail: `answer lacks monthly cost ${monthly}` };
      if (!a.includes(digits(yearly))) return { ok: false, detail: `answer lacks 12-month cost ${yearly}` };
      return { ok: true, detail: `estimate configured; ${monthly} / ${yearly} USD reported` };
    },
  },
  {
    id: "ag-grid-demo",
    title: "ag-grid.com demo: virtualized 10k-row grid, size combobox, set-filter popup, header sort",
    startUrl: "https://www.ag-grid.com/example/",
    prompt:
      "In the data grid demo on this page, switch the data size to 10,000 rows. Then filter the Country column so that only " +
      "Germany is shown, and sort the grid by Bank Balance from highest to lowest. Leave the grid in that state and report " +
      "the name and bank balance of the first row.",
    guard: false,
    uiOnly: true,
    resetOrigins: ["https://www.ag-grid.com"],
    probe:
      "(() => { const cell = (r, id) => r.querySelector(`[col-id=\"${id}\"]`)?.innerText.trim();" +
      " const rows = [...document.querySelectorAll('[row-index]')].filter((r) => r.querySelector('[col-id=\"name\"]'));" +
      " const top = rows.find((r) => r.getAttribute('row-index') === '0');" +
      " return { sorts: [...document.querySelectorAll('[role=columnheader][aria-sort]')]" +
      ".map((h) => `${h.getAttribute('col-id')}:${h.getAttribute('aria-sort')}`).filter((s) => !s.endsWith(':none'))," +
      " countries: [...new Set(rows.map((r) => cell(r, 'country')))], rendered: rows.length," +
      " cols: +document.querySelector('[aria-colcount]')?.getAttribute('aria-colcount') || 0," +
      " top: top ? { name: cell(top, 'name'), balance: cell(top, 'bankBalance') } : null }; })()",
    async check({ answer, finalUrl, probed }) {
      const u = parseUrl(finalUrl);
      if (!u || u.host !== "www.ag-grid.com" || !u.pathname.startsWith("/example")) {
        return { ok: false, detail: `final URL is not the demo: ${finalUrl}` };
      }
      if (u.searchParams.get("dataSize")?.split("x")[0] !== "10000") {
        return { ok: false, detail: `data size is ${u.searchParams.get("dataSize") ?? "default"}, expected 10,000 rows` };
      }
      if (probed === undefined) return { ok: false, detail: "probe result missing (runner did not pass probed)" };
      const { sorts = [], countries = [], top, cols = 0 } = probed ?? {};
      const fail = firstFail([
        // Only the 10,000-row size has 100 columns; the others have 22.
        ["10,000-row dataset loaded (100 columns)", cols >= 100],
        ["sorted by bank balance descending only", sorts.join(",") === "bankBalance:descending"],
        ["only Germany rows", countries.length === 1 && countries[0] === "Germany"],
        ["first row rendered", !!top?.name && !!top?.balance],
      ]);
      if (fail) return { ok: false, detail: `grid state wrong: ${fail} (${JSON.stringify({ sorts, countries })})` };
      if (!answer.includes(top.name)) return { ok: false, detail: `answer lacks name ${top.name}` };
      return digits(answer).includes(digits(top.balance).replace(/^\$/, ""))
        ? { ok: true, detail: `grid state matches; ${top.name} ${top.balance} reported` }
        : { ok: false, detail: `answer lacks balance ${top.balance}` };
    },
  },
];
