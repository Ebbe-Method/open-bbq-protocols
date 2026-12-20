import { clampBattery, decodeNormalizedSensors } from './bytes.js';
import {
  chefIqDecoder,
  combustionDecoder,
  goveeH5055Decoder,
  goveeH5191Decoder,
  inkbirdIbbqDecoder,
  meaterDecoder,
  thermoProTp938Decoder,
} from './decoders/index.js';
import type { DecodedDeviceReading, ProtocolDecoder, RawFrame } from './types.js';

export const PROTOCOL_BRAND_LABELS: Readonly<Record<string, string>> = {
  chefiq: 'Chef iQ',
  meater: 'MEATER',
  meater2: 'MEATER',
  thermopro_tp938: 'ThermoPro',
  govee_h5055: 'Govee',
  govee_h5191: 'Govee',
  inkbird_ibbq: 'Inkbird',
  combustion: 'Combustion Inc.',
};

export function brandLabelForProtocol(
  protocol: string | null | undefined,
  brand?: string | null,
): string | null {
  if (brand && brand.trim().length > 0) return brand.trim();
  if (!protocol) return null;
  const key = protocol.trim().toLowerCase();
  return PROTOCOL_BRAND_LABELS[key] ?? null;
}

export class ProtocolRegistry {
  private readonly decoders: ProtocolDecoder[] = [];

  constructor(initialDecoders: readonly ProtocolDecoder[] = []) {
    for (const decoder of initialDecoders) {
      this.register(decoder);
    }
  }

  register(decoder: ProtocolDecoder): void {
    const existingIndex = this.decoders.findIndex((d) => d.id === decoder.id);
    if (existingIndex >= 0) {
      this.decoders[existingIndex] = decoder;
    } else {
      this.decoders.push(decoder);
    }
  }

  getById(id: string): ProtocolDecoder | undefined {
    const target = id.toLowerCase();
    return this.decoders.find(
      (d) => d.id.toLowerCase() === target || d.aliases?.some((a) => a.toLowerCase() === target),
    );
  }

  list(): readonly ProtocolDecoder[] {
    return this.decoders;
  }

  resolve(frame: RawFrame): ProtocolDecoder | undefined {
    if (frame.protocol) {
      const direct = this.getById(frame.protocol);
      if (direct) return direct;
    }
    return this.decoders.find((decoder) => decoder.matches(frame));
  }

  decode(frame: RawFrame): DecodedDeviceReading | null {
    const decoder = this.resolve(frame);
    if (decoder) {
      return decoder.decode(frame);
    }

    if (frame.normalized) {
      const sensors = decodeNormalizedSensors(frame.normalized);
      if (sensors.length === 0) return null;
      const protocol = frame.protocol?.trim().toLowerCase() || 'unknown';
      const batteryPct = clampBattery(frame.battery ?? frame.normalized.batteryPct);
      const reading: DecodedDeviceReading = {
        protocol,
        brand: frame.normalized.brand ?? brandLabelForProtocol(protocol) ?? 'Unknown',
        kind: frame.normalized.kind ?? 'probe',
        address: frame.address.toUpperCase(),
        sensors,
      };
      const model = frame.model ?? frame.normalized.model;
      if (model) reading.model = model;
      if (batteryPct !== undefined) reading.batteryPct = batteryPct;
      if (frame.normalized.docked !== undefined) reading.docked = frame.normalized.docked;
      return reading;
    }

    return null;
  }
}

export const defaultDecoders: readonly ProtocolDecoder[] = [
  // First: the H5191 company id is bytes of the unit's own address, so it can
  // equal another brand's company id by chance. Its service UUID must win.
  goveeH5191Decoder,
  chefIqDecoder,
  meaterDecoder,
  thermoProTp938Decoder,
  goveeH5055Decoder,
  inkbirdIbbqDecoder,
  combustionDecoder,
];

export const PROTOCOL_DECODERS: readonly ProtocolDecoder[] = defaultDecoders;

export const defaultRegistry = new ProtocolRegistry(defaultDecoders);

export function decodeFrame(frame: RawFrame): DecodedDeviceReading | null {
  return defaultRegistry.decode(frame);
}

export function resolveDecoder(frame: RawFrame): ProtocolDecoder | undefined {
  return defaultRegistry.resolve(frame);
}

// Parity aliases for direct 1-line import swap in Braai-AI
export const decodeDeviceFrame = decodeFrame;
export const findDecoder = (frame: RawFrame): ProtocolDecoder | null =>
  defaultRegistry.resolve(frame) ?? null;
