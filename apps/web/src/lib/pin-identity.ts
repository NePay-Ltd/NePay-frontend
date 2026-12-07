import { getTokens } from "./api-client";

/**
 * B7: the committed React identity can lag a refresh. Fall back to the
 * token-derived identity so the PIN-scoped flag stays with the right account.
 */
export function resolvePinFlagOwner(user: { id?: string } | null | undefined): string | undefined {
    return user?.id || getTokens()?.user?.id || undefined;
}
