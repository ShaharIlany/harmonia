// What both Apple apps do around the page they show (public/): the page's notifications, its unread count and opening a
// channel in it. The Mac app compiles this file into its own module (macapp/build.sh); the iPhone app gets it with the
// HarmoniaKit package. It uses nothing else from the package, so both can. A change here changes both apps.
import Foundation
import UserNotifications

public enum WebBridge {
  /// The script message handler the page's notifications arrive on.
  public static let notifyHandler = "notify"

  /// The page's `Notification`, which a web view in an app doesn't have. The page's notifications (a teammate @mentions
  /// you while you're not looking) go to the app through `notifyHandler`, and the app shows them. Injected before the
  /// page's own scripts run, with the app in front.
  public static let notificationPolyfill = """
    window.Notification = class {
      static permission = "granted";
      static requestPermission() { return Promise.resolve("granted"); }
      constructor(title, opts) {
        const data = (opts && opts.data) || {};
        window.webkit.messageHandlers.notify.postMessage({ title: String(title), body: String((opts && opts.body) || ""), channel: String(data.channel || ""), urgent: !!data.urgent, message: String(data.message || ""), category: String(data.category || "") });
      }
      close() {}
    };
    window.__teamAppActive = true;
    """

  /// A page's notification (the body of a `notifyHandler` message) as the system's.
  public static func notificationContent(from body: [String: Any]) -> UNMutableNotificationContent {
    let content = UNMutableNotificationContent()
    let channel = body["channel"] as? String ?? ""
    content.title = body["title"] as? String ?? "Harmonia"
    content.body = body["body"] as? String ?? ""
    content.sound = .default
    content.threadIdentifier = channel
    content.userInfo = ["channel": channel]
    return content
  }

  /// The channel a notification is about, or "" for none.
  public static func channel(of content: UNNotificationContent) -> String {
    content.userInfo["channel"] as? String ?? ""
  }

  /// "(3) Harmonia" → "3", for the badge on the app's icon.
  public static func badge(inTitle title: String) -> String? {
    title.range(of: #"^\((\d+)\)"#, options: .regularExpression).map { String(title[$0].dropFirst().dropLast()) }
  }

  /// Opens a channel in the page. Nil for an id that isn't one: it goes into a script, so nothing else may get in.
  public static func openChannelScript(_ id: String) -> String? {
    guard id.range(of: #"^[\w-]+$"#, options: .regularExpression) != nil else { return nil }
    return "window.TeamApp && window.TeamApp.openChannel('\(id)')"
  }

  /// The page notifies only when you're not looking, so it needs to know when the app is in the background. Coming back
  /// to the front reads the open channel, which clears its part of the badge.
  public static func activeScript(_ active: Bool) -> String {
    active
      ? "window.__teamAppActive = true; window.TeamApp && window.TeamApp.seen && window.TeamApp.seen()"
      : "window.__teamAppActive = false"
  }
}
