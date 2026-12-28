// @vitest-environment happy-dom
import { createElement } from "react";
import { flushSync } from "react-dom";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_SIDEBAR_VIEW, SIDEBAR_VIEW_KEY, readSidebarView, setSidebarView, useSidebarView } from "./sidebar-view";

const values = new Map<string, string>();
let failWrites = false;
let host: HTMLDivElement;
let root: Root | null = null;

function Probe() {
  const view = useSidebarView();
  return createElement("div", null, `${view.sort}/${view.compact}/${view.hidden}`);
}

function mount() {
  root = createRoot(host);
  flushSync(() => root!.render(createElement(Probe)));
}

function unmount() {
  if (root) flushSync(() => root!.unmount());
  root = null;
}

beforeEach(() => {
  values.clear();
  failWrites = false;
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (failWrites) throw new DOMException("Storage full", "QuotaExceededError");
      values.set(key, value);
    },
  });
  setSidebarView(DEFAULT_SIDEBAR_VIEW);
  host = document.createElement("div");
  document.body.append(host);
});

afterEach(() => {
  unmount();
  host.remove();
  vi.unstubAllGlobals();
});

describe("sidebar view subscription", () => {
  it("reads another window's saved sort and layout when the first subscriber returns", () => {
    setSidebarView({ sort: "name", compact: true });
    mount();
    expect(host.textContent).toBe("name/true/false");
    unmount();

    // No active listeners: another window changes the shared saved choice.
    values.set(SIDEBAR_VIEW_KEY, JSON.stringify({ sort: "manual", compact: false, hidden: true }));
    mount();

    expect(host.textContent).toBe("manual/false/true");
    expect(readSidebarView()).toEqual({ sort: "manual", compact: false, hidden: true });
  });

  it("preserves a session-only choice and snapshot when saving failed and storage did not change", () => {
    mount();
    failWrites = true;
    flushSync(() => setSidebarView({ sort: "recent", compact: true }));
    const sessionView = readSidebarView();
    expect(host.textContent).toBe("recent/true/false");
    unmount();
    mount();

    expect(host.textContent).toBe("recent/true/false");
    expect(readSidebarView()).toBe(sessionView);
  });

  it("restores defaults when another window clears storage while no sidebar is mounted", () => {
    setSidebarView({ sort: "recent", hidden: true });
    mount();
    unmount();
    values.clear();
    mount();

    expect(host.textContent).toBe("manual/false/false");
  });

  it("continues reacting to storage events while a subscriber is active", () => {
    mount();
    values.set(SIDEBAR_VIEW_KEY, JSON.stringify({ sort: "name", compact: true }));
    flushSync(() => window.dispatchEvent(new StorageEvent("storage", { key: SIDEBAR_VIEW_KEY })));
    expect(host.textContent).toBe("name/true/false");
  });
});
