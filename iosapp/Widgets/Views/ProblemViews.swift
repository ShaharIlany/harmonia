import SwiftUI

/// A calm "nothing to show, and why" for the home screen widgets.
struct ProblemView: View {
    let title: String
    let detail: String
    var symbol: String?

    static func unpaired() -> ProblemView {
        ProblemView(title: "Pair with your Mac", detail: "Tap to connect this phone to Harmonia.")
    }

    static func unreachable(mac: String) -> ProblemView {
        ProblemView(title: "No answer", detail: "\(mac) may be asleep, or on another network.", symbol: "wifi.slash")
    }

    static func channelGone() -> ProblemView {
        ProblemView(title: "Channel not found", detail: "Touch and hold to edit the widget and pick another.", symbol: "number")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            if let symbol {
                Image(systemName: symbol).font(.title3.weight(.medium)).foregroundStyle(Theme.muted).frame(height: 32)
            } else {
                Mark(size: 32)
            }
            Spacer(minLength: 4)
            Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(Theme.text)
            Text(detail).font(.caption).foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
        }
        .minimumScaleFactor(0.8)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .leading)
    }
}
