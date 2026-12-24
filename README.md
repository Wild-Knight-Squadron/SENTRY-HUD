# SENTRY HUD

SENTRY HUD is a lightweight heads-up display for Star Citizen. It sits on top of the game window, reads player names from the screen, looks them up on SENTRY, and shows each player's SENTRY info right next to their name. Think of it as a slimmer SENTRY Overlay.

> [!WARNING]
> **SENTRY HUD is only available as a development release.** Development releases are for rapid iteration and bug fixing. A development release may not be stable or have passed a complete security or legal review. The builds are unsigned, so Windows may show a warning when you start it.

## Download

Get the newest development release from the [Releases page](https://github.com/Wild-Knight-Squadron/SENTRY-HUD/releases). Each release has three files:

- `sentry-hud-<version>-linux-x64.AppImage` for Linux
- `sentry-hud-<version>-win-x64.zip` for Windows
- `SHA256SUMS`, to check your download

The steps below use 0.1.3 as the example. If you downloaded a newer version, use its file names instead. Please close any older copies of SENTRY HUD before you start a new one.

### Linux

1. Download the `.AppImage` file and `SHA256SUMS` into the same folder.
2. Open a terminal in that folder and make the file runnable:
   ```bash
   chmod +x sentry-hud-0.1.3-linux-x64.AppImage
   ```
3. Start it:
   ```bash
   ./sentry-hud-0.1.3-linux-x64.AppImage
   ```

### Windows

SENTRY HUD hasn't been tested on Windows yet, so the Windows build and these steps may not work as described.

1. Download the `.zip` file and `SHA256SUMS`.
2. Right-click the zip and choose **Extract All**.
3. Open the extracted folder and run `SENTRY HUD.exe`.

## Check your download

Download `SHA256SUMS` from the same release and put it in the same folder as the files you downloaded.

On Linux:

```bash
sha256sum -c SHA256SUMS
```

Each file you downloaded should say `OK`. If you only downloaded one of the two files, the other one says `FAILED open or read`. That's expected; you can hide it with `sha256sum -c --ignore-missing SHA256SUMS`.

On Windows, open PowerShell in the download folder:

```powershell
Get-FileHash .\sentry-hud-0.1.3-win-x64.zip -Algorithm SHA256
Get-Content .\SHA256SUMS
```

The hash from the first command should match the line for your file in `SHA256SUMS`.

## Signing in with NAVCOM ID (optional)

You can look players up without signing in. If you want to sign in:

1. In the SENTRY HUD control window, open the **Account** tab and click **Sign in with NAVCOM-ID**.
2. SENTRY HUD shows a code and opens [navcom.ai/device](https://navcom.ai/device) in your browser. If the browser doesn't open, go to navcom.ai/device yourself.
3. Sign in to NAVCOM ID if asked, enter the code shown in SENTRY HUD, and approve.
4. Go back to SENTRY HUD. The Account tab shows who you are signed in as.

## Getting help

Found a problem or have a question? Open an issue on the [SENTRY HUD issues page](https://github.com/Wild-Knight-Squadron/SENTRY-HUD/issues) and tell us your version, whether you use Linux or Windows, and what happened.

## License

SENTRY HUD is free software under the GPL-3.0 license. It is a fan project and is not affiliated with or endorsed by Cloud Imperium Games. Star Citizen is a trademark of Cloud Imperium Games.
