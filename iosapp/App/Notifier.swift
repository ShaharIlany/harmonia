import Combine
import HarmoniaKit
import UIKit
import UserNotifications
import WidgetKit

/// Everything about notifications: the page's own while the app runs, pushes from the Mac, their buttons, the badge.
@MainActor
final class Notifier: NSObject, ObservableObject {
  static let shared = Notifier()

  /// How pushes stand, for the settings sheet.
  enum Push: Equatable {
    case unknown
    /// This build can't get them (no push entitlement: a Simulator build, or a free Apple account's).
    case unavailable
    /// The phone is ready, but the Mac has no key for Apple's push servers.
    case macHasNoKey
    case on
  }

  // The categories a push names in its payload, and the page in its notifications (public/notify-rules.js).
  enum Category {
    static let message = "MESSAGE", permission = "PERMISSION", longPermission = "PERMISSION_LONG", job = "JOB"
  }
  enum Action { static let reply = "REPLY", allow = "ALLOW", deny = "DENY", read = "READ" }

  @Published private(set) var allowed: UNAuthorizationStatus = .notDetermined
  @Published private(set) var push = Push.unknown {
    didSet { if push != .unknown { UserDefaults.standard.set(push == .on, forKey: "harmonia.pushes") } }
  }
  /// Whether the Mac pushes to this phone, as far as the app knew last: iOS may have started it just now, for a check.
  var macPushes: Bool { push == .on || (push == .unknown && UserDefaults.standard.bool(forKey: "harmonia.pushes")) }
  private var token: String?
  private var center: UNUserNotificationCenter { .current() }

  func start() {
    center.delegate = self
    // Allow and Reply ask for Face ID on a locked phone: both make a teammate do something on your Mac.
    let reply = UNTextInputNotificationAction(
      identifier: Action.reply, title: "Reply", options: [.authenticationRequired],
      textInputButtonTitle: "Send", textInputPlaceholder: "Message")
    let allow = UNNotificationAction(identifier: Action.allow, title: "Allow", options: [.authenticationRequired])
    let deny = UNNotificationAction(identifier: Action.deny, title: "Deny", options: [.destructive])
    let read = UNNotificationAction(identifier: Action.read, title: "Read it all", options: [.foreground])
    center.setNotificationCategories([
      UNNotificationCategory(identifier: Category.message, actions: [reply], intentIdentifiers: []),
      UNNotificationCategory(identifier: Category.permission, actions: [allow, deny], intentIdentifiers: []),
      // A command too long to show whole can't be allowed from here: nobody should allow what they can't read.
      UNNotificationCategory(identifier: Category.longPermission, actions: [read, deny], intentIdentifiers: []),
      UNNotificationCategory(identifier: Category.job, actions: [], intentIdentifiers: []),
    ])
    if LinkStore.isPaired { UIApplication.shared.registerForRemoteNotifications() }
  }

  /// Right after pairing, when it's clear what the notifications would be about.
  func askAndRegister() async {
    _ = try? await center.requestAuthorization(options: [.alert, .sound, .badge])
    UIApplication.shared.registerForRemoteNotifications()
    await refresh()
  }

  /// The app is in front again: the choice in iOS's Settings may have changed, and the Mac may have got its key.
  func refresh() async {
    allowed = await center.notificationSettings().authorizationStatus
    await sendToken()
  }

  // MARK: The push token

  func gotPushToken(_ data: Data) {
    token = data.map { String(format: "%02x", $0) }.joined()
    Task { await sendToken() }
  }

  func pushUnavailable(_ error: Error) {
    push = .unavailable
    print("No pushes in this build: \(error.localizedDescription)")
  }

  /// Every time, not only when it changed: the Mac forgets a token Apple has turned down.
  private func sendToken() async {
    guard let token, let link = LinkStore.load() else { return }
    do {
      let apns = try await MacRoute(link: link).ask { try await PushRegistration.send(token, to: $0.link) }
      push = apns ? .on : .macHasNoKey
    } catch let error as HarmoniaError where error.isUnpaired {
      AppModel.shared.web?.markRemoved()
    } catch {} // the Mac is away; the next time in front tries again
  }

  /// Unpairing: no more pushes for a phone that has left.
  func forget(_ link: ServerLink) async {
    if token != nil {
      try? await MacRoute(link: link).ask {
        try await $0.registerPush(token: nil, env: PushRegistration.environment, topic: PushRegistration.topic)
      }
    }
    push = .unknown
    setBadge(0)
    center.removeAllDeliveredNotifications()
  }

  // MARK: Showing

  /// The page's own notification (WebBridge.notificationPolyfill).
  func show(_ body: [String: Any]) {
    // In the background the Mac pushes the same message, and one of the two is enough.
    if UIApplication.shared.applicationState == .background && macPushes { return }
    let content = WebBridge.notificationContent(from: body)
    content.categoryIdentifier = body["category"] as? String ?? ""
    let message = body["message"] as? String ?? ""
    if !message.isEmpty { content.userInfo["message"] = message }
    if body["urgent"] as? Bool == true { content.interruptionLevel = .timeSensitive }
    add(content, id: message)
  }

  func add(_ content: UNNotificationContent, id: String = "") {
    center.add(UNNotificationRequest(identifier: id.isEmpty ? UUID().uuidString : id, content: content, trigger: nil))
  }

  func setBadge(_ count: Int) {
    center.setBadgeCount(count)
    // Everything is read, so what's still in Notification Center is old news.
    if count == 0 { center.removeAllDeliveredNotifications() }
  }

  // MARK: Tapped

  /// What someone did with a notification.
  struct Response {
    var action: String
    var channel: String
    var message: String
    var text: String
  }

  func handle(_ response: Response) async {
    switch response.action {
    case Action.reply:
      await answer("Your reply wasn't sent", response) { try await $0.send(channel: response.channel, text: response.text) }
    case Action.allow, Action.deny:
      let allow = response.action == Action.allow
      await answer("Your answer didn't reach the Mac", response) {
        try await $0.answerPermission(channel: response.channel, messageId: response.message, allow: allow)
      }
    case Action.read, UNNotificationDefaultActionIdentifier:
      if !response.channel.isEmpty { AppModel.shared.openChannel(response.channel) }
    default:
      break
    }
  }

  /// Does it on the Mac, and says so when it didn't work: the notification with the button is gone by then.
  private func answer(_ failed: String, _ response: Response, _ send: (HarmoniaClient) async throws -> Void) async {
    guard let link = LinkStore.load() else { return }
    do {
      try await MacRoute(link: link).ask(send)
      WidgetCache.shared.forgetWaiting(response.message)
      WidgetCenter.shared.reloadAllTimelines()
    } catch {
      let content = UNMutableNotificationContent()
      content.title = failed
      content.body = response.text.isEmpty ? error.localizedDescription : "“\(response.text)”: \(error.localizedDescription)"
      content.sound = .default
      content.userInfo = ["channel": response.channel]
      add(content)
    }
  }
}

extension Notifier: UNUserNotificationCenterDelegate {
  // Shown even while Harmonia is in front: the page only asks when you're in another channel.
  nonisolated func userNotificationCenter(
    _ center: UNUserNotificationCenter, willPresent notification: UNNotification,
    withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    WidgetCenter.shared.reloadAllTimelines()
    done([.banner, .list, .sound, .badge])
  }

  nonisolated func userNotificationCenter(
    _ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
    withCompletionHandler done: @escaping () -> Void
  ) {
    let content = response.notification.request.content
    let answer = Response(
      action: response.actionIdentifier, channel: WebBridge.channel(of: content),
      message: content.userInfo["message"] as? String ?? "",
      text: (response as? UNTextInputNotificationResponse)?.userText ?? "")
    // iOS wants `done` on the main thread, and only when the answer is on its way: it may put the app to sleep then.
    Task { @MainActor in
      await self.handle(answer)
      done()
    }
  }
}

/// Telling the Mac where to push.
enum PushRegistration {
  static var topic: String { Bundle.main.bundleIdentifier ?? "local.harmonia.ios" }

  /// Which of Apple's servers knows this build's tokens: a build from Xcode carries a profile that says "development";
  /// TestFlight and the App Store take the profile out, and theirs are "production".
  static var environment: String {
    #if targetEnvironment(simulator)
      return "sandbox"
    #else
      guard let url = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"), let data = try? Data(contentsOf: url)
      else { return "production" }
      return environment(inProfile: data)
    #endif
  }

  /// The profile is a signed envelope around a plist; the plist is in it as plain text.
  static func environment(inProfile data: Data) -> String {
    let text = String(decoding: data, as: UTF8.self)
    let development = text.range(
      of: #"<key>aps-environment</key>\s*<string>development</string>"#, options: .regularExpression) != nil
    return development ? "sandbox" : "production"
  }

  /// Returns whether the Mac has a key for Apple's push servers, so whether pushes will come.
  static func send(_ token: String, to link: ServerLink) async throws -> Bool {
    var request = URLRequest(url: link.url.appendingPathComponent("api/mobile/push"), timeoutInterval: 8)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue("Bearer \(link.token)", forHTTPHeaderField: "Authorization")
    request.httpShouldHandleCookies = false // the web view's cookie would ask for an Origin, which this isn't
    request.httpBody = try JSONSerialization.data(withJSONObject: ["token": token, "env": environment, "topic": topic])
    guard let (data, response) = try? await URLSession.shared.data(for: request) else { throw HarmoniaError(message: "", status: 0) }
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    let answer = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    guard status == 200 else { throw HarmoniaError(message: answer?["error"] as? String ?? "", status: status) }
    return answer?["apns"] as? Bool ?? false
  }
}
