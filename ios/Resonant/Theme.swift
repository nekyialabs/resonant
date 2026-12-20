import SwiftUI
import UIKit

/// Resonant's colours, the same as the web page's (web/src/styles.css), dark and light.
enum Theme {
    static let amber = dynamic(dark: 0xC9A87C, light: 0x9A7444)
    static let lavender = dynamic(dark: 0xB9A6D6, light: 0x7C63A6)
    static let approval = dynamic(dark: 0xE4936A, light: 0xC0643A)
    static let done = dynamic(dark: 0x7FC597, light: 0x3F8F5A)
    static let text = dynamic(dark: 0xE2DBD0, light: 0x2B241C)
    static let muted = dynamic(dark: 0x958B7D, light: 0x7B6F60)
    static let background = dynamic(dark: 0x0D0B09, light: 0xF3ECE1)

    /// The reading face for the agent's words. Resonant's web page uses Lora; until that font
    /// ships in the app, Apple's own serif (New York) stands in.
    static func serif(_ size: CGFloat) -> Font { .system(size: size, design: .serif) }

    private static func dynamic(dark: UInt32, light: UInt32) -> Color {
        Color(UIColor { $0.userInterfaceStyle == .dark ? rgb(dark) : rgb(light) })
    }

    private static func rgb(_ hex: UInt32) -> UIColor {
        UIColor(
            red: CGFloat((hex >> 16) & 0xFF) / 255,
            green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255,
            alpha: 1
        )
    }
}

/// The warm light behind every screen, so the glass has something to show through.
struct AmbientBackground: View {
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let strength = scheme == .dark ? 1.0 : 0.8
        ZStack {
            Theme.background
            RadialGradient(colors: [Color(red: 0.84, green: 0.59, blue: 0.31).opacity(0.42 * strength), .clear],
                           center: UnitPoint(x: 0.15, y: 0.12), startRadius: 0, endRadius: 320)
            RadialGradient(colors: [Color(red: 0.63, green: 0.47, blue: 0.78).opacity(0.30 * strength), .clear],
                           center: UnitPoint(x: 0.92, y: 0.48), startRadius: 0, endRadius: 300)
            RadialGradient(colors: [Color(red: 0.67, green: 0.41, blue: 0.20).opacity(0.40 * strength), .clear],
                           center: UnitPoint(x: 0.25, y: 0.92), startRadius: 0, endRadius: 360)
        }
        .ignoresSafeArea()
    }
}

/// A rounded glass card, the surface most content sits on.
struct GlassCard<Content: View>: View {
    var padding: CGFloat = 14
    @ViewBuilder var content: Content

    var body: some View {
        content
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .glassEffect(.regular, in: .rect(cornerRadius: 22))
    }
}

/// A small heading over a group, in capitals like the web page's ("NEEDS YOU · 2").
struct SectionLabel: View {
    let text: String
    var color: Color = Theme.muted

    var body: some View {
        Text(text.uppercased())
            .font(.caption.weight(.semibold))
            .tracking(0.6)
            .foregroundStyle(color)
            .padding(.horizontal, 4)
            .frame(maxWidth: .infinity, alignment: .leading)
    }
}
