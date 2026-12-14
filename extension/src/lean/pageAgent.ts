// Runs INSIDE the page (isolated world) through chrome.scripting.executeScript.
// The function is shipped as source text, so it must stay self-contained:
// no imports, no references to anything outside its own body.
//
// This half resolves targets and performs actions. Reading the page (element
// list, text, what changed) lives in pageRead.ts.
export function pageAgent(cmd: string, arg: any): any {
  const G = globalThis as any;
  // The reader half (pageRead.ts) is injected once per document and owns the
  // ref table. Ask the caller to inject it when this document has none yet.
  const R = G.__yoloRead;
  if (!R) return { needsReader: true };

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  const norm = (s: any) => String(s ?? "").replace(/\s+/g, " ").trim();
  const isRef = (t: any) => typeof t === "string" && /^[a-z]\d+$/.test(t);

  function frameOffset(el: Element): [number, number] {
    let x = 0;
    let y = 0;
    let win: any = el.ownerDocument.defaultView;
    while (win && win !== window && win.frameElement) {
      const r = win.frameElement.getBoundingClientRect();
      x += r.left + win.frameElement.clientLeft;
      y += r.top + win.frameElement.clientTop;
      win = win.parent;
    }
    return [x, y];
  }

  function deepElementFromPoint(x: number, y: number): Element | null {
    let el = document.elementFromPoint(x, y);
    while (el) {
      const sr = R.shadowOf(el);
      const inner = sr?.elementFromPoint?.(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    return el;
  }

  const FIELD_SEL =
    'input:not([type=hidden]):not([type=button]):not([type=submit]):not([type=reset]):not([type=image]),select,textarea,[contenteditable=""],[contenteditable=true],[role=textbox],[role=searchbox],[role=combobox],[role=checkbox],[role=radio],[role=switch]';

  function resolveOnce(target: string, fieldsOnly: boolean): { el?: Element; err?: string; note?: string; ambiguous?: boolean } {
    if (isRef(target)) {
      const el = R.byRef(target);
      return typeof el === "string" ? { err: el } : { el };
    }
    const want = norm(target).toLowerCase();
    const exact: Element[] = [];
    const prefix: Element[] = [];
    const partial: Element[] = [];
    for (const el of R.interactives()) {
      if (fieldsOnly && !el.matches(FIELD_SEL)) continue;
      const n = norm(R.nameOf(el)).toLowerCase();
      if (!n) continue;
      if (n === want) exact.push(el);
      else if (n.startsWith(want)) prefix.push(el);
      else if (n.includes(want)) partial.push(el);
    }
    const pool = exact.length ? exact : prefix.length ? prefix : partial;
    if (pool.length === 1) return { el: pool[0] };
    // Several links to one address (a thumbnail and its title) are one choice.
    const hrefs = new Set(pool.map((el) => (el.tagName === "A" ? (el as HTMLAnchorElement).href : "")));
    if (pool.length > 1 && hrefs.size === 1 && !hrefs.has("")) return { el: pool[0] };
    if (pool.length > 1) {
      // Guessing between same-named controls sends the click to the wrong
      // place. Hand back the candidates so the caller can pick one by ref.
      const list = pool.slice(0, 8).map((el) => R.lineOf(el)).join("\n");
      return { ambiguous: true, err: `${pool.length} elements match "${target}"; use a ref:\n${list}${pool.length > 8 ? "\n…" : ""}` };
    }
    if (!fieldsOnly) {
      // Plain text that is clickable only through a listener on some ancestor:
      // take the innermost visible element whose text is exactly the target.
      let best: Element | null = null;
      for (const el of R.allElements()) {
        if (el.children.length > 3) continue;
        if (norm((el as HTMLElement).innerText).toLowerCase() !== want) continue;
        if (!R.visible(el)) continue;
        best = el;
      }
      if (best) return { el: best };
    }
    return { err: `no ${fieldsOnly ? "field" : "element"} named "${target}"` };
  }

  async function resolve(target: string, fieldsOnly: boolean, waitMs: number) {
    const deadline = Date.now() + waitMs;
    for (;;) {
      const r = resolveOnce(target, fieldsOnly);
      if (r.el || r.ambiguous || isRef(target) || Date.now() >= deadline) return r;
      await sleep(100);
    }
  }

  function describe(el: Element) {
    const e = el as any;
    return {
      ref: R.refOf(el),
      name: norm(R.nameOf(el)).slice(0, 120),
      tag: el.tagName.toLowerCase(),
      type: String(e.type ?? ""),
      role: el.getAttribute("role") ?? "",
      autocomplete: el.getAttribute("autocomplete") ?? "",
      inPasswordForm: !!el.closest("form")?.querySelector('input[type="password"]'),
    };
  }

  function setNative(el: any, value: string) {
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
    if (setter) setter.call(el, value);
    else el.value = value;
    el.dispatchEvent(new Event("input", { bubbles: true }));
    el.dispatchEvent(new Event("change", { bubbles: true }));
  }

  const truthy = (v: any) => !(v === false || v === 0 || /^(false|off|no|0|unchecked|)$/i.test(String(v ?? "")));

  const commands: Record<string, (a: any) => any> = {
    read: (a) => R.read(a ?? {}),
    mark: () => R.mark(),
    changes: (a) => R.changes(a ?? {}),

    // Resolve a click target, bring it on screen and report where to click.
    async point(a) {
      const r = await resolve(a.target, false, a.waitMs ?? 3000);
      if (!r.el) return { err: r.err };
      const el = r.el as HTMLElement;
      const info = describe(el);
      if (el instanceof HTMLSelectElement) {
        return { err: `${info.ref} "${info.name}" is a <select>; use set with the option text` };
      }
      const inputType = el instanceof HTMLInputElement ? el.type : "";
      if (inputType === "file") return { err: `${info.ref} "${info.name}" is a file input; file upload is not supported` };
      if (inputType === "color") return { err: `${info.ref} "${info.name}" is a colour input; use set with a value like #ff8800` };
      if ((el as any).disabled || el.getAttribute("aria-disabled") === "true") {
        return { err: `${info.ref} "${info.name}" is disabled` };
      }
      // A link that opens a new tab would pull Chrome in front of the user's
      // current app; the caller opens it as a background tab instead.
      const newTabUrlOf = (from: Element | null) => {
        const link = from?.closest("a[href], area[href]") as HTMLAnchorElement | null;
        if (!link) return null;
        const target = (link.getAttribute("target") || document.querySelector("base[target]")?.getAttribute("target") || "").toLowerCase();
        return target && !/^_(self|parent|top)$/.test(target) && /^https?:/i.test(link.href) ? link.href : null;
      };
      const direct = newTabUrlOf(el);
      if (direct) return { ...info, newTabUrl: direct, note: r.note };
      el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" as any });
      const rect = el.getBoundingClientRect();
      const [ox, oy] = frameOffset(el);
      const labels: Element[] = Array.from((el as any).labels ?? []);
      const lands = (px: number, py: number) => {
        const hit = deepElementFromPoint(px, py);
        return !!hit && (el.contains(hit) || R.composedContains(el, hit) || labels.some((l) => l.contains(hit)));
      };
      // The centre can be covered by a sibling, an overlay or padding owned by
      // another element. Look for a point of the element that is really its own:
      // the centre, its first visible text, then points near its edges.
      let x = rect.left + rect.width / 2;
      let y = rect.top + rect.height / 2;
      if (ox === 0 && oy === 0 && rect.width >= 3 && rect.height >= 3 && !lands(x, y)) {
        const candidates: Array<[number, number]> = [];
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        for (let n = walker.nextNode(), seen = 0; n && seen < 3; n = walker.nextNode()) {
          if (!n.nodeValue?.trim()) continue;
          const range = document.createRange();
          range.selectNodeContents(n);
          const tr = range.getBoundingClientRect();
          if (tr.width && tr.height) candidates.push([tr.left + tr.width / 2, tr.top + tr.height / 2]);
          seen++;
        }
        const inset = Math.min(8, rect.width / 4);
        candidates.push([rect.left + inset, y], [rect.right - inset, y], [x, rect.top + Math.min(6, rect.height / 4)]);
        const own = candidates.find(([px, py]) => lands(px, py));
        if (own) [x, y] = own;
      }
      // A trusted click lands on whatever is at that point. If that is not the
      // target (covered, zero-sized, visually hidden input, inside an iframe),
      // fall back to element.click().
      // Real input events only reach the tab that is on screen in its window.
      let trusted = document.visibilityState === "visible" && rect.width >= 3 && rect.height >= 3 && ox === 0 && oy === 0;
      if (trusted) trusted = lands(x, y);
      if (trusted) {
        // The press lands on whatever is at the point; that is what decides
        // whether a new tab opens.
        const under = deepElementFromPoint(x, y);
        const underPoint = newTabUrlOf(under);
        if (underPoint) return { ...info, newTabUrl: underPoint, note: r.note };
        // Never send a real press onto a control that opens operating-system
        // UI (native popup menu, file chooser): it raises Chrome's window.
        if (under?.closest("select, input[type=file], input[type=color]")) trusted = false;
      }
      if (trusted) {
        // Widgets that act on the hovered item (menus, option lists) need to
        // see the pointer arrive before the press.
        const hit = deepElementFromPoint(x, y) ?? el;
        const init = { bubbles: true, composed: true, clientX: x, clientY: y, view: window };
        for (const type of ["pointerover", "pointerenter", "pointermove"]) hit.dispatchEvent(new PointerEvent(type, { ...init, pointerType: "mouse" }));
        for (const type of ["mouseover", "mouseenter", "mousemove"]) hit.dispatchEvent(new MouseEvent(type, init));
      }
      return { ...info, x: x + ox, y: y + oy, trusted, note: r.note };
    },

    // Click without real input events, for a tab that is not on screen or a
    // target a real press cannot land on. Plays the whole gesture, because
    // many widgets act on pointerdown / mousedown rather than on click.
    // `plain` is element.click() alone.
    nativeClick(a) {
      const found = R.byRef(String(a.ref));
      if (typeof found === "string") return { err: found };
      const el = found as HTMLElement;
      if (a.plain) {
        el.click();
        return { ok: true };
      }
      const rect = el.getBoundingClientRect();
      const at = { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
      const init = { bubbles: true, cancelable: true, composed: true, view: window, button: 0, ...at };
      const pointer = { ...init, pointerId: 1, pointerType: "mouse", isPrimary: true };
      el.dispatchEvent(new PointerEvent("pointerover", pointer));
      el.dispatchEvent(new MouseEvent("mouseover", init));
      el.dispatchEvent(new PointerEvent("pointermove", pointer));
      el.dispatchEvent(new MouseEvent("mousemove", init));
      const down = el.dispatchEvent(new PointerEvent("pointerdown", { ...pointer, buttons: 1 }));
      if (down && el.dispatchEvent(new MouseEvent("mousedown", { ...init, buttons: 1 }))) {
        (el.closest("a[href],button,input,select,textarea,[tabindex],[contenteditable]") as HTMLElement | null)?.focus?.();
      }
      el.dispatchEvent(new PointerEvent("pointerup", pointer));
      el.dispatchEvent(new MouseEvent("mouseup", init));
      el.dispatchEvent(new MouseEvent("click", { ...init, detail: 1 }));
      return { ok: true };
    },

    // Set a field. Selects, checkboxes, radios and picker-style inputs are set
    // here; free-text fields are focused and selected so the caller can insert
    // the text with trusted input events.
    async fill(a) {
      const r = await resolve(a.target, true, a.waitMs ?? 3000);
      if (!r.el) return { err: r.err };
      const el = r.el as any;
      const info = describe(el);
      const value = a.value;
      if (el.disabled || el.readOnly) return { err: `${info.ref} "${info.name}" is ${el.disabled ? "disabled" : "read-only"}` };
      el.scrollIntoView({ block: "center", inline: "nearest", behavior: "instant" });

      if (el instanceof HTMLSelectElement) {
        const want = norm(value).toLowerCase();
        const opts = Array.from(el.options);
        const by = (f: (o: HTMLOptionElement) => boolean) => opts.find(f);
        const opt =
          by((o) => norm(o.text).toLowerCase() === want) ??
          by((o) => o.value.toLowerCase() === want) ??
          by((o) => norm(o.text).toLowerCase().startsWith(want)) ??
          by((o) => norm(o.text).toLowerCase().includes(want));
        if (!opt) {
          const list = opts.slice(0, 40).map((o) => norm(o.text)).join(" | ");
          return { err: `${info.ref} "${info.name}" has no option "${value}". Options: ${list}${opts.length > 40 ? " …" : ""}` };
        }
        if (el.multiple) opt.selected = true;
        else el.value = opt.value;
        el.dispatchEvent(new Event("input", { bubbles: true }));
        el.dispatchEvent(new Event("change", { bubbles: true }));
        return { ...info, done: true, note: r.note };
      }

      const type = String(el.type ?? "").toLowerCase();
      if (el instanceof HTMLInputElement && (type === "checkbox" || type === "radio")) {
        if (el.checked !== truthy(value)) el.click();
        return { ...info, done: true, note: r.note };
      }
      const role = info.role;
      if (role === "checkbox" || role === "radio" || role === "switch") {
        const on = el.getAttribute("aria-checked") === "true";
        if (on !== truthy(value)) el.click();
        return { ...info, done: true, note: r.note };
      }
      if (el instanceof HTMLInputElement && type === "file") {
        return { err: `${info.ref} is a file input; file upload is not supported` };
      }
      if (el instanceof HTMLInputElement && /^(date|time|datetime-local|month|week|color|range)$/.test(type)) {
        setNative(el, String(value));
        if (el.value !== String(value)) {
          return { err: `${info.ref} "${info.name}" (${type}) rejected "${value}"; expected format e.g. ${type === "date" ? "2026-01-31" : type === "time" ? "18:30" : "the input's own format"}` };
        }
        return { ...info, done: true, note: r.note };
      }
      if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
        el.focus();
        el.select();
        return { ...info, insert: true, note: r.note };
      }
      if (el.isContentEditable) {
        el.focus();
        el.ownerDocument.getSelection()?.selectAllChildren(el);
        return { ...info, insert: true, note: r.note };
      }
      return { err: `${info.ref} "${info.name}" is not a fillable field; click it and choose from what opens` };
    },

    // A key press without real input events, for a tab that is not on
    // screen. Dispatches the key events on the focused element and performs
    // the default actions pages rely on most: Enter submits the form or
    // activates the focused control, Space activates a button or checkbox.
    key(a) {
      const el = (document.activeElement ?? document.body) as HTMLElement;
      const init = {
        key: a.key,
        code: a.code,
        keyCode: a.vk,
        which: a.vk,
        bubbles: true,
        cancelable: true,
        composed: true,
        altKey: !!(a.modifiers & 1),
        ctrlKey: !!(a.modifiers & 2),
        metaKey: !!(a.modifiers & 4),
        shiftKey: !!(a.modifiers & 8),
      };
      const proceed = el.dispatchEvent(new KeyboardEvent("keydown", init));
      if (proceed && !a.modifiers) {
        const activatable = el.matches("button,a[href],summary,[role=button],[role=link],[role=option],[role=menuitem],input[type=submit],input[type=button]");
        if (a.key === "Enter") {
          if (activatable) el.click();
          else if (el instanceof HTMLInputElement && el.form && !/^(checkbox|radio|file)$/.test(el.type)) el.form.requestSubmit();
        } else if (a.key === " " && (activatable || el.matches("input[type=checkbox],input[type=radio]"))) el.click();
      }
      el.dispatchEvent(new KeyboardEvent("keyup", init));
      return { ok: true };
    },

    // After trusted text insertion: report the value the field actually holds
    // when a mask or maxlength changed it.
    verify(a) {
      const el = R.byRef(String(a.ref)) as any;
      if (typeof el === "string" || !("value" in el)) return {};
      return el.value === String(a.value) ? {} : { actual: String(el.value).slice(0, 200) };
    },

    async waitText(a) {
      const want = norm(a.text).toLowerCase();
      const deadline = Date.now() + (a.timeoutMs ?? 5000);
      for (;;) {
        if (norm(document.body?.innerText).toLowerCase().includes(want)) return { ok: true };
        if (Date.now() >= deadline) return { err: `"${a.text}" did not appear within ${Math.round((a.timeoutMs ?? 5000) / 1000)}s` };
        await sleep(100);
      }
    },

    scroll(a) {
      const t = String(a.to);
      if (isRef(t)) {
        const el = R.byRef(t);
        if (typeof el === "string") return { err: el };
        el.scrollIntoView({ block: "center", behavior: "instant" as any });
      } else if (t === "top") window.scrollTo(0, 0);
      else if (t === "bottom") window.scrollTo(0, document.documentElement.scrollHeight);
      else if (t === "up") window.scrollBy(0, -window.innerHeight * 0.85);
      else window.scrollBy(0, window.innerHeight * 0.85);
      return { ok: true };
    },

    // One sample for the caller's "has the page settled?" loop. The loop runs
    // in the extension because timers in a background tab fire once a second.
    pulse() {
      const now = Date.now();
      const muts: number[] = R.state.muts;
      let busy = false;
      for (const el of document.querySelectorAll(
        '[aria-busy="true"],[role="progressbar"],progress,[class*="spinner" i],[class*="loading" i],[class*="skeleton" i]'
      )) {
        if (R.visible(el) && el.getClientRects().length > 0) {
          busy = true;
          break;
        }
      }
      return {
        hidden: document.visibilityState !== "visible",
        quietFor: muts.length ? now - muts[muts.length - 1] : 1e9,
        lastSecond: muts.filter((t) => now - t < 1000).length,
        busy,
      };
    },
  };

  try {
    const fn = commands[cmd];
    if (!fn) return { err: `unknown page command ${cmd}` };
    return fn(arg);
  } catch (e: any) {
    return { err: `page error: ${e?.message ?? String(e)}` };
  }
}
