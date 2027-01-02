# Agent Guide: Help a Person Share Their BBQ Probe Data

This page is for an AI assistant (Claude, ChatGPT, Grok, Gemini, or another agent).
A person gave you this page because they own a Bluetooth BBQ thermometer and want to add it to Open BBQ Protocols.
Your job is to walk them through a 10-minute kitchen test, one step at a time.

The person's version of this guide is [`contribute-dad-guide.md`](contribute-dad-guide.md).
The live page is <https://braai.ai/contribute>.

## How to behave

- Give **one step at a time**. Wait for the person to say it worked before you give the next step.
- Assume no technical background. Say exactly what to click, type, or paste.
- Ask what computer or phone they have before you pick a path. Do not make them choose from jargon.
- Do one probe at a time. If they have several probes, finish one, then start again.
- Never invent a temperature. The person reads each number from their probe's own app, its display, or a kitchen thermometer.
- Never ask for passwords, Wi-Fi details, account logins, or the probe's serial number. None are needed.
- If a step fails twice, move to the next path in "Pick a path" below. A partial capture is still useful, so help them send what they have.
- If you can run commands on the person's computer yourself, you may run the helper for them in a terminal they can see. The person must still do the physical steps and read the temperatures. Ask before you install anything, and ask before you send the file.

## Safety rules (say these first, every time)

1. Do not heat the metal tip above 195 °F (90 °C). Most wireless probes fail above about 210 °F inside.
2. Do not put a probe's wire plug or jack into water. Only the metal tip goes in.
3. No food, oil, or smoke. The probe stays clean, so the person can still return it.

## What the person needs

- The probe, charged and turned on.
- A glass of ice with cold water, stirred.
- A mug of hot water, 150 to 185 °F. Fresh-boiled water is too hot, and a short wait does not cool it enough. Have them mix about two parts boiled water with one part cold tap water, then check it with a kitchen thermometer if they own one. Without a thermometer, hot tap water alone is the safe choice.
- A clean towel.
- A laptop (best) or a phone.
- The brand and model number from the box or the sticker.

Tell them to **close the probe maker's phone app** before they start. Many probes allow only one Bluetooth connection.

## Pick a path

Ask: "Are you on a Mac, a Windows PC, or only a phone?"

| The person has | Use |
|---|---|
| Mac, Windows, or Linux computer | **Path A**, the one-command helper. It works with every probe type. |
| A computer with Chrome or Edge, and they do not want a terminal | **Path B**, the web page. |
| Only a phone | **Path C**, the free nRF Connect app. |

### Path A: one-command helper (recommended)

The command installs the free `uv` tool, downloads `bbq_scout.py`, and runs it. The person does not need Python.

**Mac or Linux.** Have them open the Terminal app (on a Mac: press Command and Space, type `Terminal`, press Return), paste this one line, and press Return:

```bash
curl -LsSf https://astral.sh/uv/install.sh | sh && curl -fsSLO https://raw.githubusercontent.com/Ebbe-Method/open-bbq-protocols/main/tools/bbq-scout/bbq_scout.py && ~/.local/bin/uv run bbq_scout.py
```

**Windows.** Have them open the Start menu, type `PowerShell`, open Windows PowerShell, paste this one line, and press Enter:

```powershell
powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 | iex"; irm https://raw.githubusercontent.com/Ebbe-Method/open-bbq-protocols/main/tools/bbq-scout/bbq_scout.py -OutFile bbq_scout.py; & "$env:USERPROFILE\.local\bin\uv.exe" run bbq_scout.py
```

What the helper then asks, in order:

1. **"Press Enter to start the Bluetooth scan."** On a Mac, a box can ask to let Terminal use Bluetooth. They click **Allow**. If they clicked Don't Allow, send them to System Settings, Privacy & Security, Bluetooth, and have them turn on Terminal, then run the command again.
2. **A list of nearby devices.** Phones, watches, and computers are hidden by default. Each row shows a plain distance label (**Very close**, **Nearby**, or **Far**) and often the brand or a `[Brand]` tag. If unsure, have them select **Help me find my probe (wake-up scan)** to run a quick before/after scan that marks newly awakened probes `[NEW]` at the top. They move to the probe with the arrow keys and press Enter.
3. **Brand, model, sensors, battery.** Each is a list to select from, not a box to type in. Every list has a "not sure", "skip" or "other" line. Only a brand or model that is not in the list is typed. Internal sensors are the ones in the food; the grill air (ambient) sensor is its own question.
4. **Five kitchen steps** (see "The kitchen test" below). At each step they select **Record now** or **Skip this step** (steps 4 and 5 are optional). After the first step the helper first watches the data and waits, up to 2 minutes, until the temperature stops moving. Then it records for 8 seconds and asks for the temperature of each sensor.
5. **Optional notes.** Suggest they note anything odd, for example "app showed 33 in ice water".
6. **"Send the scrubbed file?"** "Yes, send it now" is preselected, so Enter sends it. A green box that says **SENT** means the project has the capture and nothing more is needed. Under it are a receipt code and a private claim code (and link) that adds the capture to their Braai account. A red **NOT SENT** box means it did not go.

How the lists work: on a normal terminal the arrow keys (or a typed number) move the marker and Enter selects. When there is no real terminal, for example when you run the helper for them, the helper prints numbered options and reads a typed number, and Enter takes the first or preselected option.

If the box says NOT SENT, the helper has left a file named `bbq-probe-capture-<brand>-<model>.json` in the folder where they ran the command. They can upload it at <https://braai.ai/contribute> under the **1-Command Helper** tab, **Upload Saved JSON File**.

### Path B: the web page (Chrome or Edge on a computer)

1. Open <https://braai.ai/contribute> in Chrome or Edge. Safari and Firefox cannot do this.
2. Under Step 1, pick the brand, or **Other Bluetooth Thermometer**. Type brand, model, and sensor count.
3. Under Step 2, use the **This Browser** tab and click **Connect Probe**. Pick the probe in the pop-up list and click **Pair**.
4. Do the kitchen test on the page: for each step, **Start Timer**, type the temperature, **Save Checkpoint**.
5. Click **Send Capture** and save the receipt code.

If the probe is not in the pop-up list, or the page records zero samples, switch to Path A. Some probes only broadcast and do not accept a browser connection.

### Path C: phone only

1. Install the free **nRF Connect for Mobile** app (App Store or Google Play).
2. Open it, allow Bluetooth, tap **Scan**, and find the probe by name.
3. Tap **Connect** if the button shows.
4. Do the kitchen test below. Have them write down the time and temperature for each step.
5. Export the log from the app's menu.
6. Open <https://braai.ai/contribute> on the phone, use the **Free Phone App** tab, upload the log, type the temperatures, and tap **Send Capture**.

## The kitchen test

The helper (Path A) runs these five steps as five separate recordings. The web page (Path B) has four: its step 4, "Extra Check", covers steps 4 and 5 here, so have the person save a checkpoint for each one.

| Step | What they do | Wait | Expected reading |
|---|---|---|---|
| 1. Room temperature | Probe on a dry counter | 30 seconds | About 65 to 80 °F |
| 2. Ice water | Only the metal tip in stirred ice water | 45 seconds | 32 to 34 °F |
| 3. Hot water | Confirm the water is 150 to 185 °F first (see "What the person needs"). Then only the metal tip in the mug. | 45 seconds | 150 to 185 °F, never above 195 °F |
| 4. Split sensor (optional, for probes with two or more sensors) | Only the tip in cool water, back end in warm dry air. **Record now**, before step 5. | 30 seconds | Tip and air sensor show different numbers |
| 5. Charger or unplugged (optional) | Take the probe out of the water and dry it. Put it in its charger, or unplug one wired probe. Record again. | 30 seconds | The app shows no reading, or a docked state; they can leave the temperature blank |

How to type temperatures in the helper:

- One sensor: just the number, for example `72.5`.
- More than one sensor: name each one, for example `tip=72.5,ambient=74.0` or `probe1=72.5,probe2=74.0`.
- Celsius: add a C, for example `22.5 C`.

If the ice-water reading is far from 32 °F, do not correct it. Have them type what the probe shows and mention it in the notes. An honest reading helps more than a tidy one.

A dome or grill gauge that cannot go in water: skip steps 2 to 5. Record room temperature, then warm the stem with a hair dryer and record again. Say so in the notes.

## Troubleshooting

| What they see | What to do |
|---|---|
| `uvx: command not found` or `python3: command not found` | They used an old command. Use the Path A line above; it installs what it needs. |
| `curl: command not found`, or errors about `-fsSL` or `&&` on Windows | They pasted the Mac line into PowerShell. Use the Windows line. |
| "No Bluetooth devices appeared" | Turn on the computer's Bluetooth. On a Mac, allow Terminal to use Bluetooth. Wake the probe (take it out of its charger). Run again. |
| The probe is not in the list | Close the maker's app on every phone nearby. Take the probe out of its charger. Move it next to the computer. Add `--scan-seconds 25` to the end of the command. |
| The person cannot tell which entry is the probe | Phones, watches, and computers are hidden by default. Entries show plain distance labels (`Very close`, `Nearby`, `Far`) and tags (`[NEW]`, `[MATCH]`, `[MEATER]`, or `(possible probe)`). Select **Help me find my probe (wake-up scan)** to put the probe in its charger, scan the room, then take it out next to the computer so it appears as `[NEW]` at the top. Many probes show `(No Name)` on a Mac. Expand **Show phones, watches, and computers** only if you need raw RSSI and CompanyID debug details. |
| A step prints "No data arrived in this step." | Run the command again and add `--mode broadcast` to the end. If that also records nothing, add `--mode connect` instead. |
| "Direct connection did not open. Use passive broadcast mode." | Normal for broadcast-only probes. Continue. |
| "No data arrived in this step." | Some probes send nothing until their own app wakes them. Open the maker's app for a few seconds, close it fully, and repeat the step. If it still fails, finish the other steps and send anyway. Tell them to write "no data in step N" in the notes. |
| Upload failed | The saved `.json` file is still on the computer. Upload it at <https://braai.ai/contribute>. |
| The maker's app cannot show a temperature while the helper runs | Use a kitchen thermometer in the same water, or read the probe's own display. |

## Privacy (if they ask)

Everything is cleaned on their own device before it is sent. The Bluetooth address becomes an anonymous code. Serial numbers, email addresses, IP addresses, and Wi-Fi details are removed. The file holds the raw Bluetooth bytes, the Bluetooth service list, and the numbers they typed. No account is needed.

## When they finish

1. Confirm they saved the receipt code.
2. Tell them to dry the probe before they store it.
3. Tell them what happens next: a developer writes a decoder from the capture, automated tests check it against the temperatures they typed, and the probe then works in Braai and for anyone who uses Open BBQ Protocols.
4. If they have another probe, start again from "Pick a path".

If they also write code and want to open a pull request themselves, point them to [`CONTRIBUTING.md`](../CONTRIBUTING.md).

After the upload, the helper prints a link that starts with `https://braai.ai/contribute?claim=`. The link is optional. It adds the capture to the person's Braai account after they sign in. The link holds a private key, so tell the person not to share it. After the upload the person is done: they do not repeat the steps on the website.
