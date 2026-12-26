import HarmoniaKit
import SwiftUI
import UIKit
import WidgetKit
import XCTest

/// Draws every widget with made-up data, in light and dark, so that a change can be looked at without a phone. The
/// pictures are attached to the test's result, and also written to the folder in WIDGET_SNAPSHOTS when it is set (for
/// xcodebuild: TEST_RUNNER_WIDGET_SNAPSHOTS). Nobody compares them to older ones: they are for people.
@MainActor
final class WidgetSnapshotTests: XCTestCase {
    private let now = Date()

    /// The sizes on an iPhone 17 Pro (402 x 874 points).
    private enum Frame {
        static let small = CGSize(width: 170, height: 170)
        static let medium = CGSize(width: 364, height: 170)
        static let large = CGSize(width: 364, height: 382)
        /// The smallest a phone with iOS 17 has (iPhone SE), where things stop fitting first.
        static let smallSE = CGSize(width: 148, height: 148)
        static let mediumSE = CGSize(width: 321, height: 148)
    }

    private var fresh: Freshness { Freshness(fetchedAt: now, reachable: true) }
    private var old: Freshness { Freshness(fetchedAt: now.addingTimeInterval(-47 * 60), reachable: false) }

    func testTeam() throws {
        let busy = Samples.summary(now)
        var one = busy
        one.working = Array(busy.working.prefix(1))
        var two = busy
        two.working = Array(busy.working.prefix(2))
        try save("team", [
            card(Frame.small) { TeamWidgetView(content: .ready(busy, fresh), now: now, size: .small) },
            card(Frame.medium) { TeamWidgetView(content: .ready(busy, fresh), now: now, size: .medium) },
            card(Frame.small) { TeamWidgetView(content: .ready(Samples.quiet(now), fresh), now: now, size: .small) },
            card(Frame.medium) { TeamWidgetView(content: .ready(Samples.quiet(now), fresh), now: now, size: .medium) },
            card(Frame.small) { TeamWidgetView(content: .ready(one, old), now: now, size: .small) },
            card(Frame.medium) { TeamWidgetView(content: .ready(one, fresh), now: now, size: .medium) },
            card(Frame.small) { TeamWidgetView(content: .ready(two, fresh), now: now, size: .small) },
            card(Frame.medium) { TeamWidgetView(content: .ready(two, fresh), now: now, size: .medium) },
            card(Frame.smallSE) { TeamWidgetView(content: .ready(busy, fresh), now: now, size: .small) },
            card(Frame.mediumSE) { TeamWidgetView(content: .ready(busy, fresh), now: now, size: .medium) },
        ])
    }

    func testNeedsYou() throws {
        let all = Samples.summary(now)
        var questions = all
        questions.waiting = Samples.questions(now)
        var single = all
        single.waiting = [Samples.questions(now)[0]]
        var long = all
        long.waiting[0].text = "wants to use Bash: git push --force origin main && rm -rf build dist node_modules && bun install && bun run build && ./deploy.sh production --skip-checks --yes"
        var longer = all
        longer.waiting[0].text = "wants to use Bash: bun test tests/checkout.test.ts --timeout 20000 --bail"
        var tools = all
        tools.waiting = [.init(id: "t", channelId: "c2", channel: "#website", kind: .tools, agentId: "murphy", agent: "Murphy", avatar: "👨🏻‍🔬", text: "asks for outlook_email_search: to find the customer's last email", ts: Samples.ms(500, now))]
        var hebrew = all
        hebrew.waiting = [.init(id: "h", channelId: "c1", channel: "#launch", kind: .question, agentId: "emily", agent: "Emily", avatar: "👩🏻‍💼", text: "להזיז את הפגישה של יום חמישי ל-14:00?", ts: Samples.ms(300, now))]
        try save("needs-you", [
            card(Frame.small) { needs(all, .small) },
            card(Frame.medium) { needs(all, .medium) },
            card(Frame.small) { needs(hebrew, .small) },
            card(Frame.medium) { needs(questions, .medium) },
            card(Frame.small) { needs(Samples.quiet(now), .small) },
            card(Frame.medium) { needs(long, .medium) },
            card(Frame.smallSE) { needs(all, .small) },
            card(Frame.mediumSE) { needs(all, .medium) },
            card(Frame.small) { needs(single, .small, old) },
            card(Frame.medium) { needs(hebrew, .medium) },
            card(Frame.small) { needs(tools, .small) },
            card(Frame.medium) { needs(tools, .medium) },
            card(Frame.smallSE) { needs(longer, .small) },
            card(Frame.mediumSE) { needs(longer, .medium) },
            card(Frame.small) { needs(longer, .small) },
            card(Frame.medium) { needs(longer, .medium) },
        ])
    }

    func testChannel() throws {
        let channel = Samples.channel(now)
        var short = channel
        short.messages = Array(channel.messages.suffix(2))
        short.unread = 0
        try save("channel", [
            card(Frame.medium) { ChannelWidgetView(content: .ready(channel, fresh), now: now, size: .medium) },
            card(Frame.large) { ChannelWidgetView(content: .ready(channel, fresh), now: now, size: .large) },
            card(Frame.mediumSE) { ChannelWidgetView(content: .ready(channel, old), now: now, size: .medium) },
            card(Frame.large) { ChannelWidgetView(content: .ready(short, fresh), now: now, size: .large) },
        ])
    }

    func testProblems() throws {
        try save("problems", [
            card(Frame.small) { TeamWidgetView(content: .unpaired, now: now, size: .small) },
            card(Frame.medium) { TeamWidgetView(content: .unpaired, now: now, size: .medium) },
            card(Frame.small) { TeamWidgetView(content: .unreachable(mac: "Alex's MacBook"), now: now, size: .small) },
            card(Frame.medium) { ChannelWidgetView(content: .channelGone, now: now, size: .medium) },
        ])
    }

    /// The Lock Screen draws in one colour over the wallpaper; here simply white on a dark ground.
    func testLockScreen() throws {
        let all = Samples.summary(now)
        try save("lock-screen", schemes: [.dark], [
            lock(CGSize(width: 257, height: 26)) { needs(all, .inline) },
            lock(CGSize(width: 76, height: 76)) { needs(all, .circular) },
            lock(CGSize(width: 172, height: 76)) { needs(all, .rectangular) },
            lock(CGSize(width: 76, height: 76)) { needs(Samples.quiet(now), .circular) },
            lock(CGSize(width: 172, height: 76)) { needs(Samples.quiet(now), .rectangular) },
        ])
    }

    /// A tinted or clear home screen keeps only how opaque each pixel is and gives them all one colour. Drawn that way
    /// here, to see that nothing turns into a blob or disappears.
    func testTintedHomeScreen() throws {
        var all = Samples.summary(now)
        all.waiting[0].text = "wants to use Bash: bun test tests/checkout.test.ts --timeout 20000 --bail"
        try save("tinted", schemes: [.dark], [
            tinted(Frame.small) { TeamWidgetView(content: .ready(all, fresh), now: now, size: .small) },
            tinted(Frame.medium) { TeamWidgetView(content: .ready(all, fresh), now: now, size: .medium) },
            tinted(Frame.small) { needs(all, .small) },
            tinted(Frame.medium) { needs(all, .medium) },
            tinted(Frame.small) { TeamWidgetView(content: .unpaired, now: now, size: .small) },
            tinted(Frame.medium) { ChannelWidgetView(content: .ready(Samples.channel(now), fresh), now: now, size: .medium) },
        ])
    }

    func testWhichSideTextStartsAt() {
        XCTAssertTrue(startsRightToLeft("שלום Alex"))
        XCTAssertTrue(startsRightToLeft("12:30, مرحبا"))
        XCTAssertFalse(startsRightToLeft("Hello שלום"))
        XCTAssertFalse(startsRightToLeft("🎉 123"))
    }

    func testAllowNeedsAWholeRequest() {
        func whole(_ text: String, _ kind: Summary.Waiting.Kind = .permission) -> Bool {
            var item = Samples.permission(now)
            item.text = text
            item.kind = kind
            return item.isWhole
        }
        XCTAssertTrue(whole("wants to use Bash: echo \"שלום\" && bun test"))
        XCTAssertFalse(whole("wants to use Bash: rm -rf build && bun run dep…"), "The Mac cut it")
        XCTAssertFalse(whole("wants to use Bash: echo \u{202E}tset nub"), "What follows is shown the wrong way round")
        XCTAssertTrue(whole("asks for a tool: to tell the 👨🏻‍🔬 about it", .tools))
        XCTAssertEqual(Samples.permission(now).command?.action, "wants to use Bash")
        XCTAssertEqual(Samples.permission(now).command?.detail, "bun run build")
    }

    func testAges() {
        XCTAssertEqual([0, 59, 60, 3599, 3600, 90_000].map { Age.short($0) }, ["now", "now", "1 min", "59 min", "1 h", "1 d"])
        XCTAssertNil(fresh.note(at: now.addingTimeInterval(29 * 60)))
        XCTAssertEqual(fresh.note(at: now.addingTimeInterval(31 * 60)), "31 min ago")
        XCTAssertEqual(old.note(at: now), "47 min ago")
    }

    // MARK: Drawing

    private func needs(_ summary: Summary, _ size: NeedsYouSize, _ freshness: Freshness? = nil) -> some View {
        NeedsYouWidgetView(content: .ready(summary, freshness ?? fresh), now: now, size: size) { _, allow in
            AnswerLabel(text: allow ? "Allow" : "Deny", prominent: allow)
        }
    }

    /// What the system does around a widget: its margins, its background and its corners.
    private func card<Content: View>(_ size: CGSize, @ViewBuilder _ content: () -> Content) -> AnyView {
        AnyView(content()
            .padding(16)
            .frame(width: size.width, height: size.height)
            .background(Theme.background)
            .clipShape(RoundedRectangle(cornerRadius: 26, style: .continuous)))
    }

    private func tinted<Content: View>(_ size: CGSize, @ViewBuilder _ content: () -> Content) -> AnyView {
        let widget = content().padding(16).frame(width: size.width, height: size.height).environment(\.widgetRenderingMode, .accented)
        return AnyView(Color(red: 0.75, green: 0.85, blue: 1).frame(width: size.width, height: size.height).mask { widget }
            .background(.black.opacity(0.35), in: RoundedRectangle(cornerRadius: 26, style: .continuous)))
    }

    private func lock<Content: View>(_ size: CGSize, @ViewBuilder _ content: () -> Content) -> AnyView {
        // The round one's own background only exists on a real Lock Screen.
        AnyView(content().foregroundStyle(.white).frame(width: size.width, height: size.height)
            .background { if size.width == size.height { Circle().fill(.white.opacity(0.16)) } })
    }

    /// One picture per scheme with all the cards on it, two to a row.
    private func save(_ name: String, schemes: [ColorScheme] = [.light, .dark], _ cards: [AnyView]) throws {
        for scheme in schemes {
            let dark = scheme == .dark
            let sheet = VStack(alignment: .leading, spacing: 18) {
                ForEach(0..<((cards.count + 1) / 2), id: \.self) { row in
                    HStack(alignment: .top, spacing: 18) {
                        cards[row * 2]
                        if row * 2 + 1 < cards.count { cards[row * 2 + 1] }
                    }
                }
            }
            .padding(24)
            .background(LinearGradient(colors: dark ? [Color(red: 0.09, green: 0.11, blue: 0.22), Color(red: 0.17, green: 0.19, blue: 0.28)] : [Color(red: 0.80, green: 0.85, blue: 0.93), Color(red: 0.93, green: 0.89, blue: 0.90)], startPoint: .top, endPoint: .bottom))
            .environment(\.colorScheme, scheme)

            let renderer = ImageRenderer(content: sheet)
            renderer.scale = 2
            let image = try XCTUnwrap(renderer.uiImage, "\(name) could not be drawn")
            let png = try XCTUnwrap(image.pngData())
            let file = "\(name)-\(dark ? "dark" : "light").png"

            let attachment = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
            attachment.name = file
            attachment.lifetime = .keepAlways
            add(attachment)
            if let folder = ProcessInfo.processInfo.environment["WIDGET_SNAPSHOTS"], !folder.isEmpty {
                let folder = URL(fileURLWithPath: folder, isDirectory: true)
                try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
                try png.write(to: folder.appendingPathComponent(file))
            }
        }
    }
}
