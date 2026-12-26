import HarmoniaKit
import SwiftUI
import UserNotifications

/// The phone's own settings. The team's are in the page, and most of those only on the Mac.
struct SettingsView: View {
  @EnvironmentObject private var model: AppModel
  @ObservedObject private var notifier = Notifier.shared
  @Environment(\.dismiss) private var dismiss
  @State private var macVersion = ""
  @State private var unpairing = false

  var body: some View {
    NavigationStack {
      Form {
        if let link = model.link {
          Section {
            LabeledContent("Mac", value: link.serverName)
            LabeledContent("Address", value: address(model.web?.address ?? link.url))
            if !macVersion.isEmpty { LabeledContent("Harmonia there", value: macVersion) }
            LabeledContent("You", value: link.user)
          } header: {
            Text("Paired with")
          }
        }

        Section {
          LabeledContent("Notifications", value: allowed)
          switch notifier.allowed {
          case .notDetermined: Button("Allow notifications") { Task { await notifier.askAndRegister() } }
          default: Button("Open iOS's settings") { openAppSettings() }
          }
        } footer: {
          Text(delivery)
        }

        Section {
          Button("Reload the chat") {
            model.web?.reload()
            dismiss()
          }
          Button("Unpair this phone", role: .destructive) { unpairing = true }
            .confirmationDialog("Unpair this phone?", isPresented: $unpairing, titleVisibility: .visible) {
              Button("Unpair", role: .destructive) { Task { await model.unpair() } }
            } message: {
              Text("The chat and its notifications leave this phone. Nothing changes on the Mac, which lists the phone under Phones until you remove it there.")
            }
        } footer: {
          Text("Harmonia for iPhone \(version)")
        }
      }
      .navigationTitle("Harmonia on this phone")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
    }
    .task {
      await notifier.refresh()
      if let web = model.web, let hello = try? await HarmoniaClient.hello(web.address, token: web.link.token) { macVersion = hello.version }
    }
  }

  private func address(_ url: URL) -> String {
    (url.host ?? "") + (url.port.map { ":\($0)" } ?? "")
  }

  private var allowed: String {
    switch notifier.allowed {
    case .notDetermined: return "Not asked yet"
    case .denied: return "Off"
    default: return "On"
    }
  }

  private var delivery: String {
    if notifier.allowed == .denied { return "Turn them on in iOS's settings to hear from your team." }
    switch notifier.push {
    case .on:
      return "Your Mac sends them, also while Harmonia is closed. Which ones you get is up to the bell in the chat's sidebar."
    case .macHasNoKey:
      return "They come while Harmonia is open. While it's closed iOS lets it check your Mac only now and then: for notifications at once, the Mac needs a push key from Apple."
    case .unavailable, .unknown:
      return "They come while Harmonia is open. While it's closed iOS lets it check your Mac only now and then."
    }
  }

  private var version: String {
    let info = Bundle.main.infoDictionary ?? [:]
    return "\(info["CFBundleShortVersionString"] as? String ?? "") (\(info["CFBundleVersion"] as? String ?? ""))"
  }
}
