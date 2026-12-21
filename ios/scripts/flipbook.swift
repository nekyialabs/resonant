// Lays a screen recording out as a sheet of frames, left to right and top to bottom, so a jump
// shows as two neighbours that don't match. A frame that looks like the one before is left out, and
// each has its second in the recording under it:
//   swift scripts/flipbook.swift <recording.mov> <sheet.png> <from seconds> <seconds apart> <how many to look at>
import AVFoundation
import CoreGraphics
import CoreText
import ImageIO
import UniformTypeIdentifiers

let arguments = CommandLine.arguments
guard arguments.count == 6, let from = Double(arguments[3]), let apart = Double(arguments[4]), let count = Int(arguments[5]) else {
    print("usage: flipbook.swift <recording> <sheet.png> <from> <apart> <count>")
    exit(2)
}

let asset = AVURLAsset(url: URL(fileURLWithPath: arguments[1]))
let generator = AVAssetImageGenerator(asset: asset)
generator.requestedTimeToleranceBefore = .zero
generator.requestedTimeToleranceAfter = .zero
generator.maximumSize = CGSize(width: 300, height: 660)

/// The frame very small and grey, to compare it with another.
func sketch(_ image: CGImage) -> [UInt8] {
    var pixels = [UInt8](repeating: 0, count: 60 * 130)
    pixels.withUnsafeMutableBytes { bytes in
        let context = CGContext(data: bytes.baseAddress, width: 60, height: 130, bitsPerComponent: 8, bytesPerRow: 60,
                                space: CGColorSpaceCreateDeviceGray(), bitmapInfo: CGImageAlphaInfo.none.rawValue)
        context?.draw(image, in: CGRect(x: 0, y: 0, width: 60, height: 130))
    }
    return pixels
}

/// More than a turning spinner or a blinking cursor: at least 12 of the 7,800 points changed.
func differs(_ a: [UInt8], _ b: [UInt8]) -> Bool {
    zip(a, b).reduce(0) { $0 + (abs(Int($1.0) - Int($1.1)) > 6 ? 1 : 0) } >= 12
}

var frames: [(image: CGImage, second: Double)] = []
var last: [UInt8]?
for index in 0 ..< count {
    let second = from + Double(index) * apart
    let time = CMTime(seconds: second, preferredTimescale: 600)
    guard let frame = try? await generator.image(at: time).image else { continue }
    let now = sketch(frame)
    if let last, !differs(last, now) { continue }
    last = now
    frames.append((frame, second))
}
guard let first = frames.first?.image else {
    print("No frames in \(arguments[1])")
    exit(1)
}

let across = 8, gap = 8, caption = 26
let down = (frames.count + across - 1) / across
let width = across * (first.width + gap) + gap, height = down * (first.height + gap + caption) + gap
let sheet = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8, bytesPerRow: 0,
                      space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
sheet.setFillColor(CGColor(red: 0.5, green: 0.5, blue: 0.5, alpha: 1))
sheet.fill(CGRect(x: 0, y: 0, width: width, height: height))
for (index, frame) in frames.enumerated() {
    let x = gap + (index % across) * (first.width + gap)
    let y = height - (index / across + 1) * (first.height + gap + caption) + caption
    sheet.draw(frame.image, in: CGRect(x: x, y: y, width: frame.image.width, height: frame.image.height))
    let words = NSAttributedString(string: String(format: "%.2f s", frame.second), attributes: [
        NSAttributedString.Key(kCTFontAttributeName as String): CTFontCreateWithName("Menlo" as CFString, 18, nil),
        NSAttributedString.Key(kCTForegroundColorAttributeName as String): CGColor(red: 1, green: 1, blue: 1, alpha: 1),
    ])
    sheet.textPosition = CGPoint(x: x, y: y - 20)
    CTLineDraw(CTLineCreateWithAttributedString(words), sheet)
}
let out = CGImageDestinationCreateWithURL(URL(fileURLWithPath: arguments[2]) as CFURL, UTType.png.identifier as CFString, 1, nil)!
CGImageDestinationAddImage(out, sheet.makeImage()!, nil)
CGImageDestinationFinalize(out)
print("\(frames.count) frames in \(arguments[2])")
