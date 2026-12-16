import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { expandDeviceSlots } from "../../protocols/src/index.js";
import {
  buildCookLogReadingsAcrossAccounts,
  buildCookLogReadingsFromCloudDevices,
  CLOUD_PROVIDER_REGISTRY,
  CloudAuthError,
  CloudConnectorCryptoConfigError,
  CloudConnectorCryptoError,
  CloudRateLimitError,
  CloudUpstreamError,
  computeNextPollCooldownSeconds,
  computeRateLimitBackoffSeconds,
  decryptConnectorToken,
  encryptConnectorToken,
  exchangeFireBoardCredentials,
  exchangeMeaterCredentials,
  fetchFireBoardReadings,
  fetchGoveeReadings,
  fetchMeaterCloudReadings,
  fetchProviderReadings,
  fetchProviderReadingsWithBudget,
  FIREBOARD_SECONDS_PER_UPSTREAM_CALL,
  FIREBOARD_USER_AGENT,
  generateTestEncryptionKey,
  parseRetryAfterSeconds,
  remainingCooldownSeconds,
  toDecodedDeviceReading,
  toProtocolDeviceKind,
  toProtocolSensorRole,
  validateGoveeApiKey,
  type FetchLike,
  type NormalizedCloudDevice,
} from "../src/index.js";

function jsonRes(body: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...headers },
  });
}

function collectTsFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...collectTsFiles(full));
    } else if (entry.endsWith(".ts")) {
      out.push(full);
    }
  }
  return out;
}

describe("runtime-agnostic guarantee", () => {
  it("contains zero Node-only API imports inside packages/cloud-connectors/src", () => {
    const srcDir = join(process.cwd(), "packages/cloud-connectors/src");
    const files = collectTsFiles(srcDir);
    expect(files.length).toBeGreaterThan(0);

    for (const file of files) {
      const content = readFileSync(file, "utf8");
      expect(content, `${file} must not import node:*`).not.toMatch(/from\s+['"]node:/);
      expect(content, `${file} must not use Buffer`).not.toMatch(/\bBuffer\b/);
      expect(content, `${file} must not use process.*`).not.toMatch(/\bprocess\./);
      // Ensure @open-bbq/protocols is only referenced via type-only imports so compiled JS has zero runtime deps.
      expect(content, `${file} must use import type for @open-bbq/protocols`).not.toMatch(
        /^\s*import\s+(?!type\b).*from\s+['"]@open-bbq\/protocols['"]/m,
      );
    }
  });
});

describe("cloud connector AES-256-GCM token crypto", () => {
  it("encrypts and decrypts round-trip with hex and base64 keys and unique IVs", async () => {
    const hexKey = generateTestEncryptionKey();
    const first = await encryptConnectorToken("fb-secret-token-123", hexKey, { aad: "user-1:fireboard" });
    const second = await encryptConnectorToken("fb-secret-token-123", hexKey, { aad: "user-1:fireboard" });

    expect(first).toMatch(/^v1:[A-Za-z0-9_-]+:[A-Za-z0-9_-]+$/);
    expect(first).not.toBe(second);
    expect(first).not.toContain("fb-secret-token-123");

    await expect(decryptConnectorToken(first, hexKey, { aad: "user-1:fireboard" }))
      .resolves.toBe("fb-secret-token-123");
    await expect(decryptConnectorToken(second, hexKey, { aad: "user-1:fireboard" }))
      .resolves.toBe("fb-secret-token-123");

    // Also verify 32-byte base64 key format works
    const rawBytes = new Uint8Array(32).fill(0x5a);
    const base64Key = Buffer.from(rawBytes).toString("base64");
    const encB64 = await encryptConnectorToken("meater-jwt-xyz", base64Key);
    await expect(decryptConnectorToken(encB64, base64Key)).resolves.toBe("meater-jwt-xyz");
  });

  it("rejects tampered ciphertext, tampered IV, wrong key, AAD mismatch, and malformed payloads", async () => {
    const keyA = generateTestEncryptionKey();
    const keyB = generateTestEncryptionKey();
    const envelope = await encryptConnectorToken("govee-api-key-abc", keyA, { aad: "user-a:govee" });
    const [version, ivPart, cipherPart] = envelope.split(":");
    expect(version).toBe("v1");
    expect(ivPart).toBeDefined();
    expect(cipherPart).toBeDefined();

    // Flip a character in the ciphertext
    const flippedCipher = (cipherPart![0] === "A" ? "B" : "A") + cipherPart!.slice(1);
    await expect(decryptConnectorToken(`${version}:${ivPart}:${flippedCipher}`, keyA, { aad: "user-a:govee" }))
      .rejects.toBeInstanceOf(CloudConnectorCryptoError);

    // Flip a character in the IV
    const flippedIv = (ivPart![0] === "A" ? "B" : "A") + ivPart!.slice(1);
    await expect(decryptConnectorToken(`${version}:${flippedIv}:${cipherPart}`, keyA, { aad: "user-a:govee" }))
      .rejects.toBeInstanceOf(CloudConnectorCryptoError);

    // Wrong key
    await expect(decryptConnectorToken(envelope, keyB, { aad: "user-a:govee" }))
      .rejects.toBeInstanceOf(CloudConnectorCryptoError);

    // Cross-user / cross-provider AAD mismatch
    await expect(decryptConnectorToken(envelope, keyA, { aad: "user-b:govee" }))
      .rejects.toBeInstanceOf(CloudConnectorCryptoError);
    await expect(decryptConnectorToken(envelope, keyA, { aad: "user-a:fireboard" }))
      .rejects.toBeInstanceOf(CloudConnectorCryptoError);

    // Malformed / empty envelopes and empty plaintext
    await expect(decryptConnectorToken("v2:abc:def", keyA)).rejects.toBeInstanceOf(CloudConnectorCryptoError);
    await expect(decryptConnectorToken("", keyA)).rejects.toBeInstanceOf(CloudConnectorCryptoError);
    await expect(encryptConnectorToken("", keyA)).rejects.toBeInstanceOf(CloudConnectorCryptoError);
  });

  it("fails closed with CloudConnectorCryptoConfigError when key is missing or wrong length", async () => {
    await expect(encryptConnectorToken("tok", undefined)).rejects.toBeInstanceOf(CloudConnectorCryptoConfigError);
    await expect(encryptConnectorToken("tok", "")).rejects.toBeInstanceOf(CloudConnectorCryptoConfigError);
    await expect(encryptConnectorToken("tok", "too-short")).rejects.toBeInstanceOf(CloudConnectorCryptoConfigError);
  });
});

describe("FireBoard Cloud REST API v1 adapter", () => {
  it("exchanges username & password once with default or custom User-Agent header", async () => {
    const fetchMock = vi.fn<FetchLike>()
      .mockResolvedValueOnce(jsonRes({ key: "fb-token-999" }))
      .mockResolvedValueOnce(jsonRes({ key: "fb-token-custom" }));

    const result = await exchangeFireBoardCredentials({
      username: "pitmaster@example.com",
      password: "super-secret-password",
      fetchImpl: fetchMock,
    });

    expect(result).toEqual({ token: "fb-token-999", displayLabel: "pitmaster@example.com" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe("https://fireboard.io/api/rest-auth/login/");
    expect(init?.method).toBe("POST");
    expect((init?.headers as Record<string, string>)["User-Agent"]).toBe(FIREBOARD_USER_AGENT);

    const customResult = await exchangeFireBoardCredentials({
      username: "pitmaster@example.com",
      password: "super-secret-password",
      userAgent: "Braai-AI/1.0",
      fetchImpl: fetchMock,
    });
    expect(customResult.token).toBe("fb-token-custom");
    const [, customInit] = fetchMock.mock.calls[1]!;
    expect((customInit?.headers as Record<string, string>)["User-Agent"]).toBe("Braai-AI/1.0");
  });

  it("maps 400/401 login failures to CloudAuthError and 429 to CloudRateLimitError", async () => {
    const badCredsFetch = vi.fn<FetchLike>().mockResolvedValueOnce(
      jsonRes({ non_field_errors: ["Unable to log in with provided credentials."] }, 400),
    );
    await expect(
      exchangeFireBoardCredentials({ username: "u", password: "bad", fetchImpl: badCredsFetch }),
    ).rejects.toBeInstanceOf(CloudAuthError);

    const rateLimitedFetch = vi.fn<FetchLike>().mockResolvedValueOnce(
      jsonRes({ detail: "Throttled" }, 429, { "Retry-After": "45" }),
    );
    await expect(
      exchangeFireBoardCredentials({ username: "u", password: "p", fetchImpl: rateLimitedFetch }),
    ).rejects.toMatchObject({ name: "CloudRateLimitError", retryAfterSeconds: 45 });
  });

  it("normalizes °F (degreetype 2) and °C (degreetype 1), reuses embedded latest_temps, and filters stale >60s readings", async () => {
    const now = new Date("2026-12-14T18:00:00.000Z");
    const fetchMock = vi.fn<FetchLike>()
      .mockResolvedValueOnce(
        jsonRes([
          {
            uuid: "dev-fb-1",
            title: "Backyard FireBoard 2 Drive",
            model: "FBX2D",
            degreetype: 2,
            drive_enabled: true,
            device_log: { vBattPer: 0.87, online: true },
            channels: [
              { channel: 1, channel_label: "Brisket Point" },
              { channel: 2, channel_label: "Pit Grate" },
              { channel: 3, channel_label: "Flat" },
            ],
            // Embedded latest_temps avoids an extra /temps.json HTTP call
            latest_temps: [
              { channel: 1, temp: 165.2, degreetype: 2, created: "2026-12-14T17:59:45.000Z" },
              { channel: 2, temp: 250.0, degreetype: 2, created: "2026-12-14T17:59:50.000Z" },
              // Stale (> 60s old) must be ignored
              { channel: 3, temp: 158.0, degreetype: 2, created: "2026-12-14T17:58:10.000Z" },
              // Missing temp value ignored
              { channel: 4, temp: null, degreetype: 2, created: "2026-12-14T17:59:50.000Z" },
            ],
          },
          {
            uuid: "dev-fb-2",
            title: "FireBoard Spark",
            model: "Spark",
            degreetype: 1,
            battery_level: 64,
            channels: [{ channel: 1, label: "Instant Probe" }],
            // Omitting latest_temps triggers fallback GET /v1/devices/dev-fb-2/temps.json
          },
        ]),
      )
      .mockResolvedValueOnce(
        jsonRes([
          // degreetype 1 = Celsius (75.0°C = 167.0°F)
          { channel: 1, temp: 75.0, degreetype: 1, created: "2026-12-14T17:59:55.000Z" },
        ]),
      );

    const devices = await fetchFireBoardReadings({ token: "fb-tok", fetchImpl: fetchMock, now });

    expect(devices).toHaveLength(2);
    // 1 devices.json call + 1 fallback temps.json call for dev-fb-2 (dev-fb-1 reused latest_temps!)
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(devices[0]).toMatchObject({
      provider: "fireboard",
      brand: "FireBoard",
      model: "FBX2D",
      externalDeviceId: "dev-fb-1",
      name: "Backyard FireBoard 2 Drive",
      kind: "controller",
      batteryPct: 87,
      online: true,
      observedAt: "2026-12-14T17:59:50.000Z",
    });
    expect(devices[0]?.sensors).toEqual([
      { role: "probe1", label: "Brisket Point", tempF: 165.2, tempC: 74, channel: 1 },
      { role: "grill", label: "Pit Grate", tempF: 250, tempC: 121.1, channel: 2 },
    ]);

    expect(devices[1]).toMatchObject({
      provider: "fireboard",
      model: "Spark",
      kind: "probe",
      batteryPct: 64,
      online: true,
    });
    expect(devices[1]?.sensors).toEqual([
      { role: "probe1", label: "Instant Probe", tempC: 75, tempF: 167, channel: 1 },
    ]);

    // Verify Authorization: Token and User-Agent headers on device request
    const [, devInit] = fetchMock.mock.calls[0]!;
    expect((devInit?.headers as Record<string, string>).Authorization).toBe("Token fb-tok");
    expect((devInit?.headers as Record<string, string>)["User-Agent"]).toBe(FIREBOARD_USER_AGENT);
  });

  it("handles empty device lists cleanly and maps 401/429/500 errors during fetch", async () => {
    const emptyFetch = vi.fn<FetchLike>().mockResolvedValueOnce(jsonRes([]));
    await expect(fetchFireBoardReadings({ token: "fb-tok", fetchImpl: emptyFetch })).resolves.toEqual([]);

    const authFail = vi.fn<FetchLike>().mockResolvedValueOnce(jsonRes({ detail: "Invalid token" }, 401));
    await expect(fetchFireBoardReadings({ token: "bad", fetchImpl: authFail }))
      .rejects.toBeInstanceOf(CloudAuthError);

    const rateFail = vi.fn<FetchLike>().mockResolvedValueOnce(jsonRes({}, 429, { "Retry-After": "90" }));
    await expect(fetchFireBoardReadings({ token: "tok", fetchImpl: rateFail }))
      .rejects.toMatchObject({ name: "CloudRateLimitError", retryAfterSeconds: 90 });

    const serverFail = vi.fn<FetchLike>().mockResolvedValueOnce(jsonRes({ detail: "boom" }, 503));
    await expect(fetchFireBoardReadings({ token: "tok", fetchImpl: serverFail }))
      .rejects.toBeInstanceOf(CloudUpstreamError);
  });
});

describe("request-count cooldown budgeting", () => {
  it("scales FireBoard cooldown by upstream HTTP call count while keeping a 30s floor", async () => {
    const now = new Date("2026-12-14T18:00:00.000Z");

    // Case 1: embedded latest_temps -> 1 upstream call -> 30s floor
    const singleCallFetch = vi.fn<FetchLike>().mockResolvedValueOnce(
      jsonRes([
        {
          uuid: "fb-embedded",
          title: "FB2",
          degreetype: 2,
          latest_temps: [{ channel: 1, temp: 225, degreetype: 2, created: "2026-12-14T17:59:55.000Z" }],
        },
      ]),
    );
    const singleResult = await fetchProviderReadingsWithBudget({
      provider: "fireboard",
      token: "tok",
      fetchImpl: singleCallFetch,
      now,
    });
    expect(singleResult.upstreamCalls).toBe(1);
    expect(singleResult.recommendedCooldownSeconds).toBe(30);

    // Case 2: 2 devices omitting latest_temps -> 1 devices.json + 2 temps.json = 3 calls -> 60s
    const multiCallFetch = vi.fn<FetchLike>()
      .mockResolvedValueOnce(
        jsonRes([
          { uuid: "fb-a", title: "FB A", degreetype: 2 },
          { uuid: "fb-b", title: "FB B", degreetype: 2 },
        ]),
      )
      .mockResolvedValueOnce(jsonRes([]))
      .mockResolvedValueOnce(jsonRes([]));

    const multiResult = await fetchProviderReadingsWithBudget({
      provider: "fireboard",
      token: "tok",
      fetchImpl: multiCallFetch,
      now,
    });
    expect(multiResult.upstreamCalls).toBe(3);
    expect(multiResult.recommendedCooldownSeconds).toBe(3 * FIREBOARD_SECONDS_PER_UPSTREAM_CALL);
  });

  it("computes cooldowns, rate-limit backoffs, Retry-After dates, and remaining cooldown accurately", () => {
    expect(computeNextPollCooldownSeconds("fireboard", 1)).toBe(30);
    expect(computeNextPollCooldownSeconds("fireboard", 2)).toBe(40);
    expect(computeNextPollCooldownSeconds("fireboard", 4)).toBe(80);
    expect(computeNextPollCooldownSeconds("meater_cloud", 4)).toBe(30);
    expect(computeNextPollCooldownSeconds("govee", 5)).toBe(30);

    expect(computeRateLimitBackoffSeconds("fireboard")).toBe(120);
    expect(computeRateLimitBackoffSeconds("fireboard", 20)).toBe(60);
    expect(computeRateLimitBackoffSeconds("meater_cloud", 180)).toBe(180);

    const nowMs = Date.parse("2026-12-14T18:00:00.000Z");
    expect(parseRetryAfterSeconds("45", nowMs)).toBe(45);
    expect(parseRetryAfterSeconds("Mon, 14 Dec 2026 18:01:30 GMT", nowMs)).toBe(90);

    expect(
      remainingCooldownSeconds(
        {
          provider: "fireboard",
          lastSyncedAt: "2026-12-14T17:59:50.000Z",
          nextAllowedSyncAt: "2026-12-14T18:00:45.000Z",
        },
        nowMs,
      ),
    ).toBe(45);
    expect(
      remainingCooldownSeconds(
        {
          provider: "meater_cloud",
          lastSyncedAt: "2026-12-14T17:59:00.000Z",
        },
        nowMs,
      ),
    ).toBe(0);
  });
});

describe("MEATER Public Cloud REST API v1 adapter", () => {
  it("exchanges email & password for Bearer JWT and userId", async () => {
    const fetchMock = vi.fn<FetchLike>().mockResolvedValueOnce(
      jsonRes({
        status: "OK",
        statusCode: 200,
        data: { token: "jwt.header.sig", userId: "meater-usr-42" },
      }),
    );

    const auth = await exchangeMeaterCredentials({
      email: "bbq@example.com",
      password: "secret",
      fetchImpl: fetchMock,
    });

    expect(auth).toEqual({
      token: "jwt.header.sig",
      externalUserId: "meater-usr-42",
      externalAccountId: "meater-usr-42",
      displayLabel: "bbq@example.com",
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe("https://public-api.cloud.meater.com/v1/login");
  });

  it("normalizes internal & ambient °C -> °F and active cook metadata", async () => {
    const fetchMock = vi.fn<FetchLike>().mockResolvedValueOnce(
      jsonRes({
        status: "OK",
        statusCode: 200,
        data: {
          devices: [
            {
              id: "abcdef123456",
              temperature: { internal: 72.5, ambient: 121.1 },
              cook: {
                id: "cook-99",
                name: "Pork Shoulder",
                state: "Started",
                temperature: { target: 95.0, peak: 73.0 },
                time: { elapsed: 5400, remaining: 7200 },
              },
              updated_at: 1765735200,
            },
          ],
        },
      }),
    );

    const devices = await fetchMeaterCloudReadings({ token: "jwt-1", fetchImpl: fetchMock });
    expect(devices).toHaveLength(1);
    expect(devices[0]).toMatchObject({
      provider: "meater_cloud",
      brand: "MEATER",
      model: "MEATER Cloud",
      externalDeviceId: "abcdef123456",
      name: "MEATER · Pork Shoulder",
      kind: "probe",
      online: true,
      observedAt: new Date(1765735200 * 1000).toISOString(),
    });
    expect(devices[0]?.sensors).toEqual([
      { role: "internal", label: "Internal", tempC: 72.5, tempF: 162.5 },
      { role: "ambient", label: "Ambient", tempC: 121.1, tempF: 250 },
    ]);
    expect(devices[0]?.cook).toEqual({
      id: "cook-99",
      name: "Pork Shoulder",
      state: "Started",
      targetTempC: 95,
      targetTempF: 203,
      peakTempC: 73,
      peakTempF: 163.4,
      elapsedSeconds: 5400,
      remainingSeconds: 7200,
    });
  });

  it("handles empty active-device lists cleanly and maps 401/429/500 errors", async () => {
    const emptyFetch = vi.fn<FetchLike>().mockResolvedValueOnce(
      jsonRes({ status: "OK", statusCode: 200, data: { devices: [] } }),
    );
    await expect(fetchMeaterCloudReadings({ token: "jwt-1", fetchImpl: emptyFetch })).resolves.toEqual([]);

    const expiredJwt = vi.fn<FetchLike>().mockResolvedValueOnce(jsonRes({ status: "Unauthorized" }, 401));
    await expect(fetchMeaterCloudReadings({ token: "expired", fetchImpl: expiredJwt }))
      .rejects.toBeInstanceOf(CloudAuthError);

    const throttled = vi.fn<FetchLike>().mockResolvedValueOnce(jsonRes({}, 429, { "Retry-After": "60" }));
    await expect(fetchMeaterCloudReadings({ token: "jwt-1", fetchImpl: throttled }))
      .rejects.toMatchObject({ name: "CloudRateLimitError", retryAfterSeconds: 60 });

    const upstream = vi.fn<FetchLike>().mockResolvedValueOnce(jsonRes({ error: "bad gateway" }, 502));
    await expect(fetchMeaterCloudReadings({ token: "jwt-1", fetchImpl: upstream }))
      .rejects.toBeInstanceOf(CloudUpstreamError);
  });
});

describe("Govee Official Developer API v1 adapter", () => {
  it("validates API key and counts temperature devices", async () => {
    const fetchMock = vi.fn<FetchLike>().mockResolvedValueOnce(
      jsonRes({
        code: 200,
        message: "success",
        data: [
          { sku: "H6159", device: "AA:11", deviceName: "Patio Strip", type: "devices.types.light", capabilities: [] },
          {
            sku: "H5198",
            device: "BB:22",
            deviceName: "Smoker BBQ Thermometer",
            type: "devices.types.meat_thermometer",
            capabilities: [
              { type: "devices.capabilities.property", instance: "probe1Temperature", parameters: { unit: "unit.temperature.fahrenheit" } },
            ],
          },
        ],
      }),
    );

    const res = await validateGoveeApiKey({ apiKey: "govee-key-1", fetchImpl: fetchMock });
    expect(res).toEqual({ valid: true, totalDevices: 2, temperatureDevices: 1 });
    expect((fetchMock.mock.calls[0]?.[1]?.headers as Record<string, string>)["Govee-API-Key"]).toBe("govee-key-1");
  });

  it("filters to temperature devices and normalizes multi-probe, object, array, and single-sensor states", async () => {
    const now = new Date("2026-12-14T18:10:00.000Z");
    const fetchMock = vi.fn<FetchLike>()
      // GET /user/devices
      .mockResolvedValueOnce(
        jsonRes({
          code: 200,
          message: "success",
          data: [
            { sku: "H6159", device: "LIGHT-1", deviceName: "Deck LED", type: "devices.types.light", capabilities: [] },
            {
              sku: "H5198",
              device: "BBQ-1",
              deviceName: "Govee 4-Probe",
              type: "devices.types.meat_thermometer",
              capabilities: [
                { type: "devices.capabilities.property", instance: "probe1Temperature", parameters: { unit: "unit.temperature.fahrenheit" } },
                { type: "devices.capabilities.property", instance: "probe2Temperature", parameters: { unit: "unit.temperature.fahrenheit" } },
              ],
            },
            {
              sku: "H5179",
              device: "SENS-1",
              deviceName: "Cold Smoke Box",
              type: "devices.types.thermometer",
              capabilities: [
                { type: "devices.capabilities.property", instance: "sensorTemperature", parameters: { unit: "unit.temperature.celsius" } },
              ],
            },
            {
              sku: "H5199",
              device: "BBQ-ARR",
              deviceName: "Govee Array Probe",
              type: "devices.types.meat_thermometer",
              capabilities: [
                { type: "devices.capabilities.property", instance: "sensorProbeTemperature" },
              ],
            },
          ],
        }),
      )
      // POST /device/state for BBQ-1
      .mockResolvedValueOnce(
        jsonRes({
          code: 200,
          message: "success",
          payload: {
            sku: "H5198",
            device: "BBQ-1",
            capabilities: [
              { type: "devices.capabilities.online", instance: "online", state: { value: true } },
              { type: "devices.capabilities.property", instance: "battery", state: { value: 92 } },
              { type: "devices.capabilities.property", instance: "probe1Temperature", state: { value: 194.5 } },
              { type: "devices.capabilities.property", instance: "probe2Temperature", state: { value: 235.0 } },
            ],
          },
        }),
      )
      // POST /device/state for SENS-1
      .mockResolvedValueOnce(
        jsonRes({
          code: 200,
          message: "success",
          payload: {
            sku: "H5179",
            device: "SENS-1",
            capabilities: [
              { type: "devices.capabilities.online", instance: "online", state: { value: true } },
              { type: "devices.capabilities.property", instance: "sensorTemperature", state: { value: { value: 20.0, unit: "celsius" } } },
            ],
          },
        }),
      )
      // POST /device/state for BBQ-ARR
      .mockResolvedValueOnce(
        jsonRes({
          code: 200,
          message: "success",
          payload: {
            sku: "H5199",
            device: "BBQ-ARR",
            capabilities: [
              { type: "devices.capabilities.online", instance: "online", state: { value: true } },
              {
                type: "devices.capabilities.property",
                instance: "sensorProbeTemperature",
                state: {
                  value: [
                    { channel: 1, name: "Ribs", temperature: 185.0, unit: "fahrenheit" },
                    { channel: 2, name: "Chicken", temperature: 74.0, unit: "celsius" },
                  ],
                },
              },
            ],
          },
        }),
      );

    const devices = await fetchGoveeReadings({
      apiKey: "govee-key-1",
      fetchImpl: fetchMock,
      now,
      requestIdFactory: () => "req-fixed",
    });

    expect(devices).toHaveLength(3);
    expect(fetchMock).toHaveBeenCalledTimes(4); // 1 list + 3 state calls (light skipped)
    expect(devices[0]).toMatchObject({
      provider: "govee",
      brand: "Govee",
      model: "H5198",
      externalDeviceId: "BBQ-1",
      name: "Govee 4-Probe",
      kind: "probe",
      batteryPct: 92,
      online: true,
    });
    expect(devices[0]?.sensors).toEqual([
      { role: "probe1", label: "Probe 1", tempF: 194.5, tempC: 90.3, channel: 1 },
      { role: "probe2", label: "Probe 2", tempF: 235, tempC: 112.8, channel: 2 },
    ]);
    expect(devices[1]).toMatchObject({
      provider: "govee",
      model: "H5179",
      kind: "sensor",
      online: true,
    });
    expect(devices[1]?.sensors).toEqual([
      { role: "sensor", label: "Temperature", tempC: 20, tempF: 68 },
    ]);
    expect(devices[2]?.sensors).toEqual([
      { role: "probe1", label: "Ribs", tempF: 185, tempC: 85, channel: 1 },
      { role: "probe2", label: "Chicken", tempC: 74, tempF: 165.2, channel: 2 },
    ]);
  });

  it("handles 401/429 errors both at HTTP status and Govee JSON code level", async () => {
    const http401 = vi.fn<FetchLike>().mockResolvedValueOnce(jsonRes({ message: "Unauthorized" }, 401));
    await expect(validateGoveeApiKey({ apiKey: "bad", fetchImpl: http401 })).rejects.toBeInstanceOf(CloudAuthError);

    const json429 = vi.fn<FetchLike>().mockResolvedValueOnce(jsonRes({ code: 429, message: "Rate limit" }, 200));
    await expect(fetchGoveeReadings({ apiKey: "key", fetchImpl: json429 })).rejects.toBeInstanceOf(CloudRateLimitError);

    const http500 = vi.fn<FetchLike>().mockResolvedValueOnce(jsonRes({ message: "boom" }, 500));
    await expect(fetchGoveeReadings({ apiKey: "key", fetchImpl: http500 })).rejects.toBeInstanceOf(CloudUpstreamError);
  });
});

describe("@open-bbq/protocols interoperability", () => {
  it("converts normalized cloud devices into DecodedDeviceReading and expands multi-channel slots", () => {
    expect(toProtocolSensorRole("sensor")).toBe("ambient");
    expect(toProtocolSensorRole("probe1")).toBe("probe1");
    expect(toProtocolDeviceKind("sensor")).toBe("gauge");
    expect(toProtocolDeviceKind("controller")).toBe("controller");

    const fireboardDevice: NormalizedCloudDevice = {
      provider: "fireboard",
      brand: "FireBoard",
      model: "FBX2D",
      externalDeviceId: "dev-fb-1",
      name: "Backyard FireBoard 2 Drive",
      kind: "controller",
      batteryPct: 87,
      online: true,
      observedAt: "2026-12-14T18:00:00.000Z",
      sensors: [
        { role: "probe1", label: "Brisket Point", tempC: 74, tempF: 165.2, channel: 1 },
        { role: "probe2", label: "Flat", tempC: 71.1, tempF: 160, channel: 2 },
      ],
    };

    const decoded = toDecodedDeviceReading(fireboardDevice);
    expect(decoded).toEqual({
      protocol: "fireboard",
      brand: "FireBoard",
      model: "FBX2D",
      kind: "controller",
      address: "fireboard:dev-fb-1",
      batteryPct: 87,
      sensors: [
        { role: "probe1", tempC: 74, tempF: 165.2 },
        { role: "probe2", tempC: 71.1, tempF: 160 },
      ],
    });

    const slots = expandDeviceSlots(decoded);
    expect(slots).toHaveLength(2);
    expect(slots[0]?.slotKey).toBe("FIREBOARD:DEV-FB-1#probe1");
    expect(slots[1]?.slotKey).toBe("FIREBOARD:DEV-FB-1#probe2");

    const offlineEnvSensor: NormalizedCloudDevice = {
      provider: "govee",
      brand: "Govee",
      model: "H5179",
      externalDeviceId: "SENS-1",
      name: "Cold Smoke Box",
      kind: "sensor",
      online: false,
      observedAt: "2026-12-14T18:00:00.000Z",
      sensors: [{ role: "sensor", label: "Temperature", tempC: 20, tempF: 68 }],
    };

    const decodedOffline = toDecodedDeviceReading(offlineEnvSensor);
    expect(decodedOffline.kind).toBe("gauge");
    expect(decodedOffline.sensors[0]?.role).toBe("ambient");
    expect(decodedOffline.warnings).toEqual(["Device reported offline by cloud provider."]);
  });
});

describe("provider registry dispatch and cook-log mapping", () => {
  it("exposes metadata for all 3 official providers and dispatches fetchProviderReadings", async () => {
    expect(Object.keys(CLOUD_PROVIDER_REGISTRY).sort()).toEqual(["fireboard", "govee", "meater_cloud"]);

    const fetchMock = vi.fn<FetchLike>().mockResolvedValueOnce(
      jsonRes({ status: "OK", statusCode: 200, data: { devices: [] } }),
    );
    await expect(fetchProviderReadings({ provider: "meater_cloud", token: "jwt", fetchImpl: fetchMock }))
      .resolves.toEqual([]);
  });

  it("maps normalized cloud devices into valid cook-log locations, excluding offline, stale, and environmental sensors", () => {
    const now = new Date("2026-12-14T18:01:00.000Z");
    const candidates = buildCookLogReadingsFromCloudDevices(
      [
        {
          provider: "fireboard",
          brand: "FireBoard",
          externalDeviceId: "fb-1",
          name: "FB2",
          kind: "controller",
          online: true,
          observedAt: "2026-12-14T18:00:00.000Z",
          sensors: [
            { role: "grill", label: "Pit", tempC: 121.1, tempF: 250.0 },
            { role: "probe1", label: "Point", tempC: 73.9, tempF: 165.0 },
            { role: "probe2", label: "Flat", tempC: 71.1, tempF: 160.0 },
            { role: "ambient", label: "Air", tempC: 118.3, tempF: 245.0 },
            { role: "probe3", label: "OutOfRange", tempC: 400, tempF: 752 },
          ],
        },
        {
          // Generic environmental thermometer (kind: "sensor", role: "sensor") must NOT log as meat
          provider: "govee",
          brand: "Govee",
          model: "H5179",
          externalDeviceId: "sens-1",
          name: "Cold Smoke Box",
          kind: "sensor",
          online: true,
          observedAt: "2026-12-14T18:00:30.000Z",
          sensors: [{ role: "sensor", label: "Temperature", tempC: 20, tempF: 68 }],
        },
        {
          // Stale observation (> 5 minutes old) must NOT log into cook history
          provider: "meater_cloud",
          brand: "MEATER",
          externalDeviceId: "m-stale",
          name: "Stale Probe",
          kind: "probe",
          online: true,
          observedAt: "2026-12-14T16:00:00.000Z",
          sensors: [{ role: "internal", label: "Internal", tempC: 95, tempF: 203 }],
        },
        {
          provider: "meater_cloud",
          brand: "MEATER",
          externalDeviceId: "m-offline",
          name: "Offline Probe",
          kind: "probe",
          online: false,
          observedAt: "2026-12-14T18:00:00.000Z",
          sensors: [{ role: "internal", label: "Internal", tempC: 60, tempF: 140 }],
        },
      ],
      { now },
    );

    expect(candidates).toEqual([
      { location: "pit", temperatureF: 250, probe: "FB2: Pit" },
      { location: "meat", temperatureF: 165, probe: "FB2: Point" },
      { location: "meat_1", temperatureF: 160, probe: "FB2: Flat" },
      { location: "ambient", temperatureF: 245, probe: "FB2: Air" },
    ]);

    const multiAccount = buildCookLogReadingsAcrossAccounts(
      [
        {
          accountId: "acct-fb",
          provider: "fireboard",
          devices: [
            {
              provider: "fireboard",
              brand: "FireBoard",
              externalDeviceId: "fb-1",
              name: "FB2",
              kind: "controller",
              online: true,
              observedAt: "2026-12-14T18:00:30.000Z",
              sensors: [{ role: "probe1", label: "Point", tempC: 73.9, tempF: 165.0, channel: 1 }],
            },
          ],
        },
        {
          accountId: "acct-meater",
          provider: "meater_cloud",
          devices: [
            {
              provider: "meater_cloud",
              brand: "MEATER",
              externalDeviceId: "m-1",
              name: "MEATER · Brisket",
              kind: "probe",
              online: true,
              observedAt: "2026-12-14T18:00:30.000Z",
              sensors: [{ role: "internal", label: "Internal", tempC: 71.1, tempF: 160.0 }],
            },
          ],
        },
      ],
      { now, filterAccountIds: new Set(["acct-meater"]) },
    );
    // acct-fb claims "meat", so filtered acct-meater deterministically gets "meat_1"
    expect(multiAccount).toEqual([
      {
        sensorKey: "meater_cloud:acct-meater:m-1:internal:0",
        slotKind: "meat",
        location: "meat_1",
        temperatureF: 160,
        probe: "MEATER · Brisket: Internal",
        accountId: "acct-meater",
      },
    ]);
  });
});
