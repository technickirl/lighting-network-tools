// The scan's device browser on iOS. Our Go code normally opens its own mDNS
// socket on UDP 5353; iOS only allows that to apps Apple has given the multicast
// entitlement, but any app with NSBonjourServices may browse through NWBrowser.
// Each Luminex device's TXT record already holds its IP, serial and type, so
// no resolve step is needed.
//
// NWBrowser answers from the system's mDNS cache, which can keep listing a device
// that went down for a minute or more. When a job sees that (the device stopped
// answering but is still listed), Go calls reconfirm, and the system re-checks
// the record and drops it if the device does not answer.

import dnssd
import Foundation
import Lntmobile
import Network

final class BonjourBrowser: NSObject, LntmobileBrowserProtocol {
    static let service = "_luminex._tcp"

    private let lock = NSLock()
    // The interfaces each instance was last seen on, for reconfirm.
    private var interfaces: [String: Set<UInt32>] = [:]

    // Called from a Go goroutine, never the main thread: blocking here is fine.
    func browse(_ millis: Int) -> String {
        let found = NSMutableDictionary()
        let browser = NWBrowser(
            for: .bonjourWithTXTRecord(type: Self.service, domain: "local."),
            using: NWParameters())
        browser.browseResultsChangedHandler = { [weak self] results, _ in
            guard let self else { return }
            self.lock.lock()
            defer { self.lock.unlock() }
            for result in results {
                guard case let .service(name, _, _, interface) = result.endpoint else { continue }
                var txt: [String: String] = [:]
                if case let .bonjour(record) = result.metadata { txt = record.dictionary }
                found[name] = ["instance": name, "port": 0, "txt": txt]
                if let index = interface?.index { self.interfaces[name, default: []].insert(UInt32(index)) }
            }
        }
        browser.stateUpdateHandler = { state in
            if case let .failed(error) = state { NSLog("Bonjour browse failed: \(error)") }
            if case let .waiting(error) = state { NSLog("Bonjour browse waiting: \(error)") }
        }
        browser.start(queue: DispatchQueue(label: "bonjour"))
        Thread.sleep(forTimeInterval: Double(millis) / 1000)
        browser.cancel()

        lock.lock()
        let list = found.allValues
        lock.unlock()
        guard let data = try? JSONSerialization.data(withJSONObject: list),
              let json = String(data: data, encoding: .utf8) else { return "[]" }
        return json
    }

    // Asks mDNSResponder to verify the PTR record that lists instance, on every
    // interface it was seen on (0, any, if none is known). The record goes from the
    // cache within seconds unless the device answers.
    func reconfirm(_ instance: String?) {
        guard let instance, !instance.isEmpty else { return }
        var rdata = [UInt8]()
        for label in [instance, "_luminex", "_tcp", "local"] {
            let bytes = Array(label.utf8.prefix(63))
            rdata.append(UInt8(bytes.count))
            rdata.append(contentsOf: bytes)
        }
        rdata.append(0)
        lock.lock()
        let indexes = interfaces[instance] ?? [0]
        lock.unlock()
        for index in indexes {
            let err = DNSServiceReconfirmRecord(0, index, Self.service + ".local.",
                                                UInt16(kDNSServiceType_PTR), UInt16(kDNSServiceClass_IN),
                                                UInt16(rdata.count), rdata)
            if err != kDNSServiceErr_NoError { NSLog("reconfirm \(instance) on \(index): \(err)") }
        }
    }
}
