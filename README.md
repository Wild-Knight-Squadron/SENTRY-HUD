# SENTRY HUD

SENTRY HUD is a lightweight heads-up display for Star Citizen. It sits on top of the game window, reads player names from the screen, looks them up on SENTRY, and shows each player's SENTRY info right next to their name. Think of it as a slimmer SENTRY Overlay.

> [!NOTE]
> **SENTRY HUD is only available as a development release.** Development releases are early builds for rapid iteration and bug fixing. Features may be unfinished, change between builds, or be less stable. The builds are unsigned, so Windows may show a warning when you start it.

## Download

Get the newest development release from the [Releases page](https://github.com/Wild-Knight-Squadron/SENTRY-HUD/releases). Each release has three files:

- `sentry-hud-<version>-linux-x64.AppImage` for Linux
- `sentry-hud-<version>-win-x64.zip` for Windows
- `SHA256SUMS`, to check your download

The steps below use 0.1.5 as the example. If you downloaded a newer version, use its file names instead. Please close any older copies of SENTRY HUD before you start a new one.

### Linux

1. Download the `.AppImage` file and `SHA256SUMS` into the same folder.
2. Open a terminal in that folder and make the file runnable:
   ```bash
   chmod +x sentry-hud-0.1.5-linux-x64.AppImage
   ```
3. Start it:
   ```bash
   ./sentry-hud-0.1.5-linux-x64.AppImage
   ```

On Linux Wayland (for example KDE Plasma), your desktop shows a screen-share prompt when SENTRY HUD starts and when you turn the name reader on. Pick the Star Citizen window so the name reader can see the game.

### Windows

1. Download the `.zip` file and `SHA256SUMS`.
2. Right-click the zip and choose **Extract All**.
3. Open the extracted folder and run `SENTRY HUD.exe`.

SENTRY HUD hasn't been tested on Windows yet.

## Check your download

Download `SHA256SUMS` from the same release and put it in the same folder as the files you downloaded.

On Linux:

```bash
sha256sum -c SHA256SUMS
```

Each file you downloaded should say `OK`. If you only downloaded one of the two files, the other one says `FAILED open or read`. That's expected; you can hide it with `sha256sum -c --ignore-missing SHA256SUMS`.

On Windows, open PowerShell in the download folder:

```powershell
Get-FileHash .\sentry-hud-0.1.5-win-x64.zip -Algorithm SHA256
Get-Content .\SHA256SUMS
```

The hash from the first command should match the line for your file in `SHA256SUMS`.

## Tray icon

Each running copy of SENTRY HUD puts an icon in the system tray, on Linux and on Windows. Hold the mouse over it to see which version that copy is, for example "SENTRY HUD 0.1.5". This makes an older copy left running in the background easy to spot. Right-click the icon for a menu with **Show control window** (brings that copy's control window back) and **Quit SENTRY HUD** with its version (closes only that copy). A left click also shows the control window.

On KDE Plasma, a new tray icon may be placed under the hidden-icons arrow of the system tray. If the tray icon can't be created, SENTRY HUD still starts. Copies from 0.1.2 and earlier don't show a tray icon.

## Signing in with NAVCOM ID (optional)

You can look players up without signing in. If you want to sign in:

1. In the SENTRY HUD control window, open the **Account** tab and click **Sign in with NAVCOM-ID**.
2. SENTRY HUD shows a code and opens [navcom.ai/device](https://navcom.ai/device) in your browser. If the browser doesn't open, go to navcom.ai/device yourself.
3. Sign in to NAVCOM ID if asked, enter the code shown in SENTRY HUD, and approve.
4. Go back to SENTRY HUD. The Account tab shows who you are signed in as.

## Data and privacy

SENTRY HUD captures the Star Citizen game window on your computer and reads player names from it. The name reader is on when SENTRY HUD starts, and you can turn it off in the control window. On Linux with Wayland, your desktop asks you to choose which window to share. Captured images are processed on your computer and are not saved or uploaded.

To show SENTRY info, SENTRY HUD sends the player names it reads, and any citizen or organization you look up, to SENTRY. These lookups use SENTRY's stored data and do not need sign-in. Player names the reader sees are kept in memory only while SENTRY HUD is running. Your settings, saved contacts and filtered contact lists are stored on your computer.

Signing in is optional. If you sign in, your sign-in is kept on your computer, encrypted with your operating system's secure storage when that is available. If secure storage is not available, you stay signed in only until you close SENTRY HUD. Signing out removes the saved sign-in. When you are signed in with NAVCOM ID, you can submit a public reputation report about a player. The report is a score and tags, and it is sent to SENTRY.

If you use Check for updates, SENTRY HUD asks GitHub for the list of releases.

SENTRY HUD does not read Star Citizen telemetry, does not inject into the game and does not read game memory.

How SENTRY handles data on its servers is described in the [SENTRY privacy policy](https://sentry.wildknightsquadron.com/privacy.html). For privacy questions, contact privacy@navcom.ai. SENTRY is provided by NAVCOM / SENTRY, operated by the NAVCOM team.

## More about using SENTRY HUD

The [usage guide](docs/USAGE.md) explains play mode and interact mode (Ctrl+Shift+S), name tags and contacts widgets, citizen and organization lookups, reputation reports, and filtered contact lists.

## Getting help

Found a problem or have a question? Open an issue on the [SENTRY HUD issues page](https://github.com/Wild-Knight-Squadron/SENTRY-HUD/issues) and tell us your version, whether you use Linux or Windows, and what happened. Please don't include sign-in codes, API keys or screenshots that show other players' names.

## License

SENTRY HUD is free software under the GPL-3.0 license. It is a fan project and is not affiliated with or endorsed by Cloud Imperium Games. Star Citizen is a trademark of Cloud Imperium Games.
