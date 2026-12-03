// Lighting Network Tools for iPad: a web view onto the Go server running in the app.
// Everything the operator sees is the desktop build's page (internal/app).
//
// Two apps come from this code (project.yml): "Commission" is fixed in dry run,
// and only "Commission LIVE", built with the Swift flag LIVE, sends writes for real.

import Lntmobile
import SwiftUI
import WebKit

#if LIVE
let dryRun = false
#else
let dryRun = true
#endif

@main
struct CommissionApp: App {
    @Environment(\.scenePhase) private var phase
    @StateObject private var server = Server()

    var body: some Scene {
        WindowGroup {
            Group {
                if let address = server.address {
                    WebView(url: address, server: server).ignoresSafeArea(.container, edges: .bottom)
                } else if let failure = server.failure {
                    Text("Could not start: \(failure)").padding()
                } else {
                    ProgressView("Starting…")
                }
            }
            .onAppear { server.start() }
        }
        .onChange(of: phase) { now in server.phaseChanged(to: now) }
    }
}

final class Server: ObservableObject {
    @Published var address: URL?
    @Published var failure: String?
    weak var webView: WKWebView?
    private let browser = BonjourBrowser()
    private var background: UIBackgroundTaskIdentifier = .invalid
    private var wasInBackground = false

    func start() {
        guard address == nil, failure == nil else { return }
        Log.start()
        // Scans go through Apple's Bonjour API: iOS blocks our own mDNS socket.
        LntmobileSetBrowser(browser)
        var err: NSError?
        var s = LntmobileStart(3800, dryRun, &err)
        if err != nil { // 3800 busy (only in the simulator, beside a desktop copy): any free port
            err = nil
            s = LntmobileStart(0, dryRun, &err)
        }
        if let err { failure = err.localizedDescription; return }
        address = URL(string: s)
    }

    func phaseChanged(to now: ScenePhase) {
        switch now {
        case .active:
            // Keep the screen on while the app is in front, so a job waiting for
            // its devices is not suspended by auto-lock.
            UIApplication.shared.isIdleTimerDisabled = true
            endBackgroundTask()
            if wasInBackground {
                wasInBackground = false
                // The device list may be minutes old: scan again, as the page's Scan button does.
                webView?.evaluateJavaScript("fetch('/api/scan', {method: 'POST'})")
            }
        case .background:
            UIApplication.shared.isIdleTimerDisabled = false
            wasInBackground = true
            // iOS suspends the app soon after it leaves the screen: sACN output would
            // just cut off, so end it cleanly, and ask for a little time so a device
            // request already on the wire can finish.
            LntmobileStopOutput()
            background = UIApplication.shared.beginBackgroundTask(withName: "finish requests") { [weak self] in
                self?.endBackgroundTask()
            }
        default:
            break
        }
    }

    private func endBackgroundTask() {
        if background != .invalid {
            UIApplication.shared.endBackgroundTask(background)
            background = .invalid
        }
    }
}

struct WebView: UIViewRepresentable {
    let url: URL
    let server: Server

    func makeUIView(context: Context) -> WKWebView {
        let view = WKWebView(frame: .zero, configuration: WKWebViewConfiguration())
        if #available(iOS 16.4, *) { view.isInspectable = true } // Safari > Develop
        view.load(URLRequest(url: url))
        server.webView = view
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}
}

// The Go side logs to stdout and stderr, which iOS throws away outside Xcode.
// Both go to Documents/commission.log instead (the run before is kept as
// commission-previous.log), which the Files app shows under On My iPad.
enum Log {
    static func start() {
        #if targetEnvironment(simulator)
        if ProcessInfo.processInfo.environment["LOG_TO_CONSOLE"] != nil { return }
        #endif
        guard let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first else { return }
        let log = docs.appendingPathComponent("commission.log")
        let previous = docs.appendingPathComponent("commission-previous.log")
        try? FileManager.default.removeItem(at: previous)
        try? FileManager.default.moveItem(at: log, to: previous)
        guard freopen(log.path, "a", stdout) != nil else { return }
        dup2(fileno(stdout), fileno(stderr))
        setvbuf(stdout, nil, _IOLBF, 0)
        print("Lighting Network Tools \(LntmobileVersion()) for iPad, \(dryRun ? "DRY RUN" : "LIVE"), started \(Date())")
    }
}
