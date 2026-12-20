# Helm — unofficial ship console for Star Citizen

Helm is a free Windows desktop app that puts your ship on a second screen. It shows
everything the game reports about your ship and character, gives you a button for every
action the game allows, and lets you trigger those actions by voice with a push-to-talk
key.

It talks to the game through Star Citizen's own **Game Telemetry API**, on your PC only.

> This project is unofficial and independent. It is neither endorsed nor supported by
> Roberts Space Industries or Cloud Imperium Games.

![Helm in the pilot seat](docs/hud-pilot.png)

<a href="https://buymeacoffee.com/JamieSandalls">☕ Buy me a coffee</a>

## Features

- **Everything on one screen.** No scrolling; the layout scales with the window.
  - Speed, heading, altitude, vertical speed, G-force, master mode, operator mode
  - Fuel, boost, hull and shields, including each shield face
  - Landing gear, VTOL, lights, doors and locks
  - Quantum drive: spool, calibration, destination, time to arrival, distance
  - Power, warning panel, flight assists, weapons and countermeasures
  - Your character: health, oxygen, hunger, thirst, temperature, location, jurisdiction,
    balance, CrimeStat, tracked contract
- **A button for every action.** Helm asks the game which actions can be triggered
  (191 in version 5.0.4) and shows them all, grouped into tabs, with a search box.
- **Voice control.** Press your talk key, say one command ("gear down", "nav mode",
  "request landing"), and Helm presses that one control. The phrase for each button is
  shown right beside it, and you can add your own.
- **Keyboard or mouse talk key.** Any key, or the middle, back or forward mouse button.
  It works while the game has focus.
- **Follows what you are doing.** Pilot, gunner, crew and on-foot each get their own set
  of panels and buttons. On a station the ship panels disappear.
- **Two speech engines, both offline.** A bundled Whisper model (default, more accurate)
  or the recogniser built into Windows (lightest).
- **Safe by design.** One press of the talk key gives at most one action. Self destruct,
  eject, emergency exit and jettison cargo need a second click and have no voice phrase
  unless you add one.
- **Built-in simulator** so you can try it without the game running.

| Gunner | On foot |
| --- | --- |
| ![Gunner view](docs/hud-gunner.png) | ![On-foot view](docs/hud-on-foot.png) |

## What you need

- Windows 10 or 11 (64-bit)
- Star Citizen 5.0 or later (the version with the Game Telemetry setting)
- A microphone, for voice control

## Install

1. Download **Helm-0.1.0-win-x64.zip** from the
   [latest release](https://github.com/JamieSandalls-PTS/helm-sc-console/releases/latest)
   (about 230 MB).
2. Unzip it anywhere, for example your Documents folder.
3. Open the `Helm-win32-x64` folder and run **Helm.exe**.

Helm is not code-signed, so the first time Windows may show "Windows protected your PC".
Click **More info**, then **Run anyway**.

There is nothing to install and nothing is added to Windows. To remove Helm, delete the
folder and `%APPDATA%\Helm`.

### Build it yourself instead

You need [Node.js](https://nodejs.org) 20 or later.

```
git clone https://github.com/JamieSandalls-PTS/helm-sc-console.git
cd helm-sc-console
npm install
npm run package
```

Then run `dist-hud\Helm-win32-x64\Helm.exe`. To run straight from the source instead:
`npm run build:voice`, then `npm start`.

## Set up Star Citizen

1. Start Star Citizen and open **Options › Comms, FOIP, VR & Head Tracking**.
2. Set **Game Telemetry** to **Yes**. This lets Helm read your ship and character data.
3. Set **Game Telemetry Actions** to **Yes**. This lets Helm press controls for you.
   Leave it off if you only want the display.
4. Copy the **passphrase** shown there.

The official instructions are in the
[Star Citizen SDK documentation](https://developers.robertsspaceindustries.com/sc/sdk/5.0.0/telemetry/#enable-the-service).

## Connect Helm

1. Start Helm, paste the passphrase and click **Connect**.
2. Load into the universe. The panels fill in as soon as the game sends data.

Helm stores the passphrase encrypted with your Windows account and reconnects by itself
next time. If the game is not running yet, Helm waits for it. If you click Regenerate in
the game, paste the new passphrase into Helm.

No game? Click **Try with the built-in simulator**.

## Using it

### Buttons

- Click a button to send one press. **HOLD** (where the game allows it) sends a
  one-second hold.
- Pick a tab to change group, or type in **Find a control** to search everything.
- Tabs that don't fit your current situation are shown dashed but still work. **All**
  lists everything.
- The log shows the game's answer: Done, Not available right now, Too fast, and so on.

### Voice

1. Press the talk key (**Scroll Lock** by default), or click the mic.
2. Say one command. The phrase is shown beside each button; "+2" means there are two
   more, shown when you hover.
3. Helm shows what it heard, presses that one control and confirms.

Say "press and hold" before a phrase to hold a control that allows it. Click any phrase
to add your own wording.

### Settings

| Setting | What it does |
| --- | --- |
| Talk key | Click Change, then press a key (with Ctrl/Alt/Shift if you like) or the middle, back or forward mouse button. |
| Speak confirmations | Reads the result aloud. |
| Speech engine | Whisper or Windows speech (see below). |
| Microphone | Which microphone to use (Whisper engine). |
| How close a match must be | Higher means fewer mistakes but more "didn't catch that". |

A mouse button used as the talk key still does whatever it is bound to in the game, so
pick one that is free there. For a joystick or HOTAS button, map it to the talk key in
the stick's own software.

### The two speech engines

| | Whisper (default) | Windows speech |
| --- | --- | --- |
| What it is | A small speech model bundled with Helm | The recogniser built into Windows |
| Memory | About 300 MB | A few MB |
| Processor | About 0.4 s per command, only after you press the talk key | Negligible |
| Graphics card | Not used | Not used |
| Test clips understood | 113 of 120 | 72 of 120 |
| Test clips sent to the wrong control | 0 | 5 |

The accuracy figures come from the project's tests, which use synthetic voices, so treat
them as a comparison and not a promise.

## Limits

- The game only offers non-combat actions (gear, lights, modes, doors, power, scanning,
  emotes and so on). Helm cannot fire weapons or fly the ship.
- The game refuses the same action twice within 200 ms; Helm shows that as "Too fast".
- Helm never chains actions or acts by itself. Every action starts with your click or
  your talk key, as the game's rules for this API require.
- Windows only.

## Your data

- Helm connects only to the game on your own PC (`127.0.0.1`). Telemetry never leaves
  your computer.
- Speech is recognised on your PC. No audio or text is sent anywhere, and the microphone
  is only open while Helm is listening.
- The only things saved are your settings and the passphrase (encrypted), in
  `%APPDATA%\Helm`. Delete that folder to remove them.
- Helm has no accounts, analytics or adverts.

## Support

Questions, bugs and privacy queries: please
[open an issue](https://github.com/JamieSandalls-PTS/helm-sc-console/issues).

## Buy me a coffee

Helm is free and always will be. If you enjoy it and want to say thanks:

**[buymeacoffee.com/JamieSandalls](https://buymeacoffee.com/JamieSandalls)**

Donations go to Jamie Sandalls, the developer of Helm. They are entirely voluntary and
give no extra features, early access or priority support. Roberts Space Industries
neither collects nor endorses these donations.

## For developers

```
npm install
npm run build:voice   # compile the two small Windows helpers into build/
npm run sim           # run from source against the simulator
npx electron . --sim=gunner   # simulator as gunner, crew or foot
npm test              # end-to-end checks against the simulator, including spoken commands
npm run package       # build dist-hud/Helm-win32-x64/Helm.exe (close Helm first)
```

- `main.js` — app shell, settings, talk key, one-command-one-action voice handling
- `src/telemetry.js` — gRPC client for `sc.game.telemetry.v1`
- `src/phrases.js`, `src/match.js` — phrase book and transcript matching
- `src/whisper.js`, `models/` — Whisper engine (whisper-base.en, runs offline)
- `src/voice.js`, `src/voice/HelmVoice.cs` — Windows speech engine
- `src/voice/HelmInput.cs` — mouse-button talk key (reports only middle/back/forward
  presses; never blocks or sends input)
- `src/sim.js` — the simulator
- `ui/` — the window

## Credits and licences

- The files in `proto/` are copied unchanged from the Star Citizen SDK 5.0.4 and are
  covered by the Star Citizen Developer Terms and Licence in
  [proto/LICENSE](proto/LICENSE). Under those terms this tool is free, non-commercial and
  for Star Citizen only.
- The speech model in `models/` is OpenAI's Whisper (base.en, MIT licence), in the ONNX
  conversion published for Transformers.js.
- Star Citizen, Roberts Space Industries and Cloud Imperium are trademarks of Cloud
  Imperium Games. Helm uses no game artwork or logos.
