import SwiftUI
import UIKit

/// The chat: the Mac's page over the whole screen, and what to say when there's no page to show.
struct ChatView: View {
  @ObservedObject var web: WebController
  @EnvironmentObject private var model: AppModel

  private var mac: String { web.link.serverName }

  var body: some View {
    ZStack(alignment: .top) {
      Color("LaunchBackground").ignoresSafeArea()
      WebViewHost(web: web)
        .ignoresSafeArea()
        .opacity(web.page == .shown ? 1 : 0)
      if web.removed {
        Notice(
          symbol: "iphone.slash", title: "This phone isn't paired any more",
          text: "\(mac) no longer knows this phone. Pair it again to get back to your team."
        ) {
          Button("Pair again") { Task { await model.unpair() } }.buttonStyle(.main)
        }
      } else if web.page == .shown {
        // Nothing over the chat: the page says itself when the Mac goes away, and stays readable.
        EmptyView()
      } else if !web.reachable {
        Notice(
          symbol: "desktopcomputer.trianglebadge.exclamationmark", title: "Can't reach \(mac)",
          text: "Check that the Mac is awake with Harmonia open, and that this phone is on the same Wi-Fi or on Tailscale. The chat opens by itself when the Mac answers."
        ) {
          Button("Try again") { web.tryAgain() }.buttonStyle(.main)
          Button("Settings") { model.settingsShown = true }
        }
      } else {
        ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
      }
    }
    .animation(.easeOut(duration: 0.2), value: web.page)
    .animation(.easeOut(duration: 0.2), value: web.reachable)
  }
}

/// A full-screen sentence with something to do about it.
struct Notice<Actions: View>: View {
  let symbol: String
  let title: String
  let text: String
  @ViewBuilder var actions: Actions

  var body: some View {
    VStack(spacing: 14) {
      Image(systemName: symbol).font(.system(size: 44)).foregroundStyle(.secondary)
      Text(title).font(.title3.weight(.semibold))
      Text(text).font(.subheadline).foregroundStyle(.secondary)
      VStack(spacing: 12) { actions }.padding(.top, 8)
    }
    .multilineTextAlignment(.center)
    .padding(32)
    .frame(maxWidth: 420)
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }
}

private struct WebViewHost: UIViewControllerRepresentable {
  let web: WebController
  func makeUIViewController(context: Context) -> WebViewController { WebViewController(page: web.view) }
  func updateUIViewController(_ controller: WebViewController, context: Context) {}
}

/// Holds the web view: edge to edge, and ending where the keyboard starts, so the page's composer sits on the keyboard.
final class WebViewController: UIViewController {
  private let page: UIView

  init(page: UIView) {
    self.page = page
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) { nil }

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .clear
    page.translatesAutoresizingMaskIntoConstraints = false
    view.addSubview(page)
    // Down to the very edge while there's no keyboard: the page itself keeps clear of the home bar.
    view.keyboardLayoutGuide.usesBottomSafeArea = false
    NSLayoutConstraint.activate([
      page.topAnchor.constraint(equalTo: view.topAnchor),
      page.leadingAnchor.constraint(equalTo: view.leadingAnchor),
      page.trailingAnchor.constraint(equalTo: view.trailingAnchor),
      page.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
    ])
  }
}
