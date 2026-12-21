import SwiftUI

/// The orb on Home: the web page's flowing light (Orb.metal), drawn every frame by a
/// TimelineView. Colours and energy are the ones the agent sets on its Home card; with Reduce
/// Motion on it holds one still frame, as on the web page.
struct OrbView: View {
    var colors: [String] = ["amber"]
    /// "resting", "calm" (the default), "lively" or "bright".
    var energy: String?
    var diameter: CGFloat = 112
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var seed = Float.random(in: 0 ..< 20)
    @State private var born = Date()

    var body: some View {
        let feel = Self.energies[energy ?? "calm"] ?? Self.energies["calm"]!
        let (a, b) = Self.pair(colors)
        TimelineView(.animation(paused: reduceMotion)) { context in
            let t = reduceMotion ? 7 : Float(context.date.timeIntervalSince(born)) + 40
            Rectangle()
                .frame(width: diameter * 2, height: diameter * 2)
                .colorEffect(ShaderLibrary.orb(
                    .float2(Float(diameter * 2), Float(diameter * 2)), .float(t), .float(seed),
                    .float(feel.speed), .float(feel.warp), .float(feel.bright), .float(feel.edgeAmp), .float(feel.glowAmt),
                    .float(feel.spin), .float(feel.swirl), .float(feel.pulseEvery), .float(feel.pulseAmt), .float(feel.breathe),
                    .float3(a.0, a.1, a.2), .float3(b.0, b.1, b.2)))
        }
        // The drawing is twice the orb so the glow has room; it takes the orb's own space.
        .frame(width: diameter, height: diameter)
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    struct Feel {
        var speed: Float, warp: Float, bright: Float, edgeAmp: Float, glowAmt: Float
        var spin: Float, swirl: Float, pulseEvery: Float, pulseAmt: Float, breathe: Float
    }

    /// Each energy moves in its own way, not just faster (orb-gl.ts ENERGY).
    static let energies: [String: Feel] = [
        "resting": Feel(speed: 0.025, warp: 0.6, bright: 0.74, edgeAmp: 0, glowAmt: 0.34, spin: 0, swirl: 0, pulseEvery: 0, pulseAmt: 0, breathe: 0.6),
        "calm": Feel(speed: 0.1, warp: 1.1, bright: 0.95, edgeAmp: 0.01, glowAmt: 0.55, spin: 0.03, swirl: 0, pulseEvery: 0, pulseAmt: 0, breathe: 0.25),
        "lively": Feel(speed: 0.28, warp: 1.6, bright: 1.05, edgeAmp: 0.03, glowAmt: 0.72, spin: 0.32, swirl: 1.4, pulseEvery: 4, pulseAmt: 0.22, breathe: 0),
        "bright": Feel(speed: 0.6, warp: 2.3, bright: 1.22, edgeAmp: 0.045, glowAmt: 1, spin: 0.8, swirl: 2.6, pulseEvery: 2, pulseAmt: 0.35, breathe: 0),
    ]

    static let hex: [String: UInt32] = [
        "amber": 0xD89B3A, "lavender": 0xA893C0, "teal": 0x5EABA5, "rose": 0xC97A8F,
        "gold": 0xC4A872, "violet": 0x8A5CC0, "red": 0xB8324A, "white": 0xE8E4DC,
    ]

    typealias RGB = (Float, Float, Float)

    /// The two colours the light flows between; one colour flows with a deeper shade of itself.
    static func pair(_ colors: [String]) -> (RGB, RGB) {
        func rgb(_ value: UInt32) -> RGB {
            (Float((value >> 16) & 0xFF) / 255, Float((value >> 8) & 0xFF) / 255, Float(value & 0xFF) / 255)
        }
        let a = rgb(hex[colors.first ?? "amber"] ?? hex["amber"]!)
        if colors.count > 1, let second = hex[colors[1]] { return (a, rgb(second)) }
        return (a, (a.0 * 0.62 + 0.16 * 0.38, a.1 * 0.62 + 0.09 * 0.38, a.2 * 0.62 + 0.05 * 0.38))
    }
}
