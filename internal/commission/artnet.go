package commission

// Other Art-Net nodes: every node that answers a broadcast ArtPoll, whoever made
// it (MA, ETC, ELC, ...), listed read-only beside the Luminex devices found over
// mDNS. ArtPoll only asks; nothing here changes a node.
//
// The poll needs the Art-Net port (UDP 6454), as Art-Net 4 nodes send their
// ArtPollReply to the poller on 6454. Holding it stops other Art-Net software on
// this computer opening it, so the first poll waits for the operator to ask; after
// that every scan polls again.

import (
	"fmt"
	"net"
	"net/http"
	"os"
	"sort"
	"time"

	"github.com/technickirl/lighting-network-tools/internal/artnet"
	"github.com/technickirl/lighting-network-tools/internal/luminex"
)

// ArtnetNode is one node that answered, its replies (one per group of ports) joined.
type ArtnetNode struct {
	IP        string       `json:"ip"`
	MAC       string       `json:"mac"`
	ShortName string       `json:"shortName"`
	LongName  string       `json:"longName"`
	Maker     string       `json:"maker"` // from the ESTA manufacturer ID; "" when the node sends none
	Firmware  string       `json:"firmware"`
	Report    string       `json:"report"`
	Kind      string       `json:"kind"` // node, console, media server, ...
	RDM       bool         `json:"rdm"`
	DHCP      bool         `json:"dhcp"`
	Ports     []ArtnetPort `json:"ports"`
	Listed    bool         `json:"listed"`   // the same device is in the Luminex device list
	SharedIP  bool         `json:"sharedIp"` // another node answered with the same address
}

// ArtnetPort is one DMX port of a node.
type ArtnetPort struct {
	Universe int    `json:"universe"` // the 15-bit port-address
	Address  string `json:"address"`  // Net:Sub-Net:Universe
	Output   bool   `json:"output"`
	Input    bool   `json:"input"`
	SACN     bool   `json:"sacn"`    // the output is fed by sACN
	Sending  bool   `json:"sending"` // data is going out
}

// ArtnetScan is the latest poll, as the page sees it.
type ArtnetScan struct {
	Asked   bool         `json:"asked"` // the operator has asked once: scans poll too
	Polling bool         `json:"polling"`
	At      int64        `json:"at"`
	Error   string       `json:"error"`
	Nodes   []ArtnetNode `json:"nodes"`
}

// artPoll sends the ArtPoll and returns the replies; a variable so tests can stand in.
var artPoll = func(wait time.Duration) ([]artnet.PollReply, error) {
	c, err := artnet.Shared()
	if err != nil {
		return nil, err
	}
	return c.Discover(artnetTargets(localIfaces(), os.Getenv("DEVICE_ARTNET_PORT") != ""), wait)
}

// artnetTargets is where the ArtPoll goes: the directed broadcast address of each
// of this computer's networks (255.255.255.255 leaves by one adapter only). With
// the test fakes on (DEVICE_ARTNET_PORT), also this computer's own addresses, as a
// fake bound to one address does not hear a broadcast.
func artnetTargets(ifaces []luminex.Iface, fakes bool) []string {
	var out []string
	seen := map[string]bool{}
	add := func(ip string) {
		if ip != "" && !seen[ip] {
			seen[ip] = true
			out = append(out, ip)
		}
	}
	for _, i := range ifaces {
		ip, mask := net.ParseIP(i.Address).To4(), net.ParseIP(i.Netmask).To4()
		if ip == nil || mask == nil {
			continue
		}
		b := make(net.IP, 4)
		for k := range b {
			b[k] = ip[k] | ^mask[k]
		}
		add(b.String())
	}
	if fakes {
		add("127.0.0.1")
		for _, i := range ifaces {
			if net.ParseIP(i.Address).To4() != nil {
				add(i.Address)
			}
		}
	}
	return out
}

var styles = map[byte]string{0: "node", 1: "console", 2: "media server", 3: "route", 4: "backup", 5: "config", 6: "visualiser"}

// artnetNodes joins the replies into one node each (by MAC, or by address when a
// node sends no MAC) and marks the ones already in the Luminex device list.
func artnetNodes(replies []artnet.PollReply, devices []luminex.Device) []ArtnetNode {
	listedMAC, listedIP := map[string]bool{}, map[string]bool{}
	for _, d := range devices {
		if d.MAC != "" {
			listedMAC[normMAC(d.MAC)] = true
		}
		listedIP[d.IP] = true
	}
	type entry struct {
		node  *ArtnetNode
		ports map[[2]int]bool // bind index, port: a repeated reply adds nothing
	}
	byKey := map[string]*entry{}
	var order []string
	for _, r := range replies {
		ip := r.IP.String()
		key := "mac " + normMAC(r.MAC)
		if r.MAC == "" {
			key = "ip " + ip
		}
		e := byKey[key]
		if e == nil {
			kind := styles[r.Style]
			if kind == "" {
				kind = "other"
			}
			e = &entry{node: &ArtnetNode{IP: ip, MAC: normMAC(r.MAC), ShortName: r.ShortName, LongName: r.LongName,
				Maker: artnet.Manufacturer(r.ESTA), Firmware: firmware(r.Firmware), Report: r.Report, Kind: kind,
				Ports: []ArtnetPort{}}, ports: map[[2]int]bool{}}
			e.node.Listed = (r.MAC != "" && listedMAC[normMAC(r.MAC)]) || (r.MAC == "" && listedIP[ip])
			byKey[key] = e
			order = append(order, key)
		}
		n := e.node
		n.RDM = n.RDM || r.RDM
		n.DHCP = n.DHCP || r.DHCP
		for i, p := range r.Ports {
			if e.ports[[2]int{r.BindIndex, i}] {
				continue
			}
			e.ports[[2]int{r.BindIndex, i}] = true
			pa := uint16(p.Address)
			n.Ports = append(n.Ports, ArtnetPort{Universe: int(pa), Address: netSubUni(pa),
				Output: p.Output, Input: p.Input, SACN: p.SACN, Sending: p.Sending})
		}
	}
	out := make([]ArtnetNode, 0, len(order))
	perIP := map[string]int{}
	for _, k := range order {
		out = append(out, *byKey[k].node)
		perIP[byKey[k].node.IP]++
	}
	for i := range out {
		out[i].SharedIP = perIP[out[i].IP] > 1
	}
	sort.SliceStable(out, func(a, b int) bool {
		x, y := net.ParseIP(out[a].IP).To4(), net.ParseIP(out[b].IP).To4()
		if x == nil || y == nil {
			return out[a].IP < out[b].IP
		}
		for k := 0; k < 4; k++ {
			if x[k] != y[k] {
				return x[k] < y[k]
			}
		}
		return false
	})
	return out
}

// firmware is VersInfo as major.minor, which is how a LumiNode fills it (0x0209 on
// v2.9.1). Other makers number it as they like, so it is only shown.
func firmware(v uint16) string {
	if v == 0 {
		return ""
	}
	return fmt.Sprintf("%d.%d", v>>8, v&0xFF)
}

func netSubUni(pa uint16) string { return fmt.Sprintf("%d:%d:%d", pa>>8&0x7F, pa>>4&0xF, pa&0xF) }

// pollArtnet sends one ArtPoll and records what answered. A poll already running is enough.
func pollArtnet() {
	state.mu.Lock()
	a := &state.artnet
	if a.Polling {
		state.mu.Unlock()
		return
	}
	a.Asked, a.Polling, a.Error = true, true, ""
	state.mu.Unlock()
	notify()

	replies, err := artPoll(3 * time.Second)

	state.mu.Lock()
	if err != nil {
		a.Error = err.Error()
	} else {
		a.Nodes, a.At = artnetNodes(replies, state.devices), nowMs()
	}
	a.Polling = false
	state.mu.Unlock()
	notify()
}

func handleArtPoll(w http.ResponseWriter, r *http.Request) {
	go pollArtnet()
	writeJSON(w, 202, map[string]bool{"ok": true})
}
