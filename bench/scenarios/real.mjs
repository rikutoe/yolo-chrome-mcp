// Real-website scenarios. The sites are public test sandboxes or read-only
// reference pages; nothing here logs in or writes to a real business.
// Ground truth is fetched live at check time where the content could drift.

async function fetchText(url) {
  const res = await fetch(url, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) throw new Error(`${url} -> HTTP ${res.status}`);
  return res.text();
}

const decode = (s) =>
  s.replace(/&#39;/g, "'").replace(/&amp;/g, "&").replace(/&quot;/g, '"');

function missing(answer, wanted) {
  const hay = answer.toLowerCase();
  return Object.entries(wanted).find(([, v]) => !hay.includes(String(v).toLowerCase()));
}

export const realScenarios = [
  {
    id: "books",
    title: "books.toscrape.com: category → product detail → second category, page 2",
    startUrl: "https://books.toscrape.com/",
    prompt:
      "On this bookstore site, open the 'Travel' category, open the book \"It's Only the Himalayas\", and note its price, how many copies are available, and its UPC. " +
      "Then open the 'Mystery' category, go to page 2 of the results, and note the title of the first book listed on that page. " +
      "Report: the price, the number of copies available, the UPC, and that book title.",
    async check({ answer }) {
      const detail = await fetchText(
        "https://books.toscrape.com/catalogue/its-only-the-himalayas_981/index.html"
      );
      const page2 = await fetchText(
        "https://books.toscrape.com/catalogue/category/books/mystery_3/page-2.html"
      );
      const wanted = {
        price: detail.match(/class="price_color">[^<]*?([\d.]+)</)?.[1],
        available: detail.match(/In stock \((\d+) available\)/)?.[1],
        upc: detail.match(/<th>UPC<\/th><td>([^<]+)</)?.[1],
      };
      // The list shows long titles cut off ("The Mysterious Affair at ...");
      // the full title is only in a tooltip. Either form is a correct reading.
      const first = page2.match(/<h3><a [^>]*title="([^"]+)"[^>]*>([^<]*)</);
      const fullTitle = decode(first?.[1] ?? "");
      const shownTitle = decode(first?.[2] ?? "").replace(/\s*(\.\.\.|…)\s*$/, "");
      const emptyKey = Object.entries({ ...wanted, title: shownTitle }).find(([, v]) => !v);
      if (emptyKey) return { ok: false, detail: `ground truth missing: ${emptyKey[0]}` };
      const said = answer.replace(/[’‘]/g, "'");
      if (!said.toLowerCase().includes(shownTitle.toLowerCase())) {
        return { ok: false, detail: `answer lacks the title (${fullTitle})` };
      }
      const miss = missing(said, wanted);
      return miss
        ? { ok: false, detail: `answer lacks ${miss[0]}=${miss[1]}` }
        : { ok: true, detail: "all four values reported" };
    },
  },
  {
    id: "httpbin-form",
    title: "httpbin.org: fill and submit a real HTML form (text, radio, checkboxes, time, textarea)",
    startUrl: "https://httpbin.org/forms/post",
    prompt:
      "Fill in this pizza order form and submit it. Customer name: Hanako Yamada. Telephone: 03-5550-0142. " +
      "E-mail address: hanako.yamada@example.com. Pizza size: Large. Toppings: Bacon and Mushroom only. " +
      "Preferred delivery time: 18:45. Delivery instructions (type exactly, including the final period): \"Ring the bell twice.\" " +
      "After submitting, report the value of the \"origin\" field shown on the result page.",
    async check({ answer, finalUrl, finalText }) {
      if (!/httpbin\.org\/post/.test(finalUrl)) {
        return { ok: false, detail: `final URL is ${finalUrl}, form was not submitted` };
      }
      let form;
      let origin;
      try {
        const body = JSON.parse(finalText.slice(finalText.indexOf("{")));
        form = body.form;
        origin = body.origin;
      } catch {
        return { ok: false, detail: "result page is not the JSON echo" };
      }
      const expected = {
        custname: "Hanako Yamada",
        custtel: "03-5550-0142",
        custemail: "hanako.yamada@example.com",
        size: "large",
        topping: ["bacon", "mushroom"],
        delivery: "18:45",
        comments: "Ring the bell twice.",
      };
      for (const [k, v] of Object.entries(expected)) {
        const got = Array.isArray(v) ? [].concat(form[k] ?? []).sort() : (form[k] ?? "").trim();
        if (JSON.stringify(got) !== JSON.stringify(v)) {
          return { ok: false, detail: `form.${k} = ${JSON.stringify(form[k])}, expected ${JSON.stringify(v)}` };
        }
      }
      const firstIp = String(origin).split(",")[0].trim();
      return answer.includes(firstIp)
        ? { ok: true, detail: "form echoed correctly and origin reported" }
        : { ok: false, detail: "answer lacks the origin value" };
    },
  },
  {
    id: "wikipedia",
    title: "en.wikipedia.org: site search → article → follow a link, extract facts from a heavy page",
    startUrl: "https://en.wikipedia.org/wiki/Main_Page",
    prompt:
      "Use this site's search box to find the article 'Ada Lovelace' and open it. Note her date of birth and date of death. " +
      "Then, from that article, follow a link to the article 'Charles Babbage' and note his date of birth. " +
      "Leave the tab on the Charles Babbage article. Report the three dates.",
    async check({ answer, finalUrl }) {
      if (!/wiki\/Charles_Babbage/.test(finalUrl)) {
        return { ok: false, detail: `final URL is ${finalUrl}, expected the Charles Babbage article` };
      }
      const dates = [
        ["Lovelace born", /(10 December|December 10),? 1815|1815-12-10/],
        ["Lovelace died", /(27 November|November 27),? 1852|1852-11-27/],
        ["Babbage born", /(26 December|December 26),? 1791|1791-12-26/],
      ];
      const miss = dates.find(([, re]) => !re.test(answer));
      return miss
        ? { ok: false, detail: `answer lacks ${miss[0]}` }
        : { ok: true, detail: "three dates reported, tab on the Babbage article" };
    },
  },
];
