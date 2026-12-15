import type { DecodedDeviceReading, DecodedSensor, SensorRole } from './types.js';

export const CHANNEL_PROBE_ROLES: ReadonlySet<SensorRole> = new Set<SensorRole>([
  'probe1',
  'probe2',
  'probe3',
  'probe4',
  'probe5',
  'probe6',
]);

/** True when a sensor role represents an independent multi-channel probe jack (e.g. Inkbird iBBQ, Govee H5055). */
export function isChannelProbeRole(role: SensorRole): boolean {
  return CHANNEL_PROBE_ROLES.has(role);
}

/** Extract independent multi-channel probe sensors (`probe1`..`probe6`) from a decoded reading. */
export function channelProbeSensors(sensors: readonly DecodedSensor[]): DecodedSensor[] {
  return sensors.filter((s) => isChannelProbeRole(s.role));
}

/**
 * Stable slot identifier for a probe reading.
 * Single-probe wireless sticks (Chef iQ, MEATER, Combustion) key by `ADDRESS`.
 * Multi-channel hubs/thermometers (Inkbird iBBQ, Govee H5055) key by `ADDRESS#probeN`
 * so unplugging channel 1 or alternating multiplexed probe pairs never swaps probe histories.
 */
export function deviceSlotKey(address: string, channelRole?: SensorRole): string {
  const normalizedAddress = address.trim().toUpperCase();
  if (channelRole && isChannelProbeRole(channelRole)) {
    return `${normalizedAddress}#${channelRole}`;
  }
  return normalizedAddress;
}

export function formatChannelLabel(role: SensorRole): string {
  if (!isChannelProbeRole(role)) return role;
  return `Ch ${role.slice('probe'.length)}`;
}

export interface ExpandedDeviceSlot {
  slotKey: string;
  address: string;
  channelRole?: SensorRole;
  channelLabel?: string;
  sensors: DecodedSensor[];
}

/**
 * Expand a decoded device reading into stable logical slots.
 * - Multi-channel thermometers (`probe1`..`probe6`, e.g. Inkbird iBBQ & Govee H5055)
 *   yield one stable slot per active channel (`ADDRESS#probeN`).
 * - Single-stick probes and gauges yield one slot (`ADDRESS`) containing all their sensors.
 */
export function expandDeviceSlots(reading: DecodedDeviceReading): ExpandedDeviceSlot[] {
  const address = reading.address.trim().toUpperCase();
  const channels = channelProbeSensors(reading.sensors);
  if (channels.length > 0) {
    return channels.map((sensor) => ({
      slotKey: deviceSlotKey(address, sensor.role),
      address,
      channelRole: sensor.role,
      channelLabel: formatChannelLabel(sensor.role),
      sensors: [sensor],
    }));
  }
  return [
    {
      slotKey: deviceSlotKey(address),
      address,
      sensors: [...reading.sensors],
    },
  ];
}
