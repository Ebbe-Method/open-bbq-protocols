import {
  chefIqDecoder,
  combustionDecoder,
  goveeH5055Decoder,
  inkbirdIbbqDecoder,
  meaterDecoder,
  thermoProTp938Decoder,
} from './decoders/index.js';
import type { DecodedDeviceReading, ProtocolDecoder, RawFrame } from './types.js';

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
    if (!decoder) return null;
    return decoder.decode(frame);
  }
}

export const defaultDecoders: readonly ProtocolDecoder[] = [
  chefIqDecoder,
  meaterDecoder,
  thermoProTp938Decoder,
  goveeH5055Decoder,
  inkbirdIbbqDecoder,
  combustionDecoder,
];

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
