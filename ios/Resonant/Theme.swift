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
    static let background = dynamic(dark: 0x0C0B09, light: 0xF6F1E9)
    /// A raised surface in the content layer (cards, list rows), the web page's --surface.
    static let surface = dynamic(dark: 0x1A1815, light: 0xFFFCF6)
    /// A quieter fill inside a surface (code, tool output), the web page's --bg-3.
    static let inset = dynamic(dark: 0x131210, light: 0xEFE8DD)
    /// Links and code among the words, the web page's --amber-bright, and the ground under that code.
    static let amberBright = dynamic(dark: 0xE3C49A, light: 0x74572D)
    static let codeGround = dynamic(dark: 0x1A1815, light: 0xE8DFD1)
    /// Quieter than the words, stronger than a note: quotes and list marks, the web page's --text-2.
    static let soft = dynamic(dark: 0xA59B8E, light: 0x5E5245)
    /// The person's own messages: lavender for them, as on the web page.
    static let bubble = dynamic(dark: 0x1B181D, light: 0xEBE5E1)
    static let bubbleLine = lavender.opacity(0.22)
    /// Hairlines between rows and round cards, the web page's --line.
    static let line = Color(UIColor { $0.userInterfaceStyle == .dark ? UIColor(white: 1, alpha: 0.07) : UIColor(red: 60 / 255, green: 40 / 255, blue: 20 / 255, alpha: 0.10) })

    enum SerifWeight { case regular, medium, semibold }

    /// The reading face for the agent's words: Lora, as on the web page (Fonts/, listed in
    /// project.yml). It grows with the text size set on the iPhone.
    static func serif(_ size: CGFloat, weight: SerifWeight = .regular, italic: Bool = false) -> Font {
        let name = switch (weight, italic) {
        case (.semibold, false): "Lora-SemiBold"
        case (.semibold, true): "Lora-SemiBoldItalic"
        case (_, true): "Lora-Italic"
        case (.medium, false): "Lora-Medium"
        case (.regular, false): "Lora-Regular"
        }
        return .custom(name, size: size, relativeTo: .body)
    }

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

/// The warm light behind every screen: a quiet glow at the top, so the glass bars above it
/// have a little colour to pick up without the page turning busy.
struct AmbientBackground: View {
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let strength = scheme == .dark ? 1.0 : 0.7
        ZStack {
            Theme.background
            RadialGradient(colors: [Color(red: 0.84, green: 0.59, blue: 0.31).opacity(0.22 * strength), .clear],
                           center: UnitPoint(x: 0.2, y: 0.0), startRadius: 0, endRadius: 420)
            RadialGradient(colors: [Color(red: 0.63, green: 0.47, blue: 0.78).opacity(0.12 * strength), .clear],
                           center: UnitPoint(x: 1.0, y: 0.35), startRadius: 0, endRadius: 320)
        }
        .ignoresSafeArea()
    }
}

/// A card in the content layer: a solid surface with a hairline edge. Glass is kept for the
/// controls and bars that float above the content (Apple's guidance: no glass in the content
/// layer, and no glass on glass).
struct Card<Content: View>: View {
    var padding: CGFloat = 14
    @ViewBuilder var content: Content

    var body: some View {
        content
            .padding(padding)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.surface, in: .rect(cornerRadius: 18))
            .overlay(RoundedRectangle(cornerRadius: 18).strokeBorder(Theme.line))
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
