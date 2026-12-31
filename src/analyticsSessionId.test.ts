import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** A fresh page: new module memos, the tab's `sessionStorage` kept. */
async function load() {
  vi.resetModules();
  const relay = await import("./analyticsRelay");
  const visit = await import("./analyticsSessionId");
  const { pageLifeId } = await import("./analyticsEngineStatus");
  return { ...relay, ...visit, pageLifeId };
}

const beacon = vi.fn((_path: string, _body?: BodyInit) => true);

/** Every body sent, oldest first. */
function sent(): { event: string; properties: Record<string, unknown>; session: string }[] {
  return beacon.mock.calls.map(([, body]) => JSON.parse(String(body)));
}

function answer(word: "yes" | "no" | null): void {
  document.cookie = word ? `vc-consent=${word}; Path=/` : "vc-consent=; Max-Age=0; Path=/";
}

describe("the visit number across a changed answer", () => {
  beforeEach(() => {
    sessionStorage.clear();
    beacon.mockClear();
    vi.stubGlobal("navigator", { sendBeacon: beacon });
  });
  afterEach(() => {
    answer(null);
    vi.unstubAllGlobals();
  });

  it("carries on through a first OK", async () => {
    const page = await load();
    page.sendToRelay("boot", {});
    answer("yes");
    page.followVisitAnswer("yes");
    page.sendToRelay("tool_used", { tool: "office" });
    const [before, after] = sent();
    expect(after.session).toBe(before.session);
  });

  it("gives the page life a new id too, before the game session has started", async () => {
    // Boot's engine rows name the page life while the engine is still loading.
    answer("no");
    const page = await load();
    const before = page.pageLifeId();
    expect(page.pageLifeId()).toBe(before);
    answer("yes");
    expect(page.pageLifeId()).not.toBe(before);
  });

  it("carries on through a first No thanks", async () => {
    const page = await load();
    page.sendToRelay("boot", {});
    answer("no");
    page.sendToRelay("tool_used", { tool: "office" });
    page.sendToRelay("tool_used", { tool: "lobby" });
    expect(new Set(sent().map((body) => body.session)).size).toBe(1);
  });

  it("is replaced when an OK is taken back, so No thanks never shares the recording's number", async () => {
    const page = await load();
    answer("yes");
    page.setRelayLink(() => ({ $session_id: "rec-1" }));
    page.sendToRelay("boot", { new_day: true, new_week: true });
    answer("no");
    page.sendToRelay("tool_used", { tool: "office" });
    const [recorded, declined] = sent();
    expect(recorded.properties.$session_id).toBe("rec-1");
    expect(declined.session).not.toBe(recorded.session);
  });

  it("is replaced after a reload that follows No thanks in another window", async () => {
    answer("yes");
    (await load()).sendToRelay("boot", {});
    answer("no");
    (await load()).sendToRelay("boot", {});
    const [recorded, after] = sent();
    expect(after.session).not.toBe(recorded.session);
  });

  it("is replaced each time the answer changes back", async () => {
    const page = await load();
    for (const word of ["no", "yes", "no", "yes"] as const) {
      answer(word);
      page.sendToRelay("tool_used", { tool: word });
    }
    expect(new Set(sent().map((body) => body.session)).size).toBe(4);
  });

  it("is replaced by an OK that follows No thanks, and the recording joins only the new one", async () => {
    const page = await load();
    page.setRelayLink(() => ({ $session_id: "rec-1" }));
    answer("no");
    page.sendToRelay("boot", {});
    page.setRelayLink(null);
    answer("yes");
    page.followVisitAnswer();
    page.setRelayLink(() => ({ $session_id: "rec-2" }));
    page.sendToRelay("tool_used", { tool: "office" });
    page.sendToRelay("tool_used", { tool: "lobby" });
    const [declined, first, second] = sent();
    expect(first.session).not.toBe(declined.session);
    expect(second.session).toBe(first.session);
    expect(first.properties.$session_id).toBe("rec-2");
    expect(sessionStorage.getItem("vc-analytics-session")).toBe(first.session);
  });

  it("is replaced for an OK given in another window before this one's next count", async () => {
    const page = await load();
    answer("no");
    page.sendToRelay("boot", {});
    answer("yes");
    page.sendToRelay("tool_used", { tool: "office" });
    const [declined, after] = sent();
    expect(after.session).not.toBe(declined.session);
  });

  it("is replaced after a reload that follows another window's OK", async () => {
    answer("no");
    (await load()).sendToRelay("boot", {});
    answer("yes");
    const reloaded = await load();
    reloaded.sendToRelay("boot", {});
    const [declined, after] = sent();
    expect(after.session).not.toBe(declined.session);
  });

  it("is replaced for a page that passes its own answer because cookies are blocked", async () => {
    const page = await load();
    page.sendToRelay("boot", {});
    page.followVisitAnswer("no");
    page.followVisitAnswer("yes");
    page.sendToRelay("tool_used", { tool: "office" });
    const [before, after] = sent();
    expect(after.session).not.toBe(before.session);
  });

  it("never claims a new day or week a second time, a reload included", async () => {
    answer("no");
    const page = await load();
    page.sendToRelay("boot", { new_day: true, new_week: true, returning: false });
    answer("yes");
    page.sendToRelay("tool_used", { new_day: true, new_week: true });
    (await load()).sendToRelay("boot", { new_day: true, new_week: true, returning: false });
    const [first, renewed, reloaded] = sent();
    expect(first.properties).toMatchObject({ new_day: true, new_week: true });
    expect(renewed.properties).toMatchObject({ new_day: false, new_week: false });
    expect(reloaded.properties).toMatchObject({ new_day: false, new_week: false, returning: false });
    expect(reloaded.session).toBe(renewed.session);
  });

  it("sends the old window's reports under the old number with no recording id", async () => {
    const page = await load();
    answer("no");
    page.sendToRelay("boot", {});
    page.setVisitRenewal((swap) => {
      page.sendToRelay("session_end", { seconds: 5, final: false });
      swap();
    });
    answer("yes");
    page.setRelayLink(() => ({ $session_id: "rec-9" }));
    page.sendToRelay("tool_used", { tool: "office" });
    const [declined, closing, after] = sent();
    expect(closing).toMatchObject({ event: "session_end", session: declined.session });
    expect(closing.properties).not.toHaveProperty("$session_id");
    expect(after.session).not.toBe(declined.session);
    expect(after.properties.$session_id).toBe("rec-9");
  });

  it("is still replaced when reporting the old window throws", async () => {
    const page = await load();
    answer("no");
    page.sendToRelay("boot", {});
    page.setVisitRenewal(() => {
      throw new Error("report failed");
    });
    answer("yes");
    page.sendToRelay("tool_used", { tool: "office" });
    const [declined, after] = sent();
    expect(after.session).not.toBe(declined.session);
  });
});
