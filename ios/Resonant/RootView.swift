import SwiftUI

enum Place: String, Hashable {
    case sessions, home, settings
}

/// The three places, in iOS 26's glass tab bar.
struct RootView: View {
    @Environment(AppModel.self) private var app
    // `-place home` when launched picks the first place (the screenshot script uses it).
    @State private var place = Place(rawValue: UserDefaults.standard.string(forKey: "place") ?? "") ?? .sessions

    var body: some View {
        TabView(selection: $place) {
            Tab("Sessions", systemImage: "text.bubble", value: Place.sessions) {
                SessionsView()
            }
            Tab("Home", systemImage: "house", value: Place.home) {
                HomeView()
            }
            Tab("Settings", systemImage: "gearshape", value: Place.settings) {
                SettingsView()
            }
        }
        .tabBarMinimizeBehavior(.onScrollDown)
        .tint(Theme.amber)
        // Home and Command open sessions too: show them where sessions live.
        .onChange(of: app.openRequest) { _, ref in if ref != nil { place = .sessions } }
    }
}
