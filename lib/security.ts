import crypto from "node:crypto";
import type { AuthMode } from "./types";

const SECRET_KEY_RE =
  /(?:secret|token|password|passwd|pwd|api[_-]?key|access[_-]?key|private[_-]?key|auth|credential|signing[_-]?key|encryption[_-]?key|client[_-]?secret|session[_-]?key|webhook[_-]?secret|bearer)/i;

const ASSIGNMENT_RE =
  /((?:["']?[A-Za-z0-9_.-]*(?:secret|token|password|passwd|pwd|api[_-]?key|access[_-]?key|private[_-]?key|auth|credential|signing[_-]?key|encryption[_-]?key|client[_-]?secret|session[_-]?key|webhook[_-]?secret|bearer)[A-Za-z0-9_.-]*["']?)\s*[:=]\s*)(["']?)([A-Za-z0-9+/=._~-]{20,})(\2)/gi;

const PEM_PRIVATE_KEY_RE =
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g;

const ASWT_TOKEN_RE = /(?<![A-Za-z0-9_])aswt_[A-Za-z0-9._=-]{6,}/g;
const VERCEL_BLOB_TOKEN_RE = /(?<![A-Za-z0-9_])vercel_blob_rw_[A-Za-z0-9._=-]{8,}/g;
const VERCEL_TOKEN_RE = /(?<![A-Za-z0-9_])(?:vcp|vck|vca)_[A-Za-z0-9._=-]{16,}/g;
const BEARER_TOKEN_RE = /\b(Bearer[ \t]+)([A-Za-z0-9._~+/=-]{6,})/gi;
const URI_USERINFO_RE = /([a-z][a-z0-9+.-]*:\/\/)([^/\s:@"'`]+):([^/\s@"']+)@/gi;
const GITHUB_PAT_CLASSIC_RE = /(?<![A-Za-z0-9_])(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}/g;
const GITHUB_PAT_FINE_RE = /(?<![A-Za-z0-9_])github_pat_[A-Za-z0-9_]{16,}/g;
const AWS_ACCESS_KEY_RE = /(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9])/g;
const GOOGLE_API_KEY_RE = /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{25,}/g;
const SK_API_KEY_RE = /(?<![A-Za-z0-9_-])sk-[A-Za-z0-9_-]{20,}/g;
const SLACK_TOKEN_RE = /(?<![A-Za-z0-9_-])xox[baprs]-[0-9A-Za-z-]{10,}/g;

export function scrubString(input: string): { value: string; redacted: boolean } {
  let out = input;
  let redacted = false;

  const replacePattern = (
    re: RegExp,
    replacer: string | ((...args: string[]) => string),
  ) => {
    const next = out.replace(re, replacer as (...args: string[]) => string);
    if (next !== out) {
      redacted = true;
      out = next;
    }
  };

  replacePattern(PEM_PRIVATE_KEY_RE, "[REDACTED_PRIVATE_KEY]");
  replacePattern(ASWT_TOKEN_RE, "[REDACTED_ASWT_TOKEN]");
  replacePattern(VERCEL_BLOB_TOKEN_RE, "[REDACTED_VERCEL_BLOB_TOKEN]");
  replacePattern(VERCEL_TOKEN_RE, "[REDACTED_VERCEL_TOKEN]");
  replacePattern(GITHUB_PAT_CLASSIC_RE, "[REDACTED_GITHUB_TOKEN]");
  replacePattern(GITHUB_PAT_FINE_RE, "[REDACTED_GITHUB_TOKEN]");
  replacePattern(AWS_ACCESS_KEY_RE, "[REDACTED_AWS_KEY]");
  replacePattern(GOOGLE_API_KEY_RE, "[REDACTED_GOOGLE_KEY]");
  replacePattern(SK_API_KEY_RE, "[REDACTED_SK_KEY]");
  replacePattern(SLACK_TOKEN_RE, "[REDACTED_SLACK_TOKEN]");
  replacePattern(BEARER_TOKEN_RE, "$1[REDACTED_BEARER]");
  replacePattern(URI_USERINFO_RE, "$1$2:[REDACTED_PASSWORD]@");
  replacePattern(ASSIGNMENT_RE, "$1$2[REDACTED_SECRET]$4");

  return { value: out, redacted };
}

export function scrubSecrets<T>(input: T, parentKey = ""): { value: T; redacted: boolean } {
  if (typeof input === "string") {
    if (parentKey && SECRET_KEY_RE.test(parentKey) && input.trim().length > 0) {
      return { value: "[REDACTED]" as unknown as T, redacted: true };
    }
    const res = scrubString(input);
    return { value: res.value as unknown as T, redacted: res.redacted };
  }

  if (Array.isArray(input)) {
    let redacted = false;
    const mapped = input.map((item) => {
      const res = scrubSecrets(item, parentKey);
      if (res.redacted) redacted = true;
      return res.value;
    });
    return { value: mapped as unknown as T, redacted };
  }

  if (input && typeof input === "object") {
    let redacted = false;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
      if (SECRET_KEY_RE.test(k) && typeof v === "string" && v.trim().length > 0) {
        out[k] = "[REDACTED]";
        redacted = true;
      } else {
        const res = scrubSecrets(v, k);
        if (res.redacted) redacted = true;
        out[k] = res.value;
      }
    }
    return { value: out as T, redacted };
  }

  return { value: input, redacted: false };
}

export function sha256Hex(content: string | Buffer): string {
  return crypto.createHash("sha256").update(content).digest("hex");
}

export function sanitizeId(raw: string, fallback = "default"): string {
  const cleaned = String(raw || "")
    .trim()
    .replace(/[^a-zA-Z0-9._-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 96);
  return cleaned || fallback;
}

function getHubSecret(): string {
  return (process.env.SWARM_V2_HUB_SECRET || "").trim();
}

export function getAuthStatus(): { auth_mode: AuthMode; auth_required: boolean } {
  const secret = getHubSecret();
  return {
    auth_mode: secret ? "bearer" : "open",
    auth_required: Boolean(secret),
  };
}

function timingSafeMatch(a: string, b: string): boolean {
  const hashA = crypto.createHash("sha256").update(a).digest();
  const hashB = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

export function verifyAuth(request: Request): { ok: boolean; status?: number; error?: string } {
  const secret = getHubSecret();
  if (!secret) {
    return { ok: true };
  }
  const auth = request.headers.get("authorization") || "";
  const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
  if (!match) {
    return {
      ok: false,
      status: 401,
      error: "Missing Authorization: Bearer <SWARM_V2_HUB_SECRET> header.",
    };
  }
  if (!timingSafeMatch(match[1].trim(), secret)) {
    return {
      ok: false,
      status: 401,
      error: "Invalid SWARM_V2_HUB_SECRET Bearer token.",
    };
  }
  return { ok: true };
}

export const verifyReadAuth = verifyAuth;
export const verifyWriteAuth = verifyAuth;
