// Other copies of the tool on the network (internal/luminex/peers.go). Two copies
// do not see each other's jobs, so every copy says it is there and looks for the
// others, as the Bonjour service _lnt-tools._tcp, and the page warns when it finds
// one. The desktop does both on its own mDNS socket; iOS blocks that, so here the
// system does it: DNSServiceRegister for our record, NWBrowser for the others'.
//
// It runs only while the app is in front. iOS suspends the app soon after it
// leaves the screen, and a suspended app must not go on being listed as a copy
// somebody is working from.
//
// The record also says which devices this copy is running a job on, so the others
// hold off them. That changes as jobs start and end, so the record is read again
// every second and the registration updated when it differs.

import dnssd
import Foundation
import Lntmobile
import Network
import UIKit

final class Peers {
    private var registration: DNSServiceRef?
    private var browser: NWBrowser?
    private let queue = DispatchQueue(label: "peers")
    private var timer: DispatchSourceTimer?
    private var registered = "" // the TXT record registered now, as the JSON it came from

    func start() {
        guard registration == nil else { return }
        let service = LntmobilePeerService()
        let name = UIDevice.current.name
        let txt = LntmobilePeerTxt(name)
        register(instance: LntmobilePeerInstance(name), service: service, txt: txt)
        registered = txt
        let timer = DispatchSource.makeTimerSource(queue: .main)
        timer.schedule(deadline: .now() + 1, repeating: 1)
        timer.setEventHandler { [weak self] in
            guard let self, let registration = self.registration else { return }
            let now = LntmobilePeerTxt(name)
            guard now != self.registered else { return }
            let record = Peers.record(from: now)
            let err = DNSServiceUpdateRecord(registration, nil, 0, UInt16(record.count), record, 0)
            if err == kDNSServiceErr_NoError { self.registered = now } else { NSLog("Peer record update failed: \(err)") }
        }
        timer.resume()
        self.timer = timer

        let browser = NWBrowser(for: .bonjourWithTXTRecord(type: service, domain: "local."), using: NWParameters())
        browser.browseResultsChangedHandler = { results, _ in
            var list: [[String: Any]] = []
            for result in results {
                guard case let .service(instance, _, _, _) = result.endpoint,
                      case let .bonjour(record) = result.metadata else { continue }
                list.append(["instance": instance, "port": 0, "txt": record.dictionary])
            }
            guard let data = try? JSONSerialization.data(withJSONObject: list),
                  let json = String(data: data, encoding: .utf8) else { return }
            LntmobileSetPeers(json)
        }
        browser.stateUpdateHandler = { state in
            if case let .failed(error) = state { NSLog("Peer browse failed: \(error)") }
        }
        browser.start(queue: queue)
        self.browser = browser
    }

    func stop() {
        timer?.cancel()
        timer = nil
        browser?.cancel()
        browser = nil
        if let registration { DNSServiceRefDeallocate(registration) } // the system says goodbye for us
        registration = nil
        LntmobileSetPeers("[]")
    }

    // The tablet has no page for other devices, so the port is only a placeholder
    // (9, discard) and the TXT record carries none: other copies offer no link to it.
    private func register(instance: String, service: String, txt json: String) {
        let record = Peers.record(from: json)
        var ref: DNSServiceRef?
        let err = DNSServiceRegister(&ref, 0, 0, instance, service, nil, nil, UInt16(9).bigEndian,
                                     UInt16(record.count), record, nil, nil)
        if err == kDNSServiceErr_NoError { registration = ref } else { NSLog("Peer register failed: \(err)") }
    }

    // A TXT record from the JSON object of strings the Go side gives.
    private static func record(from json: String) -> [UInt8] {
        var record = [UInt8]()
        if let data = json.data(using: .utf8),
           let fields = try? JSONSerialization.jsonObject(with: data) as? [String: String] {
            for (key, value) in fields.sorted(by: { $0.key < $1.key }) {
                let entry = Array("\(key)=\(value)".utf8.prefix(255))
                record.append(UInt8(entry.count))
                record.append(contentsOf: entry)
            }
        }
        return record
    }
}
