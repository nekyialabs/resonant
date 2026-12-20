import SwiftUI
import VisionKit

/// The first screen: connect this iPhone to a Resonant by scanning the code from
/// Settings › Devices › Add iPhone app. Nothing is typed.
struct ConnectView: View {
    @Environment(AppModel.self) private var model
    @State private var scanning = false

    var body: some View {
        ScrollView {
            VStack(spacing: 22) {
                Circle()
                    .fill(RadialGradient(colors: [Color(red: 0.98, green: 0.82, blue: 0.55), Theme.amber, Color(red: 0.55, green: 0.36, blue: 0.16)],
                                         center: UnitPoint(x: 0.38, y: 0.32), startRadius: 2, endRadius: 70))
                    .frame(width: 96, height: 96)
                    .shadow(color: Theme.amber.opacity(0.45), radius: 30)
                    .padding(.top, 40)

                VStack(spacing: 8) {
                    Text("Connect to your Resonant")
                        .font(Theme.serif(28))
                    Text("Your sessions, on this iPhone, from the Resonant you already run.")
                        .font(.callout)
                        .foregroundStyle(Theme.muted)
                        .multilineTextAlignment(.center)
                }

                GlassCard {
                    VStack(alignment: .leading, spacing: 14) {
                        step(1, "On your computer, open Resonant.")
                        step(2, "Go to Settings › Devices › Add iPhone app.")
                        step(3, "Scan the code it shows.")
                    }
                }

                VStack(spacing: 12) {
                    Button {
                        scanning = true
                    } label: {
                        Label("Scan the code", systemImage: "qrcode.viewfinder")
                            .font(.headline)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 6)
                    }
                    .buttonStyle(.glassProminent)
                    .disabled(model.pairing)

                    PasteButton(payloadType: URL.self) { urls in
                        guard let url = urls.first else { return }
                        Task { @MainActor in
                            if let link = PairingLink(url) { await model.pair(link) } else { model.pairError = "That isn't a Resonant connect link." }
                        }
                    }
                    .buttonBorderShape(.capsule)
                    .disabled(model.pairing)

                    Text("The iPhone's own Camera can read the code too.")
                        .font(.footnote)
                        .foregroundStyle(Theme.muted)
                }

                if model.pairing {
                    ProgressView("Connecting…")
                }
                if let error = model.pairError {
                    Label(error, systemImage: "exclamationmark.triangle")
                        .font(.callout)
                        .foregroundStyle(Theme.approval)
                        .multilineTextAlignment(.leading)
                }
            }
            .padding(.horizontal, 20)
            .padding(.bottom, 40)
        }
        .background(AmbientBackground())
        .sheet(isPresented: $scanning) {
            ScannerSheet { link in
                scanning = false
                Task { await model.pair(link) }
            }
        }
    }

    private func step(_ number: Int, _ text: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text("\(number)")
                .font(.callout.weight(.semibold))
                .foregroundStyle(Theme.amber)
                .frame(width: 22)
            Text(text)
        }
    }
}

/// The camera, looking for a Resonant connect code.
private struct ScannerSheet: View {
    let found: (PairingLink) -> Void
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Group {
                if DataScannerViewController.isSupported && DataScannerViewController.isAvailable {
                    QRScanner(found: found)
                        .ignoresSafeArea()
                } else {
                    ContentUnavailableView("The camera isn't available",
                                           systemImage: "camera",
                                           description: Text("Allow the camera for Resonant in the iPhone's Settings, or scan the code with the Camera app."))
                }
            }
            .navigationTitle("Scan the code")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel", systemImage: "xmark") { dismiss() }
                }
            }
        }
    }
}

private struct QRScanner: UIViewControllerRepresentable {
    let found: (PairingLink) -> Void

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(recognizedDataTypes: [.barcode(symbologies: [.qr])],
                                                qualityLevel: .balanced,
                                                isHighlightingEnabled: true)
        scanner.delegate = context.coordinator
        return scanner
    }

    func updateUIViewController(_ scanner: DataScannerViewController, context: Context) {
        if !scanner.isScanning { try? scanner.startScanning() }
    }

    static func dismantleUIViewController(_ scanner: DataScannerViewController, coordinator: Coordinator) {
        scanner.stopScanning()
    }

    func makeCoordinator() -> Coordinator { Coordinator(found: found) }

    @MainActor
    final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        let found: (PairingLink) -> Void
        private var done = false

        init(found: @escaping (PairingLink) -> Void) { self.found = found }

        func dataScanner(_ dataScanner: DataScannerViewController, didAdd addedItems: [RecognizedItem], allItems: [RecognizedItem]) {
            for item in addedItems {
                guard !done, case let .barcode(code) = item, let text = code.payloadStringValue,
                      let link = PairingLink(string: text) else { continue }
                done = true
                dataScanner.stopScanning()
                found(link)
            }
        }
    }
}
