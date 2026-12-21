# Interoperability policy

open-bbq-protocols exists so that people can read the temperatures from thermometers they own, in the software they choose. This page says how the project learns a protocol and what it will not do. Every contribution follows it.

This project is independent. It is not affiliated with, endorsed by, or sponsored by any thermometer, grill, or controller maker. Brand and product names belong to their owners and appear here only to say which devices the code can read.

## What the project does

- **Reads, locally.** Decoders turn Bluetooth data that a device sends into temperatures, battery level, and status. Version 1 of the protocol does not control heat, fans, or igniters.
- **Uses what the owner can already see.** A protocol is learned from a device the contributor owns, by one of these routes:
  1. Broadcast advertisements that the device sends to anyone in range.
  2. A normal Bluetooth connection that the owner approves the way the maker intended, for example with the pairing button.
  3. An official API or specification that the maker has published, under the terms the maker set for it.
- **Writes its own code.** Every decoder is original work, written from observed data or published specifications.

## What the project does not do

- No copied or decompiled code from a maker's app, firmware, or SDK. Do not paste it, translate it, or describe it line by line.
- No bypassing of encryption, logins, account checks, or ownership checks. If a maker adds one to a device, the project stops supporting the affected firmware until the maker offers a supported way in.
- No calls to a maker's private or undocumented cloud service.
- No keys, tokens, passwords, certificates, or account ids in the repository, in fixtures, or in issues.
- No maker firmware images, app packages, or confidential documents.
- No information from someone who is under a confidentiality agreement with the maker, or who works for the maker and has not been cleared to share it.
- No maker logos, product photos, or wording that suggests a maker approves of this project.
- No taking over a device: the code does not change settings, replace the owner's pairing, or stop the maker's own app from working. If a device accepts one connection at a time, say so in the device notes.

## Messages sent to a device

Some devices send readings only after the reader sends a start or subscribe message. A decoder or driver may send such a message only when all of these are true:

1. The message does nothing except ask the owner's own device to report its readings.
2. It does not present another person's identity, and it does not present a secret that the maker issued to control access.
3. The pull request says what the message is, how it was learned, and why it is needed.

A maintainer must approve any new message that a driver sends. If you are not sure, open an issue first.

## Provenance

Every decoder pull request records how the protocol was learned: the device and firmware, who owned it, the route from the list above, the date, and whether a maker's app was used and under which terms. Captures come with the contributor's statement that the device is theirs. This record stays with the pull request.

## Captures and privacy

- Capture only your own devices.
- Phone Bluetooth logs record everything the phone's Bluetooth did. Use the capture tools here, which keep only what the thermometer sent and scrub addresses. Never upload a raw phone log.
- Do not post serial numbers, account names, tokens, or Wi-Fi details.

## If a device maker objects

See [LEGAL.md](LEGAL.md). The short version: write to us, and we will answer and act in good faith. A maintainer can turn off one device's support without affecting the others.

## Security problems

If you find a weakness in a device while you study it (for example, it shares network details with anyone nearby), do not publish it here. Report it to the maker privately, or ask a maintainer to help you do that.
