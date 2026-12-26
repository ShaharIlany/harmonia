import AppIntents
import HarmoniaKit
import WidgetKit

/// The Channel widget's one setting.
struct ChannelIntent: WidgetConfigurationIntent {
    static var title: LocalizedStringResource = "Channel"
    static var description = IntentDescription("Shows the latest messages of a channel.")

    /// Empty: the channel that was active last.
    @Parameter(title: "Channel")
    var channel: ChannelEntity?

    init() {}
}

struct ChannelEntity: AppEntity {
    static var typeDisplayRepresentation: TypeDisplayRepresentation = "Channel"
    static var defaultQuery = ChannelQuery()

    let id: String
    let label: String

    var displayRepresentation: DisplayRepresentation { DisplayRepresentation(title: "\(label)") }
}

struct ChannelQuery: EntityQuery {
    /// A picked channel stays picked, even when it left the summary's list or the Mac doesn't answer: a missing one
    /// would make the widget quietly show another channel.
    func entities(for identifiers: [String]) async throws -> [ChannelEntity] {
        let kept = WidgetCache.shared.summary()?.value.channels ?? []
        return identifiers.map { id in
            let label = kept.first { $0.id == id }?.label ?? WidgetCache.shared.messages(channel: id)?.value.channel.label
            return ChannelEntity(id: id, label: label ?? "Channel")
        }
    }

    func suggestedEntities() async throws -> [ChannelEntity] {
        guard case .ready(let summary, _) = await Loader.shared.summary() else { return [] }
        return summary.channels.map { ChannelEntity(id: $0.id, label: $0.label) }
    }
}

/// Allow or Deny in the Needs you widget.
struct AnswerRequestIntent: AppIntent {
    static var title: LocalizedStringResource = "Answer a request"
    static var description = IntentDescription("Allows or denies what a teammate asks for.")
    static var isDiscoverable: Bool = false
    /// An answer lets a teammate do something on the Mac, so a locked phone asks who is holding it first.
    static var authenticationPolicy: IntentAuthenticationPolicy = .requiresAuthentication

    @Parameter(title: "Channel")
    var channelId: String
    @Parameter(title: "Message")
    var messageId: String
    @Parameter(title: "A request for tools")
    var tools: Bool
    @Parameter(title: "Allow")
    var allow: Bool

    init() {}

    init(item: Summary.Waiting, allow: Bool) {
        channelId = item.channelId
        messageId = item.id
        tools = item.kind == .tools
        self.allow = allow
    }

    func perform() async throws -> some IntentResult {
        guard let link = LinkStore.load() else { return .result() }
        do {
            try await MacRoute(link: link).ask { mac in
                if tools {
                    try await mac.answerTools(channel: channelId, messageId: messageId, allow: allow)
                } else {
                    try await mac.answerPermission(channel: channelId, messageId: messageId, allow: allow)
                }
            }
            WidgetCache.shared.forgetWaiting(messageId)
        } catch let error as HarmoniaError where error.status == 404 || error.status == 409 {
            // Answered on the Mac in the meantime, or its channel is gone: it doesn't wait any more.
            WidgetCache.shared.forgetWaiting(messageId)
        } catch {
            // The Mac doesn't answer. The request stays in the widget, which says how old its answer is.
        }
        WidgetCenter.shared.reloadAllTimelines()
        return .result()
    }
}
