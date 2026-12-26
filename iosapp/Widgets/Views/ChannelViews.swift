import HarmoniaKit
import SwiftUI

/// The "Channel" widget: the newest messages of one channel.
struct ChannelWidgetView: View {
    enum Size { case medium, large }

    let content: WidgetContent<ChannelSnapshot>
    let now: Date
    let size: Size

    var body: some View {
        switch content {
        case .unpaired: ProblemView.unpaired()
        case .unreachable(let mac): ProblemView.unreachable(mac: mac)
        case .channelGone: ProblemView.channelGone()
        case .ready(let channel, let freshness):
            VStack(alignment: .leading, spacing: size == .large ? 10 : 7) {
                WidgetHeader(title: channel.label, count: channel.unread, note: freshness.note(at: now))
                if channel.messages.isEmpty {
                    Text("No messages yet.")
                        .font(.footnote)
                        .foregroundStyle(Theme.muted)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    feed(channel.messages)
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }

    /// The newest messages that fit, the newest at the bottom, as in the chat. A phone's size and its text size decide
    /// how many that is, so SwiftUI measures from many to few.
    private func feed(_ messages: [ChannelMessages.Message]) -> some View {
        let lines = size == .large ? 3 : 2
        return ViewThatFits(in: .vertical) {
            if size == .large {
                MessageRows(messages: messages.suffix(9), lines: lines, now: now)
                MessageRows(messages: messages.suffix(8), lines: lines, now: now)
                MessageRows(messages: messages.suffix(7), lines: lines, now: now)
                MessageRows(messages: messages.suffix(6), lines: lines, now: now)
                MessageRows(messages: messages.suffix(5), lines: lines, now: now)
                MessageRows(messages: messages.suffix(4), lines: lines, now: now)
            }
            MessageRows(messages: messages.suffix(3), lines: lines, now: now)
            MessageRows(messages: messages.suffix(2), lines: lines, now: now)
            MessageRows(messages: messages.suffix(2), lines: 1, now: now)
            MessageRows(messages: messages.suffix(1), lines: lines, now: now)
            MessageRows(messages: messages.suffix(1), lines: 1, now: now)
        }
        .frame(maxHeight: .infinity, alignment: size == .large ? .bottom : .top)
    }
}

private struct MessageRows: View {
    let messages: [ChannelMessages.Message]
    let lines: Int
    let now: Date

    init(messages: ArraySlice<ChannelMessages.Message>, lines: Int, now: Date) {
        self.messages = Array(messages)
        self.lines = lines
        self.now = now
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(messages.enumerated()), id: \.element.id) { index, message in
                // The next message of the same person goes under the first, without the face and the name again.
                // The name counts too: an app that posts for the user has the user's id and a name of its own.
                let follows = index > 0 && messages[index - 1].author == message.author && messages[index - 1].authorName == message.authorName
                HStack(alignment: .top, spacing: 9) {
                    if follows {
                        Color.clear.frame(width: 26, height: 1)
                    } else {
                        Avatar(id: message.author, name: message.authorName, emoji: message.avatar, size: 26)
                    }
                    VStack(alignment: .leading, spacing: 0) {
                        if !follows {
                            HStack(spacing: 5) {
                                Text(message.authorName).font(.caption.weight(.semibold)).foregroundStyle(Theme.text)
                                Text(Age.short(now.timeIntervalSince(message.date))).font(.caption2).foregroundStyle(Theme.muted)
                            }
                            .lineLimit(1)
                        }
                        Text(message.text)
                            .font(.footnote)
                            // What someone did ("started job j3") steps back behind what someone said.
                            .foregroundStyle(message.kind == "text" ? Theme.text : Theme.muted)
                            .lineLimit(lines)
                            .written(message.text)
                            .privacySensitive()
                    }
                }
                .padding(.top, index == 0 ? 0 : follows ? 3 : 8)
            }
        }
    }
}
