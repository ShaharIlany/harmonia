import Foundation
import HarmoniaKit

/// What a widget has to show.
enum WidgetContent<Value: Sendable>: Sendable {
    /// Not paired yet, or the Mac doesn't know this phone any more.
    case unpaired
    /// The Mac doesn't answer and nothing is kept from an earlier time.
    case unreachable(mac: String)
    /// The channel someone picked isn't on the Mac any more.
    case channelGone
    case ready(Value, Freshness)
}

/// How old an answer is, and whether the Mac still answered at the last try.
struct Freshness: Sendable {
    var fetchedAt: Date
    var reachable: Bool

    /// Nil while the answer is fresh. iOS decides when a widget may refresh, so even with a Mac that answers, half an
    /// hour can pass; from then on the widget says so.
    func note(at now: Date) -> String? {
        let age = now.timeIntervalSince(fetchedAt)
        if reachable && age < 30 * 60 { return nil }
        return Age.text(age)
    }
}

enum Age {
    /// "just now", "12 min ago", "3 h ago", "2 d ago".
    static func text(_ seconds: TimeInterval) -> String {
        let short = Age.short(seconds)
        return short == "now" ? "just now" : "\(short) ago"
    }

    /// "now", "12 min", "3 h", "2 d".
    static func short(_ seconds: TimeInterval) -> String {
        let minutes = Int(max(0, seconds) / 60)
        if minutes < 1 { return "now" }
        if minutes < 60 { return "\(minutes) min" }
        if minutes < 24 * 60 { return "\(minutes / 60) h" }
        return "\(minutes / (24 * 60)) d"
    }
}

/// One channel, for the Channel widget.
struct ChannelSnapshot: Sendable {
    var id: String
    var label: String
    var unread: Int
    /// Oldest first.
    var messages: [ChannelMessages.Message]
}

enum DeepLink {
    /// `harmonia://channel/<id>`: the app opens that channel.
    static func channel(_ id: String) -> URL? {
        guard !id.isEmpty, let escaped = id.addingPercentEncoding(withAllowedCharacters: .alphanumerics.union(CharacterSet(charactersIn: "-_.~"))) else { return nil }
        return URL(string: "harmonia://channel/\(escaped)")
    }
}
