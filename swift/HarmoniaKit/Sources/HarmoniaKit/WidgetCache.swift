import Foundation

/// An answer from the Mac and when it came.
public struct Cached<Value: Codable>: Codable {
    public var value: Value
    public var savedAt: Date

    public init(value: Value, savedAt: Date) {
        self.value = value
        self.savedAt = savedAt
    }
}

/// The last good answers from the Mac, kept in the app group. A widget that can't reach the Mac shows these with their
/// age instead of an error, and the app can put its own fresh answer here before it reloads the widgets.
public struct WidgetCache {
    /// The one the app and the widgets share.
    public static var shared: WidgetCache { WidgetCache(defaults: UserDefaults(suiteName: LinkStore.appGroup) ?? .standard) }

    var defaults: UserDefaults

    private static let summaryKey = "harmonia.cache.summary"
    private static let messagesKey = "harmonia.cache.messages."

    public func save(_ summary: Summary, at date: Date = Date()) {
        write(summary, Self.summaryKey, date)
    }

    public func summary() -> Cached<Summary>? {
        read(Self.summaryKey)
    }

    public func save(_ messages: ChannelMessages, at date: Date = Date()) {
        write(messages, Self.messagesKey + messages.channel.id, date)
    }

    public func messages(channel: String) -> Cached<ChannelMessages>? {
        read(Self.messagesKey + channel)
    }

    /// Takes an answered request off the kept list, so a widget doesn't offer it again before the next refresh.
    public func forgetWaiting(_ messageId: String) {
        guard var kept = summary(), kept.value.waiting.contains(where: { $0.id == messageId }) else { return }
        kept.value.waiting.removeAll { $0.id == messageId }
        write(kept.value, Self.summaryKey, kept.savedAt)
    }

    /// Forgets everything, at unpairing.
    public func clear() {
        for key in defaults.dictionaryRepresentation().keys where key == Self.summaryKey || key.hasPrefix(Self.messagesKey) {
            defaults.removeObject(forKey: key)
        }
    }

    private func write<Value: Codable>(_ value: Value, _ key: String, _ date: Date) {
        guard let data = try? JSONEncoder().encode(Cached(value: value, savedAt: date)) else { return }
        defaults.set(data, forKey: key)
    }

    private func read<Value: Codable>(_ key: String) -> Cached<Value>? {
        guard let data = defaults.data(forKey: key) else { return nil }
        return try? JSONDecoder().decode(Cached<Value>.self, from: data)
    }
}
