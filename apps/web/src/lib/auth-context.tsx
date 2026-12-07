"use client";

/**
 * AuthContext — global authentication state for the NePay app.
 *
 * Exposes: user, kycVerified, isLoading, login(), logout(), register(),
 * markKycVerified(), and a silent refreshToken() used by api.ts on 401.
 *
 * The access token is stored in the in-memory auth-store (auth-store.ts),
 * NOT in React state, so the api.ts fetch wrapper can read it synchronously.
 * The context only holds the *user profile* and *UI-relevant* auth state.
 */

import * as React from "react";
import { usePathname, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";

import { apiClient, setTokens, clearTokens, getTokens, bootstrapSession, isSessionOver, SESSION_FLAG_MAX_AGE_SECONDS, TOKENS_REFRESHED_EVENT } from "./api-client";
import { getOrCreateDeviceId } from "./device-id";
import { clearCustomerSessionFlags } from "./customer-storage";
import { clearCustomerQueries } from "./queries/query-scope";
import { beginSession, endSession, getSessionTabId, subscribeSessionEvents, type SessionEvent } from "./session-events";
import type { LoginValues, RegisterValues } from "./schemas/auth";
import type { UserResponseDto, LoginResponse, AuthTokensDto, ApiResponse } from "./types/api";
import { validateAuthTokens } from "./verification-token";

// ─── Types ────────────────────────────────────────────────────────────────────

export interface AuthContextValue {
    /** Authenticated user. Null when logged out or loading. */
    user: UserResponseDto | null;
    /**
     * True once this account has an APPROVED identity verification — derived from
     * user.kycVerified (the backend's single KYC flag since the tier-collapse
     * rework; there is no kycTier on any response anymore).
     */
    kycVerified: boolean;
    /** True while the initial session check is in-flight. */
    isLoading: boolean;
    /** True when a login/register/logout mutation is pending. */
    isMutating: boolean;

    login: (values: LoginValues) => Promise<void>;
    /** Completes a login that was paused by a 2FA challenge — see login()'s `mfaRequired` branch. */
    verifyMfa: (mfaToken: string, code: string) => Promise<void>;
    register: (values: Omit<RegisterValues, "confirmPassword" | "acceptTerms">, autoLogin?: boolean) => Promise<UserResponseDto>;
    logout: () => Promise<void>;
    /** Exposed to finalize session after external verifications (e.g. email OTP). */
    finalizeLogin: (
        data: AuthTokensDto,
        options?: { revalidate?: boolean; expectedEmail?: string | null },
    ) => Promise<void>;
    /** Locally flip kycVerified to true after a successful identity submission. */
    markKycVerified: () => void;
}

const AuthContext = React.createContext<AuthContextValue | null>(null);

/**
 * Only a same-origin relative path is a safe post-login redirect target.
 * `returnTo` comes from a URL query parameter — anyone can craft a link
 * carrying it — so accepting an absolute or protocol-relative URL here is
 * an open redirect (CWE-601): a link like
 * `/login?returnTo=https://attacker.example/fake-verify` would send a user
 * straight to an attacker's page immediately after a real, successful
 * login. Browsers also treat a leading backslash as a forward slash, so
 * `/\evil.com` and `\/evil.com` are rejected the same way `//evil.com` is.
 */
function safeReturnTo(value: string | null): string {
    const fallback = "/overview";
    if (!value || !/^\/(?!\/|\\)/.test(value)) {
        return fallback;
    }
    return value;
}

/** Pages where a cross-tab logout must not hijack navigation. */
function isPublicAuthPath(pathname: string): boolean {
    return pathname === "/"
        || pathname === "/login"
        || pathname === "/register"
        || pathname === "/verify-mfa"
        || pathname === "/verify-email"
        || pathname === "/forgot-password"
        || pathname === "/reset-password";
}

function identityIds(
    ...values: Array<string | null | undefined>
): string[] {
    return [...new Set(values.filter((value): value is string => !!value && value.trim() !== ""))];
}

// ─── Provider ─────────────────────────────────────────────────────────────────

export function AuthProvider({ children }: { children: React.ReactNode }) {
    const router = useRouter();
    const pathname = usePathname();
    const queryClient = useQueryClient();

    const [user, setUser] = React.useState<UserResponseDto | null>(null);
    const [isLoading, setIsLoading] = React.useState(true);
    const [isMutating, setIsMutating] = React.useState(false);
    const userRef = React.useRef<UserResponseDto | null>(null);

    /*
     * Every identity transition bumps this epoch. An async /users/me answer
     * records the epoch when it starts and only installs itself while that
     * epoch is still current, so a slow response for an older account cannot
     * overwrite a newer login, logout or refresh.
     */
    const identityEpochRef = React.useRef(0);

    /*
     * True until the initial /users/me check settles. A refresh event arriving
     * in this window belongs to the session being restored, not to a second
     * account taking over, so it must not start an epoch transition.
     */
    const isBootstrappingRef = React.useRef(true);

    /* Cross-tab events can arrive while a tab is hidden. Revalidation happens
     * once it becomes visible, never by installing credentials from the event. */
    const needsRevalidationRef = React.useRef(false);
    const revalidationPromiseRef = React.useRef<Promise<void> | null>(null);

    /** State and ref must move together: waiting for React's effect left a race window. */
    const commitUser = React.useCallback((next: UserResponseDto | null) => {
        userRef.current = next;
        setUser(next);
    }, []);

    const beginIdentityTransition = React.useCallback(() => {
        identityEpochRef.current += 1;
        return identityEpochRef.current;
    }, []);

    const clearFlagsForIdentities = React.useCallback((ids: Array<string | null | undefined>) => {
        identityIds(...ids).forEach((id) => clearCustomerSessionFlags(id));
    }, []);

    /** Resolve the account that owns current flags from committed or token identity. */
    const currentIdentityIds = React.useCallback(() =>
        identityIds(userRef.current?.id, getTokens()?.user?.id),
    [getTokens]);

    /**
     * Rebuild identity from the backend, never from an event payload. Guarded
     * by both the identity epoch and a single in-flight promise so delayed
     * responses and multiple visible tabs cannot restore an invalid session.
     */
    const revalidateIdentity = React.useCallback(async (epoch: number) => {
        if (isBootstrappingRef.current) {
            needsRevalidationRef.current = true;
            return;
        }
        if (revalidationPromiseRef.current) return revalidationPromiseRef.current;
        if (typeof document !== "undefined" && document.visibilityState !== "visible") {
            needsRevalidationRef.current = true;
            return;
        }

        const promise = (async () => {
            try {
                if (!getTokens()?.accessToken) {
                    const restored = await bootstrapSession();
                    if (!restored || !getTokens()?.accessToken) {
                        if (epoch === identityEpochRef.current) commitUser(null);
                        return;
                    }
                }
                if (epoch !== identityEpochRef.current) return;
                const res = await apiClient.get<ApiResponse<UserResponseDto>>("/users/me");
                if (epoch === identityEpochRef.current) {
                    commitUser(res.data.data);
                }
            } catch (error) {
                if (epoch !== identityEpochRef.current) return;
                if (isSessionOver(error)) {
                    // Tell every tab that this lineage is no longer usable.
                    endSession("session-invalidated");
                    clearFlagsForIdentities(currentIdentityIds());
                    clearTokens({ preservePendingVerification: true });
                    commitUser(null);
                    void clearCustomerQueries(queryClient);
                }
            } finally {
                needsRevalidationRef.current = false;
                revalidationPromiseRef.current = null;
            }
        })();

        revalidationPromiseRef.current = promise;
        return promise;
    }, [apiClient, bootstrapSession, clearFlagsForIdentities, clearTokens, commitUser, currentIdentityIds, endSession, getTokens, isSessionOver, queryClient]);

    /** Applies a cross-tab logout or definite invalidation to this tab. */
    const applySessionEnd = React.useCallback(async (event: SessionEvent) => {
        const isLocal = event.sourceId === getSessionTabId();
        const isExplicitLogout = event.type === "signed-out";
        const epoch = beginIdentityTransition();
        clearFlagsForIdentities(currentIdentityIds());
        clearTokens({ preservePendingVerification: !isExplicitLogout });
        commitUser(null);
        await clearCustomerQueries(queryClient);
        if (epoch !== identityEpochRef.current) return;
        // The originating tab owns its own navigation. Other tabs leaves
        // public verification/auth pages alone.
        if (!isLocal && !isPublicAuthPath(pathname)) {
            router.replace("/login");
        }
    }, [beginIdentityTransition, clearFlagsForIdentities, clearTokens, commitUser, currentIdentityIds, pathname, queryClient, router]);

    /** Applies a login/account change from another tab without installing its tokens. */
    const applyAccountChanged = React.useCallback(async () => {
        const epoch = beginIdentityTransition();
        clearFlagsForIdentities(currentIdentityIds());
        clearTokens({ preservePendingVerification: true });
        commitUser(null);
        await clearCustomerQueries(queryClient);
        if (epoch !== identityEpochRef.current) return;
        // Hidden tabs and tabs still bootstrapping clear immediately but defer
        // backend revalidation until they can safely render the new identity.
        if (isBootstrappingRef.current
            || (typeof document !== "undefined" && document.visibilityState !== "visible")) {
            needsRevalidationRef.current = true;
            return;
        }
        await revalidateIdentity(epoch);
    }, [beginIdentityTransition, clearFlagsForIdentities, clearTokens, commitUser, currentIdentityIds, queryClient, revalidateIdentity]);

    /*
     * A silent refresh in cookie mode can resolve to a different account (for
     * example, after another tab logged in). Treat that as an account switch:
     * hide the previous identity, drop its cache, and revalidate with /users/me.
     */
    React.useEffect(() => {
        const onTokensRefreshed = async (event: Event) => {
            // Bootstrap owns identity restoration. Any refresh in this window is
            // already covered by its /users/me request and must not bump the epoch.
            if (isBootstrappingRef.current) return;

            const tokens = (event as CustomEvent<AuthTokensDto>).detail;
            if (!tokens?.user?.id || tokens.user.id === userRef.current?.id) return;

            // requestRefresh() stores tokens before emitting this event. If a
            // newer login has already replaced them, this is a stale refresh
            // answer and must not start another identity transition.
            const currentTokens = getTokens();
            if (!currentTokens || currentTokens.accessToken !== tokens.accessToken) return;

            const epoch = beginIdentityTransition();
            // requestRefresh() has already installed the new tokens, so the
            // committed React identity is the only reliable departing account.
            clearFlagsForIdentities([userRef.current?.id]);
            commitUser(null);
            await clearCustomerQueries(queryClient);
            // A newer login/logout/refresh may have superseded this switch while the cache was being cleared.
            if (epoch !== identityEpochRef.current) return;
            // Tell other tabs the cookie session now belongs to a different
            // account. Only the opaque lineage is broadcast; identity is still
            // re-read from the backend below.
            beginSession("account-changed");

            try {
                const res = await apiClient.get<ApiResponse<UserResponseDto>>("/users/me");
                if (epoch === identityEpochRef.current) {
                    commitUser(res.data.data);
                }
            } catch (error) {
                if (epoch === identityEpochRef.current && isSessionOver(error)) {
                    endSession("session-invalidated");
                    clearTokens();
                    commitUser(null);
                }
            }
        };

        window.addEventListener(TOKENS_REFRESHED_EVENT, onTokensRefreshed as EventListener);
        return () => window.removeEventListener(TOKENS_REFRESHED_EVENT, onTokensRefreshed as EventListener);
    }, [queryClient, beginIdentityTransition, beginSession, clearFlagsForIdentities, commitUser, endSession]);

    React.useEffect(() => {
        let cancelled = false;
        isBootstrappingRef.current = true;
        const epoch = identityEpochRef.current;
        (async () => {
            try {
                // Cookie mode: trade the HttpOnly cookie for an in-memory access token first (no-op otherwise).
                await bootstrapSession();
                if (cancelled || epoch !== identityEpochRef.current) return;

                // A remount (or StrictMode double-effect) can find cache entries
                // from a previous identity. Drop all customer data before the
                // authoritative profile request, so nothing renders under a
                // half-restored session.
                await clearCustomerQueries(queryClient);
                if (cancelled || epoch !== identityEpochRef.current) return;

                const tokens = getTokens();
                if (tokens?.accessToken) {
                    const res = await apiClient.get<ApiResponse<UserResponseDto>>("/users/me");
                    if (!cancelled && epoch === identityEpochRef.current) {
                        // The server response is the only authoritative identity.
                        // Never render tokens.user as a freshly verified profile.
                        commitUser(res.data.data);
                    }
                } else if (!cancelled && epoch === identityEpochRef.current) {
                    commitUser(null);
                }
            } catch (error) {
                if (!cancelled && epoch === identityEpochRef.current) {
                    // Network failures and 5xx responses are not proof that the
                    // session ended. Keep the stored credentials; /users/me stays
                    // the only source of a rendered identity when it recovers.
                    if (isSessionOver(error)) {
                        clearTokens();
                        commitUser(null);
                    }
                }
            } finally {
                if (!cancelled) {
                    isBootstrappingRef.current = false;
                    setIsLoading(false);
                    // A cross-tab login/account change can arrive before the
                    // first /users/me settles. Revalidate now that the startup
                    // guard is lifted; the event never installed credentials.
                    if (needsRevalidationRef.current) {
                        void revalidateIdentity(identityEpochRef.current);
                    }
                }
            }
        })();
        return () => { cancelled = true; };
    }, [queryClient, commitUser, revalidateIdentity]);

    /*
     * Cross-tab lifecycle notifications only. The payload contains no
     * credentials or identity, so a receiving tab can never install a session
     * from an event: it either drops state (end) or revalidates via the backend.
     */
    React.useEffect(() => {
        const onSessionEvent = (event: SessionEvent) => {
            // The originating tab has already applied its own transition.
            if (event.sourceId === getSessionTabId()) return;
            if (event.type === "signed-out" || event.type === "session-invalidated") {
                void applySessionEnd(event);
            } else {
                void applyAccountChanged();
            }
        };
        const unsubscribe = subscribeSessionEvents(onSessionEvent);

        const onVisibilityChange = () => {
            if (!needsRevalidationRef.current) return;
            if (typeof document !== "undefined" && document.visibilityState !== "visible") return;
            void revalidateIdentity(identityEpochRef.current);
        };
        document.addEventListener("visibilitychange", onVisibilityChange);
        if (needsRevalidationRef.current) onVisibilityChange();

        return () => {
            unsubscribe();
            document.removeEventListener("visibilitychange", onVisibilityChange);
        };
    }, [applyAccountChanged, applySessionEnd, revalidateIdentity]);

    /** Shared by login(), verifyMfa() and finalizeLogin() — all end with a real token pair. */
    const completeLogin = React.useCallback(async (
        data: AuthTokensDto,
        options?: { revalidate?: boolean; expectedEmail?: string | null },
    ) => {
        // The finalization boundary validates the full response shape for the
        // active auth mode and, when the caller knows which email initiated
        // verification, token ownership.
        const validation = validateAuthTokens(data, options?.expectedEmail);
        if (validation.kind !== "valid") {
            try {
                sessionStorage.removeItem("pending_verification_tokens");
            } catch {
                /* storage may be blocked; rejecting the session still succeeds */
            }
            throw new Error(
                validation.kind === "mismatch"
                    ? "This verification does not belong to the supplied email."
                    : "Invalid authentication response.",
            );
        }
        const tokens = validation.tokens;

        // Cancel in-flight requests first, then drop every customer cache
        // entry. A previous account's response must not land after the new
        // identity is installed and repopulate its cache. Bumping the epoch
        // first also invalidates any /users/me still in flight from bootstrap
        // or a silent refresh.
        const epoch = beginIdentityTransition();
        await clearCustomerQueries(queryClient);
        if (epoch !== identityEpochRef.current) return;

        setTokens(tokens);
        commitUser(tokens.user);
        // Publish only after local credentials are installed. Other tabs drop
        // stale state and revalidate; they never receive these credentials.
        beginSession("signed-in");

        // Email verification is a public endpoint that only flips a boolean;
        // the pending token pair stays valid. Revalidating here makes the
        // freshly verified profile authoritative, exactly as on bootstrap.
        // A transient failure must never undo an already-successful login.
        if (options?.revalidate) {
            try {
                const res = await apiClient.get<ApiResponse<UserResponseDto>>("/users/me");
                if (epoch === identityEpochRef.current) {
                    commitUser(res.data.data);
                }
            } catch {
                /* No authoritative profile is available; keep the token response identity. */
            }
            // The revalidation await is another chance for a newer transition
            // to take over. Do not write cookies or navigate on its behalf.
            if (epoch !== identityEpochRef.current) return;
        }

        // A successful login makes any earlier pending verification attempt
        // irrelevant — never let it finalize a different session later.
        try {
            sessionStorage.removeItem("pending_verification_tokens");
        } catch {
            /* storage may be blocked; login itself still succeeds */
        }

        document.cookie = `nepay_refresh=true; path=/; max-age=${SESSION_FLAG_MAX_AGE_SECONDS}`;
        toast.success(`Welcome back, ${tokens.user.firstName}!`);

        const searchParams = new URLSearchParams(window.location.search);
        /*
         * Keep AuthProvider mounted. A document navigation reset `user` to
         * null, so the destination shell rendered its fallback identity until
         * /users/me resolved. A client-side navigation preserves the profile we
         * just received in the login response; the refresh flag cookie is set
         * above, so middleware still sees an authenticated request.
         */
        router.replace(safeReturnTo(searchParams.get("returnTo")));
    }, [router, queryClient, beginIdentityTransition, beginSession, commitUser]);

    const login = React.useCallback(
        async (values: LoginValues) => {
            const epoch = identityEpochRef.current;
            setIsMutating(true);
            try {
                const res = await apiClient.post<ApiResponse<LoginResponse>>("/auth/login", {
                    email: values.identifier,
                    password: values.password,
                });
                // A logout/refresh that happened while the credentials were in
                // flight owns the session now. Ignore this older answer.
                if (epoch !== identityEpochRef.current) return;

                const data = res.data.data;

                if ('mfaRequired' in data) {
                    toast.info("Two-factor authentication required.");
                    const returnTo = new URLSearchParams(window.location.search).get("returnTo");
                    const params = new URLSearchParams({ token: data.mfaToken });
                    if (returnTo) params.set("returnTo", returnTo);
                    router.push(`/verify-mfa?${params.toString()}`);
                    return;
                }

                if ('user' in data && data.user.emailVerified === false) {
                    // These tokens are a pending verification attempt, not an
                    // authenticated session. Drop any identity/cache left by an
                    // earlier account before parking them for /verify-email.
                    const parkedEpoch = beginIdentityTransition();
                    commitUser(null);
                    await clearCustomerQueries(queryClient);
                    if (parkedEpoch !== identityEpochRef.current) return;
                    clearTokens();

                    toast.info("Please verify your email address to continue.");
                    try {
                        // Automatically resend a fresh code when they hit this block
                        await apiClient.post("/auth/resend-verification-email", { email: data.user.email });
                    } catch (e) {
                        // Ignore resend errors (could be rate limited, that's fine)
                    }
                    // The resend await is another handover point: never park an
                    // older account's pending tokens on top of a newer session.
                    if (parkedEpoch !== identityEpochRef.current) return;
                    // Replace, never append to, a pending verification from an
                    // earlier login attempt.
                    try {
                        sessionStorage.removeItem("pending_verification_tokens");
                        sessionStorage.setItem("pending_verification_tokens", JSON.stringify(data));
                    } catch {
                        toast.error("Browser storage is unavailable; email verification cannot continue.");
                        throw new Error("Pending verification storage unavailable");
                    }
                    router.push(`/verify-email?email=${encodeURIComponent(data.user.email)}`);
                    return;
                }

                await completeLogin(data as AuthTokensDto);
            } catch (err: any) {
                // ACCOUNT_SUSPENDED and INVALID_CREDENTIALS are shown inline by the
                // login page itself (a persistent banner / field error respectively)
                // — a toast here would be redundant, and for a suspended account is
                // actively harmful: toasts auto-dismiss, so a message the user needs
                // to actually act on (contact support) must not be a toast.
                const code = err.response?.data?.code;
                if (code !== "ACCOUNT_SUSPENDED" && code !== "INVALID_CREDENTIALS") {
                    const msg = err.response?.data?.message || "Invalid credentials.";
                    toast.error(msg);
                }
                throw err;
            } finally {
                setIsMutating(false);
            }
        },
        [router, completeLogin, queryClient, beginIdentityTransition, commitUser],
    );

    const verifyMfa = React.useCallback(
        async (mfaToken: string, code: string) => {
            const epoch = identityEpochRef.current;
            setIsMutating(true);
            try {
                const res = await apiClient.post<ApiResponse<AuthTokensDto>>("/auth/2fa/verify-login", {
                    mfaToken,
                    code,
                });
                if (epoch !== identityEpochRef.current) return;

                await completeLogin(res.data.data);
            } catch (err: any) {
                // No toast here — the verify-mfa page shows a wrong-code error
                // inline next to the input, the same way login() and the login
                // page split password errors between setError and toast.
                throw err;
            } finally {
                setIsMutating(false);
            }
        },
        [completeLogin],
    );

    const register = React.useCallback(
        async (values: Omit<RegisterValues, "confirmPassword" | "acceptTerms">) => {
            setIsMutating(true);
            try {
                const res = await apiClient.post<ApiResponse<UserResponseDto>>("/auth/register", {
                    firstName: values.firstName,
                    lastName: values.lastName,
                    email: values.email,
                    username: values.username,
                    phoneNumber: values.phone,
                    password: values.password,
                    // Best-effort fraud signal
                    deviceId: getOrCreateDeviceId() ?? undefined,
                    referralCode: values.referralCode || undefined,
                    referredByMarketerCode: values.referredByMarketerCode || undefined,
                    hearAboutUs: values.hearAboutUs || undefined,
                    hearAboutUsOther: values.hearAboutUsOther || undefined,
                });
                
                const user = res.data.data;
                return user;
            } catch (err: any) {
                const msg = err.response?.data?.message || "Registration failed. Please try again.";
                toast.error(msg);
                throw err;
            } finally {
                setIsMutating(false);
            }
        },
        [],
    );

    const logout = React.useCallback(async () => {
        // Own the epoch before the network call: if a newer login starts while
        // the logout POST is in flight, this whole operation becomes stale.
        const epoch = beginIdentityTransition();
        setIsMutating(true);
        try {
            await apiClient.post("/auth/logout");
        } catch {
            // Ignore errors on logout (e.g., token already invalid)
        }
        if (epoch !== identityEpochRef.current) {
            setIsMutating(false);
            return;
        }

        // Cancel and remove customer data before clearing credentials so a
        // late response cannot survive into the next session.
        try {
            await clearCustomerQueries(queryClient);
        } catch {
            // Cache cleanup is best effort; credential cleanup must still happen.
        }
        if (epoch !== identityEpochRef.current) {
            setIsMutating(false);
            return;
        }
        // One-shot customer flags must not outlive the account that set them.
        // React identity can be null while tokens still carry the account.
        clearFlagsForIdentities(currentIdentityIds());
        clearTokens();
        commitUser(null);
        // Broadcast an authoritative end after local state is already gone.
        // The event carries no identity or credential and is not re-published.
        endSession("signed-out");
        try {
            sessionStorage.removeItem("pending_verification_tokens");
        } catch {
            /* storage may be blocked; local session is still cleared */
        }
        setIsMutating(false);
        toast.info("You have been signed out.");
        router.push("/login");
    }, [router, queryClient, beginIdentityTransition, clearFlagsForIdentities, commitUser, currentIdentityIds, endSession]);

    // ── Mark KYC verified ───────────────────────────────────────────────────
    const markKycVerified = React.useCallback(() => {
        // Read the ref, not React state: state may not have committed the last
        // identity change yet, and flipping KYC on the wrong account would be worse.
        const current = userRef.current;
        if (!current) return;
        // Bump the epoch so any /users/me request already in flight is no
        // longer allowed to re-install its older KYC flag over this update.
        beginIdentityTransition();
        commitUser({ ...current, kycVerified: true });
    }, [beginIdentityTransition, commitUser]);

    const value: AuthContextValue = {
        user,
        kycVerified: user?.kycVerified ?? false,
        isLoading,
        isMutating,
        login,
        verifyMfa,
        register,
        logout,
        finalizeLogin: completeLogin,
        markKycVerified,
    };

    return (
        <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
    );
}

// ─── Hook ─────────────────────────────────────────────────────────────────────

export function useAuth(): AuthContextValue {
    const ctx = React.useContext(AuthContext);
    if (!ctx) {
        throw new Error("useAuth must be used inside <AuthProvider>");
    }
    return ctx;
}
