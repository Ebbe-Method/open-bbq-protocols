# Share Your BBQ Probe Data (Simple Guide)

Use this guide to share clean Bluetooth data from your BBQ thermometer.

You can use the live page at [https://braai.ai/contribute](https://braai.ai/contribute).

You can also follow this static copy.

You do not need a GitHub account.

---

## Safety Rules

Read these safety rules before you start.

- **WARNING:** Do not heat the metal tip above 195 F (90 C).
- **WARNING:** Do not put a probe with a wire plug into water.
- **WARNING:** Do not use smoke, oil, or food in this test.

---

## What You Need

- Your BBQ thermometer probe.
- One glass with ice and cold water.
- One mug with hot tap water or warm kettle water (150 F to 185 F).
- One clean dry towel.
- One laptop or phone.

---

## Privacy Protection

The capture tool removes private data on your device before it sends the file.

- The tool converts your Bluetooth device ID into a local anonymous code.
- The tool removes your serial number, email address, IP address, and Wi-Fi secrets.
- The file contains only temperature bytes, Bluetooth service IDs, and the numbers you type.

---

## Prepare Your Probe

1. Charge your probe before you start.
2. Turn on your probe.
3. Close the probe vendor app on your phone.
4. Put your probe next to your laptop or phone.

---

## Option 1: Use Chrome or Edge on a Laptop

Use this option for probes such as MEATER, ThermoPro, Inkbird, or Chef iQ Hub.

1. Open Chrome or Edge on your laptop.
2. Open [https://braai.ai/contribute](https://braai.ai/contribute).
3. Select your probe brand and model.
4. Select the browser capture tab.
5. Click **Connect Probe**.
6. Select your probe in the Bluetooth popup list.
7. Complete the four kitchen test steps below.
8. Click **Send Capture** when you finish.

---

## Option 2: Run 1 Command on Mac, Windows, or Linux

Use this option for any probe, such as Chef iQ, Govee, or Combustion.

1. Open Terminal on Mac or Linux, or open PowerShell on Windows.
2. Download `bbq_scout.py` from the latest release page.
3. Run one command below in your terminal.

With `uv`:

```bash
uvx --with bleak python3 bbq_scout.py --probe meater
```

Or with standard Python 3:

```bash
pip install bleak
python3 bbq_scout.py --probe meater
```

4. Replace `meater` with your probe brand.
5. Select your probe number from the Bluetooth scan list.
6. Complete the four kitchen test steps below.
7. Type `y` at the end to send the scrubbed file directly.
8. Or upload the saved `.json` file at [https://braai.ai/contribute](https://braai.ai/contribute).

---

## Option 3: Use Your Phone (Free nRF Connect App)

Use this option on an iPhone or Android phone with no computer.

1. Install the free **nRF Connect for Mobile** app from the App Store or Google Play.
2. Open **nRF Connect**.
3. Allow Bluetooth access.
4. Tap **Scan**.
5. Find your probe name in the list.
6. Tap **Connect** next to your probe if the button appears.
7. Wait 30 seconds while the app logs Bluetooth data.
8. Complete the four kitchen test steps below.
9. Open the app log menu.
10. Tap **Export** or **Save**.
11. Open [https://braai.ai/contribute](https://braai.ai/contribute) on your phone.
12. Select the phone app tab.
13. Upload your log file.
14. Tap **Send Capture**.

---

## The Four Kitchen Test Steps

Complete these clean bench steps with your selected option above.

### Step 1: Room Temperature

1. Put the clean probe on a dry kitchen counter.
2. Wait 30 seconds until the temperature stops.
3. Record one sample.
4. Type the temperature from your probe display or reference thermometer.

### Step 2: Ice Water

1. Fill a glass with ice and cold water.
2. Put the metal tip into the ice water.
3. Keep any wire plug dry above the water.
4. Wait 45 seconds.
5. Record one sample.
6. Type the temperature from your probe display or reference thermometer.

### Step 3: Hot Water

- **WARNING:** Do not heat the metal tip above 195 F (90 C).

1. Fill a mug with hot tap water or warm kettle water (150 F to 185 F).
2. Put the metal tip into the hot water.
3. Keep any wire plug dry above the water.
4. Wait 45 seconds.
5. Record one sample.
6. Type the temperature from your probe display or reference thermometer.

### Step 4: Split Sensor or Charger Check (Optional)

1. Remove the probe from hot water.
2. Dry the probe with a clean towel.
3. Put only the metal tip into cool water.
4. Keep the back handle in warm dry air.
5. Record one sample if your probe has two or more sensors.
6. Put the probe into its charger, or unplug one wire sensor.
7. Record one final sample.

---

## Finish and Send

1. Check the privacy summary on the screen.
2. Click or tap **Send Capture**.
3. Save the receipt code (for example, `SCOUT-123456`) to check status later.
4. Dry your probe with a clean towel before you store it.
