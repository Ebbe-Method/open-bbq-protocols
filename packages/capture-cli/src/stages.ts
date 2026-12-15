import type { BenchStage } from '@open-bbq/test-harness';

export interface CaptureStageGuide {
  number: number;
  stage: BenchStage;
  title: string;
  targetTemp: string;
  equipment: string;
  safetyNote: string;
  whatItProves: string;
}

/**
 * The 6 return-safe bench capture stages from docs/testing-bench.md.
 * Zero smoke, zero food, zero grease — preserves 100% clean returnability.
 */
export const RETURN_SAFE_STAGES: readonly CaptureStageGuide[] = [
  {
    number: 1,
    stage: 'baseline',
    title: 'Ambient Baseline & Docked/Undocked State',
    targetTemp: '68–75°F (20–24°C)',
    equipment: 'Clean kitchen counter + calibrated reference thermometer',
    safetyNote: 'Keep peel films, twist ties, and box inserts intact for clean repacking.',
    whatItProves: 'Idle baseline, docked vs. undocked transitions, and room-temp offset.',
  },
  {
    number: 2,
    stage: 'ice-bath',
    title: 'Ice Bath (Low End)',
    targetTemp: '32–34°F (0–1°C)',
    equipment: 'Glass of stirred ice water (use a clean zip-top bag if probe jack is not waterproof)',
    safetyNote: 'Keep non-waterproof wired plugs/jacks completely dry.',
    whatItProves: 'Low-end calibration, near-zero / signed integer encoding, and negative-temp edge cases.',
  },
  {
    number: 3,
    stage: 'kettle-ramp',
    title: 'Electric Kettle / Warm Water Ramp',
    targetTemp: '110°F → 180°F (43°C → 82°C)',
    equipment: 'Mug or pitcher of hot water from an electric kettle',
    safetyNote: 'Never heat a wireless probe internal tip above 195°F (90°C) on the bench.',
    whatItProves: 'Smooth rising curve, tenths-of-degree scaling, and °C vs °F wire encoding.',
  },
  {
    number: 4,
    stage: 'gradient',
    title: 'Split-Sensor Thermal Gradient',
    targetTemp: 'Tip ~60–110°F while Ambient ~225–275°F',
    equipment: 'Tip wrapped in cold wet paper towel + foil or cool water ramekin; ambient cap exposed to warm dry air',
    safetyNote: 'Monitor internal tip continuously and pull before tip reaches 190°F.',
    whatItProves: 'Disambiguates every individual sensor slot (tip vs. rings vs. ambient).',
  },
  {
    number: 5,
    stage: 'oven',
    title: 'Clean Dry Oven / Air Fryer Heat Test',
    targetTemp: 'Ambient 250–350°F (Tip < 190°F)',
    equipment: 'Clean, dry electric oven or air fryer on clean foil/silicone mat (zero food/oil)',
    safetyNote: '3–5 minutes max; remove immediately before internal tip approaches 190°F.',
    whatItProves: 'High-byte rollover past 255°F / 127°C and metal oven-door RF attenuation.',
  },
  {
    number: 6,
    stage: 'unlit-grill-rf',
    title: 'Unlit Closed-Lid Grill RF & Reconnect Test',
    targetTemp: 'Warm probe (~120–160°F), NO FIRE',
    equipment: 'Cold, clean, unlit BBQ kettle or smoker with lid closed; ESP32 Grill Box at 10 ft & 25 ft',
    safetyNote: 'No fire, charcoal, or smoke — preserves 100% clean returnable finish.',
    whatItProves: 'Faraday-cage RSSI attenuation, out-of-range disconnect, and automatic reconnect.',
  },
];
