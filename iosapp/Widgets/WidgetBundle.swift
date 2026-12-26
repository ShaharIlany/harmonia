import AppIntents
import HarmoniaKit
import SwiftUI
import WidgetKit

@main
struct HarmoniaWidgetBundle: WidgetBundle {
    var body: some Widget {
        TeamWidget()
        NeedsYouWidget()
        ChannelWidget()
    }
}

struct TeamWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "team", provider: SummaryProvider(relevant: { $0.working.count })) { entry in
            TeamEntryView(entry: entry)
                .containerBackground(Theme.background, for: .widget)
        }
        .configurationDisplayName("Team")
        .description("Who is working right now, and on what.")
        .supportedFamilies([.systemSmall, .systemMedium])
    }
}

struct NeedsYouWidget: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "needs-you", provider: SummaryProvider(relevant: { $0.waiting.count * 2 })) { entry in
            NeedsYouEntryView(entry: entry)
                .containerBackground(Theme.background, for: .widget)
        }
        .configurationDisplayName("Needs you")
        .description("Requests and questions that wait on you. Allow or deny from the medium size.")
        .supportedFamilies([.systemSmall, .systemMedium, .accessoryCircular, .accessoryRectangular, .accessoryInline])
    }
}

struct ChannelWidget: Widget {
    var body: some WidgetConfiguration {
        AppIntentConfiguration(kind: "channel", intent: ChannelIntent.self, provider: ChannelProvider()) { entry in
            ChannelEntryView(entry: entry)
                .containerBackground(Theme.background, for: .widget)
        }
        .configurationDisplayName("Channel")
        .description("The latest messages of one channel. Without a pick, the one that was active last.")
        .supportedFamilies([.systemMedium, .systemLarge])
    }
}

// What connects an entry to the views in Views/: the widget's size, where a tap goes, and the answer buttons.

private struct TeamEntryView: View {
    let entry: SummaryEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        TeamWidgetView(content: entry.content, now: entry.date, size: family == .systemSmall ? .small : .medium)
            .widgetURL(target)
    }

    /// The small widget is one tap target: the job it shows. The medium one links row by row, and this is the rest.
    private var target: URL? {
        guard case .ready(let summary, let freshness) = entry.content, let first = TeamState(summary, freshness, entry.date).busy.first else { return nil }
        return DeepLink.channel(first.channelId)
    }
}

private struct NeedsYouEntryView: View {
    let entry: SummaryEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        NeedsYouWidgetView(content: entry.content, now: entry.date, size: size) { item, allow in
            Button(intent: AnswerRequestIntent(item: item, allow: allow)) {
                AnswerLabel(text: allow ? "Allow" : "Deny", prominent: allow)
            }
            .buttonStyle(.plain)
        }
        .widgetURL(target)
    }

    private var size: NeedsYouSize {
        switch family {
        case .systemSmall: return .small
        case .accessoryCircular: return .circular
        case .accessoryRectangular: return .rectangular
        case .accessoryInline: return .inline
        default: return .medium
        }
    }

    private var target: URL? {
        guard case .ready(let summary, _) = entry.content, let first = summary.waiting.blockingFirst.first else { return nil }
        return DeepLink.channel(first.channelId)
    }
}

private struct ChannelEntryView: View {
    let entry: ChannelEntry
    @Environment(\.widgetFamily) private var family

    var body: some View {
        ChannelWidgetView(content: entry.content, now: entry.date, size: family == .systemLarge ? .large : .medium)
            .widgetURL(target)
    }

    private var target: URL? {
        guard case .ready(let channel, _) = entry.content else { return nil }
        return DeepLink.channel(channel.id)
    }
}
