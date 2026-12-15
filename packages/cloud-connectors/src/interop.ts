/**
 * Interoperability helpers bridging `@open-bbq/cloud-connectors` readings
 * into `@open-bbq/protocols` (`SensorRole` / `DecodedDeviceReading`).
 *
 * Uses type-only imports from `@open-bbq/protocols` so compiled JS retains
 * zero runtime package dependencies in Deno, Node, and browser runtimes.
 */

import type {
  DecodedDeviceReading,
  DecodedSensor,
  DeviceKind,
  SensorRole,
} from "@open-bbq/protocols";
import type { CloudSensorRole, NormalizedCloudDevice, NormalizedCloudSensor } from "./types.js";

/**
 * Map a cloud connector sensor role to an `@open-bbq/protocols` `SensorRole`.
 * Generic environmental `"sensor"` readings map to `"ambient"`.
 */
export function toProtocolSensorRole(role: CloudSensorRole): SensorRole {
  return role === "sensor" ? "ambient" : role;
}

/**
 * Map a cloud connector device kind to an `@open-bbq/protocols` `DeviceKind`.
 * Generic environmental `"sensor"` devices map to `"gauge"`.
 */
export function toProtocolDeviceKind(kind: NormalizedCloudDevice["kind"]): DeviceKind {
  return kind === "sensor" ? "gauge" : kind;
}

/**
 * Convert a single `NormalizedCloudSensor` into an `@open-bbq/protocols` `DecodedSensor`.
 */
export function toDecodedSensor(sensor: NormalizedCloudSensor): DecodedSensor {
  return {
    role: toProtocolSensorRole(sensor.role),
    tempC: sensor.tempC,
    tempF: sensor.tempF,
  };
}

/**
 * Convert a `NormalizedCloudDevice` into an `@open-bbq/protocols`-compatible `DecodedDeviceReading`.
 * Preserves brand, model, battery percentage, and sensor roles while namespacing
 * `address` as `${provider}:${externalDeviceId}` so BLE MACs and cloud IDs never collide.
 */
export function toDecodedDeviceReading(device: NormalizedCloudDevice): DecodedDeviceReading {
  const warnings: string[] = [];
  if (!device.online) {
    warnings.push("Device reported offline by cloud provider.");
  }
  return {
    protocol: device.provider,
    brand: device.brand,
    ...(device.model !== undefined ? { model: device.model } : {}),
    kind: toProtocolDeviceKind(device.kind),
    address: `${device.provider}:${device.externalDeviceId}`,
    sensors: device.sensors.map(toDecodedSensor),
    ...(device.batteryPct !== undefined ? { batteryPct: device.batteryPct } : {}),
    ...(warnings.length > 0 ? { warnings } : {}),
  };
}
