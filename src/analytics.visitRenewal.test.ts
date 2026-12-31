import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sendToRelay } from "./analyticsRelay";
import { followVisitAnswer, resetVisitForTest } from "./analyticsSessionId";
import { gameplaySession, startGameplaySession } from "./analytics";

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
    vi.mocked(sendToRelay).mockReset();
    vi.useFakeTimers();
    vi.setSystemTime(0);
    startGameplaySession();
    gameplaySession.begin();
  });
  afterEach(() => {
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
