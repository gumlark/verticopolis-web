import { followVisitAnswer, renewingVisit, sessionId, visitRenewed } from "./analyticsSessionId";
import { countProperties } from "./countRules";
import type { EventProps } from "./analyticsAdapter";

/**
 * Cookieless client transport for the same-origin PostHog relay (spec CAP-2, S3).
 * It posts typed events to our own `/api/ingest` (the S2 function forwards them
 * to PostHog with the project key server-side), so neither `posthog-js` nor the
 * project key ships in the client. Sending prefers `navigator.sendBeacon` (it
 * survives page-hide, which matters for `session_end`) and falls back to `fetch`
 * with `keepalive`. Best-effort and never-throw; since the D-1 cutover this is
 * the only custom-event transport (the dual-write window is closed).
 *
 * Within-session correlation comes from the per-tab visit number
 * (`analyticsSessionId.ts`): every event from one continuous play session
 * shares it, instead of a new id per reload fragmenting the session. It is not
 * a cookie or a `localStorage` identifier, so this stays the cookieless posture
 * that keeps the game consent-banner-free.
 */

/** The same-origin relay path. No key, no cookie, no third-party domain. */
const INGEST_PATH = "/api/ingest";

/** The body shape the relay expects (matches `IngestBody` on the server side).
 *  `properties` is widened to arbitrary JSON here (not just the primitive
 *  `EventProps` the gameplay vocabulary uses) so the error path can carry the
 *  nested `$exception_list` PostHog Error Tracking expects; the server accepts
 *  any plain-object `properties` and spreads it through untouched. */
interface RelayBody {
  event: string;
  properties: Record<string, unknown>;
  session: string;
  ts: string;
}

/** Extra properties every event carries while a play recording runs (its
 *  `$session_id`, so PostHog lines the counts up with the recording). */
export type RelayLink = () => Record<string, string> | null;

let relayLink: RelayLink | null = null;

/** Set or clear the recording link (`analyticsReplay.ts`). */
export function setRelayLink(link: RelayLink | null): void {
  relayLink = link;
}

/** The link's properties now, or null. A link that throws adds nothing. */
function readLink(): Record<string, string> | null {
  if (!relayLink) return null;
  try {
    return relayLink();
  } catch {
    return null;
  }
}

/**
 * Post one event to the relay. Best-effort and never-throw: a serialization
 * failure or a transport hiccup drops the event silently rather than surfacing to
 * the caller (the host gate and the game loop live upstream in `analytics.ts` and
 * `analyticsErrors.ts`). Shared by the typed gameplay path ({@link sendToRelay})
 * and the error path ({@link sendException}).
 */
function postToRelay(event: string, properties: Record<string, unknown>): void {
  let body: string;
  try {
    followVisitAnswer();
    // What a renewal's old window reports never carries the new recording.
    const linked = renewingVisit() ? null : readLink();
    const sent = { ...properties };
    // The tab's first number already counted the device's day and week.
    if (visitRenewed()) {
      if ("new_day" in sent) sent.new_day = false;
      if ("new_week" in sent) sent.new_week = false;
    }
    const payload: RelayBody = {
      event,
      properties: { ...sent, ...linked, ...countProperties() },
      session: sessionId(),
      ts: new Date().toISOString(),
    };
    body = JSON.stringify(payload);
  } catch {
    return; // an unserializable payload is dropped, never thrown
  }
  try {
    // Prefer sendBeacon (survives page-hide). It returns false when the user
    // agent cannot queue the payload (buffer full); fall through to fetch then.
    if (typeof navigator !== "undefined" && typeof navigator.sendBeacon === "function") {
      try {
        if (navigator.sendBeacon(INGEST_PATH, body)) return;
      } catch {
        // A page served over a scheme other than http(s) has no beacons
        // (the browser throws); fetch still reaches its host.
      }
    }
    // The returned promise is caught so a rejected fetch (offline, DNS) cannot
    // become an unhandled rejection: the whole path stays best-effort.
    // `keepalive` lets the request outlive a page-hide, matching sendBeacon.
    void fetch(INGEST_PATH, { method: "POST", body, keepalive: true }).catch(() => {});
  } catch {
    /* best-effort telemetry; never block the caller */
  }
}

/**
 * Post one typed gameplay event to the relay. The primitive-only `EventProps`
 * keeps the typed vocabulary honest at the call site; the transport itself does
 * not care about the shape.
 */
export function sendToRelay(event: string, props: EventProps): void {
  postToRelay(event, props);
}

/**
 * Post a `$exception` event for cookieless error tracking (see
 * `analyticsErrors.ts`). Kept off the adapter seam by design: `$exception` is a
 * PostHog Error Tracking event with a nested `$exception_list` that only the
 * relay understands, so it goes straight through here.
 * Same never-throw transport, same per-tab session id as every other event, so an
 * error report correlates with the play session it came from.
 */
export function sendException(properties: Record<string, unknown>): void {
  postToRelay("$exception", properties);
}
