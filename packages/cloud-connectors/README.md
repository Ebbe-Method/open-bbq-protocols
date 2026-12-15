# `@open-bbq/cloud-connectors`

Runtime-agnostic TypeScript connectors for **official, documented public BBQ cloud REST APIs**.

Uses only standard Web `fetch` and Web Crypto (`crypto.subtle` / `crypto.getRandomValues`) with **zero Node-only imports**, so it runs seamlessly in Deno Edge Functions, Node (`>= 22`), and browsers.

## Supported Official Public APIs

| Provider | Base URL | Auth Contract | Rate Limit & Polling Budget | Notes |
|---|---|---|---|---|
| **FireBoard Cloud REST API v1** (`fireboard`) | `https://fireboard.io/api/v1/` | One-time username/password exchange (`POST /rest-auth/login/`) → `Authorization: Token <key>` + required custom `User-Agent` header | `200 calls/hr` and `17 calls / 5 min` per IP → `>= 30s` floor, scaling by `20s × upstreamCalls` | Reuses embedded `latest_temps` from `/v1/devices.json` (1 HTTP call per sync) with fallback to `/v1/devices/{UUID}/temps.json`; handles `degreetype: 1` (°C) & `2` (°F) and filters stale `> 60s` readings |
| **MEATER Public Cloud REST API v1** (`meater_cloud`) | `https://public-api.cloud.meater.com/v1` | One-time email/password exchange (`POST /v1/login`) → `Authorization: Bearer <jwt>` | Recommended `2 req / 60s` (max `60 / 60s`) → `>= 30s` poll floor | Normalizes °C → °F, internal & ambient sensors, active cook metadata (`target`, `peak`, `elapsed`, `remaining`), and empty active-device responses |
| **Govee Official Developer API v1** (`govee`) | `https://openapi.api.govee.com/router/api/v1/` | User-issued API key from Govee Home app → `Govee-API-Key: <apiKey>` header | `>= 30s` poll floor | Filters out non-temperature devices (e.g. LED lights), handles HTTP & JSON `code` errors, and normalizes multi-probe BBQ thermometers & ambient sensors |

### Excluded Platforms (No Official Public API)

**ThermoWorks RFX / ThermoWorks Cloud** and **Traeger WiFIRE** are intentionally **not** included in `@open-bbq/cloud-connectors` because neither vendor provides an official, documented public REST API. This package strictly targets officially supported public APIs.

## Security & Credential Handling Contract

- **Never store user passwords.** For credential-exchange providers (FireBoard and MEATER Cloud), call `exchangeFireBoardCredentials` or `exchangeMeaterCredentials` once, immediately discard the password, and persist only the returned API token / JWT encrypted at rest.
- **Authenticated token encryption (AES-256-GCM):** `@open-bbq/cloud-connectors/crypto` provides `encryptConnectorToken` and `decryptConnectorToken` using standard Web Crypto (`v1:<iv>:<ciphertext+tag>`) with optional AAD binding (e.g. `${userId}:${provider}`) to prevent cross-account or cross-provider token replay.
- **Structured error taxonomy:**
  - `CloudAuthError` (`401`/`403`, or `400` on login) → mark account as needing re-authentication.
  - `CloudRateLimitError` (`429`, with optional `retryAfterSeconds`) → apply backoff via `computeRateLimitBackoffSeconds`.
  - `CloudUpstreamError` (`5xx`, network/timeout, malformed payload) → transient retryable failure.

## Usage

### 1. Exchange credentials or validate an API key

```ts
import {
  exchangeFireBoardCredentials,
  encryptConnectorToken,
} from "@open-bbq/cloud-connectors";

const { token } = await exchangeFireBoardCredentials({
  username: "pitmaster@example.com",
  password: "one-time-password",
  userAgent: "MyBBQApp/1.0",
});

// Immediately discard the raw password and encrypt the token before storing
const encrypted = await encryptConnectorToken(token, process.env.CLOUD_CONNECTOR_ENCRYPTION_KEY, {
  aad: `${userId}:fireboard`,
});
```

### 2. Poll readings with request-count cooldown budgeting

```ts
import {
  decryptConnectorToken,
  fetchProviderReadingsWithBudget,
} from "@open-bbq/cloud-connectors";

const token = await decryptConnectorToken(encrypted, process.env.CLOUD_CONNECTOR_ENCRYPTION_KEY, {
  aad: `${userId}:fireboard`,
});

const { devices, upstreamCalls, recommendedCooldownSeconds } =
  await fetchProviderReadingsWithBudget({
    provider: "fireboard",
    token,
    userAgent: "MyBBQApp/1.0",
  });

console.log({
  deviceCount: devices.length,
  upstreamCalls,
  nextAllowedSyncInSeconds: recommendedCooldownSeconds,
});
```

### 3. Interop with `@open-bbq/protocols`

```ts
import { toDecodedDeviceReading } from "@open-bbq/cloud-connectors";
import { expandDeviceSlots } from "@open-bbq/protocols";

const decoded = toDecodedDeviceReading(devices[0]);
const slots = expandDeviceSlots(decoded);
```

## Subpath Exports

- `@open-bbq/cloud-connectors` — full package (registry, dispatch, providers, cooldown, crypto, interop, cook-log helpers)
- `@open-bbq/cloud-connectors/fireboard` — FireBoard Cloud REST API v1 connector
- `@open-bbq/cloud-connectors/meater-cloud` — MEATER Public Cloud REST API v1 connector
- `@open-bbq/cloud-connectors/govee` — Govee Official Developer API v1 connector
- `@open-bbq/cloud-connectors/cooldown` — request-count cooldown & rate-limit backoff helpers
- `@open-bbq/cloud-connectors/crypto` — Web Crypto AES-256-GCM token encryption helpers
- `@open-bbq/cloud-connectors/interop` — `@open-bbq/protocols` `DecodedDeviceReading` / `SensorRole` converters

## License

MIT
