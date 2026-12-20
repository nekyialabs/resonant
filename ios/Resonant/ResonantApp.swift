import SwiftUI

/// Resonant for iPhone: a native front for a Resonant server you already run.
@main
struct ResonantApp: App {
    @State private var model = AppModel()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                // resonant://pair links: from the Camera app reading the connect code, or a tap.
                .onOpenURL { model.open($0) }
                .task { await model.refresh() }
                .onChange(of: phase) { _, now in
                    if now == .active { Task { await model.refresh() } }
                }
        }
    }
}
