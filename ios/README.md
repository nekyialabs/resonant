# Resonant for iPhone

The native iPhone app: SwiftUI, iOS 26 and later, with the system's glass look. It's a front for a Resonant server; it holds no agent of its own. People install it with SideStore and a free Apple ID: see [docs/iphone-app.md](../docs/iphone-app.md).

## How it's built without a Mac

[`.github/workflows/ios.yml`](../.github/workflows/ios.yml) runs on GitHub's macOS 26 machines with Xcode 26:

1. [XcodeGen](https://github.com/yonaskolb/XcodeGen) makes `Resonant.xcodeproj` from [`project.yml`](project.yml). The project file isn't kept in git.
2. A Simulator build, and [`scripts/screenshots.sh`](scripts/screenshots.sh) takes screenshots of each place in dark and light. Pull requests keep them as the run's **screenshots** artifact, so a change can be looked at before it merges. It also films going from one session to another, and sending a message, and lays the frames out as a sheet ([`scripts/flipbook.swift`](scripts/flipbook.swift)): a jump shows as two neighbours that don't match.
3. A device build with signing switched off, zipped as `Resonant.ipa`. SideStore signs it on the phone with the person's Apple ID.
4. On a push to `main`, the IPA is published as a pre-release of its own (`ios-preview-<version>-<build>`; the three newest are kept), and `sidestore-preview.json` on the `ios-source` branch is pointed at it ([`scripts/make-source.py`](scripts/make-source.py)). Resonant's own releases don't include the app for now; when they do (the workflow says how), the IPA goes out as `ios-<tag>` and `sidestore-source.json` is pointed at it. Releases in this repository are immutable (their files can't change once published), which is why each build gets its own release and the sources live on a branch.
5. Pull request screenshots also go on the `ios-pr-screenshots` draft release as `pr<number>-<screen>.png`.

The app's version is Resonant's (`package.json`); the build number is the workflow's run number.

## On a Mac

```sh
brew install xcodegen
cd ios && xcodegen generate && open Resonant.xcodeproj
```

## The code

| File                               | What it is                                                               |
| ---------------------------------- | ------------------------------------------------------------------------ |
| `Resonant/ResonantApp.swift`       | The app's entry point; opens `resonant://` links, light or dark          |
| `Resonant/RootView.swift`          | The glass tab bar: Sessions, Home, Settings                              |
| `Resonant/AppModel.swift`          | The connection, machines, sessions, live sockets and the offline copy    |
| `Resonant/Connection.swift`        | The connect link, the saved connection, the device key in the Keychain   |
| `Resonant/API.swift`               | Requests to the server with the device key                               |
| `Resonant/LiveSocket.swift`        | One machine's `/ws`, coming back by itself after a drop                  |
| `Resonant/Models.swift`            | What the server sends: machines, sessions, the message feed's rows       |
| `Resonant/ConnectView.swift`       | The connect screen and the code scanner                                  |
| `Resonant/SessionsView.swift`      | Sessions sorted like the web sidebar: pinned, folders, settled           |
| `Resonant/NewSessionView.swift`    | A new session: machine, folder (recent or browsed), first message        |
| `Resonant/ConversationModel.swift` | One conversation: history, live changes, sending, answering, background  |
| `Resonant/FeedMerge.swift`         | How a change from the feed goes into the rows already here               |
| `Resonant/ConversationView.swift`  | The conversation's rows, drawn over its background picture               |
| `Resonant/WorkFolding.swift`       | Finished tool calls and thinking folded into one line, as on the web     |
| `Resonant/MarkdownBlocks.swift`    | A reply split into blocks: headings, lists, code, quotes, tables         |
| `Resonant/MarkdownView.swift`      | Those blocks drawn, set like the web page's reading column (Lora)        |
| `Resonant/Composer.swift`          | The message box: words, photos, files, voice notes, model and mode       |
| `Resonant/Asking.swift`            | Approvals, MCP forms, and messages on their way or waiting               |
| `Resonant/DetailsSheet.swift`      | A session's details: name, model, mode, background, pin and settle       |
| `Resonant/HomeModel.swift`         | Reads and writes Home, Command and Keep on each machine                  |
| `Resonant/HomeModels.swift`        | What Home, Command and Keep read from the server                         |
| `Resonant/HomeView.swift`          | Home and Command: the mantel, notes, countdowns; what waits on you       |
| `Resonant/KeepView.swift`          | Keep's Ledger for today: care, routines, doors, the week's question      |
| `Resonant/OrbView.swift`           | The orb, drawn by `Orb.metal` (the web page's orb shader, in Metal)      |
| `Resonant/SettingsView.swift`      | Settings: the connection, this iPhone, the machine, Resonant             |
| `Resonant/Settings/`               | Settings' pages, one file per kind (see below)                           |
| `Resonant/Theme.swift`             | Resonant's colours, the warm background, solid cards                     |
| `Resonant/Demo.swift`              | Made-up content for `-demo YES`, which the screenshots use               |
| `checks/main.swift`                | Checks of the app's plain logic that need no Simulator (see below)       |

The app reads conversations from the server's [message feed](../docs/feed.md) and connects with a [device key](../docs/machines.md#devices-the-iphone-app). Launch arguments for trying it: `-demo YES` (made-up content), `-place sessions|home|settings`, `-homePage Home|Command|Keep`, `-openSession <id>`, `-settingsPage <name>` (a page of Settings, by its name in `SettingsPage`), `-settingsDetail <MCP server>`, `-demoSlow YES` (sessions take a moment to load, as over a slow connection), `-tour <id>,<id>,<id>` (opens one session after another), `-showRow <n>` (opens the session at that row), `-openWork YES` (folded work starts open) and `-send <words>` (sends a message in the open session).

In `Resonant/Settings/`:

- `Alerts.swift` decides how this iPhone hears from the agent and talks to the server's [`bark.ts`](../server/bark.ts); `AlertsView.swift` is its page and the Bark setup.
- `SettingsKit.swift` has what every page uses: one machine's API, a loaded value whose changes show at once and go back when refused, and the rows. `SettingsWire.swift` is what the server sends, and `DemoSettings.swift` its made-up answers.
- `MachinePages.swift` (Defaults, General, Terminal, Keep, Usage), `RoutinesPage.swift`, `ExtensionsPages.swift` (MCP servers, skills, plugins), `HearingPage.swift` and `DiagnosticsPage.swift` are for the machine picked in Settings. `ResonantPages.swift` has Machines, Devices and Claude Code.

A setting a machine doesn't send yet shows as "Update <name>'s Resonant to use this".

The checks of how rows merge, how work folds and how replies are split into blocks run anywhere Swift does:

```sh
cd ios && swiftc Resonant/Models.swift Resonant/FeedMerge.swift Resonant/MarkdownBlocks.swift Resonant/WorkFolding.swift checks/main.swift -o /tmp/checks && /tmp/checks
```

## House rules

- **Every web feature gets an iPhone surface.** A change to the web page that adds something people use should add it here too, or open an issue for it.
- **Made-up names only**, in code, sample data, screenshots and tests (an agent called Wren, machines called studio-pc and cloud-box). Never a real person's name, machine name, address or words.
- **Screenshots before it ships.** Visual changes are looked at in the pull request's screenshots first.
