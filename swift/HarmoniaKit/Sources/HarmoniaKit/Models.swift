import Foundation

// What the Mac's device API answers (phones.ts). Times are milliseconds since 1970, as they come; `date` and the like
// are the same moments as a Date. Decoding is lenient (Lenient.swift).

/// `GET /mobile/hello`: who answers at this address, before pairing.
public struct Hello: Codable, Equatable, Sendable {
    public var app: String
    /// The Mac's name.
    public var name: String
    /// What the teammates call the person at the Mac.
    public var user: String
    public var version: String
    /// A pairing code is open on the Mac right now.
    public var pairing: Bool

    public init(app: String = "harmonia", name: String, user: String, version: String, pairing: Bool) {
        self.app = app
        self.name = name
        self.user = user
        self.version = version
        self.pairing = pairing
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        app = c.text(.app)
        name = c.text(.name, or: "Mac")
        user = c.text(.user)
        version = c.text(.version)
        pairing = c.flag(.pairing)
    }
}

/// `GET /api/mobile/summary`: everything the widgets show, in one request.
public struct Summary: Codable, Equatable, Sendable {
    public var user: String
    /// When the Mac wrote this.
    public var at: Double
    public var server: Server
    /// The number for the app's icon.
    public var badge: Int
    public var waiting: [Waiting]
    public var working: [Working]
    public var channels: [Channel]
    public var team: [Member]

    public var date: Date { dateFromMilliseconds(at) }

    public init(user: String, at: Double, server: Server, badge: Int, waiting: [Waiting], working: [Working], channels: [Channel], team: [Member]) {
        self.user = user
        self.at = at
        self.server = server
        self.badge = badge
        self.waiting = waiting
        self.working = working
        self.channels = channels
        self.team = team
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        user = c.text(.user)
        at = c.number(.at)
        server = c.optional(.server) ?? Server(name: "Mac", version: "")
        waiting = c.list(.waiting)
        working = c.list(.working)
        channels = c.list(.channels)
        team = c.list(.team)
        badge = c.count(.badge)
    }

    public struct Server: Codable, Equatable, Sendable {
        public var name: String
        public var version: String

        public init(name: String, version: String) {
            self.name = name
            self.version = version
        }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            name = c.text(.name, or: "Mac")
            version = c.text(.version)
        }
    }

    /// Something that waits on the user: a teammate can't go on, or asked something.
    public struct Waiting: Codable, Equatable, Sendable, Identifiable {
        public enum Kind: String, Codable, Equatable, Sendable {
            /// A teammate wants to use a tool: Allow or Deny.
            case permission
            /// A teammate asks for a tool it doesn't have.
            case tools
            /// A teammate's message that asks the user something.
            case question
            /// A kind this version of the app doesn't know yet.
            case other

            public init(from decoder: Decoder) throws {
                let word = try decoder.singleValueContainer().decode(String.self)
                self = Kind(rawValue: word) ?? .other
            }
        }

        /// The message that asks.
        public var id: String
        public var channelId: String
        /// The channel's name as shown: "#launch", or the teammate's name for a direct chat.
        public var channel: String
        public var kind: Kind
        public var agentId: String
        public var agent: String
        public var avatar: String
        public var text: String
        public var ts: Double

        public var date: Date { dateFromMilliseconds(ts) }

        public init(id: String, channelId: String, channel: String, kind: Kind, agentId: String, agent: String, avatar: String, text: String, ts: Double) {
            self.id = id
            self.channelId = channelId
            self.channel = channel
            self.kind = kind
            self.agentId = agentId
            self.agent = agent
            self.avatar = avatar
            self.text = text
            self.ts = ts
        }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            // Without these two there is nothing to open or answer, so the item is dropped (KeyedDecodingContainer.list).
            id = try c.decode(String.self, forKey: .id)
            channelId = try c.decode(String.self, forKey: .channelId)
            channel = c.text(.channel)
            kind = c.optional(.kind) ?? .other
            agentId = c.text(.agentId)
            agent = c.text(.agent, or: "A teammate")
            avatar = c.text(.avatar)
            text = c.text(.text)
            ts = c.number(.ts)
        }
    }

    /// A teammate that is busy right now, in a chat turn or on a job.
    public struct Working: Codable, Equatable, Sendable, Identifiable {
        public enum What: String, Codable, Equatable, Sendable {
            case chat, job
            /// A kind of work this version of the app doesn't know yet.
            case other

            public init(from decoder: Decoder) throws {
                let word = try decoder.singleValueContainer().decode(String.self)
                self = What(rawValue: word) ?? .other
            }
        }

        public var agentId: String
        public var agent: String
        public var avatar: String
        public var channelId: String
        public var channel: String
        public var what: What
        /// Only for a job.
        public var jobId: String?
        /// Only for a job.
        public var title: String?
        public var since: Double

        /// Job ids are counted per channel, so the channel is part of it.
        public var id: String { "\(channelId)/\(agentId)/\(jobId ?? what.rawValue)" }
        public var startedAt: Date { dateFromMilliseconds(since) }

        public init(agentId: String, agent: String, avatar: String, channelId: String, channel: String, what: What, jobId: String? = nil, title: String? = nil, since: Double) {
            self.agentId = agentId
            self.agent = agent
            self.avatar = avatar
            self.channelId = channelId
            self.channel = channel
            self.what = what
            self.jobId = jobId
            self.title = title
            self.since = since
        }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            agentId = try c.decode(String.self, forKey: .agentId)
            agent = c.text(.agent, or: "A teammate")
            avatar = c.text(.avatar)
            channelId = c.text(.channelId)
            channel = c.text(.channel)
            what = c.optional(.what) ?? .other
            jobId = c.optionalText(.jobId)
            title = c.optionalText(.title)
            since = c.number(.since)
        }
    }

    public struct Channel: Codable, Equatable, Sendable, Identifiable {
        public var id: String
        public var name: String
        /// The name as shown: "#launch", or the teammate's name for a direct chat.
        public var label: String
        public var dm: Bool
        public var unread: Int
        /// The newest message; nil for an empty channel.
        public var last: Last?

        public init(id: String, name: String, label: String, dm: Bool, unread: Int, last: Last? = nil) {
            self.id = id
            self.name = name
            self.label = label
            self.dm = dm
            self.unread = unread
            self.last = last
        }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = try c.decode(String.self, forKey: .id)
            name = c.text(.name)
            label = c.text(.label, or: name)
            dm = c.flag(.dm)
            unread = c.count(.unread)
            last = c.optional(.last)
        }
    }

    public struct Last: Codable, Equatable, Sendable {
        /// A teammate's id, "user" or "system".
        public var author: String
        public var authorName: String
        public var avatar: String
        public var kind: String
        public var text: String
        public var ts: Double

        public var date: Date { dateFromMilliseconds(ts) }

        public init(author: String, authorName: String, avatar: String, kind: String, text: String, ts: Double) {
            self.author = author
            self.authorName = authorName
            self.avatar = avatar
            self.kind = kind
            self.text = text
            self.ts = ts
        }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            author = c.text(.author, or: "system")
            authorName = c.text(.authorName)
            avatar = c.text(.avatar)
            kind = c.text(.kind, or: "text")
            text = c.text(.text)
            ts = c.number(.ts)
        }
    }

    /// A teammate.
    public struct Member: Codable, Equatable, Sendable, Identifiable {
        public enum Status: String, Codable, Equatable, Sendable {
            case idle, working, waiting
            /// A status this version of the app doesn't know yet.
            case other

            public init(from decoder: Decoder) throws {
                let word = try decoder.singleValueContainer().decode(String.self)
                self = Status(rawValue: word) ?? .other
            }
        }

        public var id: String
        public var name: String
        public var avatar: String
        public var role: String
        public var status: Status

        public init(id: String, name: String, avatar: String, role: String, status: Status) {
            self.id = id
            self.name = name
            self.avatar = avatar
            self.role = role
            self.status = status
        }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = try c.decode(String.self, forKey: .id)
            name = c.text(.name, or: id)
            avatar = c.text(.avatar)
            role = c.text(.role)
            status = c.optional(.status) ?? .idle
        }
    }
}

/// `GET /api/mobile/channels/<id>/messages`: a channel's newest messages, oldest first.
public struct ChannelMessages: Codable, Equatable, Sendable {
    public var channel: Channel
    public var messages: [Message]

    public init(channel: Channel, messages: [Message]) {
        self.channel = channel
        self.messages = messages
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        channel = try c.decode(Channel.self, forKey: .channel)
        messages = c.list(.messages)
    }

    public struct Channel: Codable, Equatable, Sendable, Identifiable {
        public var id: String
        public var name: String
        public var label: String
        public var dm: Bool

        public init(id: String, name: String, label: String, dm: Bool) {
            self.id = id
            self.name = name
            self.label = label
            self.dm = dm
        }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = try c.decode(String.self, forKey: .id)
            name = c.text(.name)
            label = c.text(.label, or: name)
            dm = c.flag(.dm)
        }
    }

    public struct Message: Codable, Equatable, Sendable, Identifiable {
        public var id: String
        /// A teammate's id, "user" or "system".
        public var author: String
        public var authorName: String
        public var avatar: String
        public var kind: String
        public var text: String
        public var ts: Double

        public var date: Date { dateFromMilliseconds(ts) }

        public init(id: String, author: String, authorName: String, avatar: String, kind: String, text: String, ts: Double) {
            self.id = id
            self.author = author
            self.authorName = authorName
            self.avatar = avatar
            self.kind = kind
            self.text = text
            self.ts = ts
        }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            id = try c.decode(String.self, forKey: .id)
            author = c.text(.author, or: "system")
            authorName = c.text(.authorName)
            avatar = c.text(.avatar)
            kind = c.text(.kind, or: "text")
            text = c.text(.text)
            ts = c.number(.ts)
        }
    }
}
