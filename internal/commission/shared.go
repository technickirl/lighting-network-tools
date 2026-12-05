package commission

// Devices that share an IP address. LumiNodes usually leave a hire company all on one address, and a request to that
// address reaches only the device this computer's ARP cache points at, so the tool cannot choose which one it talks to.
//
// Each device also has an IPv6 link-local address made from its own MAC, so a request sent there can only reach that
// device, with no admin rights and no temporary addresses. LumiNode 12 (v2.9.1) and GigaCore 16tf (v1.9.2) answer on it;
// a GigaCore 12 Gen1 (v3.1.4) does not, so a shared device with no such route is refused until it is connected on its own.
//
// IPv4 stays the normal route: it is no faster, and every device has it. The IPv6 route is only used while an address is
// shared, and goes away with the next scan that finds the address unshared.
//
// A scan lists only Luminex devices, so a laptop, console or router on a device's address is not counted by
// sharedCounts, and requests to the address reach whichever of the two the ARP cache points at. So each scan also asks
// every listed node and Gen2 switch at its IPv4 address who it is (one GET, the probe findAuth sends anyway). If
// something else answers, or nothing does, the device is treated as sharing its address with that other device
// (OtherOnIP), and reached over IPv6 when it answers there.

import (
	"encoding/json"
	"fmt"
	"github.com/technickirl/lighting-network-tools/internal/luminex"
	"net"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"
)

// The test fakes all answer on this computer's address, so they would always look as if they shared one.
var checkShared = func() bool { return os.Getenv("DEVICE_PORT") == "" }

// findRoute is a variable so tests can stand in for the network.
var findRoute = resolveRoute

const sharedMsg = "Address shared: a change could reach the wrong device. Fix that first."

func sharedCounts(devs []luminex.Device) map[string]int {
	n := map[string]int{}
	for _, d := range devs {
		if d.IP != "" {
			n[d.IP]++
		}
	}
	return n
}

// resolveRoute finds d's IPv6 link-local address, on whichever of this computer's adapters it answers, as a host for a
// URL. It returns "" if there is none. A refusal counts, as the address is made from the device's own MAC; a reply naming
// another serial does not.
func resolveRoute(d luminex.Device) string {
	path := map[string]string{"luminode": "/api/deviceinfo", "gen2": "/api/device"}[d.APIKind]
	ll := luminex.LinkLocalFromMAC(d.MAC)
	if path == "" || ll == "" {
		return ""
	}
	tried := map[string]bool{}
	for _, i := range localIfaces() {
		if tried[i.Name] {
			continue
		}
		tried[i.Name] = true
		iface, err := net.InterfaceByName(i.Name)
		if err != nil {
			continue
		}
		host := fmt.Sprintf("[%s%%25%d]", ll, iface.Index)
		r, err := deviceFetch("GET", base(host)+path, "", "", nil, 2500*time.Millisecond)
		if err != nil {
			continue
		}
		if luminex.Denied(r.Status) {
			return host
		}
		var got struct {
			Serial string `json:"serial"`
		}
		if r.Status == http.StatusOK && json.Unmarshal([]byte(r.Text), &got) == nil && strings.EqualFold(got.Serial, d.Serial) {
			return host
		}
	}
	return ""
}

// heard is how a device's IPv4 address answered its probe.
type heard int

const (
	heardSelf  heard = iota // named the device's serial or MAC, or asked for a password (which proves nothing either way)
	heardNone               // no answer at all: nothing there, or something with no web server
	heardOther              // answered, but not as this device: another serial, a 404, a web page
)

// askIPv4 is a variable so tests can stand in for the network.
var askIPv4 = probeIPv4

// probeIPv4 sends d's auth probe, with no credentials, to its IPv4 address. Only nodes and Gen2 switches are asked:
// their probe names the serial. Gen1's does not, and Gen1 has no IPv6 route to fall back on.
func probeIPv4(d luminex.Device) heard {
	p := kinds[d.APIKind].probe(d.IP)
	r, err := deviceFetch(p.Method, p.URL, "", "", nil, 2500*time.Millisecond)
	switch {
	case err != nil:
		return heardNone
	case luminex.Denied(r.Status):
		return heardSelf
	case namesDevice(d, r):
		return heardSelf
	}
	return heardOther
}

// namesDevice says whether a node's /api/deviceinfo or a Gen2 switch's /api/device reply names d.
func namesDevice(d luminex.Device, r *luminex.Response) bool {
	var got struct {
		Serial string `json:"serial"`
		MAC    string `json:"mac_address"`
	}
	if r.Status != http.StatusOK || json.Unmarshal([]byte(r.Text), &got) != nil {
		return false
	}
	return (d.Serial != "" && strings.EqualFold(strings.TrimSpace(got.Serial), d.Serial)) ||
		(d.MAC != "" && got.MAC != "" && normMAC(got.MAC) == normMAC(d.MAC))
}

// clashCheck says whether something other than d holds d's IPv4 address, and d's IPv6 route if so. A device that does
// not answer over IPv4 or IPv6 is left alone: it may just be off, and a job says so when it tries.
func clashCheck(d luminex.Device) (clash bool, route string) {
	switch askIPv4(d) {
	case heardNone:
		route = findRoute(d)
		return route != "", route
	case heardOther:
		return true, findRoute(d)
	}
	return false, ""
}

// findRoutes looks up a route for every device that shares its address, and checks every other node and Gen2 switch
// for a device of another make on its address (clashes: device id -> the address).
func findRoutes(devs []luminex.Device) (routes, clashes map[string]string) {
	counts := sharedCounts(devs)
	routes, clashes = map[string]string{}, map[string]string{}
	var mu sync.Mutex
	var wg sync.WaitGroup
	for _, d := range devs {
		switch {
		case counts[d.IP] >= 2:
			wg.Add(1)
			go func(d luminex.Device) {
				defer wg.Done()
				route := findRoute(d)
				luminex.Warnf("[%s] shares %s with another device; IPv6 route: %q", d.Serial, d.IP, route)
				mu.Lock()
				routes[d.ID] = route
				mu.Unlock()
			}(d)
		case d.IP != "" && d.Reachable && (d.APIKind == "luminode" || d.APIKind == "gen2") && (d.Serial != "" || d.MAC != ""):
			wg.Add(1)
			go func(d luminex.Device) {
				defer wg.Done()
				clash, route := clashCheck(d)
				if !clash {
					return
				}
				luminex.Warnf("[%s] something else answers at %s; IPv6 route: %q", d.Serial, d.IP, route)
				mu.Lock()
				routes[d.ID], clashes[d.ID] = route, d.IP
				mu.Unlock()
			}(d)
		}
	}
	wg.Wait()
	return routes, clashes
}

// otherAt says whether a listed device at ip has something of another make on its address.
func otherAt(devs []luminex.Device, ip string) bool {
	for _, d := range devs {
		if d.IP == ip && d.OtherOnIP {
			return true
		}
	}
	return false
}

// markShared flags the devices that share an address and how each can be reached. No network: routes and clashes
// come from findRoutes. A clash only holds while the device is still on the address it was found on.
func markShared(devs []luminex.Device, routes, clashes map[string]string) {
	if !checkShared() {
		return
	}
	counts := sharedCounts(devs)
	for i := range devs {
		d := &devs[i]
		other := counts[d.IP] < 2 && d.IP != "" && clashes[d.ID] == d.IP
		if counts[d.IP] < 2 && !other {
			if d.SharedIP { // it no longer shares: back to the normal route
				*d = enrich(*d)
				d.SharedIP, d.OtherOnIP, d.LinkRoute = false, false, ""
			}
			continue
		}
		d.SharedIP, d.OtherOnIP, d.LinkRoute = true, other, routes[d.ID]
		switch {
		case d.LinkRoute != "":
			d.Reachable, d.ReachVia, d.ReachReason, d.ReachFix, d.ReachWarning = true, "IPv6 link-local", "", "", ""
		case other:
			d.Reachable, d.ReachVia, d.ReachWarning = false, "", ""
			d.ReachReason = fmt.Sprintf("Another device answers at %s, and this one does not answer over IPv6.", d.IP)
			d.ReachFix = "Move the other device or connect this one on its own, then Scan."
		default:
			d.Reachable, d.ReachVia, d.ReachWarning = false, "", ""
			d.ReachReason = fmt.Sprintf("It shares %s and does not answer over IPv6.", d.IP)
			d.ReachFix = "Connect it on its own, then Scan."
		}
	}
}
