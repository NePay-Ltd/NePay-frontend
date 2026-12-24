/**
 * Cross-tab session lifecycle notifications.
 *
 * Security rules:
 * - Only opaque, non-sensitive lifecycle metadata crosses this channel.
 * - No access token, refresh token, cookie, user id or email is ever sent.
 * - An event never installs credentials. It only tells another tab that it
 *   must drop stale local state and revalidate with the backend.
 *
 * Invalidation is authoritative without relying on a fabricated global clock:
 * every authenticated session has an opaque id. Ending a session records that
 * id as ended, so a delayed "established" event for the same lineage is
 * ignored. A stale ended event for a lineage this tab no longer considers
 * current is also ignored, so it cannot tear down a newer session.
 */

export type SessionEventType =
    | "signed-in"
    | "account-changed"
    | "signed-out"
    | "session-invalidated";

export interface SessionEvent {
    eventId: string;
    sourceId: string;
    type: SessionEventType;
    /** Opaque session-lineage id. Never a credential or an identity value. */
    sessionId: string;
    /** Previous lineage replaced by this one, when applicable. */
    supersedes?: string;
}

type SessionListener = (event: SessionEvent) => void;

const CHANNEL_NAME = "nepay-session-events";
const SESSION_ID_KEY = "nepay-session-id";
const MAX_SEEN_EVENTS = 128;
const MAX_ENDED_SESSIONS = 64;

const listeners = new Set<SessionListener>();
const seenEventIds = new Set<string>();
const endedSessionIds = new Set<string>();

const tabId = randomId();
let memorySessionId: string | null = null;
let channel: BroadcastChannel | null = null;

function randomId(): string {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
        return crypto.randomUUID();
    }
    // Fallback is for uniqueness only, never for ordering.
    return `sid-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

/**
 * The opaque session id is persisted so a reloaded tab still recognises the
 * lineage that other tabs will invalidate. It is not a credential and grants
 * no access to anything; only the backend-issued tokens do.
 */
export function getCurrentSessionId(): string {
    if (memorySessionId) return memorySessionId;
    try {
        const stored = localStorage.getItem(SESSION_ID_KEY);
        if (stored) {
            memorySessionId = stored;
            return stored;
        }
    } catch {
        /* storage may be blocked; the in-memory lineage still works */
    }
    memorySessionId = randomId();
    try {
        localStorage.setItem(SESSION_ID_KEY, memorySessionId);
    } catch {
        /* storage may be blocked; the in-memory lineage still works */
    }
    return memorySessionId;
}

function setCurrentSessionId(id: string): void {
    memorySessionId = id;
    try {
        localStorage.setItem(SESSION_ID_KEY, id);
    } catch {
        /* storage may be blocked; the in-memory lineage still works */
    }
}

export function getSessionTabId(): string {
    return tabId;
}

export function isSessionEnded(sessionId: string | undefined): boolean {
    return !!sessionId && endedSessionIds.has(sessionId);
}

function rememberEnded(sessionId: string | undefined): void {
    if (!sessionId) return;
    endedSessionIds.add(sessionId);
    while (endedSessionIds.size > MAX_ENDED_SESSIONS) {
        const oldest = endedSessionIds.values().next().value;
        if (!oldest) break;
        endedSessionIds.delete(oldest);
    }
}

function rememberEvent(eventId: string): boolean {
    if (seenEventIds.has(eventId)) return false;
    seenEventIds.add(eventId);
    while (seenEventIds.size > MAX_SEEN_EVENTS) {
        const oldest = seenEventIds.values().next().value;
        if (!oldest) break;
        seenEventIds.delete(oldest);
    }
    return true;
}

function isEndedEvent(type: SessionEventType): boolean {
    return type === "signed-out" || type === "session-invalidated";
}

function isLifecycleEvent(value: unknown): value is SessionEvent {
    if (!value || typeof value !== "object") return false;
    const event = value as Record<string, unknown>;
    return typeof event.eventId === "string"
        && typeof event.sourceId === "string"
        && typeof event.sessionId === "string"
        && (event.type === "signed-in"
            || event.type === "account-changed"
            || event.type === "signed-out"
            || event.type === "session-invalidated");
}

function deliver(event: SessionEvent, fromLocal = false): void {
    if (isEndedEvent(event.type)) {
        const isCurrent = event.sessionId === getCurrentSessionId();
        if (isCurrent) {
            rememberEnded(event.sessionId);
            setCurrentSessionId(randomId());
        } else if (!(fromLocal && isSessionEnded(event.sessionId))) {
            // An ended event for an unrelated/older lineage must not tear down
            // a newer session in this tab. Only the local emitter's own event
            // is delivered after its state change has already been applied.
            return;
        }
    } else {
        if (isSessionEnded(event.sessionId)) return;
        const previous = getCurrentSessionId();
        if (previous !== event.sessionId) rememberEnded(previous);
        rememberEnded(event.supersedes);
        if (previous !== event.sessionId) setCurrentSessionId(event.sessionId);
    }

    listeners.forEach((listener) => {
        try {
            listener(event);
        } catch {
            // One broken consumer must not stop other tabs' state from settling.
        }
    });
}

function handleIncoming(value: unknown): void {
    if (!isLifecycleEvent(value)) return;
    if (value.sourceId === tabId) return;
    if (!rememberEvent(value.eventId)) return;
    deliver(value, false);
}

function ensureChannel(): BroadcastChannel | null {
    if (channel) return channel;
    if (typeof BroadcastChannel === "undefined") return null;
    try {
        channel = new BroadcastChannel(CHANNEL_NAME);
        channel.onmessage = (message: MessageEvent<unknown>) => handleIncoming(message.data);
        return channel;
    } catch {
        channel = null;
        return null;
    }
}

function emit(type: SessionEventType, sessionId: string, supersedes?: string): SessionEvent {
    const event: SessionEvent = {
        eventId: randomId(),
        sourceId: tabId,
        type,
        sessionId,
        ...(supersedes ? { supersedes } : {}),
    };
    rememberEvent(event.eventId);

    // Local listeners are synchronous and do not require BroadcastChannel.
    deliver(event, true);

    try {
        ensureChannel()?.postMessage(event);
    } catch {
        /* channel may be unavailable or closed; local state is already updated */
    }
    return event;
}

/** Starts a new authenticated lineage and tells other tabs to drop the old one. */
export function beginSession(type: "signed-in" | "account-changed" = "signed-in"): string {
    const previous = getCurrentSessionId();
    const next = randomId();
    rememberEnded(previous);
    setCurrentSessionId(next);
    emit(type, next, previous);
    return next;
}

/** Ends the current lineage. This is authoritative for every tab that knows it. */
export function endSession(type: "signed-out" | "session-invalidated"): string {
    const endedId = getCurrentSessionId();
    rememberEnded(endedId);
    setCurrentSessionId(randomId());
    emit(type, endedId);
    return endedId;
}

export function subscribeSessionEvents(listener: SessionListener): () => void {
    listeners.add(listener);
    ensureChannel();
    return () => {
        listeners.delete(listener);
        if (listeners.size === 0 && channel) {
            try {
                channel.close();
            } catch {
                /* close is best effort */
            }
            channel = null;
        }
    };
}
