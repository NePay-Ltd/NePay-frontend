import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { AuthProvider, useAuth, type AuthContextValue } from "@/lib/auth-context";
import type { AuthTokensDto } from "@/lib/types/api";

const mocks = vi.hoisted(() => {
    const state = {
        listener: undefined as ((event: Record<string, unknown>) => void) | undefined,
    };
    return {
        state,
        unsubscribe: vi.fn(),
        bootstrapSession: vi.fn(),
        getTokens: vi.fn(),
        setTokens: vi.fn(),
        clearTokens: vi.fn(),
        isSessionOver: vi.fn(),
        apiGet: vi.fn(),
        apiPost: vi.fn(),
        replace: vi.fn(),
        push: vi.fn(),
        clearFlags: vi.fn(),
        toastSuccess: vi.fn(),
        toastInfo: vi.fn(),
        toastError: vi.fn(),
        beginSession: vi.fn((type: string) => `session-${type}`),
        endSession: vi.fn((type: string) => `ended-${type}`),
        getSessionTabId: vi.fn(() => "local-tab"),
        subscribeSessionEvents: vi.fn((listener: (event: Record<string, unknown>) => void) => {
            state.listener = listener;
            return state.unsubscribe;
        }),
    };
});

vi.mock("next/navigation", () => ({
    useRouter: () => ({ replace: mocks.replace, push: mocks.push }),
    usePathname: () => "/overview",
}));

vi.mock("sonner", () => ({
    toast: {
        success: mocks.toastSuccess,
        info: mocks.toastInfo,
        error: mocks.toastError,
    },
}));

vi.mock("@/lib/api-client", () => ({
    apiClient: { get: mocks.apiGet, post: mocks.apiPost },
    getTokens: mocks.getTokens,
    setTokens: mocks.setTokens,
    clearTokens: mocks.clearTokens,
    bootstrapSession: mocks.bootstrapSession,
    isSessionOver: mocks.isSessionOver,
    SESSION_FLAG_MAX_AGE_SECONDS: 86400,
    TOKENS_REFRESHED_EVENT: "nepay:tokens-refreshed",
}));

vi.mock("@/lib/session-events", () => ({
    beginSession: mocks.beginSession,
    endSession: mocks.endSession,
    getSessionTabId: mocks.getSessionTabId,
    subscribeSessionEvents: mocks.subscribeSessionEvents,
}));

vi.mock("@/lib/customer-storage", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/customer-storage")>();
    return {
        ...actual,
        clearCustomerSessionFlags: mocks.clearFlags,
    };
});

function makeUser(id: string) {
    return {
        id,
        firstName: id === "user-A" ? "Alpha" : "Beta",
        lastName: "Test",
        email: `${id}@example.com`,
        username: `${id}-test`,
        phoneNumber: "08000000000",
        role: "USER",
        preferredCurrency: "NGN",
        referralCode: `REF-${id}`,
        kycVerified: true,
        emailVerified: true,
        emailReceipts: true,
        phoneVerified: true,
        createdAt: "2026-01-01T00:00:00.000Z",
    };
}

function makeTokens(id: string): AuthTokensDto {
    return {
        accessToken: `access-${id}`,
        refreshToken: `refresh-${id}`,
        tokenType: "Bearer" as const,
        expiresIn: 3600,
        user: makeUser(id),
    };
}

function event(type: string, overrides: Record<string, unknown> = {}) {
    return {
        eventId: `event-${Math.random()}`,
        sourceId: "remote-tab",
        type,
        sessionId: "opaque-session-id",
        ...overrides,
    };
}

let auth!: AuthContextValue;
let container: HTMLDivElement;
let root: Root | undefined;
let queryClient: QueryClient;

function Probe() {
    auth = useAuth();
    return null;
}

async function renderAuth() {
    container = document.createElement("div");
    document.body.appendChild(container);
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    root = createRoot(container);
    await act(async () => {
        root!.render(
            <QueryClientProvider client={queryClient}>
                <AuthProvider>
                    <Probe />
                </AuthProvider>
            </QueryClientProvider>,
        );
    });
    await act(async () => {
        await Promise.resolve();
    });
    expect(mocks.state.listener).toBeTypeOf("function");
}

async function deliverRemote(payload: Record<string, unknown>) {
    await act(async () => {
        mocks.state.listener!(payload);
        await Promise.resolve();
        await Promise.resolve();
    });
}

describe("AuthProvider cross-tab session consistency", () => {
    beforeEach(() => {
        vi.clearAllMocks();
        localStorage.clear();
        sessionStorage.clear();
        mocks.state.listener = undefined;
        mocks.subscribeSessionEvents.mockImplementation((listener) => {
            mocks.state.listener = listener;
            return mocks.unsubscribe;
        });
        mocks.bootstrapSession.mockResolvedValue(true);
        mocks.getTokens.mockReturnValue(makeTokens("user-A"));
        mocks.clearTokens.mockImplementation(() => undefined);
        mocks.setTokens.mockImplementation(() => undefined);
        mocks.isSessionOver.mockImplementation((error: unknown) => {
            const status = (error as { response?: { status?: number } } | undefined)?.response?.status;
            return status === 400 || status === 401 || status === 403;
        });
        mocks.apiGet.mockImplementation(async () => ({ data: { data: makeUser("user-A") } }));
        mocks.apiPost.mockResolvedValue({ data: { data: {} } });
    });

    afterEach(async () => {
        if (root) {
            await act(async () => {
                root!.unmount();
            });
        }
        root = undefined;
        container?.remove();
        expect(mocks.unsubscribe).toHaveBeenCalled();
    });

    it("B5 | logout clears flags using token identity when React identity is null", async () => {
        mocks.apiGet.mockResolvedValueOnce({ data: { data: null } });
        await renderAuth();
        expect(auth.user).toBeNull();

        await act(async () => {
            await auth.logout();
        });

        expect(mocks.clearFlags).toHaveBeenCalledWith("user-A");
        expect(mocks.clearFlags).not.toHaveBeenCalledWith("user-B");
        expect(mocks.endSession).toHaveBeenCalledWith("signed-out");
        expect(mocks.clearTokens).toHaveBeenCalled();
    });

    it("B1 | login publishes an opaque signed-in event", async () => {
        const next = makeTokens("user-B");
        mocks.apiPost.mockResolvedValueOnce({ data: { data: next } });
        await renderAuth();

        await act(async () => {
            await auth.login({ identifier: "user-B@example.com", password: "password" });
        });

        expect(mocks.beginSession).toHaveBeenCalledWith("signed-in");
        expect(mocks.setTokens).toHaveBeenCalledWith(next);
        expect(mocks.replace).toHaveBeenCalledWith("/overview");
    });

    it("A12 | a same-tab refresh account switch clears the departing account's flags and cache", async () => {
        await renderAuth();
        queryClient.setQueryData(["wallet", "balance", "customer", "user-A"], { available: 10 });
        queryClient.setQueryData(["config", "test-mode"], true);
        const next = makeTokens("user-B");
        mocks.getTokens.mockReturnValue(next);
        mocks.apiGet.mockImplementation(async () => ({ data: { data: makeUser("user-B") } }));

        await act(async () => {
            window.dispatchEvent(new CustomEvent("nepay:tokens-refreshed", { detail: next }));
            await Promise.resolve();
            await Promise.resolve();
        });

        expect(mocks.clearFlags).toHaveBeenCalledWith("user-A");
        expect(mocks.clearFlags).not.toHaveBeenCalledWith("user-B");
        expect(mocks.beginSession).toHaveBeenCalledWith("account-changed");
        expect(queryClient.getQueryData(["wallet", "balance", "customer", "user-A"])).toBeUndefined();
        expect(queryClient.getQueryData(["config", "test-mode"])).toBe(true);
        expect(auth.user?.id).toBe("user-B");
    });

    it("B1 | a cross-tab logout clears this tab without installing identities from the event", async () => {
        await renderAuth();
        queryClient.setQueryData(["profile", "detail", "customer", "user-A"], { id: "user-A" });

        await deliverRemote(event("signed-out"));

        expect(mocks.clearTokens).toHaveBeenCalledWith({ preservePendingVerification: false });
        expect(mocks.clearFlags).toHaveBeenCalledWith("user-A");
        expect(mocks.setTokens).not.toHaveBeenCalled();
        expect(queryClient.getQueryData(["profile", "detail", "customer", "user-A"])).toBeUndefined();
        expect(auth.user).toBeNull();
        expect(mocks.replace).toHaveBeenCalledWith("/login");
    });

    it("B1 | a cross-tab invalidation preserves parked verification tokens", async () => {
        await renderAuth();

        await deliverRemote(event("session-invalidated"));

        expect(mocks.clearTokens).toHaveBeenCalledWith({ preservePendingVerification: true });
        expect(mocks.setTokens).not.toHaveBeenCalled();
        expect(mocks.replace).toHaveBeenCalledWith("/login");
    });

    it("B1 | a cross-tab account change revalidates instead of installing event credentials", async () => {
        await renderAuth();
        queryClient.setQueryData(["wallet", "balance", "customer", "user-A"], { available: 10 });
        const next = makeTokens("user-B");
        mocks.getTokens.mockReturnValue(next);
        mocks.apiGet.mockImplementation(async () => ({ data: { data: makeUser("user-B") } }));

        await deliverRemote(event("signed-in"));

        expect(mocks.clearTokens).toHaveBeenCalledWith({ preservePendingVerification: true });
        expect(mocks.clearFlags).toHaveBeenCalledWith("user-A");
        expect(mocks.setTokens).not.toHaveBeenCalled();
        expect(mocks.apiGet).toHaveBeenCalledWith("/users/me");
        expect(queryClient.getQueryData(["wallet", "balance", "customer", "user-A"])).toBeUndefined();
        expect(auth.user?.id).toBe("user-B");
    });

    it("A3 | locally sourced events are ignored so receivers cannot create loops", async () => {
        await renderAuth();
        const before = mocks.clearTokens.mock.calls.length;

        await deliverRemote(event("signed-out", { sourceId: "local-tab" }));

        expect(mocks.clearTokens).toHaveBeenCalledTimes(before);
        expect(mocks.replace).not.toHaveBeenCalled();
    });
});
