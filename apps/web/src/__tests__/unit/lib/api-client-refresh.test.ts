const mocks = vi.hoisted(() => ({
    post: vi.fn(),
    create: vi.fn(),
    client: undefined as any,
    responseReject: undefined as ((error: unknown) => Promise<unknown>) | undefined,
}));

vi.mock("axios", () => {
    const apiClient = Object.assign(vi.fn().mockResolvedValue({}), {
        defaults: {},
        interceptors: {
            request: { use: vi.fn() },
            response: {
                use: vi.fn((_onFulfilled: unknown, onRejected: unknown) => {
                    mocks.responseReject = onRejected as (error: unknown) => Promise<unknown>;
                }),
            },
        },
    });
    mocks.client = apiClient;
    mocks.create.mockReturnValue(apiClient);

    return {
        default: {
            create: mocks.create,
            post: mocks.post,
            isAxiosError: vi.fn(() => false),
        },
        isAxiosError: vi.fn(() => false),
    };
});

vi.mock("@/lib/idempotency", () => ({
    attachPaymentIdempotency: vi.fn(),
}));

const tokens = {
    accessToken: "access-user-A",
    refreshToken: "refresh-user-A",
    tokenType: "Bearer" as const,
    expiresIn: 3600,
    user: {
        id: "user-A",
        firstName: "Test",
        lastName: "User",
        email: "a@example.com",
        username: "test-user",
        phoneNumber: "08000000000",
        role: "USER",
        preferredCurrency: "NGN",
        referralCode: "REF-A",
        kycVerified: true,
        emailVerified: true,
        emailReceipts: true,
        phoneVerified: true,
        createdAt: "2026-01-01T00:00:00.000Z",
    },
};

describe("cookie-mode refresh notifications", () => {
    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
        localStorage.clear();
        document.cookie = "nepay_refresh=; path=/; max-age=0";
        document.cookie = "nepay_refresh=true; path=/";
        vi.stubEnv("NEXT_PUBLIC_COOKIE_AUTH", "true");
        mocks.post.mockResolvedValue({ data: { data: tokens } });
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    it("P1 | bootstrap refresh does not emit the account-switch refresh event", async () => {
        const { bootstrapSession, TOKENS_REFRESHED_EVENT } = await import("@/lib/api-client");
        const dispatchSpy = vi.spyOn(window, "dispatchEvent");

        await expect(bootstrapSession()).resolves.toBe(true);

        expect(mocks.post).toHaveBeenCalledWith(
            expect.stringContaining("/auth/refresh"),
            {},
            expect.objectContaining({ withCredentials: true }),
        );
        expect(dispatchSpy).not.toHaveBeenCalledWith(
            expect.objectContaining({ type: TOKENS_REFRESHED_EVENT }),
        );
    });

    it("P2 | an ordinary 401 refresh still emits the event account switching relies on", async () => {
        const { TOKENS_REFRESHED_EVENT } = await import("@/lib/api-client");
        const dispatchSpy = vi.spyOn(window, "dispatchEvent");
        expect(mocks.responseReject).toBeTypeOf("function");

        await mocks.responseReject!({
            config: { url: "/wallet/transactions", headers: {} },
            response: { status: 401, data: {} },
        });

        expect(dispatchSpy).toHaveBeenCalledWith(
            expect.objectContaining({ type: TOKENS_REFRESHED_EVENT }),
        );
    });

    it("P3 | malformed legacy storage does not destroy a cookie-mode bootstrap session", async () => {
        localStorage.setItem("nepay-auth", "{not-json");
        sessionStorage.setItem("pending_verification_tokens", "parked-for-verification");
        const { bootstrapSession, getTokens } = await import("@/lib/api-client");

        await expect(bootstrapSession()).resolves.toBe(true);

        expect(document.cookie).toContain("nepay_refresh=true");
        expect(sessionStorage.getItem("pending_verification_tokens")).toBe("parked-for-verification");
        expect(mocks.post).toHaveBeenCalledWith(
            expect.stringContaining("/auth/refresh"),
            {},
            expect.objectContaining({ withCredentials: true }),
        );
        expect(getTokens()).toMatchObject({ accessToken: tokens.accessToken });
    });
});

describe("legacy auth storage reliability", () => {
    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
        localStorage.clear();
        document.cookie = "nepay_refresh=; path=/; max-age=0";
        vi.stubEnv("NEXT_PUBLIC_COOKIE_AUTH", "false");
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    it("B1 | malformed stored tokens fail safely and clear the half-session", async () => {
        localStorage.setItem("nepay-auth", "{not-json");
        document.cookie = "nepay_refresh=true; path=/";
        const { getTokens, hasSession } = await import("@/lib/api-client");

        expect(() => getTokens()).not.toThrow();
        expect(getTokens()).toBeNull();
        expect(hasSession()).toBe(false);
        expect(localStorage.getItem("nepay-auth")).toBeNull();
        expect(document.cookie).not.toContain("nepay_refresh=true");
    });

    it("B2 | a valid legacy token payload is still accepted", async () => {
        localStorage.setItem("nepay-auth", JSON.stringify(tokens));
        const { getTokens, hasSession } = await import("@/lib/api-client");

        expect(getTokens()).toEqual(tokens);
        expect(hasSession()).toBe(true);
    });

    it("B3 | blocked localStorage does not break the current tab's session", async () => {
        const originalSetItem = Storage.prototype.setItem;
        vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
            if (key === "nepay-auth") throw new Error("storage blocked");
            return originalSetItem.call(this, key, value);
        });
        const { setTokens, getTokens, hasSession } = await import("@/lib/api-client");

        expect(() => setTokens(tokens)).not.toThrow();
        expect(getTokens()).toEqual(tokens);
        expect(hasSession()).toBe(true);
    });

    it("B4 | clearTokens drops the route flag even when storage removal throws", async () => {
        document.cookie = "nepay_refresh=true; path=/";
        vi.spyOn(Storage.prototype, "removeItem").mockImplementation(() => { throw new Error("storage blocked"); });
        const { clearTokens } = await import("@/lib/api-client");

        expect(() => clearTokens()).not.toThrow();
        expect(document.cookie).not.toContain("nepay_refresh=true");
    });
});

describe("Stage 3.1a refresh integrity", () => {
    const { refreshToken: _refreshToken, ...cookieTokens } = tokens;

    const unauthorized = (url = "/wallet/transactions") => ({
        config: { url, headers: {} },
        response: { status: 401, data: {} },
    });

    beforeEach(() => {
        vi.resetModules();
        vi.clearAllMocks();
        localStorage.clear();
        sessionStorage.clear();
        document.cookie = "nepay_refresh=; path=/; max-age=0";
        vi.stubEnv("NEXT_PUBLIC_COOKIE_AUTH", "true");
        mocks.post.mockResolvedValue({ data: { data: tokens } });
    });

    afterEach(() => {
        vi.unstubAllEnvs();
        vi.restoreAllMocks();
    });

    it("A1 | bootstrap probes refresh without the readable route flag", async () => {
        const { bootstrapSession } = await import("@/lib/api-client");

        expect(document.cookie).not.toContain("nepay_refresh=true");
        await expect(bootstrapSession()).resolves.toBe(true);
        expect(mocks.post).toHaveBeenCalledTimes(1);
    });

    it("A1 | bootstrap 401 preserves parked verification tokens", async () => {
        sessionStorage.setItem("pending_verification_tokens", "parked-for-verification");
        mocks.post.mockRejectedValue({ response: { status: 401, data: { code: "UNAUTHENTICATED" } } });
        const { bootstrapSession } = await import("@/lib/api-client");

        await expect(bootstrapSession()).resolves.toBe(false);
        expect(sessionStorage.getItem("pending_verification_tokens")).toBe("parked-for-verification");
    });

    it("B2 | malformed refresh response is rejected without installing a session", async () => {
        mocks.post.mockResolvedValue({ data: { data: { ...tokens, accessToken: undefined } } });
        const dispatchSpy = vi.spyOn(window, "dispatchEvent");
        await import("@/lib/api-client");

        await expect(mocks.responseReject!(unauthorized())).rejects.toThrow("Invalid refresh response");
        expect(mocks.client).not.toHaveBeenCalled();
        expect(dispatchSpy).not.toHaveBeenCalledWith(
            expect.objectContaining({ type: "nepay:tokens-refreshed" }),
        );
    });

    it("B2 | cookie-mode refresh response without a body refreshToken is accepted", async () => {
        mocks.post.mockResolvedValue({ data: { data: cookieTokens } });
        const { getTokens } = await import("@/lib/api-client");

        await expect(mocks.responseReject!(unauthorized())).resolves.toEqual({});
        expect(mocks.client).toHaveBeenCalledWith(
            expect.objectContaining({
                headers: expect.objectContaining({ Authorization: "Bearer access-user-A" }),
            }),
        );
        expect(getTokens()).toMatchObject({ accessToken: "access-user-A" });
    });

    it("A2 | bootstrap and 401 overlap perform one exchange", async () => {
        let resolvePost!: (value: unknown) => void;
        mocks.post.mockImplementation(() => new Promise((resolve) => { resolvePost = resolve; }));
        const dispatchSpy = vi.spyOn(window, "dispatchEvent");
        const { bootstrapSession } = await import("@/lib/api-client");

        const bootstrap = bootstrapSession();
        const request = mocks.responseReject!(unauthorized());
        expect(mocks.post).toHaveBeenCalledTimes(1);

        resolvePost({ data: { data: tokens } });
        await expect(bootstrap).resolves.toBe(true);
        await expect(request).resolves.toEqual({});

        expect(mocks.post).toHaveBeenCalledTimes(1);
        expect(dispatchSpy).toHaveBeenCalledWith(
            expect.objectContaining({ type: "nepay:tokens-refreshed" }),
        );
    });

    it("A2 | two simultaneous 401s share one refresh and both retry", async () => {
        let resolvePost!: (value: unknown) => void;
        mocks.post.mockImplementation(() => new Promise((resolve) => { resolvePost = resolve; }));
        await import("@/lib/api-client");

        const first = mocks.responseReject!(unauthorized("/wallet/transactions"));
        const second = mocks.responseReject!(unauthorized("/wallet/profile"));
        expect(mocks.post).toHaveBeenCalledTimes(1);

        resolvePost({ data: { data: tokens } });
        await Promise.all([first, second]);

        expect(mocks.client).toHaveBeenCalledTimes(2);
        for (const [config] of mocks.client.mock.calls) {
            expect(config.headers.Authorization).toBe("Bearer access-user-A");
        }
    });

    it("A2 | transient refresh failure keeps the session and route flag", async () => {
        document.cookie = "nepay_refresh=true; path=/";
        const { setTokens, getTokens } = await import("@/lib/api-client");
        setTokens(tokens);
        mocks.post.mockRejectedValue(new Error("offline"));

        await expect(mocks.responseReject!(unauthorized())).rejects.toThrow("offline");
        expect(getTokens()).toMatchObject({ accessToken: tokens.accessToken });
        expect(document.cookie).toContain("nepay_refresh=true");
    });

    it("B3 | a corrupt legacy read preserves parked verification state", async () => {
        localStorage.setItem("nepay-auth", "{not-json");
        sessionStorage.setItem("pending_verification_tokens", "parked-for-verification");
        vi.stubEnv("NEXT_PUBLIC_COOKIE_AUTH", "false");
        const { getTokens } = await import("@/lib/api-client");

        expect(getTokens()).toBeNull();
        expect(localStorage.getItem("nepay-auth")).toBeNull();
        expect(sessionStorage.getItem("pending_verification_tokens")).toBe("parked-for-verification");
    });

    it("B16 | a public verification 401 neither refreshes nor clears parked verification", async () => {
        document.cookie = "nepay_refresh=true; path=/";
        sessionStorage.setItem("pending_verification_tokens", "parked-for-verification");
        await import("@/lib/api-client");

        await expect(mocks.responseReject!(unauthorized("/auth/verify-email"))).rejects.toBeDefined();
        await expect(mocks.responseReject!(unauthorized("/auth/resend-verification-email"))).rejects.toBeDefined();

        expect(mocks.post).not.toHaveBeenCalled();
        expect(sessionStorage.getItem("pending_verification_tokens")).toBe("parked-for-verification");
        expect(document.cookie).toContain("nepay_refresh=true");
    });

    it("A2 | a definite refresh failure clears the session and route flag", async () => {
        document.cookie = "nepay_refresh=true; path=/";
        const { setTokens, getTokens } = await import("@/lib/api-client");
        setTokens(tokens);
        mocks.post.mockRejectedValue({ response: { status: 401, data: { code: "UNAUTHENTICATED" } } });

        await expect(mocks.responseReject!(unauthorized())).rejects.toBeDefined();
        expect(getTokens()).toBeNull();
        expect(document.cookie).not.toContain("nepay_refresh=true");
    });

    it("A2 | a superseded refresh answer cannot overwrite newer tokens", async () => {
        let resolvePost!: (value: unknown) => void;
        mocks.post.mockImplementation(() => new Promise((resolve) => { resolvePost = resolve; }));
        const dispatchSpy = vi.spyOn(window, "dispatchEvent");
        const { setTokens, getTokens } = await import("@/lib/api-client");

        const request = mocks.responseReject!(unauthorized());
        const newer = { ...tokens, accessToken: "access-newer", refreshToken: "refresh-newer" };
        setTokens(newer);
        resolvePost({ data: { data: tokens } });

        await expect(request).resolves.toEqual({});
        expect(getTokens()).toMatchObject({ accessToken: "access-newer" });
        expect(dispatchSpy).not.toHaveBeenCalledWith(
            expect.objectContaining({ type: "nepay:tokens-refreshed" }),
        );
    });
});
