import Foundation
import HarmoniaKit

/// Gets what the widgets show from the Mac, and falls back to the last good answer when it doesn't answer.
actor Loader {
    static let shared = Loader()

    private var running: Task<WidgetContent<Summary>, Never>?

    /// The summary. iOS refreshes all widgets of an app at about the same moment, so whoever asks while a request is
    /// under way gets that one's answer.
    func summary() async -> WidgetContent<Summary> {
        if let running { return await running.value }
        let task = Task { await Self.fetchSummary() }
        running = task
        let content = await task.value
        running = nil
        return content
    }

    /// The newest messages of a channel; without a pick, of the channel that was active last.
    func channel(_ picked: String?) async -> WidgetContent<ChannelSnapshot> {
        switch await summary() {
        case .unpaired: return .unpaired
        case .unreachable(let mac): return .unreachable(mac: mac)
        case .channelGone: return .channelGone
        case .ready(let summary, let freshness):
            guard let id = picked ?? summary.channels.first?.id else {
                return .ready(ChannelSnapshot(id: "", label: "Harmonia", unread: 0, messages: []), freshness)
            }
            let known = summary.channels.first { $0.id == id }
            // A Mac that just didn't answer won't answer this either, and a widget's time is short.
            if freshness.reachable, let link = LinkStore.load() {
                do {
                    let answer = try await MacRoute(link: link).ask { try await $0.messages(channel: id, limit: 12) }
                    if Self.isStill(link) { WidgetCache.shared.save(answer) }
                    return .ready(Self.snapshot(answer, unread: known?.unread ?? 0), Freshness(fetchedAt: Date(), reachable: true))
                } catch let error as HarmoniaError where error.isUnpaired {
                    return .unpaired
                } catch let error as HarmoniaError where error.status == 404 {
                    return .channelGone
                } catch {}
            }
            if let kept = WidgetCache.shared.messages(channel: id) {
                return .ready(Self.snapshot(kept.value, unread: known?.unread ?? 0), Freshness(fetchedAt: kept.savedAt, reachable: false))
            }
            // Never opened in a widget before, but the summary holds each channel's last message.
            if let known, let last = known.last {
                let message = ChannelMessages.Message(id: "last", author: last.author, authorName: last.authorName, avatar: last.avatar, kind: last.kind, text: last.text, ts: last.ts)
                return .ready(ChannelSnapshot(id: id, label: known.label, unread: known.unread, messages: [message]), Freshness(fetchedAt: freshness.fetchedAt, reachable: false))
            }
            return .unreachable(mac: summary.server.name)
        }
    }

    private static func snapshot(_ answer: ChannelMessages, unread: Int) -> ChannelSnapshot {
        ChannelSnapshot(id: answer.channel.id, label: answer.channel.label, unread: unread, messages: answer.messages.filter { !$0.text.isEmpty })
    }

    private static func fetchSummary() async -> WidgetContent<Summary> {
        guard let link = LinkStore.load() else {
            // Paired, but the phone was restarted and not unlocked since, so the token can't be read yet.
            return LinkStore.isPaired ? kept(mac: "Your Mac") : .unpaired
        }
        do {
            let summary = try await MacRoute(link: link).ask { try await $0.summary() }
            if isStill(link) { WidgetCache.shared.save(summary) }
            return .ready(summary, Freshness(fetchedAt: Date(), reachable: true))
        } catch let error as HarmoniaError where error.isUnpaired {
            // Removed on the Mac: this phone isn't meant to see the team's messages any more, the kept ones included.
            WidgetCache.shared.clear()
            return .unpaired
        } catch {
            return kept(mac: link.serverName)
        }
    }

    private static func kept(mac: String) -> WidgetContent<Summary> {
        guard let kept = WidgetCache.shared.summary() else { return .unreachable(mac: mac) }
        return .ready(kept.value, Freshness(fetchedAt: kept.savedAt, reachable: false))
    }

    /// The phone may have been unpaired while the Mac was answering; then nothing may be kept.
    private static func isStill(_ link: ServerLink) -> Bool {
        LinkStore.load()?.deviceId == link.deviceId
    }
}
