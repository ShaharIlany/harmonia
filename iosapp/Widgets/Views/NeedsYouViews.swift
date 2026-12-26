import HarmoniaKit
import SwiftUI
import WidgetKit

enum NeedsYouSize { case small, medium, circular, rectangular, inline }

/// The "Needs you" widget: what waits on the user. `answer` makes the Allow and Deny buttons, so that these views know
/// nothing of the intent behind them.
struct NeedsYouWidgetView<Answer: View>: View {
    let content: WidgetContent<Summary>
    let now: Date
    let size: NeedsYouSize
    @ViewBuilder let answer: (Summary.Waiting, Bool) -> Answer

    var body: some View {
        switch size {
        case .small, .medium: home
        case .circular: NeedsYouCircular(content: content)
        case .rectangular: NeedsYouRectangular(content: content, now: now)
        case .inline: NeedsYouInline(content: content)
        }
    }

    @ViewBuilder private var home: some View {
        switch content {
        case .unpaired: ProblemView.unpaired()
        case .unreachable(let mac): ProblemView.unreachable(mac: mac)
        case .channelGone: ProblemView.channelGone()
        case .ready(let summary, let freshness):
            let waiting = summary.waiting.blockingFirst
            let note = freshness.note(at: now)
            if waiting.isEmpty {
                NothingWaiting(note: note)
            } else if size == .small {
                NeedsYouSmall(waiting: waiting, note: note)
            } else if let first = waiting.first, first.canBeAnswered {
                NeedsYouRequest(item: first, count: waiting.count, note: note, now: now, answer: answer)
            } else {
                NeedsYouList(waiting: waiting, note: note, now: now)
            }
        }
    }
}

extension Summary.Waiting {
    /// Allow or Deny settles it. A question needs words, so it opens the channel.
    var canBeAnswered: Bool { kind == .permission || kind == .tools }

    /// The Mac shortens a long request itself, and marks that with "…".
    var isCut: Bool { text.hasSuffix("…") }

    var symbol: String {
        switch kind {
        case .permission: return "hand.raised.fill"
        case .tools: return "wrench.and.screwdriver.fill"
        case .question: return "questionmark.bubble.fill"
        case .other: return "bell.fill"
        }
    }
}

extension Array where Element == Summary.Waiting {
    /// Requests first, since a teammate stands still until they are answered; then the questions. Each in the order
    /// the Mac gave.
    var blockingFirst: [Summary.Waiting] { filter(\.canBeAnswered) + filter { !$0.canBeAnswered } }

    /// "Leo", "Leo and Emily", "Leo, Emily and 2 more".
    var names: String {
        var seen = Set<String>()
        let names = map(\.agent).filter { seen.insert($0).inserted }
        switch names.count {
        case 0: return ""
        case 1: return names[0]
        case 2: return "\(names[0]) and \(names[1])"
        default: return "\(names[0]), \(names[1]) and \(names.count - 2) more"
        }
    }
}

private struct NothingWaiting: View {
    let note: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .top) {
                Image(systemName: "checkmark.circle.fill")
                    .font(.system(size: 30))
                    .symbolRenderingMode(.hierarchical)
                    .foregroundStyle(Theme.success)
                Spacer()
                Mark(size: 16)
            }
            Spacer(minLength: 6)
            Text("All clear").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.text)
            Text(note.map { "As of \($0)" } ?? "Nothing waits on you").font(.caption).foregroundStyle(Theme.muted)
                .lineLimit(1).minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

private struct NeedsYouSmall: View {
    let waiting: [Summary.Waiting]
    let note: String?

    var body: some View {
        let first = waiting[0]
        VStack(alignment: .leading, spacing: 0) {
            HStack(alignment: .top) {
                Avatar(id: first.agentId, name: first.agent, emoji: first.avatar, size: 34)
                    .overlay(alignment: .bottomTrailing) { KindBadge(item: first) }
                Spacer(minLength: 4)
                Text("\(waiting.count)")
                    .font(.system(size: 34, weight: .semibold))
                    .monospacedDigit()
                    .foregroundStyle(Theme.warning)
                    .frame(height: 30)
                    .invalidatableContent()
            }
            Spacer(minLength: 6)
            Text(first.agent).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.text).lineLimit(1)
            Text(first.text)
                .font(.caption)
                .foregroundStyle(Theme.text)
                .lineLimit(2)
                .written(first.text)
                .privacySensitive()
            Text(note ?? first.channel)
                .font(.caption2)
                .foregroundStyle(Theme.muted)
                .lineLimit(1)
                .padding(.top, 2)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

/// What kind of thing waits, on the corner of the avatar.
private struct KindBadge: View {
    let item: Summary.Waiting

    @Environment(\.widgetRenderingMode) private var mode

    var body: some View {
        // Left out on a tinted home screen, where a filled disc would be a blob on the avatar.
        if mode == .fullColor {
            Image(systemName: item.symbol)
                .font(.system(size: 8, weight: .bold))
                .foregroundStyle(.white)
                .frame(width: 16, height: 16)
                .background(Theme.warning, in: Circle())
                .overlay(Circle().strokeBorder(Theme.background, lineWidth: 1.5))
                .offset(x: 4, y: 3)
        }
    }
}

/// A request with its two buttons.
private struct NeedsYouRequest<Answer: View>: View {
    let item: Summary.Waiting
    let count: Int
    let note: String?
    let now: Date
    let answer: (Summary.Waiting, Bool) -> Answer

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            WidgetHeader(title: "Needs you", count: count, countColor: Theme.warning, countTextColor: .black, note: note)
            // Allow only shows next to the whole request. When the text doesn't fit, or the Mac cut it, what is missing
            // could be what matters, so the button becomes a way to read it.
            ViewThatFits(in: .vertical) {
                if !item.isCut {
                    VStack(alignment: .leading, spacing: 8) {
                        request(whole: true)
                        HStack(spacing: 8) {
                            answer(item, false)
                            answer(item, true)
                        }
                    }
                }
                VStack(alignment: .leading, spacing: 8) {
                    request(whole: false)
                    HStack(spacing: 8) {
                        answer(item, false)
                        if let url = DeepLink.channel(item.channelId) {
                            Link(destination: url) { AnswerLabel(text: "Read it all", prominent: true) }
                        }
                    }
                }
            }
            .frame(maxHeight: .infinity, alignment: .bottom)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    @ViewBuilder private func request(whole: Bool) -> some View {
        let row = HStack(alignment: .top, spacing: 9) {
            Avatar(id: item.agentId, name: item.agent, emoji: item.avatar, size: 34)
                .overlay(alignment: .bottomTrailing) { KindBadge(item: item) }
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 4) {
                    Text(item.agent).font(.footnote.weight(.semibold)).foregroundStyle(Theme.text)
                    Text("\(item.channel) · \(Age.short(now.timeIntervalSince(item.date)))").font(.caption2).foregroundStyle(Theme.muted)
                }
                .lineLimit(1)
                Text(item.text)
                    .font(.footnote)
                    .foregroundStyle(Theme.text)
                    .lineLimit(whole ? nil : 2)
                    .truncationMode(.middle) // how a command starts and how it ends say the most about it
                    .fixedSize(horizontal: false, vertical: true)
                    .written(item.text)
                    .privacySensitive()
                    .invalidatableContent()
            }
        }
        if let url = DeepLink.channel(item.channelId) {
            Link(destination: url) { row }
        } else {
            row
        }
    }
}

/// The face of Allow, Deny and "Read it all".
struct AnswerLabel: View {
    let text: String
    let prominent: Bool

    @Environment(\.widgetRenderingMode) private var mode

    var body: some View {
        let full = mode == .fullColor
        Text(text)
            .font(.footnote.weight(.semibold))
            .lineLimit(1)
            .foregroundStyle(prominent && full ? Theme.onPrimary : Theme.text)
            .frame(maxWidth: .infinity, minHeight: 30)
            .background(prominent ? (full ? Theme.primary : Theme.primary.opacity(0.3)) : Theme.fill.opacity(full ? 1 : 0.15), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
    }
}

private struct NeedsYouList: View {
    let waiting: [Summary.Waiting]
    let note: String?
    let now: Date

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            WidgetHeader(title: "Needs you", count: waiting.count, countColor: Theme.warning, countTextColor: .black, note: note)
            ViewThatFits(in: .vertical) {
                if waiting.count == 1 { rows(1, lines: 4) }
                if waiting.count == 1 { rows(1, lines: 3) }
                if waiting.count >= 3 { rows(3, lines: 1) }
                if waiting.count == 2 { rows(2, lines: 2) }
                rows(2, lines: 1)
                rows(1, lines: 1)
            }
            .frame(maxHeight: .infinity, alignment: .top)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private func rows(_ count: Int, lines: Int) -> some View {
        VStack(alignment: .leading, spacing: 7) {
            ForEach(waiting.prefix(count)) { item in
                if let url = DeepLink.channel(item.channelId) {
                    Link(destination: url) { row(item, lines) }
                } else {
                    row(item, lines)
                }
            }
        }
    }

    private func row(_ item: Summary.Waiting, _ lines: Int) -> some View {
        HStack(alignment: .top, spacing: 9) {
            Avatar(id: item.agentId, name: item.agent, emoji: item.avatar, size: 30)
            VStack(alignment: .leading, spacing: 0) {
                HStack(spacing: 4) {
                    Text(item.agent).font(.footnote.weight(.semibold)).foregroundStyle(Theme.text)
                    Text("\(item.channel) · \(Age.short(now.timeIntervalSince(item.date)))").font(.caption2).foregroundStyle(Theme.muted)
                }
                .lineLimit(1)
                Text(item.text)
                    .font(.caption)
                    .foregroundStyle(Theme.text)
                    .lineLimit(lines)
                    .written(item.text)
                    .privacySensitive()
            }
        }
    }
}

// MARK: Lock Screen

private extension WidgetContent where Value == Summary {
    /// The Lock Screen has no room for reasons: nil when the number isn't known.
    var waiting: [Summary.Waiting]? {
        if case .ready(let summary, _) = self { return summary.waiting.blockingFirst }
        return nil
    }
}

private struct NeedsYouCircular: View {
    let content: WidgetContent<Summary>

    var body: some View {
        ZStack {
            AccessoryWidgetBackground()
            if let waiting = content.waiting {
                if waiting.isEmpty {
                    Image(systemName: "checkmark").font(.title2.weight(.semibold))
                } else {
                    VStack(spacing: -1) {
                        Image(systemName: waiting[0].symbol).font(.system(size: 13, weight: .semibold))
                        Text("\(waiting.count)").font(.system(size: 24, weight: .bold)).monospacedDigit().minimumScaleFactor(0.6)
                    }
                    .widgetAccentable()
                }
            } else {
                Image(systemName: "wifi.slash").font(.title3.weight(.medium))
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(content.waiting.map { $0.isEmpty ? "Harmonia: nothing waits on you" : "Harmonia: \($0.count) waiting on you" } ?? "Harmonia: no answer from your Mac")
    }
}

private struct NeedsYouRectangular: View {
    let content: WidgetContent<Summary>
    let now: Date

    var body: some View {
        VStack(alignment: .leading, spacing: 1) {
            switch content {
            case .unpaired, .channelGone:
                Text("Harmonia").font(.headline).widgetAccentable()
                Text("Tap to pair with your Mac").font(.caption)
            case .unreachable(let mac):
                Text("Harmonia").font(.headline).widgetAccentable()
                Text("\(mac) doesn't answer").font(.caption).lineLimit(2)
            case .ready(let summary, let freshness):
                let waiting = summary.waiting.blockingFirst
                if let first = waiting.first {
                    Label(waiting.count == 1 ? "\(first.agent) needs you" : "\(waiting.count) need you", systemImage: first.symbol)
                        .labelStyle(TightLabel())
                        .font(.headline)
                        .lineLimit(1)
                        .widgetAccentable()
                    Text(waiting.count == 1 ? first.text : "\(first.agent): \(first.text)")
                        .font(.caption)
                        .lineLimit(2)
                        .written(first.text)
                        .privacySensitive()
                } else {
                    Label("All clear", systemImage: "checkmark").labelStyle(TightLabel()).font(.headline).widgetAccentable()
                    Text(quiet(summary, freshness)).font(.caption).lineLimit(2)
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }

    private func quiet(_ summary: Summary, _ freshness: Freshness) -> String {
        if let note = freshness.note(at: now) { return "As of \(note)" }
        switch Set(summary.working.map(\.agentId)).count {
        case 0: return "Nobody is working"
        case 1: return "\(summary.working[0].agent) is working"
        case let count: return "\(count) teammates are working"
        }
    }
}

private struct NeedsYouInline: View {
    let content: WidgetContent<Summary>

    var body: some View {
        switch content {
        case .unpaired, .channelGone: Label("Pair with your Mac", systemImage: "iphone")
        case .unreachable: Label("No answer from your Mac", systemImage: "wifi.slash")
        case .ready(let summary, _):
            let waiting = summary.waiting.blockingFirst
            if waiting.isEmpty {
                Label("Nothing waits on you", systemImage: "checkmark")
            } else {
                Label(waiting.count == 1 ? "\(waiting[0].agent) needs you" : "\(waiting.count) need you: \(waiting.names)", systemImage: waiting[0].symbol)
            }
        }
    }
}
