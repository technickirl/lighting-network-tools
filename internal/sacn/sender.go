package sacn

// The sender: this tool as an sACN source. It holds the levels of a few
// universes and, only while it is running, sends each of them 40 times a
// second. It never starts by itself. When it stops, or lets go of a universe,
// it says so (three packets with the Stream_Terminated bit), so receivers drop
// it at once instead of timing out.
//
// It sends in one of two ways. Multicast (the normal sACN way, and the default)
// sends each universe once, to its group address, from one chosen network
// interface. Unicast sends every packet of every universe to each address in a
// list (the Luminex nodes in the device list), so it needs no multicast at all:
// iOS does not let an app multicast without an entitlement from Apple. A node
// ignores the universes it does not use. Data, stream-terminated and universe
// discovery packets all go the same way.
//
// Under DRY_RUN it runs but writes nothing to the network.

import (
	"crypto/rand"
	"fmt"
	"net"
	"runtime"
	"sort"
	"strings"
	"sync"
	"time"

	"golang.org/x/net/ipv4"

	"github.com/technickirl/lighting-network-tools/internal/luminex"
)

const (
	// MaxOutput is how many universes the sender carries at once.
	MaxOutput = 32
	// MaxUnicast is how many addresses unicast sends to: every packet goes to each of them.
	MaxUnicast = 64
	// DefaultPriority is sACN's own default.
	DefaultPriority = 100

	sendEvery     = 25 * time.Millisecond // 40 Hz
	announceEvery = 10 * time.Second      // universe discovery, E1.31 4.3
)

// Sender is the one sACN source of this process.
type Sender struct {
	// life is held for the whole of a Start or a Stop, so the two cannot overlap: Stop lets go of mu while the
	// send loop winds down, and a Start in that gap used to have its new socket closed by the Stop.
	life     sync.Mutex
	mu       sync.Mutex
	cid      CID
	name     string
	priority uint8
	iface    string
	unicast  []net.IP // while running in unicast mode, where every packet goes; nil for multicast
	running  bool
	lastErr  string
	errTo    string // the address lastErr is about: a later success there clears it
	levels   map[uint16]*[512]byte
	off      map[uint16]bool // carried, with its levels kept, but not sent
	seq      map[uint16]uint8
	conn     *net.UDPConn
	stop     chan struct{}
	done     chan struct{}
	// write sends one packet to one address: a universe's group, or a node. Tests replace it.
	write func(to *net.UDPAddr, pkt []byte) error
}

// NewSender makes a stopped sender with a fresh CID.
func NewSender() *Sender {
	s := &Sender{name: "Lighting Network Tools", priority: DefaultPriority, levels: map[uint16]*[512]byte{}, off: map[uint16]bool{}, seq: map[uint16]uint8{}}
	_, _ = rand.Read(s.cid[:])
	return s
}

// CID is this source's identifier, so the viewer can tell its own packets from another console's.
func (s *Sender) CID() CID { return s.cid }

// The two ways of sending, as the page and the settings file name them.
const (
	SendMulticast = "multicast"
	SendUnicast   = "unicast"
)

// DefaultSendTo is how the output sends until the operator picks: multicast, except
// on iOS, which refuses multicast to an app without Apple's multicast entitlement.
var DefaultSendTo = func() string {
	if runtime.GOOS == "ios" {
		return SendUnicast
	}
	return SendMulticast
}()

// SenderState is the sender as the page shows it, without levels.
type SenderState struct {
	Running   bool   `json:"running"`
	Priority  int    `json:"priority"`
	Name      string `json:"name"`
	Interface string `json:"interface"`
	// SendTo is multicast or unicast: how it is sending, or, stopped, how it will.
	SendTo string `json:"sendTo"`
	// Destinations are the addresses unicast is sending to, while it runs.
	Destinations []string `json:"destinations"`
	Error        string   `json:"error,omitempty"`
}

func (s *Sender) State() SenderState {
	s.mu.Lock()
	defer s.mu.Unlock()
	st := SenderState{Running: s.running, Priority: int(s.priority), Name: s.name, Interface: s.iface, SendTo: SendMulticast, Destinations: []string{}, Error: s.lastErr}
	if s.unicast != nil {
		st.SendTo, st.Interface = SendUnicast, ""
		for _, ip := range s.unicast {
			st.Destinations = append(st.Destinations, ip.String())
		}
	}
	return st
}

// Universes lists the universes the sender carries, in order.
func (s *Sender) Universes() []uint16 {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.universes()
}

func (s *Sender) universes() []uint16 {
	out := make([]uint16, 0, len(s.levels))
	for u := range s.levels {
		out = append(out, u)
	}
	sort.Slice(out, func(i, j int) bool { return out[i] < out[j] })
	return out
}

// sending lists the carried universes that are sent: every one not turned off.
func (s *Sender) sending() []uint16 {
	out := []uint16{}
	for _, u := range s.universes() {
		if !s.off[u] {
			out = append(out, u)
		}
	}
	return out
}

// Sending says whether a universe is carried and sent.
func (s *Sender) Sending(u uint16) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.levels[u] != nil && !s.off[u]
}

// SetSending turns one universe's output on or off. Off keeps its levels and
// tells receivers it has stopped, if the sender is running; on carries the
// universe (at zero if it is new) and sends it again.
func (s *Sender) SetSending(u uint16, on bool) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if on {
		if err := s.ensure(u); err != nil {
			return err
		}
		delete(s.off, u)
		return nil
	}
	if s.levels[u] == nil || s.off[u] {
		return nil
	}
	if s.running {
		s.terminate(u)
	}
	s.off[u] = true
	return nil
}

// Levels is a copy of one universe's 512 levels, and whether the sender carries it.
func (s *Sender) Levels(u uint16) ([512]byte, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if l := s.levels[u]; l != nil {
		return *l, true
	}
	return [512]byte{}, false
}

// Ensure makes the sender carry a universe (at zero), if it does not already.
func (s *Sender) Ensure(u uint16) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.ensure(u)
}

func (s *Sender) ensure(u uint16) error {
	if u < 1 || u > MaxUniverse {
		return fmt.Errorf("universes run from 1 to %d", MaxUniverse)
	}
	if s.levels[u] != nil {
		return nil
	}
	if len(s.levels) >= MaxOutput {
		return fmt.Errorf("this tool sends at most %d universes at once", MaxOutput)
	}
	s.levels[u] = &[512]byte{}
	return nil
}

// Set changes levels on a universe. Addresses are 1-512; the universe is added if new.
func (s *Sender) Set(u uint16, set map[int]byte) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	for addr := range set {
		if addr < 1 || addr > 512 {
			return fmt.Errorf("address %d: addresses run from 1 to 512", addr)
		}
	}
	if err := s.ensure(u); err != nil {
		return err
	}
	for addr, v := range set {
		s.levels[u][addr-1] = v
	}
	return nil
}

// Release stops carrying a universe, telling receivers so if the sender is running.
func (s *Sender) Release(u uint16) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.levels[u] == nil {
		return
	}
	if s.running && !s.off[u] {
		s.terminate(u)
	}
	delete(s.levels, u)
	delete(s.off, u)
	delete(s.seq, u)
}

func (s *Sender) packet(u uint16, options uint8) []byte {
	s.seq[u]++
	return Data{CID: s.cid, Source: s.name, Priority: s.priority, Seq: s.seq[u], Options: options, Universe: u, Slots: s.levels[u][:]}.Marshal()
}

// send is the one way out for every packet: data, stream terminated and discovery.
// Multicast sends it once, to the universe's group; unicast to every destination.
func (s *Sender) send(u uint16, pkt []byte) {
	if luminex.DryRun || s.write == nil {
		return
	}
	if s.unicast == nil {
		s.sendTo(u, &net.UDPAddr{IP: GroupAddr(u), Port: Port}, pkt)
		return
	}
	for _, ip := range s.unicast {
		s.sendTo(u, &net.UDPAddr{IP: ip, Port: Port}, pkt)
	}
}

func (s *Sender) sendTo(u uint16, to *net.UDPAddr, pkt []byte) {
	err := s.write(to, pkt)
	if err == nil {
		// Only a success at the same address clears its error: with several nodes, one that
		// cannot be reached would otherwise be hidden by the next one that can.
		if s.errTo == "" || s.errTo == to.String() {
			s.lastErr, s.errTo = "", ""
		}
		return
	}
	if s.lastErr == "" {
		luminex.Warnf("sACN output: universe %d to %s: %v", u, to.IP, err)
	}
	if s.unicast != nil {
		s.lastErr = fmt.Sprintf("Could not send universe %d to %s: %v", u, to.IP, err)
	} else {
		s.lastErr = fmt.Sprintf("Could not send universe %d: %v", u, err)
	}
	s.errTo = to.String()
}

func (s *Sender) terminate(u uint16) {
	for i := 0; i < 3; i++ {
		s.send(u, s.packet(u, OptTerminated))
	}
}

func (s *Sender) announce() {
	us := s.sending()
	if len(us) > 0 {
		s.send(DiscoveryUniverse, Discovery{CID: s.cid, Source: s.name, Universes: us}.Marshal())
	}
}

// OutputInterface is a network interface the sender can use.
type OutputInterface struct {
	Name    string `json:"name"`
	Address string `json:"address"`
}

// OutputInterfaces lists the interfaces that can multicast, each with its IPv4 address.
func OutputInterfaces() []OutputInterface {
	out := []OutputInterface{}
	ifis, _ := net.Interfaces()
	for _, ifi := range ifis {
		if ifi.Flags&net.FlagUp == 0 || ifi.Flags&net.FlagMulticast == 0 || ifi.Flags&net.FlagLoopback != 0 {
			continue
		}
		addrs, _ := ifi.Addrs()
		for _, a := range addrs {
			if ipn, ok := a.(*net.IPNet); ok && ipn.IP.To4() != nil {
				out = append(out, OutputInterface{Name: ifi.Name, Address: ipn.IP.To4().String()})
				break
			}
		}
	}
	return out
}

// UnicastTargets checks the addresses unicast is to send to: IPv4 only, never a
// multicast, broadcast or unspecified address, at most MaxUnicast. Repeats are dropped.
func UnicastTargets(addrs []string) ([]net.IP, error) {
	out := []net.IP{}
	seen := map[string]bool{}
	for _, a := range addrs {
		ip := net.ParseIP(a)
		if ip == nil || ip.To4() == nil || strings.Contains(a, ":") {
			return nil, fmt.Errorf("%q is not an IPv4 address", a)
		}
		ip = ip.To4()
		if ip.IsMulticast() || ip.Equal(net.IPv4bcast) || ip.IsUnspecified() || localBroadcast(ip) {
			return nil, fmt.Errorf("%s cannot be sent to: unicast goes to one node's own address", ip)
		}
		if seen[ip.String()] {
			continue
		}
		seen[ip.String()] = true
		out = append(out, ip)
	}
	if len(out) == 0 {
		return nil, fmt.Errorf("no node to send to: unicast needs a LumiNode or LumiCore in the device list")
	}
	if len(out) > MaxUnicast {
		return nil, fmt.Errorf("unicast sends to at most %d nodes; this is %d", MaxUnicast, len(out))
	}
	return out, nil
}

// localBroadcast says whether ip is the broadcast address of a network this computer
// is on. Only those can be told apart from a node's address: x.x.x.255 is an ordinary
// host on a /16.
var localBroadcast = func(ip net.IP) bool {
	addrs, _ := net.InterfaceAddrs()
	for _, a := range addrs {
		n, ok := a.(*net.IPNet)
		if !ok || n.IP.To4() == nil {
			continue
		}
		mask := n.Mask
		if len(mask) == net.IPv6len {
			mask = mask[12:]
		}
		if ones, bits := mask.Size(); bits != 32 || ones >= 31 {
			continue
		}
		b := make(net.IP, 4)
		for i, v := range n.IP.To4() {
			b[i] = v | ^mask[i]
		}
		if b.Equal(ip) {
			return true
		}
	}
	return false
}

// Start begins multicasting from the named interface. The name and priority stay
// until the next Start.
func (s *Sender) Start(iface string, priority int, name string) error {
	return s.start(iface, nil, priority, name)
}

// StartUnicast begins sending every universe to each of the addresses (checked
// by UnicastTargets), with no multicast at all. The system picks the network
// connection by address, as for any other unicast.
func (s *Sender) StartUnicast(addrs []string, priority int, name string) error {
	to, err := UnicastTargets(addrs)
	if err != nil {
		return err
	}
	return s.start("", to, priority, name)
}

func (s *Sender) start(iface string, unicast []net.IP, priority int, name string) error {
	s.life.Lock()
	defer s.life.Unlock()
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.running {
		return fmt.Errorf("already sending")
	}
	if priority < 0 || priority > 200 {
		return fmt.Errorf("priority runs from 0 to 200")
	}
	if name == "" {
		name = "Lighting Network Tools"
	}
	if len(name) > 63 {
		return fmt.Errorf("the source name is at most 63 characters")
	}
	if s.write == nil || s.conn != nil {
		// A real socket (tests set write themselves and have no conn).
		var ifi *net.Interface
		if unicast == nil {
			var err error
			if ifi, err = net.InterfaceByName(iface); err != nil {
				return fmt.Errorf("no network interface called %q on this computer", iface)
			}
		}
		conn, err := net.ListenUDP("udp4", nil)
		if err != nil {
			return err
		}
		if unicast == nil {
			// Multicast only: unicast needs none of this, and iOS refuses it without Apple's entitlement.
			pc := ipv4.NewPacketConn(conn)
			if err := pc.SetMulticastInterface(ifi); err != nil {
				_ = conn.Close()
				return fmt.Errorf("cannot send from %s: %w", iface, err)
			}
			_ = pc.SetMulticastTTL(1)         // the lighting network only, never through a router
			_ = pc.SetMulticastLoopback(true) // so the sACN view on this computer sees it too
		}
		s.conn = conn
		s.write = func(to *net.UDPAddr, pkt []byte) error {
			_, err := conn.WriteToUDP(pkt, to)
			return err
		}
	}
	s.iface, s.unicast, s.priority, s.name, s.lastErr, s.errTo = iface, unicast, uint8(priority), name, "", ""
	s.running = true
	s.stop, s.done = make(chan struct{}), make(chan struct{})
	dry := ""
	if luminex.DryRun {
		dry = " (DRY RUN: nothing is sent)"
	}
	from := "from " + iface
	if unicast != nil {
		ips := make([]string, len(unicast))
		for i, ip := range unicast {
			ips[i] = ip.String()
		}
		from = fmt.Sprintf("unicast to %d node(s) %s", len(ips), strings.Join(ips, " "))
	}
	luminex.Logf("sACN output: START %s as %q, priority %d, universes %s%s", from, name, priority, FormatUniverses(s.universes()), dry)
	go s.run(s.stop, s.done)
	return nil
}

func (s *Sender) run(stop, done chan struct{}) {
	defer close(done)
	tick := time.NewTicker(sendEvery)
	defer tick.Stop()
	last := time.Time{}
	for {
		select {
		case <-stop:
			return
		case now := <-tick.C:
			s.mu.Lock()
			if now.Sub(last) >= announceEvery {
				s.announce()
				last = now
			}
			for _, u := range s.sending() {
				s.send(u, s.packet(u, 0))
			}
			s.mu.Unlock()
		}
	}
}

// Stop ends the output, telling receivers so. The levels are kept.
func (s *Sender) Stop() {
	s.life.Lock()
	defer s.life.Unlock()
	s.mu.Lock()
	if !s.running {
		s.mu.Unlock()
		return
	}
	close(s.stop)
	done := s.done
	s.mu.Unlock()
	<-done
	// Still "running" until the universes are told: a Release in between then terminates its own universe.
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, u := range s.sending() {
		s.terminate(u)
	}
	s.running, s.unicast = false, nil
	if s.conn != nil {
		_ = s.conn.Close()
		s.conn, s.write = nil, nil
	}
	luminex.Logf("sACN output: STOP")
}
