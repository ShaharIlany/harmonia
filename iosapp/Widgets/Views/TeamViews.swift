import HarmoniaKit
import SwiftUI

/// The "Team" widget: who is working right now, and on what.
struct TeamWidgetView: View {
    enum Size { case small, medium }

    let content: WidgetContent<Summary>
    let now: Date
    let size: Size

    var body: some View {
        switch content {
        case .unpaired: ProblemView.unpaired()
        case .unreachable(let mac): ProblemView.unreachable(mac: mac)
        case .channelGone: ProblemView.channelGone()
        case .ready(let summary, let freshness):
            let team = TeamState(summary, freshness, now)
            switch size {
            case .small:
                if team.busy.isEmpty { TeamIdleSmall(team: team) } else { TeamBusySmall(team: team) }
            case .medium:
                if team.busy.isEmpty {
                    TeamIdleMedium(team: team)
                } else if team.busy.count == 1 {
                    TeamOneMedium(team: team, item: team.busy[0])
                } else {
                    TeamBusyMedium(team: team)
                }
            }
        }
    }
}

struct TeamState {
    /// Jobs first: they are what takes long. Within a kind, the order the Mac gave.
    let busy: [Summary.Working]
    let everyone: [Summary.Member]
    let note: String?
    /// Whether a running clock would be true: when the Mac doesn't answer, the job may be long done.
    let live: Bool

    init(_ summary: Summary, _ freshness: Freshness, _ now: Date) {
        busy = summary.working.filter { $0.what == .job } + summary.working.filter { $0.what != .job }
        everyone = summary.team
        note = freshness.note(at: now)
        live = note == nil
    }

    var busyFaces: [AvatarStack.Face] {
        var seen = Set<String>()
        return busy.filter { seen.insert($0.agentId).inserted }.map { .init(id: $0.agentId, name: $0.agent, emoji: $0.avatar) }
    }

    var free: [Summary.Member] {
        let working = Set(busy.map(\.agentId))
        return everyone.filter { !working.contains($0.id) }
    }
}

extension Summary.Working {
    /// What to call it: a job's title, or where the teammate is writing.
    var headline: String {
        if let title, !title.isEmpty { return title }
        switch what {
        case .chat: return "Answering in \(channel)"
        case .job: return "A job in \(channel)"
        case .other: return "Busy in \(channel)"
        }
    }

    var byline: String { what == .job ? "\(agent) · \(channel)" : agent }
}

/// How long something has been running. It ticks by itself, without a refresh of the widget.
private struct RunningClock: View {
    let since: Date
    let live: Bool

    var body: some View {
        if live {
            Text(since, style: .timer)
                .monospacedDigit()
        } else {
            Text("since \(since.formatted(date: .omitted, time: .shortened))")
        }
    }
}

private struct TeamBusySmall: View {
    let team: TeamState

    var body: some View {
        if let first = team.busy.first {
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .top) {
                    AvatarStack(faces: team.busyFaces, size: 32, limit: 3)
                    Spacer(minLength: 4)
                    Mark(size: 16)
                }
                Spacer(minLength: 6)
                Text(first.headline)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(Theme.text)
                    .lineLimit(2)
                    .written(first.headline)
                    .privacySensitive()
                Text(first.byline)
                    .font(.caption)
                    .foregroundStyle(Theme.muted)
                    .lineLimit(1)
                    .padding(.top, 1)
                HStack(spacing: 5) {
                    Circle().fill(team.live ? Theme.info : Theme.muted).frame(width: 7, height: 7)
                    RunningClock(since: first.startedAt, live: team.live)
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(team.live ? Theme.info : Theme.muted)
                        .lineLimit(1)
                        .frame(maxWidth: .infinity, alignment: .leading)
                    if team.busy.count > 1 {
                        Text("+\(team.busy.count - 1)").font(.caption2.weight(.semibold)).foregroundStyle(Theme.muted)
                    }
                }
                .padding(.top, 6)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }
}

/// Who has nothing to do, so could take something on.
private struct FreeMates: View {
    let team: TeamState

    var body: some View {
        if !team.free.isEmpty {
            HStack(spacing: 6) {
                AvatarStack(faces: team.free.map { .init(id: $0.id, name: $0.name, emoji: $0.avatar) }, size: 22, limit: 6)
                Text("free").font(.caption2).foregroundStyle(Theme.muted)
            }
        }
    }
}

private struct TeamOneMedium: View {
    let team: TeamState
    let item: Summary.Working

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            WidgetHeader(title: "1 working", note: team.note)
            Spacer(minLength: 8)
            HStack(spacing: 11) {
                Avatar(id: item.agentId, name: item.agent, emoji: item.avatar, size: 42)
                VStack(alignment: .leading, spacing: 1) {
                    Text(item.headline)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(Theme.text)
                        .lineLimit(2)
                        .written(item.headline)
                        .privacySensitive()
                    Text(item.byline).font(.caption).foregroundStyle(Theme.muted).lineLimit(1)
                }
            }
            Spacer(minLength: 8)
            HStack(spacing: 5) {
                Circle().fill(team.live ? Theme.info : Theme.muted).frame(width: 7, height: 7)
                RunningClock(since: item.startedAt, live: team.live)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(team.live ? Theme.info : Theme.muted)
                    .lineLimit(1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                FreeMates(team: team)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

private struct TeamBusyMedium: View {
    let team: TeamState

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            WidgetHeader(title: team.busy.count == 1 ? "1 working" : "\(team.busy.count) working", note: team.note)
            // As much as fits: how tall a widget is depends on the phone, and how tall a row is on the text size.
            ViewThatFits(in: .vertical) {
                if team.busy.count >= 3 { rows(3) }
                rows(2, last: true)
                rows(2)
                rows(1)
            }
            .frame(maxHeight: .infinity, alignment: .top)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    /// `last`: with a line at the bottom for who else is working, or else for who is free.
    private func rows(_ count: Int, last: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            ForEach(team.busy.prefix(count)) { item in
                if let url = DeepLink.channel(item.channelId) {
                    Link(destination: url) { row(item) }
                } else {
                    row(item)
                }
            }
            if last {
                Spacer(minLength: 0)
                if team.busy.count > count {
                    Text("and \(team.busy.dropFirst(count).map(\.agent).joined(separator: ", "))")
                        .font(.caption2).foregroundStyle(Theme.muted).lineLimit(1)
                } else {
                    FreeMates(team: team)
                }
            }
        }
    }

    private func row(_ item: Summary.Working) -> some View {
        HStack(spacing: 9) {
            Avatar(id: item.agentId, name: item.agent, emoji: item.avatar, size: 30)
            VStack(alignment: .leading, spacing: 0) {
                Text(item.headline)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(Theme.text)
                    .lineLimit(1)
                    .written(item.headline)
                    .privacySensitive()
                Text(item.byline)
                    .font(.caption2)
                    .foregroundStyle(Theme.muted)
                    .lineLimit(1)
            }
            RunningClock(since: item.startedAt, live: team.live)
                .font(.caption.weight(.semibold))
                .foregroundStyle(team.live ? Theme.info : Theme.muted)
                .multilineTextAlignment(.trailing)
                .lineLimit(1)
                // A clock asks for all the width it can get, so it is told how much that is.
                .frame(width: team.live ? 58 : 84, alignment: .trailing)
        }
    }
}

private struct TeamIdleSmall: View {
    let team: TeamState

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            faces
            Spacer(minLength: 6)
            Text("All quiet").font(.subheadline.weight(.semibold)).foregroundStyle(Theme.text)
            Text(team.note.map { "As of \($0)" } ?? "Nobody is working")
                .font(.caption)
                .foregroundStyle(Theme.muted)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    /// Up to six teammates in rows of three, the way the six strings make one lyre.
    private var faces: some View {
        let shown = Array(team.everyone.prefix(6))
        return VStack(alignment: .leading, spacing: 6) {
            ForEach(0..<((shown.count + 2) / 3), id: \.self) { row in
                HStack(spacing: 8) {
                    ForEach(shown[(row * 3)..<min(row * 3 + 3, shown.count)]) { mate in
                        Avatar(id: mate.id, name: mate.name, emoji: mate.avatar, size: 32)
                    }
                }
            }
        }
    }
}

private struct TeamIdleMedium: View {
    let team: TeamState

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            WidgetHeader(title: "Team", note: team.note)
            Spacer(minLength: 6)
            HStack(alignment: .top, spacing: 0) {
                ForEach(team.everyone.prefix(6)) { mate in
                    VStack(spacing: 4) {
                        Avatar(id: mate.id, name: mate.name, emoji: mate.avatar, size: 38)
                        Text(mate.name).font(.caption2).foregroundStyle(Theme.muted).lineLimit(1).minimumScaleFactor(0.8)
                    }
                    .frame(maxWidth: .infinity)
                    .accessibilityElement(children: .combine)
                }
            }
            Spacer(minLength: 6)
            Text("All quiet. Nobody is working right now.").font(.caption).foregroundStyle(Theme.muted).lineLimit(1)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}
