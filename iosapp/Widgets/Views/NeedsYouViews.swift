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
                NeedsYouSmall(waiting: waiting, note: note, now: now)
            } else if waiting[0].canBeAnswered || waiting.count == 1 {
                NeedsYouCard(waiting: waiting, note: note, now: now, answer: answer)
            } else {
                NeedsYouList(waiting: waiting, note: note, now: now)
            }
        }
    }
}

extension Summary.Waiting {
    /// Allow or Deny settles it. A question needs words, so it opens the channel.
    var canBeAnswered: Bool { kind == .permission || kind == .tools }

    /// Whether the text is all there is to it. The Mac shortens a long request itself, and marks that with "…". And a
    /// command with invisible characters (one that reverses what follows it, say) may not be what it looks like.
    var isWhole: Bool {
        if text.hasSuffix("…") { return false }
        return kind != .permission || !text.unicodeScalars.contains { $0.properties.generalCategory == .format || $0.properties.generalCategory == .control }
    }

    /// "#launch · 2 min". A direct chat is called what its teammate is called, which stands next to this already.
    func place(at now: Date) -> String {
        let age = Age.short(now.timeIntervalSince(date))
        return channel.isEmpty || channel == agent ? age : "\(channel) · \(age)"
    }

    /// "wants to use Bash: bun test" in its two parts, for a permission.
    var command: (action: String, detail: String)? {
        guard kind == .permission, let colon = text.range(of: ": ") else { return nil }
        let detail = String(text[colon.upperBound...])
        return detail.isEmpty ? nil : (String(text[..<colon.lowerBound]), detail)
    }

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

    /// Each teammate once.
    var faces: [AvatarStack.Face] {
        var seen = Set<String>()
        return filter { seen.insert($0.agentId).inserted }.map { .init(id: $0.agentId, name: $0.agent, emoji: $0.avatar) }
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
    let now: Date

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
            Text(note ?? first.place(at: now))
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

/// The first thing that waits, with its buttons: Allow and Deny for a request, Reply for a question. Who else waits is
/// at the top, away from the buttons, so that it's clear what those answer.
private struct NeedsYouCard<Answer: View>: View {
    let waiting: [Summary.Waiting]
    let note: String?
    let now: Date
    let answer: (Summary.Waiting, Bool) -> Answer

    private var item: Summary.Waiting { waiting[0] }

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            WidgetHeader(
                title: "Needs you", count: waiting.count, countColor: Theme.warning, countTextColor: .black, note: note,
                faces: Array(waiting.dropFirst()).faces.filter { $0.id != item.agentId })
            // Allow only shows next to the whole request. When the text doesn't fit, or the Mac cut it, what is missing
            // could be what matters, so the button becomes a way to read it.
            ViewThatFits(in: .vertical) {
                if item.isWhole {
                    if let command = item.command { card(whole: true, boxed(command.action, command.detail)) }
                    card(whole: true, inline(whole: true))
                }
                card(whole: false, inline(whole: false))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private func card(whole: Bool, _ request: some View) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            if let url = DeepLink.channel(item.channelId) {
                Link(destination: url) { request }
            } else {
                request
            }
            Spacer(minLength: 8)
            HStack(spacing: 8) {
                if item.canBeAnswered { answer(item, false) }
                if item.canBeAnswered && whole {
                    answer(item, true)
                } else if let url = DeepLink.channel(item.channelId) {
                    Link(destination: url) { AnswerLabel(text: item.canBeAnswered ? "Read it all" : "Reply", prominent: true) }
                }
            }
        }
    }

    /// The command in a box of its own, as on the Mac's card.
    private func boxed(_ action: String, _ detail: String) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(spacing: 8) {
                Avatar(id: item.agentId, name: item.agent, emoji: item.avatar, size: 24)
                Text("\(Text(item.agent).fontWeight(.semibold)) \(action)")
                    .font(.footnote).foregroundStyle(Theme.text).lineLimit(1)
                Spacer(minLength: 4)
                Text(item.place(at: now)).font(.caption2).foregroundStyle(Theme.muted).lineLimit(1).layoutPriority(1)
            }
            Text(detail)
                .font(.caption.monospaced())
                .foregroundStyle(Theme.text)
                .multilineTextAlignment(.leading) // a link centres its text
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
                .privacySensitive()
                .invalidatableContent()
                .padding(.horizontal, 9)
                .padding(.vertical, 5)
                .plate(Theme.fill, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        }
    }

    private func inline(whole: Bool) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Avatar(id: item.agentId, name: item.agent, emoji: item.avatar, size: 34)
                .overlay(alignment: .bottomTrailing) { KindBadge(item: item) }
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 5) {
                    Text(item.agent).font(.footnote.weight(.semibold)).foregroundStyle(Theme.text)
                    Text(item.place(at: now)).font(.caption2).foregroundStyle(Theme.muted)
                }
                .lineLimit(1)
                Text(item.text)
                    .font(.footnote)
                    .foregroundStyle(Theme.text)
                    .lineLimit(whole ? nil : 2)
                    // How a command starts and how it ends say the most about it; a question is read from its start.
                    .truncationMode(item.canBeAnswered ? .middle : .tail)
                    .fixedSize(horizontal: false, vertical: true)
                    .written(item.text)
                    .privacySensitive()
                    .invalidatableContent()
            }
        }
    }
}

/// The face of Allow, Deny, "Read it all" and Reply.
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
                    Text(item.place(at: now)).font(.caption2).foregroundStyle(Theme.muted)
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
                    Label(waiting.count == 1 ? "\(first.agent) needs you" : "\(waiting.count) waiting for you", systemImage: first.symbol)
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
                Label(waiting.count == 1 ? "\(waiting[0].agent) needs you" : "\(waiting.count) waiting for you", systemImage: waiting[0].symbol)
            }
        }
    }
}
