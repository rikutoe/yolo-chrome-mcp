// Clicks that would put Chrome's window in front of the app the user is
// working in, and what the extension does instead:
//  - a link that opens a new tab → opened by the extension as a background tab
//  - a control that opens operating-system UI (native <select> popup, file
//    chooser, colour panel) → not pressed; the caller is told how to set it
import * as cdp from "./cdp.js";

// Evaluated with `this` = the clicked element. Returns the URL when the click
// would open a new browsing context, else null.
export const NEW_TAB_HREF_FN = `function () {
  const a = this.closest && this.closest("a[href], area[href]");
  if (!a) return null;
  const target = (a.getAttribute("target") || document.querySelector("base[target]")?.getAttribute("target") || "").toLowerCase();
  if (!target || target === "_self" || target === "_parent" || target === "_top") return null;
  return /^https?:/i.test(a.href) ? a.href : null;
}`;

export async function newTabHrefOf(tabId: number, backendNodeId: number): Promise<string | null> {
  try {
    const resolved: any = await cdp.send(tabId, "DOM.resolveNode", { backendNodeId });
    const objectId = resolved?.object?.objectId;
    if (!objectId) return null;
    try {
      const res: any = await cdp.send(tabId, "Runtime.callFunctionOn", {
        objectId,
        functionDeclaration: NEW_TAB_HREF_FN,
        returnByValue: true,
      });
      return typeof res?.result?.value === "string" ? res.result.value : null;
    } finally {
      await cdp.send(tabId, "Runtime.releaseObject", { objectId }).catch(() => {});
    }
  } catch {
    return null;
  }
}

// Controls whose click opens operating-system UI: a native popup menu, a file
// chooser, a colour panel. That UI raises Chrome's window over the user's
// other apps, and no tool here can operate it anyway.
// Evaluated with \`this\` = an element. Returns the kind, or null.
export const NATIVE_UI_FN = `function () {
  const el = this.closest ? this.closest("select, input[type=file], input[type=color]") : null;
  if (!el) return null;
  return el.tagName === "SELECT" ? "select" : el.type;
}`;

export interface PointInfo {
  newTabUrl: string | null;
  nativeUi: string | null;
}

// What a press at (x, y) would hit. It is the element actually under the
// point that matters, which is not the intended node when that node is
// covered, has moved, or belongs to a page that has since navigated.
export async function inspectPoint(tabId: number, x: number, y: number): Promise<PointInfo> {
  try {
    const res: any = await cdp.send(tabId, "Runtime.evaluate", {
      expression: `(() => {
        let el = document.elementFromPoint(${Number(x)}, ${Number(y)});
        while (el && el.shadowRoot) {
          const inner = el.shadowRoot.elementFromPoint(${Number(x)}, ${Number(y)});
          if (!inner || inner === el) break;
          el = inner;
        }
        if (!el) return {};
        return { newTabUrl: (${NEW_TAB_HREF_FN}).call(el), nativeUi: (${NATIVE_UI_FN}).call(el) };
      })()`,
      returnByValue: true,
    });
    const v = res?.result?.value ?? {};
    return { newTabUrl: typeof v.newTabUrl === "string" ? v.newTabUrl : null, nativeUi: typeof v.nativeUi === "string" ? v.nativeUi : null };
  } catch {
    return { newTabUrl: null, nativeUi: null };
  }
}

export async function openInBackground(fromTabId: number, url: string): Promise<number> {
  const from = await chrome.tabs.get(fromTabId);
  const tab = await chrome.tabs.create({
    url,
    active: false,
    windowId: from.windowId,
    index: from.index + 1,
    openerTabId: fromTabId,
  });
  return tab.id!;
}
