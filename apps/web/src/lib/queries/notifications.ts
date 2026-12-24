/**
 * Notifications — derived from real ledger data.
 *
 * The backend has no dedicated customer notification endpoint; notifications
 * are synthesised from the user's actual ledger entries so that every
 * notification reflects a real event (deposit, withdrawal, referral reward,
 * KYC approval, utility purchase, etc.) rather than fabricated mock data.
 *
 * Unread state is managed in localStorage, namespaced by authenticated user,
 * so it survives refreshes without leaking read IDs across accounts on a
 * shared browser — an acceptable trade-off until a real server-side
 * read-tracking endpoint is built.
 */

import { useInfiniteQuery, useQuery, useMutation, useQueryClient, type InfiniteData, type Query } from "@tanstack/react-query";
import { apiClient } from "@/lib/api-client";
import { LedgerEntryDto, ApiPaginated, ApiResponse } from "@/lib/types/api";
import { toast } from "sonner";
import { useCustomerQueryScope } from "./use-customer-query";

// ─── Types ────────────────────────────────────────────────────────────────────

export type NotificationType = "deposit" | "transfer" | "referral" | "kyc" | "utility" | "gift_card" | "flight" | "security" | "credit";

export interface Notification {
    id: string;
    type: NotificationType;
    title: string;
    body: string;
    timestamp: string;
    read: boolean;
}

export interface PaginatedNotifications {
    items: Notification[];
    nextCursor: string | null;
    /** Raw page number so we can fetch the next page of ledger entries. */
    nextPage: number | null;
}

// ─── Local read-state helpers ─────────────────────────────────────────────────

/** Pre-isolation, account-agnostic read state. No current code reads or writes it. */
export const LEGACY_NOTIFICATION_READ_KEY = "nepay-read-notifs";

/**
 * Drops the old globally shared key. It is an exact-key removal, so the
 * per-user keys (`nepay-read-notifs:<userId>`) are never touched.
 */
export function clearLegacyNotificationReadState(): void {
    try {
        localStorage.removeItem(LEGACY_NOTIFICATION_READ_KEY);
    } catch {
        /* storage may be blocked; no legacy state is usable either way */
    }
}

export function notificationReadKey(userId: string | null): string | null {
    return userId ? `nepay-read-notifs:${userId}` : null;
}

interface StoredReadState {
    /** False only when localStorage itself could not be read. */
    available: boolean;
    /** Null when this user has no persisted record yet. */
    raw: string | null;
}

/** Reads only the namespaced key, after retiring any legacy shared state. */
function readStoredReadState(userId: string | null): StoredReadState {
    clearLegacyNotificationReadState();
    const key = notificationReadKey(userId);
    if (!key) return { available: false, raw: null };
    try {
        // localStorage, not sessionStorage: a counter that forgets what you have read every time you reopen the site is useless.
        return { available: true, raw: localStorage.getItem(key) };
    } catch {
        return { available: false, raw: null };
    }
}

/**
 * First visit (or unusable storage) means the current window is already seen.
 * Only the badge query persists that baseline; the list must not independently
 * initialize it or show those rows as unread before the seed lands.
 */
function readStateForListing(userId: string | null): {
    state: NotificationReadState;
    treatAllAsRead: boolean;
} {
    const stored = readStoredReadState(userId);
    return {
        state: parseNotificationReadState(stored.raw),
        treatAllAsRead: !stored.available || stored.raw === null,
    };
}

export interface NotificationReadState {
    /** Explicit IDs, including the original array-only format from before the cursor existed. */
    ids: Set<string>;
    /** Timestamp cursor: every entry at or before it is read, including pages never loaded in this tab. */
    readBefore: number | null;
}

function isTimestamp(value: unknown): value is string {
    return typeof value === "string" && Number.isFinite(Date.parse(value));
}

/** Never trust the shape of browser storage: normalize anything usable, ignore everything else. */
export function parseNotificationReadState(raw: string | null): NotificationReadState {
    const empty: NotificationReadState = { ids: new Set(), readBefore: null };
    if (!raw) return empty;

    let parsed: unknown;
    try {
        parsed = JSON.parse(raw);
    } catch {
        return empty;
    }

    // Original format: ["ledger-id", ...]
    if (Array.isArray(parsed)) {
        empty.ids = new Set(parsed.filter((id): id is string => typeof id === "string" && id.length > 0));
        return empty;
    }
    if (!parsed || typeof parsed !== "object") return empty;

    const state = parsed as Record<string, unknown>;
    if (Array.isArray(state.ids)) {
        empty.ids = new Set(state.ids.filter((id): id is string => typeof id === "string" && id.length > 0));
    }
    if (isTimestamp(state.readBefore)) {
        empty.readBefore = Date.parse(state.readBefore);
    }
    return empty;
}

export function isNotificationRead(
    entry: Pick<LedgerEntryDto, "id" | "createdAt">,
    state: NotificationReadState,
): boolean {
    if (state.ids.has(entry.id)) return true;
    const createdAt = Date.parse(entry.createdAt);
    return state.readBefore !== null && Number.isFinite(createdAt) && createdAt <= state.readBefore;
}

function getReadState(userId: string | null): NotificationReadState {
    return parseNotificationReadState(readStoredReadState(userId).raw);
}

/** Returns false only when persistence actually failed, so the mutation can roll back honestly. */
function saveReadState(userId: string | null, state: NotificationReadState): boolean {
    const key = notificationReadKey(userId);
    if (!key) return false;
    try {
        localStorage.setItem(key, JSON.stringify({
            ids: [...state.ids],
            readBefore: state.readBefore === null ? null : new Date(state.readBefore).toISOString(),
        }));
        return true;
    } catch {
        return false;
    }
}

/** Read-modify-write against the latest stored value so concurrent updates cannot drop IDs. */
function addReadIds(
    userId: string | null,
    ids: readonly string[],
    readBefore: string | null = null,
): boolean {
    const next = getReadState(userId);
    ids.forEach((id) => next.ids.add(id));
    if (isTimestamp(readBefore)) {
        const timestamp = Date.parse(readBefore);
        if (next.readBefore === null || timestamp > next.readBefore) next.readBefore = timestamp;
    }
    return saveReadState(userId, next);
}

// ─── Ledger → Notification mapper ────────────────────────────────────────────

function ledgerToNotification(
    entry: LedgerEntryDto,
    readState: NotificationReadState,
    treatAllAsRead = false,
): Notification {
    const desc = entry.description ?? "";
    /** Who sent a deposit / who a transfer went to, when the backend knows. */
    const sender = entry.counterparty?.name?.trim() || null;
    const amount = parseFloat(entry.amount).toLocaleString("en-NG", { style: "currency", currency: "NGN", minimumFractionDigits: 2 });

    let type: NotificationType;
    let title: string;
    let body: string;

    switch (entry.type) {
        case "DEPOSIT":
        case "BANK_DEPOSIT":
        case "FCY_CONVERSION_CREDIT":
            type = "deposit";
            title = entry.type === "FCY_CONVERSION_CREDIT" ? "Foreign payment received" : "Money received";
            body = sender
                ? `${amount} received from ${sender} has been added to your wallet.`
                : `${amount} has been credited to your wallet.`;
            break;

        case "WITHDRAWAL": {
            type = "transfer";
            const status = entry.status ?? "success";
            if (entry.direction === "CREDIT") {
                title = "Transfer refunded";
                body = `${amount} from a transfer that did not go through was returned to your wallet.`;
            } else if (status === "failed") {
                title = "Transfer failed";
                body = `${amount} did not go through. The amount has been returned to your wallet.`;
            } else {
                title = status === "pending" ? "Transfer processing" : "Transfer successful";
                const to = sender
                    ? `${sender}${entry.counterparty?.bank ? ` at ${entry.counterparty.bank}` : ""}`
                    : "the bank account you chose";
                body = status === "pending" ? `${amount} is on its way to ${to}.` : `${amount} sent to ${to}.`;
            }
            break;
        }

        case "REFERRAL_REWARD":
            type = "referral";
            title = "Referral reward";
            body = `${amount} earned from your referral network.`;
            break;

        case "UTILITY_PURCHASE": {
            type = "utility";
            const d = desc.toLowerCase();
            if (d.includes("airtime") || d.includes("vtu")) {
                title = "Airtime purchase";
            } else if (d.includes("data")) {
                title = "Data purchase";
            } else if (d.includes("electricity") || d.includes("power") || d.includes("disco")) {
                title = "Electricity token";
            } else if (d.includes("tv") || d.includes("cable") || d.includes("dstv") || d.includes("gotv")) {
                title = "TV subscription";
            } else {
                title = "Bill payment";
            }
            body = desc || `${amount} deducted for utility payment.`;
            break;
        }

        case "GIFT_CARD_SALE":
            type = "gift_card";
            title = "Gift card sold";
            body = `${amount} credited for your gift card submission.`;
            break;

        case "FLIGHT_BOOKING":
            type = "flight";
            title = "Flight booked";
            body = `${amount} deducted for your flight booking.`;
            break;

        case "PROMO_CREDIT":
        case "GOODWILL_CREDIT":
            type = "credit";
            title = "Promotional credit";
            body = `${amount} credited to your wallet.${desc ? ` ${desc}` : ""}`;
            break;

        case "CASHBACK":
            type = "credit";
            title = "Cashback received";
            body = `${amount} cashback added to your wallet.`;
            break;

        case "ADMIN_ADJUSTMENT":
        case "ERROR_CORRECTION":
            type = entry.direction === "CREDIT" ? "credit" : "transfer";
            title = entry.direction === "CREDIT" ? "Account credit" : "Account debit";
            body = desc || `${amount} ${entry.direction === "CREDIT" ? "added to" : "deducted from"} your wallet.`;
            break;

        default:
            type = "credit";
            title = "Account activity";
            body = desc || `${amount} ${entry.direction === "CREDIT" ? "received" : "sent"}.`;
    }

    // On first visit the badge owns the one-time seed; loaded rows must agree with it.
    const read = treatAllAsRead || isNotificationRead(entry, readState);

    return { id: entry.id, type, title, body, timestamp: entry.createdAt, read };
}

// ─── Query Keys ───────────────────────────────────────────────────────────────

export const notificationKeys = {
    all: ["notifications"] as const,
    list: () => [...notificationKeys.all, "list"] as const,
    unreadCount: () => [...notificationKeys.all, "unreadCount"] as const,
};

/**
 * `scope()` appends `["customer", userId]` to the full key, so the scoped
 * aggregate prefix does not prefix-match the scoped list/count keys. Match the
 * real shape explicitly instead of changing every Phase 1 query key.
 */
function matchesUserNotificationQuery(query: Query, userId: string): boolean {
    const key = query.queryKey;
    return key[0] === "notifications"
        && (key[1] === "list" || key[1] === "unreadCount")
        && key[2] === "customer"
        && key[3] === userId;
}

const LIMIT = 20;

/** How many recent entries the badge looks at. The bell shows "99+" past this, so it never claims a precise number it can't back. */
export const UNREAD_COUNT_WINDOW = 100;

/**
 * Cached shape behind the numeric badge. Keeping the IDs and newest timestamp
 * alongside the count lets Mark All as Read cover exactly the window the badge
 * counted, without adding a new backend endpoint.
 */
export interface UnreadNotificationSnapshot {
    count: number;
    ids: string[];
    latestTimestamp: string | null;
}

function latestTimestamp(entries: readonly LedgerEntryDto[]): string | null {
    let latest: string | null = null;
    for (const entry of entries) {
        if (isTimestamp(entry.createdAt) && (!latest || Date.parse(entry.createdAt) > Date.parse(latest))) {
            latest = entry.createdAt;
        }
    }
    return latest;
}

function unreadSnapshot(
    entries: readonly LedgerEntryDto[],
    readState: NotificationReadState,
): UnreadNotificationSnapshot {
    return {
        count: entries.filter((entry) => !isNotificationRead(entry, readState)).length,
        ids: entries.map((entry) => entry.id),
        latestTimestamp: latestTimestamp(entries),
    };
}

/** Loads the authoritative badge window. Shared by the badge query and Mark All so they cannot drift. */
async function loadUnreadSnapshot(
    userId: string | null,
    signal?: AbortSignal,
): Promise<UnreadNotificationSnapshot> {
    const res = await apiClient.get<ApiResponse<ApiPaginated<LedgerEntryDto>>>(
        `/wallet/transactions?page=1&limit=${UNREAD_COUNT_WINDOW}`,
        { signal },
    );
    const items = res.data.data.items;
    const ids = items.map((entry) => entry.id);
    const latest = latestTimestamp(items);

    // First time in this browser: treat what is already there as seen.
    // If storage cannot be read or written at all, keep the previous
    // fail-safe behaviour of reporting no unread items rather than a
    // permanent "99+" that can never be cleared.
    const stored = readStoredReadState(userId);
    const windowAsSeen: UnreadNotificationSnapshot = { count: 0, ids, latestTimestamp: latest };
    if (!stored.available) return windowAsSeen;
    if (stored.raw === null && !addReadIds(userId, ids, latest)) return windowAsSeen;

    return unreadSnapshot(items, getReadState(userId));
}

// ─── Hooks ────────────────────────────────────────────────────────────────────

export function useNotifications() {
    const { scope, customerEnabled, userId } = useCustomerQueryScope();

    return useInfiniteQuery<PaginatedNotifications>({
        queryKey: scope(notificationKeys.list()),
        enabled: customerEnabled,
        queryFn: async ({ pageParam, signal }) => {
            const page = (pageParam as number) ?? 1;
            const { state, treatAllAsRead } = readStateForListing(userId);

            const res = await apiClient.get<ApiResponse<ApiPaginated<LedgerEntryDto>>>(
                `/wallet/transactions?page=${page}&limit=${LIMIT}`,
                { signal },
            );
            const paginated = res.data.data;

            const items = paginated.items.map((entry) => ledgerToNotification(entry, state, treatAllAsRead));

            return {
                items,
                nextCursor: paginated.page < paginated.pages ? String(paginated.page + 1) : null,
                nextPage: paginated.page < paginated.pages ? paginated.page + 1 : null,
            };
        },
        initialPageParam: 1,
        getNextPageParam: (lastPage) => lastPage.nextPage ?? undefined,
    });
}

export function useUnreadNotificationCount() {
    const { scope, customerEnabled, userId } = useCustomerQueryScope();

    return useQuery<UnreadNotificationSnapshot, Error, number>({
        queryKey: scope(notificationKeys.unreadCount()),
        enabled: customerEnabled,
        queryFn: ({ signal }) => loadUnreadSnapshot(userId, signal),
        // Existing consumers still read a plain number; the richer snapshot stays internal to the cache.
        select: (snapshot) => snapshot.count,
        refetchInterval: process.env.NODE_ENV === 'development' ? false : 60_000, // Poll every minute for new transactions
    });
}

export function useMarkAllRead() {
    const queryClient = useQueryClient();
    const { scope, userId } = useCustomerQueryScope();

    const markCachedRowsRead = (listKey: readonly unknown[]) => {
        const previousList = queryClient.getQueryData<InfiniteData<PaginatedNotifications>>(listKey);
        if (!previousList) return;
        queryClient.setQueryData<InfiniteData<PaginatedNotifications>>(listKey, {
            ...previousList,
            pages: previousList.pages.map((page) => ({
                ...page,
                items: page.items.map((item) => ({ ...item, read: true })),
            })),
        });
    };

    return useMutation({
        mutationFn: async () => {
            if (!userId) throw new Error("No active customer.");

            // Always resolve the window at click time. A cached badge snapshot
            // can be missing or stale; neither may narrow the scope of "all".
            const snapshot = await loadUnreadSnapshot(userId);
            const cached = queryClient.getQueryData<InfiniteData<PaginatedNotifications>>(scope(notificationKeys.list()));
            const ids = [
                ...snapshot.ids,
                ...(cached?.pages.flatMap((page) => page.items.map((item) => item.id)) ?? []),
            ];

            if (!addReadIds(userId, ids, snapshot.latestTimestamp)) {
                throw new Error("Unable to persist notification read state.");
            }
            return snapshot;
        },
        onMutate: async () => {
            if (!userId) return undefined;
            const activeUserId = userId;
            const matchesUser = (query: Query) => matchesUserNotificationQuery(query, activeUserId);
            const unreadKey = scope(notificationKeys.unreadCount());
            const listKey = scope(notificationKeys.list());

            await queryClient.cancelQueries({ predicate: matchesUser });

            const previousSnapshot = queryClient.getQueryData<UnreadNotificationSnapshot>(unreadKey);
            const previousList = queryClient.getQueryData<InfiniteData<PaginatedNotifications>>(listKey);

            // Without a snapshot there is nothing honest to optimistically clear.
            // The mutation will fetch the authoritative window before succeeding.
            if (previousSnapshot !== undefined) {
                queryClient.setQueryData<UnreadNotificationSnapshot>(unreadKey, {
                    ...previousSnapshot,
                    count: 0,
                });
                markCachedRowsRead(listKey);
            }

            return { activeUserId, unreadKey, listKey, previousSnapshot, previousList };
        },
        onSuccess: (snapshot, _variables, context) => {
            if (!context) return;
            queryClient.setQueryData<UnreadNotificationSnapshot>(context.unreadKey, {
                ...snapshot,
                count: 0,
            });
            markCachedRowsRead(context.listKey);
        },
        onError: (_err, _variables, context) => {
            if (context?.previousSnapshot !== undefined) {
                queryClient.setQueryData(context.unreadKey, context.previousSnapshot);
            }
            if (context?.previousList !== undefined) {
                queryClient.setQueryData(context.listKey, context.previousList);
            }
            toast.error("Failed to mark notifications as read. Please try again.");
        },
        onSettled: (_data, _error, _variables, context) => {
            const activeUserId = context?.activeUserId;
            if (!activeUserId) return;
            void queryClient.invalidateQueries({
                predicate: (query) => matchesUserNotificationQuery(query, activeUserId),
            });
        },
    });
}
