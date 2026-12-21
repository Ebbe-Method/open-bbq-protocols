# Bounties

A bounty is a reward that one person offers for a device they want in the protocol. Anyone can post a bounty. Anyone can claim one.

## Post a bounty

1. Open a [new bounty issue](https://github.com/Ebbe-Method/open-bbq-protocols/issues/new?template=bounty.yml).
2. Name the device, the amount, and what earns the bounty.
3. Other people can add to the bounty with a comment that states their amount.

## Claim a bounty

1. Comment on the issue to say you are working on it. A maintainer assigns the issue to you.
2. Do the work. Start with a clean capture: [`contribute-dad-guide.md`](contribute-dad-guide.md) or [braai.ai/contribute](https://braai.ai/contribute). A decoder goes in a pull request with its fixture.
3. Link your pull request or capture issue to the bounty issue.

If an assigned bounty has no update for 14 days, a maintainer can open it to other people again.

## When a bounty is earned

The bounty issue states one of these. Each is a status in [`SUPPORTED_DEVICES.md`](../SUPPORTED_DEVICES.md), which CI generates.

| The bounty asks for | Earned when |
|---|---|
| Clean capture accepted | The device shows **Captured — Needs Decoder** |
| Decoder merged | The device shows **CI Verified** |
| Verified on real hardware | The device shows **Hardware Verified** |

A maintainer confirms on the issue that the bounty is earned and closes it.

## Payment

- The people who pledged pay the person who did the work directly, within 14 days of the maintainer's confirmation.
- The maintainers and Braai do not hold the money, do not pay it, and cannot guarantee payment.
- If two people did the work, they agree on the split. If they cannot, the maintainer's confirmation names who earned it.
- Taxes and fees are the responsibility of the people who pay and receive the money.

## Rules for the work

- Follow the safety and return-safe rules in [`testing-bench.md`](testing-bench.md).
- Version 1 of the protocol reads temperatures only. Commands for fan controllers and smart grills are a reserved v2 area with safety guardrails, so ask on the issue before you start that work.
- Do not post serial numbers, account names, tokens, or Wi-Fi details.
- All work follows [`INTEROP_POLICY.md`](../INTEROP_POLICY.md). A bounty can pay for documenting what a device broadcasts, a capture from a device you own, an original decoder, or testing on real hardware.
- A bounty cannot ask for, or pay for, any of these: extracting keys or secrets, getting past encryption, a login, or an ownership check, getting around a block that a maker put in place, decompiling a maker's app or firmware, or using a maker's private cloud service. A maintainer closes a bounty that asks for one of these.
- A maintainer can edit or close any bounty that breaks these rules.
