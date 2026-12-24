"use client";

import * as React from "react";
import { useSearchParams, useRouter } from "next/navigation";
import { RegisterStepThree } from "@/components/auth/RegisterStepThree";
import { toast } from "sonner";
import { useAuth } from "@/lib/auth-context";
import { parsePendingVerification } from "@/lib/verification-token";
import type { AuthTokensDto } from "@/lib/types/api";

export default function VerifyEmailPage() {
    const searchParams = useSearchParams();
    const router = useRouter();
    const { finalizeLogin } = useAuth();
    const email = searchParams.get("email");
    
    // The temp tokens stored from the login attempt
    const [tempTokens, setTempTokens] = React.useState<AuthTokensDto | null>(null);

    React.useEffect(() => {
        if (!email) {
            setTempTokens(null);
            router.replace("/login");
            return;
        }

        try {
            const result = parsePendingVerification(
                sessionStorage.getItem("pending_verification_tokens"),
                email,
            );

            if (result.kind !== "valid") {
                setTempTokens(null);
                if (result.kind === "mismatch" || result.kind === "invalid") {
                    sessionStorage.removeItem("pending_verification_tokens");
                    toast.error("That verification session is no longer valid. Please sign in again.");
                }
                router.replace("/login");
                return;
            }

            setTempTokens(result.tokens);
        } catch {
            setTempTokens(null);
            try {
                sessionStorage.removeItem("pending_verification_tokens");
            } catch {
                /* storage may be blocked; no usable pending state either way */
            }
            router.replace("/login");
        }
    }, [email, router]);

    const handleVerifySuccess = async () => {
        try {
            sessionStorage.removeItem("pending_verification_tokens");
        } catch {
            /* storage may be blocked; finalizeLogin clears it again where possible */
        }
        if (tempTokens) {
            // Verification has already succeeded. Make /users/me authoritative
            // for the freshly verified profile before the session is navigated on.
            // finalizeLogin re-checks the full token shape and email ownership;
            // a rejected pair must never establish a session.
            try {
                await finalizeLogin(tempTokens, { revalidate: true, expectedEmail: email });
            } catch {
                try {
                    sessionStorage.removeItem("pending_verification_tokens");
                } catch {
                    /* storage may be blocked; the rejected session is still not installed */
                }
                toast.error("That verification session is no longer valid. Please sign in again.");
                router.replace("/login");
            }
        } else {
            router.replace("/login");
        }
    };

    if (!email || !tempTokens) {
        return null;
    }

    return (
        <div className="space-y-8">
            <div className="space-y-1.5">
                <h1 className="text-3xl font-bold tracking-tight text-ink">
                    Verify your email
                </h1>
                <p className="text-sm text-body">
                    You need to verify your email address to continue.
                </p>
            </div>

            <RegisterStepThree 
                email={email} 
                isSubmitting={false} 
                onVerifySuccess={handleVerifySuccess} 
            />
        </div>
    );
}
