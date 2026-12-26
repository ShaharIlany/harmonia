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

    /// As much of the end of the conversation as fits, the newest at the bottom, as in the chat. A phone's size and its
    /// text size decide how much that is, so SwiftUI measures from much to little. The newest message gets the most
    /// lines; the ones before it are there for what it's about.
    private func feed(_ messages: [ChannelMessages.Message]) -> some View {
        func rows(_ count: Int, _ newest: Int, _ others: Int) -> MessageRows {
            MessageRows(messages: Array(messages.suffix(count)), newest: newest, others: others, now: now)
        }
        return ViewThatFits(in: .vertical) {
            if size == .large {
                rows(9, 4, 2)
                rows(8, 4, 3)
                rows(8, 4, 2)
                rows(7, 4, 3)
                rows(7, 4, 2)
                rows(6, 4, 3)
                rows(6, 4, 2)
                rows(5, 4, 2)
                rows(4, 4, 2)
            }
            rows(3, 2, 2)
            rows(3, 2, 1)
            rows(2, 3, 2)
            rows(2, 2, 1)
            rows(2, 1, 1)
            rows(1, 2, 1)
            rows(1, 1, 1)
        }
        .frame(maxHeight: .infinity, alignment: .top)
    }
}

private struct MessageRows: View {
    let messages: [ChannelMessages.Message]
    /// How many lines the last message may have, and how many each of the others.
    let newest: Int
    let others: Int
    let now: Date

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
                            .lineLimit(index == messages.count - 1 ? newest : others)
                            .written(message.text)
                            .privacySensitive()
                    }
                }
                .padding(.top, index == 0 ? 0 : follows ? 3 : 8)
            }
        }
    }
}
