package commission

import (
	"encoding/json"
	"errors"
	"net"
	"reflect"
	"sync/atomic"
	"testing"
	"time"

	"github.com/technickirl/lighting-network-tools/internal/artnet"
	"github.com/technickirl/lighting-network-tools/internal/luminex"
)

// Made-up nodes: a two-reply node from one maker, one from another sharing its
// address, a Luminex node already in the device list, and one with no MAC.
func testReplies() []artnet.PollReply {
	out := func(pa artnet.PortAddress) []artnet.PollPort {
		return []artnet.PollPort{{Output: true, Address: pa, Sending: true}}
	}
	return []artnet.PollReply{
		{IP: net.IPv4(10, 0, 0, 20), BindIndex: 1, ShortName: "Stage L", LongName: "Stage left node", ESTA: 0x656C, MAC: "02:00:00:00:00:20", Firmware: 0x0103, Ports: out(1), RDM: true},
		{IP: net.IPv4(10, 0, 0, 20), BindIndex: 2, ShortName: "Stage L", LongName: "Stage left node", ESTA: 0x656C, MAC: "02:00:00:00:00:20", Firmware: 0x0103, Ports: out(0x0102)},
		{IP: net.IPv4(10, 0, 0, 20), BindIndex: 2, ShortName: "Stage L", ESTA: 0x656C, MAC: "02:00:00:00:00:20", Ports: out(0x0102)}, // the same reply again
		{IP: net.IPv4(10, 0, 0, 20), BindIndex: 1, ShortName: "Dimmer gw", ESTA: 0x6574, MAC: "02:00:00:00:00:21", Ports: out(7)},
		{IP: net.IPv4(10, 0, 0, 3), BindIndex: 1, ShortName: "LumiNode 4", ESTA: artnet.Luminex, MAC: "02:00:00:00:00:03", Ports: out(1)},
		{IP: net.IPv4(10, 0, 0, 9), ShortName: "Old node", Style: 1, DHCP: true},
	}
}

func TestArtnetNodesJoinsAndMarks(t *testing.T) {
	devices := []luminex.Device{{ID: "LUM1", IP: "10.0.0.3", MAC: "02-00-00-00-00-03"}}
	nodes := artnetNodes(testReplies(), devices)
	if len(nodes) != 4 {
		t.Fatalf("got %d nodes: %+v", len(nodes), nodes)
	}
	// Sorted by address; the two at .20 in the order they answered.
	var ips []string
	for _, n := range nodes {
		ips = append(ips, n.IP+" "+n.ShortName)
	}
	if want := []string{"10.0.0.3 LumiNode 4", "10.0.0.9 Old node", "10.0.0.20 Stage L", "10.0.0.20 Dimmer gw"}; !reflect.DeepEqual(ips, want) {
		t.Errorf("order %v", ips)
	}
	lx, old, elc, etc := nodes[0], nodes[1], nodes[2], nodes[3]
	if !lx.Listed || old.Listed || elc.Listed || lx.Maker != "Luminex" {
		t.Errorf("listed: luminex %v old %v elc %v", lx.Listed, old.Listed, elc.Listed)
	}
	want := []ArtnetPort{{Universe: 1, Address: "0:0:1", Output: true, Sending: true}, {Universe: 0x0102, Address: "1:0:2", Output: true, Sending: true}}
	if !reflect.DeepEqual(elc.Ports, want) || elc.Maker != "ELC" || elc.Firmware != "1.3" || !elc.RDM || elc.LongName != "Stage left node" {
		t.Errorf("joined node %+v", elc)
	}
	if !elc.SharedIP || !etc.SharedIP || lx.SharedIP || etc.Maker != "ETC" {
		t.Errorf("shared address: %v %v %v", elc.SharedIP, etc.SharedIP, lx.SharedIP)
	}
	if old.MAC != "" || old.Maker != "" || old.Kind != "console" || !old.DHCP || old.Ports == nil || len(old.Ports) != 0 {
		t.Errorf("node with no MAC %+v", old)
	}
	// With no MAC, a node is matched to the device list by address.
	if n := artnetNodes(testReplies()[5:], []luminex.Device{{ID: "X", IP: "10.0.0.9"}}); !n[0].Listed {
		t.Error("no-MAC node at a listed address not marked")
	}
}

func TestArtnetTargets(t *testing.T) {
	ifaces := []luminex.Iface{{Address: "192.168.1.5", Netmask: "255.255.255.0"}, {Address: "2.0.0.9", Netmask: "255.0.0.0"}, {Address: "bad"}}
	if got := artnetTargets(ifaces, false); !reflect.DeepEqual(got, []string{"192.168.1.255", "2.255.255.255"}) {
		t.Errorf("targets %v", got)
	}
	if got := artnetTargets(ifaces, true); !reflect.DeepEqual(got, []string{"192.168.1.255", "2.255.255.255", "127.0.0.1", "192.168.1.5", "2.0.0.9"}) {
		t.Errorf("targets with fakes %v", got)
	}
}

// standInPoll replaces the ArtPoll for one test and counts the polls.
func standInPoll(t *testing.T, replies []artnet.PollReply, err error) *atomic.Int32 {
	t.Helper()
	var n atomic.Int32
	old := artPoll
	artPoll = func(time.Duration) ([]artnet.PollReply, error) { n.Add(1); return replies, err }
	state.mu.Lock()
	state.artnet = ArtnetScan{}
	state.mu.Unlock()
	t.Cleanup(func() {
		artPoll = old
		state.mu.Lock()
		state.artnet = ArtnetScan{}
		state.mu.Unlock()
	})
	return &n
}

func snapshotArtnet(t *testing.T) ArtnetScan {
	t.Helper()
	var s Snapshot
	if err := json.Unmarshal(snapshot(), &s); err != nil {
		t.Fatal(err)
	}
	return s.Artnet
}

func TestPollArtnetFillsTheSnapshot(t *testing.T) {
	if a := snapshotArtnet(t); a.Asked || a.Nodes == nil {
		t.Errorf("before any poll: %+v (nodes must be [] for the page)", a)
	}
	n := standInPoll(t, testReplies(), nil)
	pollArtnet()
	a := snapshotArtnet(t)
	if !a.Asked || a.Polling || a.At == 0 || a.Error != "" || len(a.Nodes) != 4 || n.Load() != 1 {
		t.Errorf("after a poll: %+v", a)
	}
}

func TestPollArtnetError(t *testing.T) {
	standInPoll(t, nil, errors.New("Art-Net port 6454 is in use by another program on this computer"))
	pollArtnet()
	if a := snapshotArtnet(t); a.Error == "" || a.Polling || !a.Asked {
		t.Errorf("%+v", a)
	}
}

// A scan polls only once the operator has asked, as the poll holds the Art-Net port.
func TestScanPollsOnlyOnceAsked(t *testing.T) {
	n := standInPoll(t, testReplies(), nil)
	oldScan, oldReach := scanFor, reachability
	scanFor = func(time.Duration) ([]luminex.Device, error) { return nil, nil }
	reachability = func(string, int) luminex.Reach { return luminex.Reach{} }
	t.Cleanup(func() { scanFor, reachability = oldScan, oldReach })

	doScan()
	time.Sleep(50 * time.Millisecond)
	if n.Load() != 0 {
		t.Fatalf("a scan polled before the operator asked")
	}
	pollArtnet()
	doScan()
	deadline := time.Now().Add(2 * time.Second)
	for n.Load() < 2 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if n.Load() != 2 {
		t.Errorf("polls after asking and one scan: %d, want 2", n.Load())
	}
	for snapshotArtnet(t).Polling && time.Now().Before(deadline) { // let the scan's poll finish before cleanup
		time.Sleep(10 * time.Millisecond)
	}
}
