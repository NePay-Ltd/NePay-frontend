/**
 * Temporary per-customer browser flags.
 *
 * These are one-shot/session signals, not durable preferences. They are keyed
 * by authenticated user so one account cannot consume or inherit another
 * account's flag, and the old shared keys are retired on first read.
 */

const SESSION_FLAGS = [
    "nepay-tier-cap-notice-dismissed",
    "pinJustSet",
] as const;

export type CustomerSessionFlag = typeof SESSION_FLAGS[number];

function sessionKey(name: CustomerSessionFlag, userId: string): string {
    return `${name}:${userId}`;
}

function removeLegacyKey(name: CustomerSessionFlag): void {
    try {
        sessionStorage.removeItem(name);
    } catch {
        /* storage may be blocked */
    }
}

/** Reads a flag for one account only; a legacy global flag is never honoured. */
export function readCustomerSessionFlag(name: CustomerSessionFlag, userId: string | null | undefined): boolean {
    if (!userId) return false;
    removeLegacyKey(name);
    try {
        return sessionStorage.getItem(sessionKey(name, userId)) === "1";
    } catch {
        return false;
    }
}

export function setCustomerSessionFlag(name: CustomerSessionFlag, userId: string | null | undefined): void {
    if (!userId) return;
    try {
        sessionStorage.setItem(sessionKey(name, userId), "1");
    } catch {
        /* best-effort only: the dialog/notice simply appears again */
    }
}

export function clearCustomerSessionFlag(name: CustomerSessionFlag, userId: string | null | undefined): void {
    if (!userId) return;
    try {
        sessionStorage.removeItem(sessionKey(name, userId));
    } catch {
        /* storage may be blocked */
    }
}

/** Explicit logout cleanup: never clears unrelated preferences or browser storage wholesale. */
export function clearCustomerSessionFlags(userId: string | null | undefined): void {
    if (!userId) return;
    SESSION_FLAGS.forEach((name) => {
        removeLegacyKey(name);
        clearCustomerSessionFlag(name, userId);
    });
}
