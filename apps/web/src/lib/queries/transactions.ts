/**
 * TanStack Query hooks for Transactions.
 */

import { useQuery } from "@tanstack/react-query";
import { apiClient } from "@/lib/api-client";
import { LedgerEntryDto, ApiPaginated, ApiResponse } from "@/lib/types/api";
import { BaseTransaction } from "@/components/shared/transaction-row";
import { TxCategory } from "@/components/shared/tx-icon";
import { CryptoDepositReceiptDto, GiftCardReceiptDto, BankDepositReceiptDto, ForeignDepositReceiptDto, UtilityPurchaseResponseDto, WithdrawalReceiptDto } from "@/lib/types/api";
import { maskAccount, type CurrencyCode, type ReceiptInput } from "@/lib/receipt-config";
import { useCustomerQueryScope } from "./use-customer-query";

/** The ledger entry as a receipt input — the specific per-type fields are layered on by useTransaction once the type's detail endpoint answers. */
function ledgerReceiptInput(entry: LedgerEntryDto, typeLabel: string, cryptoAsset?: string): ReceiptInput {
    const base = {
        id: entry.id,
        reference: entry.id,
        tone: entry.status ?? ("success" as const),
        amount: Math.abs(parseFloat(entry.amount)),
        date: entry.createdAt,
        fee: entry.fee ? parseFloat(entry.fee) : null,
    };

    switch (entry.type) {
        case "DEPOSIT":
            return { ...base, kind: "CRYPTO", coinAmount: entry.assetQuantity, coin: cryptoAsset, rate: entry.rate ? parseFloat(entry.rate) : null };
        case "GIFT_CARD_SALE":
            return { ...base, kind: "GIFTCARD" };
        case "FLIGHT_BOOKING":
            return { ...base, kind: "FLIGHT" };
        case "BANK_DEPOSIT":
            return { ...base, kind: "DEPOSIT" };
        case "WITHDRAWAL":
            return { ...base, kind: "TRANSFER" };
        case "FCY_CONVERSION_CREDIT":
            return { ...base, kind: "FOREIGN_DEPOSIT", foreignCurrency: "USD" as CurrencyCode };
        default:
            return { ...base, kind: "GENERIC", typeLabel, description: entry.description, credit: entry.direction === "CREDIT" };
    }
}

/**
 * UtilityCategory (AIRTIME/DATA/ELECTRICITY/CABLE/EDUCATION/BETTING) -> the
 * specific, customer-facing purchase name. Every UTILITY_PURCHASE ledger
 * entry uses this one shared type regardless of which utility it actually
 * was, so "Utility Purchase" alone would never say whether it was airtime,
 * data, electricity or an exam PIN â€” mirrors the backend's
 * getTransactionTypeLabel in email-templates.ts exactly, same source data.
 */
const UTILITY_CATEGORY_LABELS: Record<string, string> = {
    AIRTIME: "Airtime Purchase",
    DATA: "Data Purchase",
    ELECTRICITY: "Electricity Purchase",
    CABLE: "Cable TV Subscription",
    EDUCATION: "Exam PIN Purchase",
    BETTING: "Betting Wallet Funding",
};

/** Recovers the specific utility category from `description`, the only place UtilitiesService records it â€” "<CATEGORY> purchase: ..." or, for a reversal, "Refund: <CATEGORY> purchase ...". */
function utilityPurchaseLabel(description: string | null | undefined): string {
    const isRefund = /^Refund:/i.test(description ?? "");
    const category = description?.match(/([A-Z]+)\s+purchase/)?.[1];
    const base = (category && UTILITY_CATEGORY_LABELS[category]) || "Utility Purchase";
    return isRefund ? `${base} Refund` : base;
}

/** The specific, customer-facing name for a ledger entry's type â€” never the literal LedgerEntryType enum value. Shown as the "Type" field on every transaction row, detail view and downloadable receipt. */
function getTransactionTypeLabel(entry: LedgerEntryDto): string {
    switch (entry.type) {
        case "DEPOSIT": return "Crypto Deposit";
        case "BANK_DEPOSIT": return "Bank Deposit";
        case "FCY_CONVERSION_CREDIT": return "Foreign Currency Deposit";
        // A customer sends money to a bank account - to them it is a transfer. The CREDIT is the refund of one that failed.
        case "WITHDRAWAL": return entry.direction === "CREDIT" ? "Transfer Refund" : "Transfer";
        case "UTILITY_PURCHASE": return utilityPurchaseLabel(entry.description);
        case "UTILITY_DISCOUNT": return "Utility Cashback";
        case "GIFT_CARD_SALE": return "Gift Card Sale";
        case "FLIGHT_BOOKING": return "Flight Booking";
        case "CASHBACK": return "Cashback";
        case "REFERRAL_REWARD": return "Referral Reward";
        case "PROMO_CREDIT": return "Promo Credit";
        case "GOODWILL_CREDIT": return "Goodwill Credit";
        case "ERROR_CORRECTION": return "Error Correction";
        // ADMIN_ADJUSTMENT is the true catch-all (AdminService's OTHER
        // category) â€” every named category above already has an honest
        // type of its own, so this is the only case left where showing the
        // literal type would read as "Admin Adjustment" to a customer.
        case "ADMIN_ADJUSTMENT": return entry.direction === "DEBIT" ? "Account Debit" : "Account Credit";
        default: return entry.type.replace(/_/g, " ").replace(/\w\S*/g, (w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase());
    }
}

/** "Withdrawal to 0123456789 (058)" -> "Transfer to 012****789"; "Refund: withdrawal to 0123456789 failed" -> "Refund: transfer to 012****789 failed". */
function transferDescription(description: string): string {
    return description
        .replace(/withdrawal( retry)?/i, (m) => (m[0] === "W" ? "Transfer" : "transfer"))
        .replace(/\b\d{10}\b/g, (n) => maskAccount(n))
        .replace(/\s*\(\d{3,6}\)\s*$/, "");
}

/**
 * The row's title, from the customer's side of the movement. A ledger description only knows our own side
 * ("Bank transfer to <your account>", "Withdrawal to <number>"), so deposits and transfers are named from the
 * counterparty the backend attaches: "Deposit from Tunde Bakare", "Transfer to Chioma Eze". Without a name
 * they fall back to plain words - never the customer's own account number as if they were the recipient.
 */
function rowTitle(entry: LedgerEntryDto, meta: string): string | null {
    const name = entry.counterparty?.name?.trim();
    const description = (entry.description ?? "").trim();

    switch (entry.type) {
        case "BANK_DEPOSIT":
            return name ? `Deposit from ${name}` : "Bank deposit";
        case "FCY_CONVERSION_CREDIT":
            return name ? `Deposit from ${name}` : "Foreign payment received";
        case "WITHDRAWAL":
            if (entry.direction === "CREDIT") return description ? transferDescription(description) : meta;
            if (name) return `Transfer to ${name}`;
            return description ? transferDescription(description) : "Bank transfer";
        default:
            return null;
    }
}

export function mapLedgerToTransaction(entry: LedgerEntryDto): BaseTransaction {
    let category: TxCategory = "payment";
    switch (entry.type) {
        case "DEPOSIT":
        case "BANK_DEPOSIT":
        // The NGN credit from a completed FCY conversion â€” same category as
        // any other deposit into the wallet, just a different source.
        case "FCY_CONVERSION_CREDIT": category = "deposit"; break;
        case "WITHDRAWAL": category = "transfer"; break;
        case "UTILITY_PURCHASE": 
            category = "payment"; 
            if (entry.description?.toLowerCase().includes("airtime") || entry.description?.toLowerCase().includes("vtu")) category = "airtime";
            if (entry.description?.toLowerCase().includes("data")) category = "data";
            if (entry.description?.toLowerCase().includes("tv") || entry.description?.toLowerCase().includes("cable")) category = "tv";
            if (entry.description?.toLowerCase().includes("electricity") || entry.description?.toLowerCase().includes("power")) category = "electricity";
            break;
        case "UTILITY_DISCOUNT": category = "cashback"; break;
        case "GIFT_CARD_SALE": category = "gift-card"; break;
        case "FLIGHT_BOOKING": category = "flight"; break;
        // ADMIN_ADJUSTMENT is the true catch-all (AdminService's OTHER
        // category) â€” everything with an actual name gets its own type and
        // its own icon below, precisely so a customer can never tell a
        // manual credit apart from an automated one just by looking at
        // their own transaction list.
        case "ADMIN_ADJUSTMENT": category = "admin"; break;
        case "PROMO_CREDIT": category = "promo-credit"; break;
        case "GOODWILL_CREDIT": category = "goodwill-credit"; break;
        case "ERROR_CORRECTION": category = "correction"; break;
        case "CASHBACK": category = "cashback"; break;
        case "REFERRAL_REWARD": category = "cashback"; break;
    }

    const cryptoAsset = entry.assetQuantity && entry.description
        ? entry.description.match(/\s([A-Za-z0-9_-]+)\s@\s/)?.[1]
        : undefined;

    const meta = getTransactionTypeLabel(entry);

    return {
        id: entry.id,
        label: entry.assetQuantity && cryptoAsset
            ? `Crypto deposit${entry.description?.includes("partial payment") ? " (partial payment)" : ""}`
            : rowTitle(entry, meta) ?? (entry.description || meta),
        meta: entry.assetQuantity && cryptoAsset
            ? `${entry.assetQuantity} ${cryptoAsset} Â· Crypto deposit`
            : meta,
        amount: entry.direction === "DEBIT" ? -parseFloat(entry.amount) : parseFloat(entry.amount),
        category,
        status: entry.status ?? "success",
        date: entry.createdAt,
        cryptoAmount: entry.assetQuantity ?? undefined,
        cryptoAsset,
        exchangeRate: entry.rate ?? undefined,
                fee: entry.fee ? parseFloat(entry.fee) : undefined,
        receiptInput: ledgerReceiptInput(entry, meta, cryptoAsset),
    };
}

export const transactionKeys = {
    all: ["transactions"] as const,
    list: (page: number) => [...transactionKeys.all, "list", page] as const,
    detail: (id: string) => [...transactionKeys.all, "detail", id] as const,
    infinite: () => [...transactionKeys.all, "infinite"] as const,
};

/**
 * A single transaction by id, straight from GET /wallet/transactions/:id â€”
 * not a search through whatever page of the list happens to be cached.
 * Receipt views (the /transactions/[id] page, "View Full Receipt" from the
 * summary modal) must use this, not useInfiniteTransactions + .find(), which
 * only ever finds a transaction if it's within the pages already fetched â€”
 * silently "not found" for anything older than that.
 */
export function useTransaction(id: string | null) {
    const { scope, customerEnabled } = useCustomerQueryScope();

    return useQuery<BaseTransaction>({
        queryKey: scope(transactionKeys.detail(id ?? "")),
        queryFn: async ({ signal }) => {
            const res = await apiClient.get<ApiResponse<LedgerEntryDto>>(`/wallet/transactions/${id}`, { signal });
            const entry = res.data.data;
            const transaction = mapLedgerToTransaction(entry);

            // Per-type receipt details. Each is best-effort: if one can't be loaded (an older
            // transaction that predates the link, a provider hiccup) the receipt still prints
            // from the ledger entry above - never an error page.
            const base = transaction.receiptInput;
            if (!base) return transaction;
            const fee = base.fee;

            if (entry.type === "WITHDRAWAL") {
                try {
                    const r = (await apiClient.get<ApiResponse<WithdrawalReceiptDto>>(`/withdrawals/receipt/${id}`, { signal })).data.data;
                    transaction.receiptInput = {
                        ...base,
                        kind: "TRANSFER",
                        reference: r.reference,
                        recipientName: r.recipientName,
                        bankName: r.bankName,
                        accountNumber: r.accountNumberMasked,
                        senderName: r.senderName,
                        narration: r.narration,
                        sessionId: r.sessionId,
                        isRefund: r.isRefund,
                        fee: r.fee !== undefined && r.fee !== null ? parseFloat(r.fee) : (fee ?? 0),
                    };
                } catch {
                    transaction.receiptInput = { ...base, kind: "TRANSFER", fee: fee ?? 0 };
                }
            } else if (entry.type === "BANK_DEPOSIT") {
                try {
                    const r = (await apiClient.get<ApiResponse<BankDepositReceiptDto>>(`/wallet/virtual-account/receipt/${id}`, { signal })).data.data;
                    transaction.receiptInput = {
                        ...base,
                        kind: "DEPOSIT",
                        reference: r.reference,
                        senderName: r.senderName,
                        senderBankName: r.senderBankName,
                        senderAccount: r.senderAccountMasked,
                        narration: r.narration,
                        sessionId: r.sessionId,
                        recipientName: r.recipientName,
                        recipientBankName: r.recipientBankName,
                        recipientAccount: r.recipientAccountMasked,
                    };
                } catch {
                    // keep the ledger-only receipt
                }
            } else if (entry.type === "FCY_CONVERSION_CREDIT") {
                try {
                    const r = (await apiClient.get<ApiResponse<ForeignDepositReceiptDto>>(`/bridge/accounts/receipt/${id}`, { signal })).data.data;
                    const currency = r.sourceCurrency.toUpperCase();
                    const sent = r.sourceAmount ? parseFloat(r.sourceAmount) : NaN;
                    transaction.receiptInput = {
                        ...base,
                        kind: "FOREIGN_DEPOSIT",
                        reference: r.reference,
                        foreignCurrency: (["USD", "EUR", "GBP"].includes(currency) ? currency : "USD") as CurrencyCode,
                        // The hero is what arrived in the customer's foreign account, in its own currency.
                        amount: Number.isFinite(sent) ? sent : base.amount,
                        senderName: r.senderName,
                        paymentMethod: r.paymentRail,
                        senderReference: r.narration,
                        rate: r.rateUsed ? parseFloat(r.rateUsed) : null,
                        creditedNgn: Math.abs(parseFloat(entry.amount)),
                    };
                } catch {
                    // keep the ledger-only receipt
                }
            } else if (entry.type === "DEPOSIT") {
                try {
                    const r = (await apiClient.get<ApiResponse<CryptoDepositReceiptDto>>(`/crypto/receipt/${id}`, { signal })).data.data;
                    transaction.receiptInput = {
                        ...base,
                        kind: "CRYPTO",
                        reference: r.reference,
                        coin: r.coin,
                        network: r.network,
                        coinAmount: r.coinAmount,
                        rate: r.rate ? parseFloat(r.rate) : null,
                    };
                } catch {
                    // keep the ledger-only receipt
                }
            } else if (entry.type === "GIFT_CARD_SALE") {
                try {
                    const r = (await apiClient.get<ApiResponse<GiftCardReceiptDto>>(`/giftcards/receipt/${id}`, { signal })).data.data;
                    transaction.receiptInput = {
                        ...base,
                        kind: "GIFTCARD",
                        reference: r.reference,
                        brand: r.brand,
                        valueUsd: parseFloat(r.faceValueUsd),
                        quantity: r.quantity,
                        rate: parseFloat(r.rate),
                        cardType: r.cardType,
                    };
                } catch {
                    // keep the ledger-only receipt
                }
            } else if (entry.type === "UTILITY_PURCHASE") {
                try {
                    const data = (await apiClient.get<ApiResponse<UtilityPurchaseResponseDto>>(`/utilities/purchases/by-ledger/${id}`, { signal })).data.data;

                    if (transaction.category === "electricity") {
                        transaction.utilityToken = data.token ?? undefined;
                    }

                    // The discount is part of the price: `amount` is the airtime/plan value, and the customer paid it minus the discount.
                    const face = parseFloat(data.amount);
                    const discount = data.discountAmount ? parseFloat(data.discountAmount) : 0;
                    const discounted = (data.category === "AIRTIME" || data.category === "DATA") && discount > 0 && Number.isFinite(face);
                    const common = {
                        ...base,
                        reference: data.providerReference ?? base.reference,
                        ...(discounted ? { amount: face - discount, faceAmount: face, discount } : {}),
                    };
                    const provider = data.providerName ?? data.productName;
                    switch (data.category as string) {
                        case "AIRTIME":
                            transaction.receiptInput = { ...common, kind: "AIRTIME", network: provider, phone: data.identifier };
                            break;
                        case "DATA":
                            transaction.receiptInput = { ...common, kind: "DATA", network: provider, phone: data.identifier, bundle: data.planName };
                            break;
                        case "ELECTRICITY":
                            transaction.receiptInput = {
                                ...common,
                                kind: "ELECTRICITY",
                                disco: provider,
                                meterNumber: data.identifier,
                                meterType: data.variationCode,
                                customerName: data.customerName,
                                customerAddress: data.customerAddress,
                                tariff: data.tariff,
                                units: data.units,
                                token: data.token,
                                providerTransactionId: data.providerTransactionId,
                            };
                            break;
                        case "CABLE":
                            transaction.receiptInput = {
                                ...common,
                                kind: "CABLE",
                                provider,
                                smartcard: data.identifier,
                                customerName: data.customerName,
                                packageName: data.planName,
                            };
                            break;
                        case "EDUCATION":
                            transaction.receiptInput = { ...common, kind: "EDUCATION", examBody: provider, service: data.planName, pin: data.token, serial: data.serial };
                            break;
                    }
                } catch {
                    // Older transactions may predate the utility-purchase link.
                }
            }
            return transaction;
        },
        enabled: customerEnabled && !!id,
    });
}

export function useTransactions(page: number = 1, limit: number = 20) {
    const { scope, customerEnabled } = useCustomerQueryScope();

    return useQuery<ApiPaginated<BaseTransaction>>({
        queryKey: scope(transactionKeys.list(page)),
        queryFn: async ({ signal }) => {
            const res = await apiClient.get<ApiResponse<ApiPaginated<LedgerEntryDto>>>(`/wallet/transactions?page=${page}&limit=${limit}`, { signal });
            const paginated = res.data.data;
            return {
                ...paginated,
                items: paginated.items.map(mapLedgerToTransaction),
            };
        },
        // Keep previous data while fetching new pages so the UI doesn't flash empty
        placeholderData: (previousData) => previousData,
        enabled: customerEnabled,
    });
}

import { useInfiniteQuery } from "@tanstack/react-query";

export function useInfiniteTransactions(limit: number = 20) {
    const { scope, customerEnabled } = useCustomerQueryScope();

    return useInfiniteQuery<ApiPaginated<BaseTransaction>>({
        queryKey: scope(transactionKeys.infinite()),
        initialPageParam: 1,
        queryFn: async ({ pageParam = 1, signal }) => {
            const res = await apiClient.get<ApiResponse<ApiPaginated<LedgerEntryDto>>>(`/wallet/transactions?page=${pageParam}&limit=${limit}`, { signal });
            const paginated = res.data.data;
            return {
                ...paginated,
                items: paginated.items.map(mapLedgerToTransaction),
            };
        },
        getNextPageParam: (lastPage, allPages) => {
            if (lastPage.page < lastPage.pages) {
                return lastPage.page + 1;
            }
            return undefined;
        },
        enabled: customerEnabled,
    });
}
