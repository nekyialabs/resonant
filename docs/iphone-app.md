# The iPhone app

Resonant has a native iPhone app, built in SwiftUI with iOS 26's glass look. It talks to a Resonant you already run, the same one you open in the browser. You install it with **SideStore** and a free Apple ID: no Mac, no App Store and no paid Apple developer account.

**Where it stands.** The app is early. The first builds show its shape (Sessions, Home with Command and Keep, Settings) with made-up sample content. Connecting to your own Resonant, then chats, voice notes and approvals, come in the next updates. Until then, keep using Resonant in Safari as in [Use Resonant on your phone](phone.md).

## What you need

- An iPhone on **iOS 26** or later.
- A computer (Windows, macOS or Linux) and a USB cable, **once**, for the setup below.
- An **Apple ID**. A free one is fine. A spare Apple ID is safer than your main one, since it signs the apps you sideload.
- Your Resonant reachable from the phone, usually over Tailscale (see [Use Resonant on your phone](phone.md)).

## One-time setup: SideStore

SideStore is a free, open-source app that installs apps on your iPhone and renews them from the phone itself.

1. On the computer, download **iloader** from its [GitHub releases](https://github.com/nab138/iloader/releases) (or [iloader.app](https://iloader.app); download it from nowhere else). On Windows, install **iTunes** first: iloader needs the iPhone driver it brings.
2. Make sure the iPhone has a passcode, then plug it in and tap **Trust** on the phone.
3. Open iloader, sign in with your Apple ID, pick your iPhone and choose to install **SideStore**. iloader also puts SideStore's pairing file on the phone. If the stable SideStore gives trouble on your iOS version, try the nightly one.
4. On the iPhone, open **Settings › General › VPN & Device Management** and trust the developer profile with your Apple ID.
5. Turn on **Settings › Privacy & Security › Developer Mode**, let the phone restart, and confirm.
6. Open SideStore and follow its first screens. It asks for a small VPN app from the App Store (LocalDevVPN): SideStore uses it to talk to the phone itself when it signs apps. Nothing leaves the phone through it.

## Add Resonant to SideStore

1. In SideStore, open **Sources**, tap **+**, and paste the address of Resonant's source:
   - Released builds: `https://github.com/nekyialabs/resonant/releases/latest/download/sidestore-source.json` (from the first release that includes the iPhone app).
   - Preview builds, the newest from `main`: `https://github.com/nekyialabs/resonant/releases/download/ios-preview/sidestore-source.json`.
2. Open Resonant in the source and tap **Install**.
3. New builds show up in SideStore as updates.

## Every 7 days

Apps signed with a free Apple ID stop working after 7 days unless renewed. SideStore renews them by itself in the background while its VPN app is on. If an app runs low, open SideStore › **My Apps** › **Refresh All**. No computer is needed for this.

After a big iOS update, SideStore may ask for a new pairing file: plug the phone into the computer and run iloader once more.

## What a free Apple ID can't do

- **Three sideloaded apps at once**, SideStore counted. Resonant takes one.
- **No notifications of the app's own.** Apple keeps push notifications for paid accounts. Alerts will come through the free Bark app or through Resonant in Safari, as today.
- **No passkeys inside the app**, and links to your Resonant open in Safari, not the app. The app connects by scanning a code from Resonant's Settings instead, and can lock itself with Face ID.

## Building it yourself

The app's code is in [`ios/`](../ios/README.md). GitHub's Mac machines build it on every change, so you don't need a Mac to work on it either.
