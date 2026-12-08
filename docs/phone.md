# Use Resonant on your phone

[Resonant docs](README.md) › Your phone

Resonant runs on your computer and you can use it from your phone, anywhere, as an app on the home screen with its own notifications. This page sets that up.

- [How your phone reaches Resonant](#how-your-phone-reaches-resonant)
- [Set up Tailscale](#set-up-tailscale)
- [Open Resonant on your phone](#open-resonant-on-your-phone)
- [Add it to your home screen](#add-it-to-your-home-screen)
- [Turn on notifications](#turn-on-notifications)
- [Sign in with Face ID or your fingerprint](#sign-in-with-face-id-or-your-fingerprint)
- [Getting around on a phone](#getting-around-on-a-phone)

## How your phone reaches Resonant

For safety, Resonant only listens on the computer it runs on (`127.0.0.1`). Nothing else can open it, not even other devices at home. [Tailscale](https://tailscale.com) is a free private network between your own devices. With Tailscale on the computer and on your phone, Resonant gets an `https://` address that only your devices can open, from home or from anywhere else. Nothing is opened to the public internet.

## Set up Tailscale

On the computer that runs Resonant:

1. **Install Tailscale and sign in.** Download it from [tailscale.com/download](https://tailscale.com/download). On Linux: `curl -fsSL https://tailscale.com/install.sh | sh`, then `sudo tailscale up`.
2. **Turn on HTTPS for your tailnet.** In the [Tailscale admin console](https://login.tailscale.com/admin/dns), on the DNS page, check that MagicDNS is on, then turn on **HTTPS Certificates**. ([Tailscale's guide](https://tailscale.com/kb/1153/enabling-https).) If you skip this, the next step tells you and gives you the link.
3. **Give Resonant its address.** Run the installer again (see [Install](install.md)). It finds Tailscale, runs `tailscale serve` for you and prints the address. Or do it yourself, in a terminal:

   ```bash
   tailscale serve --bg http://127.0.0.1:3199
   ```

   (On Linux, put `sudo` in front.) `tailscale serve status` shows the address it gave.

The address looks like `https://my-computer.tail1234.ts.net`. It's your computer's name on your tailnet. You can also find it in the Tailscale app or the admin console's Machines page.

## Open Resonant on your phone

1. Install the Tailscale app on your phone (App Store or Google Play) and sign in with the same account. Leave it connected.
2. In Safari (iPhone) or Chrome (Android), open your Resonant address, such as `https://my-computer.tail1234.ts.net`.
3. Sign in with your Resonant password.

The computer has to be on and awake for your phone to reach it. If the page says it can't reach Resonant, it keeps trying by itself.

## Add it to your home screen

Resonant then opens in its own window, without the browser's bars, starts quickly, and can send you notifications.

- **iPhone:** in Safari, tap the Share button, then **Add to Home Screen**.
- **Android:** in Chrome, tap the ⋮ menu, then **Add to Home screen** (or **Install app**).

Settings › Notifications and app also has an install button where the browser allows it.

## Turn on notifications

Resonant can tell you when a session needs your approval, when Claude finishes a turn, or when a session stops with an error, even with Resonant closed.

1. Open Resonant from the home screen icon (on iPhone, notifications only work from there).
2. Open Settings (the gear at the bottom of the session list), then **Notifications and app**.
3. Turn notifications on and allow them when the phone asks.

Each device picks which events it hears about, and can set quiet hours when notifications come without sound. **Send a test** checks it works. A device that has the session on screen stays quiet. On Android, an approval notification has Allow and Deny buttons, so you can answer without opening Resonant.

## Sign in with Face ID or your fingerprint

Instead of typing your password, you can make a passkey: Settings › General › **Add a passkey**. After that, the sign-in page offers **Sign in with a passkey**, with Face ID, Touch ID, your fingerprint or your password manager. Resonant also offers to make one after you sign in with the password.

A passkey works only at the address you made it at, so make it while using the `https://….ts.net` address, not a plain `http://` one. Your password keeps working too.

## Getting around on a phone

- **Your sessions** are in a drawer. Tap the menu button, or pull from the left edge of the screen.
- **A session's details** (model, context, branch, find, export) open from the ⓘ button at the top right.
- **Actions on a message or a session** open from its ⋯ button or a long press.
- **Voice messages**: tap the microphone in the message box. Resonant listens to them on your computer and tells Claude what you said, and how (see [Hearing audio](hearing.md)).
- **Pictures** from your camera roll can be attached with the paperclip. Big photos are made smaller on the phone before they're sent.
- **The side panel** (Diff, Terminal, Files, Preview and so on) opens full screen. Preview works over Tailscale too: the installers give it its own https port (see [The Workbench side panel](workbench.md#over-tailscale-and-on-a-phone)).

Next: [Getting started](getting-started.md) · [Using Resonant](using-resonant.md)
