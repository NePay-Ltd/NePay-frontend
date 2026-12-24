"use client";

import * as React from "react";
import { IconCopy as Copy, IconClock as Clock, IconArrowLeft as ArrowLeft } from "@/components/icons";
import { AlertCircle, CheckCircle2, XCircle, Loader2, RotateCcw, Wallet } from "lucide-react";
import { toast } from "sonner";

import { RequireKyc } from "@/components/shared/require-kyc";
import { AddressQrCode } from "@/components/shared/address-qr-code";
import { Button } from "@/components/shared/button";
import { EmptyState } from "@/components/shared/empty-state";
import { Skeleton } from "@/components/shared/skeletons";
import { useMediaQuery } from "@/lib/hooks/use-media-query";
import {
    useCryptoCurrencies,
    useCryptoPrices,
    useCryptoMinAmount,
    useGenerateDepositAddress,
    useCryptoDepositStatus,
    useMarkDepositSent,
} from "@/lib/queries/crypto";
import type { CryptoDepositStatusDto } from "@/lib/types/api";
import { DepositBreakdown } from "./deposit-breakdown";
import { DepositProgressView } from "./deposit-progress-view";
import { cn } from "@/lib/cn";
import { formatNairaString, formatByCurrency } from "@/lib/format";
import { CurrencyAvatar, networkLabel } from "./shared";

interface DepositDetailViewProps {
    assetCode: string | null;
    onBack: () => void;
    /** Opens "What you'll get" for this coin. */
    onOpenCalculator?: () => void;
    isMobile?: boolean;
}

function useCountdown(expiresAt: string | undefined) {
    const [remainingMs, setRemainingMs] = React.useState<number | null>(null);

    React.useEffect(() => {
        if (!expiresAt) {
            setRemainingMs(null);
            return;
        }
        const target = new Date(expiresAt).getTime();
        const tick = () => setRemainingMs(Math.max(0, target - Date.now()));
        tick();
        const id = setInterval(tick, 1000);
        return () => clearInterval(id);
    }, [expiresAt]);

    return remainingMs;
}

/**
 * Address validity windows run in days here, not minutes — a raw mm:ss
 * countdown would show something like "4320:00". Days (+ hours once under
 * a day) is the readable unit at that scale; mm:ss only kicks back in once
 * there's genuinely under an hour left, when seconds-level precision is
 * what the user actually needs.
 */
function formatCountdown(ms: number) {
    if (ms <= 0) return "0sec";
    const totalSeconds = Math.floor(ms / 1000);
    const days = Math.floor(totalSeconds / 86400);
    const hours = Math.floor((totalSeconds % 86400) / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    if (days > 0) {
        return `${days}d:${hours}hr:${minutes}min:${seconds}sec`;
    } else if (hours > 0) {
        return `${hours}hr:${minutes}min:${seconds}sec`;
    }
    return `${minutes}:${seconds.toString().padStart(2, "0")}`;
}

export function DepositDetailView({ assetCode, onBack, onOpenCalculator, isMobile = false }: DepositDetailViewProps) {
    // The QR box sizes itself in CSS (160px below `sm`, 220px at/above it —
    // see the box's own className), but QRCodeSVG needs its pixel size as a
    // literal prop; AddressQrCode also wraps it in its own 16px padding, so
    // this is that breakpoint's box size minus that padding minus this
    // box's own p-2, sized to actually fit rather than overflow its corners.
    const isSmUp = useMediaQuery("(min-width: 640px)");
    const qrSize = isSmUp ? 170 : 112;

    const { data: currencies } = useCryptoCurrencies();
    const { data: pricesData } = useCryptoPrices();

    const selectedCurrency = React.useMemo(() => currencies?.find((c) => c.code === assetCode) ?? null, [currencies, assetCode]);

    const { data: minAmountData, isPending: minAmountLoading } = useCryptoMinAmount(assetCode ?? "");
    const {
        mutate: generateAddress,
        data: depositData,
        isPending: addressPending,
        isError: addressError,
        reset: resetAddress,
    } = useGenerateDepositAddress();

    React.useEffect(() => {
        if (assetCode) {
            resetAddress();
            generateAddress({ currency: assetCode });
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [assetCode]);

    const displayMinAmount = depositData?.expectedAmount ?? minAmountData?.minAmount ?? null;
    const displayMinAmountLoading = !depositData?.expectedAmount && minAmountLoading;
    const displayMinAmountUsd =
        displayMinAmount !== null && minAmountData?.usdOneEquivalent && minAmountData.minimumSource !== "unavailable"
            ? displayMinAmount / minAmountData.usdOneEquivalent
            : null;

    const minimumIsExact = Boolean(depositData?.expectedAmount) || minAmountData?.minimumSource === "exact";

    const formatCrypto = (amount: number | null) =>
        amount === null || !Number.isFinite(amount)
            ? null
            : amount.toLocaleString("en-US", { maximumFractionDigits: 8 });

    const minimumDisplayValue = minimumIsExact
        ? `${formatCrypto(displayMinAmount)} ${selectedCurrency?.coin ?? ""}`.trim()
        : minAmountData?.minimumSource === "estimated"
            ? (displayMinAmountUsd == null || !Number.isFinite(displayMinAmountUsd) ? null : formatByCurrency(displayMinAmountUsd, "USD"))
            : null;

    // The admin's dollar minimum where there is one, else the provider's own figure.
    const minimumLabel =
        selectedCurrency?.isPermanentAddress && selectedCurrency.minDepositUsd != null
            ? `$${Number(selectedCurrency.minDepositUsd)}`
            : displayMinAmountLoading ? "..." : minimumDisplayValue;

    // Nothing is shown unless the admin has actually set a deposit fee.
    const feePercent = Number(selectedCurrency?.depositFeePercent ?? 0);
    const feeFixed = Number(selectedCurrency?.depositFeeFixedNgn ?? 0);
    const feeLabel = [feePercent > 0 ? `${feePercent}%` : null, feeFixed > 0 ? `₦${feeFixed}` : null]
        .filter(Boolean)
        .join(" + ");

    const network = selectedCurrency ? networkLabel(selectedCurrency) : null;

    const remainingMs = useCountdown(depositData?.expiresAt ?? undefined);
    const addressExpired = depositData?.expiresAt !== undefined && remainingMs !== null && remainingMs <= 0;

    const { data: statusData } = useCryptoDepositStatus(addressExpired ? null : depositData?.paymentId ?? null);
    const status = statusData?.status;

    const handleCopy = (value: string, label: string) => {
        navigator.clipboard.writeText(value);
        toast.success(`${label} copied to clipboard`);
    };

    // The progress screen replaces the address screen once the customer says they have sent the payment.
    const [showProgress, setShowProgress] = React.useState(false);
    const { mutate: markSent, isPending: markingSent } = useMarkDepositSent();

    const handleIHaveDeposited = () => {
        if (!depositData?.paymentId) return;
        // Record it, then show progress. A failed record must not strand the customer on this screen.
        markSent({ paymentId: depositData.paymentId });
        setShowProgress(true);
    };

    const handleRetry = () => {
        if (!assetCode) return;
        resetAddress();
        generateAddress({ currency: assetCode });
    };

    if (!assetCode) {
        return (
            <div className="flex flex-col items-center justify-center p-12 h-full bg-gray-50/50 dark:bg-white-[0.02]">
                <div className="mb-5 flex h-20 w-20 items-center justify-center rounded-full bg-violet-100 dark:bg-violet-900/20">
                    <Wallet className="h-9 w-9 text-violet-500" strokeWidth={1.5} />
                </div>
                <h3 className="text-lg font-bold text-ink">Choose a coin</h3>
                <p className="mt-1 max-w-[260px] text-center text-sm font-medium text-muted">Your deposit address will show here.</p>
            </div>
        );
    }

    if (showProgress && depositData?.paymentId) {
        return (
            <RequireKyc>
                <DepositProgressView
                    paymentId={depositData.paymentId}
                    assetCode={assetCode}
                    coinSymbol={selectedCurrency?.coin ?? null}
                    onBackToAddress={() => setShowProgress(false)}
                    isMobile={isMobile}
                />
            </RequireKyc>
        );
    }

    return (
        <RequireKyc>
            <div className={cn("mx-auto w-full", isMobile ? "pt-4 pb-8" : "flex h-full flex-col")}>
                <div className={cn("mb-5 flex shrink-0 items-center gap-3", !isMobile && "px-6 pt-6")}>
                    {isMobile && (
                        <button
                            onClick={onBack}
                            aria-label="Back"
                            className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-border bg-white text-ink transition-colors hover:bg-gray-50 dark:bg-white/5 dark:hover:bg-white/10"
                        >
                            <ArrowLeft className="h-5 w-5" />
                        </button>
                    )}
                    {selectedCurrency && <CurrencyAvatar currency={selectedCurrency} className="h-10 w-10 shrink-0 text-base" />}
                    <div className="min-w-0">
                        <h1 className="truncate text-xl font-bold tracking-tight text-ink">
                            Send {selectedCurrency?.coin ?? ""}
                        </h1>
                        <p className="truncate text-sm font-medium text-muted">{network}</p>
                    </div>
                </div>

                <div className={cn("flex flex-1 flex-col gap-4", !isMobile && "overflow-y-auto px-6 pb-6")}>
                    <div className="flex flex-col items-center rounded-3xl border border-border bg-white p-5 dark:bg-white/5">
                        <div className="relative mb-4 flex h-[160px] w-[160px] items-center justify-center rounded-2xl bg-trueWhite p-2 sm:h-[220px] sm:w-[220px]">
                            {addressPending ? (
                                <Skeleton className="h-full w-full rounded-2xl" />
                            ) : addressError || addressExpired ? (
                                <EmptyState
                                    icon={AlertCircle}
                                    heading={addressExpired ? "Address expired" : "No address yet"}
                                    description={addressExpired ? "Get a new one to continue." : "We couldn't get your address."}
                                    action={{ label: "Try again", onClick: handleRetry }}
                                    className="scale-90 py-0"
                                />
                            ) : depositData?.address ? (
                                <AddressQrCode address={depositData.address} size={qrSize} />
                            ) : null}
                        </div>

                        <p className="text-xs font-semibold text-muted">Your {selectedCurrency?.coin} address</p>
                        {addressPending ? (
                            <Skeleton className="mt-2 h-5 w-56" />
                        ) : (
                            <p className="mt-1 max-w-full break-all text-center font-mono text-sm font-semibold text-ink">
                                {depositData?.address || "Not available"}
                            </p>
                        )}

                        <Button
                            variant="primary"
                            className="mt-4 flex w-full items-center justify-center gap-2"
                            onClick={() => depositData?.address && handleCopy(depositData.address, "Address")}
                            disabled={!depositData?.address || addressPending || addressExpired}
                        >
                            <Copy className="h-4 w-4" />
                            Copy address
                        </Button>

                        {depositData?.payMemo && (
                            <div className="mt-4 w-full rounded-2xl border border-border bg-gray-50 p-4 dark:bg-white/5">
                                <p className="text-xs font-semibold text-muted">Memo / tag, include it when you send</p>
                                <div className="mt-1 flex items-center justify-between gap-3">
                                    <span className="break-all font-mono text-sm font-bold text-ink">{depositData.payMemo}</span>
                                    <button
                                        aria-label="Copy memo"
                                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-border text-ink"
                                        onClick={() => handleCopy(depositData.payMemo!, "Memo")}
                                        disabled={addressExpired}
                                    >
                                        <Copy className="h-4 w-4" />
                                    </button>
                                </div>
                            </div>
                        )}

                        {depositData?.expiresAt && !selectedCurrency?.isPermanentAddress ? (
                            !addressExpired && remainingMs !== null ? (
                                <p className="mt-3 flex items-center gap-1.5 text-xs font-medium text-muted">
                                    <Clock className="h-4 w-4" />
                                    Valid for {formatCountdown(remainingMs)}
                                </p>
                            ) : null
                        ) : depositData?.address ? (
                            <p className="mt-3 text-center text-xs font-medium text-muted">
                                This address is yours. Use it any time.
                            </p>
                        ) : null}
                    </div>

                    {status ? <StatusBanner status={status} statusData={statusData} onRetry={handleRetry} /> : null}

                    {(status === "finished" || status === "partially_paid") && statusData ? (
                        <DepositBreakdown statusData={statusData} coinSymbol={selectedCurrency?.coin ?? null} assetCode={assetCode} />
                    ) : null}

                    <dl className="divide-y divide-border rounded-3xl border border-border bg-white px-4 dark:bg-white/5">
                        {network ? <Detail label="Network" value={network} /> : null}
                        {minimumLabel ? <Detail label="Minimum" value={minimumLabel} /> : null}
                        {feeLabel ? <Detail label="Fee" value={feeLabel} /> : null}
                        {pricesData?.usdNgnRate ? (
                            <Detail label="Rate" value={`$1 = ${formatNairaString(pricesData.usdNgnRate)}`} />
                        ) : null}
                    </dl>

                    <p className="px-1 text-center text-[13px] font-medium leading-5 text-muted">
                        Send only {selectedCurrency?.coin} on {network}. If your exchange takes a fee, add a little extra so
                        the minimum still arrives.
                    </p>

                    {onOpenCalculator && (
                        <button
                            type="button"
                            onClick={onOpenCalculator}
                            className="text-sm font-semibold text-violet-600 hover:text-violet-700 focus-visible:underline focus-visible:outline-none dark:text-violet-400"
                        >
                            See what you&apos;ll get in naira
                        </button>
                    )}

                    <Button
                        fullWidth
                        onClick={handleIHaveDeposited}
                        disabled={!depositData?.paymentId || addressExpired || markingSent}
                    >
                        I&apos;ve sent it
                    </Button>
                </div>
            </div>
        </RequireKyc>
    );
}

function Detail({ label, value }: { label: string; value: React.ReactNode }) {
    return (
        <div className="flex items-center justify-between gap-3 py-3">
            <dt className="text-[13.5px] font-medium text-muted">{label}</dt>
            <dd className="text-right text-sm font-semibold tabular-nums text-ink">{value}</dd>
        </div>
    );
}

function StatusBanner({
    status,
    statusData,
    onRetry,
}: {
    status: string;
    statusData: Pick<CryptoDepositStatusDto, "expectedAmount" | "actuallyPaid" | "creditedAmount" | "creditedCurrency" | "payCurrency" | "underReview"> | undefined;
    onRetry: () => void;
}) {
    switch (status) {
        case "waiting":
            return (
                <Banner tone="pending" icon={<span className="relative flex h-3 w-3"><span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-violet-400 opacity-75" /><span className="relative inline-flex h-3 w-3 rounded-full bg-violet-600" /></span>}>
                    Waiting for your deposit...
                </Banner>
            );
        case "confirming":
        case "confirmed":
        case "sending":
            return (
                <Banner tone="pending" icon={<Loader2 className="h-4 w-4 animate-spin text-violet-600" />}>
                    Deposit detected, confirming on the network...
                </Banner>
            );
        case "finished":
            if (statusData?.creditedAmount == null) {
                // Received on the network but nothing posted to the wallet yet — never print "undefined credited".
                return statusData?.underReview ? (
                    <Banner tone="warning" icon={<AlertCircle className="h-4 w-4 text-amber-600" />}>
                        Deposit received. We are checking it before adding it to your wallet. Contact support if this takes long.
                    </Banner>
                ) : (
                    <Banner tone="pending" icon={<Loader2 className="h-4 w-4 animate-spin text-violet-600" />}>
                        Deposit received. Crediting your wallet...
                    </Banner>
                );
            }
            return (
                <Banner tone="success" icon={<CheckCircle2 className="h-4 w-4 text-green-600" />}>
                    Deposit confirmed. {statusData.creditedAmount.toLocaleString()} {statusData.creditedCurrency} credited.
                </Banner>
            );
        case "partially_paid":
            if (statusData?.creditedAmount != null) {
                return (
                    <Banner tone="warning" icon={<AlertCircle className="h-4 w-4 text-amber-600" />}>
                        Partial payment received. You sent less than the {statusData.expectedAmount} {statusData.payCurrency} requested.{" "}
                        {statusData.creditedAmount.toLocaleString()} {statusData.creditedCurrency} credited.
                    </Banner>
                );
            }
            if (statusData?.underReview) {
                return (
                    <Banner tone="warning" icon={<AlertCircle className="h-4 w-4 text-amber-600" />}>
                        Partial payment received. We are checking it before adding it to your wallet. Contact support if this takes long.
                    </Banner>
                );
            }
            return (
                <Banner tone="pending" icon={<Loader2 className="h-4 w-4 animate-spin text-violet-600" />}>
                    Partial payment received ({statusData?.expectedAmount} {statusData?.payCurrency} was requested). Crediting your wallet...
                </Banner>
            );
        case "failed":
            return (
                <Banner tone="error" icon={<XCircle className="h-4 w-4 text-red-600" />} action={{ label: "Regenerate", onClick: onRetry }}>
                    Deposit failed.
                </Banner>
            );
        case "expired":
            return (
                <Banner tone="error" icon={<XCircle className="h-4 w-4 text-red-600" />} action={{ label: "Regenerate", onClick: onRetry }}>
                    Deposit window expired.
                </Banner>
            );
        case "refunded":
            return (
                <Banner tone="warning" icon={<RotateCcw className="h-4 w-4 text-amber-600" />}>
                    Deposit refunded.
                </Banner>
            );
        default:
            return null;
    }
}

function Banner({
    tone,
    icon,
    children,
    action,
}: {
    tone: "pending" | "success" | "warning" | "error";
    icon: React.ReactNode;
    children: React.ReactNode;
    action?: { label: string; onClick: () => void };
}) {
    const toneClasses = {
        pending: "border-violet-200 bg-violet-50 text-violet-900 dark:border-violet-900/30 dark:bg-violet-900/10 dark:text-violet-300",
        success: "border-green-200 bg-green-50 text-green-900 dark:border-green-900/30 dark:bg-green-900/10 dark:text-green-300",
        warning: "border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900/30 dark:bg-amber-900/10 dark:text-amber-300",
        error: "border-red-200 bg-red-50 text-red-900 dark:border-red-900/30 dark:bg-red-900/10 dark:text-red-300",
    }[tone];

    return (
        <div className={cn("flex items-center justify-between gap-3 rounded-2xl border px-4 py-3", toneClasses)}>
            <div className="flex items-center gap-2.5">
                {icon}
                <p className="text-[13px] font-bold">{children}</p>
            </div>
            {action ? (
                <Button variant="quiet" size="sm" className="shrink-0 h-8 rounded-lg text-xs font-bold" onClick={action.onClick}>
                    {action.label}
                </Button>
            ) : null}
        </div>
    );
}
