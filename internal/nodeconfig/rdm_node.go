package nodeconfig

// Where a page's RDM requests go. A LumiNode is asked over its REST API which
// DMX ports have RDM on and at which Art-Net port-address (rdm_universe), and
// over Art-Net for the fixtures. Another maker's Art-Net node (MA, ETC, ELC, ...)
// has no API this tool knows, so everything goes over Art-Net: its ports and
// their port-addresses come from its ArtPollReply, the fixtures from
// ArtTodRequest and ArtRdm as for a LumiNode, and Rediscover is an ArtTodControl
// flush. RDM is turned on and off at such a node itself.
//
// The page asks for the second kind at /api/artnode/<ip>/rdm..., the same routes
// as /api/node/<ip>/rdm.... Its tab state is kept under "artnet:<ip>", apart from
// a LumiNode's at the same address.

import (
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/technickirl/lighting-network-tools/internal/artnet"
	"github.com/technickirl/lighting-network-tools/internal/luminex"
)

type rdmNode struct {
	ip  string
	art bool // another maker's Art-Net node: Art-Net only
}

const artKeyPrefix = "artnet:"

// key is where the node's RDM tab state is kept and pushed (rdm_state.go).
func (n rdmNode) key() string {
	if n.art {
		return artKeyPrefix + n.ip
	}
	return n.ip
}

// splitKey is key's reverse: the address, and whether it is an Art-Net node.
func splitKey(key string) (string, bool) {
	ip := strings.TrimPrefix(key, artKeyPrefix)
	return ip, ip != key
}

// artNode is what an Art-Net node says about itself in its ArtPollReply, and
// its RDM tab's rows.
type artNode struct {
	ShortName string    `json:"shortName"`
	LongName  string    `json:"longName"`
	Maker     string    `json:"maker"`
	Firmware  string    `json:"firmware"`
	MAC       string    `json:"mac"`
	Report    string    `json:"report"`
	RDM       bool      `json:"rdm"` // the node says it can do RDM
	Ports     []rdmPort `json:"-"`
	at        time.Time
}

// artNodePoll asks one node for its ArtPollReply; tests stand in for it.
var artNodePoll = func(ip string) ([]artnet.PollReply, error) {
	ctl, err := rdmController()
	if err != nil {
		return nil, err
	}
	return ctl.Poll(ip, artPollWait)
}

const (
	artPollWait   = 1200 * time.Millisecond
	artPortsFresh = 30 * time.Second // a request for a port reuses the node's last ArtPollReply for this long
)

var artNodes = struct {
	sync.Mutex
	m map[string]*artNode
}{m: map[string]*artNode{}}

// readArtNode polls the node and makes its RDM tab's rows: one per port-address
// its DMX outputs send to, numbered by its first port. Ports on one address are
// one row, as every RDM request to the address goes out on all their lines and
// the replies cannot be told apart. Ports are numbered in the order the node
// lists them, reply by reply (BindIndex 1, 2, ...).
func readArtNode(ip string) (*artNode, error) {
	replies, err := artNodePoll(ip)
	if err != nil {
		return nil, err
	}
	// A reply names its node's address. Keep the ones for this node, unless none
	// does (a node that fills the field wrongly still gets its tab).
	var own []artnet.PollReply
	for _, r := range replies {
		if r.IP.String() == ip {
			own = append(own, r)
		}
	}
	if len(own) > 0 {
		replies = own
	}
	if len(replies) == 0 {
		return nil, fmt.Errorf("%s did not answer an ArtPoll: is it on, and an Art-Net node?", ip)
	}
	sort.SliceStable(replies, func(a, b int) bool { return replies[a].BindIndex < replies[b].BindIndex })
	first := replies[0]
	n := &artNode{ShortName: first.ShortName, LongName: first.LongName, Maker: artnet.Manufacturer(first.ESTA),
		Firmware: firmwareText(first.Firmware), MAC: first.MAC, Report: first.Report, Ports: []rdmPort{}, at: time.Now()}
	type row struct {
		port  rdmPort
		phys  []int
		fedBy bool // an output fed by sACN
	}
	var rows []*row
	byPA := map[artnet.PortAddress]*row{}
	seen := map[string]bool{} // the same reply twice adds nothing
	phys := 0
	for _, r := range replies {
		k := fmt.Sprint(r.BindIndex, r.Ports)
		if seen[k] {
			continue
		}
		seen[k] = true
		n.RDM = n.RDM || r.RDM
		for _, p := range r.Ports {
			phys++
			if !p.Output {
				continue
			}
			on := r.RDM && !p.RDMOff
			x := byPA[p.Address]
			if x == nil {
				x = &row{port: rdmPort{Port: phys, IOType: "output", Universe: int(p.Address), Count: -1}}
				byPA[p.Address] = x
				rows = append(rows, x)
			}
			x.port.RDM = x.port.RDM || on
			x.fedBy = x.fedBy || p.SACN
			x.phys = append(x.phys, phys)
		}
	}
	for _, x := range rows {
		x.port.lines = len(x.phys)
		x.port.Name = "Port " + joinPorts(x.phys)
		if len(x.phys) > 1 {
			x.port.Name = "Ports " + joinPorts(x.phys)
		}
		x.port.Source = "Art-Net " + artnet.PortAddress(x.port.Universe).String()
		if x.fedBy {
			x.port.Source += ", fed by sACN"
		}
		n.Ports = append(n.Ports, x.port)
	}
	artNodes.Lock()
	artNodes.m[ip] = n
	artNodes.Unlock()
	return n, nil
}

// cachedArtNode is the node as last polled, polled again when that is old.
func cachedArtNode(ip string) (*artNode, error) {
	artNodes.Lock()
	n := artNodes.m[ip]
	artNodes.Unlock()
	if n != nil && time.Since(n.at) < artPortsFresh {
		return n, nil
	}
	return readArtNode(ip)
}

func firmwareText(v uint16) string {
	if v == 0 {
		return ""
	}
	return fmt.Sprintf("%d.%d", v>>8, v&0xFF)
}

// ports is the RDM tab's ports, each with how many fixtures the node lists on it.
func (n rdmNode) ports() ([]rdmPort, error) {
	if !n.art {
		return rdmPorts(n.ip)
	}
	node, err := readArtNode(n.ip)
	if err != nil {
		return nil, err
	}
	ports := append([]rdmPort(nil), node.Ports...)
	ctl, err := rdmController()
	if err != nil {
		return ports, nil // counts unknown; the tab says why Art-Net is not open
	}
	var wg sync.WaitGroup
	for i := range ports {
		if !ports[i].RDM {
			continue
		}
		wg.Add(1)
		go func(p *rdmPort) {
			defer wg.Done()
			if uids, err := artTod(ctl, n.ip, *p); err == nil {
				p.Count = len(uids)
			}
		}(&ports[i])
	}
	wg.Wait()
	return ports, nil
}

// artRow is one of an Art-Net node's rows by its port number.
func (n rdmNode) artRow(port int) (rdmPort, error) {
	node, err := cachedArtNode(n.ip)
	if err != nil {
		return rdmPort{}, err
	}
	for _, p := range node.Ports {
		if p.Port == port {
			return p, nil
		}
	}
	return rdmPort{}, fmt.Errorf("%s has no DMX output at port %d now; open its RDM tab again", n.ip, port)
}

// target is the Art-Net port-address that reaches the fixtures on a port. An
// RDM request names its fixture's UID, so if a node's ports have moved since
// the page read them, a request reaches no fixture rather than the wrong one.
func (n rdmNode) target(port int) (artnet.PortAddress, error) {
	if !n.art {
		return rdmTarget(n.ip, port)
	}
	p, err := n.artRow(port)
	if err != nil {
		return 0, err
	}
	if !p.RDM {
		return 0, fmt.Errorf("the node says RDM is off on %s; turn it on at the node itself", strings.ToLower(p.Name[:1])+p.Name[1:])
	}
	return artnet.PortAddress(p.Universe), nil
}

// checkPort refuses a SET that could reach a fixture on another port (a
// LumiNode with two ports on one universe). An Art-Net node's ports on one
// address are one row, so there is nothing to refuse.
func (n rdmNode) checkPort(port int, pa artnet.PortAddress, u artnet.UID) error {
	if n.art {
		return nil
	}
	return checkFixturePort(n.ip, port, pa, u)
}

// found is the UIDs the node lists on a port now.
func (n rdmNode) found(port int) ([]string, error) {
	if !n.art {
		return connectedUIDs(n.ip, port)
	}
	if _, err := n.target(port); err != nil {
		return nil, err
	}
	p, err := n.artRow(port)
	if err != nil {
		return nil, err
	}
	ctl, err := rdmController()
	if err != nil {
		return nil, err
	}
	uids, err := artTod(ctl, n.ip, p)
	if errors.Is(err, artnet.ErrNoTod) {
		return nil, fmt.Errorf("the node did not answer for Art-Net %s", artnet.PortAddress(p.Universe))
	}
	out := make([]string, 0, len(uids))
	for _, u := range uids {
		out = append(out, u.String())
	}
	return out, err
}

// discover asks the node to search a port's line again.
func (n rdmNode) discover(port int) error {
	if !n.art {
		// The node wants a JSON body, even an empty one: without it a LumiNode 12 (v2.9.1) answers 415.
		_, err := lumiDo("POST", n.ip, fmt.Sprintf("/api/dmx/ports/%d/force_discovery", port-1), obj{})
		if noSuchPath(err) {
			// Firmware v2.6.3 has this request at /api/dmx/<port>/force_discovery (its own /api/doc, 27 Nov 2026).
			// The port number is taken to be 0-based there too, like its /api/rdm/<port>/connected_devices.
			_, err = lumiDo("POST", n.ip, fmt.Sprintf("/api/dmx/%d/force_discovery", port-1), obj{})
		}
		return err
	}
	pa, err := n.target(port)
	if err != nil {
		return err
	}
	ctl, err := rdmController()
	if err != nil {
		return err
	}
	if err := ctl.Flush(n.ip, pa); err != nil && !errors.Is(err, luminex.ErrDryRun) {
		return err
	}
	return nil
}

// setRDM turns RDM on or off for a port: only a LumiNode's, over its REST API.
func (n rdmNode) setRDM(port int, on bool) error {
	if n.art {
		return errors.New("this tool cannot turn RDM on or off on another maker's node: do it at the node itself")
	}
	return setPortRDM(n.ip, port, on)
}

// artTod is the devices an Art-Net node lists at a row's address: a table from
// each of its DMX ports there, joined.
func artTod(ctl *artnet.Controller, ip string, p rdmPort) ([]artnet.UID, error) {
	tables, err := ctl.TodTables(ip, artnet.PortAddress(p.Universe), max(1, p.lines), todWait)
	if err != nil {
		return nil, err
	}
	return mergeTables(tables), nil
}

// fixtureUIDs is the fixtures a read shows for a port, from the device lists at
// its address (one per DMX port on it that answers), and a note for the page.
func (n rdmNode) fixtureUIDs(ctl *artnet.Controller, port int, pa artnet.PortAddress) ([]artnet.UID, string, error) {
	if n.art {
		p, err := n.artRow(port)
		if err != nil {
			return nil, "", err
		}
		uids, err := artTod(ctl, n.ip, p)
		return uids, "", err
	}
	others, err := sharingPorts(n.ip, port, pa)
	if err != nil {
		return nil, "", err
	}
	tables, err := ctl.TodTables(n.ip, pa, 1+len(others), todWait)
	if err != nil {
		return nil, "", err
	}
	if len(others) == 0 {
		return soloPortFixtures(n.ip, port, tables), "", nil
	}
	return sharedPortFixtures(n.ip, port, others, tables)
}
