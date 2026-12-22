import SwiftUI

/// Resonant for iPhone: a native front for a Resonant server you already run.
@main
struct ResonantApp: App {
    @State private var model = AppModel()
    @Environment(\.scenePhase) private var phase
    @AppStorage(Look.key) private var look = Look.system

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .preferredColorScheme(look.scheme)
                // resonant:// links: the connect code read by the Camera app, or a tapped alert.
                .onOpenURL { model.open($0) }
                .task { await model.refresh() }
                .onChange(of: phase) { _, now in
                    switch now {
                    case .active: Task { await model.wake() }
                    case .background: model.rest()
                    default: break
                    }
                }
        }
    }
}
