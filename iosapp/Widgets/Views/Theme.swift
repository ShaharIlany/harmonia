import SwiftUI
import UIKit
import WidgetKit

/// Harmonia's colours, the same as the page's (public/style.css): graphite and greys for the interface, and the lyre's
/// six strings for the teammates only.
enum Theme {
    static let background = dynamic(0xFFFFFF, 0x141518)
    static let fill = dynamic(0xF1F1F3, 0x26272B)
    static let primary = dynamic(0x202328, 0xE8E9EC)
    static let onPrimary = dynamic(0xFFFFFF, 0x202328)
    static let text = dynamic(0x141518, 0xFAFAFA)
    static let muted = dynamic(0x62626C, 0x9F9FA9)
    static let info = dynamic(0x2F74E0, 0x5CA3FD)
    static let warning = dynamic(0xEE7E13, 0xF7A73B)
    static let warningText = dynamic(0xA74A00, 0xF7A73B)
    static let success = dynamic(0x18A349, 0x42C070)

    static let red = Color(hex: 0xF25165)
    static let orange = Color(hex: 0xF28E2E)
    static let yellow = Color(hex: 0xF5CA40)
    static let green = Color(hex: 0x48DABF)
    static let blue = Color(hex: 0x4298EF)
    static let violet = Color(hex: 0x8968F7)
    static let strings = [red, orange, yellow, green, blue, violet]

    /// A teammate's colour: the one in team.json for the six Harmonia comes with, and for anyone else one of the same
    /// six, always the same one for the same id. (The summary doesn't carry the colour.)
    static func teammate(_ id: String) -> Color {
        switch id {
        case "murphy": return red
        case "emily": return orange
        case "dali": return yellow
        case "elliot": return green
        case "leo": return blue
        case "sherlock": return violet
        case "user", "system", "guest", "": return muted
        default: return strings[id.unicodeScalars.reduce(0) { $0 + Int($1.value) } % strings.count]
        }
    }

    private static func dynamic(_ light: UInt32, _ dark: UInt32) -> Color {
        Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(hex: dark) : UIColor(hex: light) })
    }
}

private extension Color {
    init(hex: UInt32) { self.init(uiColor: UIColor(hex: hex)) }
}

private extension UIColor {
    convenience init(hex: UInt32) {
        self.init(red: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255, blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
    }
}

/// The lyre, in its small cut (docs/brand/mark-small.svg), drawn from the same numbers. The file has clear space around
/// it; here the lyre fills its frame, so that it lines up with the text under it.
struct Mark: View {
    var size: CGFloat = 16

    /// The part of the brand's 256 canvas the lyre is in: a square of this many units, this far from the edges.
    static let extent: CGFloat = 186
    static let inset: CGFloat = 35

    var body: some View {
        ZStack {
            ForEach(0..<6, id: \.self) { index in
                LyreString(index: index).stroke(Theme.strings[index], style: StrokeStyle(lineWidth: 9 * size / Self.extent, lineCap: .round))
            }
            LyreFrame().fill(Theme.primary)
            LyreFrame().stroke(Theme.primary, style: StrokeStyle(lineWidth: 6 * size / Self.extent, lineJoin: .round))
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// A point of the brand's canvas, in the frame the mark is drawn in.
private func onMark(_ x: CGFloat, _ y: CGFloat, _ rect: CGRect) -> CGPoint {
    let scale = rect.width / Mark.extent
    return CGPoint(x: rect.minX + (x - Mark.inset) * scale, y: rect.minY + (y - Mark.inset) * scale)
}

private struct LyreString: Shape {
    let index: Int
    private static let ends: [(CGFloat, CGFloat)] = [(96.98, 85.04), (109.39, 102.22), (121.8, 119.41), (134.2, 136.59), (146.61, 153.78), (159.02, 170.96)]

    func path(in rect: CGRect) -> Path {
        let (top, bottom) = Self.ends[index]
        var path = Path()
        path.move(to: onMark(top, 65, rect))
        path.addLine(to: onMark(bottom, 189, rect))
        return path
    }
}

private struct LyreFrame: Shape {
    /// The outline: each row is one cubic curve (two control points and an end), on the brand's 256 canvas.
    private static let start: (CGFloat, CGFloat) = (128, 218.04)
    private static let curves: [[CGFloat]] = [
        [119.28, 203.98, 106.88, 202.71, 93.64, 198.11], [68.74, 189.47, 43.18, 168.62, 43.18, 140.38],
        [43.18, 122.29, 50.66, 111.54, 59.2, 98.87], [64.61, 90.83, 70.31, 82.81, 70.31, 72.71],
        [70.31, 61.52, 63.76, 54.89, 53.17, 54.89], [49.36, 54.89, 46.84, 55.4, 42.33, 57.88],
        [42.17, 57.22, 41.18, 56.78, 41.18, 53.52], [41.18, 42.53, 50.65, 38.6, 60.15, 38.6],
        [76.97, 38.6, 87.66, 50.4, 87.66, 68.52], [87.66, 79.42, 83.17, 90.6, 78.51, 100.27],
        [73.93, 109.75, 67.4, 122.72, 67.4, 133.41], [67.4, 165.99, 104.8, 181.5, 128, 186.88],
        [151.2, 181.5, 188.6, 165.99, 188.6, 133.41], [188.6, 122.72, 182.07, 109.75, 177.49, 100.27],
        [172.83, 90.6, 168.34, 79.42, 168.34, 68.52], [168.34, 50.4, 179.03, 38.6, 195.85, 38.6],
        [205.35, 38.6, 214.82, 42.53, 214.82, 53.52], [214.82, 56.78, 213.83, 57.22, 213.67, 57.88],
        [209.16, 55.4, 206.64, 54.89, 202.83, 54.89], [192.24, 54.89, 185.69, 61.52, 185.69, 72.71],
        [185.69, 82.81, 191.39, 90.83, 196.8, 98.87], [205.34, 111.54, 212.82, 122.29, 212.82, 140.38],
        [212.82, 168.62, 187.26, 189.47, 162.36, 198.11], [149.12, 202.71, 136.72, 203.98, 128, 218.04],
    ]

    func path(in rect: CGRect) -> Path {
        func point(_ x: CGFloat, _ y: CGFloat) -> CGPoint { onMark(x, y, rect) }
        var path = Path()
        path.move(to: point(Self.start.0, Self.start.1))
        for c in Self.curves { path.addCurve(to: point(c[4], c[5]), control1: point(c[0], c[1]), control2: point(c[2], c[3])) }
        path.closeSubpath()
        return path
    }
}

/// A teammate's emoji on a disc of its colour, as on the page.
struct Avatar: View {
    let id: String
    let name: String
    let emoji: String
    var size: CGFloat = 28

    @Environment(\.widgetRenderingMode) private var mode
    @Environment(\.colorScheme) private var scheme

    var body: some View {
        let tint = Theme.teammate(id)
        ZStack {
            // Opaque underneath, for avatars that overlap. Not on a tinted home screen, where every opaque pixel gets
            // the same one colour and this would hide what is on top of it.
            if mode == .fullColor { Circle().fill(Theme.background) }
            Circle().fill(tint.opacity(scheme == .dark ? 0.28 : 0.2))
            Circle().strokeBorder(tint.opacity(0.45), lineWidth: 1)
            if let face {
                Text(face).font(.system(size: size * 0.56))
            } else {
                Text(name.prefix(1).uppercased()).font(.system(size: size * 0.42, weight: .semibold)).foregroundStyle(Theme.text)
            }
        }
        .frame(width: size, height: size)
        .accessibilityLabel(name)
    }

    /// The emoji, unless it can't be shown: a tinted home screen turns it into a blob, and an avatar may be something
    /// else than an emoji (a picture's address). Then the name's first letter stands in.
    private var face: String? {
        guard mode != .accented, !emoji.isEmpty, emoji.count <= 2, !emoji.unicodeScalars.contains(where: { $0.isASCII && $0.properties.isAlphabetic }) else { return nil }
        return emoji
    }
}

/// Several avatars, a little over each other. More than `limit` become "+n".
struct AvatarStack: View {
    struct Face: Identifiable {
        var id: String
        var name: String
        var emoji: String
    }

    let faces: [Face]
    var size: CGFloat = 28
    var limit = 4

    var body: some View {
        HStack(spacing: -size * 0.24) {
            ForEach(faces.prefix(faces.count > limit ? limit - 1 : limit)) { face in
                Avatar(id: face.id, name: face.name, emoji: face.emoji, size: size)
            }
            if faces.count > limit {
                Text("+\(faces.count - limit + 1)")
                    .font(.system(size: size * 0.38, weight: .semibold))
                    .foregroundStyle(Theme.muted)
                    .frame(width: size, height: size)
                    .plate(Theme.fill, in: Circle())
            }
        }
    }
}

/// A number in a pill, like the page's unread count.
struct CountPill: View {
    let count: Int
    var color: Color = Theme.primary
    var textColor: Color = Theme.onPrimary

    @Environment(\.widgetRenderingMode) private var mode

    var body: some View {
        // On a tinted home screen pill and number get the same colour, so the pill steps back there.
        let full = mode == .fullColor
        Text(count > 99 ? "99+" : "\(count)")
            .font(.caption2.weight(.bold))
            .monospacedDigit()
            .foregroundStyle(full ? textColor : Theme.text)
            .padding(.horizontal, 6)
            .frame(minWidth: 18, minHeight: 18)
            .background(full ? color : color.opacity(0.25), in: Capsule())
    }
}

/// The line on top of a widget: the lyre, what this is, a count, and at the end how old the answer is when that matters,
/// or else who it is about.
struct WidgetHeader: View {
    let title: String
    var count = 0
    var countColor: Color = Theme.primary
    var countTextColor: Color = Theme.onPrimary
    var note: String?
    var faces: [AvatarStack.Face] = []

    var body: some View {
        HStack(spacing: 6) {
            Mark(size: 15)
            Text(title)
                .font(.caption.weight(.semibold))
                .foregroundStyle(Theme.text)
                .lineLimit(1)
            if count > 0 { CountPill(count: count, color: countColor, textColor: countTextColor) }
            Spacer(minLength: 4)
            if let note {
                AgeNote(text: note)
            } else if !faces.isEmpty {
                AvatarStack(faces: faces, size: 20, limit: 5)
            }
        }
    }
}

/// "12 min ago", when the Mac doesn't answer or the last refresh is a while back.
struct AgeNote: View {
    let text: String

    var body: some View {
        Label(text, systemImage: "clock.arrow.circlepath")
            .labelStyle(TightLabel())
            .font(.caption2)
            .foregroundStyle(Theme.muted)
            .lineLimit(1)
    }
}

/// An icon and a word with less air between them than usual.
struct TightLabel: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 3) {
            configuration.icon
            configuration.title
        }
    }
}

/// A filled shape under text. A tinted home screen gives the shape and the text the same colour, so there it is only
/// faint: at full strength it would swallow what stands on it.
private struct Plate<Outline: Shape>: ViewModifier {
    let color: Color
    let outline: Outline

    @Environment(\.widgetRenderingMode) private var mode

    func body(content: Content) -> some View {
        content.background(mode == .fullColor ? color : color.opacity(0.15), in: outline)
    }
}

extension View {
    func plate(_ color: Color, in outline: some Shape) -> some View {
        modifier(Plate(color: color, outline: outline))
    }

    /// Text a person or a teammate wrote runs from the side its own language starts at, whatever the phone's is: a
    /// Hebrew message reads from the right on an English phone, as on the page.
    func written(_ text: String) -> some View {
        multilineTextAlignment(.leading)
            .frame(maxWidth: .infinity, alignment: .leading)
            .environment(\.layoutDirection, startsRightToLeft(text) ? .rightToLeft : .leftToRight)
    }
}

/// Whether the first letter belongs to a right-to-left script (Hebrew, Arabic and their neighbours).
func startsRightToLeft(_ text: String) -> Bool {
    for scalar in text.unicodeScalars where scalar.properties.isAlphabetic {
        switch scalar.value {
        case 0x0590...0x08FF, 0xFB1D...0xFDFF, 0xFE70...0xFEFF: return true
        default: return false
        }
    }
    return false
}
