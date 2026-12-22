import SwiftUI

enum Place: String, Hashable {
    case sessions, home, settings
}

/// The three places, in iOS 26's glass tab bar.
struct RootView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        TabView(selection: $model.place) {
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
        .onChange(of: model.openRequest) { _, ref in if ref != nil { model.place = .sessions } }
    }
}
