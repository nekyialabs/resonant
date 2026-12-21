import SwiftUI
import UIKit

/// Settings › Alerts: how this iPhone hears from the agent, and about what.
struct AlertsView: View {
    let alerts: Alerts
    let agent: String
    @State private var settingUp = false
    @State private var tested: Bool?

    var body: some View {
        SettingsForm(title: "Alerts") {
            Section("How this iPhone hears from \(agent)") {
                way(.bark, "Bark", "A free App Store app that brings the alerts. They're locked with a key only your iPhone and your Resonant have, come through Focus when \(agent) needs you, and open the right chat here.", recommended: true)
                way(.web, "The web app", "Alerts come from Resonant on your Home Screen, if you've set that up. Tapping one opens the web app.")
                way(.open, "Only while this app is open", "Banners from this app, about your other chats. They stop soon after you leave it.")
            }
            if let error = alerts.error ?? alerts.target?.error, alerts.way != .web {
                Section { ErrorLine(text: error) }
            }
            if alerts.way != .web {
                Section("Tell me when") {
                    toggle("\(agent) needs an answer", \.approval)
                    toggle("\(agent) replies", \.done)
                    if alerts.way == .bark { toggle("Something stops with a problem", \.failed) }
                }
                Section {
                    toggle("Quiet hours", \.quiet.on)
                    if alerts.prefs.quiet.on {
                        time("From", \.quiet.from)
                        time("To", \.quiet.to)
                    }
                } footer: {
                    Text("Alerts still arrive in quiet hours, without a sound and without lighting up the screen.")
                }
            }
            if alerts.way == .bark {
                Section {
                    Button("Send a test", systemImage: "paperplane") {
                        tested = nil
                        Task { tested = await alerts.test() }
                    }
                    .disabled(alerts.busy)
                    Button("Set up Bark again", systemImage: "arrow.clockwise") { settingUp = true }
                } footer: {
                    if tested == true {
                        Text("Sent. If it says Decryption Failed, set Bark up again.")
                    } else if let last = alerts.target?.lastSentAt {
                        Text("Last alert \(Say.ago(last)).")
                    }
                }
            }
        }
        .task { await alerts.sync() }
        .sheet(isPresented: $settingUp) { BarkSetup(alerts: alerts) }
        .onAppear {
            if UserDefaults.standard.string(forKey: "sheet") == "bark" { settingUp = true }
        }
    }

    private func way(_ way: Alerts.Way, _ title: String, _ hint: String, recommended: Bool = false) -> some View {
        Button {
            if way == .bark, !alerts.knowsBark, alerts.way != .bark {
                settingUp = true
            } else {
                Task { await alerts.choose(way) }
            }
        } label: {
            HStack(alignment: .top, spacing: 12) {
                Image(systemName: alerts.way == way ? "largecircle.fill.circle" : "circle")
                    .foregroundStyle(alerts.way == way ? Theme.amber : Theme.muted)
                    .font(.title3)
                VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 8) {
                        Text(title).foregroundStyle(Theme.text)
                        if recommended { StatePill(text: "Recommended", color: Theme.amber) }
                    }
                    Text(hint).font(.footnote).foregroundStyle(Theme.muted)
                }
                .multilineTextAlignment(.leading)
            }
            .padding(.vertical, 4)
        }
        .disabled(alerts.busy)
        .accessibilityAddTraits(alerts.way == way ? .isSelected : [])
    }

    private func toggle(_ title: String, _ key: WritableKeyPath<Alerts.Prefs, Bool>) -> some View {
        SettingSwitch(title: title, value: alerts.prefs[keyPath: key]) { on in
            alerts.setPrefs { $0[keyPath: key] = on }
        }
    }

    private func time(_ title: String, _ key: WritableKeyPath<Alerts.Prefs, String>) -> some View {
        DatePicker(title, selection: Binding(get: { Self.date(alerts.prefs[keyPath: key]) }, set: { date in
            alerts.setPrefs { $0[keyPath: key] = Self.words(date) }
        }), displayedComponents: .hourAndMinute)
    }

    private static func date(_ time: String) -> Date {
        let parts = time.split(separator: ":").compactMap { Int($0) }
        return Calendar.current.date(bySettingHour: parts.first ?? 0, minute: parts.last ?? 0, second: 0, of: Date()) ?? Date()
    }

    private static func words(_ date: Date) -> String {
        let parts = Calendar.current.dateComponents([.hour, .minute], from: date)
        return String(format: "%02d:%02d", parts.hour ?? 0, parts.minute ?? 0)
    }
}

/// Setting Bark up, with nothing typed: its address comes back on the clipboard, and the lock
/// goes over to it the same way.
struct BarkSetup: View {
    let alerts: Alerts
    @Environment(\.dismiss) private var dismiss
    @Environment(\.scenePhase) private var phase
    /// 1: get the address from Bark. 2: give Bark the lock. 3: a test.
    @State private var step = 1
    /// Bark was opened from here, so coming back may mean the address is on the clipboard.
    @State private var away = false
    @State private var clipboard = 0
    @State private var sent = false
    @State private var unreadable = false
    @State private var finished = false

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(spacing: 14) {
                    Text("Bark brings your alerts, and can't read them: they're locked before they leave your Resonant.")
                        .font(.callout)
                        .foregroundStyle(Theme.muted)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal, 8)
                    card(1, "Copy Bark's address") { address }
                    card(2, "Give Bark the lock") { lock }
                    card(3, "Try it") { test }
                    if let error = alerts.error { ErrorLine(text: error) }
                }
                .padding(16)
            }
            .background(AmbientBackground())
            .navigationTitle("Set up Bark")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Close", systemImage: "xmark") { dismiss() }
                }
            }
        }
        .tint(Theme.amber)
        .onChange(of: phase) { _, now in
            if now == .active { Task { await cameBack() } }
        }
        .onDisappear {
            if !finished { Task { await alerts.leaveSetup() } }
        }
        .onAppear {
            alerts.error = nil
            // `-barkStep 2` opens it further on (the screenshot script uses it).
            step = max(1, UserDefaults.standard.integer(forKey: "barkStep"))
        }
    }

    // MARK: The steps

    @ViewBuilder private var address: some View {
        line("Open Bark and allow its notifications. If you don't have it yet, this opens the App Store: it's free.")
        line("On its first page, tap the copy button and choose **Copy Address and Key**.")
        line("Come back here and allow the paste.")
        HStack(spacing: 10) {
            button("Open Bark") { openBark() }
            PasteButton(payloadType: String.self) { words in
                guard let text = words.first else { return }
                Task { @MainActor in await take(text) }
            }
            .buttonBorderShape(.capsule)
        }
        .disabled(alerts.busy)
    }

    @ViewBuilder private var lock: some View {
        line("In Bark, open **Encryption Settings** on the same page.")
        line("Tap the **Key** box, paste, and tap **Done**. Leave the rest as it is.")
        HStack(spacing: 10) {
            button("Copy the lock and open Bark") {
                alerts.copyLock()
                away = true
                openBark()
            }
        }
        Button("I've done that") { withAnimation(.snappy) { step = 3 } }
            .font(.callout)
    }

    @ViewBuilder private var test: some View {
        if sent {
            line("A test is on its way. Can you read it? It says **Alerts reach this iPhone**.")
            HStack(spacing: 10) {
                button("Yes, it works") {
                    alerts.finishSetup()
                    finished = true
                    dismiss()
                }
                Button("No") { withAnimation(.snappy) { unreadable = true } }
                    .buttonStyle(.bordered)
                    .buttonBorderShape(.capsule)
            }
            if unreadable {
                line("If it says **Decryption Failed**, the lock isn't in Bark yet: do step 2 again. If nothing came, look at the iPhone's Settings › Notifications › Bark.")
                HStack(spacing: 10) {
                    Button("Back to step 2") {
                        withAnimation(.snappy) {
                            step = 2
                            sent = false
                            unreadable = false
                        }
                    }
                    Button("Send it again") { Task { await alerts.test() } }
                }
                .font(.callout)
            }
        } else {
            line("Your Resonant sends one alert to this iPhone.")
            button("Send a test") {
                Task {
                    let went = await alerts.test()
                    withAnimation(.snappy) { sent = went }
                }
            }
            .disabled(alerts.busy)
        }
    }

    private func card(_ number: Int, _ title: String, @ViewBuilder content: () -> some View) -> some View {
        Card {
            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 10) {
                    Image(systemName: step > number ? "checkmark.circle.fill" : "\(number).circle")
                        .font(.title3)
                        .foregroundStyle(step > number ? Theme.done : step == number ? Theme.amber : Theme.muted)
                    Text(title)
                        .font(.headline)
                        .foregroundStyle(step == number ? Theme.text : Theme.muted)
                }
                if step == number { content() }
            }
        }
    }

    private func line(_ text: LocalizedStringKey) -> some View {
        Text(text).font(.callout).fixedSize(horizontal: false, vertical: true)
    }

    private func button(_ title: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) { Text(title).foregroundStyle(Theme.background) }
            .buttonStyle(.borderedProminent)
            .buttonBorderShape(.capsule)
    }

    // MARK: Going to Bark and back

    private func openBark() {
        clipboard = UIPasteboard.general.changeCount
        if step == 1 { away = true }
        Task {
            // Not installed: its page in the App Store.
            guard let bark = URL(string: "bark://"), let store = URL(string: "https://apps.apple.com/app/id1403753865") else { return }
            if await !UIApplication.shared.open(bark) { _ = await UIApplication.shared.open(store) }
        }
    }

    private func cameBack() async {
        guard away else { return }
        switch step {
        case 1:
            // Something new is on the clipboard: iOS asks before this app may read it.
            guard UIPasteboard.general.changeCount != clipboard, UIPasteboard.general.hasStrings || UIPasteboard.general.hasURLs else { return }
            clipboard = UIPasteboard.general.changeCount
            guard let text = UIPasteboard.general.string ?? UIPasteboard.general.url?.absoluteString, Alerts.isBarkAddress(text) else { return }
            await take(text)
        case 2:
            away = false
            withAnimation(.snappy) { step = 3 }
        default: break
        }
    }

    private func take(_ text: String) async {
        guard await alerts.take(address: text) else { return }
        away = false
        withAnimation(.snappy) { step = 2 }
    }
}
