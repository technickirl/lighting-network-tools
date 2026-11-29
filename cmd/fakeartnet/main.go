// fakeartnet pretends to be a few Art-Net nodes from other makers, for trying
// the device list's "Other Art-Net nodes" section without them. It answers an
// ArtPoll and nothing else (no DMX, no RDM).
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
var nodes = []artnet.PollReply{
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

func main() {
	addr := flag.String("listen", "127.0.0.1", "address to listen on")
	port := flag.Int("port", 6455, "UDP port (the tool holds 6454)")
	flag.Parse()

	f, err := artnet.ServeFake(net.JoinHostPort(*addr, strconv.Itoa(*port)), nil, func(artnet.PortAddress) bool { return false })
	if err != nil {
		fmt.Fprintln(os.Stderr, "fakeartnet:", err)
		os.Exit(1)
	}
	f.Lock()
	f.Poll = nodes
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
