"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { IconCheck as Check, IconPlus as Plus, IconBuilding as Landmark, IconBuilding as Building2 } from "@/components/icons";
import { ChevronRight, ChevronsUpDown, Loader2, Search, X } from "lucide-react";
import { toast } from "sonner";

import { cn } from "@/lib/cn";
import { getTokens } from "@/lib/api-client";
import { useAuth } from "@/lib/auth-context";
import { formatNaira } from "@/lib/format";
import { overviewKeys, useOverviewSummary } from "@/lib/queries/overview";
import { walletKeys } from "@/lib/queries/wallet";
import { transactionKeys } from "@/lib/queries/transactions";
import {
        useSavedBankAccounts,
    useDeleteBankAccount,

    useBankList,
    useResolveBankAccount,
    useSaveBankAccount,
    useInitiateTransfer,
    useTransferStatus,
    useFees,
    fetchRepeatTransfer,
} from "@/lib/queries/transfer";
import { feeFor, maxSendable } from "@/lib/fees";

import { RequireKyc } from "@/components/shared/require-kyc";
import { Button } from "@/components/shared/button";
import { Chip } from "@/components/shared/chip";
import { Panel, PanelHeader, PanelBody } from "@/components/shared/panel";
import { EmptyState } from "@/components/shared/empty-state";
import { Skeleton } from "@/components/shared/skeletons";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TransactionModal, type TransactionState } from "@/components/shared/transaction-modal";
import { Switch } from "@/components/ui/switch";
import { ConfirmRemoveDialog } from "@/components/shared/confirm-remove-dialog";
import { maskAccount } from "@/lib/receipt-config";
import { AddRecipientModal, SendForm } from "@/components/shared/bridge-send-abroad";
import { useBridgeExternalAccounts } from "@/lib/queries/bridge";

const PRESET_AMOUNTS = [10000, 50000, 100000];

// ─── Zod Schema ───────────────────────────────────────────────────────────────

const formSchema = z.object({
    amount: z.number().min(100, "Minimum transfer is ₦100").positive(),
});

type FormValues = z.infer<typeof formSchema>;

const NARRATION_MAX = 60;

/** Keeps only what banks accept in a transfer remark — mirrors the server's rule, so the customer never hits a rejection for a stray emoji. */
function cleanNarrationInput(value: string): string {
    return value.replace(/[^\p{L}\p{M}\p{N} .,'’\-_/&()#@:+!?]/gu, "").slice(0, NARRATION_MAX);
}

export default function TransferPage() {
    const router = useRouter();
    const { user } = useAuth();
    const repeatOwnerId = user?.id ?? null;

    // Naira vs Abroad — an orthogonal tab, not a replacement for anything
    // below. Can arrive pre-set from Foreign Accounts' "Send money abroad"
    // button / a specific recipient's row (?tab=abroad&external=<id>).
    const [tab, setTab] = React.useState<"naira" | "abroad">("naira");
    const [externalAccountId, setExternalAccountId] = React.useState<string | null>(null);
    React.useEffect(() => {
        const params = new URLSearchParams(window.location.search);
        if (params.get("tab") === "abroad") setTab("abroad");
        const external = params.get("external");
        if (external) setExternalAccountId(external);
    }, []);

    // ── Queries ──
    const queryClient = useQueryClient();
    const { data: summary } = useOverviewSummary();
    const transferable = summary?.balance ?? 0;

    const { data: savedAccounts = [], isLoading: accountsLoading } = useSavedBankAccounts();
        const { data: bankList = [] } = useBankList();
    const deleteSavedAccount = useDeleteBankAccount();
    const [accountToRemove, setAccountToRemove] = React.useState<(typeof savedAccounts)[0] | null>(null);

    
    const resolveMutation = useResolveBankAccount();
    const saveBankMutation = useSaveBankAccount();
        const initiateMutation = useInitiateTransfer();
    const [narration, setNarration] = React.useState("");

    // ── Form State ──
    const form = useForm<FormValues>({
        resolver: zodResolver(formSchema),
        defaultValues: {
            amount: 0,
        },
    });

    // The fee is charged on top: the recipient gets the full amount and the
    // wallet pays amount + fee. The server recomputes it; this is for display.
    const { data: feeSchedule } = useFees();
    const watchAmount = form.watch("amount");
    const fee = feeFor(feeSchedule?.withdrawal, watchAmount);
    const totalDebit = (watchAmount || 0) + fee;
    const maxAmount = maxSendable(feeSchedule?.withdrawal, transferable);
    const isValidAmount = watchAmount > 0 && totalDebit <= transferable;

    // ── Modal & Transaction State ──
    const [modalOpen, setModalOpen] = React.useState(false);
    const [txState, setTxState] = React.useState<TransactionState>("confirm");
    const [txId, setTxId] = React.useState<string | null>(null);
    const [resolutionToken, setResolutionToken] = React.useState<string | null>(null);

    // Poll the status if txId exists
    const { data: txStatus } = useTransferStatus(txId);

    // Watch polling status and update modal state
    React.useEffect(() => {
        if (!txStatus) return;
        if (txStatus.status === "COMPLETED") setTxState("success");
        if (txStatus.status === "FAILED") setTxState("error");

        if (txStatus.status === "COMPLETED" || txStatus.status === "FAILED") {
            // The history row's status is looked up live from this withdrawal
            // (backend WithdrawalLedgerStatusSource), and a FAILED one has
            // just been refunded, so both the list and the balance are stale.
            queryClient.invalidateQueries({ queryKey: transactionKeys.all });
            queryClient.invalidateQueries({ queryKey: walletKeys.balance() });
            queryClient.invalidateQueries({ queryKey: overviewKeys.all });
        }
    }, [txStatus]);

    // The backend answers within a second or two now (it sends to the bank
    // in the background), so this only matters if that request itself
    // hangs: never leave the customer on an un-closeable spinner.
    React.useEffect(() => {
        if (txState !== "processing" || !initiateMutation.isPending) return;

        const timer = setTimeout(() => {
            setTxState((current) => (current === "processing" ? "review" : current));
        }, 45_000);

        return () => clearTimeout(timer);
    }, [txState, initiateMutation.isPending]);

    const failedAtBank = txStatus?.status === "FAILED";

    // ── Bank Account State ──
    const [bankCode, setBankCode] = React.useState("");
    // Set directly wherever a bank is chosen (saved account, repeat transfer,
    // or the live picker) — never derived by re-matching bankCode against
    // bankList. That re-match used to gate the whole confirm flow, and
    // silently broke it for a saved beneficiary whose bank wasn't in
    // whatever bank list happened to be loaded (e.g. Nomba's list has 37
    // fewer entries than VFD's — confirmed live 2026-11-20), since the
    // backend's own resolveAccount call never depended on that list at all.
    const [bankName, setBankName] = React.useState("");
    const [accountNumber, setAccountNumber] = React.useState("");
    const [resolvedName, setResolvedName] = React.useState("");
    const [saveAccount, setSaveAccount] = React.useState(true);

    const [bankPickerOpen, setBankPickerOpen] = React.useState(false);
    const [bankSearchQuery, setBankSearchQuery] = React.useState("");
    const [pickerViewport, setPickerViewport] = React.useState({
        isMobile: false,
        height: 0,
        offsetTop: 0,
        bottomInset: 0,
        keyboardOpen: false,
    });

    React.useEffect(() => {
        const viewport = window.visualViewport;
        const updateViewport = () => {
            const height = viewport?.height ?? window.innerHeight;
            const offsetTop = viewport?.offsetTop ?? 0;
            const bottomInset = Math.max(0, window.innerHeight - offsetTop - height);
            setPickerViewport({
                isMobile: window.matchMedia("(max-width: 767px)").matches,
                height,
                offsetTop,
                bottomInset,
                keyboardOpen: bottomInset > 100 || height < window.innerHeight - 100,
            });
        };

        updateViewport();
        viewport?.addEventListener("resize", updateViewport);
        viewport?.addEventListener("scroll", updateViewport);
        window.addEventListener("resize", updateViewport);
        return () => {
            viewport?.removeEventListener("resize", updateViewport);
            viewport?.removeEventListener("scroll", updateViewport);
            window.removeEventListener("resize", updateViewport);
        };
    }, []);

    const mobilePickerStyle: React.CSSProperties = pickerViewport.keyboardOpen
        ? {
            left: 12,
            right: 12,
            top: pickerViewport.offsetTop + 8,
            bottom: pickerViewport.bottomInset + 8,
            width: "auto",
            maxWidth: "none",
            maxHeight: "none",
            transform: "none",
        }
        : {
            left: "50%",
            right: "auto",
            top: "50%",
            bottom: "auto",
            width: "calc(100% - 2rem)",
            maxWidth: "28rem",
            height: `${Math.min(Math.round(pickerViewport.height * 0.82), 560)}px`,
            maxHeight: "82dvh",
            transform: "translate(-50%, -50%)",
        };
    
    const filteredBankList = React.useMemo(() => {
        const q = bankSearchQuery.trim().toLowerCase();
        if (!q) return bankList;
        return bankList.filter(b => b.bankName.toLowerCase().includes(q));
    }, [bankList, bankSearchQuery]);

    // Auto-resolve when 10 digits are typed and a bank is selected
    React.useEffect(() => {
        if (bankCode && accountNumber.length === 10) {
            resolveMutation.mutate(
                { accountNumber, bankCode },
                {
                    onSuccess: (data) => setResolvedName(data.accountName),
                    onError: () => {
                        toast.error("Could not resolve account details");
                        setResolvedName("");
                    }
                }
            );
        } else {
            setResolvedName("");
        }
    }, [bankCode, accountNumber]); // eslint-disable-line react-hooks/exhaustive-deps

    // "Repeat transfer" from a receipt (/transfer?repeat=<ledger entry id>): fill in the same bank, account and exact
    // amount. The account is still looked up afresh by the effect above, and the amount stays an ordinary field.
    const [repeatNote, setRepeatNote] = React.useState(false);

    // A repeat prefill belongs to the account that requested it. When that
    // identity changes, reset every local value that could otherwise be sent
    // under the new account. The ref keeps the first render untouched.
    const formOwnerRef = React.useRef(repeatOwnerId);
    React.useEffect(() => {
        if (formOwnerRef.current === repeatOwnerId) return;
        formOwnerRef.current = repeatOwnerId;

        setBankCode("");
        setBankName("");
        setAccountNumber("");
        setResolvedName("");
        setNarration("");
        setSaveAccount(true);
        setRepeatNote(false);
        form.reset({ amount: 0 });
        setResolutionToken(null);
        setTxId(null);
        setTxState("confirm");
        setModalOpen(false);
        setAccountToRemove(null);
        setBankPickerOpen(false);
        setBankSearchQuery("");
    }, [repeatOwnerId, form]);

    React.useEffect(() => {
        const repeatId = new URLSearchParams(window.location.search).get("repeat");
        // A repeat-transfer lookup is customer data: wait for an authenticated
        // identity and abort it if that identity changes before the response.
        if (!repeatId || !repeatOwnerId) return;

        const controller = new AbortController();
        let cancelled = false;
        fetchRepeatTransfer(repeatId, { signal: controller.signal, expectedUserId: repeatOwnerId })
            .then((r) => {
                // getTokens() is updated synchronously on login/logout/refresh,
                // so this also covers the window before React runs the cleanup.
                if (
                    cancelled ||
                    controller.signal.aborted ||
                    getTokens()?.user.id !== repeatOwnerId
                ) return;
                setBankCode(r.bankCode);
                setBankName(r.bankName ?? "");
                setAccountNumber(r.accountNumber);
                const amount = Number(r.amount);
                if (Number.isFinite(amount) && amount > 0) form.setValue("amount", amount, { shouldValidate: true });
                setRepeatNote(true);
            })
            .catch(() => {
                // A request aborted by an identity switch is not a failed
                // transfer for the new account; do not show a misleading toast.
                if (
                    !cancelled &&
                    !controller.signal.aborted &&
                    getTokens()?.user.id === repeatOwnerId
                ) {
                    toast.error("Couldn't load that transfer. Please fill in the details.");
                }
            });
        return () => {
            cancelled = true;
            controller.abort();
        };
    }, [repeatOwnerId, form]); // eslint-disable-line react-hooks/exhaustive-deps

        const confirmRemoveSavedAccount = () => {
        if (!accountToRemove) return;
        deleteSavedAccount.mutate(accountToRemove.id, {
            onSuccess: () => {
                toast.success("Saved account removed");
                setAccountToRemove(null);
            },
            onError: () => toast.error("Couldn't remove it. Please try again."),
        });
    };

    const handleSelectSavedAccount = (acc: any) => {
        setBankCode(acc.bankCode);
        setBankName(acc.bankName);
        setAccountNumber(acc.accountNumber);
        setResolvedName(acc.accountName);
    };

    const handleConfirm = async () => {
        if (!isValidAmount || !bankCode || !accountNumber || !resolvedName) return;
        setTxState("processing"); // Show loading briefly while resolving
        try {
            const data = await resolveMutation.mutateAsync({
                accountNumber,
                bankCode
            });
            setResolutionToken(data.resolutionToken);
            setTxState("pin");
        } catch (err) {
            toast.error("Failed to verify bank account for transfer");
            setTxState("error");
        }
    };

    const handlePinSubmit = (pin: string) => {
        // Only resolutionToken/bankCode/accountNumber actually matter for the
        // transfer itself — bankName is cosmetic. Never silently no-op: a
        // payment screen that does nothing when clicked, with no feedback,
        // is exactly the bug this replaces (confirmed live 2026-11-20).
        if (!resolutionToken || !bankCode || !accountNumber) {
            toast.error("Something went wrong with this transfer. Please start over.");
            setTxState("error");
            return;
        }
        setTxState("processing");
        initiateMutation.mutate(
            {
                amount: watchAmount.toString(),
                resolutionToken,
                pin,
                bankCode,
                                accountNumber,
                accountName: resolvedName,
                ...(narration.trim() ? { narration: narration.trim() } : {}),
            },
            {
                onSuccess: (res) => {
                    // The withdrawal is recorded and the bank transfer is
                    // being sent in the background, which can take a while.
                    // Tell the customer straight away instead of making them
                    // watch a spinner. Polling (useTransferStatus) keeps
                    // running and flips this to success/error if the result
                    // comes in while they're still here.
                    setTxId(res.id);
                    setTxState("review");

                    // The ledger debit already happened server-side by the
                    // time this response comes back (see
                    // WithdrawalService.initiateWithdrawal) — invalidate
                    // now so the balance and transaction history shown
                    // elsewhere in the app aren't stale while the polling
                    // above resolves the actual outcome. Without the
                    // transactions invalidation, the new withdrawal only
                    // ever appeared after an unrelated manual refresh
                    // happened to refetch that list — confirmed live
                    // 2026-09-27.
                    queryClient.invalidateQueries({ queryKey: walletKeys.balance() });
                    queryClient.invalidateQueries({ queryKey: overviewKeys.all });
                    queryClient.invalidateQueries({ queryKey: transactionKeys.all });

                    if (saveAccount) {
                        const isAlreadySaved = savedAccounts.some(a => a.accountNumber === accountNumber && a.bankCode === bankCode);
                        if (!isAlreadySaved) {
                            saveBankMutation.mutate({
                                bankCode, accountNumber, accountName: resolvedName
                            });
                        }
                    }
                },
                onError: (err: any) => {
                    toast.error(err.response?.data?.message || "Transfer failed");
                    setTxState("error");
                }
            }
        );
    };

    const isFormValid = isValidAmount && !!bankCode && accountNumber.length === 10 && !!resolvedName;

    return (
        <RequireKyc>
            <div className="mx-auto max-w-5xl space-y-8">
                {/* ── Top Header ── */}
                <div className="text-center md:text-left">
                    <h1 className="text-3xl font-bold text-ink">Transfer Funds</h1>
                    <p className="mt-2 text-sm text-body">
                        Transfer money securely to your local bank account.
                    </p>
                </div>

                <Tabs value={tab} onValueChange={(v) => setTab(v as "naira" | "abroad")}>
                    <TabsList className="w-full max-w-xs grid grid-cols-2">
                        <TabsTrigger value="naira">Naira</TabsTrigger>
                        <TabsTrigger value="abroad">Abroad</TabsTrigger>
                    </TabsList>

                    <TabsContent value="abroad" className="pt-6">
                        <AbroadTab initialExternalAccountId={externalAccountId} />
                    </TabsContent>

                    <TabsContent value="naira" className="pt-6">
                <div className="grid grid-cols-1 gap-6 md:grid-cols-12 md:gap-10">
                    {/* ── Left Column (Form) ── */}
                    <div className="space-y-6 md:col-span-7">
                        <Panel flush className="border-none bg-transparent shadow-none sm:border-solid sm:bg-white sm:shadow-sm -mx-4 sm:mx-0 px-4 sm:px-6 py-2 sm:py-6">
                            <PanelBody className="space-y-6 sm:space-y-8">
                                {repeatNote && (
                                    <p className="rounded-xl border border-violet-500/20 bg-violet-500/5 px-4 py-3 text-sm font-medium text-violet-700 dark:text-violet-300">
                                        Filled in from your past transfer. You can change the amount before you send.
                                    </p>
                                )}
                                {/* Available Balance Display */}
                                <div className="rounded-xl bg-violet-500/10 p-5 sm:p-6 border border-violet-500/20">
                                    <p className="text-xs font-semibold uppercase tracking-wider text-violet-400">
                                        Available Balance
                                    </p>
                                    <p className="mt-2 font-mono text-3xl sm:text-4xl font-bold tracking-tight text-ink break-all drop-shadow-sm">
                                        {formatNaira(transferable)}
                                    </p>
                                </div>

                                {/* Bank Selector UI */}
                                <div className="space-y-4">
                                    <div className="space-y-2">
                                        <Label>Select Bank</Label>
                                        <Popover open={bankPickerOpen && !pickerViewport.isMobile} onOpenChange={setBankPickerOpen}>
                                            <PopoverTrigger asChild>
                                                <button
                                                    type="button"
                                                    className="hidden h-12 w-full items-center justify-between rounded-md border border-border bg-white px-3 text-sm hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-600 md:flex"
                                                >
                                                    <span className={bankName ? "text-ink" : "text-muted"}>
                                                        {bankName || "Select a bank"}
                                                    </span>
                                                    <ChevronsUpDown className="h-4 w-4 shrink-0 opacity-50" />
                                                </button>
                                            </PopoverTrigger>
                                            <PopoverContent className="w-[340px] p-0 shadow-none md:w-[400px]">
                                                <div className="rounded-md border-0 bg-white shadow-none">
                                                    <div className="flex items-center gap-2 border-b border-border px-3 py-2">
                                                        <Search className="h-4 w-4 shrink-0 text-muted" />
                                                        <input
                                                            autoFocus
                                                            className="h-9 w-full bg-transparent text-sm outline-none placeholder:text-muted"
                                                            placeholder="Search banks..."
                                                            value={bankSearchQuery}
                                                            onChange={(e) => setBankSearchQuery(e.target.value)}
                                                        />
                                                    </div>
                                                    <div className="max-h-[250px] overflow-y-auto p-1">
                                                        {filteredBankList.length === 0 ? (
                                                            <p className="px-2 py-3 text-center text-xs text-muted">No banks found.</p>
                                                        ) : (
                                                            filteredBankList.map(b => (
                                                                <button
                                                                    key={b.bankCode}
                                                                    type="button"
                                                                    className={cn(
                                                                        "flex w-full items-center rounded-sm px-2 py-2.5 text-left text-sm hover:bg-gray-100 dark:hover:bg-gray-800",
                                                                        bankCode === b.bankCode && "bg-violet-50 dark:bg-violet-500/20 font-medium text-violet-700 dark:text-violet-300"
                                                                    )}
                                                                    onClick={() => {
                                                                        setBankCode(b.bankCode);
                                                                        setBankName(b.bankName);
                                                                        setBankPickerOpen(false);
                                                                        setBankSearchQuery("");
                                                                    }}
                                                                >
                                                                    {b.bankName}
                                                                </button>
                                                            ))
                                                        )}
                                                    </div>
                                                </div>
                                            </PopoverContent>
                                        </Popover>
                                        <Dialog open={bankPickerOpen && pickerViewport.isMobile} onOpenChange={setBankPickerOpen}>
                                            <DialogTrigger asChild>
                                                <button
                                                    type="button"
                                                    className="flex h-12 w-full items-center justify-between rounded-md border border-border bg-white px-3 text-sm hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-violet-600 md:hidden"
                                                >
                                                    <span className={bankName ? "text-ink" : "text-muted"}>
                                                        {bankName || "Select a bank"}
                                                    </span>
                                                    <ChevronsUpDown className="h-4 w-4 shrink-0 opacity-50" />
                                                </button>
                                            </DialogTrigger>
                                            <DialogContent
                                                hideCloseButton
                                                style={mobilePickerStyle}
                                                className="flex flex-col gap-0 overflow-hidden rounded-2xl border-border bg-white p-0 shadow-none"
                                            >
                                                <div className="shrink-0 border-b border-border px-4 pb-3 pt-5">
                                                    <DialogTitle className="mb-3 pr-8 text-left text-base">Select a bank</DialogTitle>
                                                    <div className="flex items-center gap-2 rounded-md border border-border px-3">
                                                        <Search className="h-4 w-4 shrink-0 text-muted" />
                                                        <input
                                                            autoFocus
                                                            className="h-11 w-full bg-transparent text-sm outline-none placeholder:text-muted"
                                                            placeholder="Search banks..."
                                                            value={bankSearchQuery}
                                                            onChange={(e) => setBankSearchQuery(e.target.value)}
                                                        />
                                                    </div>
                                                </div>
                                                <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1">
                                                    {filteredBankList.length === 0 ? (
                                                        <p className="px-2 py-3 text-center text-xs text-muted">No banks found.</p>
                                                    ) : (
                                                        filteredBankList.map((b) => (
                                                            <button
                                                                key={b.bankCode}
                                                                type="button"
                                                                className={cn(
                                                                    "flex w-full items-center rounded-sm px-3 py-3 text-left text-sm hover:bg-gray-100 dark:hover:bg-gray-800",
                                                                    bankCode === b.bankCode && "bg-violet-50 font-medium text-violet-700 dark:bg-violet-500/20 dark:text-violet-300"
                                                                )}
                                                                onClick={() => {
                                                                    setBankCode(b.bankCode);
                                                                    setBankName(b.bankName);
                                                                    setBankPickerOpen(false);
                                                                    setBankSearchQuery("");
                                                                }}
                                                            >
                                                                {b.bankName}
                                                            </button>
                                                        ))
                                                    )}
                                                </div>
                                            </DialogContent>
                                        </Dialog>
                                    </div>

                                    <div className="space-y-2">
                                        <Label>Account Number</Label>
                                        <div className="relative">
                                            <Input 
                                                className="h-12"
                                                placeholder="e.g. 0123456789" 
                                                maxLength={10}
                                                value={accountNumber}
                                                onChange={(e) => setAccountNumber(e.target.value.replace(/\D/g, ''))}
                                            />
                                            {resolveMutation.isPending && (
                                                <Loader2 className="absolute right-3 top-3.5 h-5 w-5 animate-spin text-muted" />
                                            )}
                                        </div>
                                    </div>

                                    <div className="space-y-2">
                                        <Label>Account Name</Label>
                                        <div className="flex h-12 w-full items-center rounded-md border border-border bg-gray-50 px-3 text-sm text-body">
                                            {resolvedName ? (
                                                <span className="font-medium text-ink">{resolvedName}</span>
                                            ) : (
                                                <span className="text-muted/50">—</span>
                                            )}
                                        </div>
                                    </div>

                                    <div className="flex items-center justify-between rounded-xl bg-white p-4 border border-border">
                                        <div>
                                            <p className="text-sm font-bold text-ink">Save account</p>
                                            <p className="text-xs text-muted">Save this account for future transfers</p>
                                        </div>
                                        <Switch checked={saveAccount} onCheckedChange={setSaveAccount} />
                                    </div>
                                    
                                    {savedAccounts.length > 0 && (
                                        <div className="border-t border-border pt-4">
                                            <div className="mb-3">
                                                <p className="text-xs font-semibold uppercase tracking-wider text-muted">Saved beneficiaries</p>
                                                <p className="mt-1 text-xs text-muted">Choose one to fill in their bank details.</p>
                                            </div>
                                            <div className="flex gap-3 overflow-x-auto pb-2 pt-1 pr-2 scrollbar-hide">
                                                {savedAccounts.map(acc => (
                                                    <div key={acc.id} className="relative flex-shrink-0 pt-1 pr-1">
                                                    <button
                                                        type="button"
                                                        aria-label={`Use ${acc.accountName}, ${acc.bankName}, account ending ${acc.accountNumber.slice(-4)}`}
                                                        onClick={() => handleSelectSavedAccount(acc)}
                                                        className={cn(
                                                            "flex w-[210px] items-center gap-3 rounded-2xl border p-3 text-left shadow-sm transition-all hover:-translate-y-0.5 hover:shadow-md",
                                                            bankCode === acc.bankCode && accountNumber === acc.accountNumber 
                                                                ? "border-violet-500 bg-violet-50 text-violet-900 ring-2 ring-violet-500/15 dark:bg-violet-500/15 dark:text-violet-200"
                                                                : "border-border bg-white text-ink hover:border-violet-200 hover:bg-violet-50/40 dark:bg-gray-950 dark:hover:bg-violet-950/30"
                                                        )}
                                                    >
                                                        {acc.iconUrl ? (
                                                            <img src={acc.iconUrl} alt="" className="h-10 w-10 shrink-0 rounded-xl bg-white object-contain p-1.5 shadow-sm" />
                                                        ) : (
                                                            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-violet-100 text-violet-700 dark:bg-violet-500/20 dark:text-violet-300">
                                                                <Landmark className="h-5 w-5" />
                                                            </div>
                                                        )}
                                                        <span className="min-w-0 flex-1">
                                                            <span className="block truncate text-sm font-semibold">{acc.accountName}</span>
                                                            <span className="mt-0.5 block truncate text-xs text-muted">{acc.bankName}</span>
                                                            <span className="mt-1 block font-mono text-[11px] tracking-wide text-muted">•••• {acc.accountNumber.slice(-4)}</span>
                                                        </span>
                                                        {bankCode === acc.bankCode && accountNumber === acc.accountNumber && (
                                                            <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-violet-600 text-white">
                                                                <Check className="h-3 w-3" />
                                                            </span>
                                                        )}
                                                    </button>
                                                    <button
                                                        type="button"
                                                        aria-label={`Remove saved account ${acc.accountName}`}
                                                        onClick={() => setAccountToRemove(acc)}
                                                        className="absolute right-0 top-0 z-10 flex h-6 w-6 items-center justify-center rounded-full border border-border bg-white text-muted shadow-sm transition-colors hover:bg-red-50 hover:text-red-600"
                                                    >
                                                        <X className="h-3.5 w-3.5" />
                                                    </button>
                                                    </div>
                                                ))}
                                            </div>
                                        </div>
                                    )}
                                </div>

                                {/* Amount Selector */}
                                <div className="space-y-3 pt-4 border-t border-border">
                                    <Label>Amount (₦)</Label>
                                    <div className="relative">
                                        <span className="absolute left-4 top-1/2 -translate-y-1/2 font-mono text-lg text-muted">
                                            ₦
                                        </span>
                                        <Input 
                                            type="number"
                                            className="h-16 pl-10 font-mono text-2xl"
                                            placeholder="0.00"
                                            {...form.register("amount", { valueAsNumber: true })}
                                            min={0}
                                        />
                                    </div>
                                    
                                    <div className="flex flex-wrap gap-2">
                                        {PRESET_AMOUNTS.map(preset => (
                                            <Chip 
                                                key={preset}
                                                active={watchAmount === preset}
                                                onClick={() => form.setValue("amount", preset, { shouldValidate: true })}
                                            >
                                                +{formatNaira(preset)}
                                            </Chip>
                                        ))}
                                        <Chip
                                            active={watchAmount === maxAmount && maxAmount > 0}
                                            onClick={() => {
                                                // Leaves room for the fee, which is charged on top.
                                                if (maxAmount > 0) {
                                                    form.setValue("amount", maxAmount, { shouldValidate: true });
                                                }
                                            }}
                                            className="font-semibold text-violet-600 dark:text-violet-400"
                                        >
                                            Max
                                        </Chip>
                                    </div>

                                    {form.formState.errors.amount && (
                                        <p className="text-xs text-red-500">{form.formState.errors.amount.message}</p>
                                    )}
                                    {watchAmount > 0 && !isValidAmount && !form.formState.errors.amount && (
                                        <p className="text-xs text-red-500">
                                            {fee > 0 ? (
                                                <>Insufficient funds for this amount plus the {formatNaira(fee)} fee.</>
                                            ) : (
                                                "Insufficient funds for this amount."
                                            )}
                                        </p>
                                    )}
                                                                        {watchAmount > 0 && fee > 0 && (
                                        <p className="text-xs text-muted">
                                            Transfer fee: {formatNaira(fee)}, added on top. The recipient gets the full amount.
                                        </p>
                                    )}
                                </div>

                                {/* Narration — optional; when left empty nothing is sent or printed on the receipt */}
                                <div className="space-y-2 pt-4 border-t border-border">
                                    <div className="flex items-baseline justify-between">
                                        <Label htmlFor="narration">Narration <span className="font-normal text-muted">(optional)</span></Label>
                                        <span className="text-xs text-muted tabular-nums">{narration.length}/{NARRATION_MAX}</span>
                                    </div>
                                    <Input
                                        id="narration"
                                        type="text"
                                        value={narration}
                                        onChange={(e) => setNarration(cleanNarrationInput(e.target.value))}
                                        maxLength={NARRATION_MAX}
                                        placeholder="What's this for? e.g. October rent"
                                        autoComplete="off"
                                    />
                                </div>
                            </PanelBody>
                        </Panel>
                    </div>

                    {/* ── Right Column (Summary & Submit) ── */}
                    <div className="space-y-6 md:col-span-5 px-4 sm:px-0">
                        <Panel flush className="border-none bg-transparent shadow-none sm:border-solid sm:bg-white sm:shadow-sm sm:p-5">
                            <PanelHeader title="Transaction Summary" className="px-2 sm:px-0" />
                            <PanelBody className="px-2 sm:px-0">
                                <div className="space-y-4">
                                    <div className="flex justify-between text-sm">
                                        <span className="text-body">Recipient gets</span>
                                        <span className="font-mono text-ink">{formatNaira(watchAmount || 0)}</span>
                                    </div>
                                    <div className="flex justify-between text-sm">
                                        <span className="text-body">Transfer fee</span>
                                        <span className="font-mono text-ink">{formatNaira(fee)}</span>
                                    </div>

                                    <div className="my-2 border-t border-dashed border-border" />

                                    <div className="flex justify-between text-base font-bold">
                                        <span className="text-ink">Total from your wallet</span>
                                        <span className="font-mono text-violet-600 dark:text-violet-400">
                                            {formatNaira(totalDebit)}
                                        </span>
                                    </div>

                                    <p className="text-xs text-body">
                                        If the transfer fails, the amount is returned to your wallet. The fee is not refunded.
                                    </p>
                                </div>
                            </PanelBody>
                        </Panel>

                        <Button 
                            variant="primary" 
                            size="lg" 
                            fullWidth
                            disabled={!isFormValid}
                            onClick={() => {
                                // Reset state before opening modal
                                setTxId(null);
                                setTxState("confirm");
                                setModalOpen(true);
                            }}
                        >
                            Transfer Now
                        </Button>
                    </div>
                </div>
                    </TabsContent>
                </Tabs>
            </div>

            <ConfirmRemoveDialog
                open={!!accountToRemove}
                title="Remove saved account?"
                description={
                    <>
                        {accountToRemove?.accountName} ({accountToRemove?.bankName} {accountToRemove?.accountNumber}) will be removed from your saved accounts. You can save it again the next time you transfer.
                    </>
                }
                loading={deleteSavedAccount.isPending}
                onConfirm={confirmRemoveSavedAccount}
                onCancel={() => setAccountToRemove(null)}
            />

            {/* ── Confirmation Modal ── */}
            <TransactionModal
                open={modalOpen}
                onOpenChange={setModalOpen}
                state={txState}
                // Confirm UI
                confirmTitle="Review Transfer"
                confirmButtonLabel="Confirm & Send"
                onConfirm={handleConfirm}
                onCancel={() => setModalOpen(false)}
                confirmContent={
                    <div className="space-y-4 pt-2 pb-4">
                        <div className="rounded-xl border border-border bg-gray-50 p-4 space-y-3">
                            <div className="flex justify-between text-sm">
                                <span className="text-muted">To</span>
                                <span className="font-medium text-ink text-right">
                                    {bankName}<br/>
                                    <span className="text-xs text-body font-mono">{maskAccount(accountNumber)}</span>
                                </span>
                            </div>
                                                        <div className="flex justify-between text-sm">
                                <span className="text-muted">Account Name</span>
                                <span className="font-medium text-ink truncate max-w-[150px]">
                                    {resolvedName}
                                </span>
                            </div>
                            {narration.trim() && (
                                <div className="flex justify-between gap-4 text-sm">
                                    <span className="text-muted">Narration</span>
                                    <span className="font-medium text-ink text-right break-words max-w-[180px]">
                                        {narration.trim()}
                                    </span>
                                </div>
                            )}
                        </div>
                        <div className="space-y-2 px-1">
                            <div className="flex justify-between text-sm">
                                <span className="text-muted">Amount</span>
                                <span className="font-mono">{formatNaira(watchAmount)}</span>
                            </div>
                            <div className="flex justify-between text-sm">
                                <span className="text-muted">Fee</span>
                                <span className="font-mono">{formatNaira(fee)}</span>
                            </div>
                            <div className="flex justify-between font-bold text-base">
                                <span>Total</span>
                                <span className="font-mono">{formatNaira(totalDebit)}</span>
                            </div>
                        </div>
                    </div>
                }
                // Processing UI
                processingText="Sending your transfer..."
                // Shown as soon as the withdrawal is accepted. The bank
                // transfer is still in progress, so this is deliberately not
                // the "success" state; the real outcome replaces it if it
                // arrives while this is open, and a notification follows
                // either way.
                reviewTitle="Transfer on its way"
                reviewDescription={
                    <p>
                        We&apos;re sending <span className="font-bold">{formatNaira(watchAmount)}</span> to{" "}
                        <span className="font-bold">{resolvedName}</span>
                        {bankName ? ` (${bankName})` : ""}. Most transfers arrive within a few minutes.
                        We&apos;ll notify you when it lands, so you can safely close this.
                    </p>
                }
                reviewButtonLabel="View transactions"
                onReviewAction={() => {
                    setModalOpen(false);
                    router.push("/transactions");
                }}
                // Success UI
                successTitle="Transfer Successful"
                successDescription={
                    <p>
                        We have successfully sent <span className="font-bold">{formatNaira(watchAmount)}</span> to your bank account. It should arrive shortly.
                    </p>
                }
                successButtonLabel="View transactions"
                onSuccessAction={() => {
                    setModalOpen(false);
                    router.push("/transactions");
                }}
                // Error UI
                errorTitle="Transfer Failed"
                errorDescription={
                    failedAtBank ? (
                        // The bank's own reason can be internal (e.g. about
                        // NePay's pool account), so it isn't shown here.
                        <p>
                            The bank couldn&apos;t complete this transfer.{" "}
                            <span className="font-bold">{formatNaira(totalDebit)}</span>
                            has been returned to your wallet.{fee > 0 ? " The fee is not refunded." : ""}
                        </p>
                    ) : (
                        <p>{initiateMutation.error?.message || "We encountered an unexpected error."}</p>
                    )
                }
                errorButtonLabel={failedAtBank ? "Close" : "Edit Amount"}
                onErrorAction={() => setModalOpen(false)}
                // PIN
                onPinSubmit={handlePinSubmit}
            />
        </RequireKyc>
    );
}

/** Transfer's Abroad tab — pick a saved Bridge recipient (or add a new one), then the same SendForm bridge-send-abroad.tsx already uses. */
function AbroadTab({ initialExternalAccountId }: { initialExternalAccountId: string | null }) {
    const { data: recipients, isPending: recipientsLoading } = useBridgeExternalAccounts();
    const [selectedId, setSelectedId] = React.useState<string | null>(initialExternalAccountId);
    const [addOpen, setAddOpen] = React.useState(false);

    const recipient = recipients?.find((r) => r.id === selectedId) ?? null;

    if (recipient) {
        return <SendForm key={recipient.id} recipient={recipient} onSent={() => setSelectedId(null)} />;
    }

    return (
        <>
            <Panel>
                <PanelHeader
                    title="Who are you sending to?"
                    description="Pick a recipient, or add a new one"
                    action={
                        <Button size="sm" variant="primary" onClick={() => setAddOpen(true)}>
                            <Plus className="mr-1.5 h-3.5 w-3.5" />
                            Add recipient
                        </Button>
                    }
                />
                <PanelBody>
                    {recipientsLoading ? (
                        <Skeleton className="h-16 w-full rounded-xl" />
                    ) : !recipients || recipients.length === 0 ? (
                        <EmptyState
                            icon={Building2}
                            heading="No recipients yet"
                            description="Add a bank account abroad to send money to."
                            className="py-8"
                        />
                    ) : (
                        <div className="space-y-2">
                            {recipients.map((r) => (
                                <button
                                    key={r.id}
                                    type="button"
                                    onClick={() => setSelectedId(r.id)}
                                    className="flex w-full items-center justify-between rounded-lg border border-border bg-white px-3 py-2.5 text-left transition-colors hover:border-violet-300 dark:bg-gray-900"
                                >
                                    <span>
                                        <span className="block text-sm font-bold text-ink">{r.accountOwnerName}</span>
                                        <span className="block text-xs text-muted">
                                            {r.currency} account ending •••• {r.last4}
                                        </span>
                                    </span>
                                    <ChevronRight className="h-4 w-4 shrink-0 text-violet-600" />
                                </button>
                            ))}
                        </div>
                    )}
                </PanelBody>
            </Panel>

            <AddRecipientModal open={addOpen} onOpenChange={setAddOpen} onCreated={(id) => setSelectedId(id)} />
        </>
    );
}
