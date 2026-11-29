// fakeartnet pretends to be a few Art-Net nodes from other makers, for trying
// the device list's "Other Art-Net nodes" section and their RDM page without
// them. Every node answers an ArtPoll; one, "Stage RDM" at the fake's own
// address (127.0.0.1), also answers RDM for the fixtures on its ports. No DMX.
//
//	go run ./cmd/fakeartnet
//	DEVICE_ARTNET_PORT=6455 go run ./luminex-commission-go
//
// It listens on 127.0.0.1:6455, as the tool holds 6454, and only ever answers
// whoever polled it. The names, addresses and MACs are made up; each maker is
// only its ESTA manufacturer ID, which is how a real node names its maker.
package main

import (
	"flag"
	"fmt"
	"net"
	"os"
	"os/signal"
	"strconv"

	"github.com/technickirl/lighting-network-tools/internal/artnet"
)

func out(pas ...artnet.PortAddress) []artnet.PollPort {
	var p []artnet.PollPort
	for i, pa := range pas {
		p = append(p, artnet.PollPort{Output: true, Address: pa, Sending: i%2 == 0})
	}
	return p
}

// nodes is what answers: one reply per group of up to four ports, as on a real node.
// A reply with no IP is the fake's own address, where RDM reaches it.
var nodes = []artnet.PollReply{
	{BindIndex: 1, ShortName: "Stage RDM", LongName: "Fake 4 port RDM node", ESTA: 0x5377, MAC: "02:00:00:0a:00:05", Firmware: 0x0104, RDM: true,
		Report: "#0001 [77] RDM ready", Ports: []artnet.PollPort{{Output: true, Address: 17, Sending: true}, {Output: true, Address: 17, Sending: true},
			{Output: true, Address: 18, RDMOff: true}, {Output: true, Address: 19, Sending: true}}}, // one reply: one Net and Sub-Net
	{IP: net.IPv4(10, 0, 10, 1), BindIndex: 1, ShortName: "FOH 8port", LongName: "Fake 8 port node FOH", ESTA: 0x4D41, MAC: "02:00:00:0a:00:01",
		Firmware: 0x0105, RDM: true, Report: "#0001 [1234] Power On Tests successful", Ports: out(1, 2, 3, 4)},
	{IP: net.IPv4(10, 0, 10, 1), BindIndex: 2, ShortName: "FOH 8port", LongName: "Fake 8 port node FOH", ESTA: 0x4D41, MAC: "02:00:00:0a:00:01",
		Firmware: 0x0105, RDM: true, Report: "#0001 [1234] Power On Tests successful", Ports: out(5, 6, 7, 8)},
	{IP: net.IPv4(10, 0, 10, 2), BindIndex: 1, ShortName: "Dimmer gw", LongName: "Fake 2 port gateway", ESTA: 0x6574, MAC: "02:00:00:0a:00:02",
		Firmware: 0x0302, Ports: []artnet.PollPort{{Output: true, Address: 0x0010, SACN: true, Sending: true}, {Input: true, Address: 0x0011}}},
	{IP: net.IPv4(10, 0, 10, 3), BindIndex: 1, ShortName: "Truss 1", LongName: "Fake 4 port node", ESTA: 0x656C, MAC: "02:00:00:0a:00:03",
		Firmware: 0x0201, RDM: true, DHCP: true, Ports: out(21, 22, 23, 24)},
	{IP: net.IPv4(10, 0, 10, 3), BindIndex: 1, ShortName: "Truss 2", LongName: "Fake 4 port node, same address", ESTA: 0x656C, MAC: "02:00:00:0a:00:04",
		Firmware: 0x0201, Ports: out(25, 26)},
	{IP: net.IPv4(10, 0, 10, 50), BindIndex: 1, ShortName: "Backup desk", LongName: "Fake console", ESTA: 0x1111, Style: 1, MAC: "02:00:00:0a:00:32"},
}

// fixture is a made-up fixture with a development-range UID (0x7FF0-0x7FFF).
func fixture(n uint32, model, label string, start uint16, footprint uint16, mode string) *artnet.FakeFixture {
	return &artnet.FakeFixture{UID: artnet.UID(0x7FF1)<<32 | artnet.UID(n), Manufacturer: "Fake Fixtures", Model: model, ModelID: 0x0100 + uint16(n&0xF),
		Category: 0x0101, Label: label, Software: "1.2", Start: start, Personality: 1, Sensors: 1,
		Personalities: []artnet.FakePersonality{{Footprint: footprint, Name: mode}, {Footprint: footprint / 2, Name: "basic"}}}
}

// fixtures is what Stage RDM has on its lines: Art-Net 17 on ports 1 and 2 (port
// 2's are SharedPorts), 19 on port 4, with two fixtures sharing channels.
func fixtures() map[artnet.PortAddress][]*artnet.FakeFixture {
	return map[artnet.PortAddress][]*artnet.FakeFixture{
		17: {fixture(0x01, "Wash", "Wash 1", 1, 16, "16 ch"), fixture(0x02, "Wash", "Wash 2", 17, 16, "16 ch"), fixture(0x03, "Wash", "Wash 3", 17, 16, "16 ch")},
		19: {fixture(0x20, "Profile", "Spot 1", 1, 24, "24 ch").WithVortexParams(), fixture(0x21, "Profile", "Spot 2", 25, 24, "24 ch")},
	}
}

func main() {
	addr := flag.String("listen", "127.0.0.1", "address to listen on")
	port := flag.Int("port", 6455, "UDP port (the tool holds 6454)")
	flag.Parse()

	f, err := artnet.ServeFake(net.JoinHostPort(*addr, strconv.Itoa(*port)), fixtures(), func(pa artnet.PortAddress) bool { return pa == 17 || pa == 19 })
	if err != nil {
		fmt.Fprintln(os.Stderr, "fakeartnet:", err)
		os.Exit(1)
	}
	f.Lock()
	f.Poll = nodes
	f.SharedPorts = map[artnet.PortAddress][][]*artnet.FakeFixture{17: {{
		fixture(0x10, "Wash", "Wash 4", 33, 16, "16 ch"), fixture(0x11, "Wash", "Wash 5", 49, 16, "16 ch")}}}
	f.Unlock()
	macs := map[string]bool{}
	for _, n := range nodes {
		macs[n.MAC] = true
	}
	fmt.Printf("fakeartnet: %d made-up node(s) answering ArtPoll on %s\n", len(macs), f.Addr())
	fmt.Println("  run the tool with DEVICE_ARTNET_PORT=" + strconv.Itoa(*port) + " and press Find Art-Net nodes")
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, os.Interrupt)
	<-stop
	f.Close()
}
