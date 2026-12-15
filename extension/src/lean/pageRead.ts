// Runs INSIDE the page (isolated world), injected once per document through
// chrome.scripting.executeScript. Shipped as source text, so it must stay
// self-contained: no imports, nothing referenced outside its own body.
//
// It installs globalThis.__yoloRead: the reader used by pageAgent.ts. The
// reader owns a per-document table of element refs (e1, e2, ... — the letter differs per document), so a ref
// handed to the model stays valid until the page navigates, and it remembers
// which element lines and text lines were already reported so a later call
// can return only what changed.
export function pageRead(prefix: string): boolean {
  const G = globalThis as any;
  if (G.__yoloRead) return true;

  const state = {
    // Refs carry a letter that changes with every document loaded in the tab,
    // so a ref from an earlier page can never point at an element of this one.
    prefix,
    next: 1,
    ids: new WeakMap<Element, number>(),
    els: new Map<number, WeakRef<Element>>(),
    sent: new Map<number, string>(),
    // kind + name of every ref ever reported, to find a re-rendered element again.
    labels: new Map<number, string>(),
    textMark: null as string[] | null,
    // Times of the latest DOM mutations, for "has the page stopped changing?".
    muts: [] as number[],
  };
  new MutationObserver(() => {
    state.muts.push(Date.now());
    if (state.muts.length > 40) state.muts.shift();
  }).observe(document, { subtree: true, childList: true, attributes: true, characterData: true });

  const norm = (s: any) => String(s ?? "").replace(/\s+/g, " ").trim();
  const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

  function shadowOf(el: Element): ShadowRoot | null {
    if (el.shadowRoot) return el.shadowRoot;
    try {
      return G.chrome?.dom?.openOrClosedShadowRoot?.(el) ?? null;
    } catch {
      return null;
    }
  }

  // Every element in document order, descending into shadow roots and
  // same-origin iframes.
  function* walk(root: Document | ShadowRoot): Generator<Element> {
    for (const el of root.querySelectorAll("*")) {
      yield el;
      const sr = shadowOf(el);
      if (sr) yield* walk(sr);
      if (el.tagName === "IFRAME") {
        let doc: Document | null = null;
        try {
          doc = (el as HTMLIFrameElement).contentDocument;
        } catch {}
        if (doc) yield* walk(doc);
      }
    }
  }
  const allElements = () => walk(document);

  function composedContains(outer: Element, inner: Element | null): boolean {
    let n: any = inner;
    while (n) {
      if (n === outer) return true;
      n = n.parentNode ?? n.host ?? null;
      if (n && n.nodeType === 11) n = n.host;
    }
    return false;
  }

  function visible(el: Element): boolean {
    const e = el as any;
    if (typeof e.checkVisibility === "function") {
      return e.checkVisibility({ checkVisibilityCSS: true, visibilityProperty: true });
    }
    return el.getClientRects().length > 0;
  }

  const ROLES =
    "button,link,checkbox,radio,tab,menuitem,menuitemcheckbox,menuitemradio,option,switch,combobox,textbox,searchbox,slider,spinbutton,treeitem";
  const SEL =
    'a[href],button,input:not([type=hidden]),select,textarea,summary,[contenteditable=""],[contenteditable=true],[onclick],' +
    ROLES.split(",").map((r) => `[role=${r}]`).join(",");

  function* interactives(): Generator<Element> {
    for (const el of allElements()) {
      let hit = el.matches(SEL);
      if (!hit) {
        // Click handlers on plain elements: the outermost element that turns
        // the cursor into a pointer, unless it sits inside a real control.
        const tag = el.tagName;
        if (tag === "LABEL" || tag === "HTML" || tag === "BODY") continue;
        const win = el.ownerDocument.defaultView;
        if (!win || win.getComputedStyle(el).cursor !== "pointer") continue;
        const parent = el.parentElement;
        if (parent && win.getComputedStyle(parent).cursor === "pointer") continue;
        if (el.closest(SEL)) continue;
        hit = true;
      }
      if (!visible(el)) continue;
      if (el.closest('[aria-hidden="true"],[inert]')) continue;
      yield el;
    }
  }

  function refOf(el: Element): string {
    let id = state.ids.get(el);
    if (!id) {
      id = state.next++;
      state.ids.set(el, id);
      state.els.set(id, new WeakRef(el));
    }
    return `${prefix}${id}`;
  }

  // The element a ref points to; a string when the ref is unusable.
  function byRef(ref: string): Element | string {
    if (ref[0] !== prefix) return `${ref} is from a page that has since navigated; use the refs from the latest result`;
    const id = Number(ref.slice(1));
    const el = state.els.get(id)?.deref();
    if (el?.isConnected) return el;
    // Frameworks replace nodes when they re-render. If exactly one element
    // now has the same kind and name, it is the same control.
    const label = state.labels.get(id);
    if (label) {
      const same: Element[] = [];
      for (const cand of interactives()) {
        if (`${kindOf(cand)} ${clip(norm(nameOf(cand)), 120)}` === label) same.push(cand);
        if (same.length > 1) break;
      }
      if (same.length === 1 && !label.endsWith(" ")) return same[0];
    }
    return `${ref} is no longer on the page; use the refs from the latest result`;
  }

  // Text of a label without the text of the controls nested inside it.
  function labelText(node: Node): string {
    let out = "";
    for (const c of node.childNodes) {
      if (c.nodeType === 3) out += c.nodeValue;
      else if (c.nodeType === 1 && !/^(SELECT|TEXTAREA|INPUT|BUTTON|SCRIPT|STYLE)$/.test((c as Element).tagName)) {
        out += " " + labelText(c);
      }
    }
    return out;
  }

  function nameOf(el: Element): string {
    const e = el as any;
    const labelledby = el.getAttribute("aria-labelledby");
    if (labelledby) {
      const t = norm(labelledby.split(/\s+/).map((id) => el.ownerDocument.getElementById(id)?.textContent ?? "").join(" "));
      if (t) return t;
    }
    const aria = norm(el.getAttribute("aria-label"));
    if (aria) return aria;
    const tag = el.tagName;
    if (tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA") {
      const type = String(e.type ?? "");
      if (/^(submit|button|reset)$/.test(type)) return norm(e.value) || type;
      if (e.labels?.length) {
        const t = norm(Array.from(e.labels as NodeListOf<HTMLLabelElement>).map(labelText).join(" "));
        if (t) return t;
      }
      return norm(e.placeholder) || norm(e.title) || norm(el.getAttribute("name")) || "";
    }
    const text = norm(e.innerText ?? el.textContent);
    if (text) {
      // Text cut short with an ellipsis usually keeps the full version in `title`.
      const title = norm(e.title);
      const stem = text.replace(/(\.\.\.|…)$/, "").trimEnd();
      return stem !== text && title.length > stem.length && title.startsWith(stem) ? title : text;
    }
    return norm(el.querySelector("img[alt]")?.getAttribute("alt")) || norm(e.title) || norm(el.querySelector("title")?.textContent) || "";
  }

  function kindOf(el: Element): string {
    const role = el.getAttribute("role");
    if (role) return role;
    const tag = el.tagName;
    if (tag === "A") return "link";
    if (tag === "BUTTON" || tag === "SUMMARY") return "button";
    if (tag === "SELECT") return "select";
    if (tag === "TEXTAREA") return "textarea";
    if (tag === "INPUT") {
      const type = String((el as HTMLInputElement).type || "text");
      return /^(submit|button|reset|image)$/.test(type) ? "button" : type;
    }
    if ((el as HTMLElement).isContentEditable) return "editable";
    return "clickable";
  }

  function lineOf(el: Element): string {
    const e = el as any;
    const kind = kindOf(el);
    const name = norm(nameOf(el));
    const ref = refOf(el);
    state.labels.set(state.ids.get(el)!, `${kind} ${clip(name, 120)}`);
    let line = `${ref} ${kind} "${clip(name, 80)}"`;
    if (el.tagName === "A" && !name) line += ` ${clip(String(e.getAttribute("href") ?? ""), 60)}`;
    if (el.tagName === "SELECT") {
      const opts = Array.from((e as HTMLSelectElement).options);
      const cur = Array.from((e as HTMLSelectElement).selectedOptions).map((o) => norm(o.text)).join(", ");
      const shown = opts.slice(0, 8).map((o) => norm(o.text)).join("|");
      line += ` ="${clip(cur, 40)}" options: ${shown}${opts.length > 8 ? `|…+${opts.length - 8}` : ""}`;
    } else if (el.tagName === "INPUT" || el.tagName === "TEXTAREA") {
      const type = String(e.type ?? "");
      if (type === "checkbox" || type === "radio") {
        if (e.checked) line += " checked";
      } else if (type === "password") {
        if (e.value) line += ' ="•••"';
      } else if (e.value) line += ` ="${clip(norm(e.value), 40)}"`;
    } else if ((el as HTMLElement).isContentEditable) {
      const t = norm(e.innerText);
      if (t) line += ` ="${clip(t, 40)}"`;
    }
    const ac = el.getAttribute("aria-checked");
    if (ac === "true") line += " checked";
    const ae = el.getAttribute("aria-expanded");
    if (ae === "true") line += " expanded";
    if (el.getAttribute("aria-selected") === "true" || el.getAttribute("aria-current")) line += " selected";
    if (e.disabled || el.getAttribute("aria-disabled") === "true") line += " disabled";
    if (e.required || el.getAttribute("aria-required") === "true") line += " required";
    if (el.getAttribute("aria-invalid") === "true") line += " invalid";
    if (el === el.ownerDocument.activeElement) line += " focused";
    return line;
  }

  function inViewport(el: Element): boolean {
    const r = el.getBoundingClientRect();
    return r.bottom > 0 && r.top < window.innerHeight && r.right > 0 && r.left < window.innerWidth;
  }

  // Element lines interleaved with headings (as "# text") in document order.
  function collect(find: string | undefined) {
    const want = find ? find.toLowerCase() : "";
    const items: Array<{ heading: boolean; line: string; el?: Element; id?: number }> = [];
    const live = new Set<Element>();
    for (const el of interactives()) live.add(el);
    for (const el of allElements()) {
      if (live.has(el)) {
        const line = lineOf(el);
        if (/^\S+ (clickable|link) ""$/.test(line)) continue;
        if (want && !line.toLowerCase().includes(want)) continue;
        // A searched-for link is usually wanted for where it leads.
        const href = want && el.tagName === "A" ? el.getAttribute("href") : null;
        items.push({ heading: false, line: href ? `${line} → ${clip(href, 100)}` : line, el, id: state.ids.get(el) });
      } else if (!want && /^(H[1-6]|LEGEND)$/.test(el.tagName) && visible(el)) {
        const t = norm((el as HTMLElement).innerText);
        if (t) items.push({ heading: true, line: `# ${clip(t, 80)}` });
      }
    }
    return items;
  }

  // Keep at most `max` element lines: controls first, then on-screen links,
  // then the remaining links in document order.
  function budget(items: ReturnType<typeof collect>, max: number, maxLinks = max) {
    const els = items.filter((i) => !i.heading);
    const isLink = (i: any) => i.el.tagName === "A";
    if (els.length <= max && els.filter(isLink).length <= maxLinks) return { items, omitted: 0 };
    const keep = new Set<any>();
    let links = 0;
    const inPopup = (i: any) => !!i.el.closest('[role=dialog],[role=listbox],[role=menu],[role=tooltip],[aria-modal="true"],dialog');
    for (const pass of [inPopup, (i: any) => !isLink(i), (i: any) => inViewport(i.el), () => true]) {
      for (const i of els) {
        if (keep.size >= max) break;
        if (keep.has(i) || !pass(i)) continue;
        if (isLink(i)) {
          if (links >= maxLinks) continue;
          links++;
        }
        keep.add(i);
      }
    }
    const kept = items.filter((i) => i.heading || keep.has(i));
    // Drop headings left with nothing under them.
    const out = kept.filter((i, idx) => !i.heading || (kept[idx + 1] && !kept[idx + 1].heading));
    return { items: out, omitted: els.length - keep.size };
  }

  const pageText = () => String(document.body?.innerText ?? "");
  const textLines = (t: string) => t.split("\n").map((l) => norm(l)).filter(Boolean);

  // Visible text as lines, without the option lists of closed <select>s
  // (innerText includes every option, which reads as a wall of noise).
  function visibleLines(): string[] {
    const lines = textLines(pageText());
    for (const sel of document.querySelectorAll("select")) {
      const opts = Array.from(sel.options).map((o) => norm(o.text)).filter(Boolean);
      if (opts.length < 2) continue;
      for (let i = lines.indexOf(opts[0]); i >= 0; i = lines.indexOf(opts[0], i + 1)) {
        if (opts.every((o, k) => lines[i + k] === o)) {
          lines.splice(i, opts.length);
          break;
        }
      }
    }
    return lines;
  }

  // Lines of `after` that are not part of its longest common subsequence with
  // `before`: a value shown again in a new place still counts as new.
  function addedIndexes(before: string[], after: string[]): number[] {
    let start = 0;
    while (start < before.length && start < after.length && before[start] === after[start]) start++;
    let endB = before.length;
    let endA = after.length;
    while (endB > start && endA > start && before[endB - 1] === after[endA - 1]) {
      endB--;
      endA--;
    }
    const b = before.slice(start, endB);
    const a = after.slice(start, endA);
    const at = (k: number) => start + k;
    if (b.length === 0) return a.map((_, k) => at(k));
    if (b.length * a.length > 4_000_000) {
      const seen = new Set(b);
      return a.map((l, k) => (seen.has(l) ? -1 : at(k))).filter((k) => k >= 0);
    }
    const w = a.length + 1;
    const table = new Uint16Array((b.length + 1) * w);
    for (let i = b.length - 1; i >= 0; i--) {
      for (let j = a.length - 1; j >= 0; j--) {
        table[i * w + j] = b[i] === a[j] ? table[(i + 1) * w + j + 1] + 1 : Math.max(table[(i + 1) * w + j], table[i * w + j + 1]);
      }
    }
    const out: number[] = [];
    let i = 0;
    let j = 0;
    while (j < a.length) {
      if (i < b.length && b[i] === a[j]) {
        i++;
        j++;
      } else if (i < b.length && table[(i + 1) * w + j] >= table[i * w + j + 1]) i++;
      else out.push(at(j++));
    }
    return out;
  }

  // The new lines as readable passages: unchanged lines that sit between two
  // nearby new lines are kept (a label whose value changed needs its label),
  // and separate passages are divided by "…".
  function newText(before: string[], after: string[], skip: Set<string>, maxChars: number) {
    const idx = addedIndexes(before, after).filter((k) => !skip.has(clip(after[k], 80)));
    let text = "";
    let prev = -10;
    let left = idx.length;
    const times = new Map<string, number>();
    for (const k of idx) {
      const n = (times.get(after[k]) ?? 0) + 1;
      times.set(after[k], n);
      left--;
      if (n > 2) continue;
      let piece = "";
      if (k - prev <= 4) for (let g = prev + 1; g < k; g++) piece += clip(after[g], 200) + "\n";
      else if (text) piece += "…\n";
      piece += clip(after[k], 400) + "\n";
      if (text.length + piece.length > maxChars) {
        left++;
        break;
      }
      text += piece;
      prev = k;
    }
    return { text: text.trimEnd(), more: text ? left : 0, any: idx.length > 0 };
  }
  const header = () => `page: ${clip(norm(document.title), 80)} | ${location.href}`;
  // For change reports: the page line only when it differs from the last one
  // sent, with a long URL cut (read prints it in full).
  let lastHeader = "";
  function headerIfChanged(): string[] {
    const h = `page: ${clip(norm(document.title), 80)} | ${clip(location.href, 200)}`;
    if (h === lastHeader) return [];
    lastHeader = h;
    return [h];
  }

  function omittedNote(n: number) {
    return n ? `\n(+${n} more elements not shown, mostly links — read with find to search them)` : "";
  }

  function read(a: any): string {
    if (a.what === "text") {
      const full = pageText();
      const max = a.max ?? 3000;
      if (a.find) {
        const lines = visibleLines();
        const want = String(a.find).toLowerCase();
        const picked = new Set<number>();
        lines.forEach((l, i) => {
          if (l.toLowerCase().includes(want)) for (const j of [i - 1, i, i + 1]) if (j >= 0 && j < lines.length) picked.add(j);
        });
        if (picked.size === 0) return `${header()}\nno text matches "${a.find}"`;
        // Long paragraphs are cut to a window around the match.
        const excerpt = (l: string) => {
          if (l.length <= 240) return l;
          const at = Math.max(0, l.toLowerCase().indexOf(want));
          const from = Math.max(0, at - 100);
          return (from ? "…" : "") + l.slice(from, from + 240) + (from + 240 < l.length ? "…" : "");
        };
        let out = "";
        let prev = -2;
        for (const i of [...picked].sort((x, y) => x - y)) {
          const piece = (i !== prev + 1 && out ? "…\n" : "") + excerpt(lines[i]) + "\n";
          if (out.length + piece.length > max) {
            out += "(more matches not shown)\n";
            break;
          }
          out += piece;
          prev = i;
        }
        return `${header()}\n${out.trimEnd()}`;
      }
      const off = a.offset ?? 0;
      const slice = full.slice(off, off + max);
      const rest = full.length - off - slice.length;
      return `${header()}\n${slice}${rest > 0 ? `\n(+${rest} more chars — pass offset:${off + slice.length}, or find)` : ""}`;
    }
    const { items, omitted } = budget(collect(a.find), a.max ?? 120);
    if (!a.find) {
      state.sent.clear();
      for (const i of items) if (i.id) state.sent.set(i.id, i.line);
    }
    const body = items.map((i) => i.line).join("\n");
    return `${header()}\n${body || (a.find ? `no element matches "${a.find}"` : "(no interactive elements)")}${omittedNote(omitted)}`;
  }

  function mark() {
    state.textMark = visibleLines();
    return { ok: true };
  }

  // What is new since the last mark / last reported element lines.
  function changes(a: any): string {
    const fresh = state.textMark === null;
    const maxText = a.maxText ?? (fresh ? 1000 : 1500);
    const parts: string[] = headerIfChanged();
    // Diff over every element, then spend the budget on the changed ones, so
    // a popup that just opened is never crowded out by the page behind it.
    const all = collect(undefined);
    const current = new Map<number, string>();
    let unchanged = 0;
    const changed = all.filter((i) => {
      if (i.heading) return true;
      current.set(i.id!, i.line);
      if (state.sent.get(i.id!) === i.line) {
        unchanged++;
        return false;
      }
      return true;
    });
    // Unasked-for page dumps keep links short; `read` lists them all.
    const { items, omitted } = budget(changed, a.max ?? 60, 30);
    state.sent = current;
    // Re-rendering pages mint new refs forever; forget the ones whose element is gone.
    if (state.els.size > 4000) {
      for (const [id, ref] of state.els) {
        if (!ref.deref()?.isConnected) {
          state.els.delete(id);
          state.labels.delete(id);
        }
      }
    }

    const out = items.filter((i, idx) => !i.heading || (items[idx + 1] && !items[idx + 1].heading));
    // A text line that only repeats an element listed just below adds nothing.
    const skip = new Set<string>();
    for (const i of out) skip.add(i.heading ? i.line.slice(2) : (i.line.match(/"(.*)"/)?.[1] ?? ""));
    // Link names too, listed or not: navigation menus are not page content.
    for (const i of all) if (i.el?.tagName === "A") skip.add(i.line.match(/"(.*)"/)?.[1] ?? "");
    const added = newText(state.textMark ?? [], visibleLines(), skip, maxText);
    if (added.text) {
      parts.push(`${fresh ? "text" : "new text"}:\n${added.text}${added.more > 0 ? `\n(+${added.more} more lines — read what:"text" for the rest)` : ""}`);
    }
    if (out.length) {
      parts.push(`${unchanged ? "new or changed elements" : "elements"}:\n${out.map((i) => i.line).join("\n")}${omittedNote(omitted)}`);
    } else if (!added.any) parts.push("(nothing on the page changed)");
    if (unchanged) parts.push(`(${unchanged} other elements unchanged)`);
    return parts.join("\n");
  }

  G.__yoloRead = { state, shadowOf, allElements, interactives, visible, nameOf, lineOf, refOf, byRef, composedContains, read, mark, changes };
  return true;
}
