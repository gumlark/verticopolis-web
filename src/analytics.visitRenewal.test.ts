import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendToRelay } from "./analyticsRelay";
import { followVisitAnswer, resetVisitForTest } from "./analyticsSessionId";
import { gameplaySession, startGameplaySession, trackAppActionOnce } from "./analytics";
import { bindEngineBridge, drainEngineEvents, resetEngineBridge } from "./analyticsEngineBridge";
import { trackMenuPick } from "./analyticsMenus";

// What the session does when the visit number is replaced (the recordings
// answer changed): the old window is reported, and the new one starts from
// nothing. The
// relay is stubbed, so each row's order against the swap is what is asserted.
vi.mock("@vercel/speed-insights", () => ({ injectSpeedInsights: vi.fn() }));
vi.mock("./analyticsRelay", () => ({ sendToRelay: vi.fn() }));

const prod = "https://verticopolis.com/";
const localhost = "http://localhost:3000/";

/** Every payload the relay saw for one event, in order. */
function sent(name: string): Record<string, unknown>[] {
  return vi
    .mocked(sendToRelay)
    .mock.calls.filter(([n]) => n === name)
    .map(([, props]) => props as Record<string, unknown>);
}

/** An engine drain holding `queue`, bound as the game binds the live tower. */
function liveTower(queue: unknown[]) {
  const tower = {
    drainGameplayEvents: () => queue.splice(0) as never,
    gameplayEventsDropped: 0,
    gameplayEvents: { discardOnHandOff: false },
  };
  bindEngineBridge(() => tower);
  return tower;
}

const placed = { name: "facility_placed", payload: { kind: "office", floor: 4, count: 1 } };

/** Another window keeps an answer. The relay stub follows the cookie at each
 *  send, as the real transport does. */
function answeredElsewhere(answer: "yes" | "no" | ""): void {
  document.cookie = answer ? `vc-consent=${answer}; Path=/` : "vc-consent=; Max-Age=0; Path=/";
}

/** No thanks, then OK, as the page hears them. */
function declineThenAccept(): void {
  followVisitAnswer("no");
  followVisitAnswer("yes");
}

describe("the session when the visit number is replaced", () => {
  beforeEach(() => {
    sessionStorage.clear();
    resetVisitForTest();
    window.location.href = prod;
    gameplaySession.reset();
    resetEngineBridge();
    vi.mocked(sendToRelay)
      .mockReset()
      .mockImplementation(() => followVisitAnswer());
    vi.useFakeTimers();
    vi.setSystemTime(0);
    startGameplaySession();
    gameplaySession.begin();
  });
  afterEach(() => {
    answeredElsewhere("");
    vi.useRealTimers();
    window.location.href = localhost;
  });

  it("reports the old window at the change and counts only what follows in the new one", () => {
    gameplaySession.noteBuild("office", 4);
    gameplaySession.notePlaying();
    vi.setSystemTime(30_000);
    declineThenAccept();
    expect(sent("session_builds")).toEqual([{ builds: 1 }]);
    expect(sent("session_emergencies")).toHaveLength(1);
    expect(sent("session_end")).toEqual([{ seconds: 30, final: false }]);

    gameplaySession.noteBuild("lobby", 0);
    vi.setSystemTime(40_000);
    window.dispatchEvent(new Event("pagehide"));
    expect(sent("session_builds")).toEqual([{ builds: 1 }, { builds: 1 }]);
    expect(sent("session_end")[1]).toEqual({ seconds: 10, final: true });
  });

  it("does the same when an OK is taken back", () => {
    followVisitAnswer("yes");
    gameplaySession.noteBuild("office", 4);
    vi.setSystemTime(20_000);
    followVisitAnswer("no");
    expect(sent("session_builds")).toEqual([{ builds: 1 }]);
    expect(sent("session_end")).toEqual([{ seconds: 20, final: false }]);
    vi.setSystemTime(25_000);
    window.dispatchEvent(new Event("pagehide"));
    expect(sent("session_end")[1]).toEqual({ seconds: 5, final: true });
  });

  it("does not report the same tower's first build twice", () => {
    gameplaySession.noteBuild("office", 4);
    declineThenAccept();
    gameplaySession.noteBuild("office", 5);
    expect(sent("first_build")).toHaveLength(1);
  });

  it("does not repeat a first build that the closing report itself folded", () => {
    const queue: unknown[] = [placed];
    liveTower(queue);
    declineThenAccept();
    gameplaySession.noteBuild("office", 5);
    expect(sent("first_build")).toHaveLength(1);
  });

  it("folds the engine's events after another window's answer into the new window", () => {
    const queue: unknown[] = [];
    const tower = liveTower(queue);
    answeredElsewhere("no");
    gameplaySession.noteBuild("office", 4);
    answeredElsewhere("yes");
    queue.push(placed);
    drainEngineEvents(tower); // the frame loop's drain, ahead of any other report
    window.dispatchEvent(new Event("pagehide"));
    expect(sent("session_builds")).toEqual([{ builds: 1 }, { builds: 1 }]);
  });

  it("reports a tool once in the new visit when another window changed the answer", () => {
    answeredElsewhere("no");
    gameplaySession.noteToolUsed("lobby");
    answeredElsewhere("yes");
    gameplaySession.noteToolUsed("office");
    gameplaySession.noteToolUsed("office");
    expect(sent("tool_used")).toEqual([{ tool: "lobby" }, { tool: "office" }]);
  });

  it("opens the once-a-visit actions again for the new visit, once each", () => {
    answeredElsewhere("no");
    trackAppActionOnce("desk_shown", "desk");
    answeredElsewhere("yes");
    trackAppActionOnce("desk_shown", "desk");
    trackAppActionOnce("desk_shown", "desk");
    expect(sent("app_action")).toHaveLength(2);
  });

  it("puts a crash and its total in the same visit when another window changed the answer", () => {
    answeredElsewhere("no");
    gameplaySession.noteStar(2);
    answeredElsewhere("yes");
    gameplaySession.noteCrash({
      kind: "webgl_context_lost",
      repeat: false,
      recoveryFailed: false,
      saveFlushed: true,
      behindSplash: false,
      version: "1.0.0",
      star: 2,
      population: 10,
    });
    expect(sent("session_crashes")).toEqual([]);
    window.dispatchEvent(new Event("pagehide"));
    expect(sent("session_crashes")).toEqual([{ crashes: 1 }]);
  });

  it("starts the new visit's menu picks with none before them", () => {
    const pick = {
      menu: "file",
      item: "quick_save",
      via: "pointer",
      screen: "tower",
      browsed: 0,
      grayed: false,
    } as const;
    answeredElsewhere("no");
    trackMenuPick(pick);
    answeredElsewhere("yes");
    trackMenuPick(pick);
    trackMenuPick(pick);
    expect(sent("menu_pick").map((p) => p.after)).toEqual(["none", "none", "quick_save"]);
  });

  it("gives the funnel a new page life, so the two numbers share no id", () => {
    gameplaySession.noteStar(2);
    declineThenAccept();
    gameplaySession.noteStar(3);
    const [before, after] = sent("star_reached");
    expect(after.page_life).not.toBe(before.page_life);
  });

  it("takes another window's OK before it builds a row that names the page life", () => {
    gameplaySession.noteStar(2);
    followVisitAnswer("no");
    document.cookie = "vc-consent=yes; Path=/";
    try {
      gameplaySession.noteStar(3);
    } finally {
      document.cookie = "vc-consent=; Max-Age=0; Path=/";
    }
    const [before, after] = sent("star_reached");
    expect(after.page_life).not.toBe(before.page_life);
  });
});
