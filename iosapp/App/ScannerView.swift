import AVFoundation
import HarmoniaKit
import SwiftUI
import UIKit

/// The camera, looking for the code on the Mac's screen.
struct ScannerView: View {
  /// The code's link, once there is one.
  let found: (PairingLink) -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var allowed: Bool?
  @State private var wrongCode = false

  var body: some View {
    NavigationStack {
      Group {
        if allowed == true {
          CameraView { text in
            if let url = URL(string: text), let link = PairingLink(url: url) { found(link) } else { wrongCode = true }
          }
          .ignoresSafeArea()
          .overlay(alignment: .bottom) {
            Text(wrongCode ? "That's another code. Scan the one Harmonia shows on your Mac." : "Point the camera at the code on your Mac's screen.")
              .font(.subheadline.weight(.medium))
              .multilineTextAlignment(.center)
              .padding(.horizontal, 18)
              .padding(.vertical, 12)
              .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 14))
              .padding(24)
          }
        } else if allowed == false {
          Notice(
            symbol: "camera", title: "Harmonia can't use the camera",
            text: "Allow it in Settings, or go back and type the Mac's address and code."
          ) {
            Button("Open Settings") { openAppSettings() }.buttonStyle(.main)
          }
        } else {
          Color.black.ignoresSafeArea()
        }
      }
      .navigationTitle("Scan the code")
      .navigationBarTitleDisplayMode(.inline)
      .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
    }
    .task { allowed = await AVCaptureDevice.requestAccess(for: .video) }
  }

  /// The Simulator has no camera, so the scan button isn't offered there.
  static var available: Bool { AVCaptureDevice.default(for: .video) != nil }
}

@MainActor
func openAppSettings() {
  if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
}

private struct CameraView: UIViewControllerRepresentable {
  let found: (String) -> Void
  func makeUIViewController(context: Context) -> CameraController {
    let camera = CameraController()
    camera.found = found
    return camera
  }
  func updateUIViewController(_ camera: CameraController, context: Context) { camera.found = found }
}

final class CameraController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
  var found: ((String) -> Void)?
  private let session = AVCaptureSession()
  // Starting and stopping the camera blocks, so it has a queue of its own.
  private let queue = DispatchQueue(label: "harmonia.camera")
  private var preview: AVCaptureVideoPreviewLayer?
  private var last = ""

  override func viewDidLoad() {
    super.viewDidLoad()
    view.backgroundColor = .black
    guard let camera = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: camera),
      session.canAddInput(input)
    else { return }
    session.addInput(input)
    let output = AVCaptureMetadataOutput()
    guard session.canAddOutput(output) else { return }
    session.addOutput(output)
    output.setMetadataObjectsDelegate(self, queue: .main)
    output.metadataObjectTypes = [.qr] // only once it's in the session, which is what tells it which types there are
    let preview = AVCaptureVideoPreviewLayer(session: session)
    preview.videoGravity = .resizeAspectFill
    view.layer.addSublayer(preview)
    self.preview = preview
  }

  override func viewDidLayoutSubviews() {
    super.viewDidLayoutSubviews()
    preview?.frame = view.bounds
  }

  override func viewWillAppear(_ animated: Bool) {
    super.viewWillAppear(animated)
    let session = self.session
    queue.async { session.startRunning() }
  }

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    let session = self.session
    queue.async { session.stopRunning() }
  }

  func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection) {
    guard let code = objects.first as? AVMetadataMachineReadableCodeObject, let text = code.stringValue, text != last else { return }
    last = text // the camera reports the same code many times a second
    found?(text)
  }
}
