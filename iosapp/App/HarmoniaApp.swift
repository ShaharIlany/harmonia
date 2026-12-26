// Harmonia for iPhone: a window onto the team's chat on your own Mac. The chat is the same page the Mac app shows
// (public/, served by the Mac's phone listener); what's native is what a page can't do: pairing with the Mac,
// notifications, widgets.
import SwiftUI
import UIKit

@main
struct HarmoniaApp: App {
  @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate
  @Environment(\.scenePhase) private var phase
  @StateObject private var model = AppModel.shared

  var body: some Scene {
    WindowGroup {
      RootView()
        .environmentObject(model)
        .onOpenURL { model.open($0) }
        .onChange(of: phase) { _, now in model.phaseChanged(to: now) }
    }
  }
}

/// The pairing screen until there's a Mac, then its chat.
struct RootView: View {
  @EnvironmentObject private var model: AppModel

  var body: some View {
    Group {
      if let web = model.web {
        ChatView(web: web).id(ObjectIdentifier(web))
      } else {
        WelcomeView()
      }
    }
    .sheet(isPresented: $model.settingsShown, onDismiss: { model.web?.focus() }) { SettingsView() }
    .sheet(item: $model.offer) { PairingOfferView(offer: $0) }
  }
}

/// What SwiftUI has no word for: the push token, and work iOS starts in the background.
final class AppDelegate: NSObject, UIApplicationDelegate {
  func application(
    _ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    // Both before launch ends: iOS hands over the notification that opened the app right after.
    Notifier.shared.start()
    BackgroundRefresh.register()
    return true
  }

  func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken token: Data) {
    Notifier.shared.gotPushToken(token)
  }

  func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
    // Expected in a build without the push entitlement. The app still notifies while it runs and at its checks.
    Notifier.shared.pushUnavailable(error)
  }

  /// A push that asks for a moment in the background, so the widgets show what it's about.
  func application(
    _ application: UIApplication, didReceiveRemoteNotification info: [AnyHashable: Any],
    fetchCompletionHandler done: @escaping (UIBackgroundFetchResult) -> Void
  ) {
    Task { @MainActor in
      await BackgroundRefresh.check(notify: false)
      done(.newData)
    }
  }
}
