import type { AuthTokensDto, UserResponseDto } from "./types/api";

export type PendingVerificationResult =
    | { kind: "valid"; tokens: AuthTokensDto }
    | { kind: "missing" }
    | { kind: "invalid" }
    | { kind: "mismatch" };

export type AuthTokensValidationResult =
    | { kind: "valid"; tokens: AuthTokensDto }
    | { kind: "invalid" }
    | { kind: "mismatch" };

/** Backend contract: cookie mode removes refreshToken from the response body. */
export type AuthResponseMode = "token" | "cookie";

function currentAuthResponseMode(): AuthResponseMode {
    // Next inlines this public env value at build time; reading it here keeps
    // the same boundary usable by login, MFA and parked verification tokens.
    return process.env.NEXT_PUBLIC_COOKIE_AUTH === "true" ? "cookie" : "token";
}

function isNonEmptyString(value: unknown): value is string {
    return typeof value === "string" && value.trim() !== "";
}

/** Every field of UserResponseDto the app relies on, matching the backend DTO. */
function isUserResponse(value: unknown): value is UserResponseDto {
    if (!value || typeof value !== "object") return false;
    const user = value as Record<string, unknown>;
    return isNonEmptyString(user.id)
        && isNonEmptyString(user.firstName)
        && isNonEmptyString(user.lastName)
        && isNonEmptyString(user.email)
        && isNonEmptyString(user.username)
        && isNonEmptyString(user.phoneNumber)
        && isNonEmptyString(user.role)
        && isNonEmptyString(user.preferredCurrency)
        && isNonEmptyString(user.referralCode)
        && typeof user.kycVerified === "boolean"
        && typeof user.emailVerified === "boolean"
        && typeof user.emailReceipts === "boolean"
        && typeof user.phoneVerified === "boolean"
        && isNonEmptyString(user.createdAt);
}

/**
 * Full auth response shape before a response is trusted. Token mode requires
 * a refresh token; cookie mode deliberately does not, because the backend
 * moves it into an HttpOnly cookie and strips it from the body. Every other
 * field stays mandatory in both modes.
 */
function isAuthTokens(value: unknown, mode: AuthResponseMode): value is AuthTokensDto {
    if (!value || typeof value !== "object") return false;
    const tokens = value as Record<string, unknown>;
    const refreshTokenOk = mode === "cookie"
        ? tokens.refreshToken === undefined || isNonEmptyString(tokens.refreshToken)
        : isNonEmptyString(tokens.refreshToken);

    return isNonEmptyString(tokens.accessToken)
        && refreshTokenOk
        && tokens.tokenType === "Bearer"
        && typeof tokens.expiresIn === "number"
        && Number.isFinite(tokens.expiresIn)
        && tokens.expiresIn > 0
        && isUserResponse(tokens.user);
}

/**
 * Shared boundary validation for any auth response about to establish a session.
 * When an expected email is supplied, ownership is checked here too so callers
 * cannot accidentally finalize another account's tokens.
 */
export function validateAuthTokens(
    value: unknown,
    expectedEmail?: string | null,
    mode: AuthResponseMode = currentAuthResponseMode(),
): AuthTokensValidationResult {
    if (!isAuthTokens(value, mode)) return { kind: "invalid" };
    if (expectedEmail && value.user.email.toLowerCase() !== expectedEmail.toLowerCase()) {
        return { kind: "mismatch" };
    }
    return { kind: "valid", tokens: value };
}

/**
 * Validates that a parked login response is complete for the active auth mode
 * and actually belongs to the email on the /verify-email URL. A token left by
 * an earlier attempt must never finalize a different account's verification.
 */
export function parsePendingVerification(
    raw: string | null,
    email: string | null,
    mode: AuthResponseMode = currentAuthResponseMode(),
): PendingVerificationResult {
    if (!email) return { kind: "invalid" };
    if (!raw) return { kind: "missing" };

    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return { kind: "invalid" };
    }

    const validation = validateAuthTokens(parsed, email, mode);
    if (validation.kind !== "valid") return validation;
    return { kind: "valid", tokens: validation.tokens };
}
