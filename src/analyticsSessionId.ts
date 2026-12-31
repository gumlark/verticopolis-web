import { consentAnswer, type ConsentAnswer } from "@verticopolis/components/consent/answer";

/**
 * The visit number every count carries (the relay sends it as `session`): a
 * random id per tab, kept in `sessionStorage` so a reload continues it, and
 * gone when the tab closes.
 *
 * One thing replaces it inside a tab: the recordings answer changing between
 * OK and No thanks, either way round. A recording goes with an OK, so what is
 * counted under No thanks must not share its number
 * ({@link followVisitAnswer}). A first answer keeps the number.
 */

/** The `sessionStorage` key the per-session id rides. `sessionStorage` (NOT
 *  `localStorage`) is deliberate: it survives a reload WITHIN a tab, so an
 *  app-initiated resume reload (an "Update now" reload, a WebGL-context-recovery
 *  reload) or a manual refresh keeps one continuous play session as ONE analytics
 *  session, instead of minting a new id each reload and fragmenting it. It is
 *  cleared when the tab closes, so a genuinely new tab starts a fresh session and
 *  nothing links a visitor across sessions or devices. The one edge: browser
 *  "Duplicate Tab" (and same-tab session-restore) copies `sessionStorage`, so a
 *  duplicated tab briefly continues the same id, on the same device and browsing
 *  lineage. That is rare and privacy-benign: still no cookie, no `localStorage`
 *  id, and no cross-device or persisted-across-sessions identity, so the
 *  cookieless, consent-banner-free posture holds. */
const SESSION_KEY = "vc-analytics-session";

/** `sessionStorage` notes beside the id: the answer (`yes` or `no`) the
 *  current id has been counted under, and whether this tab's id has replaced
 *  an earlier one (`1`). They live and die with the id, and are never sent. */
const ANSWER_KEY = "vc-analytics-answer";
const RENEWED_KEY = "vc-analytics-renewed";

/** In-memory memo of the per-session id for this page's life; seeded from
 *  `sessionStorage` on first use so a reload continues the same session. */
let session: string | undefined;

/** A best-effort id for a context without a secure `crypto.randomUUID` (plain
 *  HTTP, an older WebView). Correlation degrades to a
 *  lower-entropy id rather than the module throwing. */
function fallbackId(): string {
  return `s-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

function mintId(): string {
  try {
    return typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : fallbackId();
  } catch {
    return fallbackId();
  }
}

/** The value persisted for this tab, or undefined when absent or storage is
 *  unavailable. Wrapped: `sessionStorage.getItem` throws in some privacy modes,
 *  and a throw must degrade to memory alone, never break the send path. */
function readStored(key: string): string | undefined {
  try {
    const stored = typeof sessionStorage !== "undefined" ? sessionStorage.getItem(key) : null;
    return typeof stored === "string" && stored.length > 0 ? stored : undefined;
  } catch {
    return undefined;
  }
}

/** Best-effort persist. A throw (private mode, disabled storage) is swallowed:
 *  the value still works in memory for this page, it just won't survive a
 *  reload. */
function store(key: string, value: string | null): void {
  try {
    if (typeof sessionStorage === "undefined") return;
    if (value === null) sessionStorage.removeItem(key);
    else sessionStorage.setItem(key, value);
  } catch {
    /* private mode / disabled storage: degrade to in-memory only */
  }
}

/**
 * The per-session id, created on first use and memoized. Resolution order:
 * in-memory memo, then the value persisted for this tab (so a reload continues
 * the same session), then a freshly minted id that is persisted for the tab.
 * Everything runs INSIDE the never-throw send path, not at module load:
 * `crypto.randomUUID` is secure-context-only, so evaluating it eagerly at import
 * could throw and crash boot before any host gate runs. An absent or throwing
 * `randomUUID`, or unavailable storage, falls back instead.
 */
export function sessionId(): string {
  if (session !== undefined) return session;
  session = readStored(SESSION_KEY);
  if (session === undefined) {
    session = mintId();
    store(SESSION_KEY, session);
  }
  return session;
}

/** The two notes' memos for this page; storage is read once, and the memo
 *  holds them where storage is blocked. */
const notes = new Map<string, string | undefined>();

function noted(key: string): string | undefined {
  if (!notes.has(key)) notes.set(key, readStored(key));
  return notes.get(key);
}

function note(key: string, value: string): void {
  if (noted(key) === value) return;
  notes.set(key, value);
  store(key, value);
}

/** Runs a renewal with whatever has to happen on each side of the new id:
 *  `swap` replaces it. Bound at boot by `analytics.ts`, so the session can
 *  report its old window first; this module never imports the session. */
export type VisitRenewal = (swap: () => void) => void;

const swapOnly: VisitRenewal = (swap) => swap();
let aroundRenewal = swapOnly;
let renewing = false;

/** Bind the renewal's surroundings; none restores the bare swap. */
export function setVisitRenewal(around: VisitRenewal = swapOnly): void {
  aroundRenewal = around;
}

/** Whether a renewal is under way: what is sent now is the old window's. */
export function renewingVisit(): boolean {
  return renewing;
}

/** Whether this tab's number has replaced an earlier one. */
export function visitRenewed(): boolean {
  return noted(RENEWED_KEY) === "1";
}

/** Replace the id. Surroundings that throw still get it replaced. */
function renewVisit(): void {
  let swapped = false;
  const swap = () => {
    swapped = true;
    session = mintId();
    store(SESSION_KEY, session);
    note(RENEWED_KEY, "1");
  };
  renewing = true;
  try {
    aroundRenewal(swap);
  } catch {
    /* the old window's last reports are best-effort */
  } finally {
    if (!swapped) swap();
    renewing = false;
  }
}

/**
 * Keep the visit number in step with the recordings answer: note the answer it
 * is counted under, and replace it when that changes. It runs before anything
 * that carries or fills a number is composed, and before a once-a-visit latch
 * is read or set, so an answer given in another
 * window, or before a reload, is followed too. No answer (never asked, or
 * cookies blocked) changes nothing; a page whose cookies are blocked passes
 * its own answer.
 * Cost: a cookie read per call; a renewal once per changed answer.
 */
export function followVisitAnswer(answer: ConsentAnswer | null = consentAnswer()): void {
  if (renewing || answer === null) return;
  const under = noted(ANSWER_KEY);
  if (under !== undefined && under !== answer) renewVisit();
  note(ANSWER_KEY, answer);
}

/** Forget the page's memos (tests only). */
export function resetVisitForTest(): void {
  session = undefined;
  notes.clear();
  aroundRenewal = swapOnly;
}
