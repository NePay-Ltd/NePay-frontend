"use client";

import * as React from "react";
import { motion } from "framer-motion";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { IconPlus as Plus, IconAirtime as Smartphone, IconGift as Gift, IconPlane as Plane, IconClock as Clock, IconTv as Tv, IconData as Wifi, IconChevronRight as ChevronRight } from "@/components/icons";
import { Lightbulb, ShieldCheck, ArrowRight, Dices, MoreHorizontal, X } from "lucide-react";;
import { toast } from "sonner";

import { useAuth } from "@/lib/auth-context";
import { useOverviewSummary, type Transaction } from "@/lib/queries/overview";
import { useVirtualAccount } from "@/lib/queries/wallet";
import { formatNaira } from "@/lib/format";
import { cn } from "@/lib/cn";

import { Panel, PanelHeader, PanelBody } from "@/components/shared/panel";
import { KpiCard } from "@/components/shared/kpi-card";
import { Tile } from "@/components/shared/tile";
import { TransactionRow } from "@/components/shared/transaction-row";
import { Tag } from "@/components/shared/tag";
import { EmptyState } from "@/components/shared/empty-state";
import { HeroCard } from "@/components/shared/hero-card";
import { HomeBanners } from "@/components/home/home-banners";
import { ActiveCryptoDeposits } from "@/components/home/active-crypto-deposits";
import { TransactionDetailModal, type TransactionDetailData } from "@/components/shared/transaction-detail-modal";
import { BaseTransaction } from "@/components/shared/transaction-row";
import {
    HeroCardSkeleton,
    TableRowSkeleton,
    TileGridSkeleton,
    Skeleton,
} from "@/components/shared/skeletons";

const QUICK_ACTIONS = [
    { label: "Airtime", icon: Smartphone, href: "/services/airtime", bg: "bg-transparent hover:bg-black/5 dark:hover:bg-white/5 transition-all duration-200 cursor-pointer group", iconColor: "text-violet-600" },
    { label: "Data", icon: Wifi, href: "/services/data", bg: "bg-transparent hover:bg-black/5 dark:hover:bg-white/5 transition-all duration-200 cursor-pointer group", iconColor: "text-violet-600" },
    { label: "Gift Card", icon: Gift, href: "/gift-cards", bg: "bg-transparent hover:bg-black/5 dark:hover:bg-white/5 transition-all duration-200 cursor-pointer group", iconColor: "text-violet-600" },
    { label: "Electricity", icon: Lightbulb, href: "/services/electricity", bg: "bg-transparent hover:bg-black/5 dark:hover:bg-white/5 transition-all duration-200 cursor-pointer group", iconColor: "text-violet-600" },
    { label: "More", icon: MoreHorizontal, href: "/services", bg: "bg-transparent hover:bg-black/5 dark:hover:bg-white/5 transition-all duration-200 cursor-pointer group", iconColor: "text-violet-600" },
] as const;

export default function OverviewPage() {
    const { user } = useAuth();
    const router = useRouter();
    const { data: summary, isLoading: queryLoading } = useOverviewSummary();
    const { data: virtualAccount } = useVirtualAccount();

    // Dismissal is per-tier, not permanent: dismissing the Tier 1 prompt
    // shouldn't silently suppress a genuinely new one once the account
    // reaches Tier 2 — that's a different opportunity, not a repeat of the
    // same message. It is per-viewer, so the key carries the authenticated id.
    const tierBannerKey = user?.id
        ? `nepay:tier-banner-dismissed-for-tier:${user.id}`
        : null;
    const [tierBannerDismissedFor, setTierBannerDismissedFor] = React.useState<number | null>(null);
    React.useEffect(() => {
        // The old shared key belonged to whichever account dismissed last;
        // never let it suppress another account's banner.
        try {
            window.localStorage.removeItem("nepay:tier-banner-dismissed-for-tier");
        } catch {
            /* blocked storage — nothing to retire */
        }
        if (!tierBannerKey) {
            setTierBannerDismissedFor(null);
            return;
        }
        try {
            const raw = window.localStorage.getItem(tierBannerKey);
            const value = raw && raw.trim() !== "" ? Number(raw) : NaN;
            setTierBannerDismissedFor(Number.isFinite(value) ? value : null);
        } catch {
            // Private mode / blocked storage — banner just always shows; not worth failing the page over.
        }
    }, [tierBannerKey]);
    const dismissTierBanner = () => {
        if (!virtualAccount || !tierBannerKey) return;
        setTierBannerDismissedFor(virtualAccount.tier);
        try {
            window.localStorage.setItem(tierBannerKey, String(virtualAccount.tier));
        } catch {
            // Best-effort only — see the read side's own note.
        }
    };

    const [isMounted, setIsMounted] = React.useState(false);
    const [selectedTransaction, setSelectedTransaction] = React.useState<TransactionDetailData | null>(null);
    const [modalOpen, setModalOpen] = React.useState(false);

    React.useEffect(() => {
        setIsMounted(true);
    }, []);

    const summaryLoading = !isMounted || queryLoading;

    const handleViewReceipt = (tx: BaseTransaction) => {
        const detailData: TransactionDetailData = {
            id: tx.id,
            label: tx.label,
            meta: tx.meta,
            amount: tx.amount,
            category: tx.category,
            status: tx.status,
            date: tx.date,
            type: tx.meta,
            direction: tx.amount > 0 ? "CREDIT" : "DEBIT",
            currency: "NGN",
            fee: tx.fee,
        };
        setSelectedTransaction(detailData);
        setModalOpen(true);
    };

    const kpiData = summary?.kpi;

    return (
        <div className="pb-4 sm:pb-6 pt-2 sm:pt-0">
            
            {/* ── KYC Prompt Banner (Conditional) ──────────────────────── */}
            {isMounted && !user?.kycVerified && (
                <div className="mb-6 sm:mb-8 flex items-center gap-3 rounded-2xl border border-violet-200 bg-violet-50 px-4 py-3 shadow-sm sm:gap-4 sm:px-6 sm:py-5">
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-violet-100 sm:h-10 sm:w-10">
                        <ShieldCheck className="h-4 w-4 text-violet-700 sm:h-5 sm:w-5" />
                    </div>
                    <div className="min-w-0 flex-1">
                        <p className="text-sm font-bold text-violet-950 sm:text-base">
                            Set up your virtual account
                        </p>
                        <p className="mt-0.5 hidden text-sm font-medium text-violet-800 sm:block">
                            Verify your NIN to create your account, then upgrade tiers for higher limits.
                        </p>
                    </div>
                    <button
                        onClick={() => router.push("/kyc")}
                        className="shrink-0 whitespace-nowrap font-bold text-[13px] bg-violet-700 text-white rounded-full px-5 py-2.5 hover:bg-violet-600 active:scale-95 transition-all shadow-sm flex items-center gap-1.5"
                    >
                        Verify now <ChevronRight className="h-4 w-4" />
                    </button>
                </div>
            )}

            {/* ── Tier Upgrade Banner — shown once NIN verification is done but the account isn't at the highest tier yet, unless dismissed for this specific tier ── */}
            {isMounted && user?.kycVerified && virtualAccount && virtualAccount.tier < 3 && tierBannerDismissedFor !== virtualAccount.tier && (
                <div className="relative mb-6 sm:mb-8 flex items-center gap-3 rounded-2xl border border-violet-200 bg-violet-50 px-4 py-3 pr-10 shadow-sm sm:gap-4 sm:px-6 sm:py-5 sm:pr-12">
                    <button
                        onClick={dismissTierBanner}
                        aria-label="Dismiss"
                        className="absolute right-3 top-3 flex h-6 w-6 items-center justify-center rounded-full text-violet-700/60 dark:text-violet-300/70 hover:bg-violet-100 hover:text-violet-900 transition-colors sm:right-4 sm:top-4"
                    >
                        <X className="h-4 w-4" />
                    </button>
                    <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-violet-100 sm:h-10 sm:w-10">
                        <ShieldCheck className="h-4 w-4 text-violet-700 sm:h-5 sm:w-5" />
                    </div>
                    <div className="min-w-0 flex-1">
                        <p className="text-sm font-bold text-violet-950 sm:text-base">
                            Unlock higher limits
                        </p>
                        <p className="mt-0.5 hidden text-sm font-medium text-violet-800 sm:block">
                            You&apos;re on Tier {virtualAccount.tier}. Add a few more details to raise your daily and balance limits.
                        </p>
                    </div>
                    <button
                        onClick={() => router.push("/upgrade-tier")}
                        className="shrink-0 whitespace-nowrap font-bold text-[13px] bg-violet-700 text-white rounded-full px-5 py-2.5 hover:bg-violet-600 active:scale-95 transition-all shadow-sm flex items-center gap-1.5"
                    >
                        Upgrade <ChevronRight className="h-4 w-4" />
                    </button>
                </div>
            )}

            <div className="space-y-6 sm:space-y-8">

                    {/* ── Hero balance card ─────────────────────────────────────────── */}
                    {summaryLoading || !summary ? (
                        <div className="w-full h-[250px] bg-white dark:bg-gray-800/50 border border-border rounded-3xl animate-pulse" />
                    ) : (
                        <HeroCard
                            balance={summary.balance}
                            realBalance={summary.realBalance}
                            balanceUsd={summary.balanceUsd}
                            preferredCurrency={summary.preferredCurrency}
                            preferredCurrencyEquivalent={summary.preferredCurrencyEquivalent}
                            sparkline={summary.sparkline}
                            periodLabel="Last 7 days"
                        />
                    )}

                    {/* ── Quick Actions (ALL SCREENS) ──────────────────────── */}
                    <div className="space-y-4">
                        <h2 className="text-[15px] font-extrabold text-ink px-1">Quick actions</h2>

                        <div className="grid grid-cols-5 gap-1 sm:gap-3">
                            {summaryLoading ? (
                                [...Array(5)].map((_, i) => (
                                    <div key={i} className="w-full h-[80px] bg-black/5 dark:bg-white/5 rounded-2xl animate-pulse" />
                                ))
                            ) : (
                                <>
                                    {QUICK_ACTIONS.map((action) => (
                                        <motion.button
                                            key={action.label}
                                            initial="rest"
                                            animate="rest"
                                            whileTap="tap"
                                            onClick={() => router.push(action.href)}
                                            className={cn(
                                                "w-full flex flex-col items-center justify-start rounded-2xl p-2 sm:p-4 transition-all",
                                                action.bg
                                            )}
                                        >
                                            <motion.div
                                                variants={{
                                                    rest: { scale: 1 },
                                                    tap: { scale: 0.85 },
                                                }}
                                                transition={{ type: "spring", stiffness: 500, damping: 24, mass: 0.4 }}
                                                className="flex items-center justify-center w-10 h-10 mb-1 sm:mb-2"
                                            >
                                                <action.icon className={cn("w-6 h-6 sm:w-7 sm:h-7", action.iconColor)} stroke="currentColor" strokeWidth={2} />
                                            </motion.div>
                                            <span className="whitespace-nowrap text-[11px] sm:text-[14px] font-bold leading-tight text-ink dark:text-zinc-100 transition-colors duration-200 text-center">{action.label}</span>
                                        </motion.button>
                                    ))}
                                </>
                            )}
                        </div>
                    </div>


                    {/* ── Crypto deposit in progress (draws nothing when none is in flight) ── */}
                    <ActiveCryptoDeposits />

                    {/* ── Banners (staff-managed in the admin panel; draws nothing when there are none) ── */}
                    {isMounted && <HomeBanners />}

                    {/* ── Recent Transactions ─────────────────────────────── */}
                    <Panel className="rounded-3xl" flush>
                        <PanelHeader
                            className="px-4 pt-4 sm:px-6 sm:pt-6"
                            title="Recent transactions"
                            description="Your last 5 movements"
                            action={
                                <Link
                                    href="/transactions"
                                    className="flex items-center gap-1 text-sm font-bold text-violet-700 hover:text-violet-600 transition-colors"
                                >
                                    View all <ArrowRight className="h-4 w-4" />
                                </Link>
                            }
                        />
                        <PanelBody className="px-4 pb-3 pt-3 sm:px-6 sm:pb-4 sm:pt-4">
                            {summaryLoading ? (
                                <div className="space-y-1 mt-2">
                                    {[...Array(5)].map((_, i) => (
                                        <div key={i} className="p-3 flex items-center gap-4 bg-transparent rounded-xl">
                                            <Skeleton className="h-10 w-10 rounded-full shrink-0" />
                                            <div className="space-y-2 flex-1">
                                                <Skeleton className="h-3.5 w-32" />
                                                <Skeleton className="h-3 w-20" />
                                            </div>
                                            <div className="space-y-2 flex flex-col items-end shrink-0">
                                                <Skeleton className="h-3.5 w-16" />
                                                <Skeleton className="h-3 w-12" />
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            ) : summary?.recentTransactions?.length ? (
                                <div className="space-y-1 mt-2">
                                    {summary.recentTransactions.slice(0, 5).map((tx: Transaction) => (
                                        <TransactionRow key={tx.id} tx={tx} variant="compact" onViewReceipt={handleViewReceipt} />
                                    ))}
                                </div>
                            ) : (
                                <EmptyState
                                    icon={Clock}
                                    heading="No transactions yet"
                                    description="Your transaction history will appear here as you start using NePay."
                                    action={{
                                        label: "Add money to get started",
                                        onClick: () => router.push("/add-money"),
                                    }}
                                    className="py-12"
                                />
                            )}
                        </PanelBody>
                    </Panel>

                    {/* Transaction Detail Modal */}
                    <TransactionDetailModal
                        open={modalOpen}
                        onOpenChange={setModalOpen}
                        transaction={selectedTransaction}
                        onViewFullDetail={(txId) => router.push(`/transactions/${txId}`)}
                    />
            </div>
        </div>
    );
}
