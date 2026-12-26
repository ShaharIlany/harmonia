import BackgroundTasks
import HarmoniaKit
import UIKit
import UserNotifications
import WidgetKit

/// The way to hear from the Mac without pushes: now and then iOS gives the app a moment in the background, and it asks
/// the Mac what's waiting for you. iOS picks the moment (15 minutes at the earliest, often hours), so this is what's
/// left when the Mac has no key for Apple's push servers, not a replacement for one.
@MainActor
enum BackgroundRefresh {
  nonisolated private static var id: String { "\(Bundle.main.bundleIdentifier ?? "local.harmonia.ios").refresh" }
  /// The waiting items you were already told about, so each notifies once.
  private static let toldKey = "harmonia.told"
  private static var leaving = UIBackgroundTaskIdentifier.invalid

  static func register() {
    BGTaskScheduler.shared.register(forTaskWithIdentifier: id, using: .main) { task in
      Task { @MainActor in
        schedule()
        let work = Task { await check(notify: !Notifier.shared.macPushes) }
        task.expirationHandler = { work.cancel() }
        await work.value
        task.setTaskCompleted(success: !work.isCancelled)
      }
    }
  }

  private static func schedule() {
    let request = BGAppRefreshTaskRequest(identifier: id)
    request.earliestBeginDate = Date(timeIntervalSinceNow: 15 * 60)
    try? BGTaskScheduler.shared.submit(request) // the Simulator has none: it always refuses
  }

  /// Leaving the app: the widgets get what the Mac knows now, and what's waiting already counts as told, since it was on
  /// your screen.
  static func wentToBackground() {
    guard LinkStore.isPaired else { return }
    schedule()
    left()
    leaving = UIApplication.shared.beginBackgroundTask { left() }
    Task {
      await check(notify: false)
      left()
    }
  }

  /// iOS may put the app to sleep now.
  private static func left() {
    if leaving != .invalid { UIApplication.shared.endBackgroundTask(leaving) }
    leaving = .invalid
  }

  /// Asks the Mac for the summary, gives it to the widgets, and with `notify` raises a notification for each new item
  /// that waits for your answer.
  static func check(notify: Bool) async {
    guard let link = LinkStore.load(), let summary = try? await MacRoute(link: link).ask({ try await $0.summary() }) else { return }
    WidgetCache.shared.save(summary)
    WidgetCenter.shared.reloadAllTimelines()
    if notify {
      let told = Set(UserDefaults.standard.stringArray(forKey: toldKey) ?? [])
      for item in summary.waiting where !told.contains(item.id) { Notifier.shared.add(notification(for: item), id: item.id) }
      if summary.badge > 0 { Notifier.shared.setBadge(summary.badge) }
    }
    UserDefaults.standard.set(summary.waiting.map(\.id), forKey: toldKey)
  }

  static func notification(for item: Summary.Waiting) -> UNNotificationContent {
    let content = UNMutableNotificationContent()
    // The words the page and the pushes use (public/notify-rules.js).
    let what: String
    switch item.kind {
    case .permission: what = "needs your OK"
    case .tools: what = "asks for a tool"
    default: what = "needs you"
    }
    content.title = "\(item.avatar) \(item.agent) \(what)\(item.channel.hasPrefix("#") ? " · \(item.channel)" : "")"
    content.body = item.text
    content.sound = .default
    content.threadIdentifier = item.channelId
    // The Mac marks a command it had to cut with "…", and a banner shows no more than 180 characters.
    let whole = !item.text.hasSuffix("…") && item.text.count <= 180
    content.categoryIdentifier =
      item.kind != .permission ? Notifier.Category.message : whole ? Notifier.Category.permission : Notifier.Category.longPermission
    content.interruptionLevel = .timeSensitive
    content.userInfo = ["channel": item.channelId, "message": item.id]
    return content
  }
}
