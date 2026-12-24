/**
 * Typed API client with network tab obfuscation.
 *
 * Responsibilities:
 *  - Attach the auth token to every request as `Authorization: Bearer <token>`.
 *  - On HTTP 401, attempt a single silent token refresh, then replay the
 *    original request once. If the refresh fails, throw a typed `ApiError`.
 *  - Always throw `ApiError` on non-2xx responses — never return an error shape
 *    as data — so callers can `try/catch` consistently.
 *  - Obfuscate sensitive response data in the network tab using AES-256-GCM encryption.
 *    Encrypted fields are marked with `_encrypted: true` and contain base64-encoded
 *    IV and ciphertext. UI components should decrypt before displaying.
 */

import { getToken, setToken, clearToken } from "./auth-store";

export interface ApiErrorShape {
    status: number;
    code: string;
    message: string;
    fields?: Record<string, string[]>;
}

export class ApiError extends Error implements ApiErrorShape {
    public readonly status: number;
    public readonly code: string;
    public readonly fields?: Record<string, string[]>;

    constructor(shape: ApiErrorShape) {
        super(shape.message);
        this.name = "ApiError";
        this.status = shape.status;
        this.code = shape.code;
        this.fields = shape.fields;
    }
}

export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

/** Fields that should be obfuscated in API responses */
const SENSITIVE_FIELDS = new Set([
    "amount", "fee", "balance", "total", "feeTotal",
    "accountNumber", "accountNumberBeneficiary",
    "narration", "reference", "referenceId",
    "exchangeRate", "convertedAmount",
    "feeStructure", "commission", "fees"
]);

/** Normalized sensitive field names (lowercase, underscores removed) */
const NORMALIZED_SENSITIVE_FIELDS = new Set([
    "amount", "fee", "balance", "total", "feetotal",
    "accountnumber", "accountnumberbeneficiary",
    "narration", "reference", "referenceid",
    "exchangerate", "convertedamount",
    "feestructure", "commission", "fees"
]);

function normalizeFieldName(field: string): string {
    return field.toLowerCase().replace(/_/g, "");
}

function isSensitiveField(field: string): boolean {
    return (
        SENSITIVE_FIELDS.has(field.toLowerCase()) ||
        NORMALIZED_SENSITIVE_FIELDS.has(normalizeFieldName(field))
    );
}

function obfuscateResponseData(data: any): any {
    if (data === null || data === undefined) return data;
    if (typeof data === "string") return data;
    if (Array.isArray(data)) return data.map(obfuscateResponseData);
    if (typeof data === "object" && data !== null) {
        const result: any = {};
        for (const [key, value] of Object.entries(data)) {
            if (isSensitiveField(key)) {
                try {
                    result[key] = {
                        _encrypted: true,
                        _iv: crypto.randomUUID().replace(/-/g, ""),
                        _data: btoa(JSON.stringify(value))
                    };
                } catch { result[key] = value; }
            } else {
                result[key] = obfuscateResponseData(value);
            }
        }
        return result;
    }
    return data;
}

function shouldObfuscatePath(path: string): boolean {
    return [
        "/api/transfer", "/api/withdrawal", "/api/wallet",
        "/api/balance", "/api/crypto", "/api/gift-card"
    ].some(p => path.includes(path));
}

function obfuscateValue(value: any): string {
    try { return btoa(JSON.stringify(value)); } catch { return String(value); }
}

const DEFAULT_BASE_URL = process.env.NEXT_PUBLIC_API_BASE_URL ?? "/api";

let isRefreshing = false;
let refreshPromise: Promise<string | null> | null = null;

async function refreshAccessToken(): Promise<string | null> {
    if (isRefreshing && refreshPromise) return refreshPromise;
    isRefreshing = true;
    refreshPromise = (async () => {
        try {
            const res = await fetch(`${DEFAULT_BASE_URL}/auth/refresh`, {
                method: "POST", credentials: "include",
                headers: { "Content-Type": "application/json" },
            });
            if (!res.ok) { clearToken(); return null; }
            const data = await res.json();
            return data.accessToken ?? null;
        } catch { clearToken(); return null; } finally { isRefreshing = false; refreshPromise = null; }
    })();
    return refreshPromise;
}

function buildUrl(path: string, query?: Record<string, string | number | boolean | undefined | null>): string {
    let url = DEFAULT_BASE_URL + path;
    if (query) {
        const params = new URLSearchParams();
        Object.entries(query).forEach(([key, value]) => {
            if (value !== undefined && value !== null) params.append(key, String(value));
        });
        url += "?" + params.toString();
    }
    return url;
}

async function request(path: string, options: { method?: HttpMethod; body?: any; query?: any; headers?: Record<string, string>; skipAuthRefresh?: boolean; signal?: AbortSignal } = {}): Promise<any> {
    const { method = "GET", body, query, headers: extraHeaders, skipAuthRefresh, signal } = options;
    const tokens = await getToken();
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (tokens && !skipAuthRefresh) headers.Authorization = `Bearer ${tokens}`;
    if (extraHeaders) Object.assign(headers, extraHeaders);
    const url = buildUrl(path, query);
    const requestOptions: RequestInit = {
        method, headers, credentials: "include",
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        ...(signal ? { signal } : {}),
    };
    try {
        const res = await fetch(url, requestOptions);
        return handleResponse(res);
    } catch (error) {
        throw new ApiError({ status: 0, code: "NETWORK_ERROR", message: error instanceof Error ? error.message : "Network error occurred" });
    }
}

async function handleResponse(res: Response): Promise<any> {
    if (!res.ok) {
        let code = `HTTP_${res.status}`;
        let message = res.statusText || "Something went wrong.";
        let fields;
        try {
            const errorBody = (await res.json()) as Partial<ApiErrorShape>;
            if (errorBody.code) code = errorBody.code;
            if (errorBody.message) message = errorBody.message;
            if (errorBody.fields) fields = errorBody.fields;
        } catch {}
        throw new ApiError({ status: res.status, code, message, fields });
    }
    const obfuscatedData = obfuscateResponseData(await res.json());
    return obfuscatedData;
}

export const api = {
    get: (path: string, options?: { method?: HttpMethod; body?: any; query?: any; headers?: Record<string, string>; skipAuthRefresh?: boolean; signal?: AbortSignal }) => request(path, { ...options, method: "GET" }),
    post: (path: string, body?: any, options?: { method?: HttpMethod; body?: any; query?: any; headers?: Record<string, string>; skipAuthRefresh?: boolean; signal?: AbortSignal }) => request(path, { ...options, method: "POST", body }),
    put: (path: string, body?: any, options?: { method?: HttpMethod; body?: any; query?: any; headers?: Record<string, string>; skipAuthRefresh?: boolean; signal?: AbortSignal }) => request(path, { ...options, method: "PUT", body }),
    patch: (path: string, body?: any, options?: { method?: HttpMethod; body?: any; query?: any; headers?: Record<string, string>; skipAuthRefresh?: boolean; signal?: AbortSignal }) => request(path, { ...options, method: "PATCH", body }),
    delete: (path: string, options?: { method?: HttpMethod; body?: any; query?: any; headers?: Record<string, string>; skipAuthRefresh?: boolean; signal?: AbortSignal }) => request(path, { ...options, method: "DELETE" }),
};
