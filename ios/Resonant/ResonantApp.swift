import SwiftUI

/// Resonant for iPhone: a native front for a Resonant server you already run.
/// This first version is the shell: the glass tab bar and the three places (Sessions, Home,
/// Settings) with made-up sample content. Connecting to a real server comes next.
@main
struct ResonantApp: App {
    var body: some Scene {
        WindowGroup {
            RootView()
        }
    }
}
