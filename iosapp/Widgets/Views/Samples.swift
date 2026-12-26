import Foundation
import HarmoniaKit

/// Made-up team life: what the widget gallery and the placeholders show, and what the pictures from CI are made of.
enum Samples {
    static let team: [Summary.Member] = [
        .init(id: "dali", name: "Dali", avatar: "🧙🏻‍♂️", role: "Customer success", status: .idle),
        .init(id: "leo", name: "Leo", avatar: "👨🏻‍🎨", role: "Architecture", status: .waiting),
        .init(id: "elliot", name: "Elliot", avatar: "🧑🏻‍💻", role: "Code", status: .working),
        .init(id: "sherlock", name: "Sherlock", avatar: "🕵🏻‍♂️", role: "Code review", status: .working),
        .init(id: "murphy", name: "Murphy", avatar: "👨🏻‍🔬", role: "QA", status: .idle),
        .init(id: "emily", name: "Emily", avatar: "👩🏻‍💼", role: "Secretary", status: .idle),
    ]

    static func ms(_ secondsAgo: Double, _ now: Date) -> Double { (now.timeIntervalSince1970 - secondsAgo) * 1000 }

    static func working(_ now: Date) -> [Summary.Working] {
        [
            .init(agentId: "elliot", agent: "Elliot", avatar: "🧑🏻‍💻", channelId: "c1", channel: "#launch", what: .job, jobId: "J-12", title: "Fix the login page on small screens", since: ms(754, now)),
            .init(agentId: "sherlock", agent: "Sherlock", avatar: "🕵🏻‍♂️", channelId: "c2", channel: "#website", what: .job, jobId: "J-3", title: "Review the checkout changes", since: ms(4212, now)),
            .init(agentId: "leo", agent: "Leo", avatar: "👨🏻‍🎨", channelId: "c1", channel: "#launch", what: .chat, since: ms(21, now)),
        ]
    }

    static func permission(_ now: Date) -> Summary.Waiting {
        .init(id: "m1", channelId: "c1", channel: "#launch", kind: .permission, agentId: "leo", agent: "Leo", avatar: "👨🏻‍🎨", text: "wants to use Bash: bun run build", ts: ms(140, now))
    }

    static func questions(_ now: Date) -> [Summary.Waiting] {
        [
            .init(id: "m2", channelId: "c3", channel: "Emily", kind: .question, agentId: "emily", agent: "Emily", avatar: "👩🏻‍💼", text: "Shall I move the Thursday review to 14:00? Dana can't make the morning.", ts: ms(1500, now)),
            .init(id: "m3", channelId: "c2", channel: "#website", kind: .question, agentId: "dali", agent: "Dali", avatar: "🧙🏻‍♂️", text: "Which of the two headlines do you prefer for the customer email?", ts: ms(5400, now)),
        ]
    }

    static func summary(_ now: Date) -> Summary {
        Summary(
            user: "Alex", at: ms(0, now), server: .init(name: "Alex's MacBook", version: "2.3.1"), badge: 3,
            waiting: [permission(now)] + questions(now), working: working(now),
            channels: [
                .init(id: "c1", name: "launch", label: "#launch", dm: false, unread: 2, last: .init(author: "leo", authorName: "Leo", avatar: "👨🏻‍🎨", kind: "text", text: "Two options for the launch page, with a recommendation.", ts: ms(140, now))),
                .init(id: "c2", name: "website", label: "#website", dm: false, unread: 0, last: nil),
                .init(id: "c3", name: "emily", label: "Emily", dm: true, unread: 1, last: nil),
            ],
            team: team
        )
    }

    static func quiet(_ now: Date) -> Summary {
        var calm = Samples.summary(now)
        calm.waiting = []
        calm.working = []
        calm.badge = 0
        calm.team = team.map { .init(id: $0.id, name: $0.name, avatar: $0.avatar, role: $0.role, status: .idle) }
        return calm
    }

    static func channel(_ now: Date) -> ChannelSnapshot {
        func message(_ id: String, _ author: String, _ text: String, _ secondsAgo: Double) -> ChannelMessages.Message {
            let mate = team.first { $0.id == author }
            return .init(id: id, author: author, authorName: mate?.name ?? "Alex", avatar: mate?.avatar ?? "", kind: "text", text: text, ts: ms(secondsAgo, now))
        }
        return ChannelSnapshot(id: "c1", label: "#launch", unread: 2, messages: [
            message("1", "user", "Where are we with the launch page?", 3900),
            message("2", "leo", "Two options, with a recommendation: a single long page, or a short one that links to the docs. I'd go with the short one.", 3720),
            message("3", "user", "Short one it is. Elliot, can you build it?", 3600),
            message("4", "elliot", "On it. I'll have something to look at in half an hour.", 3540),
            message("5", "elliot", "The page is up on a preview address. The form still needs a success message.", 1260),
            message("6", "murphy", "Tried it on three phones. The button is under the keyboard on the small one, the rest is fine.", 420),
            message("7", "elliot", "Good catch, fixed. Ready when you are.", 130),
        ])
    }
}
