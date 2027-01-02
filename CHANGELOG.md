# Changelog

Each release of `@open-bbq/protocols`. The release workflow copies the matching section into the GitHub Release.

## 1.1.0

### Added

- **Govee H5191 (GoveeLife) decoder.** It reads the probe from its Bluetooth broadcast, with no connection. It is not in `SUPPORTED_DEVICES.md` yet, because that list needs a Golden Capture Bundle and nobody has recorded one.
- **`@open-bbq/protocols/scrubber`** removes private details, such as Bluetooth addresses and serial numbers, from a capture before anyone shares it.
- **`@open-bbq/protocols/discovery`** lists the Bluetooth names and service IDs that identify known thermometers.
- **`bbq_scout.py`** is now attached to each release. It records a thermometer on macOS, Windows, or Linux without a copy of this repository.
- Guides for contributors: a step-by-step capture guide, a guide to give to an AI assistant, and bounty rules.
- `INTEROP_POLICY.md` and `LEGAL.md` say what work this project accepts and how to raise a legal concern.

### Changed

- The copyright holder is now Rob Weidner LLC. The license is still MIT.

### Upgrading

Every v1.0.0 export is still here. Change the version in your install or import URL.

## 1.0.0

First release, with decoders for Chef iQ, MEATER, ThermoPro, Govee H5055, Inkbird, and Combustion Inc. thermometers.
