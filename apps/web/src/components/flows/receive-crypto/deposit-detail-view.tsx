"use client";

import * as React from "react";
import { IconCopy as Copy, IconClock as Clock, IconArrowLeft as ArrowLeft } from "@/components/icons";
import { AlertCircle, Info, CheckCircle2, XCircle, Loader2, RotateCcw, Wallet } from "lucide-react";;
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
    useCryptoFeeEstimate,
    useGenerateDepositAddress,
    useCryptoDepositStatus,
    useMarkDepositSent,
} from "@/lib/queries/crypto";
import type { CryptoDepositStatusDto, CryptoFeeEstimateDto } from "@/lib/types/api";
import { DepositBreakdown, trimAmount } from "./deposit-breakdown";
import { DepositProgressView } from "./deposit-progress-view";
import { cn } from "@/lib/cn";
import { formatNaira, formatNairaString, formatByCurrency } from "@/lib/format";
import { CurrencyAvatar } from "./shared";
import { HighFeeNetworkNotice, isHighFeeNetwork, recommendedAlternative } from "./high-fee-notice";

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

    const networkCurrencies = React.useMemo(() => {
        if (!currencies || !selectedCurrency?.network) return [];
        return currencies.filter(c => c.network === selectedCurrency.network);
    }, [currencies, selectedCurrency]);

    const acceptedCoinsLabel = React.useMemo(() => {
        if (!networkCurrencies.length) return "";
        const coins = Array.from(new Set(networkCurrencies.map(c => c.coin))).join(", ");
        return `${selectedCurrency?.network} · ${coins}`;
    }, [networkCurrencies, selectedCurrency]);

    const { data: minAmountData, isPending: minAmountLoading } = useCryptoMinAmount(assetCode ?? "");
    // An estimate only — a failed lookup is just "no estimate" (the query never retries or throws into the screen).
    const { data: feeEstimate } = useCryptoFeeEstimate(assetCode);
    const feesDeducted = feeEstimate?.creditsNetOfFees === true;
    const highFee = isHighFeeNetwork(selectedCurrency?.network);
    const alternative = recommendedAlternative((currencies ?? []).filter((c) => c.coin === selectedCurrency?.coin));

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
                <div className="relative h-32 w-32 rounded-full bg-violet-100 dark:bg-violet-900/20 flex items-center justify-center mb-6 shadow-inner">
                    <div className="absolute inset-2 rounded-full border-2 border-dashed border-violet-200 dark:border-violet-800/50" />
                    <Wallet className="h-12 w-12 text-violet-400 dark:text-violet-500" strokeWidth={1.5} />
                </div>
                <h3 className="text-xl font-black text-ink">Select an Asset</h3>
                <p className="text-[15px] font-medium text-muted mt-2 text-center max-w-[280px]">Choose a cryptocurrency and network from the list to view deposit details.</p>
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
            <div className={cn("mx-auto w-full", isMobile ? "w-full pt-4" : "flex flex-col h-full")}>
                {/* Header */}
                <div className={cn("flex items-center justify-between gap-2 mb-4 shrink-0", !isMobile && "px-6 pt-6")}>
                    <div className="flex items-center gap-3 sm:gap-4 min-w-0">
                        {isMobile && (
                            <button
                                onClick={onBack}
                                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white dark:bg-white/5 border border-border text-ink hover:bg-gray-50 dark:hover:bg-white/10 transition-colors"
                            >
                                <ArrowLeft className="h-5 w-5" />
                            </button>
                        )}
                        {selectedCurrency && (
                            <CurrencyAvatar currency={selectedCurrency} className="h-10 w-10 text-base shadow-sm shrink-0" />
                        )}
                        <div className="min-w-0">
                            <h1 className={cn("font-black text-ink tracking-tight truncate", isMobile ? "text-xl sm:text-2xl" : "text-xl")}>
                                Deposit {selectedCurrency?.name ?? selectedCurrency?.coin ?? ""}
                            </h1>
                            <p className="text-sm font-medium text-muted mt-0.5">Scan or copy address below</p>
                            {onOpenCalculator && (
                                <button
                                    type="button"
                                    onClick={onOpenCalculator}
                                    className="mt-1 text-sm font-semibold text-violet-600 hover:text-violet-700 focus-visible:outline-none focus-visible:underline dark:text-violet-400"
                                >
                                    Check what you&apos;ll get in naira
                                </button>
                            )}
                        </div>
                    </div>
                </div>

                <div className={cn("flex flex-col gap-6 flex-1", !isMobile && "overflow-y-auto px-6 pb-6")}>
                    {/* QR Code and Address Section */}
                    <div className="rounded-3xl bg-white dark:bg-gray-900/50 p-3 sm:p-6 border-2 border-violet-100 dark:border-violet-900/30 shadow-[0_8px_30px_rgb(0,0,0,0.04)] dark:shadow-[0_8px_30px_rgb(0,0,0,0.1)] flex flex-col items-center">
                        <div className="relative flex h-[160px] w-[160px] sm:h-[220px] sm:w-[220px] items-center justify-center rounded-3xl bg-white shadow-sm border-2 border-violet-100 mb-4 sm:mb-6 p-2">
                            {addressPending ? (
                                <Skeleton className="h-full w-full rounded-3xl" />
                            ) : addressError || addressExpired ? (
                                <EmptyState
                                    icon={AlertCircle}
                                    heading={addressExpired ? "Address expired" : "Generation failed"}
                                    description={addressExpired ? "This deposit window has closed." : "Could not fetch deposit address."}
                                    action={{ label: "Regenerate", onClick: handleRetry }}
                                    className="py-0 scale-90"
                                />
                            ) : depositData?.address ? (
                                <>
                                    <AddressQrCode address={depositData.address} size={qrSize} />
                                    {selectedCurrency && (
                                        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 bg-white p-1 rounded-full shadow-md border border-gray-100 flex items-center justify-center h-10 w-10">
                                            <CurrencyAvatar currency={selectedCurrency} className="h-full w-full text-sm" />
                                        </div>
                                    )}
                                </>
                            ) : null}
                        </div>

                        <div className="w-full text-center mb-6">
                            <span className="inline-block px-3 py-1 rounded-full bg-violet-50 dark:bg-violet-900/20 text-violet-700 dark:text-violet-300 text-xs font-bold uppercase tracking-wider mb-2">
                                {acceptedCoinsLabel}
                            </span>

                            <div className="flex w-full items-center justify-between rounded-2xl border-2 border-border bg-gray-50 dark:bg-white/5 p-1.5 transition-colors focus-within:border-violet-400">
                                <div className="flex-1 overflow-x-auto px-3 scrollbar-hide py-3 text-left">
                                    {addressPending ? (
                                        <Skeleton className="h-5 w-48" />
                                    ) : (
                                        <span className="font-mono text-sm font-semibold text-ink whitespace-nowrap">
                                            {depositData?.address || "—"}
                                        </span>
                                    )}
                                </div>
                                <Button
                                    variant="primary"
                                    size="sm"
                                    className="shrink-0 flex items-center justify-center rounded-xl w-11 h-11 bg-violet-700 hover:bg-violet-600 text-white transition-colors p-0"
                                    onClick={() => depositData?.address && handleCopy(depositData.address, "Address")}
                                    disabled={!depositData?.address || addressPending || addressExpired}
                                >
                                    <Copy className="h-5 w-5" />
                                </Button>
                            </div>
                        </div>

                        {depositData?.payMemo && (
                            <div className="w-full bg-amber-50 dark:bg-amber-900/10 rounded-2xl p-4 border-2 border-amber-200 dark:border-amber-900/30 mb-6">
                                <div className="flex justify-between items-center mb-2">
                                    <span className="text-[11px] font-bold text-amber-700 dark:text-amber-500 uppercase tracking-widest">Memo / Tag (Required)</span>
                                </div>
                                <div className="flex items-center justify-between gap-3">
                                    <span className="font-mono text-sm font-black text-amber-950 dark:text-amber-400 break-all leading-tight">
                                        {depositData.payMemo}
                                    </span>
                                    <button
                                        className="shrink-0 flex h-9 w-9 items-center justify-center rounded-xl bg-white dark:bg-gray-800 shadow-sm border border-amber-200 dark:border-amber-700/50 text-amber-700 hover:scale-105 active:scale-95 transition-transform"
                                        onClick={() => handleCopy(depositData.payMemo!, "Memo")}
                                        disabled={addressExpired}
                                    >
                                        <Copy className="h-4 w-4" />
                                    </button>
                                </div>
                            </div>
                        )}

                        {/* Permanent address banner (SHKeeper) vs countdown timer (NOWPayments). */}
                        {selectedCurrency?.isPermanentAddress || !depositData?.expiresAt ? (
                            <div className="flex items-center justify-center gap-1.5 text-xs font-bold text-ink bg-blue-50 dark:bg-blue-900/10 py-2 px-4 rounded-full border border-blue-100 dark:border-blue-900/30">
                                <Wallet className="h-4 w-4" />
                                <span>
                                    Permanent deposit address — this address belongs to your account and never expires. Reuse it anytime.
                                </span>
                            </div>
                        ) : !addressExpired && remainingMs !== null ? (
                            <div className="flex items-center justify-center gap-1.5 text-xs font-bold text-muted bg-gray-50 dark:bg-white/5 py-2 px-4 rounded-full">
                                <Clock className="h-4 w-4" />
                                Address valid for {formatCountdown(remainingMs)}
                            </div>
                        ) : null}

                        {/* Stats Row — inside the card, directly under the address banner/countdown, so the minimum and fee terms are seen without scrolling past the whole card. */}
                        <div className="grid grid-cols-3 gap-2 sm:gap-3 w-full mt-4">
                            <div className="rounded-2xl bg-gray-50 dark:bg-white/5 border border-border p-2 sm:p-4 text-center">
                                <span className="block text-[9px] sm:text-[11px] font-bold text-muted uppercase tracking-tight sm:tracking-widest mb-1">Min Deposit</span>
                                <span className="text-xs sm:text-sm font-black text-ink">
                                    {selectedCurrency?.isPermanentAddress && selectedCurrency?.minDepositUsd != null
                                        ? `$${selectedCurrency.minDepositUsd}`
                                        : displayMinAmountLoading ? "..." : (minimumDisplayValue ?? "—")}
                                </span>
                            </div>
                            <div className="rounded-2xl bg-gray-50 dark:bg-white/5 border border-border p-2 sm:p-4 text-center">
                                <span className="block text-[9px] sm:text-[11px] font-bold text-muted uppercase tracking-tight sm:tracking-widest mb-1">Deposit Fee</span>
                                <span className="text-xs sm:text-sm font-black text-ink">
                                    {selectedCurrency?.isPermanentAddress
                                        ? (() => {
                                              const pct = Number(selectedCurrency.depositFeePercent ?? 0);
                                              const fixed = Number(selectedCurrency.depositFeeFixedNgn ?? 0);
                                              if (pct === 0 && fixed === 0) return "0% deposit fee";
                                              const parts: string[] = [];
                                              if (pct > 0) parts.push(`${pct}%`);
                                              if (fixed > 0) parts.push(`₦${fixed}`);
                                              return parts.join(" + ");
                                          })()
                                        : feeEstimate === undefined ? "—" : feesDeducted ? "Deducted" : "Free"}
                                </span>
                            </div>
                            <div className="rounded-2xl bg-gray-50 dark:bg-white/5 border border-border p-2 sm:p-4 text-center">
                                <span className="block text-[9px] sm:text-[11px] font-bold text-muted uppercase tracking-tight sm:tracking-widest mb-1">Deposit Limit</span>
                                <span className="text-xs sm:text-sm font-black text-ink">Unlimited</span>
                            </div>
                        </div>


                        {status ? (
                            <div className="w-full mt-6">
                                <StatusBanner status={status} statusData={statusData} onRetry={handleRetry} />
                            </div>
                        ) : null}

                        {(status === "finished" || status === "partially_paid") && statusData ? (
                            <DepositBreakdown statusData={statusData} coinSymbol={selectedCurrency?.coin ?? null} assetCode={assetCode} />
                        ) : null}
                    </div>

                    {/* The system-wide dollar rate whatever they send is converted to naira at. Hidden when no rate is configured. */}
                    {pricesData?.usdNgnRate ? <ConversionRateNotice usdNgnRate={pricesData.usdNgnRate} /> : null}

                    {/* Before sending: what fees mean for the credited amount. Only while fees really are being deducted. */}
                    {highFee && selectedCurrency?.network ? (
                        <HighFeeNetworkNotice network={selectedCurrency.network} alternative={alternative} />
                    ) : null}
                    {feesDeducted && feeEstimate ? (
                        <FeeNotice estimate={feeEstimate} coinSymbol={selectedCurrency?.coin ?? null} />
                    ) : null}

                    {/* Instructions Box */}
                    <div className="rounded-2xl bg-amber-50 dark:bg-amber-900/10 p-5 border border-amber-200 dark:border-amber-900/30 flex gap-4 items-start shadow-sm mt-4">
                        <Info className="h-5 w-5 text-amber-600 dark:text-amber-500 shrink-0 mt-0.5" />
                        <div>
                            <h4 className="text-sm font-bold text-amber-900 dark:text-amber-400">Important Instructions</h4>
                            <ul className="text-sm font-medium text-amber-800 dark:text-amber-500 mt-2 space-y-2 list-disc pl-4 leading-relaxed">
                                <li>Send only <strong className="font-bold text-amber-950 dark:text-amber-300">{(selectedCurrency?.name ?? selectedCurrency?.coin)?.toUpperCase() ?? "these assets"}</strong>{selectedCurrency?.network ? <> on the <strong className="font-bold text-amber-950 dark:text-amber-300">{selectedCurrency.network}</strong> network</> : null} to this address.</li>
                                <li>Sending via any other network will result in permanent loss of funds.</li>
                            </ul>
                        </div>
                    </div>

                    <Button
                        className="w-full h-14 rounded-[20px] text-[15px] font-black text-white shadow-[0_8px_20px_-6px_rgba(124,58,237,0.5)] hover:shadow-[0_14px_28px_-8px_rgba(124,58,237,0.6)] hover:-translate-y-0.5 active:translate-y-0 active:scale-[0.98] transition-all duration-300 bg-gradient-to-b from-violet-500 to-violet-700 border border-violet-400/30 mt-4 relative overflow-hidden group"
                        onClick={handleIHaveDeposited}
                        disabled={!depositData?.paymentId || addressExpired || markingSent}
                    >
                        <div className="absolute inset-0 bg-gradient-to-r from-violet-400/0 via-white/20 to-violet-400/0 opacity-0 group-hover:opacity-100 transition-opacity duration-300" />
                        <span className="relative z-10 flex items-center justify-center gap-2 drop-shadow-sm">
                            <CheckCircle2 className="h-5 w-5 opacity-80" />
                            I have made the deposit
                        </span>
                    </Button>
                </div>
            </div>
        </RequireKyc>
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
                        Deposit received. We are checking the amount before crediting your wallet — please contact support if this takes long.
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
                        Partial payment received — you sent less than the {statusData.expectedAmount} {statusData.payCurrency} requested.{" "}
                        {statusData.creditedAmount.toLocaleString()} {statusData.creditedCurrency} credited after fees.
                    </Banner>
                );
            }
            if (statusData?.underReview) {
                return (
                    <Banner tone="warning" icon={<AlertCircle className="h-4 w-4 text-amber-600" />}>
                        Partial payment received. We are checking the amount before crediting your wallet — please contact support if this takes long.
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

/**
 * The dollar-to-naira rate a deposit is converted at. This is the platform's
 * one admin-set USD→NGN rate — the same number the crypto→NGN credit is
 * computed from (coin's USD price × this rate). It is the CURRENT rate, not a
 * locked quote: the rate in force at the moment the deposit is credited is the
 * one that applies, and the wording says so rather than implying a guarantee.
 */
function ConversionRateNotice({ usdNgnRate }: { usdNgnRate: number }) {
    return (
        <div className="rounded-2xl bg-white dark:bg-white/5 p-5 border border-border shadow-sm">
            <div className="flex items-center justify-between gap-3">
                <span className="text-[11px] font-bold text-muted uppercase tracking-widest">Dollar rate</span>
                <span className="text-base font-black text-ink">$1 = {formatNairaString(usdNgnRate)}</span>
            </div>
            <p className="mt-2 text-sm font-medium text-muted leading-relaxed">
                Whatever you send is valued in US dollars, then converted to naira at this rate when your deposit is
                credited. The rate in force at that moment applies.
            </p>
        </div>
    );
}

/**
 * Shown BEFORE the customer sends, and only while fees really are being
 * deducted (the backend says so via `creditsNetOfFees` — this component is
 * not rendered otherwise, so it can never claim a deduction that isn't
 * happening). Everything quantitative is an ESTIMATE and labelled as one; with
 * no real basis for a figure it shows the generic notice and nothing else.
 */
function FeeNotice({ estimate, coinSymbol }: { estimate: CryptoFeeEstimateDto; coinSymbol: string | null }) {
    const symbol = coinSymbol ?? estimate.networkFee?.currency.toUpperCase() ?? "";
    const range = estimate.networkFee
        ? estimate.networkFee.min === estimate.networkFee.max
            ? `about ${trimAmount(estimate.networkFee.min)} ${symbol}`
            : `about ${trimAmount(estimate.networkFee.min)}–${trimAmount(estimate.networkFee.max)} ${symbol}`
        : null;
    const percent = estimate.serviceFeePercent ? `${trimAmount(estimate.serviceFeePercent)}%` : null;

    return (
        <div className="rounded-2xl bg-violet-50 dark:bg-violet-900/10 p-5 border border-violet-200 dark:border-violet-900/30 flex gap-4 items-start shadow-sm">
            <Info className="h-5 w-5 text-violet-600 dark:text-violet-400 shrink-0 mt-0.5" />
            <div className="space-y-2">
                <h4 className="text-sm font-bold text-violet-900 dark:text-violet-300">Fees are deducted from your deposit</h4>
                <p className="text-sm font-medium text-violet-800 dark:text-violet-400 leading-relaxed">
                    Network and processing fees are taken out of what you send, so you are credited the amount <strong>after</strong> fees.
                </p>
                {range || percent ? (
                    <p className="text-sm font-medium text-violet-800 dark:text-violet-400 leading-relaxed">
                        <strong>Estimate only:</strong> {range ? <>a network fee of {range}</> : <>a network fee</>}
                        {percent ? <> plus a {percent} service fee</> : null}. The exact fees are shown once your deposit confirms.
                    </p>
                ) : null}
                <p className="text-sm font-medium text-violet-800 dark:text-violet-400 leading-relaxed">
                    Your own wallet will also charge its own network fee when you send.
                </p>
            </div>
        </div>
    );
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
