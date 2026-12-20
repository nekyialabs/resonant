# Resonant for iPhone

The native iPhone app: SwiftUI, iOS 26 and later, with the system's glass look. It's a front for a Resonant server; it holds no agent of its own. People install it with SideStore and a free Apple ID: see [docs/iphone-app.md](../docs/iphone-app.md).

## How it's built without a Mac

[`.github/workflows/ios.yml`](../.github/workflows/ios.yml) runs on GitHub's macOS 26 machines with Xcode 26:

1. [XcodeGen](https://github.com/yonaskolb/XcodeGen) makes `Resonant.xcodeproj` from [`project.yml`](project.yml). The project file isn't kept in git.
2. A Simulator build, and [`scripts/screenshots.sh`](scripts/screenshots.sh) takes screenshots of each place in dark and light. Pull requests keep them as the run's **screenshots** artifact, so a change can be looked at before it merges.
3. A device build with signing switched off, zipped as `Resonant.ipa`. SideStore signs it on the phone with the person's Apple ID.
4. On a push to `main`, the IPA is published as a pre-release of its own (`ios-preview-<version>-<build>`; the three newest are kept), and `sidestore-preview.json` on the `ios-source` branch is pointed at it ([`scripts/make-source.py`](scripts/make-source.py)). On a Resonant release, the IPA goes out as `ios-<tag>` and `sidestore-source.json` is pointed at it. Releases in this repository are immutable (their files can't change once published), which is why each build gets its own release and the sources live on a branch.
5. Pull request screenshots also go on the `ios-pr-screenshots` draft release as `pr<number>-<screen>.png`.

The app's version is Resonant's (`package.json`); the build number is the workflow's run number.

## On a Mac

```sh
brew install xcodegen
cd ios && xcodegen generate && open Resonant.xcodeproj
```

## The code

| File                          | What it is                                               |
| ----------------------------- | -------------------------------------------------------- |
| `Resonant/ResonantApp.swift`  | The app's entry point                                    |
| `Resonant/RootView.swift`     | The glass tab bar: Sessions, Home, Settings              |
| `Resonant/SessionsView.swift` | Sessions by machine, then folder                         |
| `Resonant/HomeView.swift`     | Home, with Command and Keep as its tabs                  |
| `Resonant/SettingsView.swift` | Settings: this iPhone, the machine, Resonant             |
| `Resonant/Theme.swift`        | Resonant's colours, the warm background, glass cards     |
| `Resonant/SampleData.swift`   | Made-up content shown until the app connects to a server |

## House rules

- **Every web feature gets an iPhone surface.** A change to the web page that adds something people use should add it here too, or open an issue for it.
- **Made-up names only**, in code, sample data, screenshots and tests (an agent called Wren, machines called studio-pc and cloud-box). Never a real person's name, machine name, address or words.
- **Screenshots before it ships.** Visual changes are looked at in the pull request's screenshots first.
