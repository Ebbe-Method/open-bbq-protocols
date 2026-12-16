/**
 * Runtime-agnostic AES-256-GCM authenticated encryption for cloud connector tokens.
 *
 * Uses only standard Web Crypto (`crypto.subtle` + `crypto.getRandomValues`),
 * working identically in Deno Edge Functions, Node, and browsers.
 *
 * Envelope format:
 *   v1:<base64url(12-byte IV)>:<base64url(ciphertext || 16-byte GCM tag)>
 */

const ENVELOPE_VERSION = "v1";
const IV_BYTES = 12;
const KEY_BYTES = 32;
const MIN_CIPHERTEXT_BYTES = 16; // GCM authentication tag alone is 16 bytes

export class CloudConnectorCryptoConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CloudConnectorCryptoConfigError";
  }
}

export class CloudConnectorCryptoError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options?.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = "CloudConnectorCryptoError";
  }
}

function stripTrailingEquals(input: string): string {
  let end = input.length;
  while (end > 0 && input.charCodeAt(end - 1) === 61 /* '=' */) {
    end -= 1;
  }
  return end === input.length ? input : input.slice(0, end);
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]!);
  }
  return stripTrailingEquals(btoa(binary).replace(/\+/g, "-").replace(/\//g, "_"));
}

function base64UrlToBytes(input: string): Uint8Array {
  if (!/^[A-Za-z0-9_-]+$/.test(input)) {
    throw new CloudConnectorCryptoError("Invalid base64url encoding.");
  }
  const padded = input.replace(/-/g, "+").replace(/_/g, "/") + "=".repeat((4 - (input.length % 4)) % 4);
  const binary = atob(padded);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function hexToBytes(hex: string): Uint8Array {
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i += 1) {
    out[i] = Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

/**
 * Decode a 32-byte encryption key from 64-char hex or base64/base64url.
 * Fails closed with CloudConnectorCryptoConfigError if unset or malformed.
 */
export function decodeEncryptionKey(keyMaterial: string | null | undefined): Uint8Array {
  const trimmed = typeof keyMaterial === "string" ? keyMaterial.trim() : "";
  if (!trimmed) {
    throw new CloudConnectorCryptoConfigError("CLOUD_CONNECTOR_ENCRYPTION_KEY is not configured.");
  }

  let bytes: Uint8Array;
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) {
    bytes = hexToBytes(trimmed);
  } else {
    const normalized = stripTrailingEquals(trimmed.replace(/\+/g, "-").replace(/\//g, "_"));
    try {
      bytes = base64UrlToBytes(normalized);
    } catch {
      throw new CloudConnectorCryptoConfigError(
        "CLOUD_CONNECTOR_ENCRYPTION_KEY must be a 32-byte key encoded as 64-char hex or base64.",
      );
    }
  }

  if (bytes.byteLength !== KEY_BYTES) {
    throw new CloudConnectorCryptoConfigError(
      `CLOUD_CONNECTOR_ENCRYPTION_KEY must decode to exactly ${KEY_BYTES} bytes.`,
    );
  }
  return bytes;
}

async function importAesGcmKey(keyMaterial: string | null | undefined): Promise<CryptoKey> {
  const raw = decodeEncryptionKey(keyMaterial);
  return await crypto.subtle.importKey(
    "raw",
    raw as unknown as BufferSource,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

export interface CryptoOptions {
  /** Optional authenticated additional data (e.g. `${userId}:${provider}`) bound into GCM tag. */
  aad?: string;
}

export async function encryptConnectorToken(
  plaintext: string,
  keyMaterial: string | null | undefined,
  options: CryptoOptions = {},
): Promise<string> {
  if (typeof plaintext !== "string" || plaintext.length === 0) {
    throw new CloudConnectorCryptoError("Cannot encrypt an empty token.");
  }

  const key = await importAesGcmKey(keyMaterial);
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const encoded = new TextEncoder().encode(plaintext);
  const params: AesGcmParams = {
    name: "AES-GCM",
    iv: iv as unknown as BufferSource,
    tagLength: 128,
    ...(options.aad ? { additionalData: new TextEncoder().encode(options.aad) as unknown as BufferSource } : {}),
  };

  const encrypted = await crypto.subtle.encrypt(params, key, encoded as unknown as BufferSource);
  return `${ENVELOPE_VERSION}:${bytesToBase64Url(iv)}:${bytesToBase64Url(new Uint8Array(encrypted))}`;
}

export async function decryptConnectorToken(
  envelope: string,
  keyMaterial: string | null | undefined,
  options: CryptoOptions = {},
): Promise<string> {
  if (typeof envelope !== "string" || !envelope.trim()) {
    throw new CloudConnectorCryptoError("Encrypted token payload is empty.");
  }

  const parts = envelope.split(":");
  const [version, ivPart, cipherPart] = parts;
  if (parts.length !== 3 || version !== ENVELOPE_VERSION || !ivPart || !cipherPart) {
    throw new CloudConnectorCryptoError("Unsupported encrypted token format.");
  }

  const iv = base64UrlToBytes(ivPart);
  const ciphertext = base64UrlToBytes(cipherPart);
  if (iv.byteLength !== IV_BYTES || ciphertext.byteLength < MIN_CIPHERTEXT_BYTES) {
    throw new CloudConnectorCryptoError("Malformed encrypted token payload.");
  }

  const key = await importAesGcmKey(keyMaterial);
  const params: AesGcmParams = {
    name: "AES-GCM",
    iv: iv as unknown as BufferSource,
    tagLength: 128,
    ...(options.aad ? { additionalData: new TextEncoder().encode(options.aad) as unknown as BufferSource } : {}),
  };

  try {
    const decrypted = await crypto.subtle.decrypt(params, key, ciphertext as unknown as BufferSource);
    return new TextDecoder("utf-8", { fatal: true }).decode(decrypted);
  } catch (cause) {
    throw new CloudConnectorCryptoError("Failed to authenticate or decrypt connector token.", { cause });
  }
}

/**
 * Generate a fresh random 32-byte key encoded as 64-char lowercase hex.
 * Intended for unit tests and local development key generation.
 */
export function generateTestEncryptionKey(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(KEY_BYTES));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}
