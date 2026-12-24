class MockBroadcastChannel {
    static instances: MockBroadcastChannel[] = [];

    readonly name: string;
    onmessage: ((message: { data: unknown }) => void) | null = null;
    closed = false;
    readonly posted: unknown[] = [];

    constructor(name: string) {
        this.name = name;
        MockBroadcastChannel.instances.push(this);
    }

    postMessage(data: unknown) {
        this.posted.push(data);
        queueMicrotask(() => {
            MockBroadcastChannel.instances.forEach((instance) => {
                if (instance !== this && !instance.closed) {
                    instance.onmessage?.({ data });
                }
            });
        });
    }

    close() {
        this.closed = true;
    }
}

function installChannel() {
    MockBroadcastChannel.instances = [];
    vi.stubGlobal("BroadcastChannel", MockBroadcastChannel);
}

function removeChannel() {
    MockBroadcastChannel.instances = [];
    vi.stubGlobal("BroadcastChannel", undefined);
}

function eventFrom(posted: unknown, overrides: Record<string, unknown> = {}) {
    return { ...(posted as Record<string, unknown>), ...overrides };
}

afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
    vi.resetModules();
});

describe("cross-tab session events", () => {
    it("A3 | publishes opaque lifecycle metadata through BroadcastChannel", async () => {
        installChannel();
        const { subscribeSessionEvents, beginSession } = await import("@/lib/session-events");
        const unsubscribe = subscribeSessionEvents(vi.fn());
        const sessionId = beginSession("signed-in");
        const channel = MockBroadcastChannel.instances[0]!;
        const posted = channel.posted[0] as Record<string, unknown>;

        expect(channel.name).toBe("nepay-session-events");
        expect(posted).toMatchObject({
            type: "signed-in",
            sessionId,
            sourceId: expect.any(String),
            eventId: expect.any(String),
        });
        const serialized = JSON.stringify(posted);
        for (const forbidden of ["token", "refresh", "cookie", "email", "userId", "user-A"]) {
            expect(serialized.toLowerCase()).not.toContain(forbidden.toLowerCase());
        }
        expect(localStorage.getItem("nepay-session-id")).toBe(sessionId);
        expect(localStorage.length).toBe(1);

        unsubscribe();
    });

    it("A3 | duplicate events are delivered only once", async () => {
        installChannel();
        const { subscribeSessionEvents, beginSession } = await import("@/lib/session-events");
        const listener = vi.fn();
        const unsubscribe = subscribeSessionEvents(listener);
        beginSession("signed-in");
        listener.mockClear();

        const posted = MockBroadcastChannel.instances[0]!.posted[0];
        const remoteEvent = eventFrom(posted, { sourceId: "other-tab", eventId: "remote-event-1" });
        const channel = MockBroadcastChannel.instances[0]!;
        channel.onmessage?.({ data: remoteEvent });
        channel.onmessage?.({ data: remoteEvent });

        expect(listener).toHaveBeenCalledTimes(1);
        unsubscribe();
    });

    it("B1 | invalidation is authoritative across tabs", async () => {
        installChannel();
        const firstTab = await import("@/lib/session-events");
        firstTab.subscribeSessionEvents(vi.fn());
        const sessionId = firstTab.beginSession("signed-in");
        const posted = MockBroadcastChannel.instances[0]!.posted[0];

        vi.resetModules();
        const secondTab = await import("@/lib/session-events");
        const listener = vi.fn();
        const unsubscribe = secondTab.subscribeSessionEvents(listener);
        expect(secondTab.getCurrentSessionId()).toBe(sessionId);

        secondTab.subscribeSessionEvents(listener);
        MockBroadcastChannel.instances[1]!.onmessage?.({
            data: eventFrom(posted, { sourceId: "other-tab", type: "session-invalidated" }),
        });

        expect(listener).toHaveBeenCalledWith(
            expect.objectContaining({ type: "session-invalidated", sessionId }),
        );
        expect(secondTab.isSessionEnded(sessionId)).toBe(true);
        unsubscribe();
    });

    it("B1 | stale establishment events cannot restore an ended lineage", async () => {
        installChannel();
        const { subscribeSessionEvents, beginSession, endSession, getCurrentSessionId } = await import("@/lib/session-events");
        const listener = vi.fn();
        const unsubscribe = subscribeSessionEvents(listener);
        const endedSessionId = beginSession("signed-in");
        endSession("signed-out");
        const freshSessionId = getCurrentSessionId();
        listener.mockClear();

        const channel = MockBroadcastChannel.instances[0]!;
        channel.onmessage?.({
            data: {
                eventId: "stale-establishment",
                sourceId: "other-tab",
                type: "signed-in",
                sessionId: endedSessionId,
            },
        });
        channel.onmessage?.({
            data: {
                eventId: "unrelated-end",
                sourceId: "other-tab",
                type: "signed-out",
                sessionId: "never-seen-session",
            },
        });

        expect(listener).not.toHaveBeenCalled();
        expect(getCurrentSessionId()).toBe(freshSessionId);
        unsubscribe();
    });

    it("A3 | missing BroadcastChannel degrades to same-tab delivery", async () => {
        removeChannel();
        const { subscribeSessionEvents, beginSession, endSession, getCurrentSessionId } = await import("@/lib/session-events");
        const listener = vi.fn();
        const unsubscribe = subscribeSessionEvents(listener);
        const sessionId = beginSession("signed-in");
        endSession("signed-out");
        const freshSessionId = getCurrentSessionId();

        expect(listener).toHaveBeenCalledWith(expect.objectContaining({ type: "signed-in", sessionId }));
        expect(listener).toHaveBeenCalledWith(expect.objectContaining({ type: "signed-out", sessionId }));
        expect(getCurrentSessionId()).toBe(freshSessionId);
        expect(MockBroadcastChannel.instances).toHaveLength(0);
        unsubscribe();
    });
});
