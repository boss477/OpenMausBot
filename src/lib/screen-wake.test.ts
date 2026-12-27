import { describe, expect, it, vi } from "vitest";
import { createScreenWake } from "./screen-wake";

function fakeDocument() {
  const listeners = new Map<string, Array<() => void>>();
  const doc = {
    visibilityState: "visible",
    addEventListener: (type: string, cb: () => void) => {
      const list = listeners.get(type) ?? [];
      list.push(cb);
      listeners.set(type, list);
    },
    removeEventListener: (type: string, cb: () => void) => {
      listeners.set(type, (listeners.get(type) ?? []).filter((fn) => fn !== cb));
    },
    dispatch: (type: string) => [...(listeners.get(type) ?? [])].forEach((fn) => fn()),
  };
  return doc;
}

function fakeWakeLock(doc: ReturnType<typeof fakeDocument>) {
  const releaseHandlers: Array<() => void> = [];
  const sentinel = {
    release: vi.fn(async () => {
      releaseHandlers.forEach((fn) => fn());
    }),
    addEventListener: (_type: string, fn: () => void) => {
      releaseHandlers.push(fn);
    },
  };
  const request = vi.fn(async () => {
    if (doc.visibilityState === "hidden") throw new DOMException("The page is hidden.", "NotAllowedError");
    return sentinel;
  });
  return { request, sentinel };
}

describe("screen wake lock", () => {
  it("requests a screen lock on acquire and releases it on release", async () => {
    const doc = fakeDocument();
    const lock = fakeWakeLock(doc);
    const wake = createScreenWake({ wakeLock: lock, doc });
    wake.acquire();
    await vi.waitFor(() => expect(lock.request).toHaveBeenCalledWith("screen"));
    expect(wake.held).toBe(true);
    wake.release();
    expect(lock.sentinel.release).toHaveBeenCalledOnce();
    expect(wake.held).toBe(false);
  });

  it("does nothing when the Wake Lock API is absent", () => {
    const wake = createScreenWake({ wakeLock: undefined, doc: fakeDocument() });
    expect(() => {
      wake.acquire();
      wake.release();
    }).not.toThrow();
    expect(wake.held).toBe(false);
  });

  it("re-requests the lock when the page becomes visible after the browser dropped it", async () => {
    const doc = fakeDocument();
    const lock = fakeWakeLock(doc);
    const wake = createScreenWake({ wakeLock: lock, doc });
    wake.acquire();
    await vi.waitFor(() => expect(wake.held).toBe(true));
    doc.visibilityState = "hidden";
    doc.dispatch("visibilitychange");
    expect(lock.request).toHaveBeenCalledOnce();
    await lock.sentinel.release();
    expect(wake.held).toBe(false);
    doc.visibilityState = "visible";
    doc.dispatch("visibilitychange");
    await vi.waitFor(() => expect(lock.request).toHaveBeenCalledTimes(2));
    expect(wake.held).toBe(true);
  });

  it("does not re-request while the page stays hidden", async () => {
    const doc = fakeDocument();
    const lock = fakeWakeLock(doc);
    const wake = createScreenWake({ wakeLock: lock, doc });
    wake.acquire();
    await vi.waitFor(() => expect(wake.held).toBe(true));
    await lock.sentinel.release();
    doc.visibilityState = "hidden";
    doc.dispatch("visibilitychange");
    expect(lock.request).toHaveBeenCalledOnce();
  });

  it("retries on visible after a request the hidden page rejected", async () => {
    const doc = fakeDocument();
    const lock = fakeWakeLock(doc);
    doc.visibilityState = "hidden";
    const wake = createScreenWake({ wakeLock: lock, doc });
    wake.acquire();
    await vi.waitFor(() => expect(lock.request).toHaveBeenCalledOnce());
    expect(wake.held).toBe(false);
    doc.visibilityState = "visible";
    doc.dispatch("visibilitychange");
    await vi.waitFor(() => expect(lock.request).toHaveBeenCalledTimes(2));
    expect(wake.held).toBe(true);
  });

  it("releases a grant that arrives after the recording has stopped", async () => {
    const doc = fakeDocument();
    const lock = fakeWakeLock(doc);
    let grant!: (sentinel: typeof lock.sentinel) => void;
    lock.request.mockImplementationOnce(() => new Promise((resolve) => { grant = resolve; }));
    const wake = createScreenWake({ wakeLock: lock, doc });
    wake.acquire();
    wake.release();
    grant(lock.sentinel);
    await Promise.resolve();
    expect(wake.held).toBe(false);
    expect(lock.sentinel.release).toHaveBeenCalledOnce();
  });

  it("does not replace the new recording's lock with a late grant from the previous one", async () => {
    const doc = fakeDocument();
    const previous = fakeWakeLock(doc);
    const current = fakeWakeLock(doc);
    let grant!: (sentinel: typeof previous.sentinel) => void;
    current.request.mockImplementationOnce(() => new Promise((resolve) => { grant = resolve; }));
    const wake = createScreenWake({ wakeLock: current, doc });
    wake.acquire();
    wake.release();
    wake.acquire();
    await Promise.resolve();
    expect(wake.held).toBe(true);
    grant(previous.sentinel);
    await Promise.resolve();
    expect(previous.sentinel.release).toHaveBeenCalledOnce();
    expect(current.sentinel.release).not.toHaveBeenCalled();
    wake.release();
    expect(current.sentinel.release).toHaveBeenCalledOnce();
  });

  it("keeps only one lock when visibility requests another before a grant arrives", async () => {
    const doc = fakeDocument();
    const first = fakeWakeLock(doc);
    const second = fakeWakeLock(doc);
    let grant!: (sentinel: typeof first.sentinel) => void;
    second.request.mockImplementationOnce(() => new Promise((resolve) => { grant = resolve; }));
    const wake = createScreenWake({ wakeLock: second, doc });
    wake.acquire();
    doc.dispatch("visibilitychange");
    await Promise.resolve();
    expect(wake.held).toBe(true);
    grant(first.sentinel);
    await Promise.resolve();
    expect(first.sentinel.release).toHaveBeenCalledOnce();
    expect(second.sentinel.release).not.toHaveBeenCalled();
    wake.release();
    expect(second.sentinel.release).toHaveBeenCalledOnce();
  });

  it("keeps a newer lock when an old request rejects late", async () => {
    const doc = fakeDocument();
    const lock = fakeWakeLock(doc);
    let reject!: (error: Error) => void;
    lock.request.mockImplementationOnce(() => new Promise((_resolve, fail) => { reject = fail; }));
    const wake = createScreenWake({ wakeLock: lock, doc });
    wake.acquire();
    wake.release();
    wake.acquire();
    await Promise.resolve();
    reject(new Error("previous request rejected"));
    await Promise.resolve();
    expect(wake.held).toBe(true);
    wake.release();
    expect(lock.sentinel.release).toHaveBeenCalledOnce();
  });

  it("stops re-requesting once released", async () => {
    const doc = fakeDocument();
    const lock = fakeWakeLock(doc);
    const wake = createScreenWake({ wakeLock: lock, doc });
    wake.acquire();
    await vi.waitFor(() => expect(wake.held).toBe(true));
    wake.release();
    doc.visibilityState = "hidden";
    doc.dispatch("visibilitychange");
    doc.visibilityState = "visible";
    doc.dispatch("visibilitychange");
    expect(lock.request).toHaveBeenCalledOnce();
  });
});
