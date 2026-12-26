import HarmoniaKit
import WidgetKit

/// When a widget asks the Mac again, and what it shows until then.
enum Refresh {
    static let every: TimeInterval = 15 * 60

    /// The same answer at later moments, so that "2 min" and "12 min ago" stay true without a refresh. iOS may take
    /// its time with the next one, so they reach well past it.
    static func moments(from now: Date) -> [Date] {
        [0, 5, 10, 15, 20, 30, 45, 60, 120, 240, 480].map { now.addingTimeInterval($0 * 60) }
    }
}

struct SummaryEntry: TimelineEntry {
    let date: Date
    let content: WidgetContent<Summary>
    var relevance: TimelineEntryRelevance?
}

/// Feeds the Team and the Needs you widgets.
struct SummaryProvider: TimelineProvider {
    /// How much there is to see, which a Smart Stack uses to pick what comes on top.
    let relevant: (Summary) -> Int

    func placeholder(in context: Context) -> SummaryEntry { sample() }

    func getSnapshot(in context: Context, completion: @escaping (SummaryEntry) -> Void) {
        // The gallery wants its preview at once, so it shows made-up data and doesn't wait for the Mac.
        if context.isPreview { return completion(sample()) }
        Task { completion(entry(await Loader.shared.summary(), at: Date())) }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<SummaryEntry>) -> Void) {
        Task {
            let content = await Loader.shared.summary()
            let now = Date()
            completion(Timeline(entries: Refresh.moments(from: now).map { entry(content, at: $0) }, policy: .after(now.addingTimeInterval(Refresh.every))))
        }
    }

    private func entry(_ content: WidgetContent<Summary>, at date: Date) -> SummaryEntry {
        var score = 0
        if case .ready(let summary, _) = content { score = relevant(summary) }
        return SummaryEntry(date: date, content: content, relevance: TimelineEntryRelevance(score: Float(score)))
    }

    private func sample() -> SummaryEntry {
        let now = Date()
        return SummaryEntry(date: now, content: .ready(Samples.summary(now), Freshness(fetchedAt: now, reachable: true)))
    }
}

struct ChannelEntry: TimelineEntry {
    let date: Date
    let content: WidgetContent<ChannelSnapshot>
}

/// Feeds the Channel widget.
struct ChannelProvider: AppIntentTimelineProvider {
    func placeholder(in context: Context) -> ChannelEntry { sample() }

    func snapshot(for configuration: ChannelIntent, in context: Context) async -> ChannelEntry {
        if context.isPreview { return sample() }
        let content = await Loader.shared.channel(configuration.channel?.id)
        return ChannelEntry(date: Date(), content: content)
    }

    func timeline(for configuration: ChannelIntent, in context: Context) async -> Timeline<ChannelEntry> {
        let content = await Loader.shared.channel(configuration.channel?.id)
        let now = Date()
        return Timeline(entries: Refresh.moments(from: now).map { ChannelEntry(date: $0, content: content) }, policy: .after(now.addingTimeInterval(Refresh.every)))
    }

    private func sample() -> ChannelEntry {
        let now = Date()
        return ChannelEntry(date: now, content: .ready(Samples.channel(now), Freshness(fetchedAt: now, reachable: true)))
    }
}
