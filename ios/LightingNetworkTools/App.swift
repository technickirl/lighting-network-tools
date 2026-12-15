// Lighting Network Tools for iPad: a web view onto the Go server running in the app.
// Everything the operator sees is the desktop build's page (internal/app).
//
// Two apps come from this code (project.yml): "LNT" is fixed in dry run,
// and only "LNT LIVE", built with the Swift flag LIVE, sends writes for real.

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

final class Server: NSObject, ObservableObject, WKScriptMessageHandler, WKNavigationDelegate {
    @Published var address: URL?
    @Published var failure: String?
    weak var webView: WKWebView?
    private var lastReload = Date.distantPast
    private var pageIsStuck = false
    private let browser = BonjourBrowser()
    private let peers = Peers()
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
        peers.start()
    }

    func phaseChanged(to now: ScenePhase) {
        switch now {
        case .active:
            // Keep the screen on while the app is in front, so a job waiting for
            // its devices is not suspended by auto-lock.
            UIApplication.shared.isIdleTimerDisabled = true
            endBackgroundTask()
            if address != nil { peers.start() } // does nothing if it is already running
            // iOS may have taken the server's socket while the app was suspended.
            if address != nil { DispatchQueue.global().async { _ = LntmobileCheckServer() } }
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
            peers.stop()
            background = UIApplication.shared.beginBackgroundTask(withName: "finish requests") { [weak self] in
                self?.endBackgroundTask()
            }
        default:
            break
        }
    }

    // The page speaks to the app here without the network: {log: "..."} is a line
    // for the log, {stuck: seconds} says nothing it sends reaches the server, and
    // {up: true} that its link is back.
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let body = message.body as? [String: Any] else { return }
        if let line = body["log"] as? String { LntmobileLog(line) }
        if body["up"] != nil { pageIsStuck = false } // the link came back by itself
        if let seconds = body["stuck"] as? Int { pageStuck(for: seconds) }
    }

    // The page has had nothing from the server for a while. Ask the server from
    // here, so the log says whether it still answers, and if it does load the page
    // again: that gives the web view new connections, as restarting the app did.
    private func pageStuck(for seconds: Int) {
        guard let address, Date().timeIntervalSince(lastReload) > 15 else { return }
        lastReload = Date()
        pageIsStuck = true
        guard let probe = URL(string: "http://127.0.0.1:\(address.port ?? 3800)/api/state") else { return }
        var request = URLRequest(url: probe)
        request.timeoutInterval = 3
        request.cachePolicy = .reloadIgnoringLocalCacheData
        URLSession(configuration: .ephemeral).dataTask(with: request) { [weak self] _, response, error in
            if let error {
                LntmobileLog("no link for \(seconds) s, and the app's own request to its server failed: \(error.localizedDescription)")
                _ = LntmobileCheckServer() // opens the server's socket again if it is dead; the page then reconnects by itself
                return
            }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            DispatchQueue.main.async {
                guard let self, self.pageIsStuck else { return }
                self.pageIsStuck = false
                LntmobileLog("no link for \(seconds) s, but the server answers the app (HTTP \(status)): loading the page again")
                self.webView?.load(URLRequest(url: address))
            }
        }.resume()
    }

    // iOS can end the web view's own process (memory); the page is then blank until loaded again.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        LntmobileLog("the web view's process ended: loading the page again")
        if let address { webView.load(URLRequest(url: address)) }
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        LntmobileLog("the page did not load: \(error.localizedDescription): trying again")
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
            if let address = self?.address { webView.load(URLRequest(url: address)) }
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
        let configuration = WKWebViewConfiguration()
        configuration.userContentController.add(server, name: "lnt")
        let view = WKWebView(frame: .zero, configuration: configuration)
        view.navigationDelegate = server
        if #available(iOS 16.4, *) { view.isInspectable = true } // Safari > Develop
        view.load(URLRequest(url: url))
        server.webView = view
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {}
}

// The Go side logs to stdout and stderr, which iOS throws away outside Xcode.
// Both go to a file in Documents instead, one per launch, named for when the
// app started (commission-2026-12-08-150113.log); the Files app shows them under
// On My iPad. The newest Log.keep are kept, so restarting the app after a fault
// does not lose the log of the run that had it.
enum Log {
    static let keep = 20

    static func start() {
        #if targetEnvironment(simulator)
        if ProcessInfo.processInfo.environment["LOG_TO_CONSOLE"] != nil { return }
        #endif
        let files = FileManager.default
        guard let docs = files.urls(for: .documentDirectory, in: .userDomainMask).first else { return }
        let stamp = DateFormatter()
        stamp.locale = Locale(identifier: "en_US_POSIX")
        stamp.dateFormat = "yyyy-MM-dd-HHmmss"
        // Logs from builds that kept only two: give them dated names too.
        for old in ["commission-previous.log", "commission.log"] {
            let url = docs.appendingPathComponent(old)
            guard let made = (try? files.attributesOfItem(atPath: url.path))?[.creationDate] as? Date else { continue }
            try? files.moveItem(at: url, to: docs.appendingPathComponent("commission-\(stamp.string(from: made)).log"))
        }
        let log = docs.appendingPathComponent("commission-\(stamp.string(from: Date())).log")
        // The names sort by date, so all but the newest go.
        let logs = ((try? files.contentsOfDirectory(atPath: docs.path)) ?? [])
            .filter { $0.hasPrefix("commission-") && $0.hasSuffix(".log") }.sorted()
        for name in logs.dropLast(keep - 1) {
            try? files.removeItem(at: docs.appendingPathComponent(name))
        }
        guard freopen(log.path, "a", stdout) != nil else { return }
        dup2(fileno(stdout), fileno(stderr))
        setvbuf(stdout, nil, _IOLBF, 0)
        print("Lighting Network Tools \(LntmobileVersion()) for iPad, \(dryRun ? "DRY RUN" : "LIVE"), started \(Date())")
    }
}
