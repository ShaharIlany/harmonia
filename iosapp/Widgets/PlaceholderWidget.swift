// A PLACEHOLDER from I1 so the project compiles before the real widgets land. I2: delete this file.
import SwiftUI
import WidgetKit

struct PlaceholderEntry: TimelineEntry { let date: Date }

struct PlaceholderProvider: TimelineProvider {
  func placeholder(in context: Context) -> PlaceholderEntry { PlaceholderEntry(date: Date()) }
  func getSnapshot(in context: Context, completion: @escaping (PlaceholderEntry) -> Void) { completion(PlaceholderEntry(date: Date())) }
  func getTimeline(in context: Context, completion: @escaping (Timeline<PlaceholderEntry>) -> Void) {
    completion(Timeline(entries: [PlaceholderEntry(date: Date())], policy: .never))
  }
}

struct PlaceholderWidget: Widget {
  var body: some WidgetConfiguration {
    StaticConfiguration(kind: "placeholder", provider: PlaceholderProvider()) { _ in
      Text("Harmonia").containerBackground(.background, for: .widget)
    }
  }
}

@main
struct PlaceholderBundle: WidgetBundle {
  var body: some Widget { PlaceholderWidget() }
}
