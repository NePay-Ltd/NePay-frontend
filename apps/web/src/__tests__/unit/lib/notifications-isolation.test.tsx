import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import {
    useMarkAllRead,
    useNotifications,
    useUnreadNotificationCount,
} from "@/lib/queries/notifications";

const mocks = vi.hoisted(() => ({
    apiGet: vi.fn(),
    toastError: vi.fn(),
    authState: { userId: "user-A" as string | null, isLoading: false },
}));

vi.mock("@/lib/api-client", () => ({
    apiClient: { get: mocks.apiGet },
}));

vi.mock("@/lib/auth-context", () => ({
    useAuth: () => ({
        user: mocks.authState.userId ? { id: mocks.authState.userId } : null,
        isLoading: mocks.authState.isLoading,
    }),
}));

vi.mock("sonner", () => ({
    toast: { error: mocks.toastError },
}));

function entry(id: string, index: number) {
    return {
        id,
        type: "DEPOSIT",
        amount: "1000.00",
        description: "Test deposit",
        status: "success",
        direction: "CREDIT",
        createdAt: new Date(Date.UTC(2026, 0, 1) - index * 86_400_000).toISOString(),
    };
}

function ledgerResponse(limit: number) {
    const size = limit;
    return {
        data: {
            data: {
                items: Array.from({ length: size }, (_, index) => entry(`entry-${index + 1}`, index)),
                page: 1,
                pages: 1,
                total: size,
                limit: size,
            },
        },
    };
}

type Hooks = {
    list: ReturnType<typeof useNotifications>;
    count: ReturnType<typeof useUnreadNotificationCount>;
    markAll: ReturnType<typeof useMarkAllRead>;
};

let hooks: Hooks;

function Probe() {
    hooks = {
        list: useNotifications(),
        count: useUnreadNotificationCount(),
        markAll: useMarkAllRead(),
    };
    return null;
}

let container: HTMLDivElement;
let root: Root | undefined;
let queryClient: QueryClient;

async function flush() {
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

async function renderProbe() {
    root = createRoot(container);
    await act(async () => {
        root!.render(
            <QueryClientProvider client={queryClient}>
                <Probe />
            </QueryClientProvider>,
        );
    });
    await flush();
}

async function unmountProbe() {
    if (root) {
        await act(async () => {
            root!.unmount();
        });
    }
    root = undefined;
}

beforeEach(() => {
    vi.resetAllMocks();
    vi.restoreAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    mocks.authState.userId = "user-A";
    mocks.authState.isLoading = false;
    mocks.apiGet.mockImplementation((url: string) =>
        Promise.resolve(ledgerResponse(url.includes("limit=100") ? 100 : 20)),
    );
    container = document.createElement("div");
    document.body.appendChild(container);
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
    await unmountProbe();
    container?.remove();
});

describe("notification isolation and Mark All as Read", () => {
    it("N1 | marks the whole badge window, not just the loaded 20 rows", async () => {
        // Existing account, nothing marked yet: badge is genuinely 100.
        localStorage.setItem("nepay-read-notifs:user-A", JSON.stringify([]));

        await renderProbe();
        expect(hooks.count.data).toBe(100);
        expect(hooks.list.data?.pages[0].items.some((item) => !item.read)).toBe(true);

        await act(async () => {
            await hooks.markAll.mutateAsync();
        });
        await flush();

        const stored = JSON.parse(localStorage.getItem("nepay-read-notifs:user-A") ?? "null");
        expect(stored.ids).toContain("entry-100");
        expect(stored.readBefore).not.toBeNull();
        expect(hooks.count.data).toBe(0);
        expect(hooks.list.data?.pages[0].items.every((item) => item.read)).toBe(true);
    });

    it("N2 | a failed read-state write rolls the optimistic UI back and reports the failure", async () => {
        localStorage.setItem("nepay-read-notifs:user-A", JSON.stringify([]));
        await renderProbe();
        expect(hooks.count.data).toBe(100);

        const originalSetItem = Storage.prototype.setItem;
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
            if (key.startsWith("nepay-read-notifs")) throw new Error("storage blocked");
            return originalSetItem.call(this, key, value);
        });

        await act(async () => {
            await hooks.markAll.mutateAsync().catch(() => undefined);
        });
        await flush();

        expect(mocks.toastError).toHaveBeenCalled();
        expect(localStorage.getItem("nepay-read-notifs:user-A")).toBe(JSON.stringify([]));
        expect(hooks.count.data).toBe(100);
    });

    it("N3 | malformed stored read state fails safely and is replaced on the next write", async () => {
        localStorage.setItem("nepay-read-notifs:user-A", JSON.stringify({ ids: "not-an-array", readBefore: 42 }));

        await renderProbe();
        expect(hooks.count.data).toBe(100);

        await act(async () => {
            await hooks.markAll.mutateAsync();
        });
        await flush();

        const stored = JSON.parse(localStorage.getItem("nepay-read-notifs:user-A") ?? "null");
        expect(Array.isArray(stored.ids)).toBe(true);
        expect(stored.ids).toContain("entry-100");
        expect(typeof stored.readBefore).toBe("string");
    });

    it("N4 | read state and cached counts never cross accounts", async () => {
        const allIds = Array.from({ length: 100 }, (_, index) => `entry-${index + 1}`);
        localStorage.setItem("nepay-read-notifs:user-A", JSON.stringify(allIds));
        localStorage.setItem("nepay-read-notifs:user-B", JSON.stringify([]));

        await renderProbe();
        expect(hooks.count.data).toBe(0);

        await unmountProbe();
        queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
        mocks.authState.userId = "user-B";
        await renderProbe();

        expect(hooks.count.data).toBe(100);
        expect(localStorage.getItem("nepay-read-notifs:user-A")).toBe(JSON.stringify(allIds));
        expect(localStorage.getItem("nepay-read-notifs:user-B")).toBe(JSON.stringify([]));
        expect(queryClient.getQueryData(["notifications", "unreadCount", "customer", "user-A"])).toBeUndefined();
    });

    it("N5 | Mark All cancels and invalidates only the active user's notification queries", async () => {
        localStorage.setItem("nepay-read-notifs:user-A", JSON.stringify([]));
        await renderProbe();

        const userAInactiveKey = ["notifications", "list", "customer", "user-A", "inactive"];
        const userBInactiveKey = ["notifications", "list", "customer", "user-B"];
        queryClient.setQueryData(userAInactiveKey, { pages: [], pageParams: [] });
        queryClient.setQueryData(userBInactiveKey, { pages: [], pageParams: [] });

        let inflightSignal: AbortSignal | undefined;
        const pending = queryClient.fetchQuery({
            queryKey: ["notifications", "unreadCount", "customer", "user-A", "inflight"],
            queryFn: ({ signal }) => new Promise<number>((_resolve, reject) => {
                inflightSignal = signal;
                signal.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
            }),
            retry: false,
        });
        pending.catch(() => undefined);
        await flush();

        const callsBeforeMutation = mocks.apiGet.mock.calls.length;
        await act(async () => {
            await hooks.markAll.mutateAsync();
        });
        await flush();
        await flush();

        expect(inflightSignal?.aborted).toBe(true);
        await expect(pending).rejects.toThrow();
        expect(queryClient.getQueryState(userAInactiveKey)?.isInvalidated).toBe(true);
        expect(queryClient.getQueryState(userBInactiveKey)?.isInvalidated).toBe(false);
        expect(mocks.apiGet.mock.calls.length).toBeGreaterThan(callsBeforeMutation);
    });

    it("N6 | blocked storage keeps badge and list in the already-seen state", async () => {
        const originalGetItem = Storage.prototype.getItem;
        const originalSetItem = Storage.prototype.setItem;
        vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (this: Storage, key: string) {
            if (key.startsWith("nepay-read-notifs")) throw new Error("storage blocked");
            return originalGetItem.call(this, key);
        });
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
            if (key.startsWith("nepay-read-notifs")) throw new Error("storage blocked");
            return originalSetItem.call(this, key, value);
        });

        await renderProbe();

        expect(hooks.count.data).toBe(0);
        expect(hooks.list.data?.pages[0].items.every((item) => item.read)).toBe(true);
        expect(originalGetItem.call(localStorage, "nepay-read-notifs:user-A")).toBeNull();
    });

    it("N7 | first visit seeds once and list and badge agree", async () => {
        let seedWrites = 0;
        const originalSetItem = Storage.prototype.setItem;
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
            if (key === "nepay-read-notifs:user-A") seedWrites += 1;
            return originalSetItem.call(this, key, value);
        });

        await renderProbe();

        expect(seedWrites).toBe(1);
        expect(hooks.count.data).toBe(0);
        expect(hooks.list.data?.pages[0].items.every((item) => item.read)).toBe(true);
        const stored = JSON.parse(localStorage.getItem("nepay-read-notifs:user-A") ?? "null");
        expect(stored.ids).toHaveLength(100);
    });

    it("N8 | refetches the badge window when the cached snapshot is missing", async () => {
        let badgeCalls = 0;
        mocks.apiGet.mockImplementation((url: string) => {
            if (url.includes("limit=100")) {
                badgeCalls += 1;
                if (badgeCalls === 1) return Promise.reject(new Error("badge unavailable"));
                return Promise.resolve(ledgerResponse(100));
            }
            return Promise.resolve(ledgerResponse(20));
        });
        localStorage.setItem("nepay-read-notifs:user-A", JSON.stringify([]));

        await renderProbe();
        expect(hooks.count.data).toBeUndefined();
        expect(hooks.list.data?.pages[0].items.some((item) => !item.read)).toBe(true);

        await act(async () => {
            await hooks.markAll.mutateAsync();
        });
        await flush();

        expect(badgeCalls).toBeGreaterThanOrEqual(2);
        const stored = JSON.parse(localStorage.getItem("nepay-read-notifs:user-A") ?? "null");
        expect(stored.ids).toContain("entry-100");
        expect(stored.readBefore).not.toBeNull();
        expect(hooks.count.data).toBe(0);
        expect(hooks.list.data?.pages[0].items.every((item) => item.read)).toBe(true);
    });
});
