import axios, { AxiosError, InternalAxiosRequestConfig } from "axios";
import { attachPaymentIdempotency } from "./idempotency";
import { AuthTokensDto } from "./types/api";
import { validateAuthTokens } from "./verification-token";
import { endSession } from "./session-events";

const BASE_URL = process.env.NEXT_PUBLIC_API_URL || "https://nepay-backend.onrender.com/api/v1";

/**
 * Cookie mode (NEXT_PUBLIC_COOKIE_AUTH=true): the refresh token lives in an
 * HttpOnly cookie the backend sets, so no script on the page can read it, and
 * the access token is held in memory only, never in localStorage. Off by
 * default: with it off this file behaves exactly as it always did. The backend
 * must have AUTH_REFRESH_COOKIE=true too, or it simply keeps returning the
 * refresh token in the response body (handled below).
 */
export const COOKIE_AUTH = process.env.NEXT_PUBLIC_COOKIE_AUTH === "true";

const AUTH_MODE_HEADERS: Record<string, string> = COOKIE_AUTH ? { "X-NePay-Auth-Mode": "cookie" } : {};

export const apiClient = axios.create({
    baseURL: BASE_URL,
    withCredentials: COOKIE_AUTH,
    headers: {
        ...AUTH_MODE_HEADERS,
        "Content-Type": "application/json",
        // Tells the backend which client this is, so staff can see whether a
        // customer signed up from the website or the mobile app
        // (User.signupPlatform). The backend only reads it at registration.
        "X-NePay-Client": "web",
    },
});

// ─── Error Extraction ─────────────────────────────────────────────────────────

/**
 * Extracts the human-readable error message from any error thrown by apiClient.
 *
 * The NePay backend always returns:
 *   { success: false, code: "CONFLICT", message: "...", traceId: "..." }
 *
 * Axios wraps this in error.response.data. Without this helper, callers
 * would see "Request failed with status 409" instead of the real message.
 *
 * Usage:
 *   onError: (err) => toast.error(getApiErrorMessage(err))
 *   catch(err) { toast.error(getApiErrorMessage(err, "Operation failed")) }
 */
export function getApiErrorMessage(
    err: unknown,
    fallback = "Something went wrong. Please try again."
): string {
    if (!err) return fallback;

    // Axios error — backend message is in error.response.data.message
    if (axios.isAxiosError(err)) {
        const backendMsg = (err.response?.data as any)?.message;
        if (typeof backendMsg === "string" && backendMsg.length > 0) {
            return backendMsg;
        }
        return err.message || fallback;
    }

    // Standard Error or ApiError (from api.ts fetch-based client)
    if (err instanceof Error && err.message) {
        return err.message;
    }

    return fallback;
}

// ─── Token Management ────────────────────────────────────────────────────────

// In cookie mode this is the only copy of the access token: gone on reload, restored from the cookie by bootstrapSession().
let memoryTokens: AuthTokensDto | null = null;

// Incremented whenever credentials are installed or removed. A refresh that
// started before the latest change must not overwrite newer session state.
let tokenGeneration = 0;

const LEGACY_KEY = "nepay-auth";

/**
 * Legacy token storage is untrusted input. Parse it through the same boundary
 * validation used at login so a truncated/foreign value cannot crash every
 * API request or unlock a half-signed-in shell.
 */
function readStoredTokens({ clearInvalid = true }: { clearInvalid?: boolean } = {}): AuthTokensDto | null {
    if (typeof window === "undefined") return null;
    try {
        const raw = localStorage.getItem(LEGACY_KEY);
        if (!raw) return null;
        const validation = validateAuthTokens(JSON.parse(raw));
        if (validation.kind !== "valid") {
            // B3: a read is not a logout. Drop only the corrupt legacy token;
            // a parked verification attempt must survive an untrusted read.
            if (clearInvalid) clearTokens({ preservePendingVerification: true });
            return null;
        }
        return validation.tokens;
    } catch {
        if (clearInvalid) clearTokens({ preservePendingVerification: true });
        return null;
    }
}

export function getTokens(): AuthTokensDto | null {
    if (COOKIE_AUTH) return memoryTokens;
    // A blocked/full localStorage still allows the current tab to stay signed in.
    if (memoryTokens) return memoryTokens;
    return readStoredTokens();
}

export function setTokens(tokens: AuthTokensDto) {
    // A new token pair supersedes any refresh currently in flight.
    tokenGeneration += 1;
    // Keep an in-memory copy in both modes: persistence is best-effort, not a
    // prerequisite for a usable session in this tab.
    memoryTokens = tokens;
    if (typeof window === "undefined") return;
    try {
        if (COOKIE_AUTH) {
            // Anything left from before cookie mode must not linger where a script can read it.
            localStorage.removeItem(LEGACY_KEY);
        } else {
            localStorage.setItem(LEGACY_KEY, JSON.stringify(tokens));
        }
    } catch {
        /* blocked/full storage: the in-memory copy above keeps this session usable */
    }
}

/** True when this browser holds a session it can use right now (replaces peeking at localStorage). */
export function hasSession(): boolean {
    if (COOKIE_AUTH) return !!memoryTokens?.accessToken;
    return !!getTokens()?.accessToken;
}

export function clearTokens(options: { preservePendingVerification?: boolean } = {}) {
    // Clearing credentials also supersedes any refresh currently in flight.
    tokenGeneration += 1;
    memoryTokens = null;
    if (typeof window === "undefined") return;

    // Each store is cleaned independently: a blocked localStorage must not
    // prevent the route flag or pending verification state from being removed.
    try {
        localStorage.removeItem(LEGACY_KEY);
    } catch {
        /* storage may be blocked */
    }
    // A bootstrap refresh probe can legitimately return "no session" while a
    // verification attempt is parked. That must not destroy the parked tokens;
    // explicit logout and definite session-end in the request interceptor still do.
    if (!options.preservePendingVerification) {
        try {
            sessionStorage.removeItem("pending_verification_tokens");
        } catch {
            /* storage may be blocked; credential cleanup still succeeds */
        }
    }
    try {
        // Every clearTokens() call means the client no longer considers itself
        // authenticated, so the nepay_refresh flag cookie middleware.ts reads
        // must go with it. Without this, a token going bad anywhere other than
        // an explicit logout() (e.g. a failed silent refresh, or a stale token
        // rejected on initial load) leaves the cookie set — middleware then
        // keeps bouncing the now-logged-out client from /login back to
        // /overview while the client bounces itself back to /login, forever.
        document.cookie = "nepay_refresh=; path=/; max-age=0";
    } catch {
        /* cookie access may be blocked; memory credentials are already gone */
    }
}

/** Max-age for the nepay_refresh routing flag: 1 day as ever, or the refresh token's 7 days in cookie mode. */
export const SESSION_FLAG_MAX_AGE_SECONDS = COOKIE_AUTH ? 7 * 86400 : 86400;

/** Emitted after a silent refresh so the customer UI can revalidate identity/cache. */
export const TOKENS_REFRESHED_EVENT = "nepay:tokens-refreshed";

function notifyTokensRefreshed(tokens: AuthTokensDto) {
    if (typeof window === "undefined") return;
    window.dispatchEvent(new CustomEvent(TOKENS_REFRESHED_EVENT, { detail: tokens }));
}

/** Only a definite answer from the server that the session is over ends it; a dropped connection or 5xx must not. */
export function isSessionOver(error: unknown): boolean {
    const status = (error as AxiosError | undefined)?.response?.status;
    return status === 400 || status === 401 || status === 403;
}

/**
 * Backend contract: both endpoints are @Public() and return a generic success
 * response. Their failures are verification-code errors, not proof that an
 * authenticated session ended, so they must never trigger refresh/clear.
 */
const PUBLIC_VERIFICATION_ENDPOINTS = [
    "/auth/verify-email",
    "/auth/resend-verification-email",
] as const;

function isPublicVerificationRequest(url: string | undefined): boolean {
    if (!url) return false;
    const path = url.split("?")[0] ?? "";
    return PUBLIC_VERIFICATION_ENDPOINTS.some(
        (endpoint) => path === endpoint || path.endsWith(endpoint),
    );
}

interface RefreshOptions {
    legacyRefreshToken?: string;
    notify?: boolean;
}

interface RefreshState {
    promise: Promise<AuthTokensDto>;
    notify: boolean;
}

interface RefreshResult {
    tokens: AuthTokensDto;
    applied: boolean;
}

let refreshState: RefreshState | null = null;

/**
 * Exchanges the refresh token (cookie, or legacy body token) for a new pair.
 * The refresh token is single-use on the backend, so every caller — bootstrap
 * and 401 recovery — must share one in-flight exchange.
 */
async function performRefresh(options: RefreshOptions): Promise<RefreshResult> {
    const generationAtStart = tokenGeneration;

    const res = await axios.post<{ success: boolean; data: unknown }>(
        `${BASE_URL}/auth/refresh`,
        COOKIE_AUTH && !options.legacyRefreshToken ? {} : { refreshToken: options.legacyRefreshToken },
        { withCredentials: COOKIE_AUTH, headers: AUTH_MODE_HEADERS },
    );

    // B2: a refresh response is untrusted until it passes the same boundary
    // validation used at login. A malformed answer must never install a session.
    const validation = validateAuthTokens(res.data?.data);
    if (validation.kind !== "valid") {
        throw new Error("Invalid refresh response");
    }

    // A login, logout, or newer refresh may have superseded this exchange while
    // the request was in flight. An older answer must not overwrite it.
    if (tokenGeneration !== generationAtStart) {
        const current = getTokens();
        if (!current) throw new Error("Superseded refresh response");
        return { tokens: current, applied: false };
    }

    setTokens(validation.tokens);
    return { tokens: validation.tokens, applied: true };
}

function refreshTokens(options: RefreshOptions = {}): Promise<AuthTokensDto> {
    if (refreshState) {
        // If any participant needs the account-switch event, emit it once when
        // the shared exchange actually installs new tokens.
        if (options.notify !== false) refreshState.notify = true;
        return refreshState.promise;
    }

    const state: RefreshState = {
        promise: null as unknown as Promise<AuthTokensDto>,
        notify: options.notify !== false,
    };
    refreshState = state;

    state.promise = performRefresh(options)
        .then((result) => {
            if (result.applied && state.notify) notifyTokensRefreshed(result.tokens);
            return result.tokens;
        })
        .finally(() => {
            if (refreshState === state) refreshState = null;
        });

    return state.promise;
}

/**
 * Cookie mode only: after a page load there is no access token in memory, so
 * get one from the HttpOnly cookie before the first request. JavaScript cannot
 * read that cookie, so the readable `nepay_refresh` route flag is not evidence
 * of a valid session: always probe the backend and let it reject an absent
 * cookie. A legacy localStorage token, if present, is migrated once.
 */
export function bootstrapSession(): Promise<boolean> {
    if (!COOKIE_AUTH || typeof window === "undefined") return Promise.resolve(hasSession());
    if (memoryTokens?.accessToken) return Promise.resolve(true);
    if (refreshState) {
        return refreshState.promise.then(() => hasSession(), () => false);
    }

    // Ignore a corrupt legacy payload without treating it as a logout: an
    // HttpOnly refresh cookie may still be perfectly usable.
    const legacy = readStoredTokens({ clearInvalid: false })?.refreshToken;

    return refreshTokens({ legacyRefreshToken: legacy, notify: false })
        .then(() => true)
        .catch((error) => {
            // A definite backend answer means there is no usable cookie session.
            // Preserve parked verification tokens: a verification page can be
            // loaded with no session at all, and that state is not a logout.
            if (isSessionOver(error)) {
                clearTokens({ preservePendingVerification: true });
            }
            return false;
        });
}

// ─── Interceptors ────────────────────────────────────────────────────────────

apiClient.interceptors.request.use(
    (config: InternalAxiosRequestConfig) => {
        const tokens = getTokens();
        if (tokens?.accessToken) {
            config.headers.Authorization = `Bearer ${tokens.accessToken}`;
        }
        return config;
    },
    (error) => Promise.reject(error)
);

apiClient.interceptors.response.use(
    (response) => response,
    async (error: AxiosError) => {
        const originalRequest = error.config as InternalAxiosRequestConfig & { _retry?: boolean };

        // ── Overwrite error.message with the backend's human-readable message ──
        // This means any catch(err) block that reads err.message will see
        // the actual backend message (e.g. "An account with this phone number
        // already exists") instead of the generic Axios "Request failed with
        // status 409". All toast.error(err.message) calls are fixed for free.
        const backendMsg = (error.response?.data as any)?.message;
        if (typeof backendMsg === "string" && backendMsg.length > 0) {
            error.message = backendMsg;
        }

        // Handle 401 Unauthorized
        if (error.response?.status === 401 && !originalRequest._retry) {

            // A login-endpoint failure, not a session expiry — let the caller's own
            // catch handler show it inline instead of hard-redirecting to /login,
            // which would wipe out that handler's state before it can render.
            const data = error.response.data as any;
            if (data?.code === "INVALID_CREDENTIALS" || data?.code === "UNAUTHENTICATED") {
                // If the request was made to an auth endpoint (like login or verify-mfa), 
                // do not attempt to refresh or redirect, let the page handle it.
                if (originalRequest.url?.includes("/auth/login") || originalRequest.url?.includes("/auth/2fa/verify-login")) {
                    return Promise.reject(error);
                }
            }

            // B16: these routes are public and non-enumerating. A 401 here is
            // not an authenticated-session failure; clearing credentials or
            // parking state would destroy a legitimate verification attempt.
            if (isPublicVerificationRequest(originalRequest.url)) {
                return Promise.reject(error);
            }

            const tokens = getTokens();
            // In cookie mode there is no token to look for: the browser holds it, and the server decides.
            if (!COOKIE_AUTH && !tokens?.refreshToken) {
                endSession("session-invalidated");
                clearTokens();
                window.location.href = "/login";
                return Promise.reject(error);
            }

            originalRequest._retry = true;

            try {
                // Bootstrap and every 401 in this tab share this single exchange.
                const newTokens = await refreshTokens({ legacyRefreshToken: tokens?.refreshToken });

                originalRequest.headers.Authorization = `Bearer ${newTokens.accessToken}`;
                return apiClient(originalRequest);
            } catch (refreshError) {
                // Only a definite "session is over" answer signs the user out; a network blip keeps the session.
                if (isSessionOver(refreshError)) {
                    endSession("session-invalidated");
                    clearTokens();
                    window.location.href = "/login";
                }
                return Promise.reject(refreshError);
            }
        }

        return Promise.reject(error);
    }
);

// Double-tap protection for payments — attached last so it sees each request's final outcome. See ./idempotency.
attachPaymentIdempotency(apiClient);
