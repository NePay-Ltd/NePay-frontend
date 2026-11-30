import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import { AuthProvider, useAuth, type AuthContextValue } from "@/lib/auth-context";
import type { AuthTokensDto } from "@/lib/types/api";

const mocks = vi.hoisted(() => ({
    bootstrapSession: vi.fn(),
    getTokens: vi.fn(),
    setTokens: vi.fn(),
    clearTokens: vi.fn(),
    isSessionOver: vi.fn(),
    apiGet: vi.fn(),
    apiPost: vi.fn(),
    replace: vi.fn(),
    push: vi.fn(),
    toastSuccess: vi.fn(),
    toastInfo: vi.fn(),
    toastError: vi.fn(),
}));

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

function makeUser(id: string, firstName: string, email: string, emailVerified = true) {
    return {
        id,
        firstName,
        lastName: "Test",
        email,
        username: `${id}-test`,
        phoneNumber: "08000000000",
        role: "USER",
        preferredCurrency: "NGN",
        referralCode: `REF-${id}`,
        kycVerified: true,
        emailVerified,
        emailReceipts: true,
        phoneVerified: true,
        createdAt: "2026-01-01T00:00:00.000Z",
    };
}

function makeTokens(user: ReturnType<typeof makeUser>) {
    return {
        accessToken: `access-${user.id}`,
        refreshToken: `refresh-${user.id}`,
        tokenType: "Bearer" as const,
        expiresIn: 3600,
        user,
    };
}

/** Cookie-mode backend responses omit refreshToken entirely. */
function makeCookieTokens(user: ReturnType<typeof makeUser>): AuthTokensDto {
    const { refreshToken: _refreshToken, ...tokens } = makeTokens(user);
    return tokens as AuthTokensDto;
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
    // Let bootstrapSession()/clearCustomerQueries() settle.
    await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
    });
}

describe("AuthProvider customer isolation", () => {
    beforeEach(() => {
        vi.resetAllMocks();
        vi.unstubAllEnvs();
        localStorage.clear();
        sessionStorage.clear();
        mocks.bootstrapSession.mockResolvedValue(false);
        mocks.getTokens.mockReturnValue(null);
        mocks.isSessionOver.mockImplementation((error: unknown) => {
            const status = (error as { response?: { status?: number } } | undefined)?.response?.status;
            return status === 400 || status === 401 || status === 403;
        });
        mocks.apiGet.mockResolvedValue({ data: { data: null } });
        mocks.apiPost.mockResolvedValue({ data: { data: {} } });
    });

    afterEach(async () => {
        vi.unstubAllEnvs();
        if (root) {
            await act(async () => {
                root!.unmount();
            });
        }
        root = undefined;
        container?.remove();
    });

    it("P1 | bootstrap shows no identity until /users/me answers authoritatively", async () => {
        const stale = makeUser("user-A", "Stale", "a@example.com");
        const authoritative = makeUser("user-B", "Authoritative", "b@example.com");
        let resolveMe!: (value: unknown) => void;

        mocks.bootstrapSession.mockResolvedValue(true);
        mocks.getTokens.mockReturnValue(makeTokens(stale));
        mocks.apiGet.mockImplementation((url: string) =>
            url === "/users/me"
                ? new Promise((resolve) => {
                      resolveMe = resolve;
                  })
                : Promise.reject(new Error(`Unexpected GET ${url}`)),
        );

        await renderAuth();

        // The stale token payload must never be rendered as a verified identity.
        expect(auth.user).toBeNull();
        expect(resolveMe).toBeTypeOf("function");

        await act(async () => {
            resolveMe({ data: { data: authoritative } });
        });

        expect(auth.user?.id).toBe("user-B");
        expect(auth.user?.firstName).toBe("Authoritative");
        expect(mocks.apiGet).toHaveBeenCalledWith("/users/me");
    });

    it("P2 | login drops the previous account's cache and pending verification state", async () => {
        const next = makeTokens(makeUser("user-B", "Next", "b@example.com"));

        mocks.apiPost.mockResolvedValue({ data: { data: next } });
        await renderAuth();

        queryClient.setQueryData(["wallet", "balance", "customer", "user-A"], { available: 999 });
        queryClient.setQueryData(["config", "test-mode"], true);
        sessionStorage.setItem("pending_verification_tokens", JSON.stringify(makeTokens(makeUser("user-A", "Old", "a@example.com"))));

        await act(async () => {
            await auth.login({ identifier: "b@example.com", password: "password" });
        });

        expect(queryClient.getQueryData(["wallet", "balance", "customer", "user-A"])).toBeUndefined();
        expect(queryClient.getQueryData(["config", "test-mode"])).toBe(true);
        expect(sessionStorage.getItem("pending_verification_tokens")).toBeNull();
        expect(mocks.setTokens).toHaveBeenCalledWith(next);
        expect(auth.user?.id).toBe("user-B");
        expect(mocks.replace).toHaveBeenCalledWith("/overview");
    });

    it("P3 | logout clears customer cache and pending verification state, not public config", async () => {
        await renderAuth();

        queryClient.setQueryData(["profile", "detail", "customer", "user-A"], { id: "user-A" });
        queryClient.setQueryData(["config", "test-mode"], true);
        sessionStorage.setItem("pending_verification_tokens", JSON.stringify(makeTokens(makeUser("user-A", "Old", "a@example.com"))));

        await act(async () => {
            await auth.logout();
        });

        expect(queryClient.getQueryData(["profile", "detail", "customer", "user-A"])).toBeUndefined();
        expect(queryClient.getQueryData(["config", "test-mode"])).toBe(true);
        expect(sessionStorage.getItem("pending_verification_tokens")).toBeNull();
        expect(mocks.clearTokens).toHaveBeenCalled();
        expect(auth.user).toBeNull();
        expect(mocks.push).toHaveBeenCalledWith("/login");
    });

    it("P4 | an unverified login parks tokens only for verification, without showing an identity", async () => {
        const pending = makeTokens(makeUser("user-C", "Pending", "c@example.com", false));
        mocks.apiPost.mockImplementation((url: string) => {
            if (url.includes("/auth/login")) return Promise.resolve({ data: { data: pending } });
            return Promise.resolve({ data: { data: {} } });
        });

        await renderAuth();

        queryClient.setQueryData(["wallet", "balance", "customer", "user-A"], { available: 999 });
        sessionStorage.setItem("pending_verification_tokens", JSON.stringify(makeTokens(makeUser("user-A", "Old", "a@example.com"))));

        await act(async () => {
            await auth.login({ identifier: "c@example.com", password: "password" });
        });

        expect(queryClient.getQueryData(["wallet", "balance", "customer", "user-A"])).toBeUndefined();
        expect(auth.user).toBeNull();
        expect(mocks.setTokens).not.toHaveBeenCalled();
        expect(JSON.parse(sessionStorage.getItem("pending_verification_tokens")!).user.email).toBe("c@example.com");
        expect(mocks.push).toHaveBeenCalledWith("/verify-email?email=c%40example.com");
    });

    it("P5 | a silent refresh to another account revalidates identity and clears cache", async () => {
        const oldUser = makeUser("user-A", "Old", "a@example.com");
        const refreshedUser = makeUser("user-B", "Refreshed", "b@example.com");

        mocks.bootstrapSession.mockResolvedValue(true);
        mocks.getTokens.mockReturnValue(makeTokens(oldUser));
        mocks.apiGet.mockImplementation((url: string) =>
            url === "/users/me"
                ? Promise.resolve({ data: { data: oldUser } })
                : Promise.reject(new Error(`Unexpected GET ${url}`)),
        );

        await renderAuth();
        expect(auth.user?.id).toBe("user-A");

        queryClient.setQueryData(["wallet", "balance", "customer", "user-A"], { available: 999 });
        queryClient.setQueryData(["config", "test-mode"], true);

        mocks.apiGet.mockImplementation((url: string) =>
            url === "/users/me"
                ? Promise.resolve({ data: { data: refreshedUser } })
                : Promise.reject(new Error(`Unexpected GET ${url}`)),
        );
        mocks.getTokens.mockReturnValue(makeTokens(refreshedUser));

        await act(async () => {
            window.dispatchEvent(
                new CustomEvent("nepay:tokens-refreshed", { detail: makeTokens(refreshedUser) }),
            );
            await new Promise((resolve) => setTimeout(resolve, 0));
        });

        expect(auth.user?.id).toBe("user-B");
        expect(auth.user?.firstName).toBe("Refreshed");
        expect(queryClient.getQueryData(["wallet", "balance", "customer", "user-A"])).toBeUndefined();
        expect(queryClient.getQueryData(["config", "test-mode"])).toBe(true);
    });

    it("P6 | a slow bootstrap /users/me answer cannot overwrite a newer login", async () => {
        const stale = makeUser("user-A", "Stale", "a@example.com");
        const nextTokens = makeTokens(makeUser("user-B", "NewSession", "b@example.com"));
        let resolveBootstrap!: (value: unknown) => void;

        mocks.bootstrapSession.mockResolvedValue(true);
        mocks.getTokens.mockReturnValue(makeTokens(stale));
        mocks.apiGet.mockImplementation((url: string) =>
            url === "/users/me"
                ? new Promise((resolve) => { resolveBootstrap = resolve; })
                : Promise.reject(new Error(`Unexpected GET ${url}`)),
        );

        await renderAuth();
        expect(auth.user).toBeNull();

        mocks.apiPost.mockResolvedValue({ data: { data: nextTokens } });
        await act(async () => {
            await auth.login({ identifier: "b@example.com", password: "password" });
        });
        expect(auth.user?.id).toBe("user-B");

        // The bootstrap request was still in flight when the new session was installed.
        await act(async () => {
            resolveBootstrap({ data: { data: stale } });
        });

        expect(auth.user?.id).toBe("user-B");
        expect(auth.user?.firstName).toBe("NewSession");
    });

    it("P7 | overlapping refreshes: the earlier response cannot overwrite the newer account", async () => {
        const oldUser = makeUser("user-A", "Old", "a@example.com");
        const accountB = makeUser("user-B", "Second", "b@example.com");
        const accountC = makeUser("user-C", "Latest", "c@example.com");
        const resolvers: Array<(value: unknown) => void> = [];
        let meCalls = 0;

        mocks.bootstrapSession.mockResolvedValue(true);
        mocks.getTokens.mockReturnValue(makeTokens(oldUser));
        mocks.apiGet.mockImplementation((url: string) => {
            if (url !== "/users/me") return Promise.reject(new Error(`Unexpected GET ${url}`));
            // The first call resolves bootstrap; the next two are the two refreshes.
            meCalls += 1;
            if (meCalls === 1) return Promise.resolve({ data: { data: oldUser } });
            return new Promise((resolve) => { resolvers.push(resolve); });
        });

        await renderAuth();
        expect(auth.user?.id).toBe("user-A");

        await act(async () => {
            mocks.getTokens.mockReturnValue(makeTokens(accountB));
            window.dispatchEvent(new CustomEvent("nepay:tokens-refreshed", { detail: makeTokens(accountB) }));
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        await act(async () => {
            mocks.getTokens.mockReturnValue(makeTokens(accountC));
            window.dispatchEvent(new CustomEvent("nepay:tokens-refreshed", { detail: makeTokens(accountC) }));
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(resolvers).toHaveLength(2);

        // Deliberately resolve the older account last.
        await act(async () => {
            resolvers[1]({ data: { data: accountC } });
        });
        await act(async () => {
            resolvers[0]({ data: { data: accountB } });
        });

        expect(auth.user?.id).toBe("user-C");
        expect(auth.user?.firstName).toBe("Latest");
    });

    it("P8 | finalizeLogin revalidates with /users/me, but a failed revalidation keeps the token identity", async () => {
        const pendingUser = makeUser("user-A", "Pending", "a@example.com", false);
        const verifiedUser = makeUser("user-A", "Verified", "a@example.com", true);
        const tokens = makeTokens(pendingUser);

        await renderAuth();
        mocks.apiGet.mockImplementation((url: string) =>
            url === "/users/me"
                ? Promise.resolve({ data: { data: verifiedUser } })
                : Promise.reject(new Error(`Unexpected GET ${url}`)),
        );

        await act(async () => {
            await auth.finalizeLogin(tokens, { revalidate: true });
        });

        expect(mocks.setTokens).toHaveBeenCalledWith(tokens);
        expect(auth.user?.emailVerified).toBe(true);
        expect(auth.user?.firstName).toBe("Verified");
        expect(mocks.replace).toHaveBeenCalledWith("/overview");

        // A transient /users/me failure must not roll back a completed verification.
        mocks.apiGet.mockRejectedValueOnce(new Error("network down"));
        await act(async () => {
            await auth.finalizeLogin(tokens, { revalidate: true });
        });
        expect(auth.user?.id).toBe("user-A");
        expect(auth.user?.firstName).toBe("Pending"); // token response identity survives
    });

    it("P9 | a stale login cannot overwrite a newer logout", async () => {
        const accountA = makeTokens(makeUser("user-A", "OldLogin", "a@example.com"));
        let resolveLogin!: (value: unknown) => void;

        mocks.apiPost.mockImplementation((url: string) => {
            if (url.includes("/auth/login")) return new Promise((resolve) => { resolveLogin = resolve; });
            return Promise.resolve({ data: { data: {} } });
        });

        await renderAuth();

        let loginPromise!: Promise<void>;
        await act(async () => {
            loginPromise = auth.login({ identifier: "a@example.com", password: "password" });
            await Promise.resolve();
        });

        // Logout takes ownership of the epoch while the login POST is still in flight.
        await act(async () => {
            await auth.logout();
        });

        await act(async () => {
            resolveLogin({ data: { data: accountA } });
            await loginPromise;
        });

        expect(auth.user).toBeNull();
        expect(mocks.setTokens).not.toHaveBeenCalled();
        expect(mocks.replace).not.toHaveBeenCalled();
        expect(mocks.clearTokens).toHaveBeenCalled();
        expect(mocks.push).toHaveBeenCalledWith("/login");
    });

    it("P10 | a stale logout cannot overwrite a newer login", async () => {
        const accountB = makeTokens(makeUser("user-B", "NewLogin", "b@example.com"));
        let resolveLogout!: (value: unknown) => void;

        mocks.apiPost.mockImplementation((url: string) => {
            if (url.includes("/auth/logout")) return new Promise((resolve) => { resolveLogout = resolve; });
            if (url.includes("/auth/login")) return Promise.resolve({ data: { data: accountB } });
            return Promise.resolve({ data: { data: {} } });
        });

        await renderAuth();

        let logoutPromise!: Promise<void>;
        await act(async () => {
            logoutPromise = auth.logout();
            await Promise.resolve();
        });

        // A newer login completes while the logout POST is still in flight.
        await act(async () => {
            await auth.login({ identifier: "b@example.com", password: "password" });
        });
        expect(auth.user?.id).toBe("user-B");

        await act(async () => {
            resolveLogout({ data: { data: {} } });
            await logoutPromise;
        });

        expect(auth.user?.id).toBe("user-B");
        expect(auth.user?.firstName).toBe("NewLogin");
        expect(mocks.setTokens).toHaveBeenCalledWith(accountB);
        expect(mocks.clearTokens).not.toHaveBeenCalled();
        expect(mocks.push).not.toHaveBeenCalledWith("/login");
    });

    it("P11 | an older /users/me response cannot revert a newer KYC verification", async () => {
        const unverified = {
            ...makeUser("user-A", "KycUser", "a@example.com"),
            kycVerified: false,
        };
        let resolveMe!: (value: unknown) => void;

        await renderAuth();
        mocks.apiGet.mockImplementation((url: string) =>
            url === "/users/me"
                ? new Promise((resolve) => { resolveMe = resolve; })
                : Promise.reject(new Error(`Unexpected GET ${url}`)),
        );

        let finalizing!: Promise<void>;
        await act(async () => {
            finalizing = auth.finalizeLogin(makeTokens(unverified), { revalidate: true });
            // Let completeLogin reach the /users/me await.
            await new Promise((resolve) => setTimeout(resolve, 0));
        });
        expect(auth.user?.kycVerified).toBe(false);
        expect(resolveMe).toBeTypeOf("function");

        await act(async () => {
            auth.markKycVerified();
        });
        expect(auth.user?.kycVerified).toBe(true);

        await act(async () => {
            resolveMe({ data: { data: { ...unverified, kycVerified: false } } });
            await finalizing;
        });
        expect(auth.user?.id).toBe("user-A");
        expect(auth.user?.kycVerified).toBe(true);
    });

    it("P12 | finalizeLogin rejects malformed token data without installing a session", async () => {
        const tokens = makeTokens(makeUser("user-A", "Malformed", "a@example.com"));
        await renderAuth();

        await expect(auth.finalizeLogin({ ...tokens, accessToken: "" })).rejects.toThrow(
            /Invalid authentication response/,
        );

        expect(mocks.setTokens).not.toHaveBeenCalled();
        expect(auth.user).toBeNull();
        expect(mocks.replace).not.toHaveBeenCalled();
    });

    it("P13 | finalizeLogin rejects mismatched email ownership without installing a session", async () => {
        const tokens = makeTokens(makeUser("user-A", "Mismatch", "a@example.com"));
        await renderAuth();

        await expect(
            auth.finalizeLogin(tokens, { expectedEmail: "different@example.com" }),
        ).rejects.toThrow(/does not belong/i);

        expect(mocks.setTokens).not.toHaveBeenCalled();
        expect(auth.user).toBeNull();
        expect(mocks.replace).not.toHaveBeenCalled();
    });

    it("P14 | a transient /users/me failure preserves stored credentials", async () => {
        const stored = makeUser("user-A", "Stored", "a@example.com");
        mocks.bootstrapSession.mockResolvedValue(true);
        mocks.getTokens.mockReturnValue(makeTokens(stored));
        mocks.apiGet.mockRejectedValueOnce({ response: { status: 500 } });

        await renderAuth();

        expect(mocks.clearTokens).not.toHaveBeenCalled();
        expect(auth.user).toBeNull();
    });

    it("P15 | a genuine auth failure still invalidates the session", async () => {
        const stored = makeUser("user-A", "Expired", "a@example.com");
        mocks.bootstrapSession.mockResolvedValue(true);
        mocks.getTokens.mockReturnValue(makeTokens(stored));
        mocks.apiGet.mockRejectedValueOnce({ response: { status: 401 } });

        await renderAuth();

        expect(mocks.clearTokens).toHaveBeenCalled();
        expect(auth.user).toBeNull();
    });

    it("P16 | default token mode still requires a refresh token", async () => {
        const tokens = makeCookieTokens(makeUser("user-A", "TokenMode", "a@example.com"));
        await renderAuth();

        await expect(auth.finalizeLogin(tokens)).rejects.toThrow(/Invalid authentication response/);

        expect(mocks.setTokens).not.toHaveBeenCalled();
        expect(auth.user).toBeNull();
    });

    it("P21 | default token mode still establishes MFA sessions", async () => {
        const tokens = makeTokens(makeUser("user-F", "TokenMfa", "f@example.com"));
        mocks.apiPost.mockResolvedValue({ data: { data: tokens } });

        await renderAuth();
        await act(async () => {
            await auth.verifyMfa("mfa-token", "123456");
        });

        expect(mocks.setTokens).toHaveBeenCalledWith(tokens);
        expect(auth.user?.id).toBe("user-F");
        expect(mocks.replace).toHaveBeenCalledWith("/overview");
    });

    it("P17 | cookie-mode login establishes a session without a refresh token", async () => {
        vi.stubEnv("NEXT_PUBLIC_COOKIE_AUTH", "true");
        const tokens = makeCookieTokens(makeUser("user-C", "CookieLogin", "c@example.com"));
        mocks.apiPost.mockResolvedValue({ data: { data: tokens } });

        await renderAuth();
        await act(async () => {
            await auth.login({ identifier: "c@example.com", password: "password" });
        });

        expect(mocks.setTokens).toHaveBeenCalledWith(tokens);
        expect(auth.user?.id).toBe("user-C");
        expect(mocks.replace).toHaveBeenCalledWith("/overview");
    });

    it("P18 | cookie-mode MFA establishes a session without a refresh token", async () => {
        vi.stubEnv("NEXT_PUBLIC_COOKIE_AUTH", "true");
        const tokens = makeCookieTokens(makeUser("user-D", "CookieMfa", "d@example.com"));
        mocks.apiPost.mockResolvedValue({ data: { data: tokens } });

        await renderAuth();
        await act(async () => {
            await auth.verifyMfa("mfa-token", "123456");
        });

        expect(mocks.setTokens).toHaveBeenCalledWith(tokens);
        expect(auth.user?.id).toBe("user-D");
        expect(mocks.replace).toHaveBeenCalledWith("/overview");
    });

    it("P19 | cookie-mode verification finalization validates email ownership and revalidates", async () => {
        vi.stubEnv("NEXT_PUBLIC_COOKIE_AUTH", "true");
        const pending = makeUser("user-E", "Pending", "e@example.com", false);
        const verified = { ...pending, emailVerified: true };
        const tokens = makeCookieTokens(pending);
        mocks.apiGet.mockImplementation((url: string) =>
            url === "/users/me"
                ? Promise.resolve({ data: { data: verified } })
                : Promise.reject(new Error(`Unexpected GET ${url}`)),
        );

        await renderAuth();
        await act(async () => {
            await auth.finalizeLogin(tokens, { revalidate: true, expectedEmail: "E@example.com" });
        });

        expect(mocks.setTokens).toHaveBeenCalledWith(tokens);
        expect(auth.user?.emailVerified).toBe(true);
        expect(mocks.replace).toHaveBeenCalledWith("/overview");
    });

    it("P20 | a bootstrap refresh event cannot steal the epoch from an in-flight login", async () => {
        const eventTokens = makeTokens(makeUser("user-A", "Bootstrap", "a@example.com"));
        const loginTokens = makeTokens(makeUser("user-B", "InFlightLogin", "b@example.com"));
        let resolveBootstrap!: () => void;
        let resolveLogin!: (value: unknown) => void;

        mocks.bootstrapSession.mockImplementation(() => new Promise<void>((resolve) => {
            resolveBootstrap = resolve;
        }));
        mocks.apiPost.mockImplementation((url: string) =>
            url.includes("/auth/login")
                ? new Promise((resolve) => { resolveLogin = resolve; })
                : Promise.resolve({ data: { data: {} } }),
        );
        mocks.apiGet.mockRejectedValueOnce({ response: { status: 500 } });

        await renderAuth();

        let loginPromise!: Promise<void>;
        await act(async () => {
            loginPromise = auth.login({ identifier: "b@example.com", password: "password" });
            await Promise.resolve();
        });

        await act(async () => {
            mocks.getTokens.mockReturnValue(eventTokens);
            window.dispatchEvent(
                new CustomEvent("nepay:tokens-refreshed", { detail: eventTokens }),
            );
            resolveBootstrap();
            await Promise.resolve();
        });

        await act(async () => {
            resolveLogin({ data: { data: loginTokens } });
            await loginPromise;
        });

        expect(auth.user?.id).toBe("user-B");
        expect(auth.user?.firstName).toBe("InFlightLogin");
        expect(mocks.setTokens).toHaveBeenCalledWith(loginTokens);
        expect(mocks.clearTokens).not.toHaveBeenCalled();
    });
});
