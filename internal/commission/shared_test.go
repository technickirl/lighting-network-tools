package commission

import (
	"github.com/technickirl/lighting-network-tools/internal/luminex"
	"net"
	"net/http"
	"sort"
	"strings"
	"sync"
	"testing"
)

func sharedFixture(t *testing.T) []luminex.Device {
	t.Helper()
	oldCheck := checkShared
	checkShared = func() bool { return true }
	oldState := state.devices
	t.Cleanup(func() { checkShared, state.devices = oldCheck, oldState })
	return []luminex.Device{
		{ID: "A", Serial: "A", IP: "192.168.1.30", Prefix: 16, APIKind: "luminode", Reachable: true},
		{ID: "B", Serial: "B", IP: "192.168.1.30", Prefix: 16, APIKind: "luminode", Reachable: true},
		{ID: "C", Serial: "C", IP: "192.168.1.30", Prefix: 16, APIKind: "gen1", Reachable: true},
		{ID: "D", Serial: "D", IP: "192.168.1.31", Prefix: 16, APIKind: "luminode", Reachable: true},
	}
}

func TestMarkShared(t *testing.T) {
	devs := sharedFixture(t)
	markShared(devs, map[string]string{"A": "[fe80::a%254]", "B": "[fe80::b%254]", "C": ""}, nil)
	if !devs[0].SharedIP || devs[0].APIHost() != "[fe80::a%254]" || !devs[0].Reachable {
		t.Errorf("a shared device with a route: %+v", devs[0])
	}
	if !devs[2].SharedIP || devs[2].Reachable || !strings.Contains(devs[2].ReachReason, "does not answer over IPv6") {
		t.Errorf("a shared device with no route: %+v", devs[2])
	}
	if devs[3].SharedIP || devs[3].APIHost() != "192.168.1.31" {
		t.Errorf("a device on its own: %+v", devs[3])
	}
	// One moves away and the other two stop sharing; the next device keeps its own address as the host.
	devs = devs[:2]
	devs[0].IP = "192.168.1.40"
	markShared(devs, nil, nil)
	if devs[0].SharedIP || devs[0].LinkRoute != "" || devs[0].APIHost() != "192.168.1.40" {
		t.Errorf("no longer shared: %+v", devs[0])
	}
}

func TestSharedDeviceRequestsUseItsRoute(t *testing.T) {
	d := luminex.Device{IP: "192.168.1.30", APIKind: "luminode", LinkRoute: "[fe80::a%254]"}
	_, rq := ipRequests(d, IPPlan{IP: "192.168.12.1", Netmask: "255.255.0.0", Gateway: "0.0.0.0"})
	if !strings.Contains(rq.URL, "[fe80::a%254]") {
		t.Errorf("the IP change should go over IPv6: %s", rq.URL)
	}
	if p := kinds["luminode"].probe(d.APIHost()); !strings.Contains(p.URL, "[fe80::a%254]") {
		t.Errorf("the auth probe should go over IPv6: %s", p.URL)
	}
}

func TestSharedDeviceWithNoRouteIsRefused(t *testing.T) {
	devs := sharedFixture(t)
	markShared(devs, map[string]string{"A": "[fe80::a%254]", "C": ""}, nil)
	state.mu.Lock()
	state.devices = devs
	state.mu.Unlock()
	if _, msg := lookup([]string{"A", "D"}); msg != "" {
		t.Errorf("a device with a route, and one on its own, should be accepted: %q", msg)
	}
	if _, msg := lookup([]string{"C"}); !strings.Contains(msg, "Connect it on its own") {
		t.Errorf("a shared device with no route should be refused: %q", msg)
	}
	if locked, why := Locked("192.168.1.30"); !locked || why != sharedMsg {
		t.Errorf("Configure writes to a shared address should be locked: %v %q", locked, why)
	}
	if locked, _ := Locked("192.168.1.31"); locked {
		t.Error("an address only one device has should not be locked")
	}
}

func TestResolveRouteChecksTheSerial(t *testing.T) {
	ifaces, err := net.Interfaces()
	if err != nil || len(ifaces) == 0 {
		t.Skip("no interfaces here")
	}
	old := localIfaces
	localIfaces = func() []luminex.Iface { return []luminex.Iface{{Name: ifaces[0].Name}} }
	t.Cleanup(func() { localIfaces = old })
	f := &fakeNode{info: map[string]any{"serial": "LUM669433015"}}
	d := nodeFor(t, f)
	d.MAC = "d0:69:9e:7d:59:4e"
	route := resolveRoute(d)
	if !strings.HasPrefix(route, "[fe80::d269:9eff:fe7d:594e%25") {
		t.Errorf("expected a route: %q", route)
	}
	d.Serial = "SOMEONE ELSE"
	if route := resolveRoute(d); route != "" {
		t.Errorf("another serial should not count: %q", route)
	}
	d.APIKind = "gen1"
	if route := resolveRoute(d); route != "" {
		t.Errorf("Gen1 has no route: %q", route)
	}
}

// A laptop, console or router on a node's address is not in the scan, so only asking the address shows it.
func TestFindRoutesSpotsAnotherMakeOnTheAddress(t *testing.T) {
	devs := sharedFixture(t)
	devs = append(devs,
		luminex.Device{ID: "E", Serial: "E", IP: "192.168.1.32", APIKind: "gen2", Reachable: true},     // a router answers there
		luminex.Device{ID: "F", Serial: "F", IP: "192.168.1.33", APIKind: "luminode", Reachable: true}, // nothing answers, IPv6 does
		luminex.Device{ID: "G", Serial: "G", IP: "192.168.1.34", APIKind: "luminode", Reachable: true}, // off: no answer anywhere
		luminex.Device{ID: "H", Serial: "H", IP: "192.168.1.35", APIKind: "luminode", Reachable: true}, // a page answers, no IPv6
	)
	heardAt := map[string]heard{"D": heardSelf, "E": heardOther, "F": heardNone, "G": heardNone, "H": heardOther}
	routeOf := map[string]string{"A": "[fe80::a%254]", "B": "[fe80::b%254]", "E": "[fe80::e%254]", "F": "[fe80::f%254]"}
	var asked []string
	var mu sync.Mutex
	oldAsk, oldFind := askIPv4, findRoute
	askIPv4 = func(d luminex.Device) heard {
		mu.Lock()
		asked = append(asked, d.ID)
		mu.Unlock()
		return heardAt[d.ID]
	}
	findRoute = func(d luminex.Device) string { return routeOf[d.ID] }
	t.Cleanup(func() { askIPv4, findRoute = oldAsk, oldFind })

	routes, clashes := findRoutes(devs)
	sort.Strings(asked)
	if strings.Join(asked, "") != "DEFGH" { // A, B, C share among themselves; C is Gen1 anyway
		t.Errorf("asked over IPv4: %v", asked)
	}
	want := map[string]string{"E": "192.168.1.32", "F": "192.168.1.33", "H": "192.168.1.35"}
	if len(clashes) != len(want) {
		t.Errorf("clashes: %v", clashes)
	}
	for id, ip := range want {
		if clashes[id] != ip {
			t.Errorf("clash for %s: %q", id, clashes[id])
		}
	}
	markShared(devs, routes, clashes)
	byID := map[string]luminex.Device{}
	for _, d := range devs {
		byID[d.ID] = d
	}
	if d := byID["E"]; !d.SharedIP || !d.OtherOnIP || d.APIHost() != "[fe80::e%254]" || !d.Reachable {
		t.Errorf("another make on the address, with a route: %+v", d)
	}
	if d := byID["F"]; !d.OtherOnIP || d.APIHost() != "[fe80::f%254]" {
		t.Errorf("silent address, with a route: %+v", d)
	}
	if d := byID["G"]; d.SharedIP || d.APIHost() != "192.168.1.34" {
		t.Errorf("a device that answers nowhere is left alone: %+v", d)
	}
	if d := byID["H"]; !d.OtherOnIP || d.Reachable || !strings.Contains(d.ReachReason, "Another device answers") {
		t.Errorf("another make on the address, no route: %+v", d)
	}
	if d := byID["A"]; d.OtherOnIP || !d.SharedIP {
		t.Errorf("two listed devices sharing are not another make: %+v", d)
	}

	state.mu.Lock()
	state.devices = devs
	state.mu.Unlock()
	if locked, why := Locked("192.168.1.32"); !locked || why != sharedMsg {
		t.Errorf("Configure writes to a clashing address should be locked: %v %q", locked, why)
	}
	if _, msg := lookup([]string{"H"}); !strings.Contains(msg, "another device answers") {
		t.Errorf("a clash with no route should be refused: %q", msg)
	}
	if _, msg := lookup([]string{"E"}); msg != "" {
		t.Errorf("a clash with a route should be accepted: %q", msg)
	}

	// Moved to a free address: the clash no longer holds, back to IPv4.
	devs[4].IP = "192.168.1.50"
	markShared(devs, routes, clashes)
	if d := devs[4]; d.SharedIP || d.OtherOnIP || d.APIHost() != "192.168.1.50" {
		t.Errorf("after moving off the clash: %+v", d)
	}
}

func TestProbeIPv4KnowsTheDevice(t *testing.T) {
	for _, tc := range []struct {
		name string
		info map[string]any
		want heard
	}{
		{"its own serial", map[string]any{"serial": "LUM669433015"}, heardSelf},
		{"its MAC", map[string]any{"serial": "0042", "mac_address": "D0-69-9E-7D-59-4E"}, heardSelf},
		{"another serial", map[string]any{"serial": "LUM000000001"}, heardOther},
	} {
		t.Run(tc.name, func(t *testing.T) {
			d := nodeFor(t, &fakeNode{info: tc.info})
			d.MAC = "d0:69:9e:7d:59:4e"
			if got := probeIPv4(d); got != tc.want {
				t.Errorf("got %v, want %v", got, tc.want)
			}
		})
	}
	t.Run("a router's page", func(t *testing.T) {
		f := newWire(t, func(w http.ResponseWriter, r *http.Request) { w.Write([]byte("<html>login</html>")) })
		if got := probeIPv4(luminex.Device{Serial: "LUM1", IP: f.addr(), APIKind: "luminode"}); got != heardOther {
			t.Errorf("got %v", got)
		}
	})
	t.Run("a password", func(t *testing.T) {
		f := newWire(t, answer(401))
		if got := probeIPv4(luminex.Device{Serial: "LUM1", IP: f.addr(), APIKind: "gen2"}); got != heardSelf {
			t.Errorf("a refusal proves nothing, so it stays on IPv4: %v", got)
		}
	})
	t.Run("nothing there", func(t *testing.T) {
		f := newWire(t, answer(200))
		addr := f.addr()
		f.srv.Close()
		if got := probeIPv4(luminex.Device{Serial: "LUM1", IP: addr, APIKind: "luminode"}); got != heardNone {
			t.Errorf("got %v", got)
		}
	})
}
