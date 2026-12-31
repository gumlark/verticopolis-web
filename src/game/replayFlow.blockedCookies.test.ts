import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { startRecordings, resetReplayForTest, type ReplayClient } from "../analyticsReplay";
import { followVisitAnswer, resetVisitForTest, sessionId } from "../analyticsSessionId";
import { followPrivacyAnswer, resetRecordingsFlowForTest } from "./replayFlow";

// The real flow, recording link and relay, on a page whose cookies are blocked:
// only the page itself knows the answer, so the recording must be stopped
// before the switch off is counted.
vi.mock("@vercel/speed-insights", () => ({ injectSpeedInsights: vi.fn() }));

const client: ReplayClient = {
  init: vi.fn(),
  register: vi.fn(),
  set_config: vi.fn(),
  startSessionRecording: vi.fn(),
  stopSessionRecording: vi.fn(),
  reset: vi.fn(),
  get_session_id: () => "rec-1",
};

describe("No thanks with cookies blocked", () => {
  const beacon = vi.fn((_path: string, _body: string) => true);
  const rows = () =>
    beacon.mock.calls.map(
      ([, body]) => JSON.parse(body) as { event: string; session: string; properties: Record<string, unknown> },
    );

  beforeEach(() => {
    sessionStorage.clear();
    resetVisitForTest();
    resetReplayForTest();
    resetRecordingsFlowForTest();
    beacon.mockClear();
    vi.spyOn(document, "cookie", "get").mockReturnValue("");
    vi.spyOn(document, "cookie", "set").mockImplementation(() => {});
    vi.stubGlobal("navigator", { sendBeacon: beacon, webdriver: false, userAgent: "" });
    window.location.href = "https://verticopolis.com/";
  });
  afterEach(() => {
    resetReplayForTest();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    window.location.href = "http://localhost:3000/";
  });

  it("counts the switch off under a new number with no recording id", async () => {
    followVisitAnswer("yes");
    await startRecordings(async () => client);
    const recorded = sessionId();
    followPrivacyAnswer("no");
    const off = rows().find((r) => r.properties.action === "recordings_switch")!;
    expect(off.properties.detail).toBe("off");
    expect(off.session).not.toBe(recorded);
    expect(off.properties).not.toHaveProperty("$session_id");
  });
});
