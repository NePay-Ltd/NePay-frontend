import { parsePendingVerification, validateAuthTokens } from "@/lib/verification-token";

const tokens = {
    accessToken: "access",
    refreshToken: "refresh",
    tokenType: "Bearer" as const,
    expiresIn: 3600,
    user: {
        id: "user-A",
        firstName: "Pending",
        lastName: "User",
        email: "a@example.com",
        username: "pending-user",
        phoneNumber: "08000000000",
        role: "USER",
        preferredCurrency: "NGN",
        referralCode: "REF-PENDING",
        kycVerified: true,
        emailVerified: false,
        emailReceipts: true,
        phoneVerified: true,
        createdAt: "2026-01-01T00:00:00.000Z",
    },
};

describe("pending verification token ownership", () => {
    it("P1 | accepts a token whose email matches the URL, case-insensitively", () => {
        const result = parsePendingVerification(JSON.stringify(tokens), "A@example.com");
        expect(result.kind).toBe("valid");
        if (result.kind === "valid") expect(result.tokens).toEqual(tokens);
    });

    it("P2 | rejects a token parked by a different email", () => {
        expect(parsePendingVerification(JSON.stringify(tokens), "b@example.com")).toEqual({
            kind: "mismatch",
        });
    });

    it("P3 | rejects malformed or incomplete parked state", () => {
        expect(parsePendingVerification("not-json", "a@example.com")).toEqual({ kind: "invalid" });
        expect(parsePendingVerification(JSON.stringify({ user: {} }), "a@example.com")).toEqual({
            kind: "invalid",
        });
        expect(parsePendingVerification(JSON.stringify(tokens), null)).toEqual({ kind: "invalid" });
    });

    it("P4 | reports an abandoned verification attempt as missing", () => {
        expect(parsePendingVerification(null, "a@example.com")).toEqual({ kind: "missing" });
    });

    it("P5 | rejects a parked object that is not a complete token pair", () => {
        const cases: Record<string, unknown> = {
            "missing access token": { ...tokens, accessToken: "" },
            "missing refresh token": { ...tokens, refreshToken: undefined },
            "wrong token type": { ...tokens, tokenType: "mac" },
            "bad expiry": { ...tokens, expiresIn: "3600" },
            "zero expiry": { ...tokens, expiresIn: 0 },
            "incomplete user": { ...tokens, user: { ...tokens.user, preferredCurrency: undefined } },
            "user missing id": { ...tokens, user: { ...tokens.user, id: "" } },
        };

        for (const [label, value] of Object.entries(cases)) {
            expect(parsePendingVerification(JSON.stringify(value), "a@example.com"), label).toEqual({ kind: "invalid" });
        }
    });

    it("P6 | a mismatched email still reports mismatch when the token shape is otherwise complete", () => {
        expect(parsePendingVerification(JSON.stringify(tokens), "someone-else@example.com")).toEqual({ kind: "mismatch" });
    });
});

describe("cookie-mode auth response validation", () => {
    const { refreshToken: _refreshToken, ...cookieTokens } = tokens;

    it("P7 | cookie mode accepts a response with no refresh token", () => {
        expect(validateAuthTokens(cookieTokens, null, "cookie")).toEqual({
            kind: "valid",
            tokens: cookieTokens,
        });
        expect(parsePendingVerification(JSON.stringify(cookieTokens), "a@example.com", "cookie").kind).toBe("valid");
    });

    it("P8 | token mode still rejects a response with no refresh token", () => {
        expect(validateAuthTokens(cookieTokens, null, "token")).toEqual({ kind: "invalid" });
        expect(parsePendingVerification(JSON.stringify(cookieTokens), "a@example.com", "token").kind).toBe("invalid");
    });

    it("P9 | cookie mode still validates the remaining fields and email ownership", () => {
        expect(validateAuthTokens({ ...cookieTokens, accessToken: "" }, null, "cookie")).toEqual({ kind: "invalid" });
        expect(validateAuthTokens({ ...cookieTokens, refreshToken: "" }, null, "cookie")).toEqual({ kind: "invalid" });
        expect(validateAuthTokens({ ...cookieTokens, user: { ...cookieTokens.user, id: "" } }, null, "cookie")).toEqual({ kind: "invalid" });
        expect(validateAuthTokens(cookieTokens, "b@example.com", "cookie")).toEqual({ kind: "mismatch" });
    });
});
