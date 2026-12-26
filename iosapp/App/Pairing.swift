import HarmoniaKit
import SwiftUI
import UIKit

/// Trades the code on the Mac for this phone's own key.
@MainActor
final class Pairing: ObservableObject {
  @Published private(set) var busy = false
  @Published var problem: String?

  /// Tries the code at the first of the Mac's addresses that answers.
  func pair(code typed: String, at urls: [URL], mac: String) async {
    guard let code = PairingLink.code(typed) else {
      problem = "That isn't a pairing code. It has 8 letters and digits, like ABCD-2345."
      return
    }
    busy = true
    problem = nil
    defer { busy = false }
    guard let url = await HarmoniaClient.firstAnswering(urls) else {
      problem = "\(mac) doesn't answer. Check that it's awake with Harmonia open and phone access on, and that this phone is on the same Wi-Fi. If iOS asked about the local network, allow it and try again."
      return
    }
    do {
      let link = try await HarmoniaClient.pair(url: url, code: code, deviceName: UIDevice.current.name, model: Self.model)
      AppModel.shared.paired(link, addresses: urls)
    } catch {
      problem = error.localizedDescription
    }
  }

  func fail(_ text: String) { problem = text }

  /// "iPhone17,1": the Mac shows it next to the phone's name, which iOS keeps to a plain "iPhone" for most apps.
  static var model: String {
    if let simulated = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] { return simulated }
    var system = utsname()
    uname(&system)
    return withUnsafeBytes(of: &system.machine) { bytes in
      String(decoding: bytes.prefix { $0 != 0 }, as: UTF8.self)
    }
  }
}

/// The first screen: how to get this phone and your Mac together.
struct WelcomeView: View {
  @EnvironmentObject private var model: AppModel
  @StateObject private var browser = MacBrowser()
  @State private var scanning = false
  @State private var scanned: PairingLink?

  var body: some View {
    NavigationStack {
      ScrollView {
        VStack(spacing: 28) {
          VStack(spacing: 10) {
            Image("Mark").resizable().scaledToFit().frame(width: 112, height: 112).accessibilityHidden(true)
            Text("Harmonia").font(.largeTitle.weight(.bold))
            Text("Your team works on your Mac. Pair this phone with it to read along and answer from here.")
              .foregroundStyle(.secondary)
              .multilineTextAlignment(.center)
          }
          .padding(.top, 36)

          VStack(alignment: .leading, spacing: 12) {
            step(1, "On your Mac, open Harmonia.")
            step(2, "Click Phones in the sidebar and turn phone access on.")
            step(3, "Click Pair a phone. It shows a code.")
          }
          .card()

          if ScannerView.available {
            Button {
              scanning = true
            } label: {
              Label("Scan the code", systemImage: "qrcode.viewfinder")
            }
            .buttonStyle(.main)
          }

          VStack(alignment: .leading, spacing: 0) {
            Text("Macs on this network").font(.footnote.weight(.semibold)).foregroundStyle(.secondary).padding(.bottom, 10)
            if browser.macs.isEmpty {
              HStack(spacing: 10) {
                if browser.denied {
                  Text("iOS keeps Harmonia off the local network. Allow it in Settings, under Harmonia, Local Network.")
                } else {
                  ProgressView()
                  Text("Looking for Macs with phone access on…")
                }
              }
              .font(.subheadline)
              .foregroundStyle(.secondary)
              .padding(.vertical, 8)
            }
            ForEach(browser.macs) { mac in
              NavigationLink {
                CodeEntryView(mac: mac)
              } label: {
                row(mac.name, symbol: "desktopcomputer")
              }
              Divider()
            }
            NavigationLink {
              CodeEntryView(mac: nil)
            } label: {
              row("Type the address and code", symbol: "keyboard")
            }
            .accessibilityIdentifier("type-address")
          }
          .card()
        }
        .padding(.horizontal, 20)
        .padding(.bottom, 32)
        .frame(maxWidth: 520)
        .frame(maxWidth: .infinity)
      }
      .background(Color(uiColor: .systemGroupedBackground))
    }
    .onAppear { browser.start() }
    .onDisappear { browser.stop() }
    // The offer is a sheet of its own, which can only come up once the scanner's has gone.
    .sheet(isPresented: $scanning, onDismiss: offerScanned) {
      ScannerView { link in
        scanned = link
        scanning = false
      }
    }
  }

  private func offerScanned() {
    if let scanned { model.offer = AppModel.Offer(link: scanned, confirmed: true) }
    scanned = nil
  }

  private func step(_ n: Int, _ text: String) -> some View {
    HStack(alignment: .firstTextBaseline, spacing: 12) {
      Text("\(n)").font(.footnote.weight(.bold)).foregroundStyle(.secondary).frame(width: 14)
      Text(text).frame(maxWidth: .infinity, alignment: .leading)
    }
  }

  private func row(_ title: String, symbol: String) -> some View {
    HStack(spacing: 12) {
      Image(systemName: symbol).frame(width: 26)
      Text(title).multilineTextAlignment(.leading)
      Spacer()
      Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
    }
    .padding(.vertical, 12)
    .contentShape(Rectangle())
  }
}

/// The code from the Mac's screen, for a Mac from the list, or for one whose address you type too.
struct CodeEntryView: View {
  let mac: MacBrowser.Found?
  @StateObject private var pairing = Pairing()
  @State private var address = ""
  @State private var code = ""
  @FocusState private var focus: Field?

  private enum Field { case address, code }

  var body: some View {
    Form {
      if mac == nil {
        Section {
          TextField("192.168.1.5:4750", text: $address)
            .keyboardType(.URL)
            .textInputAutocapitalization(.never)
            .autocorrectionDisabled()
            .submitLabel(.next)
            .focused($focus, equals: .address)
            .onSubmit { focus = .code }
            .accessibilityIdentifier("address")
        } header: {
          Text("Address")
        } footer: {
          Text("Phones on your Mac shows it under the code.")
        }
      }
      Section {
        TextField("ABCD-2345", text: $code)
          .keyboardType(.asciiCapable)
          .textInputAutocapitalization(.characters)
          .autocorrectionDisabled()
          .font(.title3.monospaced())
          .submitLabel(.go)
          .focused($focus, equals: .code)
          .onSubmit { Task { await pair() } }
          .onChange(of: code) { pairing.problem = nil } // it was about the code before
          .accessibilityIdentifier("code")
      } header: {
        Text("Code")
      } footer: {
        if let problem = pairing.problem {
          Text(problem).foregroundStyle(.red).accessibilityIdentifier("problem")
        } else {
          Text("On your Mac: Phones, then Pair a phone. A code works for 5 minutes and for one phone.")
        }
      }
      Section {
        Button {
          Task { await pair() }
        } label: {
          HStack(spacing: 8) {
            if pairing.busy { ProgressView() }
            Text(pairing.busy ? "Pairing…" : "Pair").fontWeight(.semibold)
          }
          .frame(maxWidth: .infinity)
        }
        .disabled(pairing.busy || code.isEmpty || (mac == nil && address.isEmpty))
        .accessibilityIdentifier("pair")
      }
    }
    .navigationTitle(mac?.name ?? "Your Mac")
    .navigationBarTitleDisplayMode(.inline)
    .onAppear { focus = mac == nil ? .address : .code }
  }

  private func pair() async {
    guard !pairing.busy else { return }
    if let mac {
      guard let url = await MacBrowser.address(of: mac) else {
        return pairing.fail("\(mac.name) announced itself but doesn't answer. Check that it's awake, and try again.")
      }
      await pairing.pair(code: code, at: [url], mac: mac.name)
    } else if let url = macAddress(typed: address) {
      await pairing.pair(code: code, at: [url], mac: url.host ?? "The Mac")
    } else {
      pairing.fail("That address can't be right. It looks like 192.168.1.5:4750 or my-mac.local:4750.")
    }
  }
}

/// A code scanned here, or a pairing link opened from the Camera.
struct PairingOfferView: View {
  let offer: AppModel.Offer
  @EnvironmentObject private var model: AppModel
  @StateObject private var pairing = Pairing()
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    NavigationStack {
      Notice(symbol: "desktopcomputer.and.arrow.down", title: pairing.busy ? "Pairing with \(offer.link.name)…" : "Pair with \(offer.link.name)?", text: text) {
        if pairing.busy {
          ProgressView()
        } else {
          Button(pairing.problem == nil ? "Pair" : "Try again") { Task { await pair() } }.buttonStyle(.main)
        }
      }
      .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
    }
    .presentationDetents([.medium, .large])
    .task { if offer.confirmed { await pair() } }
  }

  private var text: String {
    if let problem = pairing.problem { return problem }
    if let old = model.link { return "This phone is paired with \(old.serverName) now. It can only show one Mac's team at a time." }
    return "Do this only with your own Mac: what you write here goes to the team on it."
  }

  private func pair() async {
    await pairing.pair(code: offer.link.code, at: offer.link.urls, mac: offer.link.name)
  }
}

// MARK: Looks

/// The main thing to do on a screen: graphite in light mode and mist in dark mode, like the page's buttons.
struct MainButtonStyle: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label
      .font(.body.weight(.semibold))
      .foregroundStyle(Color(uiColor: .systemBackground))
      .padding(.vertical, 14)
      .padding(.horizontal, 24)
      .frame(maxWidth: 360)
      .background(Color.accentColor, in: RoundedRectangle(cornerRadius: 12))
      .opacity(configuration.isPressed ? 0.7 : 1)
  }
}

extension ButtonStyle where Self == MainButtonStyle {
  static var main: MainButtonStyle { MainButtonStyle() }
}

extension View {
  fileprivate func card() -> some View {
    padding(18)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(Color(uiColor: .secondarySystemGroupedBackground), in: RoundedRectangle(cornerRadius: 16))
  }
}
